import { beforeAll, describe, expect, it } from 'vitest';
import { deriveVaultKeys, type VaultKeys } from '../../src/core/crypto/keys';
import { decryptFile, encryptFile, KDF_PROBE_BYTES, peekKdfParams, readKdfParams } from '../../src/core/file-codec';
import { toBase64, utf8Decode, utf8Encode } from '../../src/core/format/bytes';
import { keysFor, loadVectors } from '../helpers/vectors';
import { StillCryptError } from '../../src/core/errors';
import { isLocked } from '../../src/core/format/container';

const v = loadVectors();
const params = { salt: v.kdf.salt, iterations: v.kdf.iterations };
let keys: VaultKeys;

beforeAll(async () => {
	keys = await deriveVaultKeys(v.password, params);
});

describe('file codec', () => {
	it.each(v.cases)('builds $name byte-identical to the reference', async (c) => {
		expect(toBase64(await encryptFile(await keysFor(v.password, c.params), c.params, c.path, c.plaintext, c.footer))).toBe(c.file_b64);
	});

	it.each(v.cases)('decrypts $name to the exact original bytes and footer', async (c) => {
		expect(await decryptFile(await keysFor(v.password, c.params), c.path, c.file)).toEqual({ plaintext: c.plaintext, footer: c.footer });
	});

	it.each(v.cases.filter((c) => c.path.endsWith('.md')))('survives CRLF conversion of $name', async (c) => {
		const crlf = utf8Encode(utf8Decode(c.file).replace(/\n/g, '\r\n'));
		expect(await decryptFile(await keysFor(v.password, c.params), c.path, crlf)).toEqual({ plaintext: c.plaintext, footer: c.footer });
	});

	it('reads KDF params without the password', () => {
		for (const c of v.cases) {
			expect(readKdfParams(c.path, c.file)).toEqual(c.params);
		}
	});

	it('refuses a footer on an attachment', async () => {
		await expect(encryptFile(keys, params, 'a.png', new Uint8Array(1), '[[x]]')).rejects.toMatchObject({
			code: 'BAD_CONTAINER',
		});
	});

	it('a Markdown file read as an attachment path fails cleanly', async () => {
		const c = v.cases.find((x) => x.name === 'md-ascii-lf')!;
		await expect(decryptFile(keys, 'renamed.txt', c.file)).rejects.toMatchObject({ code: 'BAD_CONTAINER' });
	});

	it('a locked note still decrypts after being renamed or moved', async () => {
		const c = v.cases.find((x) => x.name === 'md-with-footer')!;
		expect((await decryptFile(keys, 'Elsewhere/Renamed.md', c.file)).plaintext).toEqual(c.plaintext);
	});

	it.each(v.reject)('reject vector $name ($reason) is refused', async (r) => {
		expect(isLocked(r.path, r.file)).toBe(r.locked);
		const attempt = async () => {
			const p = readKdfParams(r.path, r.file);
			return decryptFile(await keysFor(v.password, p), r.path, r.file);
		};
		await expect(attempt()).rejects.toBeInstanceOf(StillCryptError);
	});

	it.each(v.cases)('peeks $name\'s KDF params from the first bytes only', (c) => {
		expect(peekKdfParams(c.path, c.file.subarray(0, KDF_PROBE_BYTES))).toEqual(c.params);
	});

	it('peeking needs the full first base64 line', () => {
		const c = v.cases.find((x) => x.name === 'md-long')!;
		expect(() => peekKdfParams(c.path, c.file.subarray(0, 40))).toThrow(expect.objectContaining({ code: 'BAD_CONTAINER' }));
	});

	it('future container versions are locked but unsupported', async () => {
		const r = v.reject.find((x) => x.name === 'future-container')!;
		expect(() => readKdfParams(r.path, r.file)).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_VERSION' }));
		const a = v.reject.find((x) => x.name === 'att-future-magic')!;
		expect(() => readKdfParams(a.path, a.file)).toThrow(expect.objectContaining({ code: 'UNSUPPORTED_VERSION' }));
	});
});
