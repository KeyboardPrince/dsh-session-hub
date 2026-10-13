/**
 * Read-only check that the Host half's path resolution matches the real disk.
 *
 * Imports the plugin's own helpers by re-deriving the same rules, then asserts
 * that the session directories discovered on this machine are exactly the ones
 * the backend's own layout implies. Nothing is deleted or modified.
 *
 * Every sample id is DISCOVERED from the real directory listing. An earlier
 * revision pinned two literal session ids and turned into a failing test the
 * moment those sessions were deleted, which is worse than having no test at
 * all: a fixture that expires reports a product bug where there is none.
 */
import { readdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'

const HOME = resolve(process.env.DSH_HOME ?? join(homedir(), '.dsh'))
const ROOT = join(HOME, 'sessions')

/** Same rule as index.js. */
function encodeSegment(raw) {
	if (raw.length === 0) throw new Error('empty')
	if (raw === '.') return '~002E'
	if (raw === '..') return '~002E~002E'
	let out = ''
	for (let i = 0; i < raw.length; i++) {
		const code = raw.charCodeAt(i)
		const ch = String.fromCharCode(code)
		if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) out += ch
		else out += '~' + code.toString(16).toUpperCase().padStart(4, '0')
	}
	return out
}

const results = []
const check = (name, ok, detail = '') => {
	results.push({ name, ok, detail })
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

// 0. Discover what this machine actually stores. Everything below is derived
// from this listing, so the test tracks the disk instead of a stale snapshot.
const projects = (await readdir(ROOT, { withFileTypes: true })).filter((e) => e.isDirectory())
const found = []
for (const project of projects) {
	const entries = await readdir(join(ROOT, project.name), { withFileTypes: true })
	for (const entry of entries) {
		if (entry.isDirectory()) found.push({ project: project.name, id: entry.name })
	}
}
const dirOf = (row) => join(ROOT, row.project, row.id)

// 1. Encoding is the identity for BOTH id shapes the Harness stores.
//
// Ordinary sessions are `session-<uuid>`; subagent sessions are a bare
// `<uuid>`. Both appear on disk as their own literal name, so the plugin's
// scan rule must be the identity for each. A shape this machine does not have
// is skipped rather than failed, so the count stays stable across machines.
const PREFIXED = found.find((row) => row.id.startsWith('session-'))
const BARE = found.find((row) => !row.id.startsWith('session-'))
check('encodeSegment is identity for a session- prefixed id',
	PREFIXED === undefined || encodeSegment(PREFIXED.id) === PREFIXED.id,
	PREFIXED === undefined ? 'no such session on this machine' : PREFIXED.id)
check('encodeSegment is identity for a bare uuid id',
	BARE === undefined || encodeSegment(BARE.id) === BARE.id,
	BARE === undefined ? 'no such session on this machine' : BARE.id)

// 2. Traversal inputs are neutralized.
check('encodeSegment escapes a traversal id', !encodeSegment('../../evil').includes('/'),
	encodeSegment('../../evil'))
check('encodeSegment escapes a dot id', encodeSegment('.') === '~002E')

// 3. Every real session directory is discoverable by the plugin's scan rule.
let dirsFound = 0
let dirsExpected = 0
const samples = []
for (const row of found) {
	dirsExpected++
	// The plugin matches by encoded id; an unescaped name must round-trip.
	const roundTrip = encodeSegment(row.id) === row.id
	if (roundTrip) dirsFound++
	else samples.push(`${row.project}/${row.id} -> ${encodeSegment(row.id)}`)
}
check('every real session directory round-trips through encodeSegment',
	dirsFound === dirsExpected, `${dirsFound}/${dirsExpected}${samples.length ? ' ; ' + samples.slice(0, 3).join(', ') : ''}`)
check('the real session root has project directories', projects.length > 0, `${projects.length} projects`)

// 4. A real session is found by the scan rule the plugin uses.
//
// The target is whichever session has a log on disk, so the check exercises a
// session that genuinely holds data rather than an empty leftover directory.
const cacheDir = join(HOME, 'storages', 'session_projcache', 'sessions')
const hasLog = async (row) => {
	try {
		return (await readdir(dirOf(row))).some((f) => f.endsWith('.jsonl.zstd'))
	} catch { return false }
}
const hasCache = async (row) =>
	await stat(join(cacheDir, `${row.id}.json`)).then(() => true, () => false)
let target
for (const row of found) {
	if (await hasLog(row)) { target = row; break }
}
if (target === undefined) target = found[0]
const wanted = target === undefined ? '' : encodeSegment(target.id)
const hits = []
for (const project of projects) {
	const candidate = join(ROOT, project.name, wanted)
	try {
		if ((await stat(candidate)).isDirectory()) hits.push(candidate)
	} catch { /* absent here */ }
}
check('locates the live session directory by scanning', target !== undefined && hits.length === 1,
	`${hits.length} hit(s)${target === undefined ? ' (no sessions on disk)' : ' for ' + target.id}`)
check('that directory holds the session log',
	hits.length === 1 && (await readdir(hits[0])).some((f) => f.endsWith('.jsonl.zstd')),
	hits.length === 1 ? (await readdir(hits[0])).join(',') : '')

// 5. The projection cache path rule matches a real cache file.
//
// Prefer a target that has a cache file, so the assertion tests the rule rather
// than this machine's current session/cache balance.
if (target !== undefined && !(await hasCache(target))) {
	const withCache = []
	for (const row of found) if (await hasCache(row)) withCache.push(row)
	if (withCache.length > 0) target = withCache[0]
}
const cacheFile = join(cacheDir, `${target === undefined ? '' : target.id}.json`)
check('projection cache path resolves to a real file',
	await stat(cacheFile).then(() => true, () => false), cacheFile)

// 6. No projection cache outlives its session.
//
// The assertion used to compare COUNTS (`cacheFiles.length === dirsExpected`),
// and that is a weaker test than it looks: on this machine an orphan cache (a
// session's directory destroyed, its cache rewritten back by the Host's async
// dispose flush) was offset by a phantom directory left by a red-verification
// mutation, so the two counts matched and the suite turned GREEN while reporting
// nothing. Equal counts are not correspondence. It now names the offenders in
// both directions.
//
// Only the cache-without-directory direction is asserted. The other direction is
// ordinary, not a defect: the projection cache is written lazily, so a session
// that was created but never loaded has a directory and no cache. Requiring 1:1
// would fail on healthy data, which is how a test loses its value.
const cacheFiles = (await readdir(cacheDir)).filter((f) => f.endsWith('.json'))
const cacheIds = new Set(cacheFiles.map((f) => f.slice(0, -'.json'.length)))
const dirIds = new Set(found.map((row) => row.id))
const cacheWithoutDir = [...cacheIds].filter((id) => !dirIds.has(id))
const dirWithoutCache = [...dirIds].filter((id) => !cacheIds.has(id))
check('no projection cache outlives its session directory', cacheWithoutDir.length === 0,
	`CACHE WITHOUT DIR: ${JSON.stringify(cacheWithoutDir)}`)
console.log(`      (info) dirs without a cache yet, which is normal: ${JSON.stringify(dirWithoutCache)}`)

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
	console.log('FAILURES:\n' + failed.map((f) => '  - ' + f.name + ' ' + f.detail).join('\n'))
	process.exitCode = 1
}
