/**
 * Unlock (design sections 9, 11): decrypt every locked file whatever the scope rules say, carrying links
 * renamed in the footer while locked back into the note (design section 8, LNK-5). The config keeps its
 * kdf and check, so the next lock reuses the salt and unchanged notes come back byte-identical.
 */
import { decryptFile } from '../file-codec';
import { applyFooterRenames, type RenameReport } from '../footer/renames';
import { containerKindFor } from '../format/container';
import { bytesEqual } from '../format/bytes';
import { fingerprint, runTransaction, type Change } from '../txn/engine';
import { openVault, type AskPassword, type HeldKey } from './open-vault';
import { configChange, configOutdated, withVault, type OpContext } from './prepare';

export interface UnlockResult {
	decrypted: number;
	renamed: Array<{ path: string; renames: Array<{ from: string; to: string }> }>;
	/** Notes decrypted unchanged because their footer edits couldn't be mapped back. */
	footerReports: Array<{ path: string; reason: RenameReport }>;
	/** The keys the unlock used, or null when nothing was locked. */
	key: HeldKey | null;
}

export interface UnlockOptions {
	/** Keys already derived, tried before asking (design section 13, M4b). */
	held?: HeldKey | null;
}

export async function unlockVault(ctx: OpContext, ask: AskPassword, options: UnlockOptions = {}): Promise<UnlockResult> {
	return withVault(ctx, async ({ config, configStat, scan }) => {
		if (scan.encrypted.length === 0) return { decrypted: 0, renamed: [], footerReports: [], key: null };

		const opened = await openVault(ctx.store, config, scan, ask, undefined, options.held);
		const renamed: UnlockResult['renamed'] = [];
		const footerReports: UnlockResult['footerReports'] = [];
		const changes: Change[] = scan.encrypted.map((f) => {
			let producedFp: Uint8Array | undefined;
			return {
				path: f.path,
				expect: { size: f.size, mtimeMs: f.mtimeMs },
				async produce(original) {
					const { plaintext, footer } = await decryptFile(opened.keys, f.path, original!);
					let out = plaintext;
					if (containerKindFor(f.path) === 'markdown') {
						const r = applyFooterRenames(plaintext, footer, config.footer);
						if (r.kind === 'renamed') {
							out = r.plaintext;
							renamed.push({ path: f.path, renames: r.renames.map(({ from, to }) => ({ from, to })) });
						} else if (r.kind === 'report') footerReports.push({ path: f.path, reason: r.reason });
					}
					producedFp = await fingerprint(opened.keys, out);
					return out;
				},
				async verify(staged) {
					if (!bytesEqual(await fingerprint(opened.keys, staged), producedFp!)) throw new Error('staged copy differs from the decrypted file');
				},
			};
		});
		if (configOutdated(config, opened.kdf, opened.check)) changes.push(configChange(configStat, { ...config, kdf: opened.kdf, check: opened.check }));
		await runTransaction(ctx.store, 'unlock', opened, changes, ctx);
		return { decrypted: scan.encrypted.length, renamed, footerReports, key: { kdf: opened.kdf, keys: opened.keys, check: opened.check } };
	});
}
