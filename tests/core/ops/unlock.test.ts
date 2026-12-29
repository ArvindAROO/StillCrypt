import { describe, expect, it } from 'vitest';
import { lockVault } from '../../../src/core/ops/lock';
import { unlockVault } from '../../../src/core/ops/unlock';
import { CONFIG_PATH } from '../../../src/core/config/config';
import { memoryStore } from '../../helpers/memory-store';
import { ask, ctx, edit, OTHER, PASSWORD, snapshot, text } from '../../helpers/ops';

const notes = { 'a.md': '# A\n\nSee [[Old]] and [[Old|again]].\n', 'Old.md': '# Old\n' };

describe('unlockVault', () => {
	it('carries a rename made in the footer while locked back into the note', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		edit(store, 'a.md', (t) => t.replace('[[Old]]', '[[New]]'));
		const r = await unlockVault(ctx(store), ask(PASSWORD));
		expect(text(store, 'a.md')).toBe('# A\n\nSee [[New]] and [[New|again]].\n');
		expect(r.renamed).toEqual([{ path: 'a.md', renames: [{ from: 'Old', to: 'New' }] }]);
		expect(r.footerReports).toEqual([]);
		expect(r.decrypted).toBe(2);
	});

	it('decrypts a note whose footer cannot be mapped back unchanged, and reports it', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		edit(store, 'a.md', (t) => t.replace('[[Old]]', '[[Old]] [[Extra]]'));
		const r = await unlockVault(ctx(store), ask(PASSWORD));
		expect(text(store, 'a.md')).toBe(notes['a.md']);
		expect(r.footerReports).toEqual([{ path: 'a.md', reason: 'entry-count' }]);
	});

	it('refuses the wrong password, changing nothing', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const before = snapshot(store);
		await expect(unlockVault(ctx(store), ask(OTHER))).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
		expect(snapshot(store)).toEqual(before);
	});

	it('decrypts files the scope no longer covers', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		edit(store, CONFIG_PATH, (t) => t.replace('"patterns": []', '"patterns": ["Old.md"]'));
		await unlockVault(ctx(store), ask(PASSWORD));
		expect(text(store, 'Old.md')).toBe('# Old\n');
	});

	it('restores kdf and check from the headers when stillcrypt.json was lost', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const config = store.files()[CONFIG_PATH];
		await store.remove(CONFIG_PATH);
		await unlockVault(ctx(store), ask(PASSWORD));
		expect(store.files()[CONFIG_PATH]).toEqual(config);
	});

	it('refuses when encrypted files disagree on the salt', async () => {
		const one = memoryStore({ 'a.md': '# A\n' });
		await lockVault(ctx(one), ask(PASSWORD));
		const two = memoryStore({ 'b.md': '# B\n' });
		await lockVault(ctx(two), ask(PASSWORD));
		const store = memoryStore({ 'a.md': one.files()['a.md']!, 'b.md': two.files()['b.md']! });
		await expect(unlockVault(ctx(store), ask(PASSWORD))).rejects.toMatchObject({ code: 'VAULT_PROBLEMS' });
	});

	it('on an unlocked vault, does nothing and asks for no password', async () => {
		const a = ask(PASSWORD);
		expect(await unlockVault(ctx(memoryStore(notes)), a)).toEqual({ decrypted: 0, renamed: [], footerReports: [], key: null });
		expect(a.calls).toEqual([]);
	});
});
