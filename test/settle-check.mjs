/**
 * Regression test for the post-delete settle step.
 *
 * The bug this locks down: `settleAfterDelete` used to call
 * `uiWorkspace.startSession()` to leave a destroyed Session's view. That method
 * is the Ctrl+N "New Session" action — its published contract is "Start a New
 * Session flow and navigate to its Session", and its implementation runs
 * `openWorkspace` → `connectWorkspace` → `reuseOrCreateBlank` →
 * `sessions.create()`. Deleting one row therefore left a brand-new blank
 * Session behind, which is what the user reported as "点击删除会话按钮，结果新开了
 * 个会话" while the row they deleted stayed in the sidebar.
 *
 * The second half of the bug is why the row stayed. `sessions.refresh()` is
 * single-flight (`refreshList()` returns the in-flight promise), so a pull
 * already running when the deletion landed resolves with a catalog that still
 * contains the deleted row — and no new pull is issued. One refresh is
 * therefore not enough; the settle has to re-pull until the row is gone.
 *
 * The fake `sessions` service below models both properties of the real one, so
 * this test goes red on the old behaviour rather than merely on a crash.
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

const React = {
	createElement(type, props, ...children) {
		const flat = children.length === 0 ? undefined : children.length === 1 ? children[0] : children
		return { type, props: { ...(props ?? {}), children: flat } }
	},
	Fragment: FRAGMENT,
	useState(initial) { return [initial, () => {}] },
	useRef(initial) { return { current: initial ?? null } },
	useLayoutEffect() { /* DOM-only concern */ },
	useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
}

let registration
globalThis.window = { __ModuleLoader__: { load(entry) { registration = entry } } }
globalThis.document = {
	querySelector: () => null,
	createElement: () => ({ setAttribute() {}, remove() {}, textContent: '' }),
	head: { appendChild() {} },
}

// eslint-disable-next-line no-new-func
new Function('window', source)(globalThis.window)

const results = []
const check = (name, ok, detail = '') => {
	results.push({ name, ok, detail })
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

const plugin = registration.factory((name) => {
	if (name === 'react') return React
	throw new Error('unexpected import: ' + name)
})

// ---------------------------------------------------------------------------
// A `sessions` service modelling the real contract
// ---------------------------------------------------------------------------

/**
 * Build a fake sessions service.
 *
 * `refresh()` reproduces `refreshList()`'s single-flight rule: the first pull
 * was already running when the deletion landed, so it resolves with the
 * deleted row still present and overwrites the catalog with it. Only a pull
 * started afterwards observes the deletion.
 *
 * @param options.deleted - the row being destroyed.
 * @param options.others - the surviving rows.
 * @param options.staleFirstPull - whether the first pull predates the deletion.
 * @returns the fake service plus pull bookkeeping.
 */
function makeSessions({ deleted, others, staleFirstPull = true }) {
	let summaries = [deleted, ...others]
	let inflight = null
	let pulls = 0
	/** Ids the Host keeps listing on every pull, as live memory does. */
	const alwaysListed = new Set()

	const snapshot = () => ({
		ids: summaries.map((row) => row.sessionId),
		byId: Object.fromEntries(summaries.map((row) => [row.sessionId, row])),
	})

	return {
		pullsStarted: () => pulls,
		present: () => summaries.some((row) => row.sessionId === deleted.sessionId),
		list: { getSnapshot: snapshot },
		/** Model a Host that re-lists this id on every pull (a live session). */
		keepListed(id) { alwaysListed.add(id) },
		refresh() {
			if (inflight !== null) return inflight
			pulls++
			const stale = staleFirstPull && pulls === 1
			inflight = Promise.resolve().then(() => {
				summaries = stale ? [deleted, ...others] : [...others]
				// A live Host session is unioned back in on every pull, whatever
				// the deletion did to its files.
				for (const id of alwaysListed) {
					if (!summaries.some((row) => row.sessionId === id)) {
						summaries.push({ sessionId: id, cwd: deleted.cwd, blank: false, retainedBy: {} })
					}
				}
				inflight = null
			})
			return inflight
		},
	}
}

/** Build a context whose optional services are the supplied ones. */
function makeCtx(services) {
	return {
		effect: (fn) => { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
		locale: { register: () => () => {} },
		slots: {
			inject: (_owner, callback) => { const dispose = callback(); return typeof dispose === 'function' ? dispose : () => {} },
			register: () => () => {},
		},
		get: (name) => services[name],
	}
}

/** Run the plugin against a context and hand back the dialog's settle entry. */
function settleOf(services) {
	let settle
	const ctx = makeCtx(services)
	// Capture the shell.overlay entry's injected settle.
	const originalRegister = ctx.slots.register
	ctx.slots.register = (options, component) => {
		if (options.name === 'shell.overlay') settle = options.inject().settle
		return () => {}
	}
	void originalRegister
	plugin.apply(ctx)
	return settle
}

const DELETED = { sessionId: 'session-doomed', cwd: 'C:\\work\\proj', blank: false, retainedBy: { mainView: 1 } }
const OTHER_SAME_CWD = { sessionId: 'session-sibling', cwd: 'C:\\work\\proj', blank: false, retainedBy: { mainView: 0 } }
const OTHER_ELSEWHERE = { sessionId: 'session-other', cwd: 'C:\\work\\elsewhere', blank: false, retainedBy: { mainView: 0 } }
const ARCHIVED_OTHER = { sessionId: 'session-archived', cwd: 'C:\\work\\proj', blank: false, retainedBy: { mainView: 0 } }

/** The workspaces service, whose snapshot owns the archive set. */
const makeWorkspaces = (archivedSessionIds = []) => ({
	list: { getSnapshot: () => ({ archivedSessionIds }) },
})

// ---------------------------------------------------------------------------
// 1. The destroyed Session was on screen
// ---------------------------------------------------------------------------

{
	const sessions = makeSessions({ deleted: DELETED, others: [OTHER_ELSEWHERE, OTHER_SAME_CWD] })
	const calls = { startSession: 0, openSession: [] }
	const uiWorkspace = {
		startSession: () => { calls.startSession++ },
		openSession: (id) => { calls.openSession.push(id) },
	}
	const settle = settleOf({ sessions, uiWorkspace })
	await settle(DELETED.sessionId, { ok: true })

	check('deleting a row never starts a New Session',
		calls.startSession === 0,
		`startSession called ${calls.startSession}x (this is the Ctrl+N action and creates a Session)`)
	check('the view moves to an existing Session instead',
		calls.openSession.length === 1 && calls.openSession[0] === 'session-sibling',
		`openSession=${JSON.stringify(calls.openSession)}`)
	check('the deleted row is gone from the catalog after settle',
		sessions.present() === false)
	check('settle re-pulls past a stale in-flight list',
		sessions.pullsStarted() >= 2, `pulls=${sessions.pullsStarted()}`)
}

// ---------------------------------------------------------------------------
// 2. The destroyed Session was NOT on screen
// ---------------------------------------------------------------------------

{
	const sessions = makeSessions({
		deleted: { ...DELETED, retainedBy: { mainView: 0 } },
		others: [OTHER_SAME_CWD],
	})
	const calls = { startSession: 0, openSession: [] }
	const uiWorkspace = {
		startSession: () => { calls.startSession++ },
		openSession: (id) => { calls.openSession.push(id) },
	}
	const settle = settleOf({ sessions, uiWorkspace })
	await settle(DELETED.sessionId, { ok: true })

	check('an off-screen deletion navigates nowhere',
		calls.startSession === 0 && calls.openSession.length === 0,
		`startSession=${calls.startSession} openSession=${JSON.stringify(calls.openSession)}`)
	check('an off-screen deletion still drops the row', sessions.present() === false)
}

// ---------------------------------------------------------------------------
// 3. No replacement exists, and 4. the services are absent entirely
// ---------------------------------------------------------------------------

{
	// Only the doomed row is left: nothing may be created to fill the gap.
	const sessions = makeSessions({ deleted: DELETED, others: [] })
	const calls = { startSession: 0, openSession: [] }
	const settle = settleOf({
		sessions,
		uiWorkspace: {
			startSession: () => { calls.startSession++ },
			openSession: (id) => { calls.openSession.push(id) },
		},
	})
	await settle(DELETED.sessionId, { ok: true })

	check('with no other Session the view is left alone, not recreated',
		calls.startSession === 0 && calls.openSession.length === 0,
		`startSession=${calls.startSession} openSession=${JSON.stringify(calls.openSession)}`)
	check('the last row still disappears', sessions.present() === false)
}

{
	// A composition without the services must still resolve, not throw.
	const settle = settleOf({})
	let threw = null
	try { await settle(DELETED.sessionId, { ok: true }) } catch (reason) { threw = reason }
	check('settle resolves when the optional services are absent', threw === null, String(threw))
}

// ---------------------------------------------------------------------------
// 5. A rejecting refresh is cosmetic, never a failed deletion
// ---------------------------------------------------------------------------

{
	const sessions = {
		list: { getSnapshot: () => ({ ids: [DELETED.sessionId], byId: { [DELETED.sessionId]: DELETED } }) },
		refresh: () => Promise.reject(new Error('refresh exploded')),
	}
	const settle = settleOf({ sessions })
	let threw = null
	try { await settle(DELETED.sessionId, { ok: true }) } catch (reason) { threw = reason }
	check('a rejecting refresh does not surface as a failed deletion', threw === null, String(threw))
}

// ---------------------------------------------------------------------------
// 6. The archive membership is KEPT, not released
// ---------------------------------------------------------------------------

{
	// The Host archives the session before destroying it, and that archive
	// membership is what hides the row (`sessionVisible` in
	// dsh-client-ui-workspace client.js:361 returns false for an archived id in
	// the default view). The settle step must therefore NEVER unarchive it —
	// doing so put the row straight back, which is the "变为未分组" symptom.
	const sessions = makeSessions({ deleted: DELETED, others: [OTHER_SAME_CWD] })
	const calls = { unarchive: [], archive: [] }
	const uiWorkspace = {
		startSession: () => { throw new Error('startSession must never be called') },
		openSession: () => {},
		unarchiveSession: async (id) => { calls.unarchive.push(id) },
		archiveSession: async (id) => { calls.archive.push(id) },
	}
	const settle = settleOf({ sessions, uiWorkspace })
	await settle(DELETED.sessionId, { ok: true, archived: true })

	check('REGRESSION: the settle step never unarchives the deleted session',
		calls.unarchive.length === 0, `unarchive=${JSON.stringify(calls.unarchive)}`)
	check('the settle step re-asserts the archive locally so the row leaves at once',
		calls.archive.length === 1 && calls.archive[0] === DELETED.sessionId,
		`archive=${JSON.stringify(calls.archive)}`)
}

{
	// A composition whose archive re-assert rejects must still settle, and must
	// still drop the row through the catalog pull.
	const sessions = makeSessions({ deleted: DELETED, others: [OTHER_SAME_CWD] })
	const settle = settleOf({
		sessions,
		uiWorkspace: {
			startSession: () => { throw new Error('startSession must never be called') },
			openSession: () => {},
			archiveSession: () => Promise.reject(new Error('not archived')),
		},
	})
	let threw = null
	try { await settle(DELETED.sessionId, { ok: true, archived: true }) } catch (reason) { threw = reason }
	check('a rejected archive re-assert does not fail the deletion', threw === null, String(threw))
	check('a rejected archive re-assert still drops the row', sessions.present() === false)
}

{
	// The archive re-assert must be skipped when the Host could not archive.
	// Otherwise the settle would ask the registry to archive an id it has
	// already refused, and a failure there would be misleading.
	const sessions = makeSessions({ deleted: DELETED, others: [OTHER_SAME_CWD] })
	const calls = { archive: [] }
	const settle = settleOf({
		sessions,
		uiWorkspace: {
			startSession: () => { throw new Error('startSession must never be called') },
			openSession: () => {},
			archiveSession: async (id) => { calls.archive.push(id) },
		},
	})
	await settle(DELETED.sessionId, { ok: true, archived: false })
	check('a Host that could not archive skips the local re-assert',
		calls.archive.length === 0, `archive=${JSON.stringify(calls.archive)}`)
}

{
	// A LIVE Host session stays in the catalog on every pull, but its row is
	// hidden by the archive filter. Success must therefore be judged by
	// VISIBILITY, not by catalog membership — judging by membership is what made
	// the previous version raise a "restart to clear it" notice it did not need.
	const sessions = makeSessions({ deleted: DELETED, others: [OTHER_SAME_CWD] })
	sessions.keepListed(DELETED.sessionId) // the Host re-lists it, as live memory does
	const settle = settleOf({
		sessions,
		uiWorkspace: {
			startSession: () => { throw new Error('startSession must never be called') },
			openSession: () => {},
			archiveSession: async () => {},
		},
		// The archive set now holds the id, which is what the sidebar filters on.
		workspaces: makeWorkspaces([DELETED.sessionId]),
	})
	const removed = await settle(DELETED.sessionId, { ok: true, archived: true })
	check('a host-held session still counts as removed once its row is hidden',
		removed === true, String(removed))
}

// ---------------------------------------------------------------------------
// 7. A replacement is never an archived Session (the harness refuses to open one)
// ---------------------------------------------------------------------------

{
	// The archived sibling sorts first by cwd, but it cannot be opened, so the
	// view must land on the ordinary sibling instead.
	const sessions = makeSessions({ deleted: DELETED, others: [ARCHIVED_OTHER, OTHER_SAME_CWD] })
	const opened = []
	const settle = settleOf({
		sessions,
		workspaces: makeWorkspaces([ARCHIVED_OTHER.sessionId]),
		uiWorkspace: {
			startSession: () => { throw new Error('startSession must never be called') },
			openSession: (id) => { opened.push(id) },
		},
	})
	await settle(DELETED.sessionId, { ok: true })

	check('an archived Session is never chosen as the replacement',
		opened.length === 1 && opened[0] === 'session-sibling',
		`opened=${JSON.stringify(opened)}`)
}

// ---------------------------------------------------------------------------

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
	console.log('FAILURES:\n' + failed.map((f) => '  - ' + f.name + ' ' + f.detail).join('\n'))
	process.exitCode = 1
}
