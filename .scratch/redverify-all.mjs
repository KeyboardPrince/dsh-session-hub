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

// Run one suite; return its "N/M passed" line, or a FAIL count if it crashed.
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
const ORDER = 'test/workspace-order-check.mjs'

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
	{ what: '允许 . 和 .. 通过 isSessionId（路径穿越）', file: 'index.js',
		from: `${T}${T}&& value !== '.' && value !== '..' && /^[A-Za-z0-9._-]+$/.test(value)`,
		to: `${T}${T}&& /^[A-Za-z0-9._-]+$/.test(value)`, suites: [HOST] },
	{ what: 'sweepOrphans 不查孤儿子会话是否运行', file: 'index.js',
		from: `${T}${T}${T}const activity = await sessionActivity(ctx, header.id)`,
		to: `${T}${T}${T}const activity = []`, suites: [HOST] },
	{ what: 'deleteMany 去掉数量上限', file: 'index.js',
		from: `${T}${T}${T}if (ids.length > MAX_DELETE_MANY) {`,
		to: `${T}${T}${T}if (false) {`, suites: [HOST] },
	{ what: 'restore 不查投影缓存原路径冲突', file: 'index.js',
		from: `${T}if (hasCachedProjection && await exists(manifest.originalCachePath)) {`,
		to: `${T}if (false) {`, suites: [HOST] },
	{ what: 'state.json 并发写去掉串行锁', file: 'index.js',
		from: `${T}const run = stateLock.then(fn, fn)\n${T}stateLock = run.then(() => {}, () => {})\n${T}return run`,
		to: `${T}return fn()`, suites: [HOST] },
	{ what: 'inspect 忽略目标会话运行状态', file: 'index.js',
		from: `${T}const running = activity.length > 0`,
		to: `${T}const running = false`, suites: [HOST] },

	// --- Host: cascade -------------------------------------------------------
	{ what: '不级联清理子代理子会话', file: 'index.js',
		from: `${T}const children = await findSubagentDescendants(ctx, sessionId)\n\n${T}const result = await destroySession(ctx, sessionId)`,
		to: `${T}const children = []\n\n${T}const result = await destroySession(ctx, sessionId)`, suites: [HOST] },
	// The same three lines appear in `listSessionsForUi`; the anchor therefore
	// carries the comment that follows only the cascade's copy.
	{ what: '只查 listDescendants（看不见孤儿）', file: 'index.js',
		from: `if (Array.isArray(listed)) snapshots = listed\n${T}} catch {\n${T}${T}snapshots = []\n${T}}\n\n${T}// Breadth-first`,
		to: `if (false) snapshots = listed\n${T}} catch {\n${T}${T}snapshots = []\n${T}}\n\n${T}// Breadth-first`, suites: [HOST] },

	// --- Host: trash placement and restore (RETAINED endpoints only) ---------
	// A delete no longer writes the trash, so the trash layout now only matters
	// to the retained `list`/`restore`/`purgeTrash` endpoints, which
	// `host-selftest` covers. `e2e-real-home` and `path-resolution-check` are
	// structurally insensitive to this: neither puts anything in the trash any
	// more, so they are deliberately not listed as suites here.
	{ what: '回收站放进 sessions/ 之内', file: 'index.js',
		from: `${T}return join(dshHome(), TRASH_DIR_NAME)`,
		to: `${T}return join(sessionRoot(), TRASH_DIR_NAME)`, suites: [HOST] },
	{ what: '恢复时重新推导 project key（不用 manifest 原路径）', file: 'index.js',
		from: `${T}const movedBack = await movePath(join(entryDir, 'session'), originalDir)`,
		to: `${T}const movedBack = await movePath(join(entryDir, 'session'), join(sessionRoot(), '--wrong--', sessionId))`,
		suites: [HOST] },

	// --- Host: permanent deletion and the resurrection race -------------------
	// The whole point of the current shape: a delete destroys the bytes. These
	// mutations are what separate a real delete from a move-to-trash that still
	// claims to be one in the confirmation dialog. The reap exists on TWO paths
	// (the main destroy and the idempotent second click), so "remove the
	// re-check" is two separate mutations — String.replace only rewrites the
	// first occurrence, and one combined anchor would silently leave the other
	// path intact while the report claimed full coverage.
	{ what: '删除只清目录不清缓存（磁盘泄漏）', file: 'index.js',
		from: `${T}const removedCache = await removeIfPresent(cachePath)`,
		to: `${T}const removedCache = false`, suites: [UNION, HOST] },
	{ what: '去掉删除后的复查·主路径（孤儿缓存回来了）', file: 'index.js',
		from: `${T}let revivedDirs = 0\n${T}let revivedCache = false\n${T}if (eviction.evicted === true) {`,
		to: `${T}let revivedDirs = 0\n${T}let revivedCache = false\n${T}if (false) {`, suites: [HOST, UNION] },
	{ what: '去掉删除后的复查·幂等分支（第二次点击泄漏）', file: 'index.js',
		from: `${T}${T}let revivedCache = false\n${T}${T}if (eviction.evicted === true) {`,
		to: `${T}${T}let revivedCache = false\n${T}${T}if (false) {`, suites: [HOST] },
	{ what: '复查不清缓存只清目录', file: 'index.js',
		from: `${T}${T}if (await removeIfPresent(cachePath)) revivedCache = true`,
		to: `${T}${T}if (false) revivedCache = true`, suites: [HOST] },
	{ what: '幂等复查不清目录（第二次点击留空目录）', file: 'index.js',
		from: `${T}${T}${T}for (const dir of await findSessionDirs(sessionId)) {`,
		to: `${T}${T}${T}for (const dir of []) {`, suites: [HOST] },
	{ what: '级联不查子会话是否运行（销毁运行中代理的日志）', file: 'index.js',
		from: `${T}${T}${T}const childActivity = await sessionActivity(ctx, child)\n${T}${T}${T}if (childActivity.length > 0) {\n${T}${T}${T}${T}const error = new Error('这个子会话仍在运行`,
		to: `${T}${T}${T}const childActivity = []\n${T}${T}${T}if (childActivity.length > 0) {\n${T}${T}${T}${T}const error = new Error('这个子会话仍在运行`, suites: [HOST] },
	{ what: '回退成先移进回收站（文案与行为又不一致）', file: 'index.js',
		from: `${T}for (const dir of dirs) if (await removeIfPresent(dir)) removedDirs++`,
		to: `${T}for (const dir of dirs) if (await movePath(dir, join(trashRoot(), sessionId))) removedDirs++`,
		suites: [HOST, E2E] },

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
	// --- Client: the settings page is gone -----------------------------------
	{ what: 'settings.section 页又回来了', file: 'client.js',
		from: `${T}${T}${T}${T}${T}name: 'shell.overlay',\n${T}${T}${T}${T}${T}id: 'dsh-session-hub.confirm',`,
		to: `${T}${T}${T}${T}${T}name: 'settings.section',\n${T}${T}${T}${T}${T}id: 'dsh-session-hub.confirm',`,
		suites: [CLIENT] },
	{ what: '前端删除请求不设超时（宿主卡死时弹窗永锁）', file: 'client.js',
		from: `${T}${T}${T}${T}if (controller !== null) init.signal = controller.signal\n${T}${T}${T}${T}response = await fetch(DELETE_ROUTE, init)`,
		to: `${T}${T}${T}${T}if (false) init.signal = controller.signal\n${T}${T}${T}${T}response = await fetch(DELETE_ROUTE, init)`,
		suites: [CLIENT] },
	{ what: '运行中预览不禁用确认删除按钮', file: 'client.js',
		from: `${T}${T}${T}${T}${T}h(PurgeButton, { danger: true, disabled: deleting || isRunning, onClick: confirm }, t('confirm.action')))`,
		to: `${T}${T}${T}${T}${T}h(PurgeButton, { danger: true, disabled: deleting, onClick: confirm }, t('confirm.action')))`,
		suites: [CLIENT] },

	// --- Client: Workspace ordering by recent activity ------------------------
	// The recency key only advances on a user-authored message, so dropping the
	// "work in flight" tier is the defect the README explains at length.
	{ what: '工作区排序丢掉「运行中」层（退化成纯时间排序）', file: 'client.js',
		from: `${T}${T}${T}${T}const tier = grace.has(item.workspaceId) === true ? 0\n${T}${T}${T}${T}${T}: running === true ? 1\n${T}${T}${T}${T}${T}${T}: rows.length === 0 ? 3 : 2`,
		to: `${T}${T}${T}${T}const tier = grace.has(item.workspaceId) === true ? 0\n${T}${T}${T}${T}${T}: rows.length === 0 ? 3 : 2`,
		suites: [ORDER] },
	{ what: '空工作区与「持有无时间戳会话的工作区」并列（空的那个会插到前面）', file: 'client.js',
		from: `${T}${T}${T}${T}${T}${T}: rows.length === 0 ? 3 : 2`,
		to: `${T}${T}${T}${T}${T}${T}: rows.length === 0 ? 2 : 2`,
		suites: [ORDER] },
	{ what: '归档会话也算作工作区的最近活动', file: 'client.js',
		from: `${T}${T}${T}${T}if (archived.has(id)) continue`,
		to: `${T}${T}${T}${T}if (false) continue`,
		suites: [ORDER] },
	{ what: '子代理会话也算作工作区的最近活动', file: 'client.js',
		from: `${T}${T}${T}${T}if (row.origin === 'subagent') continue`,
		to: `${T}${T}${T}${T}if (false) continue`,
		suites: [ORDER] },
	{ what: '首次快照就给空工作区发「刚创建」宽限（打开页面即整体重排）', file: 'client.js',
		from: `${T}${T}${T}${T}${T}if (seeded && rankedSessions(item, byId, archived).length === 0) {`,
		to: `${T}${T}${T}${T}${T}if (rankedSessions(item, byId, archived).length === 0) {`,
		suites: [ORDER] },
	{ what: '菜单/弹窗打开时不冻结顺序（行会在点击下移走）', file: 'client.js',
		from: `${T}${T}${T}if (layer.getClientRects().length > 0) return true`,
		to: `${T}${T}${T}if (false) return true`,
		suites: [ORDER] },
	{ what: '不管弹层可不可见都冻结（隐藏的菜单会把顺序永久冻住）', file: 'client.js',
		from: `${T}${T}${T}if (typeof layer?.getClientRects !== 'function') continue`,
		to: `${T}${T}${T}return true`,
		suites: [ORDER] },
	{ what: '宿主模型不再暴露 installOrder 时直接崩，而不是退回官方顺序', file: 'client.js',
		from: `${T}${T}${T}if (typeof model?.installOrder !== 'function' || typeof model?.getSnapshot !== 'function') {\n${T}${T}${T}${T}console.warn('dsh-session-hub: the Workspace model no longer exposes installOrder; the sidebar keeps its own Workspace order')\n${T}${T}${T}${T}return () => {}\n${T}${T}${T}}`,
		to: '',
		suites: [ORDER] },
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
