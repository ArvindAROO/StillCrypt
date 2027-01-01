/**
 * The shared start of every operation (design section 11 steps 1 and 3): take the op lock, keep
 * .stillcrypt/ out of Git, read the config, scan, and refuse while anything is wrong.
 */
import { CONFIG_PATH, readConfig, serializeConfig, type VaultConfig } from '../config/config';
import { StillCryptError } from '../errors';
import { bytesEqual } from '../format/bytes';
import type { FileStat, FileStore, Host } from '../ports';
import { describeProblem, scanVault, type ScanResult } from '../state';
import type { Change, TxnOptions } from '../txn/engine';
import { ensureGitignored } from '../txn/gitignore';
import { acquireOpLock } from '../txn/op-lock';
import { assertSafeWorkDir, JOURNAL_PATH } from '../txn/paths';

export interface OpContext {
	store: FileStore;
	host: Host;
	signal?: AbortSignal;
	onProgress?: TxnOptions['onProgress'];
}

export interface Prepared {
	config: VaultConfig;
	configStat: FileStat | null;
	scan: ScanResult;
}

export async function withVault<T>(ctx: OpContext, run: (p: Prepared) => Promise<T>): Promise<T> {
	const { store } = ctx;
	await assertSafeWorkDir(store);
	const release = await acquireOpLock(store, ctx.host);
	try {
		await ensureGitignored(store);
		const configStat = await store.stat(CONFIG_PATH);
		const { config } = await readConfig(store);
		const scan = await scanVault(store, config);
		if (scan.state === 'recovering') throw new StillCryptError('RECOVERY_NEEDED', 'an earlier operation did not finish; run recovery first');
		if (scan.problems.length > 0) {
			throw new StillCryptError('VAULT_PROBLEMS', `the vault has problems, so nothing was changed: ${scan.problems.map(describeProblem).join('; ')}`);
		}
		return await run({ config, configStat, scan });
	} finally {
		await release();
	}
}

/**
 * The op lock without the config read and the scan, for what must work while stillcrypt.json is broken or the
 * scan finds problems (Discard, Restore: each can be the fix). A journal still refuses: recovery comes first.
 */
export async function withOpLock<T>(ctx: OpContext, run: () => Promise<T>): Promise<T> {
	const { store } = ctx;
	await assertSafeWorkDir(store);
	const release = await acquireOpLock(store, ctx.host);
	try {
		await ensureGitignored(store);
		if (await store.exists(JOURNAL_PATH)) throw new StillCryptError('RECOVERY_NEEDED', 'an earlier operation did not finish; run recovery first');
		return await run();
	} finally {
		await release();
	}
}

/** A change that writes stillcrypt.json, created or replaced, as one more file of the transaction. */
export function configChange(configStat: FileStat | null, next: VaultConfig): Change {
	const bytes = serializeConfig(next);
	return {
		path: CONFIG_PATH,
		expect: configStat && { size: configStat.size, mtimeMs: configStat.mtimeMs },
		produce: () => Promise.resolve(bytes),
		verify: (staged) => (bytesEqual(staged, bytes) ? Promise.resolve() : Promise.reject(new Error('staged config differs'))),
	};
}

/** True when stillcrypt.json doesn't yet hold these kdf and check values. */
export function configOutdated(config: VaultConfig, kdf: { salt: Uint8Array; iterations: number }, check: Uint8Array): boolean {
	return (
		!config.kdf ||
		!config.check ||
		!bytesEqual(config.kdf.salt, kdf.salt) ||
		config.kdf.iterations !== kdf.iterations ||
		!bytesEqual(config.check, check)
	);
}
