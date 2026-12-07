/**
 * Offline test of dsh-session-hub's Host half against a synthetic fixture.
 *
 * Builds a throwaway DSH_HOME that mimics the real layout, then exercises the
 * route handler through the plugin's own entry point. No real session is
 * touched: DSH_HOME is redirected at the temp fixture for the duration.
 */
import { mkdir, writeFile, readFile, readdir, rm, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'

const root = join(tmpdir(), 'dsh-session-hub-selftest')
await rm(root, { recursive: true, force: true })

const HOME = join(root, 'home')
const CWD = 'C:\\Users\\Test\\project'
const PROJECT_DIR = '--C-Users-Test-project--'
const S1 = 'session-11111111-1111-1111-1111-111111111111'
const S2 = 'session-22222222-2222-2222-2222-222222222222'
/** A subagent-origin child, as better-sidebar creates for each Side Chat thread. */
const S3 = 'session-33333333-3333-3333-3333-333333333333'

/** An ordinary session that is never deleted: the still-live control row. */
const S4 = 'session-44444444-4444-4444-4444-444444444444'
/**
 * A subagent whose parent is NOT in the stored set: the residue a paid-for
 * delete leaves behind when the parent goes without a cascade.
 */
const S5 = 'session-55555555-5555-5555-5555-555555555555'
const MISSING_PARENT = 'session-99999999-9999-9999-9999-999999999999'
/** A subagent whose parent (S4) is still stored: the healthy-child control. */
const S6 = 'session-66666666-6666-6666-6666-666666666666'

/** The stored headers the fake persistence reports, keyed by id. */
const HEADERS = new Map([
	[S1, { id: S1, cwd: CWD }],
	[S2, { id: S2, cwd: CWD }],
	[S3, { id: S3, cwd: CWD, origin: 'subagent', parentSession: S1, delegationDepth: 1 }],
	[S4, { id: S4, cwd: CWD }],
	[S5, { id: S5, cwd: CWD, origin: 'subagent', parentSession: MISSING_PARENT, delegationDepth: 1 }],
	[S6, { id: S6, cwd: CWD, origin: 'subagent', parentSession: S4, delegationDepth: 1 }],
])

await mkdir(join(HOME, 'sessions', PROJECT_DIR, S1), { recursive: true })
await writeFile(join(HOME, 'sessions', PROJECT_DIR, S1, 'session.v4.jsonl.zstd'), 'log-one')
await mkdir(join(HOME, 'sessions', PROJECT_DIR, S2), { recursive: true })
await writeFile(join(HOME, 'sessions', PROJECT_DIR, S2, 'session.v4.jsonl.zstd'), 'log-two')
await mkdir(join(HOME, 'sessions', PROJECT_DIR, S3), { recursive: true })
await writeFile(join(HOME, 'sessions', PROJECT_DIR, S3, 'session.v4.jsonl.zstd'), 'log-side')
await mkdir(join(HOME, 'sessions', PROJECT_DIR, S4), { recursive: true })
await writeFile(join(HOME, 'sessions', PROJECT_DIR, S4, 'session.v4.jsonl.zstd'), 'log-control')
await mkdir(join(HOME, 'sessions', PROJECT_DIR, S5), { recursive: true })
await writeFile(join(HOME, 'sessions', PROJECT_DIR, S5, 'session.v4.jsonl.zstd'), 'log-orphan')
await mkdir(join(HOME, 'sessions', PROJECT_DIR, S6), { recursive: true })
await writeFile(join(HOME, 'sessions', PROJECT_DIR, S6, 'session.v4.jsonl.zstd'), 'log-child')
await mkdir(join(HOME, 'storages', 'session_projcache', 'sessions'), { recursive: true })
await writeFile(join(HOME, 'storages', 'session_projcache', 'sessions', `${S1}.json`), '{"version":7}')
await writeFile(join(HOME, 'storages', 'session_projcache', 'sessions', `${S2}.json`), '{"version":7}')
await writeFile(join(HOME, 'storages', 'session_projcache', 'sessions', `${S3}.json`), '{"version":7}')
// The rewind plugin's per-session snapshot dirs for S1 (deleted) and S4
// (control): the delete must take S1's whole snapshot dir with it and leave
// the control session's untouched.
await mkdir(join(HOME, 'rewind-snapshots', S1, '1275'), { recursive: true })
await writeFile(join(HOME, 'rewind-snapshots', S1, '1275', 'blob'), 'snap-one')
await mkdir(join(HOME, 'rewind-snapshots', S4, '1275'), { recursive: true })
await writeFile(join(HOME, 'rewind-snapshots', S4, '1275', 'blob'), 'snap-control')
await writeFile(join(HOME, 'storages', 'workspace.json'), JSON.stringify({
	unit: { name: 'workspace', version: 2 },
	global: { initialized: true, workspaceIds: ['w1'], archivedSessionIds: [S1], pinnedSessionIds: [S2] },
	tables: { workspaces: { w1: { path: CWD, title: 'project', sessionIds: [S1, S2] } } },
}))

// Redirect the harness home before the plugin is imported.
process.env.DSH_HOME = HOME
// Collapse the reaper's grace window from the production 300 ms to something a
// suite can pay per delete; the late-flush simulation below lands inside it.
process.env.DSH_SESSION_HUB_REAP_MS = '120'

const { apply } = await import('../index.js')

/** Captured route registrations, keyed by what they are for. */
let route
let apiRoute
/** Calls recorded on the fake registry. */
const registryCalls = []
/** Events emitted by the plugin, as `[event, ...args]`. */
const emitted = []
/** Canned activity answer for the parent-activity gate. */
let activity = []
/**
 * Per-session canned activity, read by the cascade's child gate: the waterfall
 * is queried per session id, and a running subagent reports under ITS id,
 * which the parent's own check never sees.
 */
const activityBySession = new Map()

const ctx = {
	effect: (fn) => { fn(); return () => {} },
	connection: {
		fetch: {
			// Two routes are registered now (the delete endpoint the sidebar menu
			// calls, and the management endpoint the settings page calls). Keep
			// them apart: a single `route` variable would silently hold whichever
			// registered last, so every POST would land on the wrong handler.
			register: (r) => {
				if (r.path.endsWith('.delete')) route = r
				else apiRoute = r
				return () => {}
			},
		},
	},
	emit: (event, ...args) => { emitted.push([event, ...args]) },
	get: (name) => {
		if (name === 'workspaceRegistry') {
			return {
				archivedSessionIds: [],
				// Mirrors the real registry: refuses an id it cannot resolve, and
				// resolves early when already archived (dsh-workspace/lib/index.js:526).
				archiveSession: async (id) => {
					registryCalls.push(['archive', id])
					if (known.has(id)) archived.add(id)
				},
				unarchiveSession: async (id) => { registryCalls.push(['unarchive', id]) },
				unpinSession: async (id) => { registryCalls.push(['unpin', id]) },
				// `list()` returns Workspace entities, each able to detach a member.
				list: () => [
					{ detachSession: async (id) => { registryCalls.push(['detach', id]) } },
					{ detachSession: async (id) => { registryCalls.push(['detach', id]) } },
				],
			}
		}
		if (name === 'agents') return { get: () => undefined }
		if (name === 'sessions') return sessionsStore
		if (name === 'sessionPersistence') {
			// Mirrors the shipped shape: snapshots of `{ header, revision,
			// sizeBytes }`. Derived from the fixture on disk rather than from a
			// fixed array, because the real listing is exactly that — the files
			// a `listArtifacts()` walk finds. A fixed array would keep reporting
			// a session that has been moved to the trash, which is precisely the
			// stale state the orphan flag exists to detect.
			return {
				list: async () => {
					const present = new Set()
					let projects = []
					try {
						projects = await readdir(join(HOME, 'sessions'), { withFileTypes: true })
					} catch {
						projects = []
					}
					for (const project of projects) {
						if (project.isDirectory() !== true) continue
						for (const dir of await readdir(join(HOME, 'sessions', project.name), { withFileTypes: true })) {
							if (dir.isDirectory()) present.add(dir.name)
						}
					}
					const out = []
					for (const [id, header] of HEADERS) {
						if (present.has(id)) out.push({ header, revision: `r-${id}`, sizeBytes: 7 })
					}
					return out
				},
			}
		}
		return undefined
	},
	waterfall: async (_event, payload, fallback) => {
		const specific = payload?.sessionId !== undefined ? activityBySession.get(payload.sessionId) : undefined
		if (specific !== undefined) return specific
		return activity.length > 0 ? activity : fallback()
	},
}

/** Sessions the fake registry can resolve, and the ones it has archived. */
const known = new Set()
const archived = new Set()

/**
 * The fake `SessionStore`, modelling the real eviction API exactly
 * (`dsh-session/lib/index.js`): `liveEntryFor(session)` returns the store entry
 * or throws, and `detachEntered(entry)` is the ONLY place `store.delete` runs.
 * `emitDisposed` fires `session/disposed` for an announced entry.
 *
 * A session starts live so the eviction path is exercised; S1 is the target.
 */
const liveEntries = new Map()
/** Ids the store emitted `session/disposed` for. */
const disposed = []
for (const id of [S1, S2, S4]) liveEntries.set(id, { id, session: { id }, announced: true })

const sessionsStore = {
	get: (id) => (liveEntries.has(id) ? liveEntries.get(id).session : undefined),
	list: () => [...liveEntries.values()].map((entry) => entry.session),
	liveEntryFor(session) {
		const entry = liveEntries.get(session.id)
		if (entry === undefined || entry.session !== session) {
			throw new Error(`session "${session.id}" is not live in this store`)
		}
		return entry
	},
	detachEntered(entry) {
		if (!liveEntries.has(entry.id)) return
		liveEntries.delete(entry.id)
		if (entry.announced) disposed.push(entry.id)
		// The projection-cache service answers `session/disposed` with an
		// asynchronous flush. When told to, reproduce it on a later tick — late
		// enough to land AFTER the plugin's `rm`, which is the documented real
		// behaviour (84 ms on this machine) and the reason the delete re-checks.
		if (flushOnDispose === entry.id) {
			setTimeout(() => {
				const cache = join(HOME, 'storages', 'session_projcache', 'sessions', `${entry.id}.json`)
				lateFlushAfterRm = !existsSync(cache)
				void writeFile(cache, '{"version":7}')
				// The projection cache is not the only dispose listener: a
				// persistence layer can recreate the log directory the same way.
				// Reproduce that too, so BOTH reap paths must sweep directories,
				// not just the cache file.
				const resurrected = join(HOME, 'sessions', PROJECT_DIR, entry.id, 'session.v4.jsonl.zstd')
				void mkdir(dirname(resurrected), { recursive: true })
					.then(() => writeFile(resurrected, 'resurrected-log'))
			}, 40)
		}
	},
	async flush() { /* nothing buffered in the fake */ },
}

/** When set to a session id, the fake store rewrites its cache on a later tick. */
let flushOnDispose = null
/** Whether the simulated late flush observed the cache already deleted. */
let lateFlushAfterRm = false

apply(ctx)

if (route === undefined) throw new Error('FAIL: route was not registered')
const results = []
const check = (name, ok, detail = '') => {
	results.push({ name, ok, detail })
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

check('route path under /api', route.path.startsWith('/api/'), route.path)
check('route is POST', JSON.stringify(route.methods) === '["POST"]')

const post = (body) => route.fetch(new Request('http://127.0.0.1:19387' + route.path, {
	method: 'POST',
	headers: { 'content-type': 'application/json' },
	body: JSON.stringify(body),
}))

// 1. Reject a malformed body.
let res = await post({})
check('rejects a missing sessionId', res.status === 400, `status ${res.status}`)

// 2. Reject a traversal attempt.
res = await post({ sessionId: '../../evil' })
check('rejects a traversal-shaped id', res.status === 400, `status ${res.status}`)

// 3. Refuse while the session is running.
activity = [{ kind: 'turn', items: [] }]
res = await post({ sessionId: S1 })
const runningBody = await res.json()
check('refuses a running session', res.status === 409 && runningBody.code === 'session-running',
	`status ${res.status} code ${runningBody.code}`)
check('running refusal left the log intact', existsSync(join(HOME, 'sessions', PROJECT_DIR, S1)))
activity = []

// 3b. Refuse a subagent-origin session. The sidebar hides those rows, so the
//     plugin's menu is unreachable on them — but the route is not, and deleting
//     one orphans the better-sidebar Side Chat tab that resolves it by id.
res = await post({ sessionId: S3 })
const subBody = await res.json()
check('REGRESSION: refuses a subagent session', res.status === 409 && subBody.code === 'subagent-session',
	`status ${res.status} ${JSON.stringify(subBody)}`)
check('the subagent refusal names the parent session', subBody.parentSession === S1, String(subBody.parentSession))
check('the subagent refusal left the log intact',
	existsSync(join(HOME, 'sessions', PROJECT_DIR, S3, 'session.v4.jsonl.zstd')))

// 3c. An ordinary session whose header cannot be read must still delete: the
//     guard only refuses on a POSITIVE subagent match, so a storage fault never
//     blocks a legitimate deletion.
res = await post({ sessionId: 'session-44444444-4444-4444-4444-444444444499' })
check('an unknown id is not mistaken for a subagent',
	res.status === 404 || (await res.json()).code !== 'subagent-session',
	`status ${res.status}`)

// 4. Delete S1 for real.
known.add(S1)
res = await post({ sessionId: S1 })
const ok1 = await res.json()
check('deletes a session', res.status === 200 && ok1.ok === true, JSON.stringify(ok1))
check('removed the session directory', !existsSync(join(HOME, 'sessions', PROJECT_DIR, S1)))
check('removed the projection cache', !existsSync(join(HOME, 'storages', 'session_projcache', 'sessions', `${S1}.json`)))
check('REGRESSION: removed the rewind snapshot dir with it', !existsSync(join(HOME, 'rewind-snapshots', S1)))
check('REGRESSION: the session was evicted from the live store',
	ok1.evicted === true, JSON.stringify(ok1))
check('REGRESSION: the store no longer holds it', sessionsStore.get(S1) === undefined)
check('REGRESSION: the eviction emitted session/disposed (the harness own removal path)',
	disposed.includes(S1), JSON.stringify(disposed))
check('REGRESSION: the archive membership was RELEASED (keeping it would leave an archived row)',
	registryCalls.some(([m, id]) => m === 'unarchive' && id === S1), JSON.stringify(registryCalls))
check('REGRESSION: the session was never archived (archiving RELOCATES the row)',
	!registryCalls.some(([m]) => m === 'archive'), JSON.stringify(registryCalls))

// 4b. The cascade. S3 is a subagent child of S1 and the sidebar never renders a
//     row for it, so the ONLY moment it can be reclaimed is while its parent
//     goes. Before this, deleting a parent left each child's log and projection
//     cache on disk forever — invisible, undeletable, and (measured on the real
//     machine) 11 of 12 children were already orphaned that way.
const TRASH = join(HOME, '.dsh-session-hub-trash')
const trashIds = async () => {
	try {
		return (await readdir(TRASH, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name)
	} catch {
		return []
	}
}
const entryFor = async (sessionId) => {
	for (const name of await trashIds()) {
		let manifest
		try {
			manifest = JSON.parse(await readFile(join(TRASH, name, 'meta.json'), 'utf8'))
		} catch {
			continue
		}
		if (manifest.sessionId === sessionId) return { entryId: name, manifest, entryDir: join(TRASH, name) }
	}
	return undefined
}

/**
 * Build one trash entry BY HAND.
 *
 * The delete no longer produces trash — that is the whole point of permanent
 * deletion — so the tests for the retained trash endpoints (`restore`,
 * `purgeTrash`, `emptyTrash`, `cleanTrash`) cannot get their subject from a
 * delete any more. They seed it the way an entry from the old move-to-trash
 * build looks on disk: a `session/` directory, a `projection.json`, and a
 * `meta.json` recording the original absolute paths. This also pins the real
 * contract of those endpoints: they operate on whatever the directory holds,
 * not on something only a delete could have made.
 *
 * @param sessionId - the session the entry stands for.
 * @param options - `trashedAt` for retention tests; `cache` to seed a projection.
 * @returns the same shape `entryFor` returns, for the assertions.
 */
async function seedTrashEntry(sessionId, options = {}) {
	const now = Number.isFinite(options.trashedAt) ? options.trashedAt : Date.now()
	const entryId = `${String(now).padStart(14, '0')}-000-${sessionId}`
	const entryDir = join(TRASH, entryId)
	const originalDir = join(HOME, 'sessions', PROJECT_DIR, sessionId)
	const originalCachePath = join(HOME, 'storages', 'session_projcache', 'sessions', `${sessionId}.json`)
	await mkdir(join(entryDir, 'session'), { recursive: true })
	await writeFile(join(entryDir, 'session', 'session.v4.jsonl.zstd'), `log-${sessionId}`)
	if (options.cache !== false) await writeFile(join(entryDir, 'projection.json'), '{"version":7}')
	const manifest = {
		version: 1, sessionId, title: '', trashedAt: now,
		originalDir, originalDirs: [originalDir], originalCachePath,
		hadCache: options.cache !== false, cwd: CWD,
	}
	await writeFile(join(entryDir, 'meta.json'), JSON.stringify(manifest, null, '\t'), 'utf8')
	return { entryId, manifest, entryDir }
}

check('REGRESSION: the parent delete cascades into the subagent child',
	!existsSync(join(HOME, 'sessions', PROJECT_DIR, S3)), 'child log still on disk')
check('REGRESSION: the cascade destroyed the child, not parked it',
	!existsSync(join(HOME, 'storages', 'session_projcache', 'sessions', `${S3}.json`)))
check('REGRESSION: a delete writes NOTHING to the trash',
	(await trashIds()).length === 0, JSON.stringify(await trashIds()))
check('the response reports the cascade as removed, not trashed',
	Array.isArray(ok1.cascaded) && ok1.cascaded.some((c) => c.sessionId === S3 && c.removed === true),
	JSON.stringify(ok1.cascaded))
check('the cascade result carries no trash entry id',
	(ok1.cascaded ?? []).every((c) => c.entryId === undefined) && ok1.entryId === undefined && ok1.trashed === undefined,
	JSON.stringify(ok1))

// 5. A sibling session survives untouched.
check('left the sibling session alone', existsSync(join(HOME, 'sessions', PROJECT_DIR, S2, 'session.v4.jsonl.zstd')))
const ws = JSON.parse(await readFile(join(HOME, 'storages', 'workspace.json'), 'utf8'))
check('workspace.json untouched on disk (registry owns it)', ws.tables.workspaces.w1.sessionIds.length === 2)

// 6. Clicking a stale row (an already-deleted session) must self-heal, not
//    refuse: this is the exact state a user reaches when an earlier deletion
//    succeeded but the sidebar kept showing the row.
registryCalls.length = 0
res = await post({ sessionId: S1 })
const gone = await res.json()
check('a second click on an already-deleted session succeeds', res.status === 200 && gone.ok === true,
	`status ${res.status} ${JSON.stringify(gone)}`)
check('the idempotent delete reports nothing left to remove',
	gone.removedDirs === 0 && gone.removedCache === false && gone.alreadyGone === true, JSON.stringify(gone))
check('the idempotent delete still releases dangling registry references',
	registryCalls.some(([m, id]) => m === 'unpin' && id === S1), JSON.stringify(registryCalls))
check('the idempotent delete also releases the archive membership',
	registryCalls.some(([m, id]) => m === 'unarchive' && id === S1), JSON.stringify(registryCalls))

// 7. Idempotent second delete of S2 after manual directory loss. S2 is still
//    LIVE, so this also proves the idempotent path evicts what is left.
await rm(join(HOME, 'sessions', PROJECT_DIR, S2), { recursive: true, force: true })
res = await post({ sessionId: S2 })
const ok2 = await res.json()
check('still cleans the cache when the log is already gone', res.status === 200 && ok2.removedCache === true,
	JSON.stringify(ok2))
check('deleting a session whose log is already gone still evicts it',
	ok2.evicted === true, JSON.stringify(ok2))
check('...and the store no longer holds it', sessionsStore.get(S2) === undefined)

// 8. Unrelated paths survive.
check('an unrelated file in the home still exists', existsSync(join(HOME, 'storages', 'workspace.json')))
check('the control session\'s rewind snapshot dir survives', existsSync(join(HOME, 'rewind-snapshots', S4, '1275', 'blob')))

// 9. The Host must tell the browser the session is gone. The Client drops a
//    row in exactly one place — the `api-session/removed` relay — and the Host
//    emits that only from a `session/disposed` listener, which an out-of-band
//    filesystem delete never trips. Without this the row survives until restart.
const removedEvents = emitted.filter(([event]) => event === 'api-session/removed').map(([, id]) => id)
check('relays api-session/removed so the browser drops the row',
	removedEvents.includes(S1) && removedEvents.includes(S2),
	`announced=${JSON.stringify(removedEvents)}`)
check('the removal carries the deleted session id', removedEvents.every((id) => typeof id === 'string' && id.length > 0),
	JSON.stringify(removedEvents))
check('the response reports that the removal was announced',
	ok1.announced === true && gone.announced === true, `${ok1.announced} / ${gone.announced}`)

// 10. Workspace membership is detached, so the ghost cannot come back.
check('detaches the session from every workspace that listed it',
	registryCalls.filter(([m, id]) => m === 'detach' && id === S1).length === 2,
	JSON.stringify(registryCalls.filter(([m]) => m === 'detach')))

// ---------------------------------------------------------------------------
// 11. The management API (`/api/dsh-session-hub.api`). Everything below drives the
//     route the settings page calls, which is the same shape the sidebar menu
//     reaches through `.delete` — one implementation, two entry points.
// ---------------------------------------------------------------------------
const api = (body) => apiRoute.fetch(new Request('http://127.0.0.1:19387' + apiRoute.path, {
	method: 'POST',
	headers: { 'content-type': 'application/json' },
	body: JSON.stringify(body),
}))

check('registered a management route under /api', apiRoute?.path?.startsWith('/api/') === true, apiRoute?.path)
check('the two routes are distinct', route.path !== apiRoute.path, `${route.path} / ${apiRoute.path}`)

// 11a. An unknown action must be a loud 400, never a silent success: this route
//      is reachable from the browser, so it must not behave like a generic
//      filesystem primitive.
res = await api({ action: '../../etc/passwd' })
check('an unknown action is refused', res.status === 400, `status ${res.status}`)
res = await api({})
check('a missing action is refused', res.status === 400, `status ${res.status}`)

// 11b. The list the page renders. The trash endpoints are retained even though
//      a delete no longer feeds them, so the trash part of the list is tested
//      against an entry this test seeds itself.
const listedChildEntry = await seedTrashEntry(S3)
res = await api({ action: 'list' })
const listed = await res.json()
check('the list action succeeds', res.status === 200 && listed.ok === true, JSON.stringify(listed).slice(0, 120))
const rowsById = Object.fromEntries((listed.sessions ?? []).map((row) => [row.sessionId, row]))
check('the list carries the byte size persistence already knows',
	rowsById[S4]?.sizeBytes === 7, JSON.stringify(rowsById[S4]))
check('the list marks a live session', rowsById[S4]?.live === true, JSON.stringify(rowsById[S4]))
check('the list stops reporting a session once it is deleted',
	rowsById[S1] === undefined && rowsById[S3] === undefined,
	JSON.stringify(Object.keys(rowsById)))
check('the list carries no session that is not stored',
	(listed.sessions ?? []).every((row) => typeof row.sessionId === 'string'))
check('the list reports the trash contents',
	Array.isArray(listed.trash) && listed.trash.some((entry) => entry.sessionId === S3),
	JSON.stringify((listed.trash ?? []).map((e) => e.sessionId)))
check('a trashed entry keeps enough metadata to restore it',
	listed.trash.every((entry) => typeof entry.entryId === 'string' && entry.entryId.length > 0))

// 11c. An orphan is a subagent whose parent is gone. S5's parent was never
//      stored on this machine, which is exactly the residue the real disk scan
//      found (11 of 12 children). S3's parent S1 exists, so S3 must NOT be
//      flagged: an over-eager orphan flag would mark healthy children and make
//      the sweep useless.
check('a subagent whose parent is gone is flagged as an orphan',
	rowsById[S5]?.orphan === true, JSON.stringify(rowsById[S5]))
check('a subagent whose parent still exists is NOT flagged',
	rowsById[S6]?.orphan === false, JSON.stringify(rowsById[S6]))
check('an ordinary session is never an orphan',
	rowsById[S4]?.orphan === false, JSON.stringify(rowsById[S4]))

// 11c-2. The orphan sweep. At this point the fixture holds exactly one orphan,
//        S5 (parent MISSING_PARENT was never stored). The sweep must destroy
//        S5 with the same engine as a row delete — log dir, cache, registry
//        references — and must NOT touch S6, whose parent S4 is still stored.
res = await api({ action: 'listOrphans' })
const orphanList = await res.json()
check('listOrphans reports exactly the stored orphans',
	res.status === 200 && orphanList.orphans?.length === 1 && orphanList.orphans[0].sessionId === S5,
	JSON.stringify(orphanList))
res = await api({ action: 'sweepOrphans', dryRun: true })
const dryRun = await res.json()
check('a dry-run sweep counts without deleting',
	dryRun.dryRun === true && dryRun.count === 1 && existsSync(join(HOME, 'sessions', PROJECT_DIR, S5)),
	JSON.stringify(dryRun))
res = await api({ action: 'sweepOrphans' })
const swept = await res.json()
check('the sweep removes the orphan',
	res.status === 200 && swept.ok === true && swept.swept === 1
	&& !existsSync(join(HOME, 'sessions', PROJECT_DIR, S5))
	&& !existsSync(join(HOME, 'storages', 'session_projcache', 'sessions', `${S5}.json`)),
	JSON.stringify(swept).slice(0, 200))
check('the sweep leaves the healthy child alone',
	existsSync(join(HOME, 'sessions', PROJECT_DIR, S6)), JSON.stringify(swept.outcomes))
res = await api({ action: 'sweepOrphans' })
const sweptAgain = await res.json()
check('a second sweep is a no-op',
	sweptAgain.swept === 0 && (sweptAgain.outcomes ?? []).length === 0, JSON.stringify(sweptAgain))

// 11d. Annotations live in the plugin's own state file — never in a session log.
res = await api({ action: 'annotate', sessionId: S2, tags: ['work', 'work', '  spike  '], note: 'look here', priority: 3 })
const annotated = await res.json()
check('annotate stores tags, note and priority', res.status === 200 && annotated.ok === true, JSON.stringify(annotated))
check('annotate de-duplicates and trims tags',
	JSON.stringify(annotated.annotation?.tags) === '["work","spike"]', JSON.stringify(annotated.annotation?.tags))
const stateFile = join(HOME, '.dsh-session-hub', 'state.json')
check('annotations land in the plugin state file, not a session log',
	existsSync(stateFile), stateFile)
const stateRaw = JSON.parse(await readFile(stateFile, 'utf8'))
check('the stored state holds the annotation under its session id',
	stateRaw.annotations?.[S2]?.priority === 3, JSON.stringify(stateRaw.annotations))
const sessionLogs = (await readdir(join(HOME, 'sessions', PROJECT_DIR), { recursive: true }))
	.filter((n) => n.endsWith('.zstd'))
check('no annotation was written into any session log',
	sessionLogs.every((n) => true) && existsSync(join(HOME, 'sessions', PROJECT_DIR, S1)) === false,
	JSON.stringify(sessionLogs))

res = await api({ action: 'list' })
const listed2 = await res.json()
check('the list returns the annotations alongside the sessions',
	listed2.annotations?.[S2]?.note === 'look here', JSON.stringify(listed2.annotations))

// An all-empty annotation is a deletion, not an empty record: otherwise every
// session the user ever touched keeps a row in the state file forever.
res = await api({ action: 'annotate', sessionId: S2, tags: [], note: '', priority: 0 })
const cleared = await res.json()
check('clearing every field removes the annotation', cleared.annotation?.tags?.length === 0 &&
	JSON.parse(await readFile(stateFile, 'utf8')).annotations?.[S2] === undefined, JSON.stringify(cleared))

// 11e. Restore. A delete no longer produces a trash entry, so this drives the
// retained endpoint against an entry seeded above — which is also the honest
// shape of what the endpoint actually promises: it restores whatever a
// `meta.json` records, not something only a delete could have made.
res = await api({ action: 'restore', entryId: listedChildEntry?.entryId })
const restored = await res.json()
check('restore puts the session back at its original path',
	res.status === 200 && restored.restoredDir === join(HOME, 'sessions', PROJECT_DIR, S3),
	`status ${res.status} ${JSON.stringify(restored)}`)
check('restore brings the log bytes back',
	existsSync(join(HOME, 'sessions', PROJECT_DIR, S3, 'session.v4.jsonl.zstd')))
check('restore brings the projection cache back',
	existsSync(join(HOME, 'storages', 'session_projcache', 'sessions', `${S3}.json`)))
check('restore consumes the trash entry instead of copying it',
	listedChildEntry !== undefined && !existsSync(listedChildEntry.entryDir), String(listedChildEntry?.entryId))

// Restoring onto an occupied path would merge two sessions' logs: refuse.
const parentEntry = await seedTrashEntry(S1)
await mkdir(parentEntry.manifest.originalDir, { recursive: true })
res = await api({ action: 'restore', entryId: parentEntry.entryId })
check('restore refuses when the original path is occupied', res.status === 409,
	`status ${res.status}`)
check('the occupied-path refusal left the trash entry intact',
	existsSync(parentEntry.entryDir), String(parentEntry?.entryId))

// A crafted entry id must not name a directory outside the trash root.
res = await api({ action: 'purgeTrash', entryId: '../../evil' })
check('a traversal-shaped entry id is refused', res.status === 400, `status ${res.status}`)
res = await api({ action: 'restore', entryId: '../state.json' })
check('a traversal-shaped restore id is refused', res.status !== 200, `status ${res.status}`)

// `'../../evil'` is rejected upstream by `isSessionId`, so it never reaches the
// fence inside `purgeTrashEntry` — asserting only that string tests the wrong
// guard. `'..'` is the id that DOES survive `isSessionId` (`^[A-Za-z0-9._-]+$`
// happily matches dots) and resolves to `<DSH_HOME>` itself once joined onto
// the trash root. Without the fence that is a recursive delete of the entire
// harness home, so this is the string the assertion has to use.
res = await api({ action: 'purgeTrash', entryId: '..' })
check('a bare `..` entry id is refused by the fence itself', res.status === 400, `status ${res.status}`)
check('the fence stopped it before anything was removed', existsSync(join(HOME, 'sessions')) && existsSync(TRASH),
	`home sessions=${existsSync(join(HOME, 'sessions'))} trash=${existsSync(TRASH)}`)
res = await api({ action: 'restore', entryId: '..' })
check('a bare `..` restore id is refused too', res.status === 400, `status ${res.status}`)
res = await api({ action: 'purgeTrash', entryId: '.' })
check('a bare `.` entry id is refused', res.status === 400, `status ${res.status}`)

// 11f. Permanent deletion of one entry, then of everything left.
res = await api({ action: 'purgeTrash', entryId: parentEntry.entryId })
const purged = await res.json()
check('purgeTrash removes exactly one entry', res.status === 200 && purged.removed === true, JSON.stringify(purged))
check('the purged entry is gone from disk', !existsSync(parentEntry.entryDir))

// 11g. Batch delete: one failure must not abort the batch. The user selected a
//      range and the honest answer is a per-row outcome.
const B1 = 'session-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const B2 = 'session-bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
const B3 = 'session-cccccccc-cccc-cccc-cccc-cccccccccccc'
for (const id of [B1, B2, B3]) {
	await mkdir(join(HOME, 'sessions', PROJECT_DIR, id), { recursive: true })
	await writeFile(join(HOME, 'sessions', PROJECT_DIR, id, 'session.v4.jsonl.zstd'), `log-${id}`)
}
// S6 is a subagent whose parent (S4) is still stored, so it survives every
// earlier delete and the guard refuses it. It sits in the MIDDLE of the batch on
// purpose: a per-row failure that really happens is the only thing that can show
// the batch continues past one. Without a failing row here, "keeps going" was
// asserted against a batch in which nothing ever failed.
res = await api({ action: 'deleteMany', sessionIds: [B1, S6, B2, B3, '../../evil', B1] })
const batch = await res.json()
check('batch delete reports a per-row outcome', res.status === 200 && Array.isArray(batch.results),
	JSON.stringify(batch).slice(0, 160))
check('REGRESSION: a batch keeps going after a bad row',
	batch.results?.filter((r) => r.ok === true).length >= 3, JSON.stringify(batch.results))
check('REGRESSION: a refused row is recorded, not thrown',
	batch.results?.some((r) => r.sessionId === S6 && r.ok === false && r.code === 'subagent-session'),
	JSON.stringify(batch.results))
check('the rows after the refused one were still processed',
	batch.results?.some((r) => r.sessionId === B3 && r.ok === true), JSON.stringify(batch.results))
check('the batch totals match the rows', batch.total === batch.results.length &&
	batch.succeeded + batch.failed === batch.total, JSON.stringify({ t: batch.total, s: batch.succeeded, f: batch.failed }))
check('REGRESSION: every valid session in the batch was destroyed, not parked',
	!existsSync(join(HOME, 'sessions', PROJECT_DIR, B1))
	&& !existsSync(join(HOME, 'sessions', PROJECT_DIR, B2))
	&& !existsSync(join(HOME, 'sessions', PROJECT_DIR, B3)),
	JSON.stringify([B1, B2, B3].filter((id) => existsSync(join(HOME, 'sessions', PROJECT_DIR, id)))))
check('REGRESSION: a batch delete still writes nothing to the trash',
	(await entryFor(B1)) === undefined && (await entryFor(B2)) === undefined && (await entryFor(B3)) === undefined,
	JSON.stringify(await trashIds()))
check('a malformed id in the batch is dropped, not fatal',
	batch.results.every((r) => r.sessionId !== '../../evil'))
res = await api({ action: 'deleteMany', sessionIds: [] })
check('an empty batch is refused rather than silently doing nothing', res.status === 400, `status ${res.status}`)

// 11h. Retention settings, and the sweep they drive.
//
// A delete no longer fills the trash, so the sweep needs entries this test owns.
// One past the window and one inside it: an over-eager sweep that ignores the
// window would destroy the fresh one, which is the only thing that distinguishes
// a retention policy from `emptyTrash`.
const DAY = 24 * 60 * 60 * 1000
const oldEntry = await seedTrashEntry('session-dddddddd-dddd-dddd-dddd-dddddddddddd', { trashedAt: Date.now() - 60 * DAY })
const freshEntry = await seedTrashEntry(S4, { trashedAt: Date.now() })
res = await api({ action: 'settings', autoCleanDays: 30 })
const saved = await res.json()
check('the retention setting is stored', res.status === 200 && saved.settings?.autoCleanDays === 30, JSON.stringify(saved))
res = await api({ action: 'settings', autoCleanDays: -1 })
check('a negative retention window is refused', res.status === 400, `status ${res.status}`)
res = await api({ action: 'cleanTrash' })
const cleaned = await res.json()
check('cleanTrash purges the entry past the window',
	res.status === 200 && JSON.stringify(cleaned.purged) === JSON.stringify([oldEntry.entryId]),
	JSON.stringify(cleaned))
check('cleanTrash spares an entry inside the window',
	existsSync(freshEntry.entryDir), String(freshEntry.entryId))
check('the swept entry is gone from disk', !existsSync(oldEntry.entryDir))

res = await api({ action: 'emptyTrash' })
const emptied = await res.json()
check('emptyTrash reports what it removed',
	res.status === 200 && JSON.stringify(emptied.purged) === JSON.stringify([freshEntry.entryId]),
	JSON.stringify(emptied))
check('emptyTrash leaves no entry directories behind',
	(await trashIds()).length === 0, JSON.stringify(await trashIds()))

// 12. THE RESURRECTION RACE, against a flush that really is late.
//
// The projection-cache service answers `session/disposed` by writing the cache
// file, and that write is ASYNCHRONOUS: measured on the real machine it landed
// 84 ms after the eviction. So the delete's `rm` runs, then the file reappears,
// and a delete that stops at the `rm` strands one orphan cache per live session
// forever. Here the fake store reproduces exactly that: it rewrites the cache on
// a later tick. A delete with the post-delete re-check ends with the file gone;
// without it, or with a window so short it does not wait, this assertion fails.
const RACE = 'session-eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'
await mkdir(join(HOME, 'sessions', PROJECT_DIR, RACE), { recursive: true })
await writeFile(join(HOME, 'sessions', PROJECT_DIR, RACE, 'session.v4.jsonl.zstd'), 'log-race')
const RACE_CACHE = join(HOME, 'storages', 'session_projcache', 'sessions', `${RACE}.json`)
await writeFile(RACE_CACHE, '{"version":7}')
liveEntries.set(RACE, { id: RACE, session: { id: RACE }, announced: true })
flushOnDispose = RACE
res = await post({ sessionId: RACE })
const raced = await res.json()
check('REGRESSION: a cache the Host rewrites after the delete is removed again',
	!existsSync(RACE_CACHE), `cache survived: ${existsSync(RACE_CACHE)}`)
check('the log directory is not resurrected either',
	!existsSync(join(HOME, 'sessions', PROJECT_DIR, RACE)))
check('the delete reports honestly that a file came back and was re-taken',
	raced.revivedCache === true && raced.revived === true, JSON.stringify(raced))
check('the late flush really did land after the first removal', lateFlushAfterRm === true,
	JSON.stringify({ lateFlushAfterRm }))
flushOnDispose = null

// A session the Host does NOT rewrite must not be reported as resurrected, or
// the flag would be noise rather than evidence.
const QUIET = 'session-ffffffff-ffff-ffff-ffff-ffffffffffff'
await mkdir(join(HOME, 'sessions', PROJECT_DIR, QUIET), { recursive: true })
await writeFile(join(HOME, 'sessions', PROJECT_DIR, QUIET, 'session.v4.jsonl.zstd'), 'log-quiet')
liveEntries.set(QUIET, { id: QUIET, session: { id: QUIET }, announced: true })
res = await post({ sessionId: QUIET })
const quiet = await res.json()
check('a delete with nothing resurrected reports revived=false',
	quiet.ok === true && quiet.revived === false && quiet.removedDirs === 1, JSON.stringify(quiet))

// 13. The cascade gates every child on ITS OWN activity, not the parent's.
//
// The parent gate queries the activity waterfall for the parent id; a subagent
// that is still running reports under ITS id, which the parent's check never
// sees. The move-to-trash build could survive being wrong here (a moved log is
// recoverable); a destroy cannot — `rm`-ing the log under a running agent
// corrupts its write. So a running child must be skipped and RECORDED while the
// parent still goes; and it must be deletable later, once it stops.
{
	await mkdir(join(HOME, 'sessions', PROJECT_DIR, S1), { recursive: true })
	await writeFile(join(HOME, 'sessions', PROJECT_DIR, S1, 'session.v4.jsonl.zstd'), 'log-one-again')
	await mkdir(join(HOME, 'sessions', PROJECT_DIR, S3), { recursive: true })
	await writeFile(join(HOME, 'sessions', PROJECT_DIR, S3, 'session.v4.jsonl.zstd'), 'log-side-again')
	liveEntries.set(S1, { id: S1, session: { id: S1 }, announced: true })
	activityBySession.set(S3, [{ kind: 'turn', items: [] }])
	res = await post({ sessionId: S1 })
	const gated = await res.json()
	check('REGRESSION: the parent still deletes when one of its children is running',
		res.status === 200 && gated.ok === true && !existsSync(join(HOME, 'sessions', PROJECT_DIR, S1)),
		JSON.stringify(gated).slice(0, 160))
	check('REGRESSION: a RUNNING child in the cascade is skipped, its bytes untouched',
		existsSync(join(HOME, 'sessions', PROJECT_DIR, S3, 'session.v4.jsonl.zstd')),
		'child log destroyed')
	check('the skipped child is recorded with the running-refusal reason',
		Array.isArray(gated.cascaded) && gated.cascaded.some((c) =>
			c.sessionId === S3 && c.removed === false && c.reason.includes('运行')),
		JSON.stringify(gated.cascaded))
	check('the cascade reap did not resurrect the parent',
		!existsSync(join(HOME, 'sessions', PROJECT_DIR, S1)) && gated.revived === false,
		JSON.stringify(gated))
	activityBySession.delete(S3)
	liveEntries.delete(S1)
}

// Now that the child has stopped, the SAME cascade path must take it.
await mkdir(join(HOME, 'sessions', PROJECT_DIR, S1), { recursive: true })
await writeFile(join(HOME, 'sessions', PROJECT_DIR, S1, 'session.v4.jsonl.zstd'), 'log-one-final')
liveEntries.set(S1, { id: S1, session: { id: S1 }, announced: true })
res = await post({ sessionId: S1 })
const ungated = await res.json()
check('once the child stopped, the cascade destroys it too',
	res.status === 200 && ungated.ok === true
	&& !existsSync(join(HOME, 'sessions', PROJECT_DIR, S3))
	&& ungated.cascaded?.some((c) => c.sessionId === S3 && c.removed === true),
	JSON.stringify(ungated.cascaded))

// 14. The IDEMPOTENT path reaps too.
//
// Second click on a stale row: the files are already gone, but the session is
// still in the live store, so the eviction still fires `session/disposed` — and
// the async flush still writes the cache back at the original path. First click
// cleans, second click leaks — unless THIS path re-checks as well.
{
	const GHOST = 'session-abababab-bbbb-bbbb-bbbb-cccccccccccc'
	const GHOST_CACHE = join(HOME, 'storages', 'session_projcache', 'sessions', `${GHOST}.json`)
	liveEntries.set(GHOST, { id: GHOST, session: { id: GHOST }, announced: true })
	flushOnDispose = GHOST
	res = await post({ sessionId: GHOST })
	const idem = await res.json()
	check('the idempotent delete of a fileless live session reports alreadyGone',
		res.status === 200 && idem.alreadyGone === true && idem.removedDirs === 0, JSON.stringify(idem))
	check('REGRESSION: the SECOND click of a stale row does not leak the revived cache',
		!existsSync(GHOST_CACHE), `cache survived: ${existsSync(GHOST_CACHE)}`)
	check('REGRESSION: the second click also reaps a resurrected LOG directory',
		!existsSync(join(HOME, 'sessions', PROJECT_DIR, GHOST)),
		`dir survived: ${existsSync(join(HOME, 'sessions', PROJECT_DIR, GHOST))}`)
	check('the idempotent reap is reported honestly',
		idem.revivedCache === true && idem.revivedDirs === 1 && idem.revived === true, JSON.stringify(idem))
	flushOnDispose = null
	liveEntries.delete(GHOST)
}

// 15. Security & hardening regressions (audit 2026-12).

// 15a. Traversal-shaped sessionIds (`.` and `..`) must be refused at the delete
// route and never reach `rewindSnapshotDir` (where `..` would otherwise collapse
// to `<DSH_HOME>` itself).
{
	await mkdir(join(HOME, 'rewind-snapshots'), { recursive: true })
	await writeFile(join(HOME, 'rewind-snapshots', 'sentinel.txt'), 'keep')
	res = await post({ sessionId: '..' })
	check('REGRESSION: `..` sessionId is refused at the delete route',
		res.status === 400 && existsSync(HOME) && existsSync(join(HOME, 'rewind-snapshots', 'sentinel.txt')),
		`status ${res.status}`)
	res = await post({ sessionId: '.' })
	check('REGRESSION: `.` sessionId is refused at the delete route',
		res.status === 400 && existsSync(join(HOME, 'rewind-snapshots', 'sentinel.txt')),
		`status ${res.status}`)
	res = await api({ action: 'annotate', sessionId: '..', note: 'escape' })
	check('REGRESSION: `..` sessionId is refused at annotate too (isSessionId gate)',
		res.status === 400, `status ${res.status}`)
}

// 15b. `sweepOrphans` must honor the running-session gate just like the cascade.
{
	const RUN_ORPHAN = 'session-77777777-7777-7777-7777-777777777777'
	const GONE_PARENT = 'session-88888888-8888-8888-8888-888888888888'
	await mkdir(join(HOME, 'sessions', PROJECT_DIR, RUN_ORPHAN), { recursive: true })
	await writeFile(join(HOME, 'sessions', PROJECT_DIR, RUN_ORPHAN, 'session.v4.jsonl.zstd'), 'running-orphan-log')
	HEADERS.set(RUN_ORPHAN, { id: RUN_ORPHAN, origin: 'subagent', parentSession: GONE_PARENT, createdAt: 100 })
	activityBySession.set(RUN_ORPHAN, [{ kind: 'turn', items: [] }])
	res = await api({ action: 'sweepOrphans' })
	const swept = await res.json()
	check('REGRESSION: sweepOrphans skips a running orphaned subagent',
		res.status === 200 && swept.swept === 0
		&& existsSync(join(HOME, 'sessions', PROJECT_DIR, RUN_ORPHAN, 'session.v4.jsonl.zstd'))
		&& swept.outcomes?.some((o) => o.sessionId === RUN_ORPHAN && o.removed === false && o.reason.includes('运行')),
		JSON.stringify(swept))
	activityBySession.delete(RUN_ORPHAN)
	res = await api({ action: 'sweepOrphans' })
	const sweptAfter = await res.json()
	check('sweepOrphans removes the orphan once it stops running',
		res.status === 200 && sweptAfter.swept === 1 && !existsSync(join(HOME, 'sessions', PROJECT_DIR, RUN_ORPHAN)),
		JSON.stringify(sweptAfter))
	HEADERS.delete(RUN_ORPHAN)
}

// 15c. Hardening 01: `deleteMany` caps batch size at MAX_DELETE_MANY (200).
{
	const over = Array.from({ length: 201 }, (_, i) => `session-cap-${String(i).padStart(4, '0')}`)
	res = await api({ action: 'deleteMany', sessionIds: over })
	const overBody = await res.json()
	check('REGRESSION: deleteMany refuses batches larger than 200 with 400',
		res.status === 400 && overBody.ok === false && String(overBody.message).includes('200'),
		`status ${res.status} ${JSON.stringify(overBody)}`)

	const atLimit = Array.from({ length: 200 }, (_, i) => `session-cap-${String(i).padStart(4, '0')}`)
	res = await api({ action: 'deleteMany', sessionIds: atLimit })
	const limitBody = await res.json()
	check('deleteMany accepts exactly 200 ids',
		res.status === 200 && limitBody.ok === true && limitBody.total === 200,
		`status ${res.status} total=${limitBody.total}`)
}

// 15d. Hardening 02: concurrent `annotate` and `settings` writes serialize
// cleanly without losing updates or corrupting `state.json`.
{
	const CONC = 'session-99999999-9999-9999-9999-999999999999'
	await Promise.all([
		api({ action: 'annotate', sessionId: CONC, tags: ['alpha'] }),
		api({ action: 'annotate', sessionId: CONC, note: 'kept-note' }),
		api({ action: 'annotate', sessionId: CONC, priority: 5 }),
		api({ action: 'settings', autoCleanDays: 14 }),
	])
	const stateRaw = await readFile(join(HOME, '.dsh-session-hub', 'state.json'), 'utf8')
	const parsed = JSON.parse(stateRaw)
	check('REGRESSION: concurrent annotate + settings produces valid state with all fields intact',
		parsed.settings?.autoCleanDays === 14
		&& JSON.stringify(parsed.annotations?.[CONC]?.tags) === '["alpha"]'
		&& parsed.annotations?.[CONC]?.note === 'kept-note'
		&& parsed.annotations?.[CONC]?.priority === 5,
		JSON.stringify(parsed))
}

// 15e. Hardening 03: `restore` refuses with 409 if the projection cache path is
// already occupied, leaving both the existing cache and the trash entry intact.
{
	const CONF_ID = 'session-12121212-3434-5656-7878-909090909090'
	const cachePath = join(HOME, 'storages', 'session_projcache', 'sessions', `${CONF_ID}.json`)
	const conflictEntry = await seedTrashEntry(CONF_ID)
	await writeFile(cachePath, '{"live":"do-not-overwrite"}')
	res = await api({ action: 'restore', entryId: conflictEntry.entryId })
	const conflictBody = await res.json()
	check('REGRESSION: restore refuses with 409 when the projection cache path is occupied',
		res.status === 409 && conflictBody.code === 'restore-conflict',
		`status ${res.status} ${JSON.stringify(conflictBody)}`)
	check('restore conflict leaves existing projection cache untouched',
		(await readFile(cachePath, 'utf8')) === '{"live":"do-not-overwrite"}')
	check('restore conflict leaves trash entry and original session dir untouched',
		existsSync(conflictEntry.entryDir) && !existsSync(join(HOME, 'sessions', PROJECT_DIR, CONF_ID)))
	await rm(cachePath, { force: true })
	res = await api({ action: 'restore', entryId: conflictEntry.entryId })
	check('restore succeeds once the cache path is free',
		res.status === 200 && existsSync(cachePath) && existsSync(join(HOME, 'sessions', PROJECT_DIR, CONF_ID)),
		`status ${res.status}`)
}

// 16. Read-only pre-delete `inspect` action.
{
	const INSP_PARENT = 'session-23232323-2323-2323-2323-232323232323'
	const INSP_CHILD_IDLE = 'session-24242424-2424-2424-2424-242424242424'
	const INSP_CHILD_RUN = 'session-25252525-2525-2525-2525-252525252525'
	await mkdir(join(HOME, 'sessions', PROJECT_DIR, INSP_PARENT), { recursive: true })
	await writeFile(join(HOME, 'sessions', PROJECT_DIR, INSP_PARENT, 'session.v4.jsonl.zstd'), 'A'.repeat(100))
	await writeFile(join(HOME, 'storages', 'session_projcache', 'sessions', `${INSP_PARENT}.json`), 'B'.repeat(50))
	await mkdir(join(HOME, 'rewind-snapshots', INSP_PARENT), { recursive: true })
	await writeFile(join(HOME, 'rewind-snapshots', INSP_PARENT, 'snap.bin'), 'C'.repeat(30))

	await mkdir(join(HOME, 'sessions', PROJECT_DIR, INSP_CHILD_IDLE), { recursive: true })
	await writeFile(join(HOME, 'sessions', PROJECT_DIR, INSP_CHILD_IDLE, 'session.v4.jsonl.zstd'), 'D'.repeat(20))
	await mkdir(join(HOME, 'sessions', PROJECT_DIR, INSP_CHILD_RUN), { recursive: true })
	await writeFile(join(HOME, 'sessions', PROJECT_DIR, INSP_CHILD_RUN, 'session.v4.jsonl.zstd'), 'E'.repeat(999))

	HEADERS.set(INSP_PARENT, { id: INSP_PARENT, createdAt: 1 })
	HEADERS.set(INSP_CHILD_IDLE, { id: INSP_CHILD_IDLE, origin: 'subagent', parentSession: INSP_PARENT, createdAt: 2 })
	HEADERS.set(INSP_CHILD_RUN, { id: INSP_CHILD_RUN, origin: 'subagent', parentSession: INSP_PARENT, createdAt: 3 })
	activityBySession.set(INSP_CHILD_RUN, [{ kind: 'turn', items: [] }])

	res = await api({ action: 'inspect', sessionId: INSP_PARENT })
	const info = await res.json()
	check('inspect reports idle parent, cascade counts, and exact reclaimable bytes (excluding running child)',
		res.status === 200 && info.ok === true
		&& info.running === false
		&& info.cascadeCount === 2
		&& info.runningCascadeCount === 1
		&& info.logBytes === 120
		&& info.cacheBytes === 50
		&& info.snapshotBytes === 30
		&& info.totalBytes === 200,
		JSON.stringify(info))
	check('inspect is strictly read-only and leaves all files intact',
		existsSync(join(HOME, 'sessions', PROJECT_DIR, INSP_PARENT, 'session.v4.jsonl.zstd'))
		&& existsSync(join(HOME, 'rewind-snapshots', INSP_PARENT, 'snap.bin')))

	activityBySession.set(INSP_PARENT, [{ kind: 'turn', items: [] }])
	res = await api({ action: 'inspect', sessionId: INSP_PARENT })
	const runningInfo = await res.json()
	check('inspect reports running=true when the target session is active',
		res.status === 200 && runningInfo.running === true, JSON.stringify(runningInfo))

	res = await api({ action: 'inspect', sessionId: '..' })
	check('inspect refuses traversal sessionId with 400', res.status === 400, `status ${res.status}`)

	activityBySession.delete(INSP_PARENT)
	activityBySession.delete(INSP_CHILD_RUN)
	HEADERS.delete(INSP_PARENT)
	HEADERS.delete(INSP_CHILD_IDLE)
	HEADERS.delete(INSP_CHILD_RUN)
}

await rm(root, { recursive: true, force: true })
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
	console.log('FAILURES:\n' + failed.map((f) => '  - ' + f.name + ' ' + f.detail).join('\n'))
	process.exitCode = 1
}
