/**
 * Offline test of dsh-purge's Host half against a synthetic fixture.
 *
 * Builds a throwaway DSH_HOME that mimics the real layout, then exercises the
 * route handler through the plugin's own entry point. No real session is
 * touched: DSH_HOME is redirected at the temp fixture for the duration.
 */
import { mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const root = join(tmpdir(), 'dsh-purge-selftest')
await rm(root, { recursive: true, force: true })

const HOME = join(root, 'home')
const CWD = 'C:\\Users\\Test\\project'
const PROJECT_DIR = '--C-Users-Test-project--'
const S1 = 'session-11111111-1111-1111-1111-111111111111'
const S2 = 'session-22222222-2222-2222-2222-222222222222'
/** A subagent-origin child, as better-sidebar creates for each Side Chat thread. */
const S3 = 'session-33333333-3333-3333-3333-333333333333'

await mkdir(join(HOME, 'sessions', PROJECT_DIR, S1), { recursive: true })
await writeFile(join(HOME, 'sessions', PROJECT_DIR, S1, 'session.v4.jsonl.zstd'), 'log-one')
await mkdir(join(HOME, 'sessions', PROJECT_DIR, S2), { recursive: true })
await writeFile(join(HOME, 'sessions', PROJECT_DIR, S2, 'session.v4.jsonl.zstd'), 'log-two')
await mkdir(join(HOME, 'sessions', PROJECT_DIR, S3), { recursive: true })
await writeFile(join(HOME, 'sessions', PROJECT_DIR, S3, 'session.v4.jsonl.zstd'), 'log-side')
await mkdir(join(HOME, 'storages', 'session_projcache', 'sessions'), { recursive: true })
await writeFile(join(HOME, 'storages', 'session_projcache', 'sessions', `${S1}.json`), '{"version":7}')
await writeFile(join(HOME, 'storages', 'session_projcache', 'sessions', `${S2}.json`), '{"version":7}')
await writeFile(join(HOME, 'storages', 'workspace.json'), JSON.stringify({
	unit: { name: 'workspace', version: 2 },
	global: { initialized: true, workspaceIds: ['w1'], archivedSessionIds: [S1], pinnedSessionIds: [S2] },
	tables: { workspaces: { w1: { path: CWD, title: 'project', sessionIds: [S1, S2] } } },
}))

// Redirect the harness home before the plugin is imported.
process.env.DSH_HOME = HOME

const { apply } = await import('../index.js')

/** Captured route registration. */
let route
/** Calls recorded on the fake registry. */
const registryCalls = []
/** Events emitted by the plugin, as `[event, ...args]`. */
const emitted = []
/** Canned activity answer. */
let activity = []

const ctx = {
	effect: (fn) => { fn(); return () => {} },
	connection: { fetch: { register: (r) => { route = r; return () => {} } } },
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
			// Mirrors the shipped shape: snapshots of `{ header, revision, sizeBytes }`.
			// S3 is a subagent child (a Side Chat thread); S1/S2 are ordinary.
			return {
				list: async () => [
					{ header: { id: S1, cwd: CWD }, revision: 'r1', sizeBytes: 7 },
					{ header: { id: S2, cwd: CWD }, revision: 'r2', sizeBytes: 7 },
					{
						header: { id: S3, cwd: CWD, origin: 'subagent', parentSession: S1, delegationDepth: 1 },
						revision: 'r3',
						sizeBytes: 8,
					},
				],
			}
		}
		return undefined
	},
	waterfall: async (_event, _payload, fallback) => (activity.length > 0 ? activity : fallback()),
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
for (const id of [S1, S2]) liveEntries.set(id, { id, session: { id }, announced: true })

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
	},
	async flush() { /* nothing buffered in the fake */ },
}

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
res = await post({ sessionId: 'session-44444444-4444-4444-4444-444444444444' })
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
check('REGRESSION: the session was evicted from the live store',
	ok1.evicted === true, JSON.stringify(ok1))
check('REGRESSION: the store no longer holds it', sessionsStore.get(S1) === undefined)
check('REGRESSION: the eviction emitted session/disposed (the harness own removal path)',
	disposed.includes(S1), JSON.stringify(disposed))
check('REGRESSION: the archive membership was RELEASED (keeping it would leave an archived row)',
	registryCalls.some(([m, id]) => m === 'unarchive' && id === S1), JSON.stringify(registryCalls))
check('REGRESSION: the session was never archived (archiving RELOCATES the row)',
	!registryCalls.some(([m]) => m === 'archive'), JSON.stringify(registryCalls))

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

await rm(root, { recursive: true, force: true })
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
	console.log('FAILURES:\n' + failed.map((f) => '  - ' + f.name + ' ' + f.detail).join('\n'))
	process.exitCode = 1
}
