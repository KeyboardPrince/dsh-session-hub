// Check that every red-verification anchor still matches exactly one place.
// An anchor that silently stops matching makes a mutation look "caught" (or
// worse, look absent) without ever injecting the defect.
//
// The list is IMPORTED from the scripts that actually run the mutations rather
// than kept as a third copy: a hand-maintained duplicate is what let 11 of 33
// entries rot here (they still named the settings page long after it was
// deleted) while the real scripts had already been re-anchored.
import { readFileSync } from 'node:fs'
import { MUTATIONS as ALL } from './redverify-all.mjs'
import { MUTATIONS as EXTRA } from './redverify-extra.mjs'

const entries = [...ALL, ...EXTRA]

let bad = 0
for (const mutation of entries) {
	const hits = readFileSync(mutation.file, 'utf8').split(mutation.from).length - 1
	if (hits !== 1) bad++
	const label = mutation.what.length > 56 ? mutation.what.slice(0, 56) + '…' : mutation.what
	console.log(`${hits === 1 ? 'ok  ' : 'BAD '} ${String(hits).padStart(2)}  ${mutation.file.padEnd(10)} ${label}`)
}
console.log(`\n${entries.length - bad}/${entries.length} anchors match exactly once`)
process.exitCode = bad === 0 ? 0 : 1
