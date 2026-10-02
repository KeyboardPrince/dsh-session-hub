/**
 * Read-only check that the Host half's path resolution matches the real disk.
 *
 * Imports the plugin's own helpers by re-deriving the same rules, then asserts
 * that the session directories discovered on this machine are exactly the ones
 * the backend's own layout implies. Nothing is deleted or modified.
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

// 1. Encoding is the identity for the real session ids on disk.
const REAL_IDS = [
	'session-b05336dd-e9d0-4cb7-8453-b5653265e0ce',
	'session-c99d87fa-d3c9-4622-ace5-22b2e0dc31f8',
]
for (const id of REAL_IDS) {
	check(`encodeSegment is identity for ${id.slice(0, 20)}…`, encodeSegment(id) === id)
}

// 2. Traversal inputs are neutralized.
check('encodeSegment escapes a traversal id', !encodeSegment('../../evil').includes('/'),
	encodeSegment('../../evil'))
check('encodeSegment escapes a dot id', encodeSegment('.') === '~002E')

// 3. Every real session directory is discoverable by the plugin's scan rule.
const projects = (await readdir(ROOT, { withFileTypes: true })).filter((e) => e.isDirectory())
let dirsFound = 0
let dirsExpected = 0
const samples = []
for (const project of projects) {
	const entries = await readdir(join(ROOT, project.name), { withFileTypes: true })
	for (const entry of entries) {
		if (!entry.isDirectory()) continue
		dirsExpected++
		// The plugin matches by encoded id; an unescaped name must round-trip.
		const roundTrip = encodeSegment(entry.name) === entry.name
		if (roundTrip) dirsFound++
		else samples.push(`${project.name}/${entry.name} -> ${encodeSegment(entry.name)}`)
	}
}
check('every real session directory round-trips through encodeSegment',
	dirsFound === dirsExpected, `${dirsFound}/${dirsExpected}${samples.length ? ' ; ' + samples.slice(0, 3).join(', ') : ''}`)
check('the real session root has project directories', projects.length > 0, `${projects.length} projects`)

// 4. A known session is found under one of those project directories.
const target = 'session-b05336dd-e9d0-4cb7-8453-b5653265e0ce'
const wanted = encodeSegment(target)
const hits = []
for (const project of projects) {
	const candidate = join(ROOT, project.name, wanted)
	try {
		if ((await stat(candidate)).isDirectory()) hits.push(candidate)
	} catch { /* absent here */ }
}
check('locates the live session directory by scanning', hits.length === 1, `${hits.length} hit(s)`)
check('that directory holds the session log',
	hits.length === 1 && (await readdir(hits[0])).some((f) => f.endsWith('.jsonl.zstd')),
	hits.length === 1 ? (await readdir(hits[0])).join(',') : '')

// 5. The projection cache path rule matches a real cache file.
const cacheDir = join(HOME, 'storages', 'session_projcache', 'sessions')
const cacheFile = join(cacheDir, `${target}.json`)
check('projection cache path resolves to a real file', await stat(cacheFile).then(() => true, () => false), cacheFile)

// 6. Sessions and cache files are 1:1 on this machine.
const cacheFiles = (await readdir(cacheDir)).filter((f) => f.endsWith('.json'))
check('session dirs and cache files correspond', cacheFiles.length === dirsExpected,
	`${dirsExpected} dirs vs ${cacheFiles.length} cache files`)

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
	console.log('FAILURES:\n' + failed.map((f) => '  - ' + f.name + ' ' + f.detail).join('\n'))
	process.exitCode = 1
}
