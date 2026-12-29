import { describe, expect, it } from 'vitest';
import { lockVault } from '../../src/core/ops/lock';
import { changePassword } from '../../src/core/ops/passwd';
import { unlockVault } from '../../src/core/ops/unlock';
import type { ProgressEvent } from '../../src/core/txn/engine';
import { COMMITTED_PATH } from '../../src/core/txn/paths';
import { isLocked } from '../../src/core/format/container';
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
