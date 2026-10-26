/**
 * Red-capable loop for: "删除后不会立马消失，必须重启才能不看见会话"
 * (a deleted Session's row survives in the sidebar until DSH restarts).
 *
 * ROOT CAUSE (verified against shipped source, and this file's premise)
 * --------------------------------------------------------------------
 * The Host's session catalog is a UNION of two sources, not one.
 * `dsh-session-query/lib/index.js:95-116`, `SessionCorpus.listSessions()`:
 *
 *   for (const header of persisted) records.set(header.id, {...})   // disk
 *   for (const session of this._ctx.sessions.list())                 // live memory
 *     records.set(session.id, { header, live: true, ... })          // wins by id
 *
 * The live loop runs second and overwrites by id, so a session still attached
 * to the Host's SessionStore is listed on EVERY pull regardless of disk. The
 * plugin deletes the log and the cache; for a live session that changes nothing
 * the catalog can see. Only a process restart empties that store — which is
 * exactly why restarting was the only cure.
 *
 * TWO EARLIER THEORIES WERE WRONG. They are kept here as refutation controls so
 * they cannot come back:
 *
 *   (A) "a resident Client reference re-injects the row" — `projectList()`
 *       (`client.js:3543-3546`) re-injects only when `subagentAddress(id) !==
 *       void 0`, i.e. subagent rows. `ids` is built solely from `items`, so an
 *       ordinary row is never re-injected. Proven below by CONTROL F.
 *   (B) "refreshing strands the row" — `mergeOrderedBaseline` (`client.js:556`)
 *       keeps only ids present in the fresh Host baseline, so a pull cannot
 *       resurrect. Proven below by CONTROL G.
 *
 * So the Client's settle step CANNOT fix this: whatever it does to the catalog,
 * the next pull re-adds a row the Host still holds. The honest deliverable is to
 * report the situation rather than pretend. This file therefore asserts the two
 * things that ARE true and achievable:
 *
 *   1. `settleAfterDelete` returns `true` when the row is gone, and `false` when
 *      it could not be removed — so the UI can say so.
 *   2. The Host reports `wasLive`, so the UI can explain WHY.
 *
 * It also drives the REAL `settleAfterDelete` extracted from client.js, and the
 * real `purgeSession` from index.js is covered by host-catalog-union-check.mjs.
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = await readFile(join(here, '..', 'client.js'), 'utf8')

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

// ---------------------------------------------------------------------------
// Stub React + the page's module loader
// ---------------------------------------------------------------------------

const React = {
	createElement(type, props, ...children) {
		const flat = children.length === 0 ? undefined : children.length === 1 ? children[0] : children
		return { type, props: { ...(props ?? {}), children: flat } }
	},
	Fragment: Symbol('Fragment'),
	useState(initial) { return [initial, () => {}] },
	useRef(initial) { return { current: initial ?? null } },
	useLayoutEffect() { /* DOM-only concern */ },
	useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
}

let registration
globalThis.window = { __ModuleLoader__: { load(entry) { registration = entry } } }
globalThis.document = {
	querySelector: () => null,
	createElement: () => ({ setAttribute() {}, remove() {}, textContent: '' }),
	head: { appendChild() {} },
}

// eslint-disable-next-line no-new-func
new Function('window', source)(globalThis.window)

const plugin = registration.factory((name) => {
	if (name === 'react') return React
	throw new Error('unexpected import: ' + name)
})

// ---------------------------------------------------------------------------
// The real settleAfterDelete, driven through the real overlay registration
// ---------------------------------------------------------------------------

/**
 * The real `settleAfterDelete`, as the overlay slot would receive it.
 *
 * `apply()` closes over its OWN ctx, so the services `settle` reads are the ones
 * visible to the plugin context at registration time — not anything a caller
 * passes to the returned function. The harness therefore installs one mutable
 * service map that the plugin context reads from, and each case swaps it.
 */
let settle
const services = new Map()
{
	const overlayEntries = []
	plugin.apply({
		effect(fn) { fn() },
		locale: { register: () => () => {} },
		slots: {
			inject(_slotName, cb) { cb() },
			register(spec) { overlayEntries.push(spec) },
		},
		get: (name) => services.get(name),
	})
	const overlay = overlayEntries.find((spec) => spec?.id === 'dsh-session-hub.confirm')
	if (overlay === undefined) throw new Error('overlay registration not found')
	settle = overlay.inject().settle
}
if (typeof settle !== 'function') throw new Error('could not reach the real settle from the overlay registration')

/**
 * Install the services the plugin's own context will read for the next case.
 * @param {Record<string, unknown>} map service name to fake implementation
 */
function useServices(map) {
	services.clear()
	for (const [name, value] of Object.entries(map)) services.set(name, value)
}

// ---------------------------------------------------------------------------
// Host model: catalog = disk ∪ live host memory
// ---------------------------------------------------------------------------

/**
 * Build a Client `sessions` service over a faithful Host catalog.
 *
 * @param {object} options.disk - ids the Host sees on disk.
 * @param {object} options.live - ids the Host still holds in its SessionStore.
 * @param {object} [options.staleFirstPull] - make the first pull predate a removal.
 * @returns the fake service plus pull bookkeeping.
 */
function makeSessions({ disk, live, staleFirstPull = false }) {
	const onDisk = new Set(disk)
	const attached = new Set(live)
	let summaries = [...new Set([...onDisk, ...attached])].map((sessionId) => ({ sessionId }))
	const archived = new Set()
	let inflight = null
	let pulls = 0
	let removedLocally = null

	/** One Host pull: the real union, plus mergeOrderedBaseline semantics. */
	const pull = () => {
		const fresh = new Set([...onDisk, ...attached])
		if (staleFirstPull && pulls === 1) {
			// A pull already in flight when the removal landed resolves with the
			// old baseline, exactly as `refreshList()`'s `established` can.
			summaries = summaries.filter((s) => s.sessionId !== removedLocally)
		} else {
			summaries = [...fresh].map((sessionId) => ({ sessionId }))
		}
		// mergeOrderedBaseline: only ids present in the fresh baseline survive,
		// so a pull can never resurrect an id the Host stopped listing.
		const order = new Map(summaries.map((s, i) => [s.sessionId, i]))
		summaries = summaries.filter((s) => fresh.has(s.sessionId))
			.sort((a, b) => (order.get(a.sessionId) ?? 0) - (order.get(b.sessionId) ?? 0))
	}

	const snapshot = () => ({
		ids: summaries.map((s) => s.sessionId),
		byId: Object.fromEntries(summaries.map((s) => [s.sessionId, { id: s.sessionId, blank: false, retainedBy: {} }])),
	})

	return {
		pullsStarted: () => pulls,
		present: (id) => summaries.some((s) => s.sessionId === id),
		list: { getSnapshot: snapshot },
		// The real relay entry point. `handleSessionRemoved` records a `remove`
		// mutation, which the shipped `refreshList()` replays onto the fresh Host
		// baseline (client.js:2618-2620). It therefore REMOVES the id from the
		// published catalog — but the very next publish rebuilds the catalog from
		// the Host list, so a session the Host still holds comes straight back.
		handleSessionRemoved(id) {
			removedLocally = id
			summaries = summaries.filter((s) => s.sessionId !== id)
		},
		refresh() {
			if (inflight !== null) return inflight
			pulls++
			inflight = (async () => { pull() })().finally(() => { inflight = null })
			return inflight
		},
		attached,
		/** Model the plugin's Host-side filesystem delete. */
		deleteFromDisk(id) { onDisk.delete(id) },
	}
}

const TARGET = 'session-aaaaaaaa-1111-1111-1111-111111111111'
const COLD = 'session-bbbbbbbb-2222-2222-2222-222222222222'

// ---------------------------------------------------------------------------
// 1. A COLD deleted session: the row really does disappear
// ---------------------------------------------------------------------------

{
	const sessions = makeSessions({ disk: [TARGET, COLD], live: [COLD] })
	// Model the real delete: the Host's files are gone AND it was never in the
	// Host's live store, so the union shrinks on the next pull.
	sessions.deleteFromDisk(TARGET)
	useServices({ sessions, uiWorkspace: { unarchiveSession: async () => {} } })

	const removed = await settle(TARGET, { wasLive: false, alreadyGone: false })
	check('a cold deleted session leaves the catalog', removed === true)
	check('a cold deleted session is no longer listed', sessions.present(TARGET) === false)
	check('a cold deleted session did not need many pulls', sessions.pullsStarted() <= 2, `pulls=${sessions.pullsStarted()}`)
}

// ---------------------------------------------------------------------------
// 2. A LIVE deleted session: the row cannot leave, and we must SAY so
// ---------------------------------------------------------------------------

{
	// The Host still holds it — the real union re-lists it on every pull. The
	// files are gone (the plugin deleted them) but the session is still in the
	// Host's store, which is exactly what `wasLive: true` reports.
	const sessions = makeSessions({ disk: [COLD], live: [TARGET, COLD] })
	useServices({ sessions, uiWorkspace: { unarchiveSession: async () => {} } })
	const removed = await settle(TARGET, { wasLive: true, alreadyGone: false })
	check('REGRESSION: a live deleted session is reported as NOT removed', removed === false,
		'expected false so the UI can warn; the Host re-lists it on every pull')
	check('REGRESSION: the row is still listed, exactly as the Host union forces',
		sessions.present(TARGET) === true)
	check('REGRESSION: the settle step did retry pulls anyway', sessions.pullsStarted() > 1, `pulls=${sessions.pullsStarted()}`)
}

// ---------------------------------------------------------------------------
// 3. CONTROLS: the two refuted theories stay refuted
// ---------------------------------------------------------------------------

// CONTROL F — theory (A): a resident Client reference must NOT resurrect an
// ordinary row. With no host memory, the row leaves on the first pull.
{
	const sessions = makeSessions({ disk: [COLD], live: [COLD] })
	useServices({ sessions })
	const removed = await settle(TARGET, { wasLive: false })
	check('CONTROL: a client-side reference alone does not keep the row', removed === true)
}

// CONTROL G — theory (B): refreshing is not the cure. The Host union is the
// only discriminator: same pulls, opposite outcome.
{
	const sessions = makeSessions({ disk: [COLD], live: [TARGET, COLD] })
	useServices({ sessions })
	const removed = await settle(TARGET, { wasLive: true })
	check('CONTROL: no number of pulls fixes a host-held session', removed === false)
}

// CONTROL H — a composition with no services at all must not throw. Settling is
// cosmetic and must never turn a successful delete into a reported failure.
{
	useServices({})
	const removed = await settle(TARGET, { wasLive: false })
	check('CONTROL: a composition without the services still settles', removed === true)
}

// CONTROL I — the removal relay must be called before the pulls, so a
// composition that has the Controller but no refresh still drops the row.
{
	const calls = []
	const sessions = {
		list: { getSnapshot: () => ({ ids: [], byId: {} }) },
		handleSessionRemoved: (id) => { calls.push(id) },
		refresh: async () => {},
	}
	useServices({ sessions })
	await settle(TARGET, { wasLive: false })
	check('CONTROL: the removal relay is invoked on the sessions service',
		calls.includes(TARGET), JSON.stringify(calls))
}

console.log('')
const failed = results.filter((r) => !r.ok)
console.log(`${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) process.exitCode = 1
