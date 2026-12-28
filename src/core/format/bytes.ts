import { base64, hex } from '@scure/base';
import { BASE64_LINE_LENGTH } from '../constants';
import { StillCryptError } from '../errors';

const encoder = new TextEncoder();
const fatalDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let offset = 0;
	for (const p of parts) {
		out.set(p, offset);
		offset += p.length;
	}
	return out;
}

/** Content comparison; constant time when the lengths match. */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
	return diff === 0;
}

export function writeUint32BE(n: number): Uint8Array {
	const out = new Uint8Array(4);
	new DataView(out.buffer).setUint32(0, n, false);
	return out;
}

export function readUint32BE(b: Uint8Array, offset: number): number {
	return new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(offset, false);
}

export function toBase64(b: Uint8Array): string {
	return base64.encode(b);
}

export function toHex(b: Uint8Array): string {
	return hex.encode(b);
}

/** Standard padded base64 in canonical form only (FORMAT.md sections 9, 13). */
export function fromBase64Strict(s: string): Uint8Array {
	let decoded: Uint8Array;
	try {
		decoded = base64.decode(s);
	} catch {
		throw new StillCryptError('BAD_BASE64', 'invalid base64');
	}
	if (toBase64(decoded) !== s) throw new StillCryptError('BAD_BASE64', 'non-canonical base64');
	return decoded;
}

export function wrapBase64(s: string): string[] {
	const lines: string[] = [];
	for (let i = 0; i < s.length; i += BASE64_LINE_LENGTH) lines.push(s.slice(i, i + BASE64_LINE_LENGTH));
	return lines;
}

export function utf8Encode(s: string): Uint8Array {
	return encoder.encode(s);
}

/** Fatal UTF-8 decode, for container text only - never for plaintext (ENC-3). */
export function utf8Decode(b: Uint8Array): string {
	return fatalDecoder.decode(b);
}

/**
 * Narrows a view to the ArrayBuffer-backed type Web Crypto's typings want. No copy: Web Crypto
 * copies its inputs itself, and copying here multiplied memory use on large files.
 */
export function bufferOf(b: Uint8Array): Uint8Array<ArrayBuffer> {
	return b.buffer instanceof ArrayBuffer ? (b as Uint8Array<ArrayBuffer>) : new Uint8Array(b);
}
