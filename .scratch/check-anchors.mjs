// Check that every red-verification anchor still matches exactly one place.
// An anchor that silently stops matching makes a mutation look "caught" (or
// worse, look absent) without ever injecting the defect.
import { readFileSync } from 'node:fs'

const anchors = [
	['index.js', "if (typeof store.liveEntryFor !== 'function' || typeof store.detachEntered !== 'function') {"],
	['index.js', '\tconst eviction = await evictFromLiveStore(ctx, sessionId)'],
	['index.js', "\tfor (const method of ['unarchiveSession', 'unpinSession']) {"],
	['index.js', "\tif (header?.origin !== 'subagent') return"],
	['index.js', 'const children = await findSubagentDescendants(ctx, sessionId)'],
	['index.js', 'if (Array.isArray(listed)) snapshots = listed'],
	['index.js', '\treturn join(dshHome(), TRASH_DIR_NAME)'],
	['index.js', '\tconst entryDir = join(root, entryId)'],
	['index.js', '\t\t\tresults.push({ sessionId, ok: false, code:'],
	['index.js', 'delete state.annotations[sessionId]'],
	['index.js', "\t\tif (typeof at !== 'number' || at >= cutoff) continue"],
	['index.js', "\t\tif (ctx.get('sessions')?.get?.(sessionId) !== undefined) return true"],
	['index.js', "\t\t\torphan: header.origin === 'subagent' && parent !== undefined && !stored.has(parent),"],
	['index.js', "\tconst movedBack = await movePath(join(entryDir, 'session'), originalDir)"],
	['client.js', '\t\t\t\t\t\tif (!removed && result?.evicted !== true && result?.wasLive === true) {'],
	['client.js', '\t\t\t\t\tsessions?.handleSessionRemoved?.(sessionId)'],
	['client.js', '\t\t\t\t\tif (rowIsGone(ctx, sessionId)) return true'],
	['client.js', "\t\t\t\t\tname: 'settings.section',"],
	['client.js', 'includeSubagents: false,'],
	['client.js', 'const selectable = rows.filter((row) => row.live !== true).map((row) => row.sessionId)'],
	['client.js', "if (!confirmOnPage(ctx.locale.bind(NS)('trash.purgeConfirm'))) return"],
	['client.js', "\t\t\tpatchManager({ phase: 'ready', error:"],
	['client.js', 'formatBytes(row.sizeBytes)'],
	['client.js', '\tif (row.orphan === true) {'],
	['client.js', "t('trash.restore')"],
	['client.js', "const API_ROUTE = 'api/dsh-purge.api'"],
	['client.js', "await requestAction('annotate'"],
	['client.js', '\tif (row.live === true) {'],
	['client.js', 'useState(String(days ?? 0))'],
	['client.js', "const title = titleOf(row.sessionId) ?? ''"],
	['client.js', 'days: data?.settings?.autoCleanDays ?? 0,'],
	['client.js', 'view?.tag !=='],
	['client.js', 'view?.orphansOnly === true'],
]

let bad = 0
for (const [file, anchor] of anchors) {
	const hits = readFileSync(file, 'utf8').split(anchor).length - 1
	if (hits !== 1) bad++
	console.log(`${hits === 1 ? 'ok  ' : 'BAD '} ${String(hits).padStart(2)}  ${file}  ${anchor.slice(0, 72)}`)
}
console.log(`\n${anchors.length - bad}/${anchors.length} anchors match exactly once`)
process.exitCode = bad === 0 ? 0 : 1
