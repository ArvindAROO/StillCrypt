import { describe, expect, it } from 'vitest';
import {
	computeCheck,
	deriveRootKey,
	deriveVaultKeys,
	newKdfParams,
	validateKdfParams,
} from '../../../src/core/crypto/keys';
import { hex } from '@scure/base';
import { toBase64 } from '../../../src/core/format/bytes';

const toHex = (b: Uint8Array) => hex.encode(b);
import { loadVectors } from '../../helpers/vectors';

const v = loadVectors();
const params = { salt: v.kdf.salt, iterations: v.kdf.iterations };

describe('key derivation (FORMAT.md sections 2-4, 12)', () => {
	it('root key matches the Python reference', async () => {
		expect(toHex(await deriveRootKey(v.password, params))).toBe(v.root_hex);
	});

	it('NFD and NFC passwords derive the same root', async () => {
		expect(v.password_nfd).not.toBe(v.password);
		expect(await deriveRootKey(v.password_nfd, params)).toEqual(await deriveRootKey(v.password, params));
	});

	it('check value matches the Python reference', async () => {
		expect(toBase64(await computeCheck(await deriveVaultKeys(v.password, params)))).toBe(v.check_b64);
	});

	it('a different password gives a different check value', async () => {
		const other = await computeCheck(await deriveVaultKeys('another long password', params));
		expect(toBase64(other)).not.toBe(v.check_b64);
	});

	it('validates KDF params', () => {
		expect(() => validateKdfParams({ salt: new Uint8Array(15), iterations: 600000 })).toThrow(
			expect.objectContaining({ code: 'BAD_HEADER' }),
		);
		expect(() => validateKdfParams({ salt: new Uint8Array(16), iterations: 599999 })).toThrow(
			expect.objectContaining({ code: 'BAD_ITERATIONS' }),
		);
		expect(() => validateKdfParams({ salt: new Uint8Array(16), iterations: 10_000_001 })).toThrow(
			expect.objectContaining({ code: 'BAD_ITERATIONS' }),
		);
		expect(() => validateKdfParams({ salt: new Uint8Array(16), iterations: 600000.5 })).toThrow(
			expect.objectContaining({ code: 'BAD_ITERATIONS' }),
		);
	});

	it('derivation refuses invalid params', async () => {
		await expect(deriveRootKey(v.password, { salt: new Uint8Array(8), iterations: 600000 })).rejects.toMatchObject({
			code: 'BAD_HEADER',
		});
	});

	it('new params are random and default', () => {
		const a = newKdfParams();
		const b = newKdfParams();
		expect(a.iterations).toBe(600000);
		expect(a.salt).toHaveLength(16);
		expect(a.salt).not.toEqual(b.salt);
	});

	it('Web Crypto subkeys cannot be exported; the IV key is 32 raw bytes for streaming HMAC', async () => {
		const keys = await deriveVaultKeys(v.password, params);
		for (const k of [keys.enc, keys.fp, keys.check]) expect(k.extractable).toBe(false);
		expect(keys.enc.algorithm.name).toBe('AES-GCM');
		expect(keys.check.algorithm.name).toBe('HMAC');
		expect(keys.iv).toBeInstanceOf(Uint8Array);
		expect(keys.iv).toHaveLength(32);
	});
});
