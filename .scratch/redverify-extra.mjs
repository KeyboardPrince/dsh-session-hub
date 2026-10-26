// Re-measure the README rows that predate the consolidated harness, using the
// same injection/restore/diff method, so the table has no inherited numbers.
import { execFileSync } from 'node:child_process'
import { copyFileSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const NODE = process.execPath
const BACKUP = '.scratch/redverify-extra.bak.js'
const T = '\t'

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

const SERVICE = 'test/service-contract-check.mjs'
const CATALOG = 'test/catalog-refresh-check.mjs'
const VIS = 'test/delete-visibility-check.mjs'
const HOST = 'test/host-selftest.mjs'
const CLIENT = 'test/client-selftest.mjs'
const E2E = 'test/e2e-real-home.mjs'

export const MUTATIONS = [
	{ what: '改回先归档（把归档当隐藏手段）', file: 'index.js',
		from: `${T}const eviction = await evictFromLiveStore(ctx, sessionId)`,
		to: `${T}registry.archiveSession?.(sessionId)\n${T}const eviction = await evictFromLiveStore(ctx, sessionId)`,
		suites: [SERVICE] },
	{ what: '宿主又调 registry.archiveSession', file: 'index.js',
		from: `${T}${T}${T}await registry[method](sessionId)`,
		to: `${T}${T}${T}await registry.archiveSession(sessionId)\n${T}${T}${T}await registry[method](sessionId)`,
		suites: [SERVICE] },
	{ what: '旧机制：收尾完全不动目录（不拉取）', file: 'client.js',
		from: `${T}${T}for (let attempt = 0; attempt < 4; attempt++) {`,
		to: `${T}${T}for (let attempt = 0; attempt < 0; attempt++) {`,
		suites: [CATALOG, VIS] },
	{ what: '旧机制：收尾不发移除中继', file: 'client.js',
		from: `${T}${T}${T}sessions?.handleSessionRemoved?.(sessionId)`,
		to: `${T}${T}${T}void sessions`,
		suites: [CATALOG, VIS] },
	// ---- projectless（无项目会话）变红清单 ----
	{ what: '无项目：清扫删掉非空工作目录（字节销毁）', file: 'index.js',
		from: `${T}if (hasContent) { skipped += 1; continue }`,
		to: `${T}if (hasContent) { skipped += 1 }`,
		suites: [HOST] },
	{ what: '无项目：把日期目录当叶子清掉', file: 'index.js',
		from: `${T}if (segments.length === 2 && /^\\d{4}-\\d{2}-\\d{2}$/.test(segments[0])) {`,
		to: `${T}if (segments.length >= 1 && /^\\d{4}-\\d{2}-\\d{2}$/.test(segments[0])) {`,
		suites: [HOST] },
	{ what: '无项目：目录去重后缀缺失（同话题同目录）', file: 'index.js',
		from: `${T}for (let n = 2; await exists(candidate); n++) {`,
		to: `${T}for (let n = 2; false; n++) {`,
		suites: [HOST] },
	{ what: '无项目：清根不扫残留 stub', file: 'index.js',
		from: `${T}${T}${T}${T}if (next === '' && previous !== '') {`,
		to: `${T}${T}${T}${T}if (false && next === '' && previous !== '') {`,
		suites: [HOST] },
	{ what: '无项目：根目录成员校验缺失（任意 mkdir）', file: 'index.js',
		from: `${T}if (!configured) {`,
		to: `${T}if (false) {`,
		suites: [HOST] },
	{ what: '无项目：composer 组词回车直接发送', file: 'client.js',
		from: `${T}${T}if (event.nativeEvent?.isComposing === true || event.keyCode === 229) return false`,
		to: `${T}${T}void 0`,
		suites: [CLIENT] },
	{ what: '无项目：select 丢「未挂工作区」条件外的根目录匹配', file: 'client.js',
		from: `${T}${T}${T}${T}${T}return rootsStore.getSnapshot().some((root) => isPathInsideRoot(root, cwd))`,
		to: `${T}${T}${T}${T}${T}return true`,
		suites: [CLIENT] },
	{ what: '无项目：首发成功不退场 stub', file: 'client.js',
		from: `${T}${T}${T}${T}${T}await api({ action: 'delete', sessionId })`,
		to: `${T}${T}${T}${T}${T}void api`,
		suites: [CLIENT] },
	{ what: '无项目：失败后误清输入文本', file: 'client.js',
		from: "} catch { /* the stale row reaps itself on a later click */ }\n\t\t\t\t\tupdateText('')",
		to: "} catch { /* the stale row reaps itself on a later click */ }",
		suites: [CLIENT] },
	{ what: '无项目：e2e 空工作目录不清（keptWorkingDir 误报）', file: 'index.js',
		from: `${T}try {\n${T}${T}await rmdir(cwd)\n${T}${T}return { workingDirRemoved: true }`,
		to: `${T}try {\n${T}${T}return { keptWorkingDir: cwd }\n${T}${T}await rmdir(cwd)\n${T}${T}return { workingDirRemoved: true }`,
		suites: [E2E] },
]

// Run only when invoked directly: check-anchors.mjs imports this module for
// its MUTATIONS, and importing must not start a 38-pass mutation run.
const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
const rows = []
for (const mutation of MUTATIONS) {
	const source = readFileSync(mutation.file, 'utf8')
	const count = source.split(mutation.from).length - 1
	if (count !== 1) {
		console.log(`\n## ${mutation.what}  *** ANCHOR ${count === 0 ? 'MISS' : 'AMBIGUOUS (' + count + ' hits)'} ***`)
		rows.push({ ...mutation, count, injected: null, restored: null, caught: null })
		continue
	}
	copyFileSync(mutation.file, BACKUP)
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
		// row would read `14/14 | 14/14` and imply coverage that isn't there.
		if (r.injected[i] === r.restored[i]) return
		console.log(`| ${r.what} | \`${s.replace('test/', '')}\` | ${r.injected[i]} | ${r.restored[i]} |`)
	})
}
writeFileSync('.scratch/redverify-extra.json', JSON.stringify(rows, null, 1))
const missed = rows.filter((r) => r.caught === false || r.injected === null)
console.log(`\ncaught=${rows.filter((r) => r.caught === true).length}  missed=${missed.length}`)
for (const r of missed) console.log('  MISSED: ' + r.what)
}
