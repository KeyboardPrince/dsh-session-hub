// Verify the exact service surface the client half relies on at runtime.
// Reads the shipped sources that define them, and reports the resolved shapes.
import { readFileSync } from 'node:fs'

const results = []
const check = (name, ok, detail = '') => {
	results.push({ name, ok, detail })
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

// 1. `sessions` on the CLIENT has list.getSnapshot().byId[..].retainedBy and refresh().
const serviceSrc = readFileSync('C:/Users/Administrator/AppData/Local/Temp/dshpkgs/dsh-api-session-controller/lib/types/client/sessions/service.js', 'utf8')
check('client `sessions` exposes refresh()', /^\s{4}refresh\(\)\s*\{/m.test(serviceSrc))
check('client `sessions` publishes rows with retainedBy', /row\.retainedBy !== retainedBy/.test(serviceSrc))
check('list snapshot carries byId', /byId: \{\}/.test(serviceSrc))

// 2. The shipped ui-workspace detects the on-screen session exactly this way.
const wsSrc = readFileSync('C:/Users/Administrator/AppData/Local/Temp/pkg-uiworkspace/lib/client.js', 'utf8')
check('shipped ui-workspace uses the same byId/retainedBy.mainView probe',
	/ctx\.sessions\.list\.getSnapshot\(\)\.byId\)\.find\(\(row\) => \(row\.retainedBy\.mainView \?\? 0\) > 0\)/.test(wsSrc))

/** The Session Controller's client half: the `sessions` service and refreshList. */
const sessionCtrlSrc = readFileSync('C:/Users/Administrator/AppData/Local/Temp/dshpkgs/dsh-api-session-controller/lib/client.js', 'utf8')

// 3. `uiWorkspace` is the service name exposing the navigation actions.
//    It is provided by `Service`'s constructor (`super(ctx, "uiWorkspace")`),
//    which is how Cordis registers a service name. The shipped bundle is
//    tab-indented, so match on content rather than leading whitespace.
check('client `uiWorkspace` service is provided',
	/super\(ctx,\s*"uiWorkspace"\)/.test(wsSrc) && /startSession\(workspaceId\)\s*\{/.test(wsSrc))

// 3b. `startSession` is the New Session action and CREATES a Session:
//     startSession -> openWorkspace -> connectWorkspace -> reuseOrCreateBlank
//     -> sessions.create(). It must never be used to leave a deleted Session's
//     view, or deleting one row leaves a fresh blank Session behind.
const hosted = readFileSync('C:/Users/Administrator/Desktop/plugin/dsh-purge/index.js', 'utf8')
const client = readFileSync('C:/Users/Administrator/Desktop/plugin/dsh-purge/client.js', 'utf8')
check('`startSession` is the New Session flow (creates a Session)',
	/startSession\(workspaceId\)\s*\{[\s\S]{0,600}?this\.openWorkspace\(target\)/.test(wsSrc)
	&& /reuseOrCreateBlank\(workspace\)\s*\{[\s\S]{0,600}?this\.sessions\.create\(/.test(wsSrc))
check('the plugin never calls startSession',
	// Match a real call: `get('uiWorkspace')` followed by `.startSession(`.
	// The identifier alone appears in the comment explaining why it is banned.
	!/get\(['"]uiWorkspace['"]\)[\s\S]{0,80}?\.startSession\s*[?(]/.test(client))

// 3c. `openSession(target)` is the non-creating navigation the plugin uses.
check('`openSession` is the non-creating navigation action',
	/openSession\(target\)\s*\{\s*this\.replaceMain\(/.test(wsSrc)
	&& /ctx\.get\('uiWorkspace'\)\?\.openSession\?\.\(/.test(client))

// 3d. The archive set the plugin filters replacements by lives on `workspaces`,
//     not on the sessions catalog.
check('the archive set is read from the workspaces service',
	/archivedSessionIds = \[\]/.test(readFileSync('C:/Users/Administrator/AppData/Local/Temp/dshpkgs/dsh-api-workspace-controller/lib/types/client/model.js', 'utf8'))
	&& /ctx\.get\('workspaces'\)\?\.list\?\.getSnapshot\?\.\(\)\?\.archivedSessionIds/.test(client))

// 3e. `refreshList()` is single-flight, which is why one refresh cannot drop a
//     row when a pull was already running: the settle must re-pull.
check('sessions.refresh() is single-flight (settle must re-pull)',
	/refreshList\(\)\s*\{\s*if \(this\.listInflight !== null\) return this\.listInflight/.test(sessionCtrlSrc))

// 3f. Deleting an archived row must release the archive membership, or the row
//     survives as a ghost whose files are already gone.
check('the plugin releases the archive membership on delete',
	/ctx\.get\('uiWorkspace'\)\?\.unarchiveSession\?\.\(sessionId\)/.test(client))

// 4. The host route contract the client posts to.
const routePath = /const DELETE_ROUTE = '([^']+)'/.exec(hosted)[1]
const clientPath = /const DELETE_ROUTE = '([^']+)'/.exec(client)[1]
check('host route is under /api', routePath.startsWith('/api/'), routePath)
check('client uses the document-relative form of the same path',
	clientPath === routePath.slice(1), `client='${clientPath}' host='${routePath}'`)

// 5. The client reads each optional service through ctx.get, so a composition
//    without them still deletes rather than throwing. `ctx.get(name)` is the
//    Cordis Context accessor (cordis lib/index.js `get(name, strict = true)`).
check('client fetches optional services defensively',
	/ctx\.get\('sessions'\)/.test(client) && /ctx\.get\('uiWorkspace'\)/.test(client))
check('client wraps the settle step so a failure cannot fail the deletion',
	/try \{[\s\S]{0,400}settleAfterDelete|const settleAfterDelete[\s\S]{0,600}catch/.test(client) === true
	|| /console\.warn\('dsh-purge: post-delete refresh failed'/.test(client))

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
	console.log('FAILURES:\n' + failed.map((f) => '  - ' + f.name + ' ' + f.detail).join('\n'))
	process.exitCode = 1
}
