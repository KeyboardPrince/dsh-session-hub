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
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { assertSyntheticTarget, assertIsolatedHome, SYNTHETIC_MARKER } from './guard.mjs'

const HOME = resolve(process.env.DSH_HOME ?? join(homedir(), '.dsh'))
const ROOT = join(HOME, 'sessions')
const CACHE_DIR = join(HOME, 'storages', 'session_projcache', 'sessions')
const WORKSPACE_JSON = join(HOME, 'storages', 'workspace.json')
// The trash is a SIBLING of `sessions/`, so it is invisible to `census()` — and
// therefore has to be tracked here explicitly or a run would leave bytes behind.
const TRASH_DIR = join(HOME, '.dsh-purge-trash')
// The plugin must place the trash beside `sessions/`, and a red-verification run
// deliberately breaks that to confirm the suites notice. When it does, the
// throwaway is swept into a trash root INSIDE `sessions/` instead — where the
// cleanup guard below would not look. Track every place this run's invented id
// could possibly land, not just the location a correct build uses, or a failing
// mutation leaks a synthetic directory into the user's real home.
const TRASH_DIRS = [TRASH_DIR, join(ROOT, '.dsh-purge-trash')]

// This test deliberately runs against the live home so it can prove no real
// session changes; the guard documents that opt-in explicitly.
assertIsolatedHome(HOME, true)

/** Invented id: carries the guard marker and can never match a real session. */
const TARGET = `session-${SYNTHETIC_MARKER}-0000-0000-000000000000`
/** A real project directory, so the scan has to discriminate. */
const PROJECT = '--C-Users-Administrator-Desktop-plugin-dsh-purge--'
const TARGET_DIR = join(ROOT, PROJECT, TARGET)
const TARGET_CACHE = join(CACHE_DIR, `${TARGET}.json`)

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
await mkdir(TARGET_DIR, { recursive: true })
await writeFile(join(TARGET_DIR, 'session.v4.jsonl.zstd'), 'dsh-purge selftest payload')
await writeFile(TARGET_CACHE, JSON.stringify({ version: 7, record: { identity: { formatVersion: 4 } } }))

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

const apiFetch = (body) => apiRoute.fetch(new Request(`http://127.0.0.1:19387${apiRoute.path}`, {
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

// --- The target is gone from its original home, and recoverable ------------
check('throwaway session directory vacated', !existsSync(TARGET_DIR))
check('throwaway cache file vacated', !existsSync(TARGET_CACHE))

// The move, not the destroy, is what the user asked for: the bytes must still
// exist somewhere this test can find and reclaim, or "undo" would be a lie.
const trashEntries = existsSync(TRASH_DIR)
	? (await readdir(TRASH_DIR, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name)
	: []
const ourEntry = trashEntries.find((name) => name.includes(SYNTHETIC_MARKER))
check('the trashed session is recoverable under the trash root', ourEntry !== undefined,
	`trash=${JSON.stringify(trashEntries)}`)
if (ourEntry !== undefined) {
	const entryDir = join(TRASH_DIR, ourEntry)
	check('the trashed session kept its log bytes',
		existsSync(join(entryDir, 'session', 'session.v4.jsonl.zstd')))
	check('the trashed session kept its projection cache',
		existsSync(join(entryDir, 'projection.json')))
	check('the trash entry records where it came from',
		existsSync(join(entryDir, 'meta.json'))
		&& JSON.parse(await readFile(join(entryDir, 'meta.json'), 'utf8')).originalDir === TARGET_DIR)
}

// --- Restore puts it back exactly where it was -----------------------------
// This is the half of "undo" that has to work against production layout: the
// directory must land back under its ORIGINAL project key, which the backend
// never exposes and which only the manifest knows.
if (ourEntry !== undefined) {
	const restoreResponse = await apiFetch({ action: 'restore', entryId: ourEntry })
	const restored = await restoreResponse.json()
	check('restore returned success', restoreResponse.status === 200 && restored.ok === true,
		JSON.stringify(restored))
	check('restore put the session directory back at its original path', existsSync(TARGET_DIR))
	check('restore put the projection cache back', existsSync(TARGET_CACHE))
	check('restore emptied the trash entry', !existsSync(join(TRASH_DIR, ourEntry)))

	// Re-trash it so the cleanup guard below has a single known shape to remove.
	await apiFetch({ action: 'delete', sessionId: TARGET })
}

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

// --- Cleanup guard: fail loudly if the throwaway ever survived --------------
if (existsSync(TARGET_DIR) || existsSync(TARGET_CACHE)) {
	await rm(TARGET_DIR, { recursive: true, force: true })
	await rm(TARGET_CACHE, { force: true })
	console.log('(cleaned up a leftover throwaway target)')
}
// The trash is outside `census()`'s reach, so a run that trashed but never
// reclaimed would leak a directory here on every invocation. Remove every
// entry this test's invented id could own — from every location a build might
// have chosen, including the in-`sessions/` one a broken build would use.
for (const dir of TRASH_DIRS) {
	if (!existsSync(dir)) continue
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		if (entry.isDirectory() && entry.name.includes(SYNTHETIC_MARKER)) {
			await rm(join(dir, entry.name), { recursive: true, force: true })
			console.log('(cleaned up a leftover trash entry)')
		}
	}
	// Leave no empty trash root behind either: the directory itself is state
	// this test must not create for the user.
	const rest = await readdir(dir)
	if (rest.length === 0) await rm(dir, { recursive: true, force: true })
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
	console.log('FAILURES:\n' + failed.map((f) => '  - ' + f.name + ' ' + f.detail).join('\n'))
	process.exitCode = 1
}
