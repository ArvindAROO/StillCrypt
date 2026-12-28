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
	const o = v as Json;
	for (const k of Object.keys(o)) if (!keys.includes(k)) throw bad(`unknown key ${what}.${k}`);
	for (const k of keys) if (!(k in o)) throw bad(`missing ${what}.${k}`);
	return o;
}

function bytes(v: unknown, what: string, length: number): Uint8Array {
	if (typeof v !== 'string') throw bad(`${what} must be base64`);
	let b: Uint8Array;
	try {
		b = fromBase64Strict(v);
	} catch {
		throw bad(`${what} must be base64`);
	}
	if (b.length !== length) throw bad(`${what} must be ${length} bytes`);
	return b;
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
	const o = object(raw, 'journal', ['version', 'op', 'kdf', 'check', 'entries']);
	if (o.version !== 1) throw bad('version must be 1');
	if (!OPS.includes(o.op as OpKind)) throw bad('unknown op');
	const k = object(o.kdf, 'kdf', ['salt', 'iterations']);
	const kdf: KdfParams = { salt: bytes(k.salt, 'kdf.salt', 16), iterations: k.iterations as number };
	try {
		validateKdfParams(kdf);
	} catch {
		throw bad('kdf out of range');
	}
	if (!Array.isArray(o.entries)) throw bad('entries must be a list');
	const entries = o.entries.map((v: unknown, i): JournalEntry => {
		const e = object(v, `entries[${i}]`, ['path', 'staged', 'before']);
		if (typeof e.path !== 'string' || e.path === '') throw bad(`entries[${i}].path must be a path`);
		const staged = nonNegative(e.staged, `entries[${i}].staged`, true);
		if (e.before === null) return { path: e.path, staged, before: null };
		const b = object(e.before, `entries[${i}].before`, ['size', 'mtimeMs', 'fp']);
		return {
			path: e.path,
			staged,
			before: {
				size: nonNegative(b.size, `entries[${i}].before.size`, true),
				mtimeMs: nonNegative(b.mtimeMs, `entries[${i}].before.mtimeMs`, false),
				fp: bytes(b.fp, `entries[${i}].before.fp`, FP_LENGTH),
			},
		};
	});
	return { version: 1, op: o.op as OpKind, kdf, check: bytes(o.check, 'check', CHECK_LENGTH), entries };
}

export function serializeJournal(j: Journal): Uint8Array {
	const o = {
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
	return utf8Encode(JSON.stringify(o, null, 1) + '\n');
}
