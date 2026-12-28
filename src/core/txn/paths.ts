/**
 * The working folder of every operation (design section 11). It is a dot-folder, so Obsidian and
 * the scope rules ignore it, and it is kept out of Git, because staging holds plaintext during an unlock.
 */
import { StillCryptError } from '../errors';
import type { FileStore } from '../ports';

export const WORK_DIR = '.stillcrypt';
export const OP_LOCK_PATH = '.stillcrypt/op.lock';
export const JOURNAL_PATH = '.stillcrypt/journal.json';
export const COMMITTED_PATH = '.stillcrypt/COMMITTED';
export const STAGING_DIR = '.stillcrypt/staging';
export const TMP_DIR = '.stillcrypt/tmp';

export const stagedPath = (i: number): string => `${STAGING_DIR}/${i}`;

/** A symlinked .stillcrypt would make staging write plaintext outside the vault. */
export async function assertSafeWorkDir(store: FileStore): Promise<void> {
	for (const path of [WORK_DIR, STAGING_DIR]) {
		const s = await store.stat(path);
		if (s && s.kind !== 'dir') {
			throw new StillCryptError('UNSAFE_WORKDIR', `${path} is not a plain folder (a file or a link); move it away and try again`);
		}
	}
}

/** Write to TMP_DIR, then rename over the target: readers see the old file or the new one, never half of one. */
export async function writeAtomic(store: FileStore, path: string, bytes: Uint8Array): Promise<void> {
	const tmp = `${TMP_DIR}/${path.replaceAll('/', '_')}`;
	await store.write(tmp, bytes);
	await store.rename(tmp, path);
}
