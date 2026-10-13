// Normalize working-tree line endings back to LF.
//
// `core.autocrlf=true` on this machine rewrites LF -> CRLF on checkout, so a
// `git checkout <rev> -- <file>` silently changes the bytes on disk. The
// mutation anchors in `.scratch/redverify-*.mjs` are written with `\n`, so a
// CRLF file makes every multi-line anchor miss and the report claims the
// coverage rotted when only the line ending did.
import { readFileSync, writeFileSync } from 'node:fs'

const files = process.argv.slice(2)
if (files.length === 0) {
	console.log('usage: node .scratch/fix-eol.mjs <file...>')
	process.exitCode = 1
}
for (const file of files) {
	const before = readFileSync(file, 'utf8')
	const after = before.replace(/\r\n/g, '\n')
	if (before === after) {
		console.log(`unchanged  ${file}`)
		continue
	}
	writeFileSync(file, after)
	const removed = before.split('\r\n').length - 1
	console.log(`normalized ${file}  (-${removed} CRLF)`)
}
