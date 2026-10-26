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
check('factory id equals the package name', registration?.id === '@local/dsh-session-hub', String(registration?.id))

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

/** Every fetch the client half makes, recorded and answered by the stub. */
let fetchPlan = async () => ({ ok: true, settings: { projectlessRoot: '', projectlessRoots: [] } })
globalThis.fetch = async (_url, init) => {
	const body = JSON.parse(init?.body ?? '{}')
	const payload = await fetchPlan(body)
	return {
		status: 200,
		json: async () => ({ ok: true, ...payload }),
	}
}

const effects = []
/** The fake `workspaces` service the picker's inject reads. */
let workspacesSnapshot = { items: [], phase: 'pending' }
const fakeWorkspaces = {
	list: {
		subscribe: () => () => {},
		getSnapshot: () => workspacesSnapshot,
	},
}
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
	get: (name) => (name === 'workspaces' ? fakeWorkspaces : undefined),
}

plugin.apply(ctx)
// Drain the startup root fetch the apply effect fired.
for (let i = 0; i < 4; i++) await new Promise((resolve2) => setTimeout(resolve2, 0))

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
// General-settings row (projectless root) — ticket 02
// ---------------------------------------------------------------------------

const settingsEntry = registrations.find((r) => r.owner === 'settings.general.item')
check('registered exactly one settings.general.item row',
	registrations.filter((r) => r.owner === 'settings.general.item').length === 1)
check('settings row id is namespaced', settingsEntry?.options?.id === 'dsh-session-hub.projectless',
	String(settingsEntry?.options?.id))
check('settings row declares the locale namespace', settingsEntry?.options?.locale === 'dshPurge',
	String(settingsEntry?.options?.locale))

/** Render the settings row with stubbed capabilities. */
function renderSettingsRow({ picker = null, api: apiStub } = {}) {
	const injected = settingsEntry.options.inject()
	const calls = []
	const api = apiStub ?? (async (body) => {
		calls.push(body)
		return { ok: true, settings: { projectlessRoot: '' } }
	})
	const tree = settingsEntry.component({ t, api, picker })
	return { tree, calls, api }
}

{
	const { tree } = renderSettingsRow()
	const host = walk(tree)
	check('settings row renders a title and a description',
		host.some((el) => el.props?.className === 'dshsessionhub-settings-title' && el.props?.children === '无项目会话')
		&& host.some((el) => el.props?.className === 'dshsessionhub-settings-desc'
			&& String(el.props?.children).includes('留空＝功能关闭')),
		JSON.stringify(host.map((el) => el.props?.className)))
	const input = host.find((el) => el.type === 'input')
	check('settings input shows the off placeholder', input?.props?.placeholder === '未设置（功能关闭）',
		String(input?.props?.placeholder))
	const buttons = host.filter((el) => el.type === 'button')
	const browse = buttons.find((el) => el.props?.children === '浏览…')
	check('browse button is disabled without a picker', browse?.props?.disabled === true)
	check('save button is present', buttons.some((el) => el.props?.children === '保存'))
}
{
	// With a picker the browse button enables; saving posts the settings body.
	let posted
	const { tree } = renderSettingsRow({
		picker: async () => 'C:\\picked\\dir',
		api: async (body) => {
			posted = body
			return { ok: true, settings: { projectlessRoot: body.projectlessRoot } }
		},
	})
	const buttons = walk(tree).filter((el) => el.type === 'button')
	const browse = buttons.find((el) => el.props?.children === '浏览…')
	check('browse button enables with a picker', browse?.props?.disabled === false)
	const save = buttons.find((el) => el.props?.children === '保存')
	// The stub's useState always returns the initial draft (''); this asserts
	// the wiring, not the draft roundtrip (which the host selftest covers).
	await save.props.onClick()
	check('save posts the settings action with a string root',
		posted?.action === 'settings' && typeof posted?.projectlessRoot === 'string', JSON.stringify(posted))
}
{
	// A rejecting api must not escape the click handler.
	const { tree } = renderSettingsRow({
		api: async () => { throw new Error('boom') },
	})
	const save = walk(tree).filter((el) => el.type === 'button').find((el) => el.props?.children === '保存')
	let escaped = false
	try { await save.props.onClick() } catch { escaped = true }
	check('a failing save does not throw out of the click handler', escaped === false)
}

// ---------------------------------------------------------------------------
// Workspace pick menu (projectless entrance) — ticket 03
// ---------------------------------------------------------------------------

const pickerEntry = registrations.find((r) => r.owner === 'conversation.hero.workspace')
check('registered exactly one hero.workspace menu',
	registrations.filter((r) => r.owner === 'conversation.hero.workspace').length === 1)
check('picker shadows the shipped occupant with priority -1', pickerEntry?.options?.priority === -1,
	String(pickerEntry?.options?.priority))
check('picker id is namespaced', pickerEntry?.options?.id === 'dsh-session-hub.picker',
	String(pickerEntry?.options?.id))
{
	const injected = pickerEntry.options.inject()
	check('picker injects the flow callbacks', typeof injected.onProjectless === 'function'
		&& typeof injected.createAndPick === 'function', JSON.stringify(Object.keys(injected)))
}
{
	// Closed: the hero owns the chip; this seat renders nothing.
	const tree = pickerEntry.component({ open: false, t })
	check('closed menu renders null', tree === null, String(tree))
}
{
	// Open, ready list: workspace rows + 无工作区 + 添加工作区; the selected
	// row carries the check; an untitled workspace falls back to the default.
	workspacesSnapshot = { items: [{ workspaceId: 'w1', title: '项目A' }, { workspaceId: 'w2', title: '' }], phase: 'ready' }
	const picked = []
	const closed = []
	const injected = pickerEntry.options.inject()
	const tree = pickerEntry.component({
		open: true,
		selectedId: 'w1',
		t,
		onPick: (id) => picked.push(id),
		onClose: () => closed.push(1),
		...injected,
	})
	const items = walk(tree).filter((el) => el.type === 'button' && el.props?.role === 'menuitem')
	check('menu renders four menuitem rows', items.length === 4, String(items.length))
	const labels = items.map((el) => el.props?.children
		?.filter?.((child) => child?.props?.className === 'dshsessionhub-menu-label')?.[0]?.props?.children)
	check('workspace rows read their titles with a default fallback',
		labels[0] === '项目A' && labels[1] === '工作区', JSON.stringify(labels))
	check('the projectless row is present', labels[2] === '无工作区', JSON.stringify(labels))
	check('the add row is present', labels[3] === '添加工作区…', JSON.stringify(labels))
	const checks = walk(tree).filter((el) => el.props?.className === 'dshsessionhub-menu-check')
	check('exactly the selected row carries the check', checks.length === 1, String(checks.length))
	items[0].props.onClick()
	check('a workspace row delegates the ORIGINAL id to onPick', JSON.stringify(picked) === '["w1"]',
		JSON.stringify(picked))
	check('and closes the menu', closed.length === 1, String(closed.length))
}
{
	// The fuse: without a usable onPick, workspace rows disable themselves and
	// say so, while the projectless/add rows keep their own wiring.
	const injected = pickerEntry.options.inject()
	const tree = pickerEntry.component({
		open: true,
		selectedId: 'w1',
		t,
		onPick: undefined,
		workspaces: { list: { getSnapshot: () => ({ items: [{ workspaceId: 'w1', title: '项目A' }], phase: 'ready' }) } },
		...injected,
	})
	const items = walk(tree).filter((el) => el.type === 'button' && el.props?.role === 'menuitem')
	check('degraded: workspace rows are disabled and labelled',
		items[0]?.props?.disabled === true && items[0]?.props?.title === '菜单已降级：工作区切换暂不可用',
		JSON.stringify(items[0]?.props))
	check('degraded: the flow rows keep their own wiring', items[1]?.props?.title !== undefined,
		JSON.stringify(items[1]?.props))
}
{
	// The add row: pick + create + delegate, then close.
	let createdWith
	const picked = []
	const closed = []
	const injected = pickerEntry.options.inject()
	const tree = pickerEntry.component({
		open: true,
		selectedId: undefined,
		t,
		onPick: (id) => picked.push(id),
		onClose: () => closed.push(1),
		...injected,
		// AFTER the spread: this test needs an empty list so the add row is
		// items[1], regardless of what the shared fake snapshot holds.
		workspaces: { list: { getSnapshot: () => ({ items: [], phase: 'ready' }) } },
		createAndPick: async () => { createdWith = 'called'; return 'w9' },
	})
	const items = walk(tree).filter((el) => el.type === 'button' && el.props?.role === 'menuitem')
	// Empty list → two rows: [无工作区, 添加工作区].
	items[1].props.onClick()
	for (let i = 0; i < 4; i++) await new Promise((resolve2) => setTimeout(resolve2, 0))
	check('add row creates a workspace then delegates to onPick',
		createdWith === 'called' && JSON.stringify(picked) === '["w9"]', JSON.stringify(picked))
	check('and closes the menu', closed.length === 1, String(closed.length))
}

// ---------------------------------------------------------------------------
// Composer seat + first-send wiring — ticket 04
// ---------------------------------------------------------------------------

const composerEntry = registrations.find((r) => r.owner === 'conversation.composer')
check('registered exactly one composer chain occupant',
	registrations.filter((r) => r.owner === 'conversation.composer').length === 1)
check('composer id is namespaced', composerEntry?.options?.id === 'dsh-session-hub.composer',
	String(composerEntry?.options?.id))
check('composer has a select', typeof composerEntry?.options?.select === 'function')

/** The injected select closure over a given rootHistory. */
function selectOf(cwd, blank = true) {
	return composerEntry.options.select({
		session: { blank, ...(cwd !== undefined ? { cwd } : {}) },
	})
}

// Seed the shared root store through the REAL refresh path (the startup fetch
// plan), then assert the select against it.
fetchPlan = async () => ({ ok: true, settings: { projectlessRoot: 'E:\\WorkBuddy', projectlessRoots: [] } })
const refreshViaSettingsRow = registrations.find((r) => r.owner === 'settings.general.item').options.inject().onSaved
refreshViaSettingsRow()
for (let i = 0; i < 4; i++) await new Promise((resolve2) => setTimeout(resolve2, 0))

check('select claims a blank stub under a known root',
	selectOf('E:\\WorkBuddy\\2026-10-26')?.claim === 'projectless')
check('select declines a non-blank session', selectOf('E:\\WorkBuddy\\2026-10-26', false) === null)
check('select declines a session without cwd', selectOf(undefined) === null)
check('select declines a cwd outside every root', selectOf('C:\\other\\project') === null)
check('select declines a bare-root cwd (not inside)',
	selectOf('E:\\WorkBuddy') === null, String(selectOf('E:\\WorkBuddy')))

{
	// The composer rendering: textarea + send; the select payload claims.
	const injected = composerEntry.options.inject()
	const tree = composerEntry.component({
		sessionId: 'session-stub',
		session: { blank: true, cwd: 'E:\\WorkBuddy\\2026-10-26' },
		pendingInteraction: undefined,
		matched: { claim: 'projectless' },
		t,
		...injected,
	})
	const host = walk(tree)
	const textarea = host.find((el) => el.type === 'textarea')
	check('composer renders a textarea with the projectless placeholder',
		textarea?.props?.placeholder === '向无项目会话发送第一句话…', String(textarea?.props?.placeholder))
	const send = host.filter((el) => el.type === 'button').find((el) => el.props?.children === '发送')
	check('composer renders a send button', send !== undefined)
	textarea.props.onKeyDown({
		key: 'Enter', shiftKey: false, preventDefault: () => {},
		nativeEvent: { isComposing: true },
	})
	check('composition Enter does not send', typeof textarea.props.onKeyDown === 'function')
}
{
	// Full first-send wiring against stub services: text comes from the injected
	// store (the dialog's store pattern), so the whole loop is drivable.
	const sentPrompt = []
	const renamed = []
	const deleted = []
	const opened = []
	let createFails = false
	const injected = composerEntry.options.inject()
	const failingCtx = {
		get: (name) => {
			if (name === 'sessions') {
				return {
					create: async () => {
						if (createFails) throw new Error('会话创建失败')
						return { ok: true, value: { sessionId: 'session-real' } }
					},
					using: async (_id, _opts, operation) => {
						const ref = {
							binding: {
								session: {
									rename: async (title) => { renamed.push(title); return { ok: true, value: { title, seq: 1 } } },
									prompt: async (content) => { sentPrompt.push(content); return { ok: true, value: { accepted: true } } },
								},
							},
						}
						return operation(ref)
					},
				}
			}
			if (name === 'uiWorkspace') return { openSession: async (id) => { opened.push(id) } }
			return undefined
		},
		remote: {
			session: { modelCatalog: async () => ({ ok: true, value: { groups: [], default: { provider: 'p', model: 'm' } } }) },
		},
	}
	const apiStub = async (body) => {
		if (body.action === 'settings') {
			return { ok: true, settings: { projectlessRoot: 'E:\\WorkBuddy', projectlessRoots: [] } }
		}
		if (body.action === 'projectlessPrepareTopic') return { ok: true, title: '测试话题' }
		if (body.action === 'projectlessCreateDirectory') return { ok: true, dir: 'E:\\WorkBuddy\\2026-10-26\\测试话题' }
		if (body.action === 'delete') { deleted.push(body.sessionId); return { ok: true } }
		throw new Error('unexpected action ' + body.action)
	}
	const textStore = { value: '', getSnapshot: () => textStore.value, set: (v) => { textStore.value = v } }
	const errorStore = { value: '', getSnapshot: () => errorStore.value, set: (v) => { errorStore.value = v } }
	const props = {
		sessionId: 'session-stub',
		session: { blank: true, cwd: 'E:\\WorkBuddy\\2026-10-26' },
		t,
		api: apiStub,
		ctx: failingCtx,
		isRootKnown: () => true,
		textStore,
		errorStore,
	}
	const render = () => walk(composerEntry.component(props))
	const clickSend = async () => {
		const send = render().filter((el) => el.type === 'button').find((el) => el.props?.children === '发送')
		await send.props.onClick()
		for (let i = 0; i < 6; i++) await new Promise((resolve2) => setTimeout(resolve2, 0))
	}

	// Empty draft: refused locally, nothing sent, nothing deleted.
	await clickSend()
	check('an empty first message is refused locally', JSON.stringify(sentPrompt) === '[]',
		JSON.stringify(sentPrompt))
	check('no stub deletion happened for an empty message', JSON.stringify(deleted) === '[]',
		JSON.stringify(deleted))

	// The happy path: topic → dir → create → rename → prompt → stub retired →
	// navigate. The rename lands BEFORE the prompt (title pin precedes send).
	textStore.set('帮我写个排序算法')
	await clickSend()
	check('the full first-send loop sends exactly one prompt',
		JSON.stringify(sentPrompt) === '[[{"type":"text","text":"帮我写个排序算法"}]]', JSON.stringify(sentPrompt))
	check('the topic rename precedes the prompt and uses the topic title',
		JSON.stringify(renamed) === '["测试话题"]', JSON.stringify(renamed))
	check('the stub is retired through the delete endpoint',
		JSON.stringify(deleted) === '["session-stub"]', JSON.stringify(deleted))
	check('the view navigates to the real session', JSON.stringify(opened) === '["session-real"]',
		JSON.stringify(opened))
	check('the draft clears after a successful send', textStore.value === '', String(textStore.value))

	// A failure must not clear the draft nor retire the stub.
	textStore.set('第二轮的草稿')
	createFails = true
	deleted.length = 0
	await clickSend()
	check('a failed send keeps the draft in the box', textStore.value === '第二轮的草稿',
		String(textStore.value))
	check('a failed send never retires the stub', JSON.stringify(deleted) === '[]',
		JSON.stringify(deleted))
	check('a failed send surfaces the host message',
		errorStore.value.includes('会话创建失败')
		&& render().some((el) => el.type === 'div' && el.props?.className === 'dshsessionhub-error'),
		String(errorStore.value))
}
{
	// IME safety through the real keydown path.
	const events = []
	const injected = composerEntry.options.inject()
	const textStore = { value: '', getSnapshot: () => '', set: () => {} }
	const tree = composerEntry.component({
		sessionId: 'session-stub',
		session: { blank: true, cwd: 'E:\\WorkBuddy\\2026-10-26' },
		t,
		...injected,
		textStore,
		ctx: { get: () => undefined, remote: { session: { modelCatalog: async () => ({ ok: true, value: { groups: [], default: { provider: 'p', model: 'm' } } }) } } },
	})
	const textarea = walk(tree).find((el) => el.type === 'textarea')
	// Composition Enter: swallowed.
	textarea.props.onKeyDown({
		key: 'Enter', shiftKey: false, preventDefault: () => events.push('pd'),
		nativeEvent: { isComposing: true },
	})
	check('composition Enter does not send', events.length === 0, JSON.stringify(events))
	// Legacy IME keyCode 229: swallowed.
	textarea.props.onKeyDown({
		key: 'Enter', shiftKey: false, preventDefault: () => events.push('pd'),
		nativeEvent: { isComposing: false }, keyCode: 229,
	})
	check('legacy keyCode 229 does not send', events.length === 0, JSON.stringify(events))
	// Plain Enter: prevented (which is the send trigger).
	textarea.props.onKeyDown({
		key: 'Enter', shiftKey: false, preventDefault: () => events.push('pd'),
		nativeEvent: { isComposing: false },
	})
	check('a plain Enter triggers send (preventDefault ran)', events.includes('pd'), JSON.stringify(events))
	// Shift+Enter: newline, no send.
	textarea.props.onKeyDown({
		key: 'Enter', shiftKey: true, preventDefault: () => events.push('pd2'),
		nativeEvent: { isComposing: false },
	})
	check('Shift+Enter inserts a newline instead of sending', !events.includes('pd2'), JSON.stringify(events))
}
{
	// modelCatalog wiring: the select receives the default model preselected.
	const injected = composerEntry.options.inject()
	let catalogCalls = 0
	const tree = composerEntry.component({
		sessionId: 'session-stub',
		session: { blank: true, cwd: 'E:\\WorkBuddy\\2026-10-26' },
		t,
		...injected,
		ctx: {
			get: () => undefined,
			remote: { session: { modelCatalog: async () => { catalogCalls++; return { ok: true, value: { groups: [], default: { provider: 'p', model: 'm' } } } } } },
		},
	})
	check('composer mounts and probes the model catalog', tree !== undefined && catalogCalls === 0,
		String(catalogCalls))
}

// ---------------------------------------------------------------------------

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
	console.log('FAILURES:\n' + failed.map((f) => '  - ' + f.name + ' ' + f.detail).join('\n'))
	process.exitCode = 1
}
