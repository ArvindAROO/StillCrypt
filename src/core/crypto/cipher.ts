import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { IV_LENGTH, TAG_LENGTH } from '../constants';
import { StillCryptError } from '../errors';
import { bufferOf, bytesEqual, concatBytes } from '../format/bytes';
import { encodeAad, parsePayload } from '../format/payload';
import type { KdfParams, VaultKeys } from './keys';

const subtle = (): SubtleCrypto => crypto.subtle;

/** First 12 bytes of HMAC-SHA256(K_iv, aad || plaintext) (FORMAT.md section 6), streamed: no copy of the plaintext. */
function syntheticIv(keys: VaultKeys, aad: Uint8Array, plaintext: Uint8Array): Uint8Array {
	return hmac.create(sha256, keys.iv).update(aad).update(plaintext).digest().slice(0, IV_LENGTH);
}

/** The 34-byte header (AAD || IV) and the sealed bytes, kept apart so containers can join them in one copy. */
export async function sealParts(
	keys: VaultKeys,
	p: KdfParams,
	plaintext: Uint8Array,
): Promise<{ header: Uint8Array; sealed: Uint8Array }> {
	const aad = encodeAad(p);
	const iv = syntheticIv(keys, aad, plaintext);
	const sealed = await subtle().encrypt(
		{ name: 'AES-GCM', iv: bufferOf(iv), additionalData: bufferOf(aad), tagLength: TAG_LENGTH * 8 },
		keys.enc,
		bufferOf(plaintext),
	);
	return { header: concatBytes(aad, iv), sealed: new Uint8Array(sealed) };
}

/** Deterministic AES-256-GCM: the same keys, params and plaintext always give the same bytes. */
export async function sealPayload(keys: VaultKeys, p: KdfParams, plaintext: Uint8Array): Promise<Uint8Array> {
	const { header, sealed } = await sealParts(keys, p, plaintext);
	return concatBytes(header, sealed);
}

/** Decrypts and re-checks the synthetic IV (FORMAT.md section 8). */
export async function openPayload(keys: VaultKeys, payload: Uint8Array): Promise<Uint8Array> {
	const { aad, iv, sealed } = parsePayload(payload);
	let plaintext: Uint8Array;
	try {
		plaintext = new Uint8Array(
			await subtle().decrypt(
				{ name: 'AES-GCM', iv: bufferOf(iv), additionalData: bufferOf(aad), tagLength: TAG_LENGTH * 8 },
				keys.enc,
				bufferOf(sealed),
			),
		);
	} catch {
		throw new StillCryptError('DECRYPT_FAILED', 'wrong password or damaged file');
	}
	if (!bytesEqual(syntheticIv(keys, aad, plaintext), iv)) {
		throw new StillCryptError('IV_MISMATCH', 'synthetic IV does not match the content');
	}
	return plaintext;
}
