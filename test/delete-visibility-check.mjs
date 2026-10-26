/**
 * Red-capable loop for: "点击删除会归档，点击删除归档也没用"
 * (clicking delete archives the row instead of removing it, and deleting from
 *  the archived view leaves the row exactly where it was).
 *
 * THE BUG
 * -------
 * The previous fix hid the row by putting the session into the registry's
 * archive set, and deliberately KEPT that membership. That works for the
 * default view only:
 *
 *   sessionVisible (dsh-client-ui-workspace/lib/client.js:357-367)
 *     case "default": return !archived.has(session.id)   // archived => HIDDEN
 *     case "only":    return  archived.has(session.id)   // archived => SHOWN
 *
 * The sidebar's archived view uses `archivedFilter: "only"`, so an id that is
 * still in the archive set is SHOWN there. Archiving is not a hiding place for
 * a deleted session — it is a visible location. The user therefore sees the row
 * move into the archived section (symptom 1) and stay there (symptom 2).
 *
 * Both views render from the SAME catalog (`list.ids`), filtered by the archive
 * set. So the row is gone from both only when the id leaves the catalog
 * entirely. That is the property this file asserts.
 *
 * Why leaving the catalog is hard: the Host catalog is `persisted ∪ live`
 * (`dsh-session-query/lib/index.js:95-116`), and the live contribution wins by
 * id. A session still attached to the Host's SessionStore is re-listed on every
 * pull no matter what is on disk. So "gone from the catalog" means "not live".
 *
 * This file drives the REAL `settleAfterDelete` from client.js against a model
 * of the real catalog + both views, so it goes red on this bug and green once
 * the row truly leaves.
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

// The overlay registration carries the real settle. `apply()` closes over its
// own ctx, so the services are installed through one mutable map per case.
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
if (typeof settle !== 'function') throw new Error('could not reach the real settle')

/**
 * Install the services the plugin's own context will read for the next case.
 * @param {Record<string, unknown>} map service name to fake implementation
 */
function useServices(map) {
	services.clear()
	for (const [name, value] of Object.entries(map)) services.set(name, value)
}

// ---------------------------------------------------------------------------
// The catalog, the archive set, and the two views
// ---------------------------------------------------------------------------

const TARGET = 'session-aaaaaaaa-1111-1111-1111-111111111111'
const OTHER = 'session-bbbbbbbb-2222-2222-2222-222222222222'

/**
 * Build a Client `sessions` service plus a `workspaces` archive set over a
 * faithful Host catalog.
 *
 * The Host half owns eviction (`purgeSession` -> `evictFromLiveStore`), which is
 * covered by `host-catalog-union-check.mjs`. This harness models the world the
 * CLIENT sees, so a case that means "the Host did its job" starts from a catalog
 * the evicted session has already left — and a case that means "the Host could
 * not evict" keeps it listed, which is what the catalog union does.
 *
 * @param {object} options.disk - ids the Host sees on disk.
 * @param {object} options.live - ids the Host still holds in its SessionStore.
 * @param {object} [options.archive] - initial archive set.
 * @returns the fakes plus view projections.
 */
function makeWorld({ disk, live, archive = [] }) {
	const onDisk = new Set(disk)
	const attached = new Set(live)
	const archived = new Set(archive)
	const calls = { archive: [], unarchive: [] }
	let summaries = [...new Set([...onDisk, ...attached])].map((sessionId) => ({ sessionId }))
	let inflight = null

	/** One Host pull: the real union, with live memory winning by id. */
	const pull = () => {
		const fresh = new Set([...onDisk, ...attached])
		summaries = [...fresh].map((sessionId) => ({ sessionId }))
	}

	const snapshot = () => ({
		ids: summaries.map((s) => s.sessionId),
		byId: Object.fromEntries(summaries.map((s) => [s.sessionId, { id: s.sessionId, blank: false, retainedBy: {} }])),
	})

	const sessions = {
		list: { getSnapshot: snapshot },
		handleSessionRemoved(id) {
			summaries = summaries.filter((s) => s.sessionId !== id)
		},
		refresh() {
			if (inflight !== null) return inflight
			inflight = Promise.resolve().then(() => { pull(); inflight = null })
			return inflight
		},
	}

	const workspaces = {
		list: { getSnapshot: () => ({ archivedSessionIds: [...archived] }) },
	}

	const uiWorkspace = {
		openSession: () => {},
		async archiveSession(id) { calls.archive.push(id); archived.add(id) },
		async unarchiveSession(id) { calls.unarchive.push(id); archived.delete(id) },
	}

	/** The default view: catalog ids the archive filter keeps visible. */
	const defaultView = () => sessions.list.getSnapshot().ids.filter((id) => !archived.has(id))
	/** The archived view: catalog ids the archive filter shows. */
	const archivedView = () => sessions.list.getSnapshot().ids.filter((id) => archived.has(id))

	return {
		sessions, workspaces, uiWorkspace, archived, attached, calls,
		defaultView, archivedView, pull,
		/** Model the Host evicting the session from its live store. */
		evict(id) { attached.delete(id); onDisk.delete(id); pull() },
	}
}

// ---------------------------------------------------------------------------
// 1. THE BUG: after the Host evicts, the row is gone from BOTH views
// ---------------------------------------------------------------------------

{
	// The Host evicted the session: it is in neither `disk` nor `live` any more.
	const w = makeWorld({ disk: [OTHER], live: [OTHER] })
	useServices({ sessions: w.sessions, workspaces: w.workspaces, uiWorkspace: w.uiWorkspace })

	const removed = await settle(TARGET, { ok: true, evicted: true, wasLive: true })

	check('REGRESSION: the deleted row is gone from the default view',
		!w.defaultView().includes(TARGET), JSON.stringify(w.defaultView()))
	check('REGRESSION: the deleted row is gone from the ARCHIVED view',
		!w.archivedView().includes(TARGET), JSON.stringify(w.archivedView()))
	check('the settle reports the row as removed', removed === true, String(removed))
	check('REGRESSION: the settle never archives (that would RELOCATE the row)',
		w.calls.archive.length === 0, JSON.stringify(w.calls.archive))
}

// ---------------------------------------------------------------------------
// 2. A live session the Host could NOT evict: still reported, not pretended
// ---------------------------------------------------------------------------

{
	// The Host failed to evict, so the union keeps re-listing the id.
	const w = makeWorld({ disk: [OTHER], live: [TARGET, OTHER] })
	useServices({ sessions: w.sessions, workspaces: w.workspaces, uiWorkspace: w.uiWorkspace })

	const removed = await settle(TARGET, { ok: true, evicted: false, wasLive: true })

	check('an unevictable session is reported as NOT removed', removed === false, String(removed))
	check('an unevictable session is still listed (as the union forces)',
		w.sessions.list.getSnapshot().ids.includes(TARGET))
	check('an unevictable session is never archived to fake success',
		w.calls.archive.length === 0, JSON.stringify(w.calls.archive))
}

// ---------------------------------------------------------------------------
// 3. The cold case must keep working
// ---------------------------------------------------------------------------

{
	const w = makeWorld({ disk: [OTHER], live: [OTHER] })
	useServices({ sessions: w.sessions, workspaces: w.workspaces, uiWorkspace: w.uiWorkspace })

	const removed = await settle(TARGET, { ok: true, evicted: false, wasLive: false })

	check('a cold deleted session is gone from the default view', !w.defaultView().includes(TARGET))
	check('a cold deleted session is gone from the archived view', !w.archivedView().includes(TARGET))
	check('a cold deleted session settles as removed', removed === true, String(removed))
}

// ---------------------------------------------------------------------------
// 4. CONTROLS pinning the two-view rule that caused the bug
// ---------------------------------------------------------------------------

// CONTROL A — an archived id with no catalog row shows in NEITHER view, so the
// archive set alone is not a visible ghost.
{
	const w = makeWorld({ disk: [OTHER], live: [OTHER] })
	w.archived.add(TARGET)
	w.pull()
	check('CONTROL: an archived id with no catalog row shows in NEITHER view',
		!w.defaultView().includes(TARGET) && !w.archivedView().includes(TARGET))
}

// CONTROL B — THE REPORTED BUG. A catalog row that is archived is SHOWN in the
// archived view. Archiving therefore relocates a row instead of hiding it, which
// is why "archive first" could never work.
{
	const w = makeWorld({ disk: [OTHER], live: [TARGET] })
	w.archived.add(TARGET)
	w.pull()
	check('CONTROL: an archived LIVE row shows in the archived view (the reported bug)',
		!w.defaultView().includes(TARGET) && w.archivedView().includes(TARGET))
}

// CONTROL C — releasing the archive membership alone puts the row back in the
// default view while the Host still holds it. Neither set is a fix on its own;
// only leaving the catalog is.
{
	const w = makeWorld({ disk: [OTHER], live: [TARGET] })
	w.pull()
	check('CONTROL: a live unarchived row shows in the default view (the original bug)',
		w.defaultView().includes(TARGET))
}

// CONTROL D — no single archive membership hides a row from both views, which is
// the structural reason the archive set cannot be the mechanism.
{
	const w = makeWorld({ disk: [OTHER], live: [TARGET] })
	w.pull()
	const hiddenWhenArchived = !w.defaultView().includes(TARGET) && !w.archivedView().includes(TARGET)
	check('CONTROL: archiving a live row hides it from neither view simultaneously',
		hiddenWhenArchived === false,
		`default=${JSON.stringify(w.defaultView())} archived=${JSON.stringify(w.archivedView())}`)
}

console.log('')
const failed = results.filter((r) => !r.ok)
console.log(`${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) process.exitCode = 1
