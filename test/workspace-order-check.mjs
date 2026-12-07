/**
 * Offline test of the Client half's Workspace ordering.
 *
 * Loads client.js the way the page's module loader does, then drives the
 * ordering through a stubbed Workspace model and Session catalog. This proves
 * the parts the browser cannot prove from here: which Sessions count toward a
 * Workspace's recency, how work in flight and empty Workspaces are separated
 * from it, that the order is a stable refinement of the Host's own order, and
 * that the whole thing survives the Host model changing under it.
 *
 * The stubs mirror the shipped behaviour that the ordering depends on
 * (`ClientWorkspaceModel.installOrder` notifying only on a real change,
 * `createSnapshotStore`'s subscribe/getSnapshot pair), so a stub that lies here
 * would hide a real defect rather than invent one.
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = await readFile(join(here, '..', 'client.js'), 'utf8')

// ---------------------------------------------------------------------------
// Stub React + the page's module loader
// ---------------------------------------------------------------------------

const React = {
	createElement(type, props, ...children) {
		const flat = children.length === 0 ? undefined : children.length === 1 ? children[0] : children
		return { type, props: { ...(props ?? {}), children: flat } }
	},
	Fragment: Symbol('Fragment'),
	useState: (initial) => [initial, () => {}],
	useRef: (initial) => ({ current: initial ?? null }),
	useLayoutEffect() {},
	useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
}

let registration
globalThis.window = { __ModuleLoader__: { load(entry) { registration = entry } } }
// eslint-disable-next-line no-new-func
new Function('window', source)(globalThis.window)

const plugin = registration.factory((name) => {
	if (name === 'react') return React
	throw new Error('unexpected import: ' + name)
})

// ---------------------------------------------------------------------------
// The document, as much of it as the ordering touches
// ---------------------------------------------------------------------------

/** Whether a menu-like layer is open, which is what freezes the order. */
let menuOpen = false
/** Pointer listeners, keyed the way `addEventListener` was called. */
const pointerListeners = new Map()
/** A menu layer that is mounted but has no client rects, i.e. hidden. */
let hiddenMenu = false

globalThis.document = {
	querySelector: () => null,
	querySelectorAll(selector) {
		if (!String(selector).includes('role="menu"')) return []
		if (menuOpen) return [{ role: 'menu', getClientRects: () => [{}] }]
		if (hiddenMenu) return [{ role: 'menu', getClientRects: () => [] }]
		return []
	},
	createElement: () => ({ setAttribute() {}, remove() {}, textContent: '' }),
	head: { appendChild() {} },
	addEventListener(type, listener) { pointerListeners.set(type, listener) },
	removeEventListener(type) { pointerListeners.delete(type) },
}

// ---------------------------------------------------------------------------
// Stubs for the two stores the ordering reads
// ---------------------------------------------------------------------------

/**
 * A Workspace model with the shipped `installOrder` semantics: rank by the
 * given ids, keep the sort stable, and notify only when the order really moved.
 *
 * @param items - initial Workspace rows, in the Host's own order.
 * @param archivedSessionIds - the registry-global archive set.
 * @returns the fake model plus a record of every installed order.
 */
function makeWorkspaceModel(items, archivedSessionIds = []) {
	const state = { items, archivedSessionIds, pinnedSessionIds: [], phase: 'ready', state: 'idle', error: null }
	const listeners = new Set()
	const installed = []
	return {
		state,
		installed,
		getSnapshot: () => state,
		subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
		installOrder(workspaceIds) {
			installed.push([...workspaceIds])
			const rank = new Map(workspaceIds.map((id, index) => [id, index]))
			const sorted = [...state.items].sort((left, right) => (rank.get(left.workspaceId) ?? Number.MAX_SAFE_INTEGER)
				- (rank.get(right.workspaceId) ?? Number.MAX_SAFE_INTEGER))
			const unchanged = sorted.every((item, index) => item === state.items[index])
			state.items = sorted
			if (unchanged) return
			for (const listener of [...listeners]) listener()
		},
		/** Emulate a Host upsert: a brand-new Workspace is prepended. */
		upsert(view) {
			state.items = [view, ...state.items]
			for (const listener of [...listeners]) listener()
		},
		/** Replace a Workspace row in place, as a stream increment would. */
		patch(workspaceId, patch) {
			state.items = state.items.map((item) => (item.workspaceId === workspaceId ? { ...item, ...patch } : item))
			for (const listener of [...listeners]) listener()
		},
		/** Emulate a Host baseline: the order comes back as the Host holds it. */
		replaceBaseline(items) {
			state.items = items
			for (const listener of [...listeners]) listener()
		},
	}
}

/**
 * A Session catalog store shaped like `createSnapshotStore`.
 *
 * @param byId - Session rows keyed by id.
 * @returns the fake catalog store.
 */
function makeCatalog(byId) {
	const state = { ids: Object.keys(byId), byId, phase: 'ready', projectionsBySession: {} }
	const listeners = new Set()
	return {
		state,
		getSnapshot: () => state,
		subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
		update(nextById) {
			state.byId = nextById
			state.ids = Object.keys(nextById)
			for (const listener of [...listeners]) listener()
		},
	}
}

/** One Workspace row as the Client projection carries it. */
const workspace = (workspaceId, sessionIds = []) => ({ workspaceId, path: `C:\\w\\${workspaceId}`, title: workspaceId, sessionIds, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' })

/** One Session row as the Client catalog carries it. */
const session = (updatedAt, extra = {}) => ({ id: `s${updatedAt}`, displayTitle: 't', running: false, blank: false, retainedBy: { mainView: 0 }, updatedAt, ...extra })

const results = []
const check = (name, ok, detail = '') => {
	results.push({ name, ok, detail })
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

/**
 * Boot the plugin against fresh stubs.
 *
 * @param options.items - initial Workspace rows.
 * @param options.byId - initial Session catalog.
 * @param options.archived - the archive set.
 * @param options.seam - whether the model exposes `installOrder` at all.
 * @param options.services - whether the two services exist.
 * @returns the stubs, the captured warnings, and a disposer.
 */
function boot({ items = [], byId = {}, archived = [], seam = true, services = true }) {
	const model = makeWorkspaceModel(items, archived)
	const catalog = makeCatalog(byId)
	if (seam !== true) delete model.installOrder
	const ctx = {
		effect(fn) {
			const dispose = fn()
			const off = typeof dispose === 'function' ? dispose : () => {}
			disposers.push(off)
			return off
		},
		locale: { register: () => () => {} },
		slots: {
			inject: (_owner, callback) => {
				const dispose = callback()
				return typeof dispose === 'function' ? dispose : () => {}
			},
			register: () => () => {},
		},
		get(name) {
			if (services !== true) return undefined
			if (name === 'workspaces') return { list: model }
			if (name === 'sessions') return { list: catalog }
			return undefined
		},
		inject: (_deps, callback) => callback(ctx),
	}
	const warnings = []
	const disposers = []
	const realWarn = console.warn
	console.warn = (...args) => { warnings.push(args.join(' ')) }
	const before = model.installed.length
	try {
		plugin.apply(ctx)
	} finally {
		console.warn = realWarn
	}
	return {
		model,
		catalog,
		warnings,
		initial: model.installed.slice(before),
		dispose: () => { for (const off of disposers) off() },
	}
}

/** The most recent order the plugin installed, or undefined. */
const lastOrder = (model) => model.installed[model.installed.length - 1]

// ---------------------------------------------------------------------------
// What counts toward a Workspace's recency
// ---------------------------------------------------------------------------

{
	const { model } = boot({
		items: [workspace('A', ['a1']), workspace('B', ['b1']), workspace('C', ['c1'])],
		byId: { a1: session(5000), b1: session(1000, { running: true }), c1: session(9000) },
	})
	check('work in flight outranks the newest quiet Workspace',
		JSON.stringify(lastOrder(model)) === JSON.stringify(['B', 'C', 'A']), JSON.stringify(lastOrder(model)))
	check('every Workspace id is installed exactly once',
		new Set(lastOrder(model)).size === 3 && lastOrder(model).length === 3, JSON.stringify(lastOrder(model)))
}

{
	const { model } = boot({
		items: [workspace('A', ['a1']), workspace('B', ['b1']), workspace('C', ['c1'])],
		byId: { a1: session(9000, { running: true }), b1: session(1000, { running: true }), c1: session(5000) },
	})
	check('two Workspaces in flight fall back to recency, not host order',
		JSON.stringify(lastOrder(model)) === JSON.stringify(['A', 'B', 'C']), JSON.stringify(lastOrder(model)))
}

{
	const { model } = boot({
		items: [workspace('A', ['a1']), workspace('B', ['b1'])],
		byId: { a1: session(9000), b1: session(9000) },
	})
	check('a tie keeps the Host order (stable, not a reshuffle)',
		JSON.stringify(lastOrder(model)) === JSON.stringify(['A', 'B']), JSON.stringify(lastOrder(model)))
}

{
	const { model } = boot({
		items: [workspace('A', ['a1']), workspace('B', ['b1'])],
		byId: { a1: session(9000), b1: session(1000) },
		archived: ['a1'],
	})
	check('an archived Session does not rank its Workspace (it sinks)',
		JSON.stringify(lastOrder(model)) === JSON.stringify(['B', 'A']), JSON.stringify(lastOrder(model)))
}

{
	const { model } = boot({
		items: [workspace('A', ['a1']), workspace('B', ['b1'])],
		byId: { a1: session(9000, { origin: 'subagent' }), b1: session(1000) },
	})
	check('a subagent Session does not rank its Workspace (the sidebar never draws it)',
		JSON.stringify(lastOrder(model)) === JSON.stringify(['B', 'A']), JSON.stringify(lastOrder(model)))
}

{
	const { model } = boot({
		items: [workspace('Empty1'), workspace('B', ['b1']), workspace('Empty2')],
		byId: { b1: session(1000) },
	})
	check('empty Workspaces trail, keeping their relative Host order',
		JSON.stringify(lastOrder(model)) === JSON.stringify(['B', 'Empty1', 'Empty2']), JSON.stringify(lastOrder(model)))
}

{
	// A row the catalog could not stamp carries `updatedAt: 0`. Holding one still
	// makes a Workspace non-empty, so it must not tie with an empty Workspace —
	// a tie would let document order put the empty one first.
	const { model } = boot({
		items: [workspace('Empty'), workspace('Zero', ['z1'])],
		byId: { z1: session(0) },
	})
	check('a Workspace holding an unstamped Session still outranks an empty one',
		JSON.stringify(lastOrder(model)) === JSON.stringify(['Zero', 'Empty']), JSON.stringify(lastOrder(model)))
}

{
	const { model } = boot({
		items: [workspace('A', ['a1', 'a2']), workspace('B', ['b1'])],
		byId: { a1: session(3000), a2: session(8000), b1: session(7000) },
	})
	check('a Workspace ranks by its newest participating Session',
		JSON.stringify(lastOrder(model)) === JSON.stringify(['A', 'B']), JSON.stringify(lastOrder(model)))
}

// ---------------------------------------------------------------------------
// A Workspace the user just created
// ---------------------------------------------------------------------------

{
	const { model } = boot({ items: [workspace('Old'), workspace('B', ['b1'])], byId: { b1: session(1000) } })
	check('an empty Workspace that predates the plugin is not lifted on load',
		JSON.stringify(lastOrder(model)) === JSON.stringify(['B', 'Old']), JSON.stringify(lastOrder(model)))
}

{
	const { model, catalog } = boot({ items: [workspace('A', ['a1'])], byId: { a1: session(9000) } })
	model.upsert(workspace('N'))
	check('a newly created empty Workspace takes the top slot',
		JSON.stringify(lastOrder(model)) === JSON.stringify(['N', 'A']), JSON.stringify(lastOrder(model)))

	model.patch('N', { sessionIds: ['n1'] })
	catalog.update({ a1: session(9000), n1: session(1000) })
	check('its grace ends as soon as it holds a Session',
		JSON.stringify(lastOrder(model)) === JSON.stringify(['A', 'N']), JSON.stringify(lastOrder(model)))
}

// ---------------------------------------------------------------------------
// Surviving the Host re-installing its own order
// ---------------------------------------------------------------------------

{
	const { model } = boot({
		items: [workspace('A', ['a1']), workspace('B', ['b1'])],
		byId: { a1: session(1000), b1: session(9000) },
	})
	check('the newest Workspace leads to begin with',
		JSON.stringify(lastOrder(model)) === JSON.stringify(['B', 'A']), JSON.stringify(lastOrder(model)))
	model.replaceBaseline([workspace('A', ['a1']), workspace('B', ['b1'])])
	check('a Host baseline that restores its own order is re-sorted',
		JSON.stringify(lastOrder(model)) === JSON.stringify(['B', 'A']), JSON.stringify(lastOrder(model)))
	check('the re-sort leaves the model in the derived order',
		JSON.stringify(model.state.items.map((item) => item.workspaceId)) === JSON.stringify(['B', 'A']),
		JSON.stringify(model.state.items.map((item) => item.workspaceId)))
}

{
	const { model, catalog } = boot({
		items: [workspace('A', ['a1']), workspace('B', ['b1'])],
		byId: { a1: session(1000), b1: session(2000) },
	})
	catalog.update({ a1: session(5000), b1: session(2000) })
	check('a Session update re-sorts without any Workspace change',
		JSON.stringify(lastOrder(model)) === JSON.stringify(['A', 'B']), JSON.stringify(lastOrder(model)))
}

// ---------------------------------------------------------------------------
// Freezing while the list is in use
// ---------------------------------------------------------------------------

{
	const { model, catalog } = boot({
		items: [workspace('A', ['a1']), workspace('B', ['b1'])],
		byId: { a1: session(1000), b1: session(2000) },
	})
	menuOpen = true
	catalog.update({ a1: session(9000), b1: session(2000) })
	check('an open menu defers the re-sort',
		JSON.stringify(lastOrder(model)) === JSON.stringify(['B', 'A']), JSON.stringify(lastOrder(model)))
	menuOpen = false
	await new Promise((resolve) => setTimeout(resolve, 350))
	check('closing it applies the deferred order',
		JSON.stringify(lastOrder(model)) === JSON.stringify(['A', 'B']), JSON.stringify(lastOrder(model)))
}

{
	const { model, catalog, dispose } = boot({
		items: [workspace('A', ['a1']), workspace('B', ['b1'])],
		byId: { a1: session(1000), b1: session(2000) },
	})
	hiddenMenu = true
	catalog.update({ a1: session(9000), b1: session(2000) })
	check('a layer that is mounted but hidden does not freeze the order',
		JSON.stringify(lastOrder(model)) === JSON.stringify(['A', 'B']), JSON.stringify(lastOrder(model)))
	hiddenMenu = false
	dispose()
}

// ---------------------------------------------------------------------------
// Degrading when the Host moves under us
// ---------------------------------------------------------------------------

{
	const { model, warnings, initial } = boot({ items: [workspace('A')], byId: {}, seam: false })
	check('a model without installOrder installs nothing', initial.length === 0, JSON.stringify(initial))
	check('and says so exactly once', warnings.length === 1 && warnings[0].includes('installOrder'), JSON.stringify(warnings))
}

{
	const { model, warnings, initial } = boot({ items: [workspace('A')], byId: {}, services: false })
	check('a composition without the services stays silent and inert',
		initial.length === 0 && warnings.length === 0, JSON.stringify({ initial, warnings }))
}

{
	const { model, catalog, dispose } = boot({ items: [workspace('A', ['a1'])], byId: { a1: session(1000) } })
	check('pointer listeners are attached while active', pointerListeners.size === 2, String(pointerListeners.size))
	dispose()
	check('disposing detaches the pointer listeners', pointerListeners.size === 0, String(pointerListeners.size))
	const before = model.installed.length
	catalog.update({ a1: session(9000) })
	check('and stops re-sorting after disposal',
		model.installed.length === before, `${model.installed.length - before} extra install(s)`)
}

// ---------------------------------------------------------------------------

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
	console.log('FAILURES:\n' + failed.map((f) => '  - ' + f.name + ' ' + f.detail).join('\n'))
	process.exitCode = 1
}
