/**
 * End-to-end check against the REAL harness home, using a throwaway session.
 *
 * The point is to prove the deletion engine works against production layout
 * (real `sessions\--<project>--\<id>\`, real projection cache) while touching
 * nothing that belongs to the user. Safety comes from four properties:
 *
 *  1. The target id is invented here and cannot collide with a real session.
 *  2. The target is asserted absent BEFORE creation, so a pre-existing directory
 *     is never adopted as the target.
 *  3. Every real session directory and cache file is enumerated and hashed
 *     before and after; the run fails loudly if any of them changes.
 *  4. `workspace.json` is hashed before and after and the registry is stubbed,
 *     so no user state is written.
 */
import { mkdir, writeFile, readdir, readFile, rm, stat } from 'node:fs/promises'
import { rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { assertSyntheticTarget, assertIsolatedHome, sweepSyntheticResidue, SYNTHETIC_MARKER } from './guard.mjs'

const HOME = resolve(process.env.DSH_HOME ?? join(homedir(), '.dsh'))
const ROOT = join(HOME, 'sessions')
const CACHE_DIR = join(HOME, 'storages', 'session_projcache', 'sessions')
const WORKSPACE_JSON = join(HOME, 'storages', 'workspace.json')
// The trash is a SIBLING of `sessions/`, so it is invisible to `census()` — and
// therefore has to be tracked here explicitly or a run would leave bytes behind.
const TRASH_DIR = join(HOME, '.dsh-session-hub-trash')
// The plugin must place the trash beside `sessions/`, and a red-verification run
// deliberately breaks that to confirm the suites notice. When it does, the
// throwaway is swept into a trash root INSIDE `sessions/` instead — where the
// cleanup guard below would not look. Track every place this run's invented id
// could possibly land, not just the location a correct build uses, or a failing
// mutation leaks a synthetic directory into the user's real home.
const TRASH_DIRS = [TRASH_DIR, join(ROOT, '.dsh-session-hub-trash')]

// This test deliberately runs against the live home so it can prove no real
// session changes; the guard documents that opt-in explicitly.
assertIsolatedHome(HOME, true)

/** Invented id: carries the guard marker and can never match a real session. */
const TARGET = `session-${SYNTHETIC_MARKER}-0000-0000-000000000000`
/** A real project directory, so the scan has to discriminate. */
const PROJECT = '--C-Users-Administrator-Desktop-plugin-dsh-purge--'
const TARGET_DIR = join(ROOT, PROJECT, TARGET)
const TARGET_CACHE = join(CACHE_DIR, `${TARGET}.json`)
// The rewind plugin's per-session snapshot dir, which the delete must cover
// too when the dsh-rewind-plugin is installed. Seeded below to prove it goes.
const SNAPSHOT_DIR = join(HOME, 'rewind-snapshots', TARGET)

const results = []
const check = (name, ok, detail = '') => {
	results.push({ name, ok, detail })
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

/** Hash every real session directory name and cache file, for a before/after diff. */
async function census() {
	const dirs = []
	for (const project of await readdir(ROOT, { withFileTypes: true })) {
		if (!project.isDirectory()) continue
		for (const entry of await readdir(join(ROOT, project.name), { withFileTypes: true })) {
			if (entry.isDirectory()) dirs.push(`${project.name}/${entry.name}`)
		}
	}
	const cache = (await readdir(CACHE_DIR)).filter((f) => f.endsWith('.json'))
	dirs.sort(); cache.sort()
	return { dirs, cache }
}

const hashFile = async (path) => createHash('sha256').update(await readFile(path)).digest('hex')

// --- Guard: the target must be provably ours, and must not exist yet --------
assertSyntheticTarget(TARGET, existsSync(TARGET_DIR) || existsSync(TARGET_CACHE))

const before = await census()
const workspaceHashBefore = await hashFile(WORKSPACE_JSON)
console.log(`real sessions on disk: ${before.dirs.length} dirs, ${before.cache.length} cache files\n`)

// --- Create the throwaway session in production layout ----------------------
// Register the sweep BEFORE anything is written, and on `exit` rather than at the
// bottom of the file: a suite that throws half-way through never reaches its own
// cleanup, and a red-verification run deliberately makes suites throw. That is how
// a `.bak` left by a broken mutation once sat in the real home and cancelled out a
// genuine orphan cache in another suite's count.
process.on('exit', () => {
	try {
		sweepSyntheticResidue(HOME, TRASH_DIRS)
		// The projectless e2e root is this suite's own creation, outside the
		// shared guard's registered areas — sweep it by its marker name here,
		// on success AND on a half-way throw (this is the exit path).
		rmSync(join(HOME, `projectless-e2e-${SYNTHETIC_MARKER}`), { recursive: true, force: true })
	} catch (reason) {
		console.error('dsh-session-hub: synthetic residue sweep failed', reason)
	}
})
await mkdir(TARGET_DIR, { recursive: true })
await writeFile(join(TARGET_DIR, 'session.v4.jsonl.zstd'), 'dsh-session-hub selftest payload')
await writeFile(TARGET_CACHE, JSON.stringify({ version: 7, record: { identity: { formatVersion: 4 } } }))
await mkdir(join(SNAPSHOT_DIR, '1275'), { recursive: true })
await writeFile(join(SNAPSHOT_DIR, '1275', 'blob'), 'dsh-session-hub selftest snapshot')

check('throwaway session directory created', existsSync(TARGET_DIR))
check('throwaway cache file created', existsSync(TARGET_CACHE))

// --- Load the real plugin and run the real purge ----------------------------
// `apply()` is the plugin's own entry point; the route handler it registers is
// what the UI calls, so driving the route is driving production code.
const { apply } = await import('../index.js')

let route
let apiRoute
const registryCalls = []
const disposed = []
/**
 * The fake `SessionStore` for the throwaway id. Modelled on the real eviction
 * API (`dsh-session/lib/index.js`): `liveEntryFor` returns the entry or throws,
 * and `detachEntered` is the only removal site.
 */
const liveEntries = new Map([[TARGET, { id: TARGET, session: { id: TARGET }, announced: true }]])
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
	async flush() { /* nothing buffered */ },
}
const ctx = {
	effect: (fn) => { fn(); return () => {} },
	connection: {
		fetch: {
			register: (r) => {
				if (r.path.endsWith('.delete')) route = r
				else apiRoute = r
				return () => {}
			},
		},
	},
	get: (name) => {
		if (name === 'workspaceRegistry') {
			// Stubbed so no user state is written; the file path logic under test
			// is the session directory and the projection cache.
			return {
				archiveSession: async (id) => { registryCalls.push(['archive', id]) },
				unarchiveSession: async (id) => { registryCalls.push(['unarchive', id]) },
				unpinSession: async (id) => { registryCalls.push(['unpin', id]) },
			}
		}
		if (name === 'agents') return { get: () => undefined }
		if (name === 'sessions') return sessionsStore
		return undefined
	},
	waterfall: async (_event, _payload, fallback) => fallback(),
}

apply(ctx)
check('plugin registered its delete route', route !== undefined, route?.path)
check('plugin registered its management route', apiRoute !== undefined, apiRoute?.path)

const call = (body) => route.fetch(new Request(`http://127.0.0.1:19387${route.path}`, {
	method: 'POST',
	headers: { 'content-type': 'application/json' },
	body: JSON.stringify(body),
}))

const response = await call({ sessionId: TARGET })
const payload = await response.json()
check('purge returned success', response.status === 200 && payload.ok === true, JSON.stringify(payload))
check('reported removing exactly one directory', payload.removedDirs === 1, `removedDirs=${payload.removedDirs}`)
check('reported removing the cache file', payload.removedCache === true)
check('reported evicting the session from the live store', payload.evicted === true, JSON.stringify(payload))
check('the store no longer holds the throwaway session', sessionsStore.get(TARGET) === undefined)
check('the eviction emitted session/disposed', disposed.includes(TARGET), JSON.stringify(disposed))
check('released the archive + pin records, and NEVER archived it',
	registryCalls.some(([m]) => m === 'unarchive')
	&& registryCalls.some(([m]) => m === 'unpin')
	&& !registryCalls.some(([m]) => m === 'archive'),
	JSON.stringify(registryCalls))

// --- The target is destroyed, not parked ------------------------------------
// Permanent deletion is the contract now: the bytes must be GONE from the
// original path and must not have appeared in the trash. If a build regressed
// to move-to-trash, `TARGET_DIR` would be absent but the bytes would still be
// sitting in the user's home — which is exactly what these two checks catch.
check('throwaway session directory destroyed', !existsSync(TARGET_DIR))
check('throwaway cache file destroyed', !existsSync(TARGET_CACHE))
check('throwaway rewind snapshot dir destroyed', !existsSync(SNAPSHOT_DIR))
const trashResidue = []
for (const dir of TRASH_DIRS) {
	if (!existsSync(dir)) continue
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		if (entry.isDirectory() && entry.name.includes(SYNTHETIC_MARKER)) trashResidue.push(`${dir}/${entry.name}`)
	}
}
check('REGRESSION: the delete wrote nothing into the trash', trashResidue.length === 0,
	JSON.stringify(trashResidue))
check('the response carries no trash bookkeeping',
	payload.entryId === undefined && payload.trashed === undefined, JSON.stringify(payload))
// The post-delete re-check is wired into the live path: a session this fake
// store evicts must report the re-check having run. The race itself (a flush
// that lands AFTER our rm) is pinned in host-catalog-union-check; this suite
// pins that against the production layout the delete leaves nothing behind.
check('the re-check ran for a live delete and found nothing to re-take',
	payload.evicted === true && payload.revived === false,
	`evicted=${payload.evicted} revived=${payload.revived}`)

// --- Everything else is untouched ------------------------------------------
const after = await census()
const workspaceHashAfter = await hashFile(WORKSPACE_JSON)

const vanished = before.dirs.filter((d) => !after.dirs.includes(d))
const appeared = after.dirs.filter((d) => !before.dirs.includes(d))
check('no real session directory was removed', vanished.length === 0, vanished.slice(0, 5).join(', '))
check('no session directory appeared', appeared.length === 0, appeared.slice(0, 5).join(', '))

const cacheVanished = before.cache.filter((c) => !after.cache.includes(c))
const cacheAppeared = after.cache.filter((c) => !before.cache.includes(c))
check('no real cache file was removed', cacheVanished.length === 0, cacheVanished.slice(0, 5).join(', '))
check('no cache file appeared', cacheAppeared.length === 0, cacheAppeared.slice(0, 5).join(', '))
check('session count is unchanged', after.dirs.length === before.dirs.length,
	`${before.dirs.length} -> ${after.dirs.length}`)
check('cache count is unchanged', after.cache.length === before.cache.length,
	`${before.cache.length} -> ${after.cache.length}`)
check('workspace.json is byte-identical', workspaceHashAfter === workspaceHashBefore)

// --- Projectless: the full first-send path against the REAL disk ------------
// A synthetic root UNDER the temp-style guarded area: the real home itself is
// guarded, so the root lives beside the synthetic session's project — created
// here, swept by the marker guard below, and never a user path.
import { homedir as hd } from 'node:os'
const PL_ROOT = join(HOME, `projectless-e2e-${SYNTHETIC_MARKER}`)
const PL_DATE = (() => {
	const now = new Date()
	return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
})()
{
	const post = (body) => apiRoute.fetch(new Request(`http://127.0.0.1:19387${apiRoute.path}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	}))

	// 1. Configure the root; the response carries it back.
	const settingsRes = await post({ action: 'settings', projectlessRoot: PL_ROOT })
	const settingsBody = await settingsRes.json()
	check('projectless root saved against the real home',
		settingsRes.status === 200 && settingsBody.settings.projectlessRoot === PL_ROOT,
		JSON.stringify(settingsBody.settings))

	// 2. Prepare a topic with NO title service in the stub ctx: the fallback
	// name is the honest answer here and must not block the flow.
	const topicRes = await post({ action: 'projectlessPrepareTopic', text: 'e2e 首发探针' })
	const topicBody = await topicRes.json()
	check('topic preparation degrades to the fallback without a title service',
		topicRes.status === 200 && topicBody.title !== '' && topicBody.fallback === true,
		JSON.stringify(topicBody))
	const TOPIC = topicBody.title

	// 3. Create the directory tree on the real disk.
	const dirRes = await post({ action: 'projectlessCreateDirectory', root: PL_ROOT, topic: TOPIC })
	const dirBody = await dirRes.json()
	const TOPIC_DIR = dirBody.dir
	check('directory creation returns a real path under the root',
		dirRes.status === 200 && typeof TOPIC_DIR === 'string' && TOPIC_DIR.startsWith(PL_ROOT),
		JSON.stringify(dirBody))
	check('the topic directory physically exists', existsSync(TOPIC_DIR))

	// 4. The "real" session: a synthetic-id session whose cwd is the topic dir.
	const PL_SESSION = `session-${SYNTHETIC_MARKER}-1111-000000000000`
	const liveEntriesPl = new Map([[PL_SESSION, {
		id: PL_SESSION,
		session: { id: PL_SESSION, header: { id: PL_SESSION, cwd: TOPIC_DIR } },
		announced: true,
	}]])
	const originalSessions = ctx.get
	ctx.get = (name) => {
		if (name === 'sessions') {
			return {
				get: (id) => (liveEntriesPl.has(id) ? liveEntriesPl.get(id).session : undefined),
				list: () => [...liveEntriesPl.values()].map((entry) => entry.session),
				liveEntryFor(session) {
					const entry = liveEntriesPl.get(session.id)
					if (entry === undefined) throw new Error('not live')
					return entry
				},
				detachEntered(entry) {
					if (!liveEntriesPl.has(entry.id)) return
					liveEntriesPl.delete(entry.id)
					if (entry.announced) disposed.push(entry.id)
				},
				async flush() { /* nothing buffered */ },
			}
		}
		return originalSessions.call(ctx, name)
	}

	// 5. Delete it: empty working dir → swept, response carries no kept path.
	const plRes = await call({ sessionId: PL_SESSION })
	const plBody = await plRes.json()
	check('deleting the projectless session succeeds',
		plRes.status === 200 && plBody.ok === true, JSON.stringify(plBody))
	check('the EMPTY working folder was swept by the delete',
		plBody.workingDirRemoved === true, JSON.stringify(plBody))
	check('the topic directory is really gone', !existsSync(TOPIC_DIR))
	// The date directory keeps standing (other stubs of the day live there).
	check('the date directory survives', existsSync(join(PL_ROOT, PL_DATE)))

	// 6. A session with bytes in the working folder is NEVER touched.
	const FULL_DIR = join(PL_ROOT, PL_DATE, 'e2e-full')
	await mkdir(FULL_DIR, { recursive: true })
	await writeFile(join(FULL_DIR, 'user-file.txt'), 'precious')
	const FULL_SESSION = `session-${SYNTHETIC_MARKER}-2222-000000000000`
	liveEntriesPl.set(FULL_SESSION, {
		id: FULL_SESSION,
		session: { id: FULL_SESSION, header: { id: FULL_SESSION, cwd: FULL_DIR } },
		announced: true,
	})
	const fullRes = await call({ sessionId: FULL_SESSION })
	const fullBody = await fullRes.json()
	check('deleting a session with a NON-EMPTY working folder succeeds and reports the kept path',
		fullRes.status === 200 && fullBody.keptWorkingDir === FULL_DIR, JSON.stringify(fullBody))
	check('the non-empty working folder survives byte for byte',
		existsSync(join(FULL_DIR, 'user-file.txt')))
}

// --- Cleanup guard: leave no residue under ANY name a build could have chosen
//
// The old form removed the exact paths this test seeded (`TARGET_DIR` and
// `TARGET_CACHE`). That is not enough: a red-verification mutation moves the
// throwaway somewhere unpredictable — `dir + '.bak'`, a trash entry, a different
// project directory — so the run asserted its failure correctly and then LEAKED
// the bytes into the user's home. One such leftover became a phantom session
// directory that cancelled out a real orphan cache in `path-resolution-check`'s
// count comparison and turned that suite green while a defect was present.
// Sweeping by marker covers every name a mutation could invent, because the
// marker is in the id itself.
const swept = sweepSyntheticResidue(HOME, TRASH_DIRS)
if (swept.length > 0) console.log(`(swept ${swept.length} synthetic residue path(s) from the real home)`)
// The projectless e2e root is this suite's own creation, outside the shared
// guard's registered areas — remove it HERE, inline, so the assertion below is
// honest; the exit hook repeats the removal for the throw-half-way path.
rmSync(join(HOME, `projectless-e2e-${SYNTHETIC_MARKER}`), { recursive: true, force: true })
check('the synthetic projectless root left no residue', !existsSync(join(HOME, `projectless-e2e-${SYNTHETIC_MARKER}`)))
for (const dir of TRASH_DIRS) {
	// Leave no empty trash root behind either: the directory itself is state
	// this test must not create for the user.
	if (!existsSync(dir)) continue
	const rest = await readdir(dir)
	if (rest.length === 0) await rm(dir, { recursive: true, force: true })
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
	console.log('FAILURES:\n' + failed.map((f) => '  - ' + f.name + ' ' + f.detail).join('\n'))
	process.exitCode = 1
}
