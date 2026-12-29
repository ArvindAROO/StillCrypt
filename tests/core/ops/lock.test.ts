import { describe, expect, it } from 'vitest';
import { CONFIG_PATH, parseConfig } from '../../../src/core/config/config';
import { computeCheck, deriveVaultKeys } from '../../../src/core/crypto/keys';
import { bytesEqual } from '../../../src/core/format/bytes';
import type { MemoryStore } from '../../helpers/memory-store';
import { recoverVault } from '../../../src/core/txn/recover';
import { MAX_ENCRYPT_BYTES } from '../../../src/core/constants';
import { isLocked } from '../../../src/core/format/container';
import { lockVault } from '../../../src/core/ops/lock';
import { unlockVault } from '../../../src/core/ops/unlock';
import { COMMITTED_PATH, JOURNAL_PATH } from '../../../src/core/txn/paths';
import { memoryStore } from '../../helpers/memory-store';
import { ask, ctx, OTHER, PASSWORD, snapshot, text } from '../../helpers/ops';

const notes = { 'a.md': '# A\n\nSee [[B]].\n', 'b/B.md': '# B\n', 'x.png': 'png bytes' };

describe('lockVault', () => {
	it('first lock: encrypts every in-scope note, writes kdf and check, and keeps .stillcrypt/ out of Git', async () => {
		const store = memoryStore({ ...notes, 'huge.md': 'big' }, { sizes: { 'huge.md': MAX_ENCRYPT_BYTES + 1 } });
		const a = ask(PASSWORD);
		const r = await lockVault(ctx(store), a);
		expect(r).toMatchObject({ encrypted: 2, tooLarge: ['huge.md'], newPassword: false, setup: true });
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

	it('refuses another password on an unlocked vault without a confirmation (Review Focus 3)', async () => {
		const store = await lockedThenUnlocked();
		const before = snapshot(store);
		await expect(lockVault(ctx(store), ask(OTHER))).rejects.toMatchObject({ code: 'NOT_CURRENT_PASSWORD' });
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
		expect(await lockVault(ctx(store), a)).toEqual({ encrypted: 0, tooLarge: [], newPassword: false, setup: false, key: null });
		expect(a.calls).toEqual([]);
		expect(snapshot(store)).toEqual(before);
	});

	it('in Mixed, encrypts only the plaintext and leaves locked files as they are', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const locked = store.files()['a.md'];
		store.put('new.md', '# New\n');
		const a = ask(PASSWORD);
		expect(await lockVault(ctx(store), a)).toMatchObject({ encrypted: 1, tooLarge: [], newPassword: false, setup: false });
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

	describe('a new password at lock (design section 6)', () => {
		const confirm = (answer: boolean) => {
			const calls: string[] = [];
			const f = (password: string) => {
				calls.push(password);
				return Promise.resolve(answer);
			};
			return Object.assign(f, { calls });
		};
		const config = (store: MemoryStore) => parseConfig(store.files()[CONFIG_PATH]!);
		const checkFor = async (password: string, store: MemoryStore) => computeCheck(await deriveVaultKeys(password, config(store).kdf!));

		it('refuses another password when the confirmation says no', async () => {
			const store = await lockedThenUnlocked();
			const before = snapshot(store);
			const c = confirm(false);
			await expect(lockVault(ctx(store), ask(OTHER), { confirmNewPassword: c })).rejects.toMatchObject({ code: 'NOT_CURRENT_PASSWORD' });
			expect(c.calls).toEqual([OTHER]);
			expect(snapshot(store)).toEqual(before);
		});

		it('locks with a confirmed new password under a new salt', async () => {
			const store = await lockedThenUnlocked();
			const oldSalt = config(store).kdf!.salt;
			const r = await lockVault(ctx(store), ask(OTHER), { confirmNewPassword: confirm(true) });
			expect(r).toMatchObject({ encrypted: 2, newPassword: true });
			expect(isLocked('a.md', store.files()['a.md']!)).toBe(true);
			expect(bytesEqual(config(store).kdf!.salt, oldSalt)).toBe(false);
			expect(bytesEqual(config(store).check!, await checkFor(OTHER, store))).toBe(true);
			await expect(unlockVault(ctx(store), ask(PASSWORD))).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
			await unlockVault(ctx(store), ask(OTHER));
			expect(text(store, 'a.md')).toBe(notes['a.md']);
		});

		it('refuses a short new password before asking for confirmation', async () => {
			const store = await lockedThenUnlocked();
			const before = snapshot(store);
			const c = confirm(true);
			await expect(lockVault(ctx(store), ask('short'), { confirmNewPassword: c })).rejects.toMatchObject({ code: 'WEAK_PASSWORD' });
			expect(c.calls).toEqual([]);
			expect(snapshot(store)).toEqual(before);
		});

		it('never asks for confirmation when the password is the current one', async () => {
			const store = await lockedThenUnlocked();
			const oldSalt = config(store).kdf!.salt;
			const c = confirm(true);
			const r = await lockVault(ctx(store), ask(PASSWORD), { confirmNewPassword: c });
			expect(r.newPassword).toBe(false);
			expect(c.calls).toEqual([]);
			expect(bytesEqual(config(store).kdf!.salt, oldSalt)).toBe(true);
		});

		it('a mixed vault refuses another password as wrong, without asking', async () => {
			const store = memoryStore(notes);
			await lockVault(ctx(store), ask(PASSWORD));
			store.put('new.md', '# New\n');
			const before = snapshot(store);
			const c = confirm(true);
			await expect(lockVault(ctx(store), ask(OTHER), { confirmNewPassword: c })).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
			expect(c.calls).toEqual([]);
			expect(snapshot(store)).toEqual(before);
		});

		it('a crash after commit rolls forward to the new password, files and config together (Review Focus 1)', async () => {
			const start = (await lockedThenUnlocked()).files();
			// A clean run finds the first mutation after COMMITTED is written.
			const clean = memoryStore(start);
			let afterCommit: number | undefined;
			clean.beforeMutation = (n) => {
				if (afterCommit === undefined && clean.files()[COMMITTED_PATH]) afterCommit = n;
			};
			await lockVault(ctx(clean), ask(OTHER), { confirmNewPassword: confirm(true) });
			expect(afterCommit).toBeDefined();

			const store = memoryStore(start, { crashAt: afterCommit });
			await expect(lockVault(ctx(store), ask(OTHER), { confirmNewPassword: confirm(true) })).rejects.toThrow('crash');
			store.restart();
			expect(await recoverVault(store, { pid: 1, now: () => 0, isAlive: () => false })).toMatchObject({ kind: 'rolled-forward' });
			expect(bytesEqual(config(store).check!, await checkFor(OTHER, store))).toBe(true);
			await expect(unlockVault(ctx(store), ask(PASSWORD))).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
			await unlockVault(ctx(store), ask(OTHER));
			expect(text(store, 'b/B.md')).toBe(notes['b/B.md']);
		});

		it('recovery never skips a changed stillcrypt.json after a crashed new-password lock', async () => {
			const start = (await lockedThenUnlocked()).files();
			const clean = memoryStore(start);
			let afterCommit: number | undefined;
			clean.beforeMutation = (n) => {
				if (afterCommit === undefined && clean.files()[COMMITTED_PATH]) afterCommit = n;
			};
			await lockVault(ctx(clean), ask(OTHER), { confirmNewPassword: confirm(true) });

			const store = memoryStore(start, { crashAt: afterCommit });
			await expect(lockVault(ctx(store), ask(OTHER), { confirmNewPassword: confirm(true) })).rejects.toThrow('crash');
			store.restart();
			// Same bytes, new mtime: it no longer matches the journal.
			store.put(CONFIG_PATH, start[CONFIG_PATH]!);
			const dead = { pid: 1, now: () => 0, isAlive: () => false };
			await expect(recoverVault(store, dead, { skipConflicts: true })).rejects.toMatchObject({
				code: 'RECOVERY_CONFLICT',
				paths: [CONFIG_PATH],
				message: expect.stringMatching(/stillcrypt\.json/) as unknown,
			});
			expect(store.files()[JOURNAL_PATH]).toBeDefined();

			// With the new password, its unchanged bytes are recognised and recovery finishes.
			expect(await recoverVault(store, dead, { askPassword: () => Promise.resolve(OTHER) })).toMatchObject({ kind: 'rolled-forward' });
			await unlockVault(ctx(store), ask(OTHER));
			expect(text(store, 'a.md')).toBe(notes['a.md']);
		});

		it('reports setup only for the lock that set the first password', async () => {
			const store = memoryStore(notes);
			expect((await lockVault(ctx(store), ask(PASSWORD))).setup).toBe(true);
			await unlockVault(ctx(store), ask(PASSWORD));
			expect((await lockVault(ctx(store), ask(PASSWORD))).setup).toBe(false);
			await unlockVault(ctx(store), ask(PASSWORD));
			expect((await lockVault(ctx(store), ask(OTHER), { confirmNewPassword: confirm(true) })).setup).toBe(false);
		});
	});
});

/** A vault locked and unlocked with PASSWORD: fully unlocked, with kdf and check in stillcrypt.json. */
async function lockedThenUnlocked(): Promise<MemoryStore> {
	const store = memoryStore(notes);
	await lockVault(ctx(store), ask(PASSWORD));
	await unlockVault(ctx(store), ask(PASSWORD));
	return store;
}
