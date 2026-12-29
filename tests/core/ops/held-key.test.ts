/** Keys already derived (design section 13, M4b: "Remember until Obsidian closes"): used instead of asking, never trusted blindly. */
import { describe, expect, it } from 'vitest';
import { isLocked } from '../../../src/core/format/container';
import { lockVault } from '../../../src/core/ops/lock';
import type { HeldKey } from '../../../src/core/ops/open-vault';
import { changePassword } from '../../../src/core/ops/passwd';
import { unlockVault } from '../../../src/core/ops/unlock';
import { memoryStore, type MemoryStore } from '../../helpers/memory-store';
import { ask, ctx, OTHER, PASSWORD, snapshot } from '../../helpers/ops';

const notes = { 'a.md': '# A\n\nSee [[B]].\n', 'B.md': '# B\n' };
const pw = (p: string) => () => Promise.resolve(p);
const never = Object.assign(() => Promise.reject(new Error('asked')), { calls: [] as boolean[] });
const locked = (store: MemoryStore) => ['a.md', 'B.md'].every((p) => isLocked(p, store.files()[p]!));

describe('held keys', () => {
	it('a held key unlocks without asking', async () => {
		const store = memoryStore(notes);
		const r = await lockVault(ctx(store), ask(PASSWORD));
		expect(r.key).not.toBeNull();
		const u = await unlockVault(ctx(store), never, { held: r.key });
		expect(u.decrypted).toBe(2);
		expect(locked(store)).toBe(false);
	});

	it('a held key locks without asking, and the unlock returns the key it used', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const u = await unlockVault(ctx(store), ask(PASSWORD));
		expect(u.key).not.toBeNull();
		await lockVault(ctx(store), never, { held: u.key });
		expect(locked(store)).toBe(true);
	});

	it('held key with another salt asks again, and goes on with the typed password', async () => {
		const other = memoryStore(notes);
		const foreign = (await lockVault(ctx(other), ask(PASSWORD))).key;
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const typed = ask(PASSWORD);
		await unlockVault(ctx(store), typed, { held: foreign });
		expect(typed.calls).toEqual([false]);
		expect(locked(store)).toBe(false);
	});

	it('a held key whose check differs is not used, so it can never set a new password', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const key = (await unlockVault(ctx(store), ask(PASSWORD))).key!;
		const wrong: HeldKey = { ...key, check: new Uint8Array(32) };
		const before = snapshot(store);
		await expect(lockVault(ctx(store), never, { held: wrong })).rejects.toThrow('asked');
		expect(snapshot(store)).toEqual(before);
	});

	it('a held key that no locked file opens with is not used', async () => {
		const store = memoryStore(notes);
		const key = (await lockVault(ctx(store), ask(PASSWORD))).key!;
		await changePassword(ctx(store), pw(PASSWORD), pw(OTHER));
		// Same shape, but the files are under the new salt now: the old key's kdf no longer matches.
		await expect(unlockVault(ctx(store), never, { held: key })).rejects.toThrow('asked');
		expect(locked(store)).toBe(true);
	});

	it('passwd returns the new key', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const r = await changePassword(ctx(store), pw(PASSWORD), pw(OTHER));
		await unlockVault(ctx(store), never, { held: r.key });
		expect(locked(store)).toBe(false);
	});

	it('a lock with nothing to encrypt opens nothing and returns no key', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		expect((await lockVault(ctx(store), ask(PASSWORD))).key).toBeNull();
	});

	it('setup never uses a held key', async () => {
		const other = memoryStore(notes);
		const key = (await lockVault(ctx(other), ask(PASSWORD))).key;
		const store = memoryStore(notes);
		const typed = ask(PASSWORD);
		await lockVault(ctx(store), typed, { held: key });
		expect(typed.calls).toEqual([true]);
	});
});
