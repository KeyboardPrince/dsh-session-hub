/**
 * Shared safety guard for dsh-session-hub tests.
 *
 * This exists because of a real incident: a diagnostic script drove the
 * plugin's own delete handler against ids read from the live session root, and
 * destroyed four real conversations. Nothing in the delete path refuses a real
 * session — `apply()` is the production entry point — so the guard has to live
 * in the harness that calls it.
 *
 * Any test that runs the real handler against the real `DSH_HOME` must route
 * its target through {@link assertSyntheticTarget} first. The rule is simple:
 * the id must have been invented by the test and must not exist on disk.
 *
 * {@link sweepSyntheticResidue} is the other half: it guarantees that a test run
 * leaves nothing marker-carrying behind in the real home, even when the code
 * under test is a deliberately broken mutation that moves files somewhere the
 * test did not predict.
 */
import { readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/** Marker every synthetic id must carry, so it can never collide with a real one. */
export const SYNTHETIC_MARKER = 'dshsessionhub-selftest'

/**
 * The trash root's directory name, mirrored from `index.js`.
 *
 * The sweep has to look there even when the plugin puts the trash somewhere
 * unexpected, so this is the DEFAULT location; callers pass the odd ones as
 * `extraRoots`. `guard-check.mjs` asserts it still matches the plugin constant,
 * which is what keeps this mirror from rotting silently.
 */
const TRASH_DIR_NAME = '.dsh-session-hub-trash'

/** Real session ids are `session-` + a UUID. */
const REAL_ID = /^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * Refuse to delete anything that could be a real conversation.
 *
 * @param sessionId - the id a test intends to delete.
 * @param exists - predicate reporting whether the id is present on disk.
 * @throws when the id looks real, lacks the synthetic marker, or already exists.
 */
export function assertSyntheticTarget(sessionId, exists) {
	if (typeof sessionId !== 'string' || sessionId === '') {
		throw new Error('test guard: refusing to act on an empty session id')
	}
	if (REAL_ID.test(sessionId)) {
		throw new Error(`test guard: "${sessionId}" is a real session id; tests must invent their own`)
	}
	if (!sessionId.includes(SYNTHETIC_MARKER)) {
		throw new Error(`test guard: "${sessionId}" lacks the "${SYNTHETIC_MARKER}" marker`)
	}
	if (exists === true) {
		throw new Error(`test guard: "${sessionId}" already exists on disk; refusing to adopt it as a target`)
	}
}

/**
 * Sweep every path carrying the synthetic marker out of the real home.
 *
 * Why this is broader than "remove the target directory". A red-verification run
 * deliberately breaks the delete path, and a broken delete can rename the
 * throwaway to a name this test never predicted (`.bak`, a trash entry, a path
 * under another project). Then the run either crashed before its own cleanup or
 * cleaned only the exact name it seeded, and the residue stays in the user's
 * home — where the next `path-resolution-check` census reads it as a phantom
 * session directory. That is exactly how an orphan cache and a phantom directory
 * once cancelled out and turned a real defect green.
 *
 * Matching on the marker is safe: a real session id is `session-` plus a UUID and
 * can never contain `dshsessionhub-selftest`, which {@link assertSyntheticTarget} also
 * enforces in the other direction. Every path is re-checked to still carry the
 * marker immediately before it is removed.
 *
 * It is synchronous on purpose: the only place that must run even when the test
 * crashed before reaching its own cleanup is a `process.on('exit')` hook, and
 * those cannot await.
 *
 * @param home - the harness home to sweep.
 * @param extraRoots - additional directories to search (e.g. a misplaced trash root).
 * @returns the paths that were removed.
 */
export function sweepSyntheticResidue(home, extraRoots = []) {
	const roots = [
		join(home, 'sessions'),
		join(home, 'storages', 'session_projcache', 'sessions'),
		join(home, TRASH_DIR_NAME),
		...extraRoots,
	]
	const targets = new Set()
	for (const root of roots) {
		let entries
		try {
			entries = readdirSync(root, { recursive: true, withFileTypes: true })
		} catch {
			continue // root does not exist: nothing to sweep there
		}
		for (const dirent of entries) {
			if (!String(dirent.name).includes(SYNTHETIC_MARKER)) continue
			const target = join(String(dirent.parentPath ?? dirent.path), String(dirent.name))
			// Belt and braces: a path that somehow no longer carries the marker
			// must never be removed by this sweep, whatever else is true of it.
			if (!target.includes(SYNTHETIC_MARKER)) continue
			targets.add(target)
		}
	}
	// Deepest first, so a marker-carrying directory sweeps its own children and
	// the report names the removal that actually happened.
	const removed = [...targets].sort((a, b) => b.length - a.length)
	for (const target of removed) rmSync(target, { recursive: true, force: true })
	return removed
}

/**
 * Refuse to run any test that would use the live `DSH_HOME`.
 *
 * A test needing a real layout must point `DSH_HOME` at its own scratch tree.
 *
 * @param home - the resolved harness home.
 * @param allowRealHome - opt-in, used only by the read-only census test.
 * @throws when the home is the live one and no opt-in was given.
 */
export function assertIsolatedHome(home, allowRealHome = false) {
	const isLive = /[\\/]\.dsh$/.test(home) && !home.includes(SYNTHETIC_MARKER)
	if (isLive && !allowRealHome) {
		throw new Error(
			`test guard: DSH_HOME resolves to the live harness home (${home}).\n` +
			'Point DSH_HOME at a scratch directory for destructive tests, or pass ' +
			'allowRealHome for a read-only census.',
		)
	}
}
