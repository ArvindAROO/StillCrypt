/**
 * Saving the "This vault" settings (design section 13, M4b decisions): the scope rules, attachments and
 * footer options in stillcrypt.json. Only while nothing is encrypted, since locked files keep the settings
 * they were locked with. Takes the op lock so it can't overlap an operation, keeps kdf and check exactly as
 * they are, and replaces the file atomically. Scan problems don't block it: changing the scope can be the fix.
 */
import { CONFIG_PATH, parseConfig, readConfig, serializeConfig, type VaultConfig } from '../config/config';
import { StillCryptError } from '../errors';
import { bytesEqual } from '../format/bytes';
import { scanVault } from '../state';
import { ensureGitignored } from '../txn/gitignore';
import { acquireOpLock } from '../txn/op-lock';
import { assertSafeWorkDir, JOURNAL_PATH, writeAtomic } from '../txn/paths';
import type { OpContext } from './prepare';

export type VaultSettings = Pick<VaultConfig, 'scope' | 'attachments' | 'footer'>;

const pick = (c: VaultConfig): VaultSettings => ({ scope: c.scope, attachments: c.attachments, footer: c.footer });

export async function saveVaultSettings(ctx: OpContext, update: (current: VaultSettings) => VaultSettings): Promise<{ written: boolean }> {
	const { store } = ctx;
	await assertSafeWorkDir(store);
	const release = await acquireOpLock(store, ctx.host);
	try {
		await ensureGitignored(store);
		// A journal means stillcrypt.json may be part of an unfinished transaction.
		if (await store.exists(JOURNAL_PATH)) throw new StillCryptError('RECOVERY_NEEDED', 'an earlier operation did not finish; run recovery first');
		const { config, present } = await readConfig(store);
		const scan = await scanVault(store, config);
		if (scan.encrypted.length > 0) throw new StillCryptError('VAULT_LOCKED', 'unlock the vault before changing its settings');
		const { scope, attachments, footer } = update(pick(config));
		const next: VaultConfig = { ...config, scope, attachments, footer, kdf: config.kdf, check: config.check };
		const bytes = serializeConfig(next);
		parseConfig(bytes);
		if (present && bytesEqual(await store.read(CONFIG_PATH), bytes)) return { written: false };
		await writeAtomic(store, CONFIG_PATH, bytes);
		return { written: true };
	} finally {
		await release();
	}
}
