import { describe, expect, it } from 'vitest';
import { CONFIG_PATH, parseConfig } from '../../../src/core/config/config';
import { readKdfParams } from '../../../src/core/file-codec';
import { lockVault } from '../../../src/core/ops/lock';
import { changePassword } from '../../../src/core/ops/passwd';
import { unlockVault } from '../../../src/core/ops/unlock';
import { bytesEqual } from '../../../src/core/format/bytes';
import { memoryStore } from '../../helpers/memory-store';
import { ask, ctx, edit, OTHER, PASSWORD, snapshot, text } from '../../helpers/ops';

const notes = { 'a.md': '# A\n\nSee [[Old]].\n', 'Old.md': '# Old\n', 'plain.md': '# Plain\n' };
const pw = (p: string) => () => Promise.resolve(p);

describe('changePassword', () => {
	it('while locked: re-encrypts every locked file under a new salt, keeping footers as they are', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		edit(store, 'a.md', (t) => t.replace('[[Old]]', '[[New]]'));
		const oldSalt = readKdfParams('a.md', store.files()['a.md']!).salt;
		expect(await changePassword(ctx(store), pw(PASSWORD), pw(OTHER))).toMatchObject({ reencrypted: 3 });
		const files = store.files();
		for (const p of ['a.md', 'Old.md', 'plain.md']) expect(bytesEqual(readKdfParams(p, files[p]!).salt, oldSalt)).toBe(false);
		expect(text(store, 'a.md')).toContain('%%stillcrypt-links%%\n[[New]]\n');
		expect(parseConfig(files[CONFIG_PATH]!).kdf?.salt).toEqual(readKdfParams('a.md', files['a.md']!).salt);
		await expect(unlockVault(ctx(store), ask(PASSWORD))).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
		await unlockVault(ctx(store), ask(OTHER));
		expect(text(store, 'a.md')).toBe('# A\n\nSee [[New]].\n');
		expect(text(store, 'plain.md')).toBe('# Plain\n');
	});

	it('in Mixed: plaintext stays plaintext', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		store.put('new.md', '# New\n');
		expect(await changePassword(ctx(store), pw(PASSWORD), pw(OTHER))).toMatchObject({ reencrypted: 3 });
		expect(text(store, 'new.md')).toBe('# New\n');
	});

	it('while unlocked: changes only stillcrypt.json', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		await unlockVault(ctx(store), ask(PASSWORD));
		const before = snapshot(store);
		expect(await changePassword(ctx(store), pw(PASSWORD), pw(OTHER))).toMatchObject({ reencrypted: 0 });
		const after = snapshot(store);
		for (const p of Object.keys(before)) if (p !== CONFIG_PATH) expect(after[p]).toEqual(before[p]);
		expect(after[CONFIG_PATH]).not.toEqual(before[CONFIG_PATH]);
		await expect(lockVault(ctx(store), ask(PASSWORD))).rejects.toMatchObject({ code: 'NOT_CURRENT_PASSWORD' });
		await lockVault(ctx(store), ask(OTHER));
	});

	it('while unlocked, a wrong current password is wrong, never a new password', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		await unlockVault(ctx(store), ask(PASSWORD));
		const before = snapshot(store);
		await expect(changePassword(ctx(store), pw(OTHER), pw('yet another password'))).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
		expect(snapshot(store)).toEqual(before);
	});

	it('refuses the wrong current password and a short new one', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const before = snapshot(store);
		await expect(changePassword(ctx(store), pw(OTHER), pw('yet another password'))).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
		await expect(changePassword(ctx(store), pw(PASSWORD), pw('short'))).rejects.toMatchObject({ code: 'WEAK_PASSWORD' });
		expect(snapshot(store)).toEqual(before);
	});

	it('on a vault that never had a password, says so without asking', async () => {
		let asked = false;
		const never = () => {
			asked = true;
			return Promise.resolve(PASSWORD);
		};
		await expect(changePassword(ctx(memoryStore(notes)), never, never)).rejects.toMatchObject({ code: 'NO_PASSWORD_SET' });
		expect(asked).toBe(false);
	});
});
