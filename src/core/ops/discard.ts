/**
 * Discard from the panel (design section 12, M5b decisions): every change in the vault folder goes back to the
 * last commit. Changed and deleted files are restored by git; new files (staged or not) go to the system trash
 * first, so nothing is lost for good, and if the trash refuses one, Git is never touched. Works locked, unlocked,
 * mixed or with a broken stillcrypt.json: the files come back as committed, which is ciphertext, so an unlocked
 * vault ends up Locked. Nothing outside the vault folder is touched.
 */
import { StillCryptError } from '../errors';
import type { GitChange, GitRunner } from '../ports';
import { withOpLock, type OpContext } from './prepare';

export type DiscardResult = { kind: 'nothing' } | { kind: 'discarded'; changes: GitChange[] };

export async function discardVault(ctx: OpContext, git: GitRunner, trash: (path: string) => Promise<void>): Promise<DiscardResult> {
	return withOpLock(ctx, async () => {
		if (!(await git.repo())?.hasCommits) throw new StillCryptError('NO_COMMITS', 'this branch has no commits yet');
		const changes = await git.changes();
		if (changes.length === 0) return { kind: 'nothing' };
		for (const { code, path } of changes) {
			// Staged and then deleted: nothing on disk to keep.
			if (code !== 'A' || !(await ctx.store.exists(path))) continue;
			try {
				await trash(path);
			} catch (e) {
				const why = e instanceof Error ? e.message : String(e);
				throw new StillCryptError('TRASH_FAILED', `${path} could not be moved to the trash (${why}), so nothing was discarded`, [path]);
			}
		}
		await git.discardTracked();
		return { kind: 'discarded', changes };
	});
}
