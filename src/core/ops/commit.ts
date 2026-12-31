/**
 * Commit from the panel (design section 12 and its M5a decisions). Git never locks or unlocks: this runs only on
 * a Locked vault. The op lock is held from the scan to the commit, so no lock or unlock can run in between, and
 * what is checked is the index itself, not the disk: a note created between the scan and `git add` is unstaged
 * and refused. Only the vault folder is staged. The staged files are read in one pass, head only (memory rule).
 */
import { MAX_ENCRYPT_BYTES } from '../constants';
import { StillCryptError } from '../errors';
import { KDF_PROBE_BYTES, peekKdfParams } from '../file-codec';
import { isLocked } from '../format/container';
import { commitMessage } from '../git/changes';
import type { GitRunner } from '../ports';
import { compileScope, isAlwaysExcluded } from '../scope/scope';
import { ensureGitattributes } from '../txn/gitattributes';
import { withVault, type OpContext } from './prepare';

export type CommitResult =
	| { kind: 'nothing' }
	| {
			kind: 'committed';
			sha: string;
			subject: string;
			/** In-scope plaintext over 100 MiB, committed as it is (owner's decision). */
			tooLarge: string[];
	  };

/**
 * No StillCrypt file is this big: base64 with its line breaks grows a payload by about 1.37, and a footer lists
 * only the note's own links and tags. A staged file over it is plaintext by its size alone, so it isn't read.
 */
const CONTAINER_LIMIT = 3 * MAX_ENCRYPT_BYTES;

/** True when the staged head is a StillCrypt file whose header reads. */
function lockedHead(path: string, head: Uint8Array): boolean {
	if (!isLocked(path, head)) return false;
	try {
		peekKdfParams(path, head);
		return true;
	} catch (e) {
		if (e instanceof StillCryptError) return false;
		throw e;
	}
}

export async function commitVault(ctx: OpContext, git: GitRunner): Promise<CommitResult> {
	return withVault(ctx, async ({ config, scan }) => {
		if (scan.state !== 'locked') throw new StillCryptError('NOT_LOCKED', 'lock the vault first');
		await ensureGitattributes(ctx.store);
		await git.addAll();
		const staged = await git.staged();
		if (staged.length === 0) return { kind: 'nothing' };

		const scope = compileScope(config);
		const plaintext: string[] = [];
		const tooLarge: string[] = [];
		const check = staged.filter(({ code, path }) => code !== 'D' && !isAlwaysExcluded(path) && scope.kindOf(path)).map((c) => c.path);
		const heads = check.length > 0 ? await git.stagedHeads(check, KDF_PROBE_BYTES, CONTAINER_LIMIT) : new Map<string, never>();
		for (const path of check) {
			const staged = heads.get(path);
			// Nothing read back counts as plaintext: refused and unstaged, never committed unchecked.
			if (staged?.head && lockedHead(path, staged.head)) continue;
			if (staged && staged.size > MAX_ENCRYPT_BYTES) tooLarge.push(path);
			else plaintext.push(path);
		}
		if (plaintext.length > 0) {
			await git.unstage(plaintext);
			throw new StillCryptError('STAGED_PLAINTEXT', `these files would have been committed as plaintext: ${plaintext.join(', ')}`, plaintext);
		}

		const { subject, body } = commitMessage(staged);
		const sha = await git.commit(subject, body);
		return { kind: 'committed', sha, subject, tooLarge };
	});
}
