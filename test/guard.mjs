/**
 * Shared safety guard for dsh-purge tests.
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
 */

/** Marker every synthetic id must carry, so it can never collide with a real one. */
export const SYNTHETIC_MARKER = 'dshpurge-selftest'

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
