import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nodeFileStore } from '../../src/node/fs-store';
import { canSymlink, isWindows, permissionsEnforced } from '../helpers/platform';

let root: string;
const put = (rel: string, data: string | Uint8Array) => {
	mkdirSync(join(root, rel, '..'), { recursive: true });
	writeFileSync(join(root, rel), data);
};
const walk = async (skipDir: (d: string) => boolean = () => false) => {
	const out = [];
	for await (const e of nodeFileStore(root).walk(skipDir)) out.push(e);
	return out;
};

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'stillcrypt-store-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('nodeFileStore', () => {
	it('walks regular files as sorted POSIX paths with size and mtime', async () => {
		put('b.md', 'bb');
		put('a/z.md', 'z');
		put('a/b/c.md', 'ccc');
		put('A.md', '');
		const entries = await walk();
		expect(entries.map((e) => e.path)).toEqual(['A.md', 'a/b/c.md', 'a/z.md', 'b.md']);
		expect(entries.find((e) => e.path === 'a/b/c.md')?.size).toBe(3);
		expect(entries.every((e) => e.mtimeMs > 0)).toBe(true);
	});

	it('leaves out everything under a folder that skipDir rejects', async () => {
		put('.git/objects/x', 'x');
		put('n.md', 'n');
		const asked: string[] = [];
		const entries = await walk((d) => (asked.push(d), d === '.git'));
		expect(entries.map((e) => e.path)).toEqual(['n.md']);
		expect(asked).toEqual(['.git']);
	});

	// Proves the folder is never even opened: listing it would fail. Needs POSIX permissions.
	it.skipIf(!permissionsEnforced)('never opens a folder that skipDir rejects', async () => {
		put('.git/objects/x', 'x');
		put('n.md', 'n');
		chmodSync(join(root, '.git'), 0o000);
		try {
			const entries = await walk((d) => d === '.git' || d.endsWith('/.git'));
			expect(entries.map((e) => e.path)).toEqual(['n.md']);
		} finally {
			chmodSync(join(root, '.git'), 0o755);
		}
	});

	it.skipIf(!canSymlink)('skips symlinks and special files without following them', async () => {
		put('real/a.md', 'a');
		put('outside/secret.md', 's');
		symlinkSync(join(root, 'real/a.md'), join(root, 'link.md'));
		symlinkSync(join(root, 'outside'), join(root, 'dirlink'));
		// Git for Windows' mkfifo only fakes a pipe as a regular file (pipe.md.lnk), so make one only where pipes exist.
		const fifo = isWindows ? null : spawnSync('mkfifo', [join(root, 'pipe.md')]);
		const entries = await walk((d) => d === 'outside');
		expect(entries.map((e) => e.path)).toEqual(['real/a.md']);
		if (fifo?.status === 0) expect(entries.some((e) => e.path === 'pipe.md')).toBe(false);
	});

	it('reads heads, whole files and existence', async () => {
		put('big.bin', new Uint8Array(1_000_000).fill(7));
		put('small.md', '0123456789');
		const store = nodeFileStore(root);
		expect((await store.readHead('big.bin', 128)).length).toBe(128);
		expect(new TextDecoder().decode(await store.readHead('small.md', 128))).toBe('0123456789');
		expect((await store.read('big.bin')).length).toBe(1_000_000);
		expect(await store.exists('small.md')).toBe(true);
		expect(await store.exists('nope.md')).toBe(false);
	});

	it.skipIf(!permissionsEnforced)('reports an unreadable folder as an entry instead of throwing', async () => {
		put('Private/a.md', 'a');
		put('b.md', 'b');
		chmodSync(join(root, 'Private'), 0o000);
		try {
			const entries = await walk();
			expect(entries).toEqual([
				{ path: 'Private', size: 0, mtimeMs: 0, unreadable: true },
				expect.objectContaining({ path: 'b.md' }),
			]);
		} finally {
			chmodSync(join(root, 'Private'), 0o755);
		}
	});

	it('exists is false when a parent is a file, not a folder', async () => {
		put('.stillcrypt', 'not a folder');
		expect(await nodeFileStore(root).exists('.stillcrypt/journal.json')).toBe(false);
	});

	it('refuses paths that leave the vault', async () => {
		const store = nodeFileStore(root);
		await expect(store.read('../x')).rejects.toThrow(/outside the vault/);
		await expect(store.readHead('a/../../x', 1)).rejects.toThrow(/outside the vault/);
		await expect(store.exists('/etc/passwd')).rejects.toThrow(/outside the vault/);
	});

	describe('write side', () => {
		const bytes = (t: string) => new TextEncoder().encode(t);

		it('write creates parent folders and replaces; read returns the bytes', async () => {
			const store = nodeFileStore(root);
			await store.write('x/y/z.md', bytes('one'));
			await store.write('x/y/z.md', bytes('two'));
			expect(new TextDecoder().decode(await store.read('x/y/z.md'))).toBe('two');
		});

		it('createExclusive creates parent folders and refuses an existing file', async () => {
			const store = nodeFileStore(root);
			expect(await store.createExclusive('.stillcrypt/op.lock', bytes('1'))).toBe(true);
			expect(await store.createExclusive('.stillcrypt/op.lock', bytes('2'))).toBe(false);
			expect(new TextDecoder().decode(await store.read('.stillcrypt/op.lock'))).toBe('1');
		});

		it('rename replaces an existing file', async () => {
			put('a.md', 'old');
			put('s/0', 'new');
			const store = nodeFileStore(root);
			await store.rename('s/0', 'a.md');
			expect(new TextDecoder().decode(await store.read('a.md'))).toBe('new');
			expect(await store.exists('s/0')).toBe(false);
		});

		it('remove and removeDir accept missing paths', async () => {
			put('d/e/f.md', 'f');
			const store = nodeFileStore(root);
			await store.remove('nope.md');
			await store.removeDir('nope');
			await store.removeDir('d');
			expect(await store.exists('d/e/f.md')).toBe(false);
		});

		it('stat reports kind, size, mtime and mode, and null when missing', async () => {
			put('d/a.md', 'abc');
			const store = nodeFileStore(root);
			const s = await store.stat('d/a.md');
			expect(s).toMatchObject({ kind: 'file', size: 3 });
			expect(s!.mtimeMs).toBeGreaterThan(0);
			expect(s!.mode & 0o200).toBe(0o200);
			expect((await store.stat('d'))?.kind).toBe('dir');
			expect(await store.stat('missing/x')).toBeNull();
			expect(await store.stat('d/a.md/x')).toBeNull();
		});

		it.skipIf(!canSymlink)('stat never follows a symlink', async () => {
			mkdirSync(join(root, 'real'));
			symlinkSync(join(root, 'real'), join(root, 'link'), 'junction');
			expect((await nodeFileStore(root).stat('link'))?.kind).toBe('other');
		});

		it('setMode can make a file read-only (on Windows too)', async () => {
			put('r.md', 'r');
			const store = nodeFileStore(root);
			await store.setMode('r.md', 0o444);
			expect((await store.stat('r.md'))!.mode & 0o200).toBe(0);
			await store.setMode('r.md', 0o644);
		});

		it('syncDir works on the root and on a folder', async () => {
			put('x/a.md', 'a');
			const store = nodeFileStore(root);
			await store.syncDir('');
			await store.syncDir('x');
		});

		it('every write method refuses paths that leave the vault', async () => {
			const store = nodeFileStore(root);
			await expect(store.write('../x', bytes('x'))).rejects.toThrow(/outside the vault/);
			await expect(store.rename('a', '../b')).rejects.toThrow(/outside the vault/);
			await expect(store.removeDir('..')).rejects.toThrow(/outside the vault/);
			await expect(store.stat('/etc')).rejects.toThrow(/outside the vault/);
		});
	});
});
