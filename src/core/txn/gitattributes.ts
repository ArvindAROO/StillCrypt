/**
 * The vault's .gitattributes (design section 12, M5a and M5b decisions). Every commit from the panel first makes
 * sure it has StillCrypt's lines:
 * - `* -text`: Git never rewrites line endings (core.autocrlf on Windows would change stored bytes).
 * - `stillcrypt.json -merge`: Git never merges stillcrypt.json line by line; Pull merges it field by field.
 * A file with only StillCrypt's lines (an M5a vault has just the first) is StillCrypt's own and gets the missing
 * ones appended. A file with rules of its own is never edited; the panel shows the lines to add instead.
 */
import { utf8Encode } from '../format/bytes';
import type { FileStore } from '../ports';
import { writeAtomic } from './paths';

const GITATTRIBUTES = '.gitattributes';
export const GITATTRIBUTES_LINES = ['* -text', 'stillcrypt.json -merge'];

/** 'ok' also for StillCrypt's own file that still lacks a line: the next commit adds it. */
export type GitattributesState = 'ok' | 'missing' | 'other-rules';

export interface Gitattributes {
	state: GitattributesState;
	/** StillCrypt's lines the file doesn't have. */
	missing: string[];
}

interface Read extends Gitattributes {
	bytes: Uint8Array | null;
	text: string;
}

async function read(store: FileStore): Promise<Read> {
	if (!(await store.stat(GITATTRIBUTES))) return { state: 'missing', missing: [...GITATTRIBUTES_LINES], bytes: null, text: '' };
	const bytes = await store.read(GITATTRIBUTES);
	const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
	const lines = text.split('\n').map((l) => l.replace(/\r$/, '').trim()).filter((l) => l !== '');
	const missing = GITATTRIBUTES_LINES.filter((l) => !lines.includes(l));
	const own = lines.every((l) => GITATTRIBUTES_LINES.includes(l));
	return { state: own || missing.length === 0 ? 'ok' : 'other-rules', missing, bytes, text };
}

export async function readGitattributes(store: FileStore): Promise<Gitattributes> {
	const { state, missing } = await read(store);
	return { state, missing };
}

/** Creates the file, or completes StillCrypt's own; a file with other rules stays as it is. Resolves to the state afterwards. */
export async function ensureGitattributes(store: FileStore): Promise<Gitattributes> {
	const r = await read(store);
	if (r.state === 'other-rules' || r.missing.length === 0) return { state: r.state, missing: r.missing };
	const eol = r.text.includes('\r\n') ? '\r\n' : '\n';
	const lead = r.text === '' || r.text.endsWith('\n') ? '' : eol;
	const added = utf8Encode(lead + r.missing.map((l) => l + eol).join(''));
	const before = r.bytes ?? new Uint8Array(0);
	const out = new Uint8Array(before.length + added.length);
	out.set(before);
	out.set(added, before.length);
	await writeAtomic(store, GITATTRIBUTES, out);
	return { state: 'ok', missing: [] };
}
