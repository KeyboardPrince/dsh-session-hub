/**
 * Regression check for the cordis inject gate.
 *
 * The Client context wraps every service in a traceable proxy. Reading a
 * namespaced child off it (`ctx.get('remote').directoryPicker`) is rewritten to
 * the FLAT service name `remote.directoryPicker` and re-read through the inject
 * whitelist — and when that name was not declared in `inject`, the property
 * read THROWS. Optional chaining does not help: the throw happens inside the
 * read, not at the call site.
 *
 * That is exactly what made DSH refuse to open: `apply()` raised, the Client
 * entry was reported as `failed`, and the whole web boot aborted.
 *
 * This harness reproduces that gate faithfully — the parent namespace throws on
 * every property read, while the flat names resolve — and then asserts that
 * apply() survives and that the features behind those reads still work.
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = await readFile(join(here, '..', 'client.js'), 'utf8')

const results = []
const check = (name, ok, detail = '') => {
	results.push({ name, ok, detail })
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

// ---------------------------------------------------------------------------
// Stubs
// ---------------------------------------------------------------------------

const registrations = []
let styleTag = null

const React = {
	createElement(type, props, ...children) {
		const flat = children.length === 0 ? undefined : children.length === 1 ? children[0] : children
		return { type, props: { ...(props ?? {}), children: flat } }
	},
	Fragment: Symbol('Fragment'),
	useState: (initial) => [initial, () => {}],
	useRef: (initial) => ({ current: initial ?? null }),
	useLayoutEffect: () => {},
	useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
}

globalThis.window = {
	__ModuleLoader__: { load(entry) { globalThis.__reg__ = entry } },
	document: {
		querySelector: () => styleTag,
		createElement: () => {
			const el = { textContent: '', setAttribute: () => {}, remove: () => {} }
			styleTag = el
			return el
		},
		head: { appendChild: () => {} },
	},
	addEventListener: () => {},
	location: { href: 'dsh-app://app/' },
}
globalThis.document = globalThis.window.document
globalThis.fetch = async () => ({ ok: true, json: async () => ({}), text: async () => '' })

// eslint-disable-next-line no-new-func
new Function('window', source)(globalThis.window)

const registration = globalThis.__reg__
const plugin = registration.factory((name) => {
	if (name === 'react') return React
	if (name === 'react/jsx-runtime') return { jsx: React.createElement, jsxs: React.createElement, Fragment: React.Fragment }
	throw new Error('unexpected import: ' + name)
})

// ---------------------------------------------------------------------------
// The gate: a namespace that throws on every property read
// ---------------------------------------------------------------------------

const gateReads = []
const gatedNamespace = (prefix) => new Proxy({}, {
	get(_target, key) {
		if (typeof key === 'symbol' || key === 'then' || key === 'prototype') return undefined
		const path = `${prefix}.${String(key)}`
		gateReads.push(path)
		throw new Error(`cannot get property "${path}" without inject`)
	},
})

const pickedPath = 'D:\\picked-root'
let createCalls = 0
const services = {
	// The parent namespace is gated — this is the trap that used to crash boot.
	remote: gatedNamespace('remote'),
	// The flat names the gate rewrites to. These resolve without inject.
	'remote.directoryPicker': { pick: async () => pickedPath },
	'remote.workspaces': { create: async () => { createCalls++; return { workspaceId: 'ws-created' } } },
	'remote.session': { modelCatalog: async () => ({ ok: true, value: { groups: [], default: null } }) },
	sessions: { list: { subscribe: () => () => {}, getSnapshot: () => ({ ids: [], byId: {} }) } },
	workspaces: { list: { subscribe: () => () => {}, getSnapshot: () => ({ archivedSessionIds: [] }) } },
	uiWorkspace: { openSession: () => {} },
}

const ctx = {
	effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
	locale: { register: () => () => {} },
	slots: {
		inject: (_owner, callback) => {
			const dispose = callback()
			return typeof dispose === 'function' ? dispose : () => {}
		},
		register: (options, component) => {
			registrations.push({ owner: options.name, options, component })
			return () => {}
		},
	},
	get: (name) => services[name],
	// The real context also answers the bare property form with the gated proxy.
	remote: services.remote,
}

// ---------------------------------------------------------------------------
// Assertions
// ---------------------------------------------------------------------------

let applyError = null
try {
	plugin.apply(ctx)
} catch (error) {
	applyError = error
}

check('apply survives the inject gate', applyError === null, applyError?.message ?? '')

const seats = registrations.map((entry) => entry.owner)
check('registered the delete row', seats.includes('sidebar.workspaces.session.menu.item'), seats.join(','))
check('registered the confirm dialog', seats.includes('shell.overlay'))
check('registered the projectless settings row', seats.includes('settings.general.item'))
check('registered the workspace menu', seats.includes('conversation.hero.workspace'))
check('registered the composer', seats.includes('conversation.composer'))

const settingsRow = registrations.find((entry) => entry.owner === 'settings.general.item')
const settingsInject = settingsRow?.options?.inject?.() ?? {}
check('settings row received the flat-name picker', typeof settingsInject.picker === 'function',
	typeof settingsInject.picker)

const menu = registrations.find((entry) => entry.owner === 'conversation.hero.workspace')
const menuInject = menu?.options?.inject?.() ?? {}
if (typeof menuInject.createAndPick === 'function') {
	let createdError = null
	let created = null
	try {
		created = await menuInject.createAndPick()
	} catch (error) {
		createdError = error
	}
	check('createAndPick reaches remote.workspaces through the flat name',
		createdError === null && created === 'ws-created', createdError?.message ?? String(created))
	check('createAndPick called remote.workspaces.create once', createCalls === 1, String(createCalls))
} else {
	check('createAndPick is exposed to the menu', false, 'missing')
}

check('the gate was never escaped silently (no unhandled throw)', applyError === null)

// ---------------------------------------------------------------------------

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
	console.log('gate reads attempted: ' + JSON.stringify(gateReads))
	process.exitCode = 1
}
