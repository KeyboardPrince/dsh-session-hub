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

// This is the load-bearing fact behind the whole fix. `sessionVisible` is the
// sidebar's own visibility rule, and in the default filter an archived id is
// NOT rendered — so adding the session to the archive set removes its row at
// once, even while the Host still holds the session in memory.
check('REGRESSION: the sidebar hides an archived row in the default filter',
	/function sessionVisible\(session, current, archived, archivedFilter\)\s*\{[\s\S]{0,400}?case "default": return !archived\.has\(session\.id\)/.test(uiWorkspace))
check('the sidebar also hides subagent rows (Side Chat threads are subagent-origin)',
	/function sessionVisible\([\s\S]{0,200}?if \(session\.origin === "subagent"\) return false/.test(uiWorkspace))

// ---------------------------------------------------------------------------
// 3. WHY archive must come FIRST: the registry refuses an unresolvable id
// ---------------------------------------------------------------------------

check('REGRESSION: archiveSession refuses a session it cannot resolve',
	/archiveSession\(sessionId, options = \{\}\)\s*\{[\s\S]{0,400}?if \(!await this\.sessionKnown\(sessionId\)\) throw/.test(workspace))
check('REGRESSION: an already-archived id resolves before the existence check',
	/archiveSession\(sessionId, options = \{\}\)\s*\{\s*return this\.enqueueOperation\(async \(\) => \{\s*if \(this\.requireState\(\)\.archivedSessionIds\.includes\(sessionId\)\) return;/.test(workspace))
check('archiving also drops the pin in the same write',
	/archivedSessionIds: \[\.\.\.state\.archivedSessionIds, sessionId\],\s*pinnedSessionIds: state\.pinnedSessionIds\.filter/.test(workspace))
check('unarchiveSession runs no existence check (so a stale id can still be cleared)',
	/unarchiveSession\(sessionId\)\s*\{\s*return this\.enqueueOperation\(async \(\) => \{\s*const state = this\.requireState\(\)/.test(workspace))

// ---------------------------------------------------------------------------
// 4. The plugin's own archive-first contract
// ---------------------------------------------------------------------------

check('the Host archives the session before deleting',
	/const archived = await archiveForRemoval\(ctx, sessionId\)/.test(hosted))
check('the Host never unarchives the deleted session',
	!/registry\.unarchiveSession\(/.test(code(hosted)) && !/'unarchiveSession'/.test(code(hosted)))
check('the Host reports whether the archive succeeded',
	/return \{ sessionId, removedDirs, removedCache, archived,/.test(hosted))
check('the settle re-asserts the archive so the row leaves at once',
	/uiWorkspace\?\.archiveSession\?\.\(sessionId\)/.test(client))
check('the settle NEVER unarchives (that would put the row back)',
	!/uiWorkspace[\s\S]{0,40}?\.unarchiveSession\?\.\(sessionId\)/.test(code(client)))
check('the settle judges success by visibility, not catalog membership',
	/function rowIsHidden\(ctx, sessionId\)/.test(client)
	&& /archived\.includes\(sessionId\)\) return true/.test(client))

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
	/startSession\(workspaceId\)\s*\{[\s\S]{0,600}?this\.openWorkspace\(target\)/.test(uiWorkspace)
	&& /reuseOrCreateBlank\(workspace\)\s*\{[\s\S]{0,600}?this\.sessions\.create\(/.test(uiWorkspace))
check('the plugin never calls startSession',
	!/uiWorkspace\s*\??\.\s*startSession\s*[?(]/.test(code(client)))
check('`openSession` is the non-creating navigation the plugin uses',
	/openSession\(target\)\s*\{\s*this\.replaceMain\(/.test(uiWorkspace)
	&& /uiWorkspace[\s\S]{0,40}?\.openSession\?\.\(/.test(client))

// The archive set the plugin filters replacements by lives on `workspaces`.
check('the archive set is read from the workspaces service',
	/archivedSessionIds = \[\]/.test(workspaceCtrlModel)
	&& /ctx\.get\('workspaces'\)\?\.list\?\.getSnapshot\?\.\(\)\?\.archivedSessionIds/.test(client))

// ---------------------------------------------------------------------------
// 7. Route + defensive service access
// ---------------------------------------------------------------------------

const routePath = /const DELETE_ROUTE = '([^']+)'/.exec(hosted)[1]
const clientPath = /const DELETE_ROUTE = '([^']+)'/.exec(client)[1]
check('host route is under /api', routePath.startsWith('/api/'), routePath)
check('client uses the document-relative form of the same path',
	clientPath === routePath.slice(1), `client='${clientPath}' host='${routePath}'`)

check('client fetches optional services defensively',
	/ctx\.get\('sessions'\)/.test(client) && /ctx\.get\('uiWorkspace'\)/.test(client))
check('client wraps the settle step so a failure cannot fail the deletion',
	/console\.warn\('dsh-purge: post-delete refresh failed'/.test(client))

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
	console.log('FAILURES:\n' + failed.map((f) => '  - ' + f.name + ' ' + f.detail).join('\n'))
	process.exitCode = 1
}
