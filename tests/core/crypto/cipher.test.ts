import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { openPayload, sealParts } from '../../../src/core/crypto/cipher';
import { deriveVaultKeys, newKdfParams, type VaultKeys } from '../../../src/core/crypto/keys';
import { StillCryptError } from '../../../src/core/errors';
import { bufferOf, bytesEqual, concatBytes, toBase64, utf8Encode } from '../../../src/core/format/bytes';
import { encodeAad, parsePayload } from '../../../src/core/format/payload';
import { keysFor, loadVectors } from '../../helpers/vectors';

/** The whole payload, as a container holds it. */
async function sealPayload(keys: VaultKeys, p: Parameters<typeof sealParts>[1], plaintext: Uint8Array): Promise<Uint8Array> {
	const { header, sealed } = await sealParts(keys, p, plaintext);
	return concatBytes(header, sealed);
}

const v = loadVectors();
const params = { salt: v.kdf.salt, iterations: v.kdf.iterations };
let keys: VaultKeys;

beforeAll(async () => {
	keys = await deriveVaultKeys(v.password, params);
});

describe('payload header (FORMAT.md sections 5, 13)', () => {
	it('encodes the 22-byte AAD', () => {
		const aad = encodeAad(params);
		expect(aad).toHaveLength(22);
		expect([...aad.slice(0, 6)]).toEqual([1, 1, 0x00, 0x09, 0x27, 0xc0]);
		expect(aad.slice(6)).toEqual(v.kdf.salt);
	});

	it('parses a vector payload', () => {
		const p = parsePayload(v.cases[0]!.payload);
		expect(p.params.iterations).toBe(600000);
		expect(p.params.salt).toEqual(v.kdf.salt);
		expect(p.iv).toEqual(v.cases[0]!.iv);
		expect(p.sealed).toHaveLength(16);
	});

	it('rejects short payloads, unknown versions and suites', () => {
		const good = v.cases[0]!.payload;
		expect(() => parsePayload(good.slice(0, 49))).toThrow(expect.objectContaining({ code: 'BAD_HEADER' }));
		const badVersion = good.slice();
		badVersion[0] = 2;
		expect(() => parsePayload(badVersion)).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_VERSION' }));
		const badSuite = good.slice();
		badSuite[1] = 2;
		expect(() => parsePayload(badSuite)).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_SUITE' }));
		const badIterations = good.slice();
		badIterations[2] = 0xff;
		expect(() => parsePayload(badIterations)).toThrow(expect.objectContaining({ code: 'BAD_ITERATIONS' }));
	});
});

describe('seal and open (FORMAT.md sections 6-8)', () => {
	it.each(v.cases)('seals $name exactly like the reference', async (c) => {
		expect(toBase64(await sealPayload(await keysFor(v.password, c.params), c.params, c.plaintext))).toBe(c.payload_b64);
	});

	it.each(v.cases)('opens $name', async (c) => {
		expect(await openPayload(await keysFor(v.password, c.params), c.payload)).toEqual(c.plaintext);
	});

	it('the KDF-override case really uses different params', async () => {
		const c = v.cases.find((x) => x.name === 'md-kdf-override')!;
		expect(c.params.iterations).toBe(600001);
		await expect(openPayload(keys, c.payload)).rejects.toMatchObject({ code: 'DECRYPT_FAILED' });
	});

	it('rejects a wrong password', async () => {
		const other = await deriveVaultKeys('wrong password!!', params);
		await expect(openPayload(other, v.cases[1]!.payload)).rejects.toMatchObject({ code: 'DECRYPT_FAILED' });
	});

	it('rejects any single flipped byte', async () => {
		const p = v.cases[1]!.payload;
		for (let i = 0; i < p.length; i++) {
			const t = p.slice();
			t[i] = t[i]! ^ 1;
			await expect(openPayload(keys, t), `byte ${i}`).rejects.toBeInstanceOf(StillCryptError);
		}
	});

	it('detects a payload whose IV is not the synthetic one', async () => {
		const aad = encodeAad(params);
		const iv = crypto.getRandomValues(new Uint8Array(12));
		const sealed = new Uint8Array(
			await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: bufferOf(aad) }, keys.enc, bufferOf(utf8Encode('hi'))),
		);
		await expect(openPayload(keys, concatBytes(aad, iv, sealed))).rejects.toMatchObject({ code: 'IV_MISMATCH' });
	});

	it('a different salt gives different bytes for the same note', async () => {
		const other = newKdfParams();
		const otherKeys = await deriveVaultKeys(v.password, other);
		const a = await sealPayload(keys, params, utf8Encode('same'));
		const b = await sealPayload(otherKeys, other, utf8Encode('same'));
		expect(bytesEqual(a, b)).toBe(false);
	});

	it('round-trips, repeats and separates arbitrary bytes', async () => {
		await fc.assert(
			fc.property(fc.uint8Array({ maxLength: 4096 }), fc.uint8Array({ maxLength: 4096 }), async (a, b) => {
				const sa = await sealPayload(keys, params, a);
				expect(await openPayload(keys, sa)).toEqual(a);
				expect(await sealPayload(keys, params, a)).toEqual(sa);
				if (!bytesEqual(a, b)) {
					expect(sa.slice(22, 34)).not.toEqual((await sealPayload(keys, params, b)).slice(22, 34));
				}
			}),
			{ numRuns: 200 },
		);
	});

	it('handles an 8 MiB attachment', async () => {
		const big = new Uint8Array(8 * 1024 * 1024).map((_, i) => (i * 31) & 255);
		expect(await openPayload(keys, await sealPayload(keys, params, big))).toEqual(big);
	}, 30_000);
});
