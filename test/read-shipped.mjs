/**
 * Read shipped Harness sources straight out of `app.asar`.
 *
 * The contract tests need the real shipped code, not a copy. An earlier version
 * of `service-contract-check.mjs` read extracted copies under the system temp
 * directory, which made the suite fail the moment that scratch space was
 * cleaned up — a test that breaks for reasons unrelated to the code under test.
 * Reading the archive in place removes that coupling and needs no temp files.
 *
 * The asar layout is `[u32=4][u32 pickleSize][u32 jsonLenPad][u32 jsonLen]`,
 * with the JSON header at byte 16 and file data starting at `8 + pickleSize`.
 *
 * @module test/read-shipped
 */
import { openSync, readSync, closeSync, existsSync } from 'node:fs'

/** Candidate archive locations, most specific first. */
const CANDIDATES = [
	process.env.DSH_ASAR,
	'D:/dsh/resources/app.asar',
	'C:/Program Files/DeepSeek Harness/resources/app.asar',
].filter((p) => typeof p === 'string' && p !== '')

/** The first existing archive, or undefined. */
export const ASAR_PATH = CANDIDATES.find((p) => existsSync(p))

if (ASAR_PATH === undefined) {
	throw new Error(
		`cannot find app.asar; set DSH_ASAR to its path. Tried:\n  ${CANDIDATES.join('\n  ')}`,
	)
}

/** Parsed header plus the byte offset where file data begins. */
let cached = null

/**
 * Read and parse the asar header once.
 * @returns {{ header: object, baseOffset: number }}
 */
function loadHeader() {
	if (cached !== null) return cached
	const fd = openSync(ASAR_PATH, 'r')
	try {
		const head = Buffer.alloc(16)
		readSync(fd, head, 0, 16, 0)
		const pickleSize = head.readUInt32LE(4)
		const jsonLen = head.readUInt32LE(12)
		const jsonBuf = Buffer.alloc(jsonLen)
		readSync(fd, jsonBuf, 0, jsonLen, 16)
		cached = { header: JSON.parse(jsonBuf.toString('utf8')), baseOffset: 8 + pickleSize }
		return cached
	} finally {
		closeSync(fd)
	}
}

/**
 * Look up one entry in the header tree.
 * @param {object} node current header node
 * @param {string[]} parts remaining path segments
 * @returns {object|undefined} the file entry
 */
function find(node, parts) {
	const [head, ...rest] = parts
	const entry = node?.[head]
	if (entry === undefined) return undefined
	if (rest.length === 0) return entry
	return find(entry.files, rest)
}

/**
 * Read one shipped file's UTF-8 contents.
 * @param {string} innerPath path inside the archive, e.g. `dsh/node_modules/...`
 * @returns {string} the file contents
 * @throws when the path is absent
 */
export function readShipped(innerPath) {
	const { header, baseOffset } = loadHeader()
	const entry = find(header.files, innerPath.split('/'))
	if (entry === undefined || typeof entry.offset !== 'string') {
		throw new Error(`not in ${ASAR_PATH}: ${innerPath}`)
	}
	const size = Number(entry.size)
	if (size === 0) return ''
	const fd = openSync(ASAR_PATH, 'r')
	try {
		const buf = Buffer.alloc(size)
		readSync(fd, buf, 0, size, baseOffset + Number(entry.offset))
		return buf.toString('utf8')
	} finally {
		closeSync(fd)
	}
}

/** The archive-internal prefix every Harness package lives under. */
const PKG = 'dsh/node_modules/@deepseek-ai'

/**
 * Read one Harness package file by package name and relative path.
 * @param {string} pkg package name, e.g. `dsh-workspace`
 * @param {string} rel path within the package, e.g. `lib/index.js`
 * @returns {string} the file contents
 */
export function readPackage(pkg, rel) {
	return readShipped(`${PKG}/${pkg}/${rel}`)
}
