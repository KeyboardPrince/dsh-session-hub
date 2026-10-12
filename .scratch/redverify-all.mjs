// One canonical red-verification pass: every deliberate defect, each injected
// alone, with the suite score before and after. The README table is generated
// from this run, so the numbers are measured rather than remembered.
//
// Anchors are matched with `String.replace` (first occurrence only). Where an
// anchor text appears at two call sites the FIRST one is the intended target and
// is noted in the mutation's `what`; `.scratch/check-anchors.mjs` reports the
// hit count so a silently-stale anchor cannot masquerade as a passing check.
import { execFileSync } from 'node:child_process'
import { copyFileSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const NODE = process.execPath
const BACKUP = '.scratch/redverify-all.bak.js'
const T = '\t'

/** Run one suite; return its "N/M passed" line, or a FAIL count if it crashed. */
function runSuite(file) {
	let out = ''
	try {
		out = execFileSync(NODE, [file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
	} catch (error) {
		out = String(error.stdout ?? '') + String(error.stderr ?? '')
	}
	const m = out.match(/(\d+)\/(\d+) passed/)
	if (m !== null) return `${m[1]}/${m[2]}`
	return `CRASH(fails=${(out.match(/^FAIL/gm) ?? []).length})`
}

const HOST = 'test/host-selftest.mjs'
const UNION = 'test/host-catalog-union-check.mjs'
const CLIENT = 'test/client-selftest.mjs'
const VIS = 'test/delete-visibility-check.mjs'
const SETTLE = 'test/settle-check.mjs'
const E2E = 'test/e2e-real-home.mjs'
const PATHCHECK = 'test/path-resolution-check.mjs'

export const MUTATIONS = [
	// --- Host: eviction and ordering -----------------------------------------
	{ what: '不驱逐活会话（只删文件）', file: 'index.js',
		from: "if (typeof store.liveEntryFor !== 'function' || typeof store.detachEntered !== 'function') {",
		to: 'if (true) {', suites: [UNION, HOST] },
	{ what: '把驱逐挪到移走文件之后（顺序反了）', file: 'index.js',
		from: `${T}const eviction = await evictFromLiveStore(ctx, sessionId)`,
		to: `${T}const eviction = { evicted: true, flushed: true, reason: "detached" }`, suites: [UNION, HOST] },
	{ what: '保留归档成员资格（把归档当隐藏手段）', file: 'index.js',
		from: `${T}for (const method of ['unarchiveSession', 'unpinSession']) {`,
		to: `${T}for (const method of ['unpinSession']) {`, suites: [HOST, UNION] },
	{ what: 'isLive 只查 agents', file: 'index.js',
		from: `${T}${T}if (ctx.get('sessions')?.get?.(sessionId) !== undefined) return true`,
		to: `${T}${T}if (false) return true`, suites: [UNION, HOST] },

	// --- Host: guards --------------------------------------------------------
	{ what: '去掉 subagent 拒绝（路由可直接删子会话）', file: 'index.js',
		from: `${T}if (header?.origin !== 'subagent') return`,
		to: `${T}return`, suites: [HOST] },
	{ what: '去掉回收站条目路径栅栏（路径穿越）', file: 'index.js',
		from: `${T}const entryDir = join(root, entryId)\n${T}if (!entryDir.startsWith(root + '/') && !entryDir.startsWith(root + '\\\\')) {\n${T}${T}throw badRequest('回收站记录路径不合法。')\n${T}}\n${T}return entryDir`,
		to: `${T}return join(root, entryId)`, suites: [HOST] },

	// --- Host: cascade -------------------------------------------------------
	{ what: '不级联清理子代理子会话', file: 'index.js',
		from: 'const children = await findSubagentDescendants(ctx, sessionId)',
		to: 'const children = []', suites: [HOST] },
	// The same three lines appear in `listSessionsForUi`; the anchor therefore
	// carries the comment that follows only the cascade's copy.
	{ what: '只查 listDescendants（看不见孤儿）', file: 'index.js',
		from: `if (Array.isArray(listed)) snapshots = listed\n${T}} catch {\n${T}${T}snapshots = []\n${T}}\n\n${T}// Breadth-first`,
		to: `if (false) snapshots = listed\n${T}} catch {\n${T}${T}snapshots = []\n${T}}\n\n${T}// Breadth-first`, suites: [HOST] },

	// --- Host: trash placement and restore -----------------------------------
	{ what: '回收站放进 sessions/ 之内', file: 'index.js',
		from: `${T}return join(dshHome(), TRASH_DIR_NAME)`,
		to: `${T}return join(sessionRoot(), TRASH_DIR_NAME)`, suites: [HOST, E2E, PATHCHECK] },
	{ what: '恢复时重新推导 project key（不用 manifest 原路径）', file: 'index.js',
		from: `${T}const movedBack = await movePath(join(entryDir, 'session'), originalDir)`,
		to: `${T}const movedBack = await movePath(join(entryDir, 'session'), join(sessionRoot(), '--wrong--', sessionId))`,
		suites: [HOST] },

	// --- Host: batch, annotations, retention, orphan flag ---------------------
	{ what: '批量删除遇错即中断整批', file: 'index.js',
		from: `${T}${T}${T}results.push({ sessionId, ok: false, code:`,
		to: `${T}${T}${T}throw error\n${T}${T}${T}results.push({ sessionId, ok: false, code:`, suites: [HOST] },
	{ what: '标签/备注/优先级清空后仍留一行', file: 'index.js',
		from: 'delete state.annotations[sessionId]',
		to: 'if (false) delete state.annotations[sessionId]', suites: [HOST] },
	{ what: '保留期清理忽略时间窗口', file: 'index.js',
		from: `${T}${T}if (typeof at !== 'number' || at >= cutoff) continue`,
		to: `${T}${T}if (false) continue`, suites: [HOST] },
	{ what: '孤儿判定过度标记（凡 subagent 皆孤儿）', file: 'index.js',
		from: `${T}${T}${T}orphan: header.origin === 'subagent' && parent !== undefined && !stored.has(parent),`,
		to: `${T}${T}${T}orphan: header.origin === 'subagent',`, suites: [HOST] },

	// --- Client: settle and the real regression ------------------------------
	{ what: '客户端又用 archiveSession 收尾（上一版的真实回归）', file: 'client.js',
		from: `${T}${T}${T}${T}${T}sessions?.handleSessionRemoved?.(sessionId)\n`,
		to: `${T}${T}${T}${T}${T}await uiWorkspace?.archiveSession?.(sessionId)\n${T}${T}${T}${T}${T}sessions?.handleSessionRemoved?.(sessionId)\n`,
		suites: [CLIENT, VIS] },
	{ what: '不看目录成员资格，无条件报成功', file: 'client.js',
		from: `${T}${T}${T}${T}${T}if (rowIsGone(ctx, sessionId)) return true`,
		to: `${T}${T}${T}${T}${T}return true`, suites: [SETTLE] },
	{ what: '行没消失却不给任何提示', file: 'client.js',
		from: `${T}${T}${T}${T}${T}${T}if (!removed && result?.evicted !== true && result?.wasLive === true) {`,
		to: `${T}${T}${T}${T}${T}${T}if (false) {`, suites: [CLIENT] },
	{ what: 'batch: the selection survives the batch that just emptied it', file: 'client.js',
		from: `${T}${T}${T}${T}${T}${T}selected: [],\n${T}${T}${T}${T}${T}${T}result: {`,
		to: `${T}${T}${T}${T}${T}${T}selected: [...sessionIds],\n${T}${T}${T}${T}${T}${T}result: {`,
		suites: [CLIENT] },
	{ what: 'batch settle: trashed rows are not removed from the Client catalog', file: 'client.js',
		from: `${T}${T}${T}${T}${T}for (const row of (payload.results ?? [])) {\n${T}${T}${T}${T}${T}${T}if (row.ok === true) await sessions?.handleSessionRemoved?.(row.sessionId)\n${T}${T}${T}${T}${T}}`,
		to: `${T}${T}${T}${T}${T}for (const row of (payload.results ?? [])) {\n${T}${T}${T}${T}${T}${T}if (false) await sessions?.handleSessionRemoved?.(row.sessionId)\n${T}${T}${T}${T}${T}}`,
		suites: [CLIENT] },

	// --- Client: the settings page is gone -----------------------------------
	{ what: 'settings.section 页又回来了', file: 'client.js',
		from: `${T}${T}${T}${T}${T}name: 'shell.overlay',\n${T}${T}${T}${T}${T}id: 'dsh-purge.confirm',`,
		to: `${T}${T}${T}${T}${T}name: 'settings.section',\n${T}${T}${T}${T}${T}id: 'dsh-purge.confirm',`,
		suites: [CLIENT] },
	{ what: 'route: management calls go to the delete route', file: 'client.js',
		from: "const API_ROUTE = 'api/dsh-purge.api'",
		to: "const API_ROUTE = 'api/dsh-purge.delete'", suites: [CLIENT] },
	{ what: 'host failure: the dialog swallows the refusal', file: 'client.js',
		from: `${T}${T}${T}patchManager({ phase: 'ready', error:`,
		to: `${T}${T}${T}patchManager({ phase: 'ready', error: null,`, suites: [CLIENT] },

	// --- Client: rows, badges, size ------------------------------------------
	{ what: 'size column: byte size is never rendered', file: 'client.js',
		from: 'formatBytes(row.sizeBytes)', to: "'—'", suites: [CLIENT] },
	{ what: 'orphan badge: shown on every subagent row', file: 'client.js',
		from: `${T}if (row.orphan === true) {`, to: `${T}if (row.origin === 'subagent') {`, suites: [CLIENT] },
	{ what: 'live badge: shown on every row', file: 'client.js',
		from: `${T}if (row.live === true) {`, to: `${T}if (true) {`, suites: [CLIENT] },
	{ what: 'trash row: drops the restore button', file: 'client.js',
		from: "t('trash.restore')", to: "t('trash.missingMeta')", suites: [CLIENT] },
	{ what: 'row title: falls back to the id for every row', file: 'client.js',
		from: `${T}${T}${T}return typeof entry?.displayTitle === 'string' && entry.displayTitle !== '' ? entry.displayTitle : sessionId`,
		to: `${T}${T}${T}return sessionId`, suites: [CLIENT] },
	{ what: 'row subtitle: the path is never rendered', file: 'client.js',
		from: `${T}${T}${T}if (typeof row.cwd === 'string' && row.cwd !== '') parts.push(row.cwd)`,
		to: `${T}${T}${T}if (false) parts.push(row.cwd)`, suites: [CLIENT] },

	// --- Client: the batch itself --------------------------------------------
	{ what: '全选只提交一行', file: 'client.js',
		from: 'const selectable = sessions.filter((row) => row.live !== true).map((row) => row.sessionId)',
		to: 'const selectable = sessions.filter((row) => row.live !== true).map((row) => row.sessionId).slice(0, 1)',
		suites: [CLIENT] },
	{ what: 'select-all: the running row is queued anyway', file: 'client.js',
		from: 'const selectable = sessions.filter((row) => row.live !== true).map((row) => row.sessionId)',
		to: 'const selectable = sessions.map((row) => row.sessionId)',
		suites: [CLIENT] },
	{ what: 'a ticked row is never added to the selection', file: 'client.js',
		from: `${T}${T}${T}${T}${T}patchManager({ selected: next, result: null })`,
		to: `${T}${T}${T}${T}${T}patchManager({ selected: [], result: null })`, suites: [CLIENT] },
	{ what: 'the trash tab renders the session list instead', file: 'client.js',
		from: `${T}${T}${T}if (view.tab === 'trash') {`,
		to: `${T}${T}${T}if (false) {`, suites: [CLIENT] },
	{ what: 'the empty-trash action is wired to the batch instead', file: 'client.js',
		from: `${T}${T}${T}${T}${T}onClick: emptyTrash,`,
		to: `${T}${T}${T}${T}${T}onClick: () => trashSelected(selected),`, suites: [CLIENT] },

	// --- Client: confirmation ------------------------------------------------
	// Both call sites read the same, so the anchor carries the enclosing
	// declaration. An anchor matching twice is not "the first one": the runner
	// refuses ambiguous anchors rather than picking one silently.
	{ what: '彻底删除不问确认（purgeEntry）', file: 'client.js',
		from: `${T}${T}${T}${T}const purgeEntry = (entryId) => guarded(async () => {\n${T}${T}${T}${T}${T}if (!confirmOnPage(t('trash.purgeConfirm'))) return`,
		to: `${T}${T}${T}${T}const purgeEntry = (entryId) => guarded(async () => {\n${T}${T}${T}${T}${T}if (false) return`, suites: [CLIENT] },
	{ what: '清空回收站不问确认（emptyTrash）', file: 'client.js',
		from: `${T}${T}${T}${T}const emptyTrash = () => guarded(async () => {\n${T}${T}${T}${T}${T}if (!confirmOnPage(t('trash.purgeConfirm'))) return`,
		to: `${T}${T}${T}${T}const emptyTrash = () => guarded(async () => {\n${T}${T}${T}${T}${T}if (false) return`, suites: [CLIENT] },
]

// Run only when invoked directly: check-anchors.mjs imports this module for
// its MUTATIONS, and importing must not start a 38-pass mutation run.
const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
const rows = []
for (const mutation of MUTATIONS) {
	const source = readFileSync(mutation.file, 'utf8')
	const count = source.split(mutation.from).length - 1
	copyFileSync(mutation.file, BACKUP)
	if (count !== 1) {
		// 0 = the anchor rotted; >1 = `String.replace` would silently pick one of
		// several sites and the mutation would test something other than it says.
		// Both are failures, so neither is scored as "caught".
		rows.push({ ...mutation, count, injected: null, restored: null })
		console.log(`\n## ${mutation.what}  [${mutation.file}]  *** ANCHOR ${count === 0 ? 'MISS' : 'AMBIGUOUS (' + count + ' hits)'} ***`)
		continue
	}
	writeFileSync(mutation.file, source.replace(mutation.from, mutation.to))
	const injected = mutation.suites.map((s) => runSuite(s))
	copyFileSync(BACKUP, mutation.file)
	const restored = mutation.suites.map((s) => runSuite(s))
	const caught = injected.some((r, i) => r !== restored[i])
	rows.push({ ...mutation, count, injected, restored, caught })
	console.log(`\n## ${mutation.what}  [${mutation.file}, ${count} hit]  ${caught ? 'CAUGHT' : '*** MISSED ***'}`)
	mutation.suites.forEach((s, i) => console.log(`   ${s.replace('test/', '')}: ${injected[i]}  ->  ${restored[i]}`))
}
rmSync(BACKUP, { force: true })

console.log('\n\n======== README TABLE ROWS ========')
for (const r of rows) {
	if (r.injected === null) {
		console.log(`| ANCHOR MISS | — | — | — |  <!-- ${r.what} -->`)
		continue
	}
	r.suites.forEach((s, i) => {
		// A suite that scores the same either way did not catch this mutation; the
		// row would read `10/10 | 10/10` and imply coverage that isn't there.
		if (r.injected[i] === r.restored[i]) return
		console.log(`| ${r.what} | \`${s.replace('test/', '')}\` | ${r.injected[i]} | ${r.restored[i]} |`)
	})
}
const missed = rows.filter((r) => r.caught === false || r.injected === null)
console.log(`\ncaught=${rows.filter((r) => r.caught === true).length}  missed=${missed.length}`)
for (const r of missed) console.log('  MISSED: ' + r.what)
writeFileSync('.scratch/redverify-all.json', JSON.stringify(rows, null, 1))
}
