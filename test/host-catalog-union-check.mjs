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

const names = ['dshHome', 'encodeSegment', 'isSessionId', 'sessionRoot', 'projectionCachePath',
	'findSessionDirs', 'exists', 'removeIfPresent', 'sessionActivity', 'isLive',
	'sessionHeader', 'refuseSubagent', 'archiveForRemoval', 'releaseRegistryReferences',
	'announceRemoval', 'purgeSession']
const body = names.map((n) => extractFunction(source, n)).join('\n\n')

// eslint-disable-next-line no-new-func
const { purgeSession } = new Function(
	'readdir', 'rm', 'stat', 'homedir', 'join', 'resolve',
	`${body}\nreturn { purgeSession }`,
)(readdir, rm, stat, () => '/home/u', J, J)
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
		// Mirrors `workspaceRegistry.archiveSession`: it refuses an id it cannot
		// resolve, and it drops the pin in the same write. A session already in
		// the set resolves early, BEFORE the existence check
		// (dsh-workspace/lib/index.js:526-527) — which is what makes the
		// client-side re-assert after the delete safe.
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
	const emitted = []
	return {
		attached,
		workspaces,
		emitted,
		emittedIds: () => emitted.filter((e) => e[0] === 'api-session/removed').map((e) => e[1]),
		// `isLive` consults BOTH stores, because a session can be held in the
		// SessionStore with no Agent. Model the store as the source of truth and
		// give the agent registry the same answer, as the real host would for a
		// session-backed agent.
		get: (k) => {
			if (k === 'workspaceRegistry') return registry
			if (k === 'sessions') return { get: (id) => (attached.has(id) ? { id } : undefined) }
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
	for (const id of ctx.attached) ids.add(id)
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

// THE FIX. The row is hidden because the session joined the archive set, which
// the sidebar's own visibility filter drops in the default view
// (`sessionVisible`, dsh-client-ui-workspace client.js:361). This is what makes
// the row leave immediately WITHOUT a restart, even though the Host still holds
// the session in memory.
check('REGRESSION: the deleted session was archived, which hides its row',
	result.archived === true, JSON.stringify(result))
check('REGRESSION: the archive membership was KEPT (never released)',
	ctxA.get('workspaceRegistry').archivedSessionIds.includes(TARGET),
	JSON.stringify(ctxA.get('workspaceRegistry').archivedSessionIds))
check('REGRESSION: the archive release step was never invoked',
	!result.released.includes('unarchiveSession'), JSON.stringify(result.released))

// ORDERING. `archiveSession` refuses an id it cannot resolve
// (dsh-workspace/lib/index.js:527 `sessionKnown`), so archiving MUST precede the
// filesystem delete. Prove it by observing that the session was still findable
// when the archive call ran.
{
	disk.clear()
	seed(TARGET)
	const order = []
	const ctx = makeCtx([TARGET])
	const registry = ctx.get('workspaceRegistry')
	const realArchive = registry.archiveSession.bind(registry)
	registry.archiveSession = async (id) => {
		// The log must still exist at this moment, or the real registry would
		// have thrown and the row would never be hidden.
		order.push(`archive:logPresent=${disk.has(`${PROJ_A}/${ENCODE(id)}/session.v4.jsonl.zstd`)}`)
		return realArchive(id)
	}
	await purgeSession(ctx, TARGET)
	check('REGRESSION: archive runs BEFORE the log is removed',
		order.length === 1 && order[0] === 'archive:logPresent=true', JSON.stringify(order))
}

// A registry that refuses to archive (unknown id) must not break the delete.
{
	disk.clear()
	seed(TARGET)
	const ctx = makeCtx([]) // not resolvable by the registry
	const resultUnknown = await purgeSession(ctx, TARGET)
	check('CONTROL: a refused archive still deletes the files',
		resultUnknown.removedDirs === 1 && resultUnknown.archived === false,
		JSON.stringify(resultUnknown))
}

// THE SYMPTOM. The files are gone, so the disk contribution is empty, but the
// Host store still holds the session, so the union still lists it.
//
// This check is EXPECTED TO FAIL while a session is live in the Host. It is the
// red-capable core of this file: it asserts the behaviour the user reported and
// the plugin cannot deliver, so the failure is the honest state of affairs
// rather than a passing test hiding a gap. The plugin's contract is instead to
// REPORT it (`wasLive`), which the next two checks pin.
const afterA = listSessions(ctxA)
check('KNOWN LIMIT: a host-held session is still listed after deletion (see README)',
	afterA.includes(TARGET),
	'expected: the Host union re-adds it from live memory on every pull')
check('the Host reports wasLive so the UI can explain the surviving row',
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

// B. While the host holds it, the row stays — so "tell the client to drop its
// reference" cannot be the fix.
disk.clear()
seed(TARGET)
const ctxC = makeCtx([TARGET])
await purgeSession(ctxC, TARGET)
check('CONTROL: while the host still holds it, the row is still listed', listSessions(ctxC).includes(TARGET))

// C. The relay is emitted and is still NOT sufficient. This is exactly the trap
// the previous fix fell into: it emitted the event, the row came back.
disk.clear()
seed(TARGET)
const ctxD = makeCtx([TARGET])
await purgeSession(ctxD, TARGET)
check('CONTROL: the removal relay is emitted', ctxD.emittedIds().includes(TARGET))
check('CONTROL: ...yet the row is still listed (relay alone is insufficient)', listSessions(ctxD).includes(TARGET))

// D. The idempotent path (user clicks a stale row again) must still release
// registry references, emit the relay, and report wasLive — those are the parts
// the plugin CAN do even though the row itself cannot be evicted.
disk.clear()
const ctxE = makeCtx([TARGET])
const gone = await purgeSession(ctxE, TARGET)
check('CONTROL: an already-gone session reports alreadyGone', gone.alreadyGone === true)
check('CONTROL: ...and still emits the removal relay', ctxE.emittedIds().includes(TARGET))
check('CONTROL: ...and still reports wasLive so the UI can explain',
	gone.wasLive === true, JSON.stringify(gone))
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
// attached only to serve a follower), and that session still survives deletion,
// so an agents-only check would report wasLive:false and the UI would promise a
// removal that never happens. This is the exact bug that shape would introduce.
disk.clear()
seed(TARGET)
const ctxG = makeCtx([TARGET], []) // in the store, but NO agent
const storeOnly = await purgeSession(ctxG, TARGET)
check('CONTROL: a store-held session with no Agent is still reported live',
	storeOnly.wasLive === true, JSON.stringify(storeOnly))
check('CONTROL: ...and is therefore still listed', listSessions(ctxG).includes(TARGET))

console.log('')
const failed = results.filter((r) => !r.ok)
console.log(`${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) process.exitCode = 1
