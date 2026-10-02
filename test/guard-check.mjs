/**
 * Proves the test guard refuses anything that could be a real conversation.
 *
 * This is the regression test for the incident that motivated the guard: a
 * diagnostic script drove the real delete handler against ids read from the
 * live session root and destroyed four real sessions.
 */
import { assertSyntheticTarget, assertIsolatedHome, SYNTHETIC_MARKER } from './guard.mjs'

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

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
	console.log('FAILURES:\n' + failed.map((f) => '  - ' + f.name + ' ' + f.detail).join('\n'))
	process.exitCode = 1
}
