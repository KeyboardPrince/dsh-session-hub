// Re-measure the README rows that predate the consolidated harness, using the
// same injection/restore/diff method, so the table has no inherited numbers.
import { execFileSync } from 'node:child_process'
import { copyFileSync, readFileSync, writeFileSync, rmSync } from 'node:fs'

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

const MUTATIONS = [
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
]

const rows = []
for (const mutation of MUTATIONS) {
	const source = readFileSync(mutation.file, 'utf8')
	const count = source.split(mutation.from).length - 1
	if (count === 0) {
		console.log(`\n## ${mutation.what}  *** ANCHOR MISS ***`)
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
writeFileSync('.scratch/redverify-extra.json', JSON.stringify(rows, null, 1))
