import { describe, expect, it } from 'vitest';
import { parseConfig } from '../../../src/core/config/config';
import { MAX_ENCRYPT_BYTES } from '../../../src/core/constants';
import { isLocked } from '../../../src/core/format/container';
import { lockVault } from '../../../src/core/ops/lock';
import { unlockVault } from '../../../src/core/ops/unlock';
import { JOURNAL_PATH } from '../../../src/core/txn/paths';
import { memoryStore } from '../../helpers/memory-store';
import { ask, ctx, OTHER, PASSWORD, snapshot, text } from '../../helpers/ops';

const notes = { 'a.md': '# A\n\nSee [[B]].\n', 'b/B.md': '# B\n', 'x.png': 'png bytes' };

describe('lockVault', () => {
	it('first lock: encrypts every in-scope note, writes kdf and check, and keeps .stillcrypt/ out of Git', async () => {
		const store = memoryStore({ ...notes, 'huge.md': 'big' }, { sizes: { 'huge.md': MAX_ENCRYPT_BYTES + 1 } });
		const a = ask(PASSWORD);
		const r = await lockVault(ctx(store), a);
		expect(r).toEqual({ encrypted: 2, tooLarge: ['huge.md'] });
		expect(a.calls).toEqual([true]);
		const files = store.files();
		expect(isLocked('a.md', files['a.md']!)).toBe(true);
		expect(isLocked('b/B.md', files['b/B.md']!)).toBe(true);
		expect(text(store, 'x.png')).toBe('png bytes');
		expect(text(store, 'huge.md')).toBe('big');
		expect(text(store, 'a.md')).toContain('%%stillcrypt-links%%\n[[B]]\n');
		const config = parseConfig(files['stillcrypt.json']!);
		expect(config.kdf?.iterations).toBe(600_000);
		expect(config.check).toHaveLength(32);
		expect(text(store, '.gitignore')).toBe('.stillcrypt/\n');
		expect(Object.keys(files).filter((p) => p.startsWith('.stillcrypt/'))).toEqual([]);
	});

	it('refuses a first password shorter than 12 characters, changing nothing', async () => {
		const store = memoryStore(notes);
		const before = snapshot(store);
		await expect(lockVault(ctx(store), ask('short pass!'))).rejects.toMatchObject({ code: 'WEAK_PASSWORD' });
		expect(snapshot(store)).toEqual(before);
	});

	it('counts characters, not bytes: 12 accented letters are enough', async () => {
		await lockVault(ctx(memoryStore(notes)), ask('éééééééééééé'));
		await expect(lockVault(ctx(memoryStore(notes)), ask('ééééééééééé'))).rejects.toMatchObject({ code: 'WEAK_PASSWORD' });
	});

	it('refuses the wrong password on an unlocked vault that has a check (Review Focus 3)', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		await unlockVault(ctx(store), ask(PASSWORD));
		const before = snapshot(store);
		await expect(lockVault(ctx(store), ask(OTHER))).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
		expect(snapshot(store)).toEqual(before);
	});

	it('lock, unlock, lock gives byte-identical locked files, and unlock restores the originals (Review Focus 4)', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const first = store.files();
		await unlockVault(ctx(store), ask(PASSWORD));
		expect(text(store, 'a.md')).toBe(notes['a.md']);
		expect(text(store, 'b/B.md')).toBe(notes['b/B.md']);
		await lockVault(ctx(store), ask(PASSWORD));
		expect(store.files()['a.md']).toEqual(first['a.md']);
		expect(store.files()['b/B.md']).toEqual(first['b/B.md']);
		expect(store.files()['stillcrypt.json']).toEqual(first['stillcrypt.json']);
	});

	it('on a locked vault, does nothing and asks for no password', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const before = snapshot(store);
		const a = ask(PASSWORD);
		expect(await lockVault(ctx(store), a)).toEqual({ encrypted: 0, tooLarge: [] });
		expect(a.calls).toEqual([]);
		expect(snapshot(store)).toEqual(before);
	});

	it('in Mixed, encrypts only the plaintext and leaves locked files as they are', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const locked = store.files()['a.md'];
		store.put('new.md', '# New\n');
		const a = ask(PASSWORD);
		expect(await lockVault(ctx(store), a)).toEqual({ encrypted: 1, tooLarge: [] });
		expect(a.calls).toEqual([false]);
		expect(store.files()['a.md']).toEqual(locked);
		expect(isLocked('new.md', store.files()['new.md']!)).toBe(true);
	});

	it('refuses while the scan reports a problem', async () => {
		const store = memoryStore({ ...notes, 'bad.md': '```stillcrypt-v1\nnot base64\n```\n' });
		await expect(lockVault(ctx(store), ask(PASSWORD))).rejects.toMatchObject({ code: 'VAULT_PROBLEMS', message: expect.stringContaining('bad.md') as unknown });
	});

	it('refuses while an earlier operation needs recovery', async () => {
		const store = memoryStore({ ...notes, [JOURNAL_PATH]: '{}' });
		await expect(lockVault(ctx(store), ask(PASSWORD))).rejects.toMatchObject({ code: 'RECOVERY_NEEDED' });
	});

	it('refuses a read-only note before changing anything', async () => {
		const store = memoryStore(notes, { readOnly: ['b/B.md'] });
		const before = snapshot(store);
		await expect(lockVault(ctx(store), ask(PASSWORD))).rejects.toMatchObject({ code: 'READ_ONLY' });
		expect(snapshot(store)).toEqual(before);
	});

	it('refuses while another live operation holds the lock', async () => {
		const store = memoryStore({ ...notes, '.stillcrypt/op.lock': JSON.stringify({ pid: 99, startedAt: 0 }) });
		await expect(lockVault(ctx(store), ask(PASSWORD))).rejects.toMatchObject({ code: 'BUSY' });
	});
});
