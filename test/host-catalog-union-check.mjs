/**
 * Regression test for the actual cause of "the row survives deletion".
 *
 * WHAT THE BUG REALLY IS (verified against shipped source this session):
 *
 *   `dsh-session-query/lib/index.js:95-116` `SessionCorpus.listSessions()` builds
 *   the Host's catalog as a UNION of two sources:
 *
 *     for (const header of persisted) records.set(header.id, {...})   // disk
 *     for (const session of this._ctx.sessions.list())                 // LIVE HOST MEMORY
 *       records.set(session.id, { header, live: true, persisted })
 *
 *   The live loop runs second and overwrites by id. A session still attached to
 *   the Host's SessionStore is therefore listed on EVERY pull regardless of what
 *   is (or is not) on disk. Deleting the log and the projection cache changes
 *   nothing for such a session: it is re-added from memory on the next pull,
 *   which is why the row survived and why only a restart ever cleared it.
 *
 *   A session leaves the store in exactly one place — the disposer returned by
 *   `SessionStore.enter()` (`dsh-session/lib/index.js:1767 detachEntered`, which
 *   emits `session/disposed`). That disposer is owned by the fiber that created
 *   the session. Releasing a *client* reference is NOT it: `ClientSessions.drop()`
 *   (`client.js:2413`) only deletes the client-side instance and returns a
 *   stream-teardown promise.
 *
 * Two earlier theories are REFUTED by the same source and are pinned here so they
 * cannot come back:
 *
 *   - "a resident client reference re-injects the row" — `projectList()`
 *     (`client.js:3543-3546`) re-injects ONLY when `subagentAddress(id) !== void 0`,
 *     i.e. subagent rows only. `ids` is built solely from `items`.
 *   - "a refresh re-adds it" — `mergeOrderedBaseline` (`client.js:556-580`) keeps
 *     only ids present in the fresh Host baseline, so a pull cannot resurrect.
 *
 * This test drives the REAL `purgeSession()` from `index.js` (extracted through a
 * stub loader) against a faithful model of the Host store, and asserts the user's
 * exact symptom: after a confirmed delete the Host catalog must no longer list it.
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = await readFile(join(here, '..', 'index.js'), 'utf8')

/**
 * Pull a top-level `function name(...)` / `async function name(...)` block.
 * @param {string} code source to scan
 * @param {string} name function to extract
 * @returns {string} the function text
 */
function extractFunction(code, name) {
	const start = code.search(new RegExp(`^(?:async )?function ${name}\\(`, 'm'))
	if (start === -1) throw new Error(`cannot find function ${name} in index.js`)
	let depth = 0
	for (let i = code.indexOf('{', start); i < code.length; i++) {
		if (code[i] === '{') depth++
		else if (code[i] === '}' && --depth === 0) return code.slice(start, i + 1)
	}
	throw new Error(`unbalanced braces in ${name}`)
}

// ---------------------------------------------------------------------------
// Fake filesystem + path helpers (win32 shaped, no regex escaping needed)
// ---------------------------------------------------------------------------

// The real `dshHome()` reads $DSH_HOME before the injected `homedir()`, so the
// ambient value must be pinned or this test would resolve the developer's home.
const HOME = '/home/u/.dsh'
process.env.DSH_HOME = HOME

const disk = new Set()

/** Join segments the way node:path.join does for this test's fake fs. */
const J = (...parts) => parts.filter((p) => p !== '').join('/')

/** The session id encoded as one directory segment, mirroring encodeSegment. */
function ENCODE(raw) {
	if (raw === '.') return '~002E'
	if (raw === '..') return '~002E~002E'
	let out = ''
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i]
		if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch
		else out += '~' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')
	}
	return out
}

const ENOENT = Object.assign(new Error('ENOENT'), { code: 'ENOENT' })

const SESSIONS = `${HOME}/sessions`
const CACHE = `${HOME}/storages/session_projcache/sessions`
const PROJ_A = `${SESSIONS}/--proj-a--`
const PROJ_B = `${SESSIONS}/--proj-b--`

/** Fake `readdir(root, {withFileTypes})` returning only project directories. */
async function readdir(root) {
	const prefix = root + '/'
	const names = new Map()
	for (const key of disk) {
		if (!key.startsWith(prefix)) continue
		const rest = key.slice(prefix.length)
		const slash = rest.indexOf('/')
		if (slash === -1) continue
		const name = rest.slice(0, slash)
		if (!names.has(name)) names.set(name, { name, isDirectory: () => true })
	}
	if (names.size === 0) throw ENOENT
	return [...names.values()]
}

/**
 * Fake `stat`. A path is a directory when any seeded file lives under it, which
 * is what makes the real `findSessionDirs` locate a session directory.
 * @param {string} p path to test
 * @returns {Promise<{isDirectory: () => boolean}>} the stat result
 */
async function stat(p) {
	const prefix = p + '/'
	const isDir = disk.has(p) || [...disk].some((k) => k.startsWith(prefix))
	if (!isDir) throw ENOENT
	return { isDirectory: () => true }
}

/** Fake `rm(path, {recursive})` removing the entry and anything beneath it. */
async function rm(p) {
	const prefix = p + '/'
	for (const key of [...disk]) if (key === p || key.startsWith(prefix)) disk.delete(key)
}

/** Fake `mkdir`: the fake filesystem only materializes paths that hold files. */
async function mkdir() { /* directories are implied by the files under them */ }

/** `node:path.dirname` for the fake filesystem's POSIX-shaped paths. */
const DIRNAME = (p) => {
	const at = p.lastIndexOf('/')
	return at <= 0 ? '/' : p.slice(0, at)
}

/** Fake `rename`: re-root every key beneath `from` under `to`. */
async function rename(from, to) {
	const prefix = from + '/'
	const moves = []
	for (const key of disk) {
		if (key === from) moves.push([key, to])
		else if (key.startsWith(prefix)) moves.push([key, to + key.slice(from.length)])
	}
	if (moves.length === 0) throw ENOENT
	for (const [key] of moves) disk.delete(key)
	for (const [key, next] of moves) disk.add(next)
}

/** Fake `cp` (recursive): copy every key beneath `from` to `to`. */
async function cp(from, to) {
	const prefix = from + '/'
	const copies = []
	for (const key of disk) {
		if (key === from) copies.push([key, to])
		else if (key.startsWith(prefix)) copies.push([key, to + key.slice(from.length)])
	}
	if (copies.length === 0) throw ENOENT
	for (const [, next] of copies) disk.add(next)
}

/** Bytes written through the fake `writeFile`. */
const fakeFiles = new Map()

/** Fake `readFile`: the only files this test reads are trash manifests. */
async function readFileFake(p) {
	for (const key of disk) {
		if (key !== p) continue
		return fakeFiles.get(key) ?? '{}'
	}
	throw ENOENT
}

/** Fake `writeFile`: records the bytes so a manifest can be read back. */
async function writeFileFake(p, data) {
	disk.add(p)
	fakeFiles.set(p, String(data))
}

/**
 * Fake `setTimeout` for the post-delete reaper. The reaper exists to re-take a
 * projection cache the Host rewrites asynchronously after `session/disposed`;
 * `onDelay` is how a test models that rewrite landing inside the grace window.
 */
let onDelay = null
const setTimeoutFake = (fn) => { const revive = onDelay; onDelay = null; if (revive !== null) revive(); fn(); return 0 }

const names = ['dshHome', 'encodeSegment', 'isSessionId', 'sessionRoot', 'projectionCachePath', 'rewindSnapshotDir',
	'trashRoot', 'stateDir', 'reapWindowMs', 'sleep', 'findSessionDirs', 'exists', 'removeIfPresent',
	'movePath', 'readTrashManifest', 'listTrashEntries', 'statePath', 'emptyState', 'readState',
	'writeState', 'annotationFor', 'sessionActivity', 'isLive', 'sessionHeader', 'refuseSubagent',
	'evictFromLiveStore', 'releaseRegistryReferences', 'announceRemoval', 'findSubagentDescendants',
	'destroySession', 'purgeSession']
const body = names.map((n) => extractFunction(source, n)).join('\n\n')

// The extracted functions read two module-level constants that live outside any
// function body, so they are re-declared here from the source of truth: pulling
// the literal out of index.js keeps this test from drifting if either is renamed.
const literal = (name) => {
	const match = new RegExp(`const ${name} = '([^']+)'`).exec(source)
	if (match === null) throw new Error(`cannot find const ${name} in index.js`)
	return match[1]
}
const CONSTANTS = `const TRASH_DIR_NAME = ${JSON.stringify(literal('TRASH_DIR_NAME'))}\n`
	+ `const STATE_DIR_NAME = ${JSON.stringify(literal('STATE_DIR_NAME'))}\n`

// eslint-disable-next-line no-new-func
const { purgeSession } = new Function(
	'readdir', 'rm', 'stat', 'homedir', 'join', 'resolve', 'cp', 'mkdir', 'readFile', 'rename', 'writeFile', 'dirname', 'setTimeout',
	`${CONSTANTS}${body}\nreturn { purgeSession }`,
)(readdir, rm, stat, () => '/home/u', J, J, cp, mkdir, readFileFake, rename, writeFileFake, DIRNAME, setTimeoutFake)
// ---------------------------------------------------------------------------
// Host context + the real catalog union
// ---------------------------------------------------------------------------

/**
 * Build a Host context modelling the SessionStore / SessionCorpus union.
 *
 * `live` is the SessionStore set. `agentBacked` is the narrower Agent registry
 * set, kept separate so a test can model a session held by the store with NO
 * agent behind it — exactly the case an `agents`-only liveness check misses.
 *
 * @param {string[]} live ids held by the Host SessionStore
 * @param {string[]} [agentBacked] subset that also has a live Agent
 * @returns {object} ctx with an `attached` set and emission bookkeeping
 */
function makeCtx(live, agentBacked = live) {
	const attached = new Set(live)
	const withAgent = new Set(agentBacked)
	const workspaces = [{
		detached: new Set(),
		async detachSession(id) { this.detached.add(id) },
	}]
	const registry = {
		archivedSessionIds: [],
		list: () => workspaces,
		// Mirrors `workspaceRegistry.archiveSession` (dsh-workspace/lib/index.js:524):
		// it refuses an id it cannot resolve, and drops the pin in the same write.
		async archiveSession(id) {
			if (this.archivedSessionIds.includes(id)) return
			if (!attached.has(id)) throw new Error(`unknown session ${id}`)
			this.archivedSessionIds = [...this.archivedSessionIds, id]
		},
		async unarchiveSession(id) {
			this.archivedSessionIds = this.archivedSessionIds.filter((x) => x !== id)
		},
		async unpinSession() {},
	}

	// The real SessionStore's eviction API, modelled exactly
	// (dsh-session/lib/index.js): `liveEntryFor(session)` returns the entry or
	// throws, and `detachEntered(entry)` is the ONLY place `store.delete` runs.
	// `emitDisposed` fires `session/disposed` when the entry was announced.
	const liveEntries = new Map()
	for (const id of attached) liveEntries.set(id, { id, session: { id }, announced: true })
	const store = {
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
			if (entry.announced) {
				// The real store emits this; the plugin's own relay is separate.
				disposed.push(entry.id)
			}
		},
		async flush() { /* nothing buffered in the fake */ },
	}

	const emitted = []
	const disposed = []
	return {
		attached,
		liveEntries,
		disposed,
		workspaces,
		emitted,
		emittedIds: () => emitted.filter((e) => e[0] === 'api-session/removed').map((e) => e[1]),
		// `isLive` consults BOTH stores, because a session can be held in the
		// SessionStore with no Agent. Model the store as the source of truth and
		// give the agent registry the same answer, as the real host would for a
		// session-backed agent.
		get: (k) => {
			if (k === 'workspaceRegistry') return registry
			if (k === 'sessions') return store
			if (k === 'agents') return { get: (id) => (withAgent.has(id) ? { id } : undefined) }
			return undefined
		},
		emit: (event, ...args) => { emitted.push([event, ...args]) },
		waterfall: async () => [],
		effect: (fn) => { const d = fn(); return () => d },
	}
}

/**
 * Model `SessionCorpus.listSessions()`: persisted disk records ∪ live sessions.
 * @param {object} ctx the host context
 * @returns {string[]} listed session ids, newest-first irrelevant here
 */
function listSessions(ctx) {
	const ids = new Set()
	for (const key of disk) {
		const m = /[\\/](--[^\\/]+--)[\\/]session-/.exec(key)
		if (m !== null) ids.add(key.slice(key.lastIndexOf('/') + 1))
	}
	// The LIVE contribution is read from the store itself, so an eviction
	// (`detachEntered`) genuinely removes the id from the union. Reading a
	// separate `attached` set would let the test pass while the real store still
	// held the session.
	for (const session of ctx.get('sessions').list()) ids.add(session.id)
	return [...ids]
}

const results = []
/**
 * Record one assertion.
 * @param {string} name what is asserted
 * @param {boolean} ok whether it held
 * @param {string} [detail] extra context on failure
 */
function check(name, ok, detail = '') {
	results.push({ name, ok })
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

/** Seed one session's log directory and projection cache. */
function seed(id, project = PROJ_A) {
	disk.add(`${project}/${ENCODE(id)}/session.v4.jsonl.zstd`)
	disk.add(`${CACHE}/${id}.json`)
}

const TARGET = 'session-11111111-1111-1111-1111-111111111111'
const OTHER = 'session-22222222-2222-2222-2222-222222222222'

// ---------------------------------------------------------------------------
// 1. THE BUG: a live host session survives its own deletion
// ---------------------------------------------------------------------------

disk.clear()
seed(TARGET)
seed(OTHER)
const ctxA = makeCtx([TARGET, OTHER])

check('control: host lists the target before the delete', listSessions(ctxA).includes(TARGET))
const result = await purgeSession(ctxA, TARGET)
check('purge reports one log directory removed', result.removedDirs === 1, JSON.stringify(result))
check('purge reports the cache removed', result.removedCache === true)
check('purge removed the log from disk', !disk.has(`${PROJ_A}/${ENCODE(TARGET)}/session.v4.jsonl.zstd`))
check('purge removed the cache from disk', !disk.has(`${CACHE}/${TARGET}.json`))
check('purge left the other session untouched', disk.has(`${PROJ_A}/${ENCODE(OTHER)}/session.v4.jsonl.zstd`))

// THE FIX. The session is evicted from the Host's live store, which is what
// removes it from the catalog union — and the catalog is what BOTH sidebar views
// render from. Archiving could never do this: `sessionVisible` shows an archived
// id in the archived view (`case "only"`), so archiving RELOCATES the row.
check('REGRESSION: the deleted session was evicted from the live store',
	result.evicted === true, JSON.stringify(result))
check('REGRESSION: the store no longer holds the session',
	ctxA.get('sessions').get(TARGET) === undefined)
check('REGRESSION: the eviction emitted session/disposed (the harness own path)',
	ctxA.disposed.includes(TARGET), JSON.stringify(ctxA.disposed))
check('REGRESSION: the archive membership was RELEASED, not kept',
	!ctxA.get('workspaceRegistry').archivedSessionIds.includes(TARGET),
	JSON.stringify(ctxA.get('workspaceRegistry').archivedSessionIds))
check('REGRESSION: the archive release step ran',
	result.released.includes('unarchiveSession'), JSON.stringify(result.released))

// ORDERING. The eviction must run BEFORE the files are removed: `detachEntered`
// emits `session/disposed`, and a dispose-time flush after the deletion would
// recreate the log directory. Prove the log was still present when it ran.
{
	disk.clear()
	seed(TARGET)
	const order = []
	const ctx = makeCtx([TARGET])
	const store = ctx.get('sessions')
	const realDetach = store.detachEntered.bind(store)
	store.detachEntered = (entry) => {
		order.push(`detach:logPresent=${disk.has(`${PROJ_A}/${ENCODE(entry.id)}/session.v4.jsonl.zstd`)}`)
		return realDetach(entry)
	}
	await purgeSession(ctx, TARGET)
	check('REGRESSION: eviction runs BEFORE the log is removed',
		order.length === 1 && order[0] === 'detach:logPresent=true', JSON.stringify(order))
}

// A store that cannot evict (no such API) must not break the delete, and must
// report the truth rather than pretending the row left.
{
	disk.clear()
	seed(TARGET)
	const ctx = makeCtx([TARGET])
	ctx.get('sessions').detachEntered = undefined
	const resultNoApi = await purgeSession(ctx, TARGET)
	check('CONTROL: a store without the eviction API still deletes the files',
		resultNoApi.removedDirs === 1 && resultNoApi.evicted === false,
		JSON.stringify(resultNoApi))
	check('CONTROL: ...and the row is still listed, which is reported honestly',
		listSessions(ctx).includes(TARGET))
}

// An idempotent second click on an already-gone session must still evict
// anything left live, so the stale row can be cleared.
{
	disk.clear()
	const ctx = makeCtx([TARGET])
	const gone = await purgeSession(ctx, TARGET)
	check('CONTROL: the idempotent path still evicts a live session',
		gone.alreadyGone === true && gone.evicted === true, JSON.stringify(gone))
	check('CONTROL: ...and the row is gone afterwards', !listSessions(ctx).includes(TARGET))
}

// THE SYMPTOM, NOW FIXED. The files are gone AND the session left the live
// store, so the catalog union no longer lists it. That union is what BOTH
// sidebar views render from, so the row is gone everywhere.
const afterA = listSessions(ctxA)
check('REGRESSION: the host catalog no longer lists the deleted session',
	!afterA.includes(TARGET), JSON.stringify(afterA))
check('the Host still reports wasLive (it was live when the delete started)',
	result.wasLive === true, JSON.stringify(result))
check('the Host reports the files really were removed',
	result.removedDirs === 1 && result.removedCache === true)

// ---------------------------------------------------------------------------
// 2. CONTROLS pinning the mechanism and refuting the earlier theories
// ---------------------------------------------------------------------------

// A. A cold (never attached) deleted session does leave the catalog. Proves the
// union is the discriminator, not the removal relay.
disk.clear()
seed(TARGET)
const ctxB = makeCtx([])
await purgeSession(ctxB, TARGET)
check('CONTROL: a non-attached deleted session leaves the catalog', !listSessions(ctxB).includes(TARGET))

// B. The eviction is what removes the row, so a live session leaves the catalog
// after the delete. This is the fix: it used to stay, which is the whole bug.
disk.clear()
seed(TARGET)
const ctxC = makeCtx([TARGET])
await purgeSession(ctxC, TARGET)
check('CONTROL: a live deleted session now leaves the catalog',
	!listSessions(ctxC).includes(TARGET), JSON.stringify(listSessions(ctxC)))

// C. The relay alone was never sufficient — the previous fix emitted it and the
// row came back, because the store still held the session. Keep that pinned: the
// relay must be emitted, AND the eviction is what makes it stick.
disk.clear()
seed(TARGET)
const ctxD = makeCtx([TARGET])
await purgeSession(ctxD, TARGET)
check('CONTROL: the removal relay is emitted', ctxD.emittedIds().includes(TARGET))
check('CONTROL: ...and the row is gone because the store was evicted',
	!listSessions(ctxD).includes(TARGET))

// D. The idempotent path (user clicks a stale row again) must still evict,
// release registry references, and emit the relay.
disk.clear()
const ctxE = makeCtx([TARGET])
const gone = await purgeSession(ctxE, TARGET)
check('CONTROL: an already-gone session reports alreadyGone', gone.alreadyGone === true)
check('CONTROL: ...and still emits the removal relay', ctxE.emittedIds().includes(TARGET))
check('CONTROL: ...and still reports wasLive', gone.wasLive === true, JSON.stringify(gone))
check('CONTROL: ...and still detaches from every workspace',
	ctxE.workspaces.every((w) => w.detached.has(TARGET)))

// E. A session in a second project directory is found and removed too.
disk.clear()
seed(TARGET, PROJ_B)
const ctxF = makeCtx([TARGET])
await purgeSession(ctxF, TARGET)
check('CONTROL: a session under a different project key is found', !disk.has(`${PROJ_B}/${ENCODE(TARGET)}/session.v4.jsonl.zstd`))

// F. The liveness check must consult the SessionStore, not only the Agent
// registry. A session can be held in the store with no Agent behind it (one
// attached only to serve a follower), and eviction must still reach it — an
// agents-only check would miss it and leave the row behind.
disk.clear()
seed(TARGET)
const ctxG = makeCtx([TARGET], []) // in the store, but NO agent
const storeOnly = await purgeSession(ctxG, TARGET)
check('CONTROL: a store-held session with no Agent is still reported live',
	storeOnly.wasLive === true, JSON.stringify(storeOnly))
check('CONTROL: ...and is still evicted, so its row leaves',
	storeOnly.evicted === true && !listSessions(ctxG).includes(TARGET),
	JSON.stringify(listSessions(ctxG)))

// ---------------------------------------------------------------------------
// 3. THE RESURRECTION RACE: the projection cache comes back after we delete it
// ---------------------------------------------------------------------------

// `detachEntered` fires `session/disposed`, and the projection-cache service
// answers it with an ASYNCHRONOUS flush that writes the cache file again.
// Measured on the real machine that rewrite landed 84 ms AFTER the eviction, so
// a delete that only does its `rm` leaves one orphan cache per live session on
// disk forever. The plugin re-checks after the grace window and takes it back;
// this models the rewrite landing inside that window.
{
	disk.clear()
	seed(TARGET)
	const ctx = makeCtx([TARGET])
	onDelay = () => {
		// The Host's dispose-time flush, landing after our `rm`.
		disk.add(`${CACHE}/${TARGET}.json`)
	}
	const r = await purgeSession(ctx, TARGET)
	check('REGRESSION: a cache revived after the delete is removed again',
		!disk.has(`${CACHE}/${TARGET}.json`), JSON.stringify([...disk].filter((k) => k.endsWith('.json'))))
	check('the delete reports that the cache came back and was re-taken',
		r.revivedCache === true && r.revived === true, JSON.stringify(r))
	check('the log directory is gone as well',
		!disk.has(`${PROJ_A}/${ENCODE(TARGET)}/session.v4.jsonl.zstd`), JSON.stringify(r))
	onDelay = null
}

// The re-check must be DEFERRED, not same-tick: the whole point is to wait out
// the Host's async flush. Assert the order — the files are already gone when the
// grace window opens, and the window is entered exactly once per live delete. A
// same-tick re-check would always find nothing and leave the orphan anyway.
{
	disk.clear()
	seed(TARGET)
	const ctx = makeCtx([TARGET])
	const order = []
	let windows = 0
	onDelay = () => {
		windows++
		// At the moment the window opens, the delete has already run.
		order.push(`window:cacheGone=${!disk.has(`${CACHE}/${TARGET}.json`)}`)
		// The Host's dispose-time flush lands during the wait.
		disk.add(`${CACHE}/${TARGET}.json`)
	}
	await purgeSession(ctx, TARGET)
	check('REGRESSION: the re-check is deferred, and runs after the rm',
		order.join() === 'window:cacheGone=true', JSON.stringify(order))
	check('REGRESSION: exactly one grace window per live delete',
		windows === 1, String(windows))
	onDelay = null
}

// A cold session (nothing evicted, so no `session/disposed` and no possible
// revival) must not pay the grace window on every delete.
{
	disk.clear()
	seed(TARGET)
	const ctx = makeCtx([]) // not live
	let delayed = 0
	onDelay = () => { delayed++ }
	const cold = await purgeSession(ctx, TARGET)
	check('CONTROL: a session that was not live is deleted without a grace wait',
		cold.evicted === false && delayed === 0, JSON.stringify({ evicted: cold.evicted, delayed }))
	onDelay = null
}

// ---------------------------------------------------------------------------
// 4. The trash endpoints still work on entries they did not create
// ---------------------------------------------------------------------------

// The delete no longer feeds the trash, but `restore` / `purgeTrash` are
// retained. Their contract is a directory shaped by `meta.json`, so pin that
// nothing in the delete path writes into the trash any more.
{
	disk.clear()
	seed(TARGET)
	const before = [...disk].filter((k) => k.includes('purge-trash'))
	await purgeSession(makeCtx([TARGET]), TARGET)
	const after = [...disk].filter((k) => k.includes('purge-trash'))
	check('REGRESSION: a delete puts nothing in the trash',
		before.length === 0 && after.length === 0, JSON.stringify(after))
}

console.log('')
const failed = results.filter((r) => !r.ok)
console.log(`${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) process.exitCode = 1
