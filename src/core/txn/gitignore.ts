/**
 * Keeps .stillcrypt/ out of Git (owner, 2026-12-28): staging holds plaintext during an unlock, and
 * a crash can leave it behind until recovery runs. Every operation checks the vault's .gitignore
 * before it writes anything else, and appends the line if it is missing.
 */
import { concatBytes, utf8Encode } from '../format/bytes';
import type { FileStore } from '../ports';
import { writeAtomic } from './paths';

const GITIGNORE = '.gitignore';
const LINE = '.stillcrypt/';
const PRESENT = new Set(['.stillcrypt/', '.stillcrypt', '/.stillcrypt/', '/.stillcrypt']);

/** True if it wrote the file. */
export async function ensureGitignored(store: FileStore): Promise<boolean> {
	const s = await store.stat(GITIGNORE);
	const original = s ? await store.read(GITIGNORE) : new Uint8Array(0);
	// Decoded only to look; the file's own bytes (a BOM, odd encodings) are kept as they are.
	const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(original);
	if (text.split('\n').some((line) => PRESENT.has(line.replace(/\r$/, '').trim()))) return false;
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const sep = text === '' || text.endsWith('\n') ? '' : eol;
	await writeAtomic(store, GITIGNORE, concatBytes(original, utf8Encode(`${sep}${LINE}${eol}`)));
	if (s) await store.setMode(GITIGNORE, s.mode);
	return true;
}
