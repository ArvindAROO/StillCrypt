import { describe, expect, it } from 'vitest';
import { lockVault } from '../../src/core/ops/lock';
import { changePassword } from '../../src/core/ops/passwd';
import { unlockVault } from '../../src/core/ops/unlock';
import type { ProgressEvent } from '../../src/core/txn/engine';
import { COMMITTED_PATH } from '../../src/core/txn/paths';
import { isLocked } from '../../src/core/format/container';
import { STALE_KEY } from '../../src/plugin/messages';
import { VaultSession, type FormInput, type OpName } from '../../src/plugin/session';
import { readStatus } from '../../src/plugin/status';
import { memoryStore, type MemoryStore } from '../helpers/memory-store';
import { ask, ctx, host, OTHER, PASSWORD, snapshot, text } from '../helpers/ops';

const notes = { 'a.md': '# A\n\nSee [[B]].\n', 'B.md': '# B\n' };
const form = (password: string, confirm = ''): FormInput => ({ password, confirm });
const quiet = () => undefined;
const dead = { ...host, isAlive: () => false };

async function lockedThenUnlocked(): Promise<MemoryStore> {
	const store = memoryStore(notes);
	await lockVault(ctx(store), ask(PASSWORD));
	await unlockVault(ctx(store), ask(PASSWORD));
	return store;
}

/** A lock that crashed just after COMMITTED: no note swapped yet. */
async function crashedLock(): Promise<MemoryStore> {
	const clean = memoryStore(notes);
	let afterCommit: number | undefined;
	clean.beforeMutation = (n) => {
		if (afterCommit === undefined && clean.files()[COMMITTED_PATH]) afterCommit = n;
	};
	await lockVault(ctx(clean), ask(PASSWORD));
	const store = memoryStore(notes, { crashAt: afterCommit });
	await expect(lockVault(ctx(store), ask(PASSWORD))).rejects.toThrow('crash');
	store.restart();
	return store;
}

/** A password change that crashed just after COMMITTED: no file swapped yet. */
async function crashedPasswd(): Promise<MemoryStore> {
	const locked = memoryStore(notes);
	await lockVault(ctx(locked), ask(PASSWORD));
	const clean = memoryStore(locked.files());
	let afterCommit: number | undefined;
	clean.beforeMutation = (n) => {
		if (afterCommit === undefined && clean.files()[COMMITTED_PATH]) afterCommit = n;
	};
	await changePassword(ctx(clean), () => Promise.resolve(PASSWORD), () => Promise.resolve(OTHER));
	const store = memoryStore(locked.files(), { crashAt: afterCommit });
	await expect(changePassword(ctx(store), () => Promise.resolve(PASSWORD), () => Promise.resolve(OTHER))).rejects.toThrow('crash');
	store.restart();
	return store;
}

describe('VaultSession.main: first setup', () => {
	it('locks when the password is typed twice', async () => {
		const store = memoryStore(notes);
		const r = await new VaultSession(store, host).main('setup', form(PASSWORD, PASSWORD), quiet);
		expect(r).toMatchObject({ kind: 'locked', encrypted: 2, newPassword: false });
		expect((await readStatus(store)).state).toBe('locked');
	});

	it('refuses two different passwords, changing nothing', async () => {
		const store = memoryStore(notes);
		const before = snapshot(store);
		expect(await new VaultSession(store, host).main('setup', form(PASSWORD, 'typo'), quiet)).toEqual({ kind: 'error', message: 'The two passwords differ.' });
		expect(snapshot(store)).toEqual(before);
	});

	it('asks for the password again when the confirm field is empty', async () => {
		const r = await new VaultSession(memoryStore(notes), host).main('setup', form(PASSWORD), quiet);
		expect(r).toEqual({ kind: 'error', message: 'Type the password again to confirm.' });
	});

	it('refuses a short password', async () => {
		const r = await new VaultSession(memoryStore(notes), host).main('setup', form('elevenchars', 'elevenchars'), quiet);
		expect(r).toEqual({ kind: 'error', message: 'At least 12 characters.' });
	});

	it('refuses an empty password before doing anything', async () => {
		const store = memoryStore(notes);
		expect(await new VaultSession(store, host).main('setup', form(''), quiet)).toEqual({ kind: 'error', message: 'Enter a password.' });
		expect(store.mutations).toBe(0);
	});
});

describe('VaultSession.main: lock and unlock', () => {
	it('unlocks with the right password, and refuses the wrong one', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const s = new VaultSession(store, host);
		expect(await s.main('locked', form('wrong password!!'), quiet)).toEqual({ kind: 'error', message: 'Wrong password. Nothing was changed.' });
		expect(await s.main('locked', form(PASSWORD), quiet)).toMatchObject({ kind: 'unlocked', decrypted: 2 });
		expect(text(store, 'a.md')).toBe(notes['a.md']);
	});

	it('reports progress with the operation it belongs to', async () => {
		const store = await lockedThenUnlocked();
		const seen: string[] = [];
		await new VaultSession(store, host).main('unlocked', form(PASSWORD), (op: OpName, e: ProgressEvent) => seen.push(`${op} ${e.phase}`));
		expect(seen).toContain('lock stage');
		expect(seen).toContain('lock swap');
	});

	it('a file written during the swap shows up in the next status, not the outcome (Review Focus 4)', async () => {
		const store = memoryStore(notes);
		let added = false;
		store.beforeMutation = () => {
			if (!added && store.files()[COMMITTED_PATH]) {
				added = true;
				store.put('new.md', '# Typed during the swap\n');
			}
		};
		expect(await new VaultSession(store, host).main('setup', form(PASSWORD, PASSWORD), quiet)).toMatchObject({ kind: 'locked' });
		expect((await readStatus(store)).state).toBe('mixed');
	});

	it('runs one operation at a time', async () => {
		const s = new VaultSession(memoryStore(notes), host);
		const first = s.main('setup', form(PASSWORD, PASSWORD), quiet);
		expect(s.busy).toBe(true);
		expect(await s.main('setup', form(PASSWORD, PASSWORD), quiet)).toMatchObject({ kind: 'error' });
		expect(await first).toMatchObject({ kind: 'locked' });
		expect(s.busy).toBe(false);
	});
});

describe('VaultSession.main: a new password at lock (Review Focus 2)', () => {
	it('asks for confirmation first, changing nothing', async () => {
		const store = await lockedThenUnlocked();
		const before = snapshot(store);
		const s = new VaultSession(store, host);
		expect(await s.main('unlocked', form(OTHER), quiet)).toEqual({ kind: 'confirm-new-password' });
		expect(s.pendingNewPassword).toBe(true);
		expect(snapshot(store)).toEqual(before);
	});

	it('a confirmation that differs changes nothing and keeps waiting', async () => {
		const store = await lockedThenUnlocked();
		const s = new VaultSession(store, host);
		await s.main('unlocked', form(OTHER), quiet);
		const before = snapshot(store);
		expect(await s.main('unlocked', form(OTHER, 'typo'), quiet)).toEqual({ kind: 'error', message: 'The two passwords differ.' });
		expect(snapshot(store)).toEqual(before);
		expect(s.pendingNewPassword).toBe(true);
	});

	it('the matching confirmation locks under the new password', async () => {
		const store = await lockedThenUnlocked();
		const s = new VaultSession(store, host);
		await s.main('unlocked', form(OTHER), quiet);
		expect(await s.main('unlocked', form(OTHER, OTHER), quiet)).toMatchObject({ kind: 'locked', newPassword: true });
		expect(s.pendingNewPassword).toBe(false);
		await expect(unlockVault(ctx(store), ask(PASSWORD))).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
		await unlockVault(ctx(store), ask(OTHER));
	});

	it('editing the password drops the pending confirmation', async () => {
		const store = await lockedThenUnlocked();
		const s = new VaultSession(store, host);
		await s.main('unlocked', form(OTHER), quiet);
		s.passwordEdited();
		expect(s.pendingNewPassword).toBe(false);
		expect(await s.main('unlocked', form(OTHER, OTHER), quiet)).toEqual({ kind: 'confirm-new-password' });
		expect(isLocked('a.md', store.files()['a.md']!)).toBe(false);
	});

	it('a short new password is refused without asking for confirmation', async () => {
		const r = await new VaultSession(await lockedThenUnlocked(), host).main('unlocked', form('short'), quiet);
		expect(r).toEqual({ kind: 'error', message: 'Not the current password, and too short for a new one (at least 12 characters).' });
	});
});

describe('VaultSession: cancel', () => {
	it('an edit cancels the operation and nothing changes', async () => {
		const store = await lockedThenUnlocked();
		const before = snapshot(store);
		const s = new VaultSession(store, host);
		const r = await s.main('unlocked', form(PASSWORD), (_op, e) => {
			if (e.phase === 'stage') s.cancel('edited');
		});
		expect(r).toEqual({ kind: 'error', message: 'A note was edited, so this was cancelled. Nothing was changed; try again.' });
		expect(snapshot(store)).toEqual(before);
	});

	it('cancel while idle does nothing', () => {
		expect(() => new VaultSession(memoryStore(notes), host).cancel('user')).not.toThrow();
	});
});

describe('VaultSession: recovery', () => {
	it('finishes a lock that crashed after COMMITTED', async () => {
		const store = await crashedLock();
		expect(await new VaultSession(store, dead).recoverAtStartup()).toEqual({ kind: 'rolled-forward', skipped: [] });
		expect((await readStatus(store)).state).toBe('locked');
	});

	it('reports an original edited since, and can leave it as it is', async () => {
		const store = await crashedLock();
		store.put('a.md', '# A, edited after the crash\n');
		const s = new VaultSession(store, dead);
		expect(await s.recoverAtStartup()).toEqual({ kind: 'conflict', paths: ['a.md'], blocked: null });
		expect(await s.resolveRecovery({ password: 'wrong password!!' })).toEqual({ kind: 'error', message: 'Wrong password. Nothing was changed.' });
		expect(await s.resolveRecovery('skip')).toEqual({ kind: 'rolled-forward', skipped: ['a.md'] });
		expect(text(store, 'a.md')).toBe('# A, edited after the crash\n');
	});

	it('main runs recovery first and reports a conflict instead of starting', async () => {
		const store = await crashedLock();
		store.put('a.md', '# A, edited after the crash\n');
		expect(await new VaultSession(store, dead).main('mixed', form(PASSWORD), quiet)).toEqual({ kind: 'recovery-conflict', paths: ['a.md'], blocked: null });
	});

	it('a changed stillcrypt.json blocks leaving conflicts as they are, and says so every time', async () => {
		const store = await crashedLock();
		store.put('stillcrypt.json', '{"version":1}\n');
		const s = new VaultSession(store, dead);
		const blocked = { kind: 'conflict', paths: ['stillcrypt.json'], blocked: 'config' };
		expect(await s.recoverAtStartup()).toEqual(blocked);
		expect(await s.resolveRecovery('skip')).toEqual(blocked);
	});

	it('a password change with a changed file blocks leaving it as it is', async () => {
		const store = await crashedPasswd();
		store.put('a.md', '# A, edited after the crash\n');
		const s = new VaultSession(store, dead);
		expect(await s.recoverAtStartup()).toEqual({ kind: 'conflict', paths: ['a.md'], blocked: 'passwd' });
		expect(await s.resolveRecovery('skip')).toEqual({ kind: 'conflict', paths: ['a.md'], blocked: 'passwd' });
	});

	it('knows when an interrupted operation is waiting, so the panel guards open notes only then', async () => {
		expect(await new VaultSession(await crashedLock(), dead).hasUnfinishedOperation()).toBe(true);
		expect(await new VaultSession(memoryStore(notes), host).hasUnfinishedOperation()).toBe(false);
	});

	it('nothing to recover is nothing', async () => {
		expect(await new VaultSession(memoryStore(notes), host).recoverAtStartup()).toEqual({ kind: 'nothing' });
	});
});

describe('VaultSession: Remember, change password and settings (M4b)', () => {
	const config = (store: MemoryStore) => JSON.parse(text(store, 'stillcrypt.json')!) as { kdf: { salt: string }; attachments: boolean };
	const kdfSalt = (store: MemoryStore) => config(store).kdf.salt;
	const encrypted = (store: MemoryStore) => ['a.md', 'B.md'].every((p) => isLocked(p, store.files()[p]!));

	it('remembers after unlock, then locks without a password', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const s = new VaultSession(store, host);
		s.remember = true;
		expect(await s.main('locked', form(PASSWORD), quiet)).toMatchObject({ kind: 'unlocked' });
		expect(s.keyHeld).toBe(true);
		expect(await s.main('unlocked', form(''), quiet)).toMatchObject({ kind: 'locked', encrypted: 2 });
		expect(encrypted(store)).toBe(true);
		expect(await s.main('locked', form(''), quiet)).toMatchObject({ kind: 'unlocked' });
	});

	it('does not remember when Remember is off', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const s = new VaultSession(store, host);
		await s.main('locked', form(PASSWORD), quiet);
		expect(s.keyHeld).toBe(false);
		expect(await s.main('unlocked', form(''), quiet)).toEqual({ kind: 'error', message: 'Enter a password.' });
	});

	it('stale key: says so, forgets it and changes nothing', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const s = new VaultSession(store, host);
		s.remember = true;
		await s.main('locked', form(PASSWORD), quiet);
		await lockVault(ctx(store), ask(PASSWORD));
		await changePassword(ctx(store), () => Promise.resolve(PASSWORD), () => Promise.resolve(OTHER));
		const before = snapshot(store);
		expect(await s.main('locked', form(''), quiet)).toEqual({ kind: 'error', message: STALE_KEY });
		expect(s.keyHeld).toBe(false);
		expect(snapshot(store)).toEqual(before);
	});

	it('turning remember off forgets', async () => {
		const s = new VaultSession(await lockedThenUnlocked(), host);
		s.remember = true;
		await s.main('unlocked', form(PASSWORD), quiet);
		expect(s.keyHeld).toBe(true);
		s.remember = false;
		expect(s.keyHeld).toBe(false);
	});

	it('noteSalt drops a key for another salt, keeps it for the same or an unknown one', async () => {
		const store = await lockedThenUnlocked();
		const s = new VaultSession(store, host);
		s.remember = true;
		await s.main('unlocked', form(PASSWORD), quiet);
		expect(s.noteSalt(kdfSalt(store))).toBe(false);
		expect(s.noteSalt(null)).toBe(false);
		expect(s.keyHeld).toBe(true);
		// True only when a key was dropped, so the panel can say why the field came back.
		expect(s.noteSalt('AAAAAAAAAAAAAAAAAAAAAA==')).toBe(true);
		expect(s.keyHeld).toBe(false);
		expect(s.noteSalt('AAAAAAAAAAAAAAAAAAAAAA==')).toBe(false);
	});

	it('forget() drops the key', async () => {
		const s = new VaultSession(await lockedThenUnlocked(), host);
		s.remember = true;
		await s.main('unlocked', form(PASSWORD), quiet);
		s.forget();
		expect(s.keyHeld).toBe(false);
	});

	it('after change password the held key is the new one', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const s = new VaultSession(store, host);
		s.remember = true;
		await s.main('locked', form(PASSWORD), quiet);
		await s.main('unlocked', form(''), quiet);
		expect(await s.changePassword({ current: PASSWORD, next: OTHER, confirm: OTHER }, quiet)).toEqual({ kind: 'changed', reencrypted: 2 });
		expect(await s.main('locked', form(''), quiet)).toMatchObject({ kind: 'unlocked', decrypted: 2 });
	});

	it('change password re-encrypts every locked file under a new salt', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const salt = kdfSalt(store);
		const seen: OpName[] = [];
		const r = await new VaultSession(store, host).changePassword({ current: PASSWORD, next: OTHER, confirm: OTHER }, (op) => seen.push(op));
		expect(r).toEqual({ kind: 'changed', reencrypted: 2 });
		expect(kdfSalt(store)).not.toBe(salt);
		expect(seen).toContain('passwd');
		await unlockVault(ctx(store), ask(OTHER));
		expect(encrypted(store)).toBe(false);
	});

	it('change password: what each refusal says, and nothing changes', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const before = snapshot(store);
		const s = new VaultSession(store, host);
		const cases: Array<[{ current: string; next: string; confirm: string }, string]> = [
			[{ current: '', next: OTHER, confirm: OTHER }, 'Enter the current password.'],
			[{ current: PASSWORD, next: '', confirm: '' }, 'Enter a new password.'],
			[{ current: PASSWORD, next: OTHER, confirm: OTHER + 'x' }, 'The two new passwords differ.'],
			[{ current: OTHER, next: OTHER, confirm: OTHER }, 'The current password is wrong. Nothing was changed.'],
			[{ current: PASSWORD, next: 'short', confirm: 'short' }, 'The new password needs at least 12 characters.'],
		];
		for (const [f, message] of cases) expect(await s.changePassword(f, quiet)).toEqual({ kind: 'error', message });
		expect(snapshot(store)).toEqual(before);
	});

	it('change password waits for an interrupted operation to be finished first', async () => {
		const store = await crashedLock();
		store.put('a.md', '# A, edited after the crash\n');
		expect(await new VaultSession(store, dead).changePassword({ current: PASSWORD, next: OTHER, confirm: OTHER }, quiet)).toEqual({
			kind: 'error',
			message: 'An interrupted operation needs finishing first.',
		});
	});

	it('saves settings while unlocked', async () => {
		const store = await lockedThenUnlocked();
		const r = await new VaultSession(store, host).saveSettings((v) => ({ ...v, attachments: true }));
		expect(r).toEqual({ kind: 'saved', written: true });
		expect(config(store).attachments).toBe(true);
	});

	it('save refused while busy', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const s = new VaultSession(store, host);
		const running = s.main('locked', form(PASSWORD), quiet);
		expect(await s.saveSettings((v) => v)).toEqual({ kind: 'error', message: 'StillCrypt is already working; wait for it to finish.' });
		await running;
	});

	it('save while locked says to unlock', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		expect(await new VaultSession(store, host).saveSettings((v) => ({ ...v, attachments: true }))).toEqual({
			kind: 'error',
			message: 'Unlock the vault to change these.',
		});
	});
});

describe('VaultSession.check: the password before open notes are touched', () => {
	async function locked(): Promise<MemoryStore> {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		return store;
	}

	it('refuses an empty password at once, reading nothing', async () => {
		const store = await locked();
		let reads = 0;
		const read = store.read.bind(store);
		store.read = (p) => {
			reads++;
			return read(p);
		};
		expect(await new VaultSession(store, host).check('locked', form(''))).toEqual({ kind: 'error', message: 'Enter a password.' });
		expect(reads).toBe(0);
	});

	it('at setup, refuses a missing or different confirmation and a short password', async () => {
		const s = new VaultSession(memoryStore(notes), host);
		expect(await s.check('setup', form(PASSWORD))).toEqual({ kind: 'error', message: 'Type the password again to confirm.' });
		expect(await s.check('setup', form(PASSWORD, OTHER))).toEqual({ kind: 'error', message: 'The two passwords differ.' });
		expect(await s.check('setup', form('short', 'short'))).toMatchObject({ kind: 'error' });
		expect(await s.check('setup', form(PASSWORD, PASSWORD))).toEqual({ kind: 'go', key: null });
	});

	it('refuses a wrong password on a locked vault, with nothing changed', async () => {
		const store = await locked();
		const before = snapshot(store);
		expect(await new VaultSession(store, host).check('locked', form(OTHER))).toEqual({ kind: 'error', message: 'Wrong password. Nothing was changed.' });
		expect(snapshot(store)).toEqual(before);
	});

	it('passes the right password with its keys, which main then uses', async () => {
		const store = await locked();
		const s = new VaultSession(store, host);
		const checked = await s.check('locked', form(PASSWORD));
		if (checked.kind !== 'go') throw new Error(`expected go, got ${checked.kind}`);
		expect(checked.key).not.toBeNull();
		// A wrong password in the form: only the checked keys can open it.
		expect(await s.main('locked', form(OTHER), quiet, checked.key)).toMatchObject({ kind: 'unlocked', decrypted: 2 });
	});

	it('asks to confirm a password that is not the current one on an unlocked vault, then lets it through', async () => {
		const store = await lockedThenUnlocked();
		const s = new VaultSession(store, host);
		expect(await s.check('unlocked', form(OTHER))).toEqual({ kind: 'confirm-new-password' });
		expect(s.pendingNewPassword).toBe(true);
		expect(await s.check('unlocked', form(OTHER, 'typo typo typo'))).toEqual({ kind: 'error', message: 'The two passwords differ.' });
		expect(await s.check('unlocked', form(OTHER, OTHER))).toEqual({ kind: 'go', key: null });
	});

	it('refuses a remembered key that no longer fits, before any tab is touched', async () => {
		const store = await locked();
		const s = new VaultSession(store, host);
		s.remember = true;
		await s.main('locked', form(PASSWORD), quiet);
		await lockVault(ctx(store), ask(PASSWORD));
		await changePassword(ctx(store), () => Promise.resolve(PASSWORD), () => Promise.resolve(OTHER));
		expect(await s.check('locked', form(''))).toEqual({ kind: 'error', message: STALE_KEY });
		expect(s.keyHeld).toBe(false);
	});

	it('lets a lock with nothing to encrypt through without asking for a new password, as lock would', async () => {
		const store = await locked();
		const s = new VaultSession(store, host);
		expect(await s.check('locked', form(OTHER))).toMatchObject({ kind: 'error' });
		// Locked already, nothing in plaintext: lock returns at once, so no new-password round.
		expect(await s.check('mixed', form(OTHER))).toEqual({ kind: 'go', key: null });
		expect(s.pendingNewPassword).toBe(false);
	});

	it('lets an unfinished operation through, for main to recover under the guard', async () => {
		const s = new VaultSession(await crashedLock(), host);
		expect(await s.check('unlocked', form(PASSWORD))).toEqual({ kind: 'go', key: null });
	});
});
