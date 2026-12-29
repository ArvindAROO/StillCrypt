/**
 * Recovery after a crash (design section 11, ATM-3). Idempotent: it can itself be interrupted and run again.
 * - No COMMITTED: roll back. The originals were never touched.
 * - COMMITTED: roll forward, renaming each staged file still present over its original.
 * - An original that no longer matches the journal is a conflict. With the password, one whose
 *   bytes are unchanged (only its mtime moved) is safe to replace; anything else stops recovery,
 *   unless the caller chose to skip conflicts, which leaves those originals as they are.
 */
import { computeCheck, deriveVaultKeys } from '../crypto/keys';
import { StillCryptError } from '../errors';
import { CONFIG_PATH } from '../config/config';
import { bytesEqual } from '../format/bytes';
import type { FileStore, Host } from '../ports';
import { cleanUp, fingerprint, rollBack, rollForward, type TxnOptions } from './engine';
import { ensureGitignored } from './gitignore';
import { parseJournal, type JournalEntry } from './journal';
import { acquireOpLock } from './op-lock';
import { assertSafeWorkDir, COMMITTED_PATH, JOURNAL_PATH, STAGING_DIR, stagedPath, TMP_DIR } from './paths';

export type RecoverResult = { kind: 'nothing' } | { kind: 'rolled-back' } | { kind: 'rolled-forward'; skipped: string[] };

export interface RecoverOptions {
	/** Asked only when an original no longer matches the journal. */
	askPassword?: () => Promise<string>;
	/** Leave conflicting originals as they are and finish. */
	skipConflicts?: boolean;
	onProgress?: TxnOptions['onProgress'];
}

export async function recoverVault(store: FileStore, host: Host, opts: RecoverOptions = {}): Promise<RecoverResult> {
	const [hasJournal, hasStaging, hasTmp] = await Promise.all([JOURNAL_PATH, STAGING_DIR, TMP_DIR].map((p) => store.exists(p)));
	if (!hasJournal && !hasStaging && !hasTmp) return { kind: 'nothing' };
	await assertSafeWorkDir(store);
	const release = await acquireOpLock(store, host);
	try {
		// Only a temp folder: an atomic write that never got as far as an operation (the .gitignore
		// guard of an op that then refused, or a crash before the first journal). Nothing to report.
		if (!hasJournal && !hasStaging) {
			await store.removeDir(TMP_DIR);
			return { kind: 'nothing' };
		}
		await ensureGitignored(store);
		if (!(await store.exists(COMMITTED_PATH))) {
			await rollBack(store);
			return { kind: 'rolled-back' };
		}
		const journal = parseJournal(await store.read(JOURNAL_PATH));

		let keys: Awaited<ReturnType<typeof deriveVaultKeys>> | undefined;
		const resolve = async (e: JournalEntry): Promise<boolean> => {
			if (!opts.askPassword || !e.before) return false;
			if (!keys) {
				const k = await deriveVaultKeys(await opts.askPassword(), journal.kdf);
				if (!bytesEqual(await computeCheck(k), journal.check)) {
					throw new StillCryptError(
						'WRONG_PASSWORD',
						'wrong password: recovery needs the password in use when the unfinished operation began (for a password change, the password from before the change, or after a lock with a new password, the new one)',
					);
				}
				keys = k;
			}
			const s = await store.stat(e.path);
			if (!s || s.kind !== 'file') return false;
			return bytesEqual(await fingerprint(keys, await store.read(e.path)), e.before.fp);
		};

		const conflicts = await rollForward(store, journal, { resolve, onProgress: opts.onProgress });
		if (conflicts.includes(CONFIG_PATH)) {
			// Its staged copy carries the kdf and check the swapped files are under: skipping it would leave
			// the config disagreeing with them, and every later operation refusing.
			throw new StillCryptError(
				'RECOVERY_CONFLICT',
				`${CONFIG_PATH} changed since the unfinished operation began, and skipping it would leave the settings and password ` +
					'disagreeing with the files. Put back the version from before and run recovery again, giving the password if asked.',
				conflicts,
			);
		}
		if (conflicts.length > 0 && journal.op === 'passwd') {
			// Skipping would leave those files under the old password and the rest under the new one.
			throw new StillCryptError(
				'RECOVERY_CONFLICT',
				`changed since the unfinished password change began, or their staged copy was lost: ${conflicts.join(', ')}. ` +
					'A password change cannot leave files behind, or the vault would have two passwords. Restore those files ' +
					'(for example with git checkout) and run recovery again, giving the old password if asked.',
				conflicts,
			);
		}
		if (conflicts.length > 0 && !opts.skipConflicts) {
			throw new StillCryptError(
				'RECOVERY_CONFLICT',
				`changed since the unfinished operation began, or their staged copy was lost, so recovery stopped: ${conflicts.join(', ')}`,
				conflicts,
			);
		}
		for (const e of journal.entries) if (conflicts.includes(e.path)) await store.remove(stagedPath(e.staged));
		await cleanUp(store, journal.entries);
		return { kind: 'rolled-forward', skipped: conflicts };
	} finally {
		await release();
	}
}
