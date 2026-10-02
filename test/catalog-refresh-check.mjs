/**
 * Red-capable loop for: "删除后不会立马消失，必须重启才能不看见会话"
 * (a deleted Session's row survives in the sidebar until DSH restarts).
 *
 * PHASE 1 EVIDENCE / HYPOTHESIS UNDER TEST
 * -----------------------------------------
 * The sidebar tree is built entirely from the Client catalog:
 *   ui-workspace:2836  ungroupedMemberIds = list.ids.filter(...)
 *   ui-workspace:358   sessionVisible(...)  reads list.byId rows
 * so the row lives exactly as long as its id stays in `list.byId`.
 *
 * The catalog is published by `projectList()`
 * (dsh-api-session-controller/lib/client.js:3497), and `projectList()` does
 * NOT only publish `items`. It re-injects rows from two other sources:
 *
 *   A) `projectionsBySession[...].values.subagentCatalog`   (line 3518)
 *   B) `this.scopes` — a Resident Session per retained reference (line 3543)
 *
 * For (B) the row is rebuilt from `previousById[id]` (line 3546-3557), i.e. the
 * row it is trying to remove. So while the Client holds a live reference to the
 * deleted Session, `projectList()` puts it straight back into `list.byId` on
 * every republish — no amount of refreshing removes it. The reference is only
 * dropped when the reference is *released*, and the Client releases it when the
 * selection moves off it. That is why a restart "fixes" it: the process is new
 * and holds no reference.
 *
 * PREDICTION under this hypothesis: after a successful delete, the row is still
 * in `list.byId` exactly when a live reference/scope for it remains; drop the
 * reference (as the shipped archive flow does via `clearMain`) and the next
 * publish drops the row with no further pull.
 *
 * This loop drives the REAL `settleAfterDelete` from client.js against a model
 * of the REAL `projectList()` + `refreshList()` contract.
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
// Model of the shipped ClientSessions: summaries + projectList() + refreshList()
// ---------------------------------------------------------------------------

class FakeClientSessions {
	/** @param ids - the ids the Host currently lists. */
	constructor(ids) {
		/** What the Host returns from session.list: it reads disk live. */
		this.onDisk = new Set(ids)
		/** `summaries` — the manager's own baseline. */
		this.summaries = [...ids].map((sessionId) => ({ sessionId }))
		/** Resident Session instances: `retain()` creates one, `release()` drops it. */
		this.scopes = new Map()
	/** Saved projections per session, mirroring `projectionStores`. */
		this.projectionStores = new Map()
		/** The id the catalog should mark `blank: true` (the landing spot). */
		this.blankId = null
		this.listPhase = 'ready'
		this.listInflight = null
		this.listMutations = null
		this.pulls = 0
		/** Ids relayed as removed to the browser. */
		this.announced = []
		/** The published catalog the sidebar renders from. */
		this.list = {
			getSnapshot: () => this._snapshot ?? { ids: [], byId: {}, phase: 'idle' },
		}
	}

	/** publishRetention(): the current reference count for an id. */
	retentionSnapshot(id) {
		const source = this.scopes.get(id)?.source
		return {
			referenceCount: this.scopes.has(id) ? 1 : 0,
			retainedBy: { mainView: source === 'mainView' ? 1 : 0 },
		}
	}

	/** retain()/release(), as the shipped Session object layer does. */
	retain(id) { this.scopes.set(id, { sessionId: id, source: 'mainView' }); this.publish() }
	/** A resident reference held for some reason other than the main view. */
	retainElsewhere(id) { this.scopes.set(id, { sessionId: id, source: 'other' }); this.publish() }
	release(id) { this.scopes.delete(id); this.publish() }

	getListSnapshot() { return { items: this.summaries, phase: 'idle', projectionsBySession: {} } }

	/**
	 * The `api-session/removed` relay the browser receives. This is the ONLY
	 * path that drops a Session from the Client catalog
	 * (dsh-api-session-controller client.js:3620 -> handleSessionRemoved), and
	 * the Host only emits it from a `session/disposed` listener
	 * (host index.js:2876) — which an out-of-band filesystem delete never trips.
	 */
	handleSessionRemoved(id) {
		this.announced.push(id)
		this.summaries = this.summaries.filter((s) => s.sessionId !== id)
		// The relay also releases the resident instance, which drops the scope
		// once its reference count reaches zero.
		this.scopes.delete(id)
		this.publish()
	}

	/** projectList(), following the shipped line-for-line structure. */
	publish() {
		const previousById = this.list.getSnapshot().byId
		const { items } = this.getListSnapshot()
		const ids = []
		const byId = {}
		for (const entry of items) {
			ids.push(entry.sessionId)
			byId[entry.sessionId] = {
				id: entry.sessionId,
				displayTitle: entry.sessionId,
				blank: entry.sessionId === this.blankId,
				retainedBy: this.retentionSnapshot(entry.sessionId).retainedBy,
				...(this.projectionStores.get(entry.sessionId) === undefined ? {} : { projectionValues: {} }),
			}
		}
		// (B) Resident references re-inject their row, reusing previousById.
		for (const [id, record] of this.scopes) {
			if (byId[id] !== void 0) continue
			const previous = previousById[id]
			byId[id] = {
				...previous ?? { id, displayTitle: id, updatedAt: 0 },
				retainedBy: this.retentionSnapshot(id).retainedBy,
			}
			ids.push(id)
		}
		this._snapshot = { ids, byId, phase: 'idle', projectionsBySession: {} }
	}

	/** refreshList(), following the shipped control flow. */
	refreshList() {
		if (this.listInflight !== null) return this.listInflight
		const established = this.summaries
		const mutations = []
		this.listMutations = mutations
		this.pulls++
		this.listInflight = (async () => {
			try {
				// The Host lists live from disk.
				const result = { ok: true, value: { items: [...this.onDisk].map((sessionId) => ({ sessionId })) } }
				await null
				if (this.listMutations !== mutations) return
				this.summaries = result.value.items
				this.listPhase = 'ready'
			} finally {
				if (this.listMutations === mutations) {
					this.listMutations = null
					this.listInflight = null
				}
			}
			this.publish()
		})()
		return this.listInflight
	}

	refresh() { return this.refreshList() }
}

// ---------------------------------------------------------------------------
// Drive the REAL settle step out of the shipped client.js
// ---------------------------------------------------------------------------

const FRAGMENT = Symbol('Fragment')
const React = {
	createElement(type, props, ...children) {
		const flat = children.length === 0 ? void 0 : children.length === 1 ? children[0] : children
		return { type, props: { ...(props ?? {}), children: flat } }
	},
	Fragment: FRAGMENT,
	useState(initial) { return [initial, () => {}] },
	useRef(initial) { return { current: initial ?? null } },
	useLayoutEffect() {},
	useSyncExternalStore(_s, get) { return get() },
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
const plugin = registration.factory((name) => {
	if (name === 'react') return React
	throw new Error('unexpected import: ' + name)
})

/** Mount the plugin and return the dialog's injected `settle`. */
function settleOf(services) {
	let settle
	const ctx = {
		effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
		locale: { register: () => () => {} },
		slots: {
			inject: (_o, cb) => { const d = cb(); return typeof d === 'function' ? d : () => {} },
			register: (options) => {
				if (options.name === 'shell.overlay') settle = options.inject().settle
				return () => {}
			},
		},
		get: (name) => services[name],
	}
	plugin.apply(ctx)
	return settle
}

const doomed = 'session-doomed'
const keeper = 'session-keeper'
const blank = 'session-blank'

/**
 * CONTROL — the pre-fix world. The Host deletes the log out of band, which
 * never trips the Session Controller's `session/disposed`, so no
 * `api-session/removed` is relayed. Refreshing alone therefore leaves the row:
 * `projectList()` re-injects it from the resident scope. This is the bug.
 */
{
	const sessions = new FakeClientSessions([doomed, keeper])
	sessions.publish()
	sessions.retain(doomed)

	// Refresh repeatedly, exactly what the old settle did.
	sessions.onDisk.delete(doomed)
	for (let i = 0; i < 4; i++) {
		await sessions.refresh()
		if (sessions.list.getSnapshot().ids.includes(doomed) === false) break
	}

	const stranded = sessions.list.getSnapshot().ids.includes(doomed)
	check('CONTROL: without the removal relay the row is stranded by refresh alone',
		stranded === true,
		`row listed after refreshing: ${stranded}; reference held: ${sessions.scopes.has(doomed)}`)

	// A restart is what used to clear it: the new process holds no reference.
	const beforeRestart = sessions.list.getSnapshot().ids.includes(doomed)
	sessions.scopes.clear()
	sessions.publish()
	const afterRestart = sessions.list.getSnapshot().ids.includes(doomed)
	check('CONTROL: a restart drops the row (the reported "must restart" symptom)',
		beforeRestart === true && afterRestart === false,
		`before=${beforeRestart} after=${afterRestart}`)
}

/**
 * THE FIX: the Host relays `api-session/removed`, so the row leaves the
 * catalog even while a reference is held — no restart needed.
 */
{
	const sessions = new FakeClientSessions([doomed, keeper])
	sessions.publish()
	sessions.retain(doomed)

	const settle = settleOf({
		sessions,
		uiWorkspace: {
			startSession: () => { throw new Error('startSession must never be called') },
			openSession: () => {},
			unarchiveSession: async () => {},
		},
		workspaces: { list: { getSnapshot: () => ({ archivedSessionIds: [] }) } },
	})

	sessions.onDisk.delete(doomed)
	await settle(doomed, { ok: true })

	check('the row leaves the catalog during settle, with no restart',
		sessions.list.getSnapshot().ids.includes(doomed) === false,
		`row listed: ${sessions.list.getSnapshot().ids.includes(doomed)}; announced=${JSON.stringify(sessions.announced)}`)
	check('the removal is announced to the browser',
		sessions.announced.includes(doomed),
		`announced=${JSON.stringify(sessions.announced)}`)
}

/** The fix: opening another Session releases the doomed one (replaceMain:992). */
{
	const sessions = new FakeClientSessions([doomed, keeper])
	sessions.publish()
	sessions.retain(doomed)

	let main = doomed
	const uiWorkspace = {
		startSession: () => { throw new Error('startSession must never be called') },
		// The shipped openSession() -> replaceMain() retains the target and
		// releases the previous reference (ui-workspace client.js:973, 992).
		openSession: (id) => { sessions.release(main); sessions.retain(id); main = id },
		unarchiveSession: async () => {},
	}
	const settle = settleOf({ sessions, uiWorkspace, workspaces: { list: { getSnapshot: () => ({ archivedSessionIds: [] }) } } })

	sessions.onDisk.delete(doomed)
	await settle(doomed, { ok: true })

	const stillListed = sessions.list.getSnapshot().ids.includes(doomed)
	check('navigating away releases the doomed reference and the row drops',
		stillListed === false,
		`row listed after settle: ${stillListed}; reference held: ${sessions.scopes.has(doomed)}`)
}

/**
 * A blank row already in the catalog is a real Session and is a valid landing
 * spot — using it releases the doomed reference without creating anything.
 */
{
	const sessions = new FakeClientSessions([doomed, blank])
	sessions.blankId = blank
	sessions.publish()
	sessions.retain(doomed)

	let main = doomed
	const opened = []
	const uiWorkspace = {
		startSession: () => { throw new Error('startSession must never be called') },
		openSession: (id) => { opened.push(id); sessions.release(main); sessions.retain(id); main = id },
		unarchiveSession: async () => {},
	}
	const settle = settleOf({ sessions, uiWorkspace, workspaces: { list: { getSnapshot: () => ({ archivedSessionIds: [] }) } } })

	sessions.onDisk.delete(doomed)
	await settle(doomed, { ok: true })

	check('with only a blank row left, the view lands on it and the row goes',
		sessions.list.getSnapshot().ids.includes(doomed) === false && opened.length === 1 && opened[0] === blank,
		`row=${sessions.list.getSnapshot().ids.includes(doomed)} opened=${JSON.stringify(opened)}`)
	check('no new Session is created to fill the gap',
		opened.length === 1 && opened[0] === blank,
		`openSession calls: ${JSON.stringify(opened)}`)
}

/**
 * The reported bug, end to end: the deleted session is on screen, the catalog
 * stops listing it, and the row must still be gone after settle.
 */
{
	const sessions = new FakeClientSessions([doomed, keeper])
	sessions.publish()
	sessions.retain(doomed)

	let main = doomed
	const uiWorkspace = {
		startSession: () => { throw new Error('startSession must never be called') },
		openSession: (id) => { sessions.release(main); sessions.retain(id); main = id },
		unarchiveSession: async () => {},
	}
	const settle = settleOf({ sessions, uiWorkspace, workspaces: { list: { getSnapshot: () => ({ archivedSessionIds: [] }) } } })

	sessions.onDisk.delete(doomed)
	await settle(doomed, { ok: true })

	check('the reported case: deleting the on-screen session removes its row',
		sessions.list.getSnapshot().ids.includes(doomed) === false,
		`row listed: ${sessions.list.getSnapshot().ids.includes(doomed)}; main is now ${main}`)
}

/**
 * THE STILL-UNFIXED CASE: the deleted Session is resident but NOT the main
 * view, so the settle never navigates and never releases the reference. The
 * Host list no longer carries it, yet `projectList()` keeps re-injecting the
 * row from the resident scope, so refreshing alone cannot remove it. Nothing
 * but `handleSessionRemoved` clears it.
 */
{
	const sessions = new FakeClientSessions([doomed, keeper])
	sessions.publish()
	// Resident for a reason other than the main view (a subagent/other holder),
	// so `retainedBy.mainView` is 0 and no navigation is attempted.
	sessions.retainElsewhere(doomed)

	const uiWorkspace = {
		startSession: () => { throw new Error('startSession must never be called') },
		openSession: () => {},
		unarchiveSession: async () => {},
	}
	const settle = settleOf({ sessions, uiWorkspace, workspaces: { list: { getSnapshot: () => ({ archivedSessionIds: [] }) } } })

	sessions.onDisk.delete(doomed)
	await settle(doomed, { ok: true })

	const stillListed = sessions.list.getSnapshot().ids.includes(doomed)
	check('a resident-but-not-current deleted row is removed (reported bug)',
		stillListed === false,
		`row listed after settle: ${stillListed}; reference held: ${sessions.scopes.has(doomed)}`)
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
	console.log('FAILURES:\n' + failed.map((f) => '  - ' + f.name + ' ' + f.detail).join('\n'))
	process.exitCode = 1
}
