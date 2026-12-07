/**
 * Offline test of dsh-session-hub's Client half.
 *
 * Loads client.js exactly as the page's module loader would, then drives the
 * plugin through a stubbed React and a stubbed slot registry. This proves the
 * two things the browser cannot prove for us here: that the row and the dialog
 * register into the right seats with the right shape, and that the row's
 * label / click behaviour and the dialog's confirm flow are wired correctly.
 *
 * React is stubbed rather than imported because components here are ordinary
 * functions; the stub returns plain descriptor objects, which the assertions
 * then walk like a DOM tree.
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = await readFile(join(here, '..', 'client.js'), 'utf8')

// ---------------------------------------------------------------------------
// Stub React + the page's module loader
// ---------------------------------------------------------------------------

const FRAGMENT = Symbol('Fragment')
let stateSlots = []

const React = {
	createElement(type, props, ...children) {
		const flat = children.length === 0 ? undefined : children.length === 1 ? children[0] : children
		return { type, props: { ...(props ?? {}), children: flat } }
	},
	Fragment: FRAGMENT,
	useState(initial) {
		const index = stateSlots.length
		stateSlots.push(initial)
		return [initial, (next) => { stateSlots[index] = next }]
	},
	useRef(initial) { return { current: initial ?? null } },
	useLayoutEffect() { /* DOM-only concern; not exercised here */ },
	useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
}

let registration
globalThis.window = {
	__ModuleLoader__: {
		load(entry) { registration = entry },
	},
}

// ---------------------------------------------------------------------------
// Load the module the way the loader does
// ---------------------------------------------------------------------------

// eslint-disable-next-line no-new-func
new Function('window', source)(globalThis.window)

const results = []
const check = (name, ok, detail = '') => {
	results.push({ name, ok, detail })
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

check('module registers a factory', registration !== undefined)
check('factory id equals the package name', registration?.id === 'dsh-session-hub', String(registration?.id))

const plugin = registration.factory((name) => {
	if (name === 'react') return React
	throw new Error('unexpected import: ' + name)
})

check('plugin declares slots + locale', JSON.stringify(plugin.inject) === '["slots","locale"]', JSON.stringify(plugin.inject))

// ---------------------------------------------------------------------------
// Stub the Client context
// ---------------------------------------------------------------------------

/** Every registration, in the order the plugin made it. */
const registrations = []
/** Dictionaries passed to ctx.locale.register. */
const dictionaries = []
/** Style elements appended to document.head. */
let styleTag = null

globalThis.document = {
	querySelector: () => null,
	createElement: () => ({ setAttribute() {}, remove() { styleTag = null }, textContent: '' }),
	head: { appendChild(tag) { styleTag = tag } },
}

const effects = []
const ctx = {
	effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
	locale: { register: (ns, dicts) => { dictionaries.push([ns, dicts]); return () => {} } },
	slots: {
		// `inject(key, callback)` runs the callback as an effect; the callback
		// returns the disposer, and each `register()` returns one too.
		inject: (owner, callback) => {
			const dispose = callback()
			return typeof dispose === 'function' ? dispose : () => {}
		},
		register: (options, component) => {
			registrations.push({ owner: options.name, options, component })
			return () => {}
		},
	},
	get: () => undefined,
}

plugin.apply(ctx)

// ---------------------------------------------------------------------------
// Registration assertions
// ---------------------------------------------------------------------------

check('inserted one style tag', styleTag !== null)
check('style tag carries the plugin marker', styleTag?.textContent?.includes('.dshsessionhub-item'), '')
check('registered a zh + en dictionary', dictionaries.length === 1 && dictionaries[0][0] === 'dshPurge',
	JSON.stringify(dictionaries.map((d) => d[0])))
check('dictionary has both locales', dictionaries[0]?.[1]?.zh !== undefined && dictionaries[0]?.[1]?.en !== undefined)

const rowEntry = registrations.find((r) => r.owner === 'sidebar.workspaces.session.menu.item')
const dialogEntry = registrations.find((r) => r.owner === 'shell.overlay')

check('registered exactly one menu row', registrations.filter((r) => r.owner === 'sidebar.workspaces.session.menu.item').length === 1)
check('menu row uses order 500 (below archive 400)', rowEntry?.options?.order === 500, String(rowEntry?.options?.order))
check('menu row id is namespaced', rowEntry?.options?.id === 'dsh-session-hub.delete', String(rowEntry?.options?.id))
check('menu row declares the locale namespace', rowEntry?.options?.locale === 'dshPurge')
check('registered a shell.overlay dialog', dialogEntry !== undefined)
check('dialog lives outside the menu row (row unmounts with it)', dialogEntry?.owner !== rowEntry?.owner)

// ---------------------------------------------------------------------------
// Row rendering
// ---------------------------------------------------------------------------

/** Translate using the plugin's own dictionary. */
const dict = dictionaries[0][1].zh
const t = (key, params) => {
	let text = dict[key] ?? key
	if (params !== undefined) text = text.replace(/\{(\w+)\}/g, (_m, name) => String(params[name] ?? ''))
	return text
}

/**
 * Collect every host element in a descriptor tree, resolving function
 * components and Fragments the way React would.
 */
function walk(node, out = []) {
	if (node === null || node === undefined || typeof node === 'boolean') return out
	if (Array.isArray(node)) { for (const child of node) walk(child, out); return out }
	if (typeof node !== 'object') return out
	if (node.type === FRAGMENT) { walk(node.props?.children, out); return out }
	if (typeof node.type === 'function') {
		walk(node.type({ ...node.props }), out)
		return out
	}
	if (node.type !== undefined) out.push(node)
	walk(node.props?.children, out)
	return out
}

/** Build the row's injected props for one occurrence. */
function renderRow({ archived, menu = [] }) {
	const injected = rowEntry.options.inject()
	const props = {
		sessionId: 'session-test',
		displayTitle: '示例会话',
		useMenuOpenState: () => [true, (next) => menu.push(next)],
		useWorkspaces: (selector) => selector({ archivedSessionIds: archived ? ['session-test'] : [] }),
		t,
		...injected,
	}
	return { tree: rowEntry.component(props), menu }
}

const normal = renderRow({ archived: false })
const normalButtons = walk(normal.tree).filter((el) => el.type === 'button')
check('row renders exactly one button', normalButtons.length === 1, `${normalButtons.length} buttons`)
check('row button is a menuitem', normalButtons[0]?.props?.role === 'menuitem')
check('row button is type=button', normalButtons[0]?.props?.type === 'button')
const normalLabels = walk(normal.tree).filter((el) => el.type === 'span' && el.props?.className === 'dshsessionhub-item-label')
check('normal row reads 删除会话', normalLabels[0]?.props?.children === '删除会话', String(normalLabels[0]?.props?.children))
check('row is visually destructive', String(normalButtons[0]?.props?.className).includes('dshsessionhub-item-danger'))

const archivedRow = renderRow({ archived: true })
const archivedLabels = walk(archivedRow.tree).filter((el) => el.type === 'span' && el.props?.className === 'dshsessionhub-item-label')
check('archived row reads 删除归档', archivedLabels[0]?.props?.children === '删除归档', String(archivedLabels[0]?.props?.children))

// Click behaviour: close the menu first, then open the dialog.
normalButtons[0].props.onClick()
check('click closes the menu first', normal.menu.includes(false), JSON.stringify(normal.menu))

// ---------------------------------------------------------------------------
// Dialog behaviour
// ---------------------------------------------------------------------------

const injected = dialogEntry.options.inject()
const requestStore = injected.requestStore
const noticeStore = injected.noticeStore
/** Records every settle call, so a dropped prop cannot pass unnoticed. */
const settleCalls = []
const dialogProps = {
	requestStore,
	noticeStore,
	t,
	// Mirrors production: settle is async and reports whether the row left.
	settle: async (sessionId, result) => { settleCalls.push([sessionId, result]); return true },
}

// The row click above already filed a request, so clear it to test the empty case.
requestStore.set(null)
noticeStore.set(null)
check('dialog renders no dialog with no request', dialogEntry.component(dialogProps) === null
	|| walk(dialogEntry.component(dialogProps)).find((el) => el.props?.role === 'dialog') === undefined)

let ran = 0
requestStore.set({ sessionId: 'session-test', displayTitle: '示例会话', run: async () => { ran++; return { ok: true } } })

const dialogTree = dialogEntry.component(dialogProps)
check('dialog renders once a request is pending', dialogTree !== null)
const dialogEls = walk(dialogTree)
const dialogRoot = dialogEls.find((el) => el.props?.role === 'dialog')
check('dialog has role=dialog and aria-modal', dialogRoot?.props?.['aria-modal'] === 'true')
check('dialog is titled', dialogRoot?.props?.['aria-label'] === '永久删除这个会话？', String(dialogRoot?.props?.['aria-label']))
const dialogText = JSON.stringify(dialogEls.map((el) => el.props?.children))
check('dialog names the session in its description', dialogText.includes('示例会话'))

const buttons = dialogEls.filter((el) => el.type === 'button')
const confirm = buttons.find((el) => el.props?.children === '确认删除')
const cancel = buttons.find((el) => el.props?.children === '取消')
check('dialog offers 确认删除 and 取消', confirm !== undefined && cancel !== undefined)
check('confirm button is destructive', String(confirm?.props?.className).includes('dshsessionhub-button-danger'))
check('cancel is the initial focus target', cancel?.props?.['data-modal-autofocus'] === '')

const styles = String(styleTag.textContent)
check('dialog styles are present', styles.includes('.dshsessionhub-modal-dialog') && styles.includes('.dshsessionhub-modal-mask'))
check('styles use theme tokens', styles.includes('var(--dsw-alias-'))
check('no class name leaks an unprefixed selector', !/\.(item|modal-root|button)\s*\{/.test(styles))

// Confirm: runs the Host call, clears the request, then settles the UI.
confirm.props.onClick()
await new Promise((resolve) => setTimeout(resolve, 0))
check('confirm invokes the Host operation', ran === 1, `ran=${ran}`)
check('confirm clears the pending request', requestStore.getSnapshot() === null)
// Regression: `settle` is injected on the shell.overlay entry and must reach
// the form through the dialog. Dropping it left the deleted row in the sidebar,
// so the user could click a stale row and get "session not found".
check('confirm calls settle so the sidebar drops the deleted row',
	settleCalls.length === 1 && settleCalls[0][0] === 'session-test',
	`settleCalls=${JSON.stringify(settleCalls)}`)

// A throwing settle must not surface as a failed deletion.
settleCalls.length = 0
const throwing = {
	requestStore,
	noticeStore,
	t,
	settle: async () => { throw new Error('refresh exploded') },
}
requestStore.set({ sessionId: 'session-test', displayTitle: '示例会话', run: async () => ({ ok: true }) })
const throwingEls = walk(throwing && dialogEntry.component(throwing))
const throwingConfirm = throwingEls.filter((el) => el.type === 'button').find((el) => el.props?.children === '确认删除')
throwingConfirm.props.onClick()
await new Promise((resolve) => setTimeout(resolve, 0))
const afterThrow = walk(dialogEntry.component(throwing))
check('a throwing settle does not leave an error in the dialog',
	!JSON.stringify(afterThrow.map((el) => el.props?.children)).includes('refresh exploded'))
check('a throwing settle still clears the request', requestStore.getSnapshot() === null)

// ---------------------------------------------------------------------------
// The notice: a deleted session the Host still holds cannot lose its row, so the
// UI must say so instead of closing silently on a row that stays.
// ---------------------------------------------------------------------------

/** Click 确认删除 in whatever dialog the current props render. */
async function confirmDialog(props) {
	const buttons = walk(dialogEntry.component(props)).filter((el) => el.type === 'button')
	buttons.find((el) => el.props?.children === '确认删除').props.onClick()
	// The success chain is `run().then(async …)`, so draining takes several
	// microtask turns: the run promise, then the awaited settle.
	for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0))
}

// (a) The row really left: no notice.
noticeStore.set(null)
requestStore.set({ sessionId: 'session-test', displayTitle: '示例会话', run: async () => ({ ok: true, wasLive: false }) })
await confirmDialog(dialogProps)
check('a fully removed row raises no notice', noticeStore.getSnapshot() === null,
	String(noticeStore.getSnapshot()))

// (b) The Host still holds it: the notice must appear and name the restart.
noticeStore.set(null)
requestStore.set({ sessionId: 'session-test', displayTitle: '示例会话', run: async () => ({ ok: true, wasLive: true }) })
await confirmDialog({ ...dialogProps, settle: async () => false })
check('a host-held row raises the notice', noticeStore.getSnapshot() === 'session-test',
	String(noticeStore.getSnapshot()))
const noticeEls = walk(dialogEntry.component({ requestStore, noticeStore, t }))
const noticeText = JSON.stringify(noticeEls.map((el) => el.props?.children))
check('the notice explains the row stays and a restart clears it',
	noticeText.includes('重启') && noticeText.includes('记录已删除'),
	noticeText.slice(0, 200))
check('the notice can be dismissed',
	noticeEls.filter((el) => el.type === 'button').some((el) => el.props?.children === '知道了'))
noticeStore.set(null)

// ---------------------------------------------------------------------------
// Hardening 04: delete request timeout surfaces an actionable error and lets
// the user close/retry instead of hanging forever in "Deleting…".
// ---------------------------------------------------------------------------
{
	const prevFetch = globalThis.fetch
	const prevTimeout = globalThis.__DSH_SESSION_HUB_DELETE_TIMEOUT_MS__
	let sawSignal = false
	globalThis.__DSH_SESSION_HUB_DELETE_TIMEOUT_MS__ = 25
	globalThis.fetch = (_url, init) => new Promise((_resolve, reject) => {
		if (init?.signal) {
			sawSignal = true
			init.signal.addEventListener('abort', () => {
				const err = new Error('The operation was aborted')
				err.name = 'AbortError'
				reject(err)
			})
		}
	})
	try {
		rowEntry.options.inject().requestDelete('session-timeout', '超时会话')
		const pendingReq = requestStore.getSnapshot()
		const timeoutDialogProps = { ...dialogProps, requestStore }
		const stateBase = stateSlots.length
		const buttons = walk(dialogEntry.component(timeoutDialogProps)).filter((el) => el.type === 'button')
		buttons.find((el) => el.props?.children === '确认删除').props.onClick()
		await new Promise((resolve) => setTimeout(resolve, 60))
		const deletingState = stateSlots[stateBase]
		const errorState = String(stateSlots[stateBase + 1] ?? '')
		const cancelBtn = buttons.find((el) => el.props?.children === '取消')
		check('REGRESSION: delete fetch receives an AbortSignal for timeout', sawSignal === true)
		check('REGRESSION: timed-out delete surfaces a clear alert mentioning host execution and checking the list',
			errorState.includes('超时') && errorState.includes('可能已在宿主执行') && errorState.includes('核对会话列表'),
			errorState)
		check('REGRESSION: timed-out dialog exits deleting state and keeps request open for close/retry',
			deletingState === false && requestStore.getSnapshot()?.sessionId === 'session-timeout'
			&& pendingReq?.sessionId === 'session-timeout',
			JSON.stringify({ deletingState, current: requestStore.getSnapshot()?.sessionId }))
		cancelBtn?.props?.onClick()
		check('timed-out dialog closes when Cancel is clicked', requestStore.getSnapshot() === null)
	} finally {
		globalThis.fetch = prevFetch
		if (prevTimeout === undefined) delete globalThis.__DSH_SESSION_HUB_DELETE_TIMEOUT_MS__
		else globalThis.__DSH_SESSION_HUB_DELETE_TIMEOUT_MS__ = prevTimeout
	}
}

// ---------------------------------------------------------------------------
// Pre-delete impact preview & upfront running-session guard
// ---------------------------------------------------------------------------
{
	requestStore.set({
		sessionId: 'session-preview',
		displayTitle: '预览会话',
		run: async () => ({ ok: true }),
		preview: { running: false, totalBytes: 1536 * 1024, cascadeCount: 2, runningCascadeCount: 1 },
	})
	const els = walk(dialogEntry.component(dialogProps))
	const previewEl = els.find((el) => el.props?.className === 'dshsessionhub-preview')
	const previewText = String(previewEl?.props?.children ?? '')
	const confirmBtn = els.filter((el) => el.type === 'button').find((el) => el.props?.children === '确认删除')
	check('preview renders estimated reclaimable space and cascade counts',
		previewText.includes('1.5 MB') && previewText.includes('2 个子代理') && previewText.includes('1 个仍在运行'),
		previewText)
	check('confirm button stays enabled for an idle session preview', confirmBtn?.props?.disabled === false)

	requestStore.set({
		sessionId: 'session-running-preview',
		displayTitle: '运行中会话',
		run: async () => ({ ok: true }),
		preview: { running: true, totalBytes: 2048, cascadeCount: 0, runningCascadeCount: 0 },
	})
	const runningEls = walk(dialogEntry.component(dialogProps))
	const alertEl = runningEls.find((el) => el.props?.role === 'alert')
	const runningConfirm = runningEls.filter((el) => el.type === 'button').find((el) => el.props?.children === '确认删除')
	check('REGRESSION: running preview warns upfront in the dialog',
		String(alertEl?.props?.children ?? '').includes('仍在运行'),
		String(alertEl?.props?.children ?? ''))
	check('REGRESSION: running preview disables the confirm button',
		runningConfirm?.props?.disabled === true,
		String(runningConfirm?.props?.disabled))
	requestStore.set(null)
}

// ---------------------------------------------------------------------------

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
	console.log('FAILURES:\n' + failed.map((f) => '  - ' + f.name + ' ' + f.detail).join('\n'))
	process.exitCode = 1
}
