import { describe, expect, it } from 'vitest';
import {
	bytesEqual,
	concatBytes,
	fromBase64Strict,
	readUint32BE,
	toBase64,
	toHex,
	utf8Decode,
	utf8Encode,
	wrapBase64,
	writeUint32BE,
} from '../../../src/core/format/bytes';

describe('bytes helpers', () => {
	it('encodes uint32 big-endian', () => {
		expect([...writeUint32BE(600000)]).toEqual([0x00, 0x09, 0x27, 0xc0]);
		expect(readUint32BE(writeUint32BE(10_000_000), 0)).toBe(10_000_000);
		expect(readUint32BE(new Uint8Array([9, 0xff, 0xff, 0xff, 0xff]), 1)).toBe(0xffffffff);
	});

	it('accepts canonical base64 only', () => {
		expect([...fromBase64Strict('YQ==')]).toEqual([0x61]);
		expect(fromBase64Strict('')).toEqual(new Uint8Array(0));
		for (const bad of ['YQ', 'YR==', 'Y Q==', 'YQ==\n', '****', 'YQ=']) {
			expect(() => fromBase64Strict(bad), bad).toThrow(expect.objectContaining({ code: 'BAD_BASE64' }));
		}
	});

	it('round-trips base64', () => {
		const b = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255]);
		expect(fromBase64Strict(toBase64(b))).toEqual(b);
		expect(toBase64(new Uint8Array([0xfb, 0xff]))).toBe('+/8=');
	});

	it('wraps at 76 characters', () => {
		const lines = wrapBase64('A'.repeat(200));
		expect(lines.map((l) => l.length)).toEqual([76, 76, 48]);
		expect(wrapBase64('A'.repeat(76))).toEqual(['A'.repeat(76)]);
		expect(wrapBase64('')).toEqual([]);
	});

	it('bytesEqual compares content', () => {
		expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
		expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
		expect(bytesEqual(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
	});

	it('concatenates and hex-encodes', () => {
		expect(concatBytes(new Uint8Array([1]), new Uint8Array(0), new Uint8Array([2, 3]))).toEqual(new Uint8Array([1, 2, 3]));
		expect(toHex(new Uint8Array([0, 15, 255]))).toBe('000fff');
	});

	it('UTF-8 decoding is fatal on invalid input', () => {
		expect(utf8Decode(utf8Encode('Café ☕'))).toBe('Café ☕');
		expect(() => utf8Decode(new Uint8Array([0xff, 0xfe]))).toThrow();
	});
});
