/**
 * Password change (design section 11, ENC-7). While unlocked only stillcrypt.json changes. While locked
 * or mixed, one transaction re-encrypts every locked file under a new salt and key, keeping each
 * plaintext footer exactly as it is on disk, so renames made while locked still carry back on
 * unlock. Plaintext files stay plaintext. Fingerprints use the current key.
 */
import { computeCheck, deriveVaultKeys, newKdfParams } from '../crypto/keys';
import { StillCryptError } from '../errors';
import { decryptFile, encryptFile } from '../file-codec';
import { bytesEqual } from '../format/bytes';
import { fingerprint, runTransaction, type Change } from '../txn/engine';
import { assertStrongPassword, needsSetup, openVault, type HeldKey } from './open-vault';
import { configChange, withVault, type OpContext } from './prepare';

export interface PasswdResult {
	reencrypted: number;
	/** The new keys. */
	key: HeldKey;
}

export async function changePassword(ctx: OpContext, current: () => Promise<string>, next: () => Promise<string>): Promise<PasswdResult> {
	return withVault(ctx, async ({ config, configStat, scan }) => {
		if (needsSetup(config, scan)) throw new StillCryptError('NO_PASSWORD_SET', 'this vault has no password yet; lock it to set one');
		const old = await openVault(ctx.store, config, scan, () => current());
		const password = await next();
		assertStrongPassword(password);
		const kdf = newKdfParams();
		const keys = await deriveVaultKeys(password, kdf);
		const check = await computeCheck(keys);

		const changes: Change[] = scan.encrypted.map((f) => {
			let plainFp: Uint8Array | undefined;
			return {
				path: f.path,
				expect: { size: f.size, mtimeMs: f.mtimeMs },
				async produce(original) {
					const { plaintext, footer } = await decryptFile(old.keys, f.path, original!);
					plainFp = await fingerprint(old.keys, plaintext);
					return encryptFile(keys, kdf, f.path, plaintext, footer);
				},
				async verify(staged) {
					const { plaintext } = await decryptFile(keys, f.path, staged);
					if (!bytesEqual(await fingerprint(old.keys, plaintext), plainFp!)) throw new Error('staged copy does not decrypt to the original');
				},
			};
		});
		changes.push(configChange(configStat, { ...config, kdf, check }));
		await runTransaction(ctx.store, 'passwd', old, changes, ctx);
		return { reencrypted: scan.encrypted.length, key: { kdf, keys, check } };
	});
}
