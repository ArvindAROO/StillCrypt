/**
 * .stillcrypt/journal.json (design section 11 step 3): what an operation is changing, so a crash can be
 * rolled back or forward. It records the key its fingerprints use (kdf and check), so recovery
 * can verify a password against it. Parsing is strict; serialising is deterministic.
 */
import { CHECK_LENGTH } from '../constants';
import { validateKdfParams, type KdfParams } from '../crypto/keys';
import { StillCryptError } from '../errors';
import { fromBase64Strict, toBase64, utf8Decode, utf8Encode } from '../format/bytes';

export type OpKind = 'lock' | 'unlock' | 'passwd';
const OPS: readonly OpKind[] = ['lock', 'unlock', 'passwd'];
const FP_LENGTH = 32;

export interface JournalEntry {
	path: string;
	/** Index of its file in .stillcrypt/staging/. */
	staged: number;
	/** The original as planned; null when the change creates the file. */
	before: { size: number; mtimeMs: number; fp: Uint8Array } | null;
}

export interface Journal {
	version: 1;
	op: OpKind;
	kdf: KdfParams;
	check: Uint8Array;
	entries: JournalEntry[];
}

type Json = Record<string, unknown>;
const bad = (why: string) => new StillCryptError('BAD_JOURNAL', `journal: ${why}`);

function object(v: unknown, what: string, keys: readonly string[]): Json {
	if (v === null || typeof v !== 'object' || Array.isArray(v)) throw bad(`${what} must be an object`);
	const obj = v as Json;
	for (const key of Object.keys(obj)) if (!keys.includes(key)) throw bad(`unknown key ${what}.${key}`);
	for (const key of keys) if (!(key in obj)) throw bad(`missing ${what}.${key}`);
	return obj;
}

function bytes(v: unknown, what: string, length: number): Uint8Array {
	if (typeof v !== 'string') throw bad(`${what} must be base64`);
	let decoded: Uint8Array;
	try {
		decoded = fromBase64Strict(v);
	} catch {
		throw bad(`${what} must be base64`);
	}
	if (decoded.length !== length) throw bad(`${what} must be ${length} bytes`);
	return decoded;
}

const nonNegative = (v: unknown, what: string, integer: boolean): number => {
	if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || (integer && !Number.isInteger(v))) throw bad(`${what} must be a non-negative number`);
	return v;
};

export function parseJournal(input: Uint8Array): Journal {
	let raw: unknown;
	try {
		raw = JSON.parse(utf8Decode(input));
	} catch {
		throw bad('not valid JSON');
	}
	const journalJson = object(raw, 'journal', ['version', 'op', 'kdf', 'check', 'entries']);
	if (journalJson.version !== 1) throw bad('version must be 1');
	if (!OPS.includes(journalJson.op as OpKind)) throw bad('unknown op');
	const kdfJson = object(journalJson.kdf, 'kdf', ['salt', 'iterations']);
	const kdf: KdfParams = { salt: bytes(kdfJson.salt, 'kdf.salt', 16), iterations: kdfJson.iterations as number };
	try {
		validateKdfParams(kdf);
	} catch {
		throw bad('kdf out of range');
	}
	if (!Array.isArray(journalJson.entries)) throw bad('entries must be a list');
	const entries = journalJson.entries.map((v: unknown, i): JournalEntry => {
		const entryJson = object(v, `entries[${i}]`, ['path', 'staged', 'before']);
		if (typeof entryJson.path !== 'string' || entryJson.path === '') throw bad(`entries[${i}].path must be a path`);
		const staged = nonNegative(entryJson.staged, `entries[${i}].staged`, true);
		if (entryJson.before === null) return { path: entryJson.path, staged, before: null };
		const beforeJson = object(entryJson.before, `entries[${i}].before`, ['size', 'mtimeMs', 'fp']);
		return {
			path: entryJson.path,
			staged,
			before: {
				size: nonNegative(beforeJson.size, `entries[${i}].before.size`, true),
				mtimeMs: nonNegative(beforeJson.mtimeMs, `entries[${i}].before.mtimeMs`, false),
				fp: bytes(beforeJson.fp, `entries[${i}].before.fp`, FP_LENGTH),
			},
		};
	});
	return { version: 1, op: journalJson.op as OpKind, kdf, check: bytes(journalJson.check, 'check', CHECK_LENGTH), entries };
}

export function serializeJournal(j: Journal): Uint8Array {
	const json = {
		version: j.version,
		op: j.op,
		kdf: { salt: toBase64(j.kdf.salt), iterations: j.kdf.iterations },
		check: toBase64(j.check),
		entries: j.entries.map((e) => ({
			path: e.path,
			staged: e.staged,
			before: e.before && { size: e.before.size, mtimeMs: e.before.mtimeMs, fp: toBase64(e.before.fp) },
		})),
	};
	return utf8Encode(JSON.stringify(json, null, 1) + '\n');
}
