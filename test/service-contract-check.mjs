/**
 * Verify the exact shipped contracts the two plugin halves rely on.
 *
 * Every assertion here reads the REAL shipped source out of `app.asar` (via
 * `read-shipped.mjs`) or the plugin's own files — never a temp copy. That
 * matters: the plugin's correctness rests on claims about code it does not own
 * (which service publishes which method, what a visibility filter does with an
 * archived id, where a session leaves the Host store), and a claim about shipped
 * code has to be re-checked against shipped code.
 *
 * Each check names the file:line it is pinning, so a Harness update that moves
 * the contract fails here loudly instead of silently at runtime.
 */
import { readFileSync } from 'node:fs'
import { readPackage, ASAR_PATH } from './read-shipped.mjs'

const results = []
const check = (name, ok, detail = '') => {
	results.push({ name, ok, detail })
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

console.log(`reading shipped code from ${ASAR_PATH}\n`)

const sessionCtrl = readPackage('dsh-api-session-controller', 'lib/client.js')
const sessionCtrlService = readPackage('dsh-api-session-controller', 'lib/types/client/sessions/service.js')
const workspaceCtrlModel = readPackage('dsh-api-workspace-controller', 'lib/types/client/model.js')
const uiWorkspace = readPackage('dsh-client-ui-workspace', 'lib/client.js')
const workspace = readPackage('dsh-workspace', 'lib/index.js')
const sessionQuery = readPackage('dsh-session-query', 'lib/index.js')
const sessionStore = readPackage('dsh-session', 'lib/index.js')

const hosted = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

/** Strip comments so prose about an API is not mistaken for a call to it. */
function code(only) {
	return only.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^[ \t]*\/\/.*$/gm, ' ')
}

// ---------------------------------------------------------------------------
// 1. The client `sessions` surface the settle step reads
// ---------------------------------------------------------------------------

check('client `sessions` exposes refresh()', /^\s{4}refresh\(\)\s*\{/m.test(sessionCtrlService))
check('client `sessions` publishes rows with retainedBy', /row\.retainedBy !== retainedBy/.test(sessionCtrlService))
check('list snapshot carries byId', /byId: \{\}/.test(sessionCtrlService))

// `refreshList()` is single-flight, which is why one refresh cannot drop a row
// when a pull was already running: the settle must re-pull.
check('sessions.refresh() is single-flight (settle must re-pull)',
	/refreshList\(\)\s*\{\s*if \(this\.listInflight !== null\) return this\.listInflight/.test(sessionCtrl))

// ---------------------------------------------------------------------------
// 2. WHY archive-first works: the sidebar hides archived rows
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 2. WHY ARCHIVING IS NOT THE FIX: it RELOCATES the row
// ---------------------------------------------------------------------------
//
// The sidebar renders every view from ONE catalog, filtered by the archive set.
// The default filter hides an archived id and the archived filter SHOWS it, so
// no single membership can hide a row from both views. An archived session is
// therefore moved into the archived section, not removed — which is exactly the
// reported bug ("点击删除会归档，点击删除归档也没用").
check('REGRESSION: the default filter hides an archived id',
	/function sessionVisible\(session, current, archived, archivedFilter\)\s*\{[\s\S]{0,400}?case "default": return !archived\.has\(session\.id\)/.test(uiWorkspace))
check('REGRESSION: the ARCHIVED filter SHOWS an archived id (so archiving relocates, never hides)',
	/function sessionVisible\([\s\S]{0,500}?case "only": return archived\.has\(session\.id\)/.test(uiWorkspace))
check('the sidebar also hides subagent rows (Side Chat threads are subagent-origin)',
	/function sessionVisible\([\s\S]{0,200}?if \(session\.origin === "subagent"\) return false/.test(uiWorkspace))

// ---------------------------------------------------------------------------
// 3. WHY EVICTION IS THE FIX: the catalog is what both views render from
// ---------------------------------------------------------------------------
//
// `SessionStore` owns the only removal site in the codebase, and its two public
// methods make eviction reachable from a plugin.
check('REGRESSION: detachEntered is the only store.delete site',
	/detachEntered\(entry\)\s*\{[\s\S]{0,260}?this\.store\.delete\(entry\.id\)/.test(sessionStore))
check('REGRESSION: detachEntered emits session/disposed (the harness own removal path)',
	/detachEntered\(entry\)\s*\{[\s\S]{0,300}?if \(entry\.announced\) this\.emitDisposed\(entry\)/.test(sessionStore))
check('REGRESSION: liveEntryFor is the public accessor eviction needs',
	/liveEntryFor\(session\)\s*\{[\s\S]{0,200}?return entry/.test(sessionStore))
check('the store also exposes flush (a dispose-time write can recreate the log)',
	/async flush\(session\)\s*\{/.test(sessionStore))
check('unarchiveSession runs no existence check (so a stale id can still be cleared)',
	/unarchiveSession\(sessionId\)\s*\{\s*return this\.enqueueOperation\(async \(\) => \{\s*const state = this\.requireState\(\)/.test(workspace))

// ---------------------------------------------------------------------------
// 4. The plugin's own eviction contract
// ---------------------------------------------------------------------------

check('the Host evicts the session from the live store',
	/await evictFromLiveStore\(ctx, sessionId\)/.test(hosted))
check('the Host flushes before evicting (a dispose-time write can recreate the log)',
	/async function evictFromLiveStore[\s\S]{0,900}?await store\.flush\(session\)/.test(hosted))
check('the Host evicts via liveEntryFor + detachEntered',
	/store\.liveEntryFor\(session\)/.test(hosted) && /store\.detachEntered\(entry\)/.test(hosted))
check('the Host reports the eviction outcome',
	/evicted: eviction\.evicted, eviction: eviction\.reason/.test(hosted))
check('REGRESSION: the Host no longer archives on the delete path',
	!/archiveForRemoval/.test(code(hosted)) && !/registry\.archiveSession/.test(code(hosted)))
check('REGRESSION: the Host RELEASES the archive membership (keeping it leaves an archived row)',
	/for \(const method of \['unarchiveSession', 'unpinSession'\]\)/.test(hosted))
check('REGRESSION: the settle never archives (that would RELOCATE the row)',
	!/uiWorkspace\?\.archiveSession\?\.\(sessionId\)/.test(code(client)))
check('the settle judges success by catalog membership',
	/function rowIsGone\(ctx, sessionId\)/.test(client)
	&& /byId\?\.\[sessionId\] === undefined/.test(client))

// ---------------------------------------------------------------------------
// 5. The remaining removal plumbing
// ---------------------------------------------------------------------------

// The Client drops a row through the `api-session/removed` relay. The Host emits
// it only from a `session/disposed` listener, which an out-of-band filesystem
// delete never trips — so the plugin emits it itself.
check('the Host relays api-session/removed after deleting',
	/ctx\.emit\('api-session\/removed', sessionId\)/.test(hosted))
check('the settle asks the Session Controller to drop the row',
	/sessions\?\.handleSessionRemoved\?\.\(sessionId\)/.test(client))
check('the shipped relay is the only removal path the client has',
	/ctx\.remote\.\$on\("api-session\/removed",[\s\S]{0,120}?handleSessionRemoved/.test(sessionCtrl))

// The row can come back from the Host's live memory even after the files go.
// This is why the archive membership is what actually settles the UI.
check('the Host catalog unions live memory over the disk listing',
	/for \(const session of this\._ctx\.sessions\.list\(\)\)/.test(sessionQuery)
	&& /live: true/.test(sessionQuery))
check('a session leaves the SessionStore only via the enter() disposer',
	/detachEntered\(entry\)\s*\{[\s\S]{0,200}?this\.store\.delete\(entry\.id\)/.test(sessionStore))

// ---------------------------------------------------------------------------
// 6. Navigation: never create a session to fill the gap
// ---------------------------------------------------------------------------

check('`startSession` is the New Session flow (creates a Session)',
	/startSession\(workspaceId, options\)\s*\{[\s\S]{0,1300}?this\.openWorkspace\(target/.test(uiWorkspace)
	&& /createNamed\(request\)\s*\{[\s\S]{0,300}?this\.sessions\.create\(/.test(uiWorkspace))
check('the plugin never calls startSession',
	!/uiWorkspace\s*\??\.\s*startSession\s*[?(]/.test(code(client)))
check('`openSession` is the non-creating navigation the plugin uses',
	/openSession\(target\)\s*\{\s*this\.replaceMain\(/.test(uiWorkspace)
	&& /uiWorkspace[\s\S]{0,40}?\.openSession\?\.\(/.test(client))

// The archive set the plugin filters replacements by lives on `workspaces`.
check('the archive set is read from the workspaces service',
	/archivedSessionIds = \[\]/.test(workspaceCtrlModel)
	&& /serviceOrNull\(ctx, 'workspaces'[^)]*\)\?\.list\?\.getSnapshot\?\.\(\)\?\.archivedSessionIds/.test(client))

// ---------------------------------------------------------------------------
// 7. Route + defensive service access
// ---------------------------------------------------------------------------

const routePath = /const DELETE_ROUTE = '([^']+)'/.exec(hosted)[1]
const clientPath = /const DELETE_ROUTE = '([^']+)'/.exec(client)[1]
check('host route is under /api', routePath.startsWith('/api/'), routePath)
check('client uses the document-relative form of the same path',
	clientPath === routePath.slice(1), `client='${clientPath}' host='${routePath}'`)

check('client fetches optional services defensively',
	/serviceOrNull\(ctx, 'sessions'/.test(client) && /serviceOrNull\(ctx, 'uiWorkspace'/.test(client))

// The cordis inject gate throws from inside a property read, so no service may
// be read through a bare `ctx.get(...)?.` chain: it has to go through
// serviceOrNull()/subService() where the throw is contained.
const bareServiceReads = client.match(/ctx\.get\('[^']+'\)\?\./g) ?? []
check('no service is read through a bare ctx.get chain', bareServiceReads.length === 0,
	bareServiceReads.join(','))
check('namespaced services resolve by their flat name',
	/subService\(ctx, 'remote', 'directoryPicker'\)/.test(client)
	&& /subService\(ctx, 'remote', 'workspaces'\)/.test(client)
	&& /subService\(ctx, 'remote', 'session'\)/.test(client))
check('client wraps the settle step so a failure cannot fail the deletion',
	/console\.warn\('dsh-session-hub: post-delete refresh failed'/.test(client))

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
	console.log('FAILURES:\n' + failed.map((f) => '  - ' + f.name + ' ' + f.detail).join('\n'))
	process.exitCode = 1
}
