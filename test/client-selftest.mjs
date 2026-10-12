/**
 * Offline test of dsh-purge's Client half.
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
	// Recorded rather than run: the page's first-mount effect reaches the Host,
	// and the test drives that call itself so it can assert what was posted.
	useEffect(fn) { componentEffects.push(fn) },
	useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
}

/** Effects registered by components, in mount order. */
const componentEffects = []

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
check('factory id equals the package name', registration?.id === '@local/dsh-purge', String(registration?.id))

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
/** Every Host call the plugin makes, as {route, body}. */
const requests = []
/** Answers the plugin's Host calls, keyed by action. */
const hostAnswers = {}
globalThis.fetch = async (route, init) => {
	const body = JSON.parse(init.body)
	requests.push({ route, body })
	// The one-row delete has its own route and carries no `action`; everything
	// else is multiplexed through the management route by action name.
	const answer = body.action === undefined && String(route).endsWith('.delete')
		? hostAnswers.singleDelete
		: hostAnswers[body.action]
	if (answer === undefined) throw new Error('unexpected Host call: ' + body.action)
	const payload = typeof answer === 'function' ? answer(body) : answer
	if (payload instanceof Error) {
		return { status: 500, json: async () => ({ ok: false, message: payload.message }) }
	}
	return { status: 200, json: async () => ({ ok: true, ...payload }) }
}
globalThis.window.confirm = () => true

/** A session catalog shaped like the harness's, for title lookup. */
const catalogById = {
	'session-test': { displayTitle: '示例会话', cwd: 'C:/work' },
	'session-orphan': { displayTitle: '孤儿会话', cwd: 'C:/work' },
}
let refreshCount = 0
const removedIds = []
/** Set to the real `t` once the dictionary is loaded; used by locale.bind. */
let tRef = (key) => key
const sessionsStub = {
	list: { getSnapshot: () => ({ ids: Object.keys(catalogById), byId: catalogById }) },
	handleSessionRemoved: async (id) => { removedIds.push(id) },
	refresh: async () => { refreshCount++ },
}

const ctx = {
	effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
	locale: {
		register: (ns, dicts) => { dictionaries.push([ns, dicts]); return () => {} },
		bind: () => (key, params) => tRef(key, params),
	},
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
	get: (name) => (name === 'sessions' ? sessionsStub : undefined),
}

plugin.apply(ctx)

// ---------------------------------------------------------------------------
// Registration assertions
// ---------------------------------------------------------------------------

check('inserted one style tag', styleTag !== null)
check('style tag carries the plugin marker', styleTag?.textContent?.includes('.dshpurge-item'), '')
check('registered a zh + en dictionary', dictionaries.length === 1 && dictionaries[0][0] === 'dshPurge',
	JSON.stringify(dictionaries.map((d) => d[0])))
check('dictionary has both locales', dictionaries[0]?.[1]?.zh !== undefined && dictionaries[0]?.[1]?.en !== undefined)

const menuRows = registrations.filter((r) => r.owner === 'sidebar.workspaces.session.menu.item')
const rowEntry = menuRows.find((r) => r.options?.id === 'dsh-purge.delete')
const manageRowEntry = menuRows.find((r) => r.options?.id === 'dsh-purge.manage')
const overlayEntries = registrations.filter((r) => r.owner === 'shell.overlay')
const dialogEntry = overlayEntries.find((r) => r.options?.id === 'dsh-purge.confirm')
const manageEntry = overlayEntries.find((r) => r.options?.id === 'dsh-purge.manage')

// Two rows, not one button inside a row: the menu's keyboard walk reads
// `button[role="menuitem"]` out of the DOM, so a second action in the same row
// would be invisible to it.
check('registered exactly two menu rows', menuRows.length === 2, JSON.stringify(menuRows.map((r) => r.options?.id)))
check('the delete row uses order 500 (below archive 400)', rowEntry?.options?.order === 500, String(rowEntry?.options?.order))
check('the manage row sits between archive and delete', manageRowEntry?.options?.order === 450, String(manageRowEntry?.options?.order))
check('menu row ids are namespaced',
	rowEntry?.options?.id === 'dsh-purge.delete' && manageRowEntry?.options?.id === 'dsh-purge.manage',
	JSON.stringify(menuRows.map((r) => r.options?.id)))
check('menu rows declare the locale namespace',
	rowEntry?.options?.locale === 'dshPurge' && manageRowEntry?.options?.locale === 'dshPurge')
check('registered the confirmation dialog and the batch dialog',
	dialogEntry !== undefined && manageEntry !== undefined)
check('dialogs live outside the menu row (row unmounts with it)',
	overlayEntries.every((entry) => entry.owner !== 'sidebar.workspaces.session.menu.item'))
// The settings page this plugin used to ship is gone: `settings.section` must
// have no occupant of ours left, or the page would come back with no menus.
check('no settings.section page is registered', registrations.every((r) => r.owner !== 'settings.section'),
	JSON.stringify(registrations.map((r) => r.owner)))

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
tRef = t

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
const normalLabels = walk(normal.tree).filter((el) => el.type === 'span' && el.props?.className === 'dshpurge-item-label')
check('normal row reads 移到回收站', normalLabels[0]?.props?.children === '移到回收站', String(normalLabels[0]?.props?.children))
check('row is visually destructive', String(normalButtons[0]?.props?.className).includes('dshpurge-item-danger'))

const archivedRow = renderRow({ archived: true })
const archivedLabels = walk(archivedRow.tree).filter((el) => el.type === 'span' && el.props?.className === 'dshpurge-item-label')
check('archived row reads 移到回收站', archivedLabels[0]?.props?.children === '移到回收站', String(archivedLabels[0]?.props?.children))

// Click behaviour: close the menu first, then open the dialog.
normalButtons[0].props.onClick()
check('click closes the menu first', normal.menu.includes(false), JSON.stringify(normal.menu))

// The second row opens the batch dialog. It must be its own registration:
// a second button inside the row above would be unreachable to the menu's
// keyboard walk.
{
	const menu = []
	const tree = manageRowEntry.component({
		sessionId: 'session-test',
		displayTitle: '示例会话',
		useMenuOpenState: () => [true, (next) => menu.push(next)],
		...manageRowEntry.options.inject(),
		t,
	})
	const els = walk(tree)
	const buttons = els.filter((el) => el.type === 'button')
	check('the manage row renders exactly one button', buttons.length === 1, `${buttons.length} buttons`)
	check('the manage row is a menuitem', buttons[0]?.props?.role === 'menuitem')
	const labels = els.filter((el) => el.type === 'span' && el.props?.className === 'dshpurge-item-label')
	check('the manage row reads 批量管理…', labels[0]?.props?.children === '批量管理…', String(labels[0]?.props?.children))
	// Not destructive: bulk management is a list, not a delete.
	check('the manage row is not styled as destructive',
		!String(buttons[0]?.props?.className).includes('dshpurge-item-danger'), String(buttons[0]?.props?.className))
	buttons[0].props.onClick()
	check('clicking the manage row closes the menu first', menu.includes(false), JSON.stringify(menu))
}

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
check('dialog is titled', dialogRoot?.props?.['aria-label'] === '把这个会话移到回收站？', String(dialogRoot?.props?.['aria-label']))
const dialogText = JSON.stringify(dialogEls.map((el) => el.props?.children))
check('dialog names the session in its description', dialogText.includes('示例会话'))

const buttons = dialogEls.filter((el) => el.type === 'button')
const confirm = buttons.find((el) => el.props?.children === '移到回收站')
const cancel = buttons.find((el) => el.props?.children === '取消')
check('dialog offers 移到回收站 and 取消', confirm !== undefined && cancel !== undefined)
check('confirm button is destructive', String(confirm?.props?.className).includes('dshpurge-button-danger'))
check('cancel is the initial focus target', cancel?.props?.['data-modal-autofocus'] === '')

const styles = String(styleTag.textContent)
check('dialog styles are present', styles.includes('.dshpurge-modal-dialog') && styles.includes('.dshpurge-modal-mask'))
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
const throwingConfirm = throwingEls.filter((el) => el.type === 'button').find((el) => el.props?.children === '移到回收站')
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

/** Click 移到回收站 in whatever dialog the current props render. */
async function confirmDialog(props) {
	const buttons = walk(dialogEntry.component(props)).filter((el) => el.type === 'button')
	buttons.find((el) => el.props?.children === '移到回收站').props.onClick()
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
// It has to say BOTH that the files are already in the trash and that the row
// only clears on a restart, because that is the only honest description of a
// session whose eviction failed.
noticeStore.set(null)
requestStore.set({ sessionId: 'session-test', displayTitle: '示例会话', run: async () => ({ ok: true, wasLive: true }) })
await confirmDialog({ ...dialogProps, settle: async () => false })
check('a host-held row raises the notice', noticeStore.getSnapshot() === 'session-test',
	String(noticeStore.getSnapshot()))
const noticeEls = walk(dialogEntry.component({ requestStore, noticeStore, t }))
const noticeText = JSON.stringify(noticeEls.map((el) => el.props?.children))
check('the notice explains the row stays and a restart clears it',
	noticeText.includes('重启') && noticeText.includes('回收站'),
	noticeText.slice(0, 200))
check('the notice can be dismissed',
	noticeEls.filter((el) => el.type === 'button').some((el) => el.props?.children === '知道了'))
noticeStore.set(null)

// ---------------------------------------------------------------------------
// The batch dialog
// ---------------------------------------------------------------------------

/** Let every already-queued microtask settle (the Host calls are promise chains). */
async function drain() {
	for (let index = 0; index < 12; index++) await Promise.resolve()
}

const manageInjected = manageEntry.options.inject()
check('the dialog receives every Host operation it needs',
	['store', 'openManager', 'closeManager', 'setTab', 'toggleSelect', 'setSelection', 'trashSelected', 'restoreEntry', 'purgeEntry', 'emptyTrash']
		.every((name) => typeof manageInjected[name] !== 'undefined'),
	JSON.stringify(Object.keys(manageInjected)))

/** One Host answer set covering everything the dialog asks for. */
const hostList = {
	sessions: [
		{ sessionId: 'session-test', cwd: 'C:/work', createdAt: 1000, sizeBytes: 2048, live: false, orphan: false },
		{ sessionId: 'session-orphan', cwd: 'C:/work', createdAt: 900, sizeBytes: 512, live: false, orphan: true, origin: 'subagent', parentSession: 'session-gone' },
		// A subagent whose parent is still there: it is a subagent but NOT an
		// orphan, so it is the only row that can show the orphan badge is keyed on
		// the orphan flag rather than on `origin === 'subagent'`.
		{ sessionId: 'session-child', cwd: 'C:/work', createdAt: 850, sizeBytes: 128, live: false, orphan: false, origin: 'subagent', parentSession: 'session-test' },
		// A running session. The Host refuses to trash it, so the dialog must
		// leave it out of select-all rather than queue a guaranteed failure.
		{ sessionId: 'session-live', cwd: 'C:/spike-project', createdAt: 800, sizeBytes: 64, live: true, orphan: false },
	],
	trash: [{ entryId: '00000000000001-000-session-trashed', sessionId: 'session-trashed', title: '已删除会话', trashedAt: 1200, sizeBytes: 4096 }],
}
hostAnswers.list = hostList
hostAnswers.deleteMany = { results: [{ sessionId: 'session-test', ok: true }], total: 1, failed: 0, succeeded: 1 }
hostAnswers.restore = { sessionId: 'session-trashed' }
hostAnswers.purgeTrash = { removed: true }
hostAnswers.emptyTrash = { purged: ['00000000000001-000-session-trashed'] }

const manageProps = {
	...manageInjected,
	// Titles live in the Client catalog, never in the Host's session header.
	useSessions: (selector) => selector({ byId: catalogById }),
	t,
}

/** Render the dialog once and return its host elements plus their text. */
function renderDialog() {
	const els = walk(manageEntry.component(manageProps))
	return { els, text: JSON.stringify(els.map((el) => el.props?.children)) }
}

/** Find one button by its label. */
function button(els, label) {
	return els.filter((el) => el.type === 'button').find((el) => el.props?.children === label)
}

/** Whether an exact string is rendered anywhere. */
function rendersText(els, text) {
	return els.some((el) => el.props?.children === text)
}

/** How many times a label is rendered. */
const badgeCount = (els, label) => els.filter((el) => el.props?.children === label).length

// `text` is a JSON dump of every element's children, so it also contains the raw
// row objects the dialog was handed — a bare `text.includes('C:/work')` would
// pass even if the subtitle were never rendered, because the unmounted row
// object still carries `cwd`. These two read the rendered nodes instead.
/** The title of each rendered session row. */
const rowTitles = (els) => els
	.filter((el) => el.props?.className === 'dshpurge-row-main')
	.map((el) => (Array.isArray(el.props.children) ? el.props.children[0] : el.props.children))
/** The subtitle line of each rendered session row. */
const rowSubtitles = (els) => els
	.filter((el) => el.props?.className === 'dshpurge-row-sub')
	.map((el) => String(el.props.children))

// Closed until a menu row opens it. The store outlives the row, so `open` is
// the only thing that decides whether the shell renders anything.
manageInjected.closeManager()
check('the dialog renders nothing while it is closed', manageEntry.component(manageProps) === null)

await manageInjected.openManager()
await drain()
const listRequest = requests.find((r) => r.body.action === 'list')
check('opening the dialog asks the Host for the list', listRequest !== undefined,
	JSON.stringify(requests.map((r) => r.body.action)))
check('the list request goes to the management route', listRequest?.route === 'api/dsh-purge.api', String(listRequest?.route))

const opened = renderDialog()
check('the dialog names itself', opened.text.includes('批量管理'))
check('a loaded row shows its catalog title', rowTitles(opened.els).includes('示例会话'), JSON.stringify(rowTitles(opened.els)))
// A row with no catalog entry has no title to show, so the id is the honest
// fallback rather than a blank line. Asserted against the rendered row titles:
// the id also appears in the raw row object, so a substring test would pass
// even with no title rendered at all.
check('a row missing from the catalog falls back to its id', rowTitles(opened.els).includes('session-child'), JSON.stringify(rowTitles(opened.els)))
// The subtitle is the only place the working directory appears on screen.
check('a row subtitle carries its working directory', rowSubtitles(opened.els).some((line) => line.includes('C:/work')), JSON.stringify(rowSubtitles(opened.els)))
// The Host measures the log file; the dialog has to show that number.
check('the dialog shows the Host byte size', opened.text.includes('2.0 KB'), opened.text.slice(0, 400))
check('a running row is shown with its badge', opened.text.includes('运行中'))
check('the dialog offers both the catalog and the trash', opened.text.includes('会话') && opened.text.includes('回收站'))
check('the dialog reports how much is selected', opened.text.includes('共 4 个，已选 0 个'), opened.text.slice(0, 300))

// Badges are keyed per flag, not per row kind. Two rows are subagents
// (session-orphan, session-child) but only one of them is an orphan, and only
// one row of any kind is live — so a badge that fired on the wrong predicate
// would render too many of itself.
check('the orphan badge appears on the orphan and nowhere else', badgeCount(opened.els, '孤儿') === 1,
	`orphan badges=${badgeCount(opened.els, '孤儿')}`)
check('every subagent row is badged as a subagent', badgeCount(opened.els, '子代理') === 2,
	`subagent badges=${badgeCount(opened.els, '子代理')}`)
check('the live badge appears on the live row and nowhere else', badgeCount(opened.els, '运行中') === 1,
	`live badges=${badgeCount(opened.els, '运行中')}`)

// Ticking one row is the smallest unit of the feature, and it has to reach the
// Host on its own — not as part of a select-all.
{
	const box = opened.els.filter((el) => el.type === 'input' && el.props?.type === 'checkbox')
		.find((el) => el.props?.['aria-label'] === '示例会话')
	check('each session row offers a tick', box !== undefined)
	box?.props?.onChange({ target: { checked: true } })
	const ticked = renderDialog()
	check('ticking a row counts it as selected', ticked.text.includes('已选 1 个'), ticked.text.slice(0, 300))
	await button(ticked.els, '把选中的移到回收站')?.props?.onClick()
	await drain()
	const batch = requests.filter((r) => r.body.action === 'deleteMany').pop()
	check('one ticked row is sent as a batch of one',
		JSON.stringify(batch?.body?.sessionIds) === '["session-test"]', JSON.stringify(batch?.body?.sessionIds))
}

// Select-all is the shortcut, and it must respect what the Host will refuse.
await manageInjected.openManager()
await drain()
const selectAll = button(renderDialog().els, '全选')
check('the dialog offers select-all', selectAll !== undefined)
selectAll?.props?.onClick()
const afterSelect = renderDialog()
check('select-all skips the running row, which cannot be trashed', afterSelect.text.includes('已选 3 个'), afterSelect.text.slice(0, 300))

await button(afterSelect.els, '把选中的移到回收站')?.props?.onClick()
await drain()
// The last batch, not the first: the tick-one-row case above already posted one.
const batchRequest = requests.filter((r) => r.body.action === 'deleteMany').pop()
check('the batch is sent as one Host call', batchRequest !== undefined,
	JSON.stringify(requests.map((r) => r.body.action)))
const batchIds = batchRequest?.body?.sessionIds ?? []
check('the batch carries exactly the selected ids',
	['session-test', 'session-orphan', 'session-child'].every((id) => batchIds.includes(id)) && batchIds.length === 3,
	JSON.stringify(batchIds))
check('a trashed row is dropped from the Client catalog too', removedIds.includes('session-test'), JSON.stringify(removedIds))
check('the batch result is reported in the dialog',
	renderDialog().text.includes('成功 1 个，失败 0 个'), renderDialog().text.slice(0, 300))
check('the selection is cleared after the batch', renderDialog().text.includes('已选 0 个'))

// The trash half. The settings page is gone, so this dialog is the plugin's
// only route back for a trashed session — an assertion about the tab is an
// assertion that undo still has a home.
manageInjected.setTab('trash')
const trashView = renderDialog()
// Same trap as the session rows: the raw trash entry object carries its title,
// so the rendered node is what has to be checked.
check('the trash tab lists a trashed session with its title', rendersText(trashView.els, '已删除会话'), trashView.text.slice(0, 400))
check('the trash tab reports how many are in the trash', trashView.text.includes('回收站里有 1 个会话'))
check('a trashed row offers restore and permanent delete',
	button(trashView.els, '恢复') !== undefined && button(trashView.els, '彻底删除') !== undefined,
	JSON.stringify(trashView.els.filter((el) => el.type === 'button').map((el) => el.props?.children)))
check('the trash tab offers emptying the whole trash', button(trashView.els, '清空回收站') !== undefined)

// Restoring puts the row back into the catalog.
const refreshesBefore = refreshCount
await button(trashView.els, '恢复')?.props?.onClick()
await drain()
check('restore posts the entry id',
	requests.some((r) => r.body.action === 'restore' && r.body.entryId === '00000000000001-000-session-trashed'),
	JSON.stringify(requests.filter((r) => r.body.action === 'restore')))
check('restore refreshes the catalog so the row comes back', refreshCount > refreshesBefore)

// Permanent deletion asks first, then posts.
const confirmCalls = []
globalThis.window.confirm = (message) => { confirmCalls.push(message); return true }
await button(renderDialog().els, '彻底删除')?.props?.onClick()
await drain()
check('permanent delete asks for confirmation first', confirmCalls.length === 1, JSON.stringify(confirmCalls))
check('permanent delete posts the entry id', requests.some((r) => r.body.action === 'purgeTrash'))
await button(renderDialog().els, '清空回收站')?.props?.onClick()
await drain()
check('emptying the trash asks too', confirmCalls.length === 2)
check('emptying the trash posts the action', requests.some((r) => r.body.action === 'emptyTrash'))

// A refusal is shown in the dialog instead of thrown: the dialog keeps its
// shape and the user gets the Host's own reason.
manageInjected.setTab('sessions')
hostAnswers.list = new Error('宿主拒绝了这个请求')
await manageInjected.openManager()
await drain()
const errorText = renderDialog().text
check('a Host refusal is shown in the dialog', errorText.includes('宿主拒绝了这个请求'), errorText.slice(0, 300))
hostAnswers.list = hostList

// ---------------------------------------------------------------------------

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
	console.log('FAILURES:\n' + failed.map((f) => '  - ' + f.name + ' ' + f.detail).join('\n'))
	process.exitCode = 1
}
