/**
 * Lock (design sections 9, 11): encrypt every in-scope plaintext file, one transaction. Locked files are
 * never re-encrypted and files over MAX_ENCRYPT_BYTES stay as they are.
 */
import { decryptFile, encryptFile } from '../file-codec';
import { buildFooter } from '../footer/footer';
import { bytesEqual } from '../format/bytes';
import { fingerprint, runTransaction, type Change } from '../txn/engine';
import { declineNewPassword, openVault, type AskPassword, type ConfirmNewPassword, type HeldKey } from './open-vault';
import { configChange, configOutdated, withVault, type OpContext } from './prepare';

export interface LockResult {
	encrypted: number;
	/** In-scope files left as plaintext because they are over 100 MiB. */
	tooLarge: string[];
	/** True when the vault was locked under a confirmed new password (design section 6). */
	newPassword: boolean;
	/** True when this lock set the vault's first password. */
	setup: boolean;
	/** The keys the lock used, or null when it had nothing to do and opened nothing. */
	key: HeldKey | null;
}

export interface LockOptions {
	/** Lets a fully unlocked vault lock under a password that isn't its current one; see ConfirmNewPassword. */
	confirmNewPassword?: ConfirmNewPassword;
	/** Keys already derived, tried before asking (design section 13, M4b). */
	held?: HeldKey | null;
}

export async function lockVault(ctx: OpContext, ask: AskPassword, options: LockOptions = {}): Promise<LockResult> {
	return withVault(ctx, async ({ config, configStat, scan }) => {
		const tooLarge = scan.tooLarge.map((f) => f.path);
		if (scan.toEncrypt.length === 0 && config.kdf && config.check) return { encrypted: 0, tooLarge, newPassword: false, setup: false, key: null };

		const opened = await openVault(ctx.store, config, scan, ask, options.confirmNewPassword ?? declineNewPassword, options.held);
		const changes: Change[] = scan.toEncrypt.map((f) => ({
			path: f.path,
			expect: { size: f.size, mtimeMs: f.mtimeMs },
			async produce(original) {
				const footer = f.kind === 'markdown' ? buildFooter(original!, config.footer).footer : null;
				return encryptFile(opened.keys, opened.kdf, f.path, original!, footer);
			},
			// Decrypting also recomputes the synthetic IV (ATM-2).
			async verify(staged, beforeFp) {
				const { plaintext } = await decryptFile(opened.keys, f.path, staged);
				if (!bytesEqual(await fingerprint(opened.keys, plaintext), beforeFp!)) throw new Error('staged copy does not decrypt to the original');
			},
		}));
		if (configOutdated(config, opened.kdf, opened.check)) changes.push(configChange(configStat, { ...config, kdf: opened.kdf, check: opened.check }));
		await runTransaction(ctx.store, 'lock', opened, changes, ctx);
		return { encrypted: scan.toEncrypt.length, tooLarge, newPassword: opened.newPassword, setup: opened.setup, key: { kdf: opened.kdf, keys: opened.keys, check: opened.check } };
	});
}
