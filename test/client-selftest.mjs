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

const rowEntry = registrations.find((r) => r.owner === 'sidebar.workspaces.session.menu.item')
const dialogEntry = registrations.find((r) => r.owner === 'shell.overlay')

check('registered exactly one menu row', registrations.filter((r) => r.owner === 'sidebar.workspaces.session.menu.item').length === 1)
check('menu row uses order 500 (below archive 400)', rowEntry?.options?.order === 500, String(rowEntry?.options?.order))
check('menu row id is namespaced', rowEntry?.options?.id === 'dsh-purge.delete', String(rowEntry?.options?.id))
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
// The settings page
// ---------------------------------------------------------------------------

/** Let every already-queued microtask settle (the Host calls are promise chains). */
async function drain() {
	for (let index = 0; index < 12; index++) await Promise.resolve()
}

const sectionEntry = registrations.find((r) => r.owner === 'settings.section')
check('registered a settings.section page', sectionEntry !== undefined)
check('the page uses our own section id', sectionEntry?.options?.id === 'dsh-purge-sessions', String(sectionEntry?.options?.id))
check('the page sorts after every shipped page', sectionEntry?.options?.order === 900, String(sectionEntry?.options?.order))
check('the nav label is a thunk, so it follows the locale', typeof sectionEntry?.options?.label === 'function'
	&& sectionEntry.options.label() === '会话管理', String(sectionEntry?.options?.label?.()))
check('the page declares the locale namespace', sectionEntry?.options?.locale === 'dshPurge')

const panelInjected = sectionEntry.options.inject()
check('the page receives every Host operation it needs',
	['managerStore', 'loadManager', 'annotate', 'trashOne', 'trashSelected', 'restoreEntry', 'purgeEntry', 'emptyTrash', 'saveSettings', 'cleanNow']
		.every((name) => typeof panelInjected[name] !== 'undefined'))

/** One Host answer set covering everything the page asks for. */
const hostList = {
	sessions: [
		{ sessionId: 'session-test', cwd: 'C:/work', createdAt: 1000, sizeBytes: 2048, live: false, orphan: false },
		{ sessionId: 'session-orphan', cwd: 'C:/work', createdAt: 900, sizeBytes: 512, live: false, orphan: true, origin: 'subagent', parentSession: 'session-gone' },
		// A subagent whose parent is still there: it is a subagent but NOT an
		// orphan, so it is the only row that can show the orphan badge is keyed on
		// the orphan flag rather than on `origin === 'subagent'`.
		{ sessionId: 'session-child', cwd: 'C:/work', createdAt: 850, sizeBytes: 128, live: false, orphan: false, origin: 'subagent', parentSession: 'session-test' },
		// A cwd of its own, so a path-shaped query has exactly one row to match:
		// every other row shares `C:/work`, which would make a path assertion
		// pass even for an implementation that only matched titles.
		{ sessionId: 'session-live', cwd: 'C:/spike-project', createdAt: 800, sizeBytes: 64, live: true, orphan: false },
	],
	annotations: { 'session-test': { tags: ['work'], note: 'note', priority: 2 } },
	settings: { autoCleanDays: 7 },
	trash: [{ entryId: '00000000000001-000-session-trashed', sessionId: 'session-trashed', title: '已删除会话', trashedAt: 1200, sizeBytes: 4096 }],
}
hostAnswers.list = hostList
hostAnswers.deleteMany = { results: [{ sessionId: 'session-test', ok: true }], total: 1, failed: 0, succeeded: 1 }
hostAnswers.delete = { sessionId: 'session-test', trashed: true, removedDirs: 1 }
// The single-row route carries no action, so it gets its own answer slot.
hostAnswers.singleDelete = { sessionId: 'session-orphan', trashed: true, removedDirs: 1 }
hostAnswers.annotate = { sessionId: 'session-test', annotation: { tags: ['work'], note: 'note', priority: 2 } }
hostAnswers.restore = { sessionId: 'session-trashed' }
hostAnswers.purgeTrash = { removed: true }
hostAnswers.emptyTrash = { purged: ['00000000000001-000-session-trashed'] }
hostAnswers.settings = { settings: { autoCleanDays: 7 } }
hostAnswers.cleanTrash = { purged: [] }

const panelProps = {
	...panelInjected,
	// Titles live in the Client catalog, never in the Host's session header.
	useSessions: (selector) => selector({ byId: catalogById }),
	t,
}

/** Render the page once and return its host elements plus their text. */
function renderPanel() {
	const els = walk(sectionEntry.component(panelProps))
	return { els, text: JSON.stringify(els.map((el) => el.props?.children)) }
}

/** The buttons the page offers, by label. */
function panelButtons(els) {
	return els.filter((el) => el.type === 'button')
}

/** Find one button by its label. */
function button(els, label) {
	return panelButtons(els).find((el) => el.props?.children === label)
}

// The first render happens before any Host call, so it can only show the
// loading state. Everything that depends on Host data is asserted after the
// list has been pulled.
const initial = renderPanel()
check('the page names itself', initial.text.includes('会话管理'))
check('the page explains that annotations never reach the model', initial.text.includes('不会写进会话日志'))
check('the page reports nothing until the Host answers', initial.text.includes('正在读取'))

// The first-mount effect is what actually pulls the list. React discards an
// effect's return value, so the effect cannot hand back its promise — the test
// drains the queue instead of awaiting it.
check('mounting the page asks the Host for the list', componentEffects.length > 0)
componentEffects[componentEffects.length - 1]()
await drain()
const listRequest = requests.find((r) => r.body.action === 'list')
check('the page requests the management list', listRequest !== undefined, JSON.stringify(requests.map((r) => r.body.action)))
check('the list request goes to the management route', listRequest?.route === 'api/dsh-purge.api', String(listRequest?.route))

// Re-render with the Host's answer in place.
const loaded = renderPanel()
check('a loaded row shows its catalog title', loaded.text.includes('示例会话'))
check('the page shows the Host byte size', loaded.text.includes('2.0 KB'), loaded.text.slice(0, 400))
check('a running row is shown with its badge', loaded.text.includes('运行中'))
check('the page offers every column header', ['选择', '会话', '占用', '创建时间', '标签 / 备注 / 优先级', '操作']
	.every((label) => loaded.text.includes(label)), loaded.text.slice(0, 400))
check('the trash table offers restore and permanent delete', loaded.text.includes('恢复') && loaded.text.includes('彻底删除'))
check('the retention window is shown', loaded.text.includes('回收站保留天数'))
// The label says the setting exists; this says the STORED value reached the
// field. Asserting only the label let `days: 0` pass.
const numberInput = loaded.els.find((el) => el.type === 'input' && el.props?.type === 'number')
check('the retention field carries the stored window', numberInput?.props?.value === '7', String(numberInput?.props?.value))

/** Whether an exact string is rendered anywhere on the page. */
function rendersText(els, text) {
	return els.some((el) => el.props?.children === text)
}

// A subagent row is hidden until it is asked for, and its orphan badge only
// then becomes visible — that flag is the whole reason the row is listed.
check('a subagent row is hidden by default', !rendersText(loaded.els, '孤儿会话'),
	JSON.stringify(loaded.els.filter((el) => String(el.props?.children).includes('孤儿')).map((el) => el.props?.children)))
const toggles = loaded.els.filter((el) => el.type === 'input' && el.props?.type === 'checkbox' && el.props?.['aria-label'] === undefined)
check('the page offers the subagent and orphan filters', toggles.length >= 2, String(toggles.length))
toggles[0]?.props?.onChange({ target: { checked: true } })
const withSubagents = renderPanel()
check('asking for subagents reveals the orphan', rendersText(withSubagents.els, '孤儿会话') && withSubagents.text.includes('孤儿'))

// Badges are keyed per flag, not per row kind. Two subagents are now on the
// page (session-orphan, session-child) but only one of them is an orphan, and
// only one row of any kind is live — so a badge that fired on the wrong
// predicate would render too many of itself.
const badgeCount = (els, label) => els.filter((el) => el.props?.children === label).length
check('the orphan badge appears on the orphan and nowhere else', badgeCount(withSubagents.els, '孤儿') === 1,
	`orphan badges=${badgeCount(withSubagents.els, '孤儿')}`)
check('every subagent row is badged as a subagent', badgeCount(withSubagents.els, '子代理') === 2,
	`subagent badges=${badgeCount(withSubagents.els, '子代理')}`)
check('the live badge appears on the live row and nowhere else', badgeCount(withSubagents.els, '运行中') === 1,
	`live badges=${badgeCount(withSubagents.els, '运行中')}`)

// Each filter must actually narrow the rows, not merely render a control.
// Only an assertion about the resulting row set can catch a filter that ignores
// its own value.
const selectBy = (els, label) => els.find((el) => el.type === 'select' && el.props?.['aria-label'] === label)
const tagSelect = selectBy(withSubagents.els, '标签')
check('the page offers a tag dropdown', tagSelect !== undefined)
tagSelect?.props?.onChange({ target: { value: 'work' } })
const tagFiltered = renderPanel()
check('picking a tag keeps only the rows carrying it',
	rendersText(tagFiltered.els, '示例会话') && !rendersText(tagFiltered.els, '孤儿会话'), tagFiltered.text.slice(0, 200))
tagSelect?.props?.onChange({ target: { value: '' } })

const prioritySelect = selectBy(renderPanel().els, '优先级')
prioritySelect?.props?.onChange({ target: { value: '2' } })
const priorityFiltered = renderPanel()
check('picking a priority keeps only the rows at it',
	rendersText(priorityFiltered.els, '示例会话') && !rendersText(priorityFiltered.els, '孤儿会话'),
	priorityFiltered.text.slice(0, 200))
prioritySelect?.props?.onChange({ target: { value: '' } })

// The orphans-only toggle is the second checkbox in the toolbar (the first is
// the subagent toggle, which is already on).
const orphansToggle = renderPanel().els
	.filter((el) => el.type === 'input' && el.props?.type === 'checkbox' && el.props?.['aria-label'] === undefined)[1]
orphansToggle?.props?.onChange({ target: { checked: true } })
const orphansOnly = renderPanel()
check('the orphans-only toggle drops the rows whose parent is still there',
	rendersText(orphansOnly.els, '孤儿会话') && !rendersText(orphansOnly.els, '示例会话'), orphansOnly.text.slice(0, 200))
orphansToggle?.props?.onChange({ target: { checked: false } })

// Selecting and trashing a batch: one Host call, and the row is settled.
const selectAll = button(withSubagents.els, '全选')
check('the page offers select-all', selectAll !== undefined)
selectAll?.props?.onClick()
const afterSelect = renderPanel()
check('select-all skips the running row, which cannot be trashed', afterSelect.text.includes('已选 3 个'), afterSelect.text.slice(0, 200))

const trashButton = button(afterSelect.els, '把选中的移到回收站')
check('the page offers a batch trash button', trashButton !== undefined,
	JSON.stringify(panelButtons(afterSelect.els).map((el) => el.props?.children)))
await trashButton?.props?.onClick()
await drain()
const batchRequest = requests.find((r) => r.body.action === 'deleteMany')
check('the batch is sent as one Host call', batchRequest !== undefined, JSON.stringify(requests.map((r) => r.body.action)))
const batchIds = batchRequest?.body?.sessionIds ?? []
check('the batch carries exactly the selected ids',
	['session-test', 'session-orphan', 'session-child'].every((id) => batchIds.includes(id)) && batchIds.length === 3,
	JSON.stringify(batchIds))
check('a trashed row is dropped from the Client catalog too', removedIds.includes('session-test'), JSON.stringify(removedIds))
check('the batch result is reported on the page', renderPanel().text.includes('成功 1 个，失败 0 个'), renderPanel().text.slice(0, 200))

// The row-level button is a second, independent path to the Host: it must send
// its own request and settle that one row, not merely repeat the batch.
{
	const before = removedIds.length
	const rowButton = button(renderPanel().els, '移到回收站')
	check('each row offers its own trash button', rowButton !== undefined,
		JSON.stringify(panelButtons(renderPanel().els).map((el) => el.props?.children)))
	await rowButton?.props?.onClick()
	await drain()
	const single = requests.filter((r) => r.body.action === undefined)
	check('the row button posts a single delete for that row',
		single.length > 0 && typeof single[single.length - 1].body.sessionId === 'string',
		JSON.stringify(single.map((r) => r.body.sessionId)))
	const settled = single[single.length - 1]?.body.sessionId
	check('the row button settles the very row it posted',
		removedIds.length > before && removedIds[removedIds.length - 1] === settled, JSON.stringify(removedIds))
}

// The search box is a behaviour, not just a rendered input: typing a title must
// actually narrow the table. Asserting only that the box exists let a filter
// that ignored its own query pass.
const searchBox = renderPanel().els.find((el) => el.type === 'input' && el.props?.type === 'search')
check('the page has a search box', searchBox !== undefined)
searchBox?.props?.onChange({ target: { value: '示例' } })
const searched = renderPanel()
check('typing a title narrows the table to that row',
	rendersText(searched.els, '示例会话') && !rendersText(searched.els, '孤儿会话') && searched.text.includes('共 1 个'),
	searched.text.slice(0, 300))
searchBox?.props?.onChange({ target: { value: '绝不会匹配的字符串' } })
check('a query that matches nothing empties the table', renderPanel().text.includes('没有符合条件'), renderPanel().text.slice(0, 200))
// Title-only matching would pass the two checks above, so the path and the id
// each get a query that only they can satisfy.
searchBox?.props?.onChange({ target: { value: 'spike-project' } })
const byPath = renderPanel()
check('a query matches the working directory too',
	rendersText(byPath.els, '运行中') && !rendersText(byPath.els, '示例会话'), byPath.text.slice(0, 300))
searchBox?.props?.onChange({ target: { value: 'session-child' } })
const byId = renderPanel()
check('a query matches the session id too',
	rendersText(byId.els, 'session-child') && !rendersText(byId.els, '示例会话'), byId.text.slice(0, 300))
searchBox?.props?.onChange({ target: { value: '' } })

// Annotations go to the plugin's own Host state, not to a session log.
await panelInjected.annotate('session-test', { tags: ['work'], note: 'n', priority: 1 })
check('annotate posts to the Host', requests.some((r) => r.body.action === 'annotate' && r.body.sessionId === 'session-test'),
	JSON.stringify(requests.filter((r) => r.body.action === 'annotate')))

// Restoring puts the row back into the catalog.
await panelInjected.restoreEntry('00000000000001-000-session-trashed')
check('restore posts the entry id', requests.some((r) => r.body.action === 'restore' && r.body.entryId === '00000000000001-000-session-trashed'))
check('restore refreshes the catalog so the row comes back', refreshCount > 0)

// Permanent deletion asks first, then posts.
const confirmCalls = []
globalThis.window.confirm = (message) => { confirmCalls.push(message); return true }
await panelInjected.purgeEntry('00000000000001-000-session-trashed')
check('permanent delete asks for confirmation first', confirmCalls.length === 1, JSON.stringify(confirmCalls))
check('permanent delete posts the entry id', requests.some((r) => r.body.action === 'purgeTrash'))
await panelInjected.emptyTrash()
check('emptying the trash asks too', confirmCalls.length === 2)
check('emptying the trash posts the action', requests.some((r) => r.body.action === 'emptyTrash'))

// A refusal is shown on the page instead of thrown.
hostAnswers.list = new Error('宿主拒绝了这个请求')
await panelInjected.loadManager()
const errorTree = walk(sectionEntry.component(panelProps))
const errorText = JSON.stringify(errorTree.map((el) => el.props?.children))
check('a Host refusal is shown on the page', errorText.includes('宿主拒绝了这个请求'), errorText.slice(0, 200))
hostAnswers.list = hostList

// ---------------------------------------------------------------------------

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
	console.log('FAILURES:\n' + failed.map((f) => '  - ' + f.name + ' ' + f.detail).join('\n'))
	process.exitCode = 1
}
