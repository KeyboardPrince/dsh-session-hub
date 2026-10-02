/**
 * dsh-purge — Host half.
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
 * @module dsh-purge
 */

import { readdir, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** Route path the Client half posts to. Must live under `/api`. */
const DELETE_ROUTE = '/api/dsh-purge.delete'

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
 * Release every registry reference a deleted session still holds.
 *
 * These go through the registry's public methods rather than editing
 * `workspace.json`: the registry owns an in-memory cache and a serialized
 * write chain, so a direct file write would be overwritten by its next
 * mutation and would bypass its pending-mutation bookkeeping. Dropping an id
 * from any of these sets cannot introduce an unknown referent, so all of them
 * are safe on a session that is already gone.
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
 * rebuilds the index and makes the ghost vanish — which is exactly the
 * reported symptom.
 *
 * @param ctx - the plugin context.
 * @param sessionId - the deleted session.
 * @returns the names of the steps that succeeded.
 */
async function releaseRegistryReferences(ctx, sessionId) {
	const registry = ctx.get('workspaceRegistry')
	if (registry === undefined || registry === null) return []
	const released = []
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
 * Permanently delete one session and every durable trace of it.
 *
 * @param ctx - the plugin context.
 * @param sessionId - the session to destroy.
 * @returns a result describing what was removed.
 * @throws when the session is running, or when nothing could be found.
 */
/**
 * Announce a deleted session the way the Session Controller does.
 *
 * This is necessary but NOT sufficient, and the reason is structural.
 *
 * The Client removes a Session row from its catalog through the
 * `api-session/removed` relay (`dsh-api-session-controller` client.js:3618 ->
 * `handleSessionRemoved` -> a `remove` mutation, which `projectList()` then
 * projects out). So emitting the event is the right way to tell the browser, and
 * it is idempotent.
 *
 * But the Host re-adds the row on the very next pull whenever the session is
 * still LIVE in the Host's `SessionStore`. The Host's catalog is a union of two
 * sources (`dsh-session-query/lib/index.js:95-116`,
 * `SessionCorpus.listSessions()`):
 *
 *     for (const header of persisted) records.set(header.id, {...})   // disk
 *     for (const session of this._ctx.sessions.list())                 // live memory
 *       records.set(session.id, { header, live: true, ... })          // wins by id
 *
 * The live loop runs second and overwrites by id, so an attached session is
 * listed on every pull no matter what is on disk. Deleting the log and the cache
 * cannot change that; only a process restart (which starts with an empty store)
 * can. That is why this row survived until the user restarted DSH.
 *
 * A session leaves the store in exactly one place: the disposer returned by
 * `SessionStore.enter()` (`dsh-session/lib/index.js:1767 detachEntered`, which
 * deletes the entry and emits `session/disposed`). That disposer belongs to the
 * fiber that created the session, and the public `ctx.sessions` surface has no
 * method to evict an existing session, so this plugin cannot reach it. The
 * client is told about the removal anyway and told whether the session was
 * still live, so the UI can say plainly that the row will leave on restart
 * rather than pretending it has gone.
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

async function purgeSession(ctx, sessionId) {
	const activity = await sessionActivity(ctx, sessionId)
	if (activity.length > 0) {
		const error = new Error('这个会话仍在运行，无法删除。请先停止它。')
		error.code = 'session-running'
		error.activity = activity
		throw error
	}

	// Read liveness BEFORE removing anything. A session still attached to the
	// Host's SessionStore keeps being listed by the Host's catalog (which unions
	// live memory over the disk listing), so its sidebar row cannot disappear in
	// this process even though its files are gone. The client needs this to tell
	// the user the truth instead of leaving a row that will not go away.
	const wasLive = isLive(ctx, sessionId)

	const dirs = await findSessionDirs(sessionId)
	const cachePath = projectionCachePath(sessionId)
	const cacheExisted = await exists(cachePath)

	if (dirs.length === 0 && cacheExisted === false) {
		// Nothing left to destroy: the log and the cache are already gone, but the
		// sidebar may still be showing the row. That happens whenever an earlier
		// deletion succeeded while the client failed to drop the row, and the user
		// then clicks the stale row again. Refusing here would be technically
		// truthful and practically useless, so treat the second click as an
		// idempotent delete: release whatever registry references are still
		// dangling so the ghost cannot come back, and report success.
		const released = await releaseRegistryReferences(ctx, sessionId)
		const announced = announceRemoval(ctx, sessionId)
		return { sessionId, removedDirs: 0, removedCache: false, released, announced, wasLive, alreadyGone: true }
	}

	// A missing session id is only valid when nothing at all is left; a
	// malformed id is caught earlier, so reaching here with dirs === 0 still
	// means the cache alone was present.
	let removedDirs = 0
	for (const dir of dirs) if (await removeIfPresent(dir)) removedDirs++
	const removedCache = await removeIfPresent(cachePath)
	const released = await releaseRegistryReferences(ctx, sessionId)
	const announced = announceRemoval(ctx, sessionId)

	return { sessionId, removedDirs, removedCache, released, announced, wasLive, alreadyGone: false }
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
	const status = code === 'bad-request'
		? 400
		: code === 'session-running'
			? 409
			: code === 'session-not-found' ? 404 : 500
	return {
		status,
		body: { ok: false, code, message: String(error?.message ?? error) },
	}
}

/**
 * Host plugin body: contribute the authenticated deletion route.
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
	}), 'dsh-purge: delete route')
}

/** Hard dependency: without Connection there is no authenticated route. */
export const inject = ['connection']
