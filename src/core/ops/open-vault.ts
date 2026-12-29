/**
 * The password check (design section 6, ENC-6), before anything changes: decrypt an existing locked
 * file, else compare against `check` in stillcrypt.json, else this is first setup. While nothing is
 * encrypted, a password that doesn't match `check` can become the new one if the caller confirms it.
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

/**
 * Asked when a fully unlocked vault's password doesn't match `check`. Resolves true when the person
 * confirmed locking with this password as the new one (the panel: typed it again under a warning; the
 * CLI: --new-password). Only for lock.
 */
export type ConfirmNewPassword = (password: string) => Promise<boolean>;

/** Lock's default: a password that isn't the current one is refused as NOT_CURRENT_PASSWORD. */
export const declineNewPassword: ConfirmNewPassword = () => Promise.resolve(false);

/**
 * Keys already derived for one kdf, held by the panel while "Remember until Obsidian closes" is on (design
 * section 13, M4b decisions). Never the password. openVault checks them exactly as it would a password.
 */
export interface HeldKey {
	readonly kdf: KdfParams;
	readonly keys: VaultKeys;
	readonly check: Uint8Array;
}

const sameKdf = (a: KdfParams, b: KdfParams): boolean => a.iterations === b.iterations && bytesEqual(a.salt, b.salt);

export interface OpenedVault {
	keys: VaultKeys;
	kdf: KdfParams;
	check: Uint8Array;
	setup: boolean;
	/** True when a confirmed new password replaced the vault's old one, under a new salt. */
	newPassword: boolean;
}

/** If this many locked files all fail to decrypt, the password is wrong (or every one is damaged). */
const PASSWORD_PROBES = 3;

/** The vault has never had a password: no locked files and no kdf in the config. */
export const needsSetup = (config: VaultConfig, scan: ScanResult): boolean => scan.kdfGroups.length === 0 && !config.kdf;

/** At least 12 characters, counted as code points of the NFC form (so U+00E9 counts once, whether typed as one code point or as "e" plus a combining accent). */
const isStrongPassword = (password: string): boolean => [...password.normalize('NFC')].length >= MIN_PASSWORD_LENGTH;

export function assertStrongPassword(password: string): void {
	if (!isStrongPassword(password)) {
		throw new StillCryptError('WEAK_PASSWORD', `the password must be at least ${MIN_PASSWORD_LENGTH} characters`);
	}
}

export async function openVault(
	store: FileStore,
	config: VaultConfig,
	scan: ScanResult,
	ask: AskPassword,
	confirmNewPassword?: ConfirmNewPassword,
	held?: HeldKey | null,
): Promise<OpenedVault> {
	const group = scan.kdfGroups[0];
	const setup = needsSetup(config, scan);
	const kdf: KdfParams = group ? { salt: fromBase64Strict(group.salt), iterations: group.iterations } : (config.kdf ?? newKdfParams());
	// A held key is tried as a password would be; anything that doesn't fit falls through to asking.
	if (held && !setup && sameKdf(held.kdf, kdf) && (await opens(store, config, scan, held.keys, held.check))) {
		return { keys: held.keys, kdf, check: held.check, setup: false, newPassword: false };
	}
	const password = await ask(setup);
	if (setup) assertStrongPassword(password);
	const keys = await deriveVaultKeys(password, kdf);
	const check = await computeCheck(keys);

	if (scan.encrypted.length > 0) {
		const tried = scan.encrypted.slice(0, PASSWORD_PROBES);
		for (const f of tried) {
			try {
				await decryptFile(keys, f.path, await store.read(f.path));
				return { keys, kdf, check, setup, newPassword: false };
			} catch (e) {
				if (!(e instanceof StillCryptError)) throw e;
			}
		}
		throw new StillCryptError('WRONG_PASSWORD', `wrong password (or every file tried is damaged: ${tried.map((f) => f.path).join(', ')})`);
	}
	// Only reached with nothing encrypted (the probes above return or throw); said again so an edit there can't open this up.
	if (scan.encrypted.length === 0 && config.check && !bytesEqual(config.check, check)) {
		// Unlock and passwd never offer a new password: there it's simply wrong.
		if (!confirmNewPassword) throw new StillCryptError('WRONG_PASSWORD', 'wrong password');
		// Nothing is encrypted, so the old password protects nothing on disk: lock can start over under a
		// new salt. Strength is checked first, so nobody is asked to confirm a password that would be refused.
		if (!isStrongPassword(password)) {
			throw new StillCryptError(
				'WEAK_PASSWORD',
				`this isn't the vault's current password, and a new one needs at least ${MIN_PASSWORD_LENGTH} characters`,
			);
		}
		if (!(await confirmNewPassword(password))) {
			throw new StillCryptError('NOT_CURRENT_PASSWORD', "this isn't the vault's current password");
		}
		const newKdf = newKdfParams();
		const newKeys = await deriveVaultKeys(password, newKdf);
		return { keys: newKeys, kdf: newKdf, check: await computeCheck(newKeys), setup: false, newPassword: true };
	}
	return { keys, kdf, check, setup, newPassword: false };
}

/** True when these keys open the vault: a locked file decrypts (up to PASSWORD_PROBES tried), or, with none, the check matches. */
async function opens(store: FileStore, config: VaultConfig, scan: ScanResult, keys: VaultKeys, check: Uint8Array): Promise<boolean> {
	if (scan.encrypted.length === 0) return config.check !== null && bytesEqual(config.check, check);
	for (const f of scan.encrypted.slice(0, PASSWORD_PROBES)) {
		try {
			await decryptFile(keys, f.path, await store.read(f.path));
			return true;
		} catch (e) {
			if (!(e instanceof StillCryptError)) throw e;
		}
	}
	return false;
}
