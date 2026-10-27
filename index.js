/**
 * dsh-session-hub — Host half.
 *
 * DSH has no session-deletion API anywhere: `sessionController`,
 * `sessionPersistence`, `sessionQuery` and `workspaceRegistry` all expose
 * archive/unarchive/pin/rename/fork, and the JSONL persistence README states
 * plainly that "nothing deletes session files — logs accumulate under `root`
 * until removed externally; the seam has no deletion API".
 *
 * So permanent deletion happens here, against the filesystem, and it has to be
 * complete: a session is not one file. This module owns that single operation
 * and exposes it to the plugin's own Client half through an authenticated Fetch
 * route under `/api`, which inherits Connection's Host/Origin fence and
 * browser-session cookie. The plugin therefore never handles a token, and the
 * route is never reachable unauthenticated.
 *
 * @module dsh-session-hub
 */

import { randomUUID } from 'node:crypto'
import { appendFile, cp, mkdir, readFile, readdir, rename, rmdir, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'

/** Route path the Client half posts to for a delete. Must live under `/api`. */
const DELETE_ROUTE = '/api/dsh-session-hub.delete'

/**
 * Every other operation the Client half needs, behind ONE route.
 *
 * A single multiplexed route keeps the authenticated surface small: each extra
 * `connection.fetch.register` is another endpoint that has to re-derive its own
 * body validation and error mapping. The action name is validated against a
 * closed set, so an unknown action is a 400 rather than a silent no-op.
 */
const API_ROUTE = '/api/dsh-session-hub.api'

/**
 * The trash directory, a SIBLING of `sessions/`.
 *
 * It must not live inside `sessions/`: the persistence backend enumerates
 * sessions by walking `<sessions>/<project>/<session>/`, so anything parked
 * there is still a session as far as the catalog, the workspace registry's
 * header index, and this plugin's own `findSessionDirs` are concerned. Parking
 * the trash outside the tree is what makes a trashed session genuinely
 * invisible rather than merely relocated — the same lesson the archive bug
 * taught, one level down.
 */
const TRASH_DIR_NAME = '.dsh-session-hub-trash'

/** Where this plugin keeps its own state. Never inside a session log. */
const STATE_DIR_NAME = '.dsh-session-hub'

/**
 * Grace period for the post-delete re-check of a deleted session's projection
 * cache.
 *
 * The projection-cache service flushes on `session/disposed` asynchronously;
 * measured on the real machine, that flush rewrote a deleted session's cache
 * file 84 ms after the eviction. 300 ms covers the window with margin. The
 * environment override lets test suites that simulate the revival pick a
 * tighter window than production pays per live delete.
 *
 * @returns the milliseconds to wait before the re-check.
 */
function reapWindowMs() {
	const raw = Number(process.env.DSH_SESSION_HUB_REAP_MS)
	return Number.isFinite(raw) && raw >= 0 && raw <= 5000 ? raw : 300
}

/**
 * Resolve the harness home.
 *
 * Mirrors the harness's own precedence (explicit override, then `$DSH_HOME`,
 * then `~/.dsh`) without importing a bundled package: a bundle installed into
 * a profile resolves its own dependencies from the profile, so depending on a
 * shipped package would make the plugin fail to load rather than fail loudly.
 *
 * @returns the absolute harness home path.
 */
function dshHome() {
	const fromEnv = process.env.DSH_HOME
	const base = typeof fromEnv === 'string' && fromEnv.trim() !== '' ? fromEnv.trim() : join(homedir(), '.dsh')
	return resolve(base)
}

/**
 * Encode a string as one safe path segment, mirroring the persistence
 * backend's own `encodeSegment` so a session directory can be located without
 * asking the backend for a path it does not expose.
 *
 * A session id is an unvalidated branded string, so this neutralizes `.`,
 * `..`, separators, and NUL before any filesystem use.
 *
 * @param raw - the session id to encode.
 * @returns the escaped single path segment.
 */
function encodeSegment(raw) {
	if (raw.length === 0) throw new Error('cannot encode an empty path segment')
	if (raw === '.') return '~002E'
	if (raw === '..') return '~002E~002E'
	let out = ''
	for (let i = 0; i < raw.length; i++) {
		const code = raw.charCodeAt(i)
		const ch = String.fromCharCode(code)
		if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch
		else out += '~' + code.toString(16).toUpperCase().padStart(4, '0')
	}
	return out
}

/**
 * Reject anything that is not a plausible session id before it reaches a path.
 *
 * The route is browser-reachable, so this is the boundary that keeps a crafted
 * body from escaping the session root. `encodeSegment` already neutralizes
 * traversal, but validating first keeps the intent explicit and cheap.
 *
 * @param value - untrusted candidate from the request body.
 * @returns whether the value is a safe session id.
 */
function isSessionId(value) {
	return typeof value === 'string' && value.length > 0 && value.length <= 256 && /^[A-Za-z0-9._-]+$/.test(value)
}

/** The root every session directory lives under. */
function sessionRoot() {
	return join(dshHome(), 'sessions')
}

/** The projection-cache file for one session. */
function projectionCachePath(sessionId) {
	return join(dshHome(), 'storages', 'session_projcache', 'sessions', `${sessionId}.json`)
}

/**
 * The per-session snapshot directory kept by the dsh-rewind-plugin, when that
 * plugin is installed.
 *
 * The rewind plugin stores "before-write" workspace file backups under
 * `<dsh home>/rewind-snapshots/<safeSessionId>/` — one directory per session,
 * dedup refs are session-relative, so removing the whole directory is exactly
 * what that plugin's own `clearSession` does. The name on disk is the session
 * id after the rewind plugin's `safeSessionId` (only `[A-Za-z0-9._-]`
 * survive, `.`/`..` collapse to `session`); dsh-session-hub's `isSessionId` admits
 * the same character class, so the plain id reproduces the directory name.
 *
 * Deletion here must be conditional on existence, never on a plugin-version
 * probe: an absent directory is the ordinary case when the rewind plugin is
 * not installed, and a missing directory must never fail the delete.
 */
function rewindSnapshotDir(sessionId) {
	return join(dshHome(), 'rewind-snapshots', sessionId)
}

/** The trash root: one directory per trashed session, holding its files. */
function trashRoot() {
	return join(dshHome(), TRASH_DIR_NAME)
}

/** This plugin's own state directory. */
function stateDir() {
	return join(dshHome(), STATE_DIR_NAME)
}

/**
 * Locate one session's directory by scanning the project directories under the
 * session root.
 *
 * The backend groups sessions as `<root>/--<project-key>--/<encoded-id>`, and
 * neither the project key nor the directory is exposed through a service. The
 * encoded id is therefore matched across the project directories: there are
 * only a handful, and this avoids hard-coding a project key that a moved or
 * renamed project would silently invalidate.
 *
 * @param sessionId - the session to locate.
 * @returns every matching absolute directory (normally zero or one).
 */
async function findSessionDirs(sessionId) {
	const root = sessionRoot()
	const wanted = encodeSegment(sessionId)
	let projects
	try {
		projects = await readdir(root, { withFileTypes: true })
	} catch (error) {
		if (error?.code === 'ENOENT') return []
		throw error
	}
	const found = []
	for (const project of projects) {
		if (project.isDirectory() !== true) continue
		const candidate = join(root, project.name, wanted)
		try {
			if ((await stat(candidate)).isDirectory()) found.push(candidate)
		} catch {
			// Absent in this project directory is the ordinary case.
		}
	}
	return found
}

/**
 * Test whether a path exists.
 *
 * @param path - absolute path to test.
 * @returns whether it exists.
 */
async function exists(path) {
	try {
		await stat(path)
		return true
	} catch {
		return false
	}
}

/**
 * Wait for a moment.
 *
 * @param ms - milliseconds to wait; a non-positive wait returns immediately.
 * @returns resolves after the delay.
 */
function sleep(ms) {
	if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve()
	return new Promise((done) => setTimeout(done, ms))
}

/**
 * Remove one path if it exists.
 *
 * @param path - absolute path to remove.
 * @returns whether anything was removed.
 */
async function removeIfPresent(path) {
	if (!(await exists(path))) return false
	await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 })
	return true
}

/**
 * Move one path, creating the destination's parent, with a copy fallback.
 *
 * `rename` is the whole point of the trash: it is atomic within a filesystem,
 * so a session is either at its original path or in the trash and never
 * half-way. It fails with `EXDEV` when the two paths are on different
 * filesystems, which a `DSH_HOME` on another mount would cause; falling back
 * to copy-then-remove keeps the operation working, and the copy happens before
 * the original is touched so a failure leaves the session intact.
 *
 * @param from - the existing path.
 * @param to - the destination path.
 * @returns whether anything was moved.
 */
async function movePath(from, to) {
	if (!(await exists(from))) return false
	await mkdir(dirname(to), { recursive: true })
	try {
		await rename(from, to)
		return true
	} catch (error) {
		if (error?.code !== 'EXDEV') throw error
		await cp(from, to, { recursive: true, force: true })
		await rm(from, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 })
		return true
	}
}

/**
 * Read one trash entry's manifest.
 *
 * @param entryDir - the entry directory.
 * @returns the manifest, or undefined when it is missing or unreadable.
 */
async function readTrashManifest(entryDir) {
	try {
		const raw = await readFile(join(entryDir, 'meta.json'), 'utf8')
		const parsed = JSON.parse(raw)
		return typeof parsed === 'object' && parsed !== null ? parsed : undefined
	} catch {
		return undefined
	}
}

/**
 * List every trash entry, newest first.
 *
 * A directory without a readable manifest is still reported: it holds a moved
 * session's bytes, and hiding it would leave the user unable to see or reclaim
 * disk space. The manifest only supplies the display metadata.
 *
 * @returns the entries, newest first.
 */
async function listTrashEntries() {
	let names
	try {
		names = await readdir(trashRoot(), { withFileTypes: true })
	} catch (error) {
		if (error?.code === 'ENOENT') return []
		throw error
	}
	const entries = []
	for (const dirent of names) {
		if (dirent.isDirectory() !== true) continue
		const entryDir = join(trashRoot(), dirent.name)
		const manifest = await readTrashManifest(entryDir)
		entries.push({
			entryId: dirent.name,
			entryDir,
			sessionId: typeof manifest?.sessionId === 'string' ? manifest.sessionId : undefined,
			title: typeof manifest?.title === 'string' ? manifest.title : '',
			trashedAt: typeof manifest?.trashedAt === 'number' ? manifest.trashedAt : undefined,
			sizeBytes: typeof manifest?.sizeBytes === 'number' ? manifest.sizeBytes : undefined,
			origin: manifest?.origin,
			parentSession: manifest?.parentSession,
			hasSessionDir: await exists(join(entryDir, 'session')),
			hasProjection: await exists(join(entryDir, 'projection.json')),
		})
	}
	entries.sort((a, b) => String(b.entryId).localeCompare(String(a.entryId)))
	return entries
}

/**
 * This plugin's own state file, holding annotations and settings.
 *
 * Deliberately a file of its own rather than the session log or the workspace
 * registry: tags, notes and priorities are UI state, and writing them into a
 * session log would put them in front of the model on the next turn, changing
 * what the conversation means.
 *
 * @returns the absolute state file path.
 */
function statePath() {
	return join(stateDir(), 'state.json')
}

/** The state shape when nothing has been stored yet. */
function emptyState() {
	return {
		version: 1,
		settings: { autoCleanDays: 0, projectlessRoot: '', projectlessRoots: [] },
		annotations: {},
	}
}

/**
 * Read this plugin's state, tolerating absence and corruption.
 *
 * @returns the state, normalized so callers can index it without guards.
 */
async function readState() {
	let parsed
	try {
		parsed = JSON.parse(await readFile(statePath(), 'utf8'))
	} catch {
		return emptyState()
	}
	const base = emptyState()
	if (typeof parsed !== 'object' || parsed === null) return base
	return {
		version: 1,
		settings: {
			autoCleanDays: Number.isFinite(parsed?.settings?.autoCleanDays)
				? Math.max(0, Math.trunc(parsed.settings.autoCleanDays))
				: 0,
			projectlessRoot: typeof parsed?.settings?.projectlessRoot === 'string'
				? parsed.settings.projectlessRoot
				: '',
			projectlessRoots: Array.isArray(parsed?.settings?.projectlessRoots)
				? parsed.settings.projectlessRoots
					.filter((entry) => typeof entry === 'string' && entry !== '')
					.slice(0, PROJECTLESS_ROOT_HISTORY)
				: [],
		},
		annotations: typeof parsed.annotations === 'object' && parsed.annotations !== null
			? parsed.annotations
			: {},
	}
}

/**
 * Write this plugin's state atomically.
 *
 * A partial write here would lose every annotation at once, so the bytes go to
 * a temporary sibling first and the rename publishes them.
 *
 * @param state - the state to persist.
 */
async function writeState(state) {
	await mkdir(stateDir(), { recursive: true })
	const temporary = `${statePath()}.tmp`
	await writeFile(temporary, JSON.stringify(state, null, '\t'), 'utf8')
	await rename(temporary, statePath())
}

/**
 * The annotation record for one session, defaulted.
 *
 * @param state - the plugin state.
 * @param sessionId - the session.
 * @returns the normalized annotation.
 */
function annotationFor(state, sessionId) {
	const raw = state.annotations?.[sessionId]
	return {
		tags: Array.isArray(raw?.tags) ? raw.tags.filter((t) => typeof t === 'string') : [],
		note: typeof raw?.note === 'string' ? raw.note : '',
		priority: Number.isFinite(raw?.priority) ? raw.priority : 0,
	}
}

// ---------------------------------------------------------------------------
// Projectless sessions（无项目会话）— see .scratch/projectless/spec.md
// ---------------------------------------------------------------------------

/** Windows reserved device names, per the upstream plugin's proven table. */
const WINDOWS_RESERVED_NAMES = new Set([
	'CON', 'PRN', 'AUX', 'NUL',
	'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
	'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
])

/** UTF-8 byte cap for one topic directory name (the upstream figure). */
const TOPIC_MAX_BYTES = 240

/** Directory name used when a topic cannot be derived at all. */
const FALLBACK_TOPIC = '未命名会话'

/** How many past roots stay matchable for their leftover stubs. */
const PROJECTLESS_ROOT_HISTORY = 20

/**
 * Compare two absolute paths Windows-credibly: the same location can arrive
 * with different separator or drive-letter casing.
 */
function samePath(a, b) {
	return a === b || a.toLowerCase() === b.toLowerCase()
}

/** Whether `child` lies strictly inside `root` (either separator, any casing). */
function pathContains(root, child) {
	if (samePath(root, child)) return false
	const back = root.endsWith('\\') || root.endsWith('/') ? root : `${root}\\`
	const forward = root.endsWith('\\') || root.endsWith('/') ? root : `${root}/`
	return pathHasPrefix(child, back) || pathHasPrefix(child, forward)
}

function pathHasPrefix(child, prefix) {
	return child.startsWith(prefix) || child.toLowerCase().startsWith(prefix.toLowerCase())
}

/**
 * Classify one absolute cwd against the known projectless roots.
 *
 * `date`    = `<root>/<YYYY-MM-DD>`         — a stub's working directory.
 * `leaf`    = `<root>/<YYYY-MM-DD>/<topic>` — a real projectless session's.
 * `outside` = everything else, never touched by this feature.
 */
function classifyProjectlessPath(cwd, roots) {
	for (const root of roots) {
		if (typeof root !== 'string' || root === '' || !pathContains(root, cwd)) continue
		const rel = cwd.slice(root.length).replace(/^[\\/]+/, '')
		const segments = rel.split(/[\\/]/).filter((segment) => segment !== '')
		if (segments.length === 2 && /^\d{4}-\d{2}-\d{2}$/.test(segments[0])) {
			return { kind: 'leaf', root, date: segments[0], name: segments[1] }
		}
		if (segments.length === 1 && /^\d{4}-\d{2}-\d{2}$/.test(segments[0])) {
			return { kind: 'date', root, date: segments[0] }
		}
	}
	return { kind: 'outside' }
}

/**
 * Turn a first-message text into one safe directory name, following the
 * upstream plugin's proven rules: illegal characters become `_`, Windows
 * reserved device names get a `_` prefix, the UTF-8 budget is 240 bytes, and
 * trailing dots/spaces (which Windows silently drops) are stripped.
 */
function sanitizeTopicName(raw, fallback) {
	if (typeof raw !== 'string') return fallback
	let name = raw.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '_')
	const bytes = Buffer.from(name, 'utf8')
	if (bytes.length > TOPIC_MAX_BYTES) {
		name = bytes.subarray(0, TOPIC_MAX_BYTES).toString('utf8').replaceAll('\uFFFD', '')
	}
	name = name.replace(/[. ]+$/g, '')
	if (name === '') return fallback
	const stem = name.split(/[.(]/)[0].toUpperCase()
	if (WINDOWS_RESERVED_NAMES.has(stem)) name = `_${name}`
	return name
}

/** The local calendar date as `YYYY-MM-DD`. */
function localDateString(now = new Date()) {
	const month = String(now.getMonth() + 1).padStart(2, '0')
	const day = String(now.getDate()).padStart(2, '0')
	return `${now.getFullYear()}-${month}-${day}`
}

/**
 * The first unused `<base>`, `<base>_2`, `<base>_3`, … directory name under
 * `parent`. Existence is probed, so a name freed by an external delete can be
 * reused, and two racing calls still fail loudly at mkdir instead of silently
 * sharing one directory.
 */
async function uniqueDirectoryWithin(parent, base) {
	let candidate = join(parent, base)
	for (let n = 2; await exists(candidate); n++) {
		if (n > 999) throw new Error('同话题目录冲突过多，请换个说法。')
		candidate = join(parent, `${base}_${n}`)
	}
	return candidate
}

/**
 * Create `<root>/<date>/<unique topic>` after checking the root is one the
 * user actually configured. That membership check is what keeps this
 * authenticated route from becoming a generic "mkdir anywhere" primitive.
 */
async function createProjectlessDirectory(state, root, topic) {
	const configured = typeof root === 'string' && root !== ''
		&& state.settings.projectlessRoots.some((entry) => samePath(entry, root))
	if (!configured) {
		const error = new Error('根目录不在已保存的无项目根目录里。')
		error.code = 'bad-request'
		throw error
	}
	const dateDir = join(root, localDateString())
	await mkdir(dateDir, { recursive: true })
	const dir = await uniqueDirectoryWithin(dateDir, sanitizeTopicName(topic, FALLBACK_TOPIC))
	await mkdir(dir, { recursive: true })
	return { dir }
}

/**
 * Derive the topic for a projectless session's first send.
 *
 * The topic comes from the harness's own title service: its registered
 * provider is the exact machinery first-prompt titling uses, called here with
 * a synthetic single-message transcript BEFORE the session exists (the folder
 * name must be known first). Every failure path degrades to the fallback
 * name — a naming hiccup must never block the send.
 *
 * The returned title is already filesystem-sanitized, so the directory created
 * from it and the session renamed to it are identical, character for character.
 *
 * @param ctx - the plugin context.
 * @param text - the first message's text.
 * @param route - the model the user picked, as `{provider, model}`.
 * @returns the sanitized topic and whether it is the fallback.
 */
async function prepareProjectlessTopic(ctx, text, route) {
	const fallback = { title: FALLBACK_TOPIC, fallback: true }
	try {
		const trimmed = typeof text === 'string' ? text.trim() : ''
		if (trimmed === '') return fallback
		const service = ctx.get('sessionTitle')
		const provider = service?.registration?.provider
		if (typeof provider?.generate !== 'function') return fallback
		const result = await provider.generate({
			session: { id: `projectless-${randomUUID()}` },
			messages: [{ seq: 1, text: trimmed }],
			...(typeof route?.provider === 'string' && typeof route?.model === 'string'
				? { route: { provider: route.provider, model: route.model } }
				: {}),
			signal: AbortSignal.timeout(20_000),
		})
		if (typeof result?.title !== 'string' || result.title.trim() === '') return fallback
		const title = sanitizeTopicName(result.title, FALLBACK_TOPIC)
		return { title, fallback: title === FALLBACK_TOPIC }
	} catch {
		// Provider missing, LLM failure, timeout, malformed answer: the send
		// goes on under the fallback name either way.
		return fallback
	}
}

/**
 * After a projectless session is destroyed, its working folder may remain.
 * An EMPTY leaf (`<root>/<date>/<topic>`) is swept right away; anything with
 * bytes in it is kept and reported. A date directory itself is never swept —
 * the same day's other stubs live there.
 *
 * @returns `{ workingDirRemoved: true }`, `{ keptWorkingDir }`, or undefined
 *   when the cwd is not a projectless leaf (the ordinary session case).
 */
async function settleProjectlessWorkingDir(cwd) {
	const state = await readState()
	const roots = [state.settings.projectlessRoot, ...state.settings.projectlessRoots]
		.filter((root) => typeof root === 'string' && root !== '')
	if (classifyProjectlessPath(cwd, roots).kind !== 'leaf') return undefined
	try {
		await rmdir(cwd)
		return { workingDirRemoved: true }
	} catch {
		return { keptWorkingDir: cwd }
	}
}

/**
 * Best-effort removal of the blank stubs a root leaves behind when it is
 * cleared. Only sessions with NOTHING on disk qualify — a stub has no log by
 * definition, so any byte found means it is somebody's conversation and that
 * session is skipped, never destroyed.
 */
async function sweepProjectlessStubs(ctx, root) {
	const normalized = resolve(root)
	// A never-used stub may exist ONLY in the live store (the persistence
	// backend writes nothing until a first append), so candidates come from
	// both the store and the persistence walk.
	const candidates = new Map()
	const store = ctx.get('sessions')
	for (const session of store?.list?.() ?? []) {
		if (typeof session?.id === 'string' && typeof session?.header?.cwd === 'string') {
			candidates.set(session.id, session.header)
		}
	}
	try {
		const snapshots = await ctx.get('sessionPersistence')?.list?.()
		if (Array.isArray(snapshots)) {
			for (const snapshot of snapshots) {
				const header = snapshot?.header ?? snapshot
				if (typeof header?.id === 'string' && typeof header?.cwd === 'string') {
					candidates.set(header.id, header)
				}
			}
		}
	} catch {
		// A storage fault just shrinks the candidate set; it must not fail the
		// settings save that triggered the sweep.
	}
	const swept = []
	let skipped = 0
	for (const [id, header] of candidates) {
		const cwd = header?.cwd
		if (typeof cwd !== 'string' || !pathContains(normalized, cwd)) continue
		// The one hard rule: a stub is EMPTY by definition. Any byte on disk
		// means it is somebody's conversation and it is skipped, never destroyed.
		const dirs = await findSessionDirs(id)
		let hasContent = false
		for (const dir of dirs) {
			try {
				if ((await readdir(dir)).length > 0) { hasContent = true; break }
			} catch {
				// An unreadable directory counts as content: skip.
				hasContent = true
				break
			}
		}
		if (hasContent) { skipped += 1; continue }
		try {
			// destroySession runs its own running-agent and subagent gates, so a
			// false candidate here is refused, not destroyed.
			await destroySession(ctx, id)
			swept.push(id)
		} catch { skipped += 1 }
	}
	return { swept, skipped }
}

/**
 * Destroy one session's durable bytes.
 *
 * The original directory and cache file are REMOVED, which is what takes the
 * row out: the persistence backend finds sessions by walking
 * `<sessions>/<project>/<session>/`, so a session whose directory is gone from
 * that tree is simply not listed. Unlike a move to the trash, nothing is kept,
 * so this is irreversible — which is exactly what the row menu promises.
 *
 * @param ctx - the plugin context.
 * @param sessionId - the session to destroy.
 * @returns what was removed, for the response and the tests.
 */
async function destroySession(ctx, sessionId) {
	const dirs = await findSessionDirs(sessionId)
	const cachePath = projectionCachePath(sessionId)
	const cacheExisted = await exists(cachePath)
	const snapshotDir = rewindSnapshotDir(sessionId)
	const snapshotExisted = await exists(snapshotDir)
	const wasLive = isLive(ctx, sessionId)

	// EVICT FIRST, then delete. This is the step that actually removes the row,
	// and it must run before the files go: `detachEntered` emits
	// `session/disposed`, whose listeners can flush the session, and a flush
	// after the delete would recreate the log directory at the ORIGINAL path,
	// leaving a live-looking row for a session whose bytes are gone.
	const eviction = await evictFromLiveStore(ctx, sessionId)

	if (dirs.length === 0 && cacheExisted === false && snapshotExisted === false) {
		// Nothing left to remove: an earlier delete succeeded while the client
		// failed to drop the row, and the user clicked the stale row again.
		// Refusing would be technically truthful and practically useless, so
		// treat the second click as an idempotent delete.
		//
		// The eviction above STILL fires `session/disposed`, and its async
		// flush can write a cache file back for a session whose files are
		// already gone — the exact race the non-idempotent path reaps below.
		// This branch must reap too, or the SECOND click of a stale row is the
		// one that strands the orphan: first click cleans, second click leaks.
		let revivedDirs = 0
		let revivedCache = false
		if (eviction.evicted === true) {
			await sleep(reapWindowMs())
			// The re-check must sweep the log directories too, not only the cache.
			// `findSessionDirs` ran BEFORE the eviction, so a directory recreated
			// by a dispose listener in the window between that scan and here is
			// invisible to the `dirs.length === 0` test above — the same
			// resurrection the main path reaps below, and the idempotent path has
			// to stay symmetric with it or the second click trades a leaked cache
			// for a leaked empty directory.
			for (const dir of await findSessionDirs(sessionId)) {
				if (await removeIfPresent(dir)) revivedDirs++
			}
			revivedCache = await removeIfPresent(cachePath)
		}
		// Snapshots never revive: only the harness's own dispose flush writes
		// back, and the rewind plugin has no listener on that path. But a
		// snapshot dir may exist for a session whose log and cache are already
		// gone (deleted before this plugin covered snapshots) — reap it here so
		// the stale-row click cleans it too.
		const removedSnapshots = await removeIfPresent(snapshotDir)
		const released = await releaseRegistryReferences(ctx, sessionId)
		const announced = announceRemoval(ctx, sessionId)
		return {
			sessionId, removedDirs: 0, removedCache: revivedCache,
			removedSnapshots, evicted: eviction.evicted, eviction: eviction.reason,
			released, announced, wasLive, alreadyGone: true,
			revived: revivedDirs > 0 || revivedCache, revivedDirs, revivedCache,
		}
	}

	let removedDirs = 0
	for (const dir of dirs) if (await removeIfPresent(dir)) removedDirs++
	const removedCache = await removeIfPresent(cachePath)
	const removedSnapshots = await removeIfPresent(snapshotDir)

	// The eviction above fires `session/disposed`, and the projection-cache
	// service answers it with an ASYNCHRONOUS flush: measured on the real
	// machine it rewrote a deleted session's cache file 84 ms after the
	// eviction. A delete that stops at the `rm` above therefore strands one
	// orphan cache per live session, forever, at the original path. The
	// ordering is already as good as it can be (flush first, files after), so
	// the only thing left is to re-check and take back whatever came back.
	// This is a mitigation, not a fix — the window is still a race; the fix
	// belongs in the service that writes after dispose.
	//
	// Only a session we actually evicted can revive its files, so the grace
	// period is paid only on that path rather than on every delete.
	let revivedDirs = 0
	let revivedCache = false
	if (eviction.evicted === true) {
		await sleep(reapWindowMs())
		for (const dir of dirs) if (await removeIfPresent(dir)) revivedDirs++
		if (await removeIfPresent(cachePath)) revivedCache = true
	}

	const released = await releaseRegistryReferences(ctx, sessionId)
	const announced = announceRemoval(ctx, sessionId)

	return {
		sessionId, removedDirs, removedCache, removedSnapshots,
		evicted: eviction.evicted, eviction: eviction.reason, flushed: eviction.flushed === true,
		released, announced, wasLive, alreadyGone: false,
		revived: revivedDirs > 0 || revivedCache, revivedDirs, revivedCache,
	}
}

/**
 * Restore one trashed session to where it came from.
 *
 * The directory goes back to the exact path recorded at trash time. Restoring
 * to a re-derived path instead would depend on the project key, which the
 * backend does not expose and which a renamed project would change — the
 * recorded path is the only ground truth.
 *
 * @param ctx - the plugin context.
 * @param entryDir - the trash entry directory.
 * @returns a description of what was restored.
 */
async function restoreTrashEntry(ctx, entryDir) {
	const manifest = await readTrashManifest(entryDir)
	const sessionId = typeof manifest?.sessionId === 'string' ? manifest.sessionId : undefined
	const originalDir = typeof manifest?.originalDir === 'string' ? manifest.originalDir : undefined
	if (originalDir === undefined) {
		const error = new Error('这条回收站记录缺少原始路径，无法恢复。')
		error.code = 'trash-unreadable'
		throw error
	}
	if (await exists(originalDir)) {
		// Restoring over a live directory would merge two sessions' logs. The
		// only honest answer is to refuse and say why.
		const error = new Error('原路径上已经有同名会话目录，无法恢复。')
		error.code = 'restore-conflict'
		throw error
	}

	const movedBack = await movePath(join(entryDir, 'session'), originalDir)
	let cacheRestored = false
	if (typeof manifest.originalCachePath === 'string' && await exists(join(entryDir, 'projection.json'))) {
		cacheRestored = await movePath(join(entryDir, 'projection.json'), manifest.originalCachePath)
	}

	// The registry's header index is rebuilt from `sessionPersistence.list()` at
	// startup only, and a restored session is not in it, so the workspace
	// membership has to be re-established explicitly. `attachSession` validates
	// the header's `cwd` against the workspace path and is the supported way in.
	let reattached = []
	if (typeof manifest.cwd === 'string') {
		const registry = ctx.get('workspaceRegistry')
		reattached = await reattachToWorkspace(registry, sessionId, manifest.cwd)
	}

	await rm(entryDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 })
	return { sessionId, restoredDir: originalDir, movedBack, cacheRestored, reattached }
}

/**
 * Re-attach a restored session to the workspace whose path matches its cwd.
 *
 * @param registry - the workspace registry, if any.
 * @param sessionId - the restored session.
 * @param cwd - the session's own working directory.
 * @returns the workspace titles that accepted the session.
 */
async function reattachToWorkspace(registry, sessionId, cwd) {
	if (registry === undefined || registry === null) return []
	const attached = []
	for (const workspace of registry.list?.() ?? []) {
		const path = workspace?.record?.path ?? workspace?.path
		if (typeof path !== 'string' || path !== cwd) continue
		if (typeof workspace.attachSession !== 'function') continue
		try {
			await workspace.attachSession(sessionId)
			attached.push(path)
		} catch {
			// The header may carry no cwd, or the path may no longer resolve:
			// the session is still restored, it just has no workspace group.
		}
	}
	return attached
}

/**
 * Ask the composed activity providers what still runs for a session.
 *
 * This reuses the harness's own admission seam — the waterfall that already
 * gates archiving — so a running turn, a background job, a running subagent,
 * and an active reminder all count. Deleting a session underneath running work
 * risks corrupting its log, so this is the guard.
 *
 * @param ctx - the plugin context.
 * @param sessionId - the session to inspect.
 * @returns the reported activity families, or an empty list when none answer.
 */
async function sessionActivity(ctx, sessionId) {
	const fallback = () => {
		try {
			const agents = ctx.get('agents')
			return agents?.get?.(sessionId)?.status === 'running' ? [{ kind: 'turn', items: [] }] : []
		} catch {
			return []
		}
	}
	try {
		const activity = await ctx.waterfall('workspace/session-activity', { sessionId }, () => Promise.resolve([]))
		return Array.isArray(activity) ? activity : []
	} catch {
		// A composition without providers, or an older harness: the Agent
		// registry's own running flag still holds the guard.
		return fallback()
	}
}

/**
 * Take a session out of the Host's live store, which is what actually removes
 * its row.
 *
 * WHY THIS IS THE FIX. The sidebar renders every view from ONE catalog, filtered
 * by the archive set (`dsh-client-ui-workspace/lib/client.js:357-367`):
 *
 *     case "default": return !archived.has(session.id)   // archived => hidden
 *     case "only":    return  archived.has(session.id)   // archived => SHOWN
 *
 * A single id cannot satisfy both filters, so an archived session is not hidden
 * — it is RELOCATED into the archived view. That is exactly what the user saw:
 * deleting moved the row instead of removing it, and deleting from the archived
 * view changed nothing. The row leaves both views only when the id leaves the
 * CATALOG entirely.
 *
 * The catalog is `persisted ∪ live` (`dsh-session-query/lib/index.js:95-116`),
 * and the live contribution wins by id, so deleting files is not enough while
 * the Host still holds the session: it is re-listed on every pull. The session
 * must leave the `SessionStore`.
 *
 * `SessionStore` exposes the two methods that do it. They are not in the service
 * directory, but they are public (no `#`), and they are the harness's own
 * removal path:
 *
 *     liveEntryFor(session)  -> the store entry, or throws when not live
 *     detachEntered(entry)   -> store.delete(entry.id), then emitDisposed(entry)
 *
 * `detachEntered` is the ONLY place `this.store.delete` is called in the whole
 * codebase, and `emitDisposed` fires `session/disposed` — which the Session
 * Controller already relays to the browser as `api-session/removed`. Driving
 * these two therefore evicts the session AND tells the client, through the
 * harness's own path rather than a hand-rolled event.
 *
 * Ordering matters. `detachEntered` emits `session/disposed`, and a dispose-time
 * flush can rewrite the log the caller is about to delete, so the session is
 * flushed FIRST and the files are removed AFTER the eviction — never the other
 * way round.
 *
 * @param ctx - the plugin context.
 * @param sessionId - the session to evict.
 * @returns a description of what happened, for the response and the tests.
 */
async function evictFromLiveStore(ctx, sessionId) {
	const store = ctx.get('sessions')
	if (store === undefined || store === null) return { evicted: false, reason: 'no-store' }
	const session = store.get?.(sessionId)
	if (session === undefined) return { evicted: false, reason: 'not-live' }
	if (typeof store.liveEntryFor !== 'function' || typeof store.detachEntered !== 'function') {
		return { evicted: false, reason: 'no-eviction-api' }
	}

	// Commit anything the session still has buffered, BEFORE the store entry
	// goes. A dispose-time flush after the files are removed can recreate the
	// log directory, which is how a "deleted" session comes back.
	let flushed = false
	try {
		if (typeof store.flush === 'function') {
			await store.flush(session)
			flushed = true
		}
	} catch {
		// A session with nothing to flush, or no durability listener: the
		// eviction below is still correct.
	}

	try {
		const entry = store.liveEntryFor(session)
		store.detachEntered(entry)
		return { evicted: true, flushed, reason: 'detached' }
	} catch (error) {
		// `liveEntryFor` throws when the session is not actually live, and
		// `detachEntered` returns early if the entry was already replaced. Both
		// mean there is nothing to evict, not that the delete should fail.
		return { evicted: false, flushed, reason: String(error?.message ?? error) }
	}
}


/**
 * Release every registry reference a deleted session still holds.
 *
 * These go through the registry's public methods rather than editing
 * `workspace.json`: the registry owns an in-memory cache and a serialized
 * write chain, so a direct file write would be overwritten by its next
 * mutation and would bypass its pending-mutation bookkeeping. Dropping an id
 * from any of these sets cannot introduce an unknown referent, so all of them
 * are safe on a session that is already gone.
 *
 * The archive set IS released, which is the opposite of what an earlier version
 * of this file did. Leaving an id in the archive set does not hide anything: the
 * sidebar renders the archived view from the same catalog filtered by
 * `archived.has(id)` (`case "only"`), so a leftover id shows a row in the
 * archived view forever — the "点击删除归档也没用" symptom. Removing the session
 * from the CATALOG is what removes the row; these sets only decide which view
 * would show it, so every reference is dropped.
 *
 * Workspace *membership* must be detached explicitly. An earlier version of
 * this file assumed otherwise, on the strength of the registry's own filter
 * ("Every entity's `sessionIds` getter is already filtered by the
 * startup/live canonical-cwd header index"). That filter is real but it is
 * not self-healing: `sessionPath(id)` reads `this.sessionPaths`, an index
 * built from `listStoredHeaders()` at startup and only extended for sessions
 * that are attached while running. A session deleted after startup keeps its
 * stale entry, so it stays a member forever, and the sidebar keeps rendering a
 * row for a conversation that no longer exists. `reportFilteredCandidates()`
 * only logs a warning for such ids; it does not prune them. Only a restart
 * rebuilds the index and makes the ghost vanish.
 *
 * @param ctx - the plugin context.
 * @param sessionId - the deleted session.
 * @returns the names of the steps that succeeded.
 */
async function releaseRegistryReferences(ctx, sessionId) {
	const registry = ctx.get('workspaceRegistry')
	if (registry === undefined || registry === null) return []
	const released = []
	// BOTH sets are released. The archive set is not a hiding place: the sidebar
	// renders the archived view from the same catalog filtered by
	// `archived.has(id)` (`case "only"`), so leaving an id there leaves a row in
	// the archived view forever — the "点击删除归档也没用" symptom. Removing the
	// session from the CATALOG is what removes the row; these sets only decide
	// which view would show it.
	for (const method of ['unarchiveSession', 'unpinSession']) {
		if (typeof registry[method] !== 'function') continue
		try {
			await registry[method](sessionId)
			released.push(method)
		} catch {
			// Not archived / not pinned / unknown: nothing to release.
		}
	}

	// Detach from every Workspace that still lists the session. `list()`
	// returns entities whose `sessionIds` getter already applies the header
	// filter, so a session whose log is gone may or may not appear; detach
	// unconditionally rather than relying on that.
	for (const workspace of registry.list?.() ?? []) {
		if (typeof workspace.detachSession !== 'function') continue
		try {
			await workspace.detachSession(sessionId)
			released.push('detachSession')
		} catch {
			// Not a member, or the write chain refused: nothing to detach.
		}
	}
	return released
}

/**
 * Check whether a session is still held in this process's memory.
 *
 * This is the property that decides whether the sidebar row can leave: the Host
 * catalog is `persisted ∪ live` (`dsh-session-query/lib/index.js:95-116`), and
 * the live contribution wins, so an attached session is listed on every pull
 * even with no files on disk.
 *
 * Two stores can hold it and they are not the same set. `ctx.sessions` is the
 * SessionStore itself and can hold a session that has no Agent (for example one
 * attached only to serve a follower). `ctx.agents` holds a subset. Checking only
 * the Agent registry would therefore under-report, and the user would be told
 * "done" while a row survives. Both are consulted; either one means live.
 *
 * @param ctx - the plugin context.
 * @param sessionId - the session to test.
 * @returns whether this process still holds the session.
 */
function isLive(ctx, sessionId) {
	try {
		if (ctx.get('sessions')?.get?.(sessionId) !== undefined) return true
	} catch {
		// No session store in this composition: fall through to the agent check.
	}
	try {
		return ctx.get('agents')?.get?.(sessionId) !== undefined
	} catch {
		return false
	}
}

/**
 * Read one session's durable header, live-first.
 *
 * Two sources, because a session may be only one of them:
 *
 * - `ctx.sessions.get(id).header` — the live in-memory header (a public field on
 *   the Session, not a getter).
 * - `ctx.sessionPersistence.list()` — snapshots shaped
 *   `{ header, revision, sizeBytes }`, which is exactly how the workspace
 *   registry builds its own index (`dsh-workspace/lib/index.js:893`).
 *
 * `header.origin === 'subagent'` is the marker that matters. The sidebar hides
 * every subagent row (`sessionVisible` returns false for it), and better-sidebar
 * creates each Side Chat thread as a durable subagent child — `origin:
 * 'subagent'`, parent set, title prefixed `Side: `
 * (dsh-better-sidebar/src/sidechat-routes.ts:309-313). Deleting such a session
 * leaves the Side Chat tab orphaned, so it must be refused even though the
 * sidebar offers no menu row for it.
 *
 * @param ctx - the plugin context.
 * @param sessionId - the session to inspect.
 * @returns the header, or undefined when neither source has it.
 */
async function sessionHeader(ctx, sessionId) {
	try {
		const live = ctx.get('sessions')?.get?.(sessionId)
		if (live?.header !== undefined) return live.header
	} catch {
		// No session store: fall through to persistence.
	}
	try {
		const snapshots = await ctx.get('sessionPersistence')?.list?.()
		if (!Array.isArray(snapshots)) return undefined
		for (const snapshot of snapshots) {
			// Tolerate both shapes: the documented `{ header }` snapshot and a
			// bare header, which is what an older backend returned.
			const header = snapshot?.header ?? snapshot
			if (header?.id === sessionId) return header
		}
		return undefined
	} catch {
		// A storage fault must not be read as "not a subagent": the guard below
		// only refuses on a POSITIVE match, so an unreadable header deletes.
		return undefined
	}
}

/**
 * Refuse to delete a subagent-origin session, which includes every Side Chat
 * thread.
 *
 * The sidebar never renders a row for one of these, so the user cannot normally
 * reach this plugin's menu on them — but the route is reachable directly, and a
 * guard that only exists in the UI is not a guard. Refusing here keeps a Side
 * Chat tab from being orphaned, which is the concrete harm: better-sidebar
 * resolves those tabs by session id, so removing the session leaves a tab that
 * can never load.
 *
 * @param ctx - the plugin context.
 * @param sessionId - the session to check.
 * @throws with code `subagent-session` when the session is subagent-origin.
 */
async function refuseSubagent(ctx, sessionId) {
	const header = await sessionHeader(ctx, sessionId)
	if (header?.origin !== 'subagent') return
	const parent = typeof header.parentSession === 'string' ? header.parentSession : undefined
	const error = new Error(
		'这是一个子代理（subagent）会话，不能删除。'
		+ (parent === undefined ? '' : '它属于会话 ' + parent + '；')
		+ '删除会让侧边对话标签页或父会话残留一个打不开的孤儿。请改为删除它的父会话。',
	)
	error.code = 'subagent-session'
	error.parentSession = parent
	throw error
}

/**
 * Announce a trashed session the way the Session Controller does.
 *
 * The Client drops a Session row from its catalog through the
 * `api-session/removed` relay (`dsh-api-session-controller` client.js:3618 ->
 * `handleSessionRemoved` -> a `remove` mutation, which `projectList()` then
 * projects out), so emitting the event is the right way to tell the browser.
 *
 * It is necessary but not sufficient on its own: the Host re-adds the row on
 * the next pull whenever the session is still LIVE in the `SessionStore`,
 * because the catalog is `persisted ∪ live` and the live contribution wins by
 * id. That is why `destroySession` evicts before it removes anything, and why
 * this relay is the second half of a pair rather than the fix by itself.
 *
 * @param ctx - the plugin context.
 * @param sessionId - the deleted session.
 * @returns whether the relay was emitted.
 */
function announceRemoval(ctx, sessionId) {
	try {
		ctx.emit('api-session/removed', sessionId)
		return true
	} catch {
		// An older harness without the event still gets the filesystem delete;
		// its sidebar just needs a reconnect to catch up.
		return false
	}
}

/**
 * Find every stored session whose `parentSession` chain starts at one session.
 *
 * WHY THE DISK, NOT THE CATALOG. `subagents.listDescendants` is driven by the
 * parent log's own `subagentCatalog` projection, which only records children
 * the parent actually spawned in this lineage. A child whose catalog entry was
 * never written, or whose parent log has already been moved to the trash, is
 * invisible to it — and those are exactly the children that get orphaned. The
 * persistence listing carries every stored header, including each child's own
 * `parentSession`, so walking it finds them all.
 *
 * `listDescendants` is still consulted first because it is the supported API and
 * it knows about children that have no directory yet.
 *
 * @param ctx - the plugin context.
 * @param sessionId - the root session.
 * @returns the descendant ids, parents before children.
 */
async function findSubagentDescendants(ctx, sessionId) {
	const found = []
	const seen = new Set()
	const push = (id) => {
		if (typeof id !== 'string' || id === '' || id === sessionId || seen.has(id)) return false
		seen.add(id)
		found.push(id)
		return true
	}

	try {
		const listed = await ctx.get('subagents')?.listDescendants?.(sessionId)
		for (const entry of Array.isArray(listed) ? listed : []) push(entry?.id ?? entry?.sessionId)
	} catch {
		// No subagent service, or no projection for this parent: the disk walk
		// below still finds every persisted child.
	}

	let snapshots = []
	try {
		const listed = await ctx.get('sessionPersistence')?.list?.()
		if (Array.isArray(listed)) snapshots = listed
	} catch {
		snapshots = []
	}

	// Breadth-first over the header graph so a grandchild is reached through its
	// own parent rather than requiring the whole tree to be flat.
	const parents = new Set([sessionId])
	for (let pass = 0; pass < 8 && found.length < 512; pass++) {
		let grew = false
		for (const snapshot of snapshots) {
			const header = snapshot?.header ?? snapshot
			if (header?.origin !== 'subagent') continue
			if (!parents.has(header.parentSession)) continue
			if (push(header.id)) {
				parents.add(header.id)
				grew = true
			}
		}
		if (!grew) break
	}
	return found
}

/**
 * Destroy one session's durable bytes, along with every subagent session under it.
 *
 * The cascade is the fix for the real gap: deleting a parent used to leave each
 * child's log directory and projection cache on disk forever, and those orphans
 * are unreachable through the UI — the sidebar never renders a subagent row, and
 * this plugin refuses to delete one directly. The only moment a child can be
 * reclaimed is while its parent is being removed, so it happens here.
 *
 * A child that fails to delete does not fail the parent's delete: the user asked
 * to remove one session, and reporting failure because an already-broken child
 * could not be removed would be worse than reporting the partial result.
 *
 * @param ctx - the plugin context.
 * @param sessionId - the session to destroy.
 * @returns the parent's result plus what happened to each child.
 */
async function purgeSession(ctx, sessionId) {
	const activity = await sessionActivity(ctx, sessionId)
	if (activity.length > 0) {
		const error = new Error('这个会话仍在运行，无法删除。请先停止它。')
		error.code = 'session-running'
		error.activity = activity
		throw error
	}

	// Refuse a subagent-origin session — which includes every Side Chat thread —
	// before anything is touched. The sidebar hides those rows, so the plugin's
	// own menu is unreachable on them, but the route is not: a guard that lives
	// only in the UI is not a guard.
	await refuseSubagent(ctx, sessionId)

	// Collect the descendants BEFORE the parent is evicted: the in-memory
	// projection `listDescendants` reads is gone once the parent leaves the
	// store, and a partial list there would strand children on disk.
	const children = await findSubagentDescendants(ctx, sessionId)

	// Capture the working directory before anything is destroyed: the header
	// read falls back to persistence, which loses the entry once files go.
	const cwd = (await sessionHeader(ctx, sessionId))?.cwd

	const result = await destroySession(ctx, sessionId)

	const cascaded = []
	for (const child of children) {
		try {
			// The parent's own activity gate does not necessarily cover a child:
			// the waterfall is queried per session id, and a subagent that is
			// still running reports under ITS id. The move-to-trash build could
			// afford to skip this check (a moved file is recoverable); a destroy
			// cannot — `rm`-ing the log of a running agent corrupts the write.
			// So every child is gated here, same refusal code as the parent.
			const childActivity = await sessionActivity(ctx, child)
			if (childActivity.length > 0) {
				const error = new Error('这个子会话仍在运行，已跳过它的删除。')
				error.code = 'session-running'
				throw error
			}
			const childResult = await destroySession(ctx, child)
			cascaded.push({ sessionId: child, removed: true, removedDirs: childResult.removedDirs })
		} catch (error) {
			// A running child, or one whose files are already gone: record it and
			// keep going. The parent's delete is not conditional on it.
			cascaded.push({ sessionId: child, removed: false, reason: String(error?.message ?? error) })
		}
	}

	const workingDir = typeof cwd === 'string' ? await settleProjectlessWorkingDir(cwd) : undefined
	return { ...result, cascaded, ...(workingDir ?? {}) }
}

/**
 * Delete one trash entry permanently.
 *
 * @param entryDir - the trash entry directory.
 * @returns whether anything was removed.
 */
async function purgeTrashEntry(entryDir) {
	// The entry must live directly under the trash root: a crafted `entryId`
	// must not be able to name a directory anywhere else.
	const root = trashRoot()
	if (!entryDir.startsWith(root + '/') && !entryDir.startsWith(root + '\\')) {
		const error = new Error('回收站记录路径不合法。')
		error.code = 'bad-request'
		throw error
	}
	return removeIfPresent(entryDir)
}

/**
 * Apply the retention setting, permanently deleting entries past their age.
 *
 * @param ctx - the plugin context.
 * @param days - the retention window; 0 or less disables it.
 * @returns the entries that were purged.
 */
async function cleanTrash(ctx, days) {
	if (!Number.isFinite(days) || days <= 0) return []
	const cutoff = Date.now() - days * 24 * 60 * 60 * 1000
	const purged = []
	for (const entry of await listTrashEntries()) {
		const at = entry.trashedAt
		if (typeof at !== 'number' || at >= cutoff) continue
		try {
			if (await purgeTrashEntry(entry.entryDir)) purged.push(entry.entryId)
		} catch {
			// A locked or already-removed entry: leave it for the next pass.
		}
	}
	return purged
}

/**
 * Read and validate the request body.
 *
 * @param request - the incoming Fetch request.
 * @returns the validated session id.
 * @throws when the body is absent or the id is not a session id.
 */
async function readSessionId(request) {
	let body
	try {
		body = await request.json()
	} catch {
		const error = new Error('请求体不是合法的 JSON。')
		error.code = 'bad-request'
		throw error
	}
	const sessionId = body?.sessionId
	if (!isSessionId(sessionId)) {
		const error = new Error('请求缺少合法的 sessionId。')
		error.code = 'bad-request'
		throw error
	}
	return sessionId
}

/**
 * Map a thrown error to an HTTP status and a stable response code.
 *
 * @param error - the thrown value.
 * @returns the status and response body.
 */
function failureOf(error) {
	const code = typeof error?.code === 'string' ? error.code : 'purge-failed'
	// 409 for both refusals: the request was well-formed, but the session is in
	// a state that forbids deletion (running work, or subagent origin).
	const status = code === 'bad-request'
		? 400
		: code === 'session-running' || code === 'subagent-session' || code === 'restore-conflict'
			? 409
			: code === 'session-not-found' || code === 'trash-unreadable' ? 404 : 500
	return {
		status,
		body: {
			ok: false,
			code,
			message: String(error?.message ?? error),
			...error?.parentSession === undefined ? {} : { parentSession: error.parentSession },
		},
	}
}

/**
 * Host plugin body: contribute the authenticated routes.
 *
 * @param ctx - the plugin context.
 */
export function apply(ctx) {
	ctx.effect(() => ctx.connection.fetch.register({
		path: DELETE_ROUTE,
		methods: ['POST'],
		requestBody: 'buffered',
		fetch: async (request) => {
			// Connection admits this request (loopback/Origin fence plus the
			// browser-session cookie) before it reaches here.
			try {
				const sessionId = await readSessionId(request)
				const result = await purgeSession(ctx, sessionId)
				return Response.json({ ok: true, ...result })
			} catch (error) {
				const { status, body } = failureOf(error)
				return Response.json(body, { status })
			}
		},
	}), 'dsh-session-hub: delete route')

	ctx.effect(() => ctx.connection.fetch.register({
		path: API_ROUTE,
		methods: ['POST'],
		requestBody: 'buffered',
		fetch: async (request) => {
			try {
				const body = await readBody(request)
				const action = body?.action
				if (typeof action !== 'string') throw badRequest('请求缺少 action。')
				return Response.json({ ok: true, ...await runAction(ctx, action, body) })
			} catch (error) {
				const { status, body } = failureOf(error)
				return Response.json(body, { status })
			}
		},
	}), 'dsh-session-hub: api route')
}

/**
 * Dispatch one API action.
 *
 * The action set is closed on purpose: a route reachable from the browser must
 * not be a generic filesystem primitive, and an unknown action has to be a
 * loud 400 rather than a silent success.
 *
 * @param ctx - the plugin context.
 * @param action - the requested action.
 * @param body - the validated request body.
 * @returns the action's result.
 */
async function runAction(ctx, action, body) {
	switch (action) {
		case 'list': {
			const sessions = await listSessionsForUi(ctx)
			const state = await readState()
			return { sessions, annotations: state.annotations, settings: state.settings, trash: await listTrashEntries() }
		}
		case 'delete': {
			if (!isSessionId(body?.sessionId)) throw badRequest('请求缺少合法的 sessionId。')
			return purgeSession(ctx, body.sessionId)
		}
		case 'deleteMany': {
			const ids = Array.isArray(body?.sessionIds) ? body.sessionIds.filter(isSessionId) : []
			if (ids.length === 0) throw badRequest('请求缺少合法的 sessionIds。')
			return deleteMany(ctx, ids)
		}
		case 'restore': {
			return restoreTrashEntry(ctx, trashEntryFor(body?.entryId))
		}
		case 'purgeTrash': {
			return { removed: await purgeTrashEntry(trashEntryFor(body?.entryId)) }
		}
		case 'emptyTrash': {
			const purged = []
			for (const entry of await listTrashEntries()) {
				if (await purgeTrashEntry(entry.entryDir)) purged.push(entry.entryId)
			}
			return { purged }
		}
		case 'annotate': {
			if (!isSessionId(body?.sessionId)) throw badRequest('请求缺少合法的 sessionId。')
			return annotate(ctx, body.sessionId, body)
		}
		case 'settings': {
			const state = await readState()
			if (body?.autoCleanDays !== undefined) {
				const days = Number(body.autoCleanDays)
				if (!Number.isFinite(days) || days < 0) throw badRequest('autoCleanDays 必须是非负数字。')
				state.settings.autoCleanDays = Math.trunc(days)
				await writeState(state)
			}
			if (body?.projectlessRoot !== undefined) {
				if (typeof body.projectlessRoot !== 'string') throw badRequest('projectlessRoot 必须是字符串。')
				const previous = state.settings.projectlessRoot
				const raw = body.projectlessRoot.trim()
				// Validate the RAW input: resolve() would silently turn a relative
				// path into an absolute one against the host process's cwd.
				if (raw !== '' && !isAbsolute(raw)) throw badRequest('projectlessRoot 必须是绝对路径。')
				const next = raw === '' ? '' : resolve(raw)
				if (next !== previous) {
					state.settings.projectlessRoot = next
					if (next !== '') {
						state.settings.projectlessRoots = [next, ...state.settings.projectlessRoots
							.filter((root) => !samePath(root, next))]
							.slice(0, PROJECTLESS_ROOT_HISTORY)
					}
					await writeState(state)
					// Clearing the root strands its stubs: sweep the empty ones now
					// (best-effort; anything with content on disk is never touched).
					if (next === '' && previous !== '') {
						const swept = await sweepProjectlessStubs(ctx, previous)
						return { settings: state.settings, swept }
					}
				}
			}
			return { settings: state.settings }
		}
		case 'cleanTrash': {
			const state = await readState()
			return { purged: await cleanTrash(ctx, state.settings.autoCleanDays) }
		}
		case 'listOrphans': {
			const orphans = await listOrphanedSubagents(ctx)
			return { orphans: orphans.map((h) => ({
				sessionId: h.id,
				parentSession: h.parentSession,
				createdAt: h.createdAt,
				cwd: typeof h.cwd === 'string' ? h.cwd : undefined,
			})) }
		}
		case 'sweepOrphans': {
			if (body?.dryRun === true) {
				const orphans = await listOrphanedSubagents(ctx)
				return { dryRun: true, count: orphans.length, orphans: orphans.map((h) => h.id) }
			}
			return sweepOrphans(ctx)
		}
		case 'projectlessCreateDirectory': {
			if (typeof body?.topic !== 'string') throw badRequest('缺少话题文本。')
			if (typeof body?.root !== 'string' || body.root === '') throw badRequest('缺少根目录。')
			const state = await readState()
			return await createProjectlessDirectory(state, resolve(body.root), body.topic)
		}
		case 'projectlessPrepareTopic': {
			const route = typeof body?.route?.provider === 'string' && typeof body?.route?.model === 'string'
				? { provider: body.route.provider, model: body.route.model }
				: undefined
			return await prepareProjectlessTopic(ctx, typeof body?.text === 'string' ? body.text : '', route)
		}
		case 'client-error': {
			await recordClientError(body)
			return { logged: true }
		}
		default: {
			throw badRequest(`未知的 action：${action}`)
		}
	}
}

/**
 * Append one client-side failure report to `<dsh home>/session-hub/client-errors.log`.
 *
 * The browser half cannot write files, and a throw inside its `apply` is only
 * surfaced by the boot screen as the word `failed` — the message is lost. This
 * action is the one place that text can land on disk, so it stays deliberately
 * dumb: no parsing beyond length caps, no path input from the caller.
 *
 * @param body - `{ where, message, stack, ua }` from the Client half.
 * @returns nothing; the write is best-effort.
 */
async function recordClientError(body) {
	const clamp = (value, limit) => (typeof value === 'string' ? value.slice(0, limit) : '')
	const entry = {
		at: new Date().toISOString(),
		where: clamp(body?.where, 200),
		message: clamp(body?.message, 4000),
		stack: clamp(body?.stack, 8000),
		ua: clamp(body?.ua, 300),
	}
	const dir = join(dshHome(), 'session-hub')
	await mkdir(dir, { recursive: true })
	await appendFile(join(dir, 'client-errors.log'), `${JSON.stringify(entry)}\n`, 'utf8')
}

/**
 * Build one bad-request error.
 *
 * @param message - the message to surface.
 * @returns the error, tagged for `failureOf`.
 */
function badRequest(message) {
	const error = new Error(message)
	error.code = 'bad-request'
	return error
}

/**
 * Read and validate a JSON request body.
 *
 * @param request - the incoming Fetch request.
 * @returns the parsed body.
 * @throws with code `bad-request` when it is not JSON.
 */
async function readBody(request) {
	try {
		return await request.json()
	} catch {
		throw badRequest('请求体不是合法的 JSON。')
	}
}

/**
 * Resolve a trash entry id to its directory, refusing anything outside the root.
 *
 * `isSessionId` alone is not enough: its character class accepts dots, so `'..'`
 * and `'.'` pass it and then collapse when joined onto the trash root, landing on
 * `<DSH_HOME>` itself. The containment check is what actually keeps a crafted id
 * inside the trash, and it must run here rather than only at the delete site —
 * restore resolves ids through this same door.
 *
 * @param entryId - the untrusted entry id.
 * @returns the absolute entry directory.
 */
function trashEntryFor(entryId) {
	if (!isSessionId(entryId)) throw badRequest('请求缺少合法的 entryId。')
	const root = trashRoot()
	const entryDir = join(root, entryId)
	if (!entryDir.startsWith(root + '/') && !entryDir.startsWith(root + '\\')) {
		throw badRequest('回收站记录路径不合法。')
	}
	return entryDir
}

/**
 * The session list the management page renders.
 *
 * Every field comes from a service the harness already maintains: the header
 * (origin, parent, cwd) from persistence, the byte size from the same snapshot,
 * and liveness from the two in-memory stores. Nothing here is recomputed from
 * the log, which would mean decoding every session on every page load.
 *
 * @param ctx - the plugin context.
 * @returns one row per stored session, plus the orphan flag.
 */
async function listSessionsForUi(ctx) {
	let snapshots = []
	try {
		const listed = await ctx.get('sessionPersistence')?.list?.()
		if (Array.isArray(listed)) snapshots = listed
	} catch {
		snapshots = []
	}
	const stored = new Set()
	for (const snapshot of snapshots) {
		const header = snapshot?.header ?? snapshot
		if (typeof header?.id === 'string') stored.add(header.id)
	}
	const rows = []
	for (const snapshot of snapshots) {
		const header = snapshot?.header ?? snapshot
		if (typeof header?.id !== 'string') continue
		const parent = typeof header.parentSession === 'string' ? header.parentSession : undefined
		rows.push({
			sessionId: header.id,
			cwd: typeof header.cwd === 'string' ? header.cwd : undefined,
			origin: header.origin,
			parentSession: parent,
			createdAt: header.createdAt,
			sizeBytes: Number.isFinite(snapshot?.sizeBytes) ? snapshot.sizeBytes : undefined,
			live: isLive(ctx, header.id),
			// An orphan is a subagent whose parent is no longer stored anywhere:
			// exactly the residue a parent delete used to leave behind.
			orphan: header.origin === 'subagent' && parent !== undefined && !stored.has(parent),
		})
	}
	rows.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
	return rows
}

/**
 * List every stored subagent session whose parent is gone.
 *
 * The 2026-10 audit found 11 of these on the real machine: children whose
 * parents were deleted by builds before the cascade existed (or whose parent
 * died some other way). They never render in the sidebar, so nothing in the UI
 * can ever reclaim them — this list is the only view that sees them. It drives
 * the `sweepOrphans` action.
 *
 * Uses the same orphan test as `listSessionsForUi` (parent not in the stored
 * id set), so the two can never disagree about what counts.
 *
 * @param ctx - the plugin context.
 * @returns the orphaned child headers, oldest first.
 */
async function listOrphanedSubagents(ctx) {
	let snapshots = []
	try {
		const listed = await ctx.get('sessionPersistence')?.list?.()
		if (Array.isArray(listed)) snapshots = listed
	} catch {
		// A storage fault reads as no orphans: the sweep must never guess.
		return []
	}
	const stored = new Set()
	for (const snapshot of snapshots) {
		const header = snapshot?.header ?? snapshot
		if (typeof header?.id === 'string') stored.add(header.id)
	}
	const orphans = []
	for (const snapshot of snapshots) {
		const header = snapshot?.header ?? snapshot
		if (header?.origin !== 'subagent') continue
		if (typeof header.parentSession !== 'string') continue
		if (stored.has(header.parentSession)) continue
		orphans.push(header)
	}
	orphans.sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
	return orphans
}

/**
 * Destroy every stored subagent session whose parent is gone.
 *
 * The child sessions are destroyed with the same engine as a row delete
 * (evict, files, re-check, registry), so a swept child leaves exactly as
 * little behind as one deleted through the menu. A child that turns out to be
 * running is skipped with its reason recorded — `rm`-ing the log of a running
 * agent tears its writes; it can be swept again once idle.
 *
 * @param ctx - the plugin context.
 * @returns per-session outcomes plus how many were actually removed.
 */
async function sweepOrphans(ctx) {
	const outcomes = []
	for (const header of await listOrphanedSubagents(ctx)) {
		try {
			const result = await destroySession(ctx, header.id)
			outcomes.push({ sessionId: header.id, ...result })
		} catch (error) {
			outcomes.push({
				sessionId: header.id,
				removedDirs: 0,
				removed: false,
				reason: String(error?.message ?? error),
			})
		}
	}
	const swept = outcomes.filter((o) => (o.removedDirs ?? 0) > 0 || o.removedCache === true || o.removedSnapshots === true).length
	return { swept, outcomes }
}

/**
 * Trash many sessions, one at a time, without letting one failure stop the rest.
 *
 * Serial rather than parallel on purpose: each delete evicts a live session and
 * mutates the shared workspace registry, and interleaving those writes is how a
 * batch turns into a half-applied one. A session that is running, is a subagent,
 * or is already gone is recorded and skipped, because the user selected a range
 * and the honest answer is a per-row outcome, not an aborted batch.
 *
 * @param ctx - the plugin context.
 * @param sessionIds - the ids to trash.
 * @returns per-id outcomes and the totals.
 */
async function deleteMany(ctx, sessionIds) {
	const results = []
	for (const sessionId of sessionIds) {
		try {
			const result = await purgeSession(ctx, sessionId)
			results.push({ sessionId, ok: true, removedDirs: result.removedDirs, alreadyGone: result.alreadyGone === true })
		} catch (error) {
			results.push({ sessionId, ok: false, code: typeof error?.code === 'string' ? error.code : 'purge-failed', message: String(error?.message ?? error) })
		}
	}
	const failed = results.filter((r) => r.ok !== true).length
	return { results, total: results.length, failed, succeeded: results.length - failed }
}

/**
 * Store one session's tags, note and priority.
 *
 * @param ctx - the plugin context.
 * @param sessionId - the session to annotate.
 * @param body - the fields to write.
 * @returns the stored annotation.
 */
async function annotate(ctx, sessionId, body) {
	const state = await readState()
	const current = annotationFor(state, sessionId)
	const next = {
		tags: Array.isArray(body?.tags)
			? [...new Set(body.tags.filter((t) => typeof t === 'string' && t.trim() !== '').map((t) => t.trim()))].slice(0, 32)
			: current.tags,
		note: typeof body?.note === 'string' ? body.note.slice(0, 4000) : current.note,
		priority: Number.isFinite(body?.priority) ? Math.max(0, Math.trunc(body.priority)) : current.priority,
	}
	if (next.tags.length === 0 && next.note === '' && next.priority === 0) delete state.annotations[sessionId]
	else state.annotations[sessionId] = next
	await writeState(state)
	return { sessionId, annotation: next }
}

/** Hard dependency: without Connection there is no authenticated route. */
export const inject = ['connection']
