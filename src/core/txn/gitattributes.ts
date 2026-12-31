/**
 * Keeps Git from rewriting line endings (design section 12, M5a decisions): every commit from the panel first
 * makes sure the vault's .gitattributes has `* -text`. Without it, core.autocrlf on Windows would change stored
 * bytes. A file that already has rules of its own is never edited; the panel shows the line to add instead.
 */
import { utf8Encode } from '../format/bytes';
import type { FileStore } from '../ports';
import { writeAtomic } from './paths';

const GITATTRIBUTES = '.gitattributes';
const LINE = '* -text';

export type GitattributesState = 'ok' | 'missing' | 'other-rules';

export async function readGitattributes(store: FileStore): Promise<GitattributesState> {
	if (!(await store.stat(GITATTRIBUTES))) return 'missing';
	const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await store.read(GITATTRIBUTES));
	return text.split('\n').some((line) => line.replace(/\r$/, '').trim() === LINE) ? 'ok' : 'other-rules';
}

/** Creates the file when it is missing; otherwise leaves it as it is. Resolves to its state afterwards. */
export async function ensureGitattributes(store: FileStore): Promise<GitattributesState> {
	const state = await readGitattributes(store);
	if (state !== 'missing') return state;
	await writeAtomic(store, GITATTRIBUTES, utf8Encode(`${LINE}\n`));
	return 'ok';
}
