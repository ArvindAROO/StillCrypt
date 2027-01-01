/**
 * Restore stillcrypt.json from Git (design sections 9 and 12, M5b decisions): the last committed version, also
 * when the last commit that touched it deleted it. Only when the file is missing, and only when that version's
 * password parameters match the locked files' headers: a config under another salt would make the vault look
 * broken. Takes the op lock; scan problems don't block it (a missing config can be what they are about).
 */
import { CONFIG_PATH, parseConfig } from '../config/config';
import { CONFIG_MAX } from '../constants';
import { StillCryptError } from '../errors';
import { toBase64 } from '../format/bytes';
import type { GitRunner } from '../ports';
import { scanVault } from '../state';
import { writeAtomic } from '../txn/paths';
import { withOpLock, type OpContext } from './prepare';

export async function restoreConfig(ctx: OpContext, git: GitRunner): Promise<{ sha: string }> {
	return withOpLock(ctx, async () => {
		if (await ctx.store.exists(CONFIG_PATH)) throw new StillCryptError('CONFIG_PRESENT', 'stillcrypt.json is already there');
		const found = await git.lastCommitted(CONFIG_PATH, CONFIG_MAX);
		if (!found) throw new StillCryptError('NOT_IN_HISTORY', 'no commit has stillcrypt.json');
		const config = parseConfig(found.bytes);
		const scan = await scanVault(ctx.store, config);
		const salt = config.kdf && toBase64(config.kdf.salt);
		if (scan.kdfGroups.some((g) => g.salt !== salt || g.iterations !== config.kdf?.iterations)) {
			throw new StillCryptError('CONFIG_MISMATCH', `stillcrypt.json in commit ${found.sha} is for another password than the locked files, so it wasn't restored`);
		}
		await writeAtomic(ctx.store, CONFIG_PATH, found.bytes);
		return { sha: found.sha };
	});
}
