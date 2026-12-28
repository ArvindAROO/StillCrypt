/**
 * The password check (design section 6, ENC-6), before anything changes: decrypt an existing locked
 * file, else compare against `check` in stillcrypt.json, else this is first setup.
 */
import type { VaultConfig } from '../config/config';
import { MIN_PASSWORD_LENGTH } from '../constants';
import { computeCheck, deriveVaultKeys, newKdfParams, type KdfParams, type VaultKeys } from '../crypto/keys';
import { StillCryptError } from '../errors';
import { decryptFile } from '../file-codec';
import { bytesEqual, fromBase64Strict } from '../format/bytes';
import type { FileStore } from '../ports';
import type { ScanResult } from '../state';

/** setup is true on first lock: the caller should have the password typed twice. */
export type AskPassword = (setup: boolean) => Promise<string>;

export interface OpenedVault {
	keys: VaultKeys;
	kdf: KdfParams;
	check: Uint8Array;
	setup: boolean;
}

/** If this many locked files all fail to decrypt, the password is wrong (or every one is damaged). */
const PASSWORD_PROBES = 3;

/** The vault has never had a password: no locked files and no kdf in the config. */
export const needsSetup = (config: VaultConfig, scan: ScanResult): boolean => scan.kdfGroups.length === 0 && !config.kdf;

/** At least 12 characters, counted as code points of the NFC form (so U+00E9 counts once, whether typed as one code point or as "e" plus a combining accent). */
export function assertStrongPassword(password: string): void {
	if ([...password.normalize('NFC')].length < MIN_PASSWORD_LENGTH) {
		throw new StillCryptError('WEAK_PASSWORD', `the password must be at least ${MIN_PASSWORD_LENGTH} characters`);
	}
}

export async function openVault(store: FileStore, config: VaultConfig, scan: ScanResult, ask: AskPassword): Promise<OpenedVault> {
	const group = scan.kdfGroups[0];
	const setup = needsSetup(config, scan);
	const kdf: KdfParams = group ? { salt: fromBase64Strict(group.salt), iterations: group.iterations } : (config.kdf ?? newKdfParams());
	const password = await ask(setup);
	if (setup) assertStrongPassword(password);
	const keys = await deriveVaultKeys(password, kdf);
	const check = await computeCheck(keys);

	if (scan.encrypted.length > 0) {
		const tried = scan.encrypted.slice(0, PASSWORD_PROBES);
		for (const f of tried) {
			try {
				await decryptFile(keys, f.path, await store.read(f.path));
				return { keys, kdf, check, setup };
			} catch (e) {
				if (!(e instanceof StillCryptError)) throw e;
			}
		}
		throw new StillCryptError('WRONG_PASSWORD', `wrong password (or every file tried is damaged: ${tried.map((f) => f.path).join(', ')})`);
	}
	if (config.check && !bytesEqual(config.check, check)) throw new StillCryptError('WRONG_PASSWORD', 'wrong password');
	return { keys, kdf, check, setup };
}
