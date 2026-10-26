/**
 * Proves the test guard refuses anything that could be a real conversation.
 *
 * This is the regression test for the incident that motivated the guard: a
 * diagnostic script drove the real delete handler against ids read from the
 * live session root and destroyed four real sessions.
 */
import { assertSyntheticTarget, assertIsolatedHome, sweepSyntheticResidue, SYNTHETIC_MARKER } from './guard.mjs'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

const results = []
const check = (name, ok, detail = '') => {
	results.push({ name, ok, detail })
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

/** Run the guard and report whether it threw. */
const refuses = (fn) => {
	try { fn(); return false } catch { return true }
}

// A real session id read off disk must be refused, whether or not it exists.
check('refuses a real session id that exists on disk', refuses(() =>
	assertSyntheticTarget('session-b05336dd-e9d0-4cb7-8453-b5653265e0ce', true)))
check('refuses a real session id even when absent', refuses(() =>
	assertSyntheticTarget('session-b05336dd-e9d0-4cb7-8453-b5653265e0ce', false)))

// An id without the marker is refused, so an arbitrary real-looking string
// cannot slip through.
check('refuses an unmarked id', refuses(() => assertSyntheticTarget('session-2ce328f6-nope', false)))

// Even a marked id is refused if it already exists: a test must never adopt
// pre-existing data as its target.
check('refuses a marked id that already exists', refuses(() =>
	assertSyntheticTarget(`session-${SYNTHETIC_MARKER}-0000`, true)))

// Empty input is refused.
check('refuses an empty id', refuses(() => assertSyntheticTarget('', false)))

// The legitimate case passes.
check('allows an invented, absent, marked id', !refuses(() =>
	assertSyntheticTarget(`session-${SYNTHETIC_MARKER}-0000-0000-000000000000`, false)))

// The live home is refused unless a test explicitly opts in.
check('refuses the live harness home by default', refuses(() =>
	assertIsolatedHome('C:\\Users\\Administrator\\.dsh')))
check('allows a scratch home', !refuses(() =>
	assertIsolatedHome(`C:\\Temp\\${SYNTHETIC_MARKER}\\home`)))
check('allows the live home only with an explicit opt-in', !refuses(() =>
	assertIsolatedHome('C:\\Users\\Administrator\\.dsh', true)))

// ---------------------------------------------------------------------------
// sweepSyntheticResidue: it deletes inside a REAL home, so its own safety is the
// thing under test. Every fixture below lives in a scratch tree; the only home
// passed to the sweep is that scratch tree.
// ---------------------------------------------------------------------------
import { mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'

const SWEEP_HOME = join(tmpdir(), `dsh-session-hub-sweep-${Date.now()}`)
const SWEEP_SESSIONS = join(SWEEP_HOME, 'sessions')
const SWEEP_CACHE = join(SWEEP_HOME, 'storages', 'session_projcache', 'sessions')
const SWEEP_TRASH = join(SWEEP_HOME, '.dsh-session-hub-trash')
rmSync(SWEEP_HOME, { recursive: true, force: true })
for (const dir of [SWEEP_SESSIONS, SWEEP_CACHE, SWEEP_TRASH]) mkdirSync(dir, { recursive: true })

/** Seed one path under a root, with a child file so directories are real. */
const seedDir = (root, name) => {
	const dir = join(root, name)
	mkdirSync(dir, { recursive: true })
	writeFileSync(join(dir, 'session.v4.jsonl.zstd'), 'x')
	return dir
}
// A real-shaped session and its cache: the sweep must never touch these.
const REAL_KEEP = seedDir(SWEEP_SESSIONS, 'session-b05336dd-e9d0-4cb7-8453-b5653265e0ce')
writeFileSync(join(SWEEP_CACHE, 'session-b05336dd-e9d0-4cb7-8453-b5653265e0ce.json'), '{}')
// A bare-UUID subagent directory, also real-shaped.
const REAL_BARE = seedDir(SWEEP_SESSIONS, '303365ae-8347-4ada-9e10-d9e6506c27d3')
// Synthetic residue in the three shapes a broken mutation produces: the exact
// target, a renamed sibling, and a trash entry under another project directory.
const RES_TARGET = seedDir(SWEEP_SESSIONS, `--p--${SYNTHETIC_MARKER}`)
const RES_RENAMED = seedDir(join(SWEEP_SESSIONS, '--p--'), `${SYNTHETIC_MARKER}-0000.bak`)
const RES_TRAASH = seedDir(SWEEP_TRASH, `0179-${SYNTHETIC_MARKER}`)
const SWEEP_CACHE_FILE = join(SWEEP_CACHE, `${SYNTHETIC_MARKER}-0000.json`)
writeFileSync(SWEEP_CACHE_FILE, '{}')

const swept = sweepSyntheticResidue(SWEEP_HOME)

check('sweeps the marker-carrying session directory', !existsSync(RES_TARGET), RES_TARGET)
check('REGRESSION: sweeps a RENAMED throwaway the test never predicted',
	!existsSync(RES_RENAMED), RES_RENAMED)
check('sweeps a marker-carrying trash entry', !existsSync(RES_TRAASH), RES_TRAASH)
check('sweeps the marker-carrying cache file',
	!existsSync(join(SWEEP_CACHE, `${SYNTHETIC_MARKER}-0000.json`)))
check('REGRESSION: leaves a real session- prefixed directory intact',
	existsSync(REAL_KEEP), REAL_KEEP)
check('REGRESSION: leaves a real bare-uuid directory intact', existsSync(REAL_BARE), REAL_BARE)
check('REGRESSION: leaves a real cache file intact',
	existsSync(join(SWEEP_CACHE, 'session-b05336dd-e9d0-4cb7-8453-b5653265e0ce.json')))
check('the report lists only marker-carrying paths',
	swept.every((p) => p.includes(SYNTHETIC_MARKER)), JSON.stringify(swept))
check('a home without the roots does not throw', !refuses(() =>
	sweepSyntheticResidue(join(SWEEP_HOME, 'nope'))))

// An extra root outside the defaults (a misplaced in-`sessions/` trash root, as a
// broken build produces) must be searched too.
const STRAY_ROOT = join(SWEEP_SESSIONS, '.dsh-session-hub-trash')
const STRAY = seedDir(STRAY_ROOT, `0179-${SYNTHETIC_MARKER}-stray`)
writeFileSync(join(STRAY_ROOT, 'keep-me.txt'), 'not synthetic')
sweepSyntheticResidue(SWEEP_HOME, [STRAY_ROOT])
check('extraRoots are searched', !existsSync(STRAY), STRAY)
check('a non-marker file in an extra root survives', existsSync(join(STRAY_ROOT, 'keep-me.txt')))

// The mirrored trash directory name must still match the plugin's constant, or
// this sweep silently stops looking in the right place.
const pluginSource = readFileSync(join(here, '..', 'index.js'), 'utf8')
const pluginTrashName = /const TRASH_DIR_NAME = '([^']+)'/.exec(pluginSource)?.[1]
check('the mirrored trash name still matches index.js',
	pluginTrashName === '.dsh-session-hub-trash', String(pluginTrashName))

rmSync(SWEEP_HOME, { recursive: true, force: true })

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
	console.log('FAILURES:\n' + failed.map((f) => '  - ' + f.name + ' ' + f.detail).join('\n'))
	process.exitCode = 1
}
