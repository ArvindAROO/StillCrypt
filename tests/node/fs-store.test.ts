import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nodeFileStore } from '../../src/node/fs-store';
import { canSymlink, permissionsEnforced } from '../helpers/platform';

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
		const fifo = spawnSync('mkfifo', [join(root, 'pipe.md')]);
		const entries = await walk((d) => d === 'outside');
		expect(entries.map((e) => e.path)).toEqual(['real/a.md']);
		if (fifo.status === 0) expect(entries.some((e) => e.path === 'pipe.md')).toBe(false);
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
});
