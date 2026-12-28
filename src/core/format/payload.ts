import { AAD_LENGTH, FORMAT_VERSION, HEADER_LENGTH, SUITE_V1, TAG_LENGTH } from '../constants';
import { type KdfParams, validateKdfParams } from '../crypto/keys';
import { StillCryptError } from '../errors';
import { concatBytes, readUint32BE, writeUint32BE } from './bytes';

export interface ParsedPayload {
	readonly params: KdfParams;
	readonly aad: Uint8Array;
	readonly iv: Uint8Array;
	readonly sealed: Uint8Array;
}

/** version || suite || iterations (uint32 BE) || salt: the 22 authenticated header bytes (FORMAT.md section 5). */
export function encodeAad(p: KdfParams): Uint8Array {
	validateKdfParams(p);
	return concatBytes(new Uint8Array([FORMAT_VERSION, SUITE_V1]), writeUint32BE(p.iterations), p.salt);
}

/** The 34-byte header only (version, suite, KDF params, IV); enough to group files by vault. */
export function parseHeader(bytes: Uint8Array): Omit<ParsedPayload, 'sealed'> {
	if (bytes.length < HEADER_LENGTH) throw new StillCryptError('BAD_HEADER', 'payload header too short');
	if (bytes[0] !== FORMAT_VERSION) throw new StillCryptError('UNSUPPORTED_VERSION', 'unsupported format version');
	if (bytes[1] !== SUITE_V1) throw new StillCryptError('UNSUPPORTED_SUITE', 'unsupported cipher suite');
	const params: KdfParams = { iterations: readUint32BE(bytes, 2), salt: bytes.slice(6, AAD_LENGTH) };
	validateKdfParams(params);
	return { params, aad: bytes.slice(0, AAD_LENGTH), iv: bytes.slice(AAD_LENGTH, HEADER_LENGTH) };
}

export function parsePayload(bytes: Uint8Array): ParsedPayload {
	if (bytes.length < HEADER_LENGTH + TAG_LENGTH) throw new StillCryptError('BAD_HEADER', 'payload too short');
	// subarray, not slice: the sealed part can be most of a large attachment.
	return { ...parseHeader(bytes), sealed: bytes.subarray(HEADER_LENGTH) };
}
