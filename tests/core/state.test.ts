import { beforeAll, describe, expect, it } from 'vitest';
import { defaultConfig, type VaultConfig } from '../../src/core/config/config';
import type { KdfParams, VaultKeys } from '../../src/core/crypto/keys';
import { encryptFile, KDF_PROBE_BYTES } from '../../src/core/file-codec';
import { toBase64, utf8Encode } from '../../src/core/format/bytes';
import { MAX_ENCRYPT_BYTES } from '../../src/core/constants';
import { describeProblem, scanVault } from '../../src/core/state';
import { memoryStore } from '../helpers/memory-store';
import { keysFor } from '../helpers/vectors';

const PASSWORD = 'correct horse battery staple';
const A: KdfParams = { salt: utf8Encode('stillcrypt-salt1'), iterations: 600_000 };
const B: KdfParams = { salt: utf8Encode('stillcrypt-salt2'), iterations: 600_000 };
let keysA: VaultKeys;
let keysB: VaultKeys;
const lockA = (path: string, text: string) => encryptFile(keysA, A, path, utf8Encode(text), null);
const pk = ({ path, kind }: { path: string; kind: string }) => ({ path, kind });
const config = (over: Partial<VaultConfig> = {}): VaultConfig => ({ ...defaultConfig(), ...over });

beforeAll(async () => {
	[keysA, keysB] = await Promise.all([keysFor(PASSWORD, A), keysFor(PASSWORD, B)]);
}, 30_000);

describe('scanVault', () => {
	it('a vault of plaintext is unlocked and lists the notes to encrypt', async () => {
		const r = await scanVault(memoryStore({ 'a.md': '# A', 'b/c.md': '# C', 'x.png': 'png' }), config());
		expect(r.state).toBe('unlocked');
		expect(r.toEncrypt.map(pk)).toEqual([
			{ path: 'a.md', kind: 'markdown' },
			{ path: 'b/c.md', kind: 'markdown' },
		]);
		expect(r.encrypted.map((e) => e.path)).toEqual([]);
		expect(r.problems).toEqual([]);
	});

	it('keeps each entry\'s size and mtime for the transaction', async () => {
		const store = memoryStore({ 'a.md': await lockA('a.md', '# A'), 'n.md': '# N' });
		const walked: Record<string, { size: number; mtimeMs: number }> = {};
		for await (const e of store.walk(() => false)) walked[e.path] = { size: e.size, mtimeMs: e.mtimeMs };
		const r = await scanVault(store, config());
		expect(r.toEncrypt[0]).toEqual({ path: 'n.md', kind: 'markdown', ...walked['n.md'] });
		expect(r.encrypted[0]).toEqual({ path: 'a.md', ...walked['a.md'] });
	});

	it('the test store walks folder by folder, as the Node store does', async () => {
		const paths: string[] = [];
		for await (const e of memoryStore({ 'a-c.md': '', 'a/b.md': '' }).walk(() => false)) paths.push(e.path);
		expect(paths).toEqual(['a/b.md', 'a-c.md']);
	});

	it('an empty vault is unlocked', async () => {
		expect((await scanVault(memoryStore({}), config())).state).toBe('unlocked');
	});

	it('is locked when only excluded notes are plaintext', async () => {
		const store = memoryStore({ 'a.md': await lockA('a.md', '# A'), 'Public/p.md': '# P' });
		const r = await scanVault(store, config({ scope: { mode: 'exclude', patterns: ['Public/**'] } }));
		expect(r.state).toBe('locked');
		expect(r.encrypted.map((e) => e.path)).toEqual(['a.md']);
		expect(r.kdfGroups).toEqual([{ salt: toBase64(A.salt), iterations: 600_000, count: 1, example: 'a.md' }]);
	});

	it('is mixed with a locked file and an in-scope plaintext note', async () => {
		const r = await scanVault(memoryStore({ 'a.md': await lockA('a.md', '# A'), 'new.md': '# New' }), config());
		expect(r.state).toBe('mixed');
		expect(r.toEncrypt.map(pk)).toEqual([{ path: 'new.md', kind: 'markdown' }]);
	});

	it('is recovering while a journal exists, and still reports everything else', async () => {
		const r = await scanVault(memoryStore({ '.stillcrypt/journal.json': '{}', 'a.md': '# A' }), config());
		expect(r.state).toBe('recovering');
		expect(r.toEncrypt.map(pk)).toEqual([{ path: 'a.md', kind: 'markdown' }]);
	});

	it('lists locked files that the rules no longer cover', async () => {
		const store = memoryStore({ 'Public/p.md': await lockA('Public/p.md', '# P') });
		const r = await scanVault(store, config({ scope: { mode: 'exclude', patterns: ['Public/**'] } }));
		expect(r.encrypted.map((e) => e.path)).toEqual(['Public/p.md']);
		expect(r.encryptedOutOfScope).toEqual(['Public/p.md']);
		expect(r.state).toBe('locked');
	});

	it('reports files locked with different salts', async () => {
		const store = memoryStore({ 'a.md': await lockA('a.md', '# A'), 'b.md': await encryptFile(keysB, B, 'b.md', utf8Encode('# B'), null) });
		const r = await scanVault(store, config());
		expect(r.problems).toEqual([{ kind: 'mixed-salts' }]);
		expect(r.kdfGroups.map((g) => g.salt)).toEqual([toBase64(A.salt), toBase64(B.salt)]);
	});

	it('reports a config whose kdf differs from the files', async () => {
		const store = memoryStore({ 'a.md': await lockA('a.md', '# A') });
		expect((await scanVault(store, config({ kdf: B, check: new Uint8Array(32) }))).problems).toEqual([{ kind: 'config-mismatch' }]);
		expect((await scanVault(store, config({ kdf: A, check: new Uint8Array(32) }))).problems).toEqual([]);
		expect((await scanVault(store, config())).problems).toEqual([]);
	});

	it('reports damaged and future-version files without throwing, and counts them as encrypted', async () => {
		const store = memoryStore({
			'fake.md': '```stillcrypt-v1\nnot base64!\n```\n',
			'future.md': '```stillcrypt-v2\nAAAA\n```\n',
			'empty.md': '',
		});
		const r = await scanVault(store, config());
		expect(r.problems).toEqual([
			{ kind: 'damaged-header', path: 'fake.md' },
			{ kind: 'damaged-header', path: 'future.md' },
		]);
		expect(r.encrypted.map((e) => e.path)).toEqual(['fake.md', 'future.md']);
		expect(r.toEncrypt.map(pk)).toEqual([{ path: 'empty.md', kind: 'markdown' }]);
		expect(r.state).toBe('mixed');
	});

	it('an unknown cipher suite is a damaged header too', async () => {
		const locked = await lockA('x.md', '# X');
		const text = new TextDecoder().decode(locked);
		const b64 = text.split('\n')[1]!;
		const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
		bytes[1] = 2;
		const forged = text.replace(b64, btoa(String.fromCharCode(...bytes)));
		const r = await scanVault(memoryStore({ 'x.md': forged }), config());
		expect(r.problems).toEqual([{ kind: 'damaged-header', path: 'x.md' }]);
		expect(describeProblem(r.problems[0]!)).toBe('damaged header: x.md');
	});

	describe('attachmentsOff: what turning attachments on would add', () => {
		it('counts in-scope plaintext that is not Markdown, leaving out excluded and locked files', async () => {
			const store = memoryStore({ 'a.md': '# A', 'x.png': 'png', 'Public/y.pdf': 'pdf', 'z.png': await lockA('z.png', 'png') });
			const r = await scanVault(store, config({ scope: { mode: 'exclude', patterns: ['Public/'] } }));
			expect(r.attachmentsOff).toBe(1);
		});

		it('is 0 when attachments are already on', async () => {
			const r = await scanVault(memoryStore({ 'a.md': '# A', 'x.png': 'png' }), config({ attachments: true }));
			expect(r.attachmentsOff).toBe(0);
		});
	});

	describe('files over the size limit (2026-12-28)', () => {
		// The walk reports sizes; fake them so the test needs no 100 MiB of memory.
		const sized = (files: Record<string, string | Uint8Array>, sizes: Record<string, number>) => {
			const store = memoryStore(files);
			const walk = store.walk.bind(store);
			store.walk = async function* (skipDir) {
				for await (const e of walk(skipDir)) yield { ...e, size: sizes[e.path] ?? e.size };
			};
			return store;
		};

		it('leaves in-scope plaintext over 100 MiB as it is, and lists it', async () => {
			expect(MAX_ENCRYPT_BYTES).toBe(100 * 1024 * 1024);
			const store = sized({ 'ok.md': '# ok', 'edge.md': '# edge', 'huge.md': '# huge' }, { 'edge.md': MAX_ENCRYPT_BYTES, 'huge.md': MAX_ENCRYPT_BYTES + 1 });
			const r = await scanVault(store, config());
			expect(r.toEncrypt.map(pk)).toEqual([
				{ path: 'edge.md', kind: 'markdown' },
				{ path: 'ok.md', kind: 'markdown' },
			]);
			expect(r.tooLarge).toEqual([{ path: 'huge.md', kind: 'markdown', size: MAX_ENCRYPT_BYTES + 1 }]);
			expect(r.problems).toEqual([]);
		});

		it('only counts files the rules cover', async () => {
			const store = sized({ 'video.mp4': 'x', 'Public/big.md': '# b' }, { 'video.mp4': 5e9, 'Public/big.md': 5e9 });
			const r = await scanVault(store, config({ scope: { mode: 'exclude', patterns: ['Public/**'] } }));
			expect(r.tooLarge).toEqual([]);
			const on = await scanVault(store, config({ attachments: true }));
			expect(on.tooLarge).toEqual([
				{ path: 'Public/big.md', kind: 'markdown', size: 5e9 },
				{ path: 'video.mp4', kind: 'attachment', size: 5e9 },
			]);
		});

		it('a vault whose only plaintext is too large counts as locked', async () => {
			const locked = await encryptFile(keysA, A, 'a.md', utf8Encode('# A'), null);
			const r = await scanVault(sized({ 'a.md': locked, 'huge.md': '# h' }, { 'huge.md': 2e8 }), config());
			expect(r.state).toBe('locked');
		});

		it('an encrypted file over the limit is still an encrypted file', async () => {
			const locked = await encryptFile(keysA, A, 'a.md', utf8Encode('# A'), null);
			const r = await scanVault(sized({ 'a.md': locked }, { 'a.md': 2e8 }), config());
			expect(r.encrypted.map((e) => e.path)).toEqual(['a.md']);
			expect(r.tooLarge).toEqual([]);
		});
	});

	it('reports a file it cannot read instead of failing the scan', async () => {
		const store = memoryStore({ 'a.md': '# A', 'locked-out.md': '# L' });
		const readHead = store.readHead.bind(store);
		store.readHead = (p, n) => (p === 'locked-out.md' ? Promise.reject(new Error('EACCES')) : readHead(p, n));
		const r = await scanVault(store, config());
		expect(r.problems).toEqual([{ kind: 'unreadable', path: 'locked-out.md' }]);
		expect(r.toEncrypt.map(pk)).toEqual([{ path: 'a.md', kind: 'markdown' }]);
	});

	it('skips a file that disappears during the scan', async () => {
		const store = memoryStore({ 'a.md': '# A', 'gone.md': '# G' });
		const readHead = store.readHead.bind(store);
		const exists = store.exists.bind(store);
		store.readHead = (p, n) => (p === 'gone.md' ? Promise.reject(new Error('ENOENT')) : readHead(p, n));
		store.exists = (p) => (p === 'gone.md' ? Promise.resolve(false) : exists(p));
		const r = await scanVault(store, config());
		expect(r.problems).toEqual([]);
		expect(r.toEncrypt.map(pk)).toEqual([{ path: 'a.md', kind: 'markdown' }]);
	});

	it('reports folders the walk could not list', async () => {
		const store = memoryStore({ 'a.md': '# A' });
		const walk = store.walk.bind(store);
		store.walk = async function* (skipDir) {
			yield* walk(skipDir);
			yield { path: 'Private', size: 0, mtimeMs: 0, unreadable: true };
		};
		expect((await scanVault(store, config())).problems).toEqual([{ kind: 'unreadable', path: 'Private' }]);
	});

	it('reads only file heads and never enters always-excluded folders', async () => {
		const store = memoryStore({ 'a.md': await lockA('a.md', '# A'), 'b.md': '# B', '.git/HEAD': 'ref', '.obsidian/app.json': '{}' });
		await scanVault(store, config());
		expect(store.reads).toEqual([]);
		expect(store.headReads.every(([, n]) => n <= KDF_PROBE_BYTES)).toBe(true);
		expect(store.headReads.map(([p]) => p)).toEqual(['a.md', 'b.md']);
		expect(store.skipped).toEqual(['.git', '.obsidian']);
	});
});
