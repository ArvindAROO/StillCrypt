import { CHECK_MESSAGE, DEFAULT_ITERATIONS, HKDF_INFO, MAX_ITERATIONS, MIN_ITERATIONS, SALT_LENGTH } from '../constants';
import { StillCryptError } from '../errors';
import { bufferOf, utf8Encode } from '../format/bytes';

/** Password-hashing parameters; stored in every payload header (FORMAT.md sections 3, 5). */
export interface KdfParams {
	readonly salt: Uint8Array;
	readonly iterations: number;
}

/** Subkeys derived from the root key (FORMAT.md section 4). */
export interface VaultKeys {
	readonly enc: CryptoKey;
	/**
	 * Raw bytes, unlike the others: the synthetic IV uses a streaming HMAC (@noble/hashes) so large
	 * files are never copied into one AAD || plaintext buffer (memory rule, design section 5).
	 */
	readonly iv: Uint8Array;
	readonly fp: CryptoKey;
	readonly check: CryptoKey;
}

const subtle = (): SubtleCrypto => crypto.subtle;

export function validateKdfParams(p: KdfParams): void {
	if (p.salt.length !== SALT_LENGTH) throw new StillCryptError('BAD_HEADER', 'salt must be 16 bytes');
	if (!Number.isInteger(p.iterations) || p.iterations < MIN_ITERATIONS || p.iterations > MAX_ITERATIONS) {
		throw new StillCryptError('BAD_ITERATIONS', 'PBKDF2 iterations out of range');
	}
}

export function newKdfParams(): KdfParams {
	return { salt: crypto.getRandomValues(new Uint8Array(SALT_LENGTH)), iterations: DEFAULT_ITERATIONS };
}

/** PBKDF2-HMAC-SHA256 over the NFC-normalized UTF-8 password; 32 bytes. */
export async function deriveRootKey(password: string, p: KdfParams): Promise<Uint8Array> {
	validateKdfParams(p);
	const material = await subtle().importKey('raw', bufferOf(utf8Encode(password.normalize('NFC'))), 'PBKDF2', false, [
		'deriveBits',
	]);
	const bits = await subtle().deriveBits(
		{ name: 'PBKDF2', hash: 'SHA-256', salt: bufferOf(p.salt), iterations: p.iterations },
		material,
		256,
	);
	return new Uint8Array(bits);
}

export async function deriveSubkeys(root: Uint8Array): Promise<VaultKeys> {
	const ikm = await subtle().importKey('raw', bufferOf(root), 'HKDF', false, ['deriveKey', 'deriveBits']);
	const hkdf = (info: string): HkdfParams => ({
		name: 'HKDF',
		hash: 'SHA-256',
		salt: new Uint8Array(0),
		info: bufferOf(utf8Encode(info)),
	});
	const hmacKey = (info: string) =>
		subtle().deriveKey(hkdf(info), ikm, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']);
	const [enc, iv, fp, check] = await Promise.all([
		subtle().deriveKey(hkdf(HKDF_INFO.enc), ikm, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
		subtle().deriveBits(hkdf(HKDF_INFO.iv), ikm, 256).then((bits) => new Uint8Array(bits)),
		hmacKey(HKDF_INFO.fp),
		hmacKey(HKDF_INFO.check),
	]);
	return { enc, iv, fp, check };
}

export async function deriveVaultKeys(password: string, p: KdfParams): Promise<VaultKeys> {
	return deriveSubkeys(await deriveRootKey(password, p));
}

/** HMAC-SHA256(K_check, "stillcrypt-check"), stored in stillcrypt.json (FORMAT.md section 12). */
export async function computeCheck(keys: VaultKeys): Promise<Uint8Array> {
	return new Uint8Array(await subtle().sign('HMAC', keys.check, bufferOf(utf8Encode(CHECK_MESSAGE))));
}
