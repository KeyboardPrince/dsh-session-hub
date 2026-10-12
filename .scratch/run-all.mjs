/**
 * Run every test/*.mjs suite and print one line each.
 *
 * A convenience runner only: it does not replace the suites, and it must not
 * be used to claim a pass that the suite itself did not print.
 */
import { readdir } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const testDir = join(here, '..', 'test')
const names = (await readdir(testDir)).filter((n) => n.endsWith('.mjs') && n !== 'guard.mjs' && n !== 'read-shipped.mjs').sort()

let total = 0
let failed = 0
for (const name of names) {
	const out = await new Promise((resolve) => {
		const child = spawn(process.execPath, [join(testDir, name)], { stdio: ['ignore', 'pipe', 'pipe'] })
		let buffer = ''
		child.stdout.on('data', (d) => { buffer += d })
		child.stderr.on('data', (d) => { buffer += d })
		child.on('close', (code) => resolve({ code, buffer }))
	})
	const summary = (out.buffer.match(/(\d+)\/(\d+) passed/g) ?? []).pop() ?? 'NO SUMMARY'
	const fails = (out.buffer.match(/^FAIL/gm) ?? []).length
	total += fails
	failed += fails
	console.log(`${out.code === 0 && fails === 0 ? 'ok  ' : 'FAIL'} ${name.padEnd(32)} ${summary}${fails > 0 ? `  (${fails} FAIL lines)` : ''}`)
}
console.log(failed === 0 ? '\nALL GREEN' : `\n${failed} failing assertion(s)`)
process.exit(failed === 0 ? 0 : 1)
