/** Commit and push from the panel's session (design section 12, M5a decisions): one run at a time, only while locked. */
import { describe, expect, it } from 'vitest';
import { lockVault } from '../../src/core/ops/lock';
import { unlockVault } from '../../src/core/ops/unlock';
import { VaultSession } from '../../src/plugin/session';
import { defaultRepo, fakeGit, type FakeGitOptions } from '../helpers/fake-git';
import { memoryStore, type MemoryStore } from '../helpers/memory-store';
import { ask, ctx, host, PASSWORD } from '../helpers/ops';

const notes = { 'a.md': '# A\n\nSee [[B]].\n', 'B.md': '# B\n' };
const NOT_LOCKED = 'Lock the vault first. Commit and push work only on a locked vault.';
const BUSY = 'StillCrypt is already working; wait for it to finish.';

async function locked(): Promise<MemoryStore> {
	const store = memoryStore(notes);
	await lockVault(ctx(store), ask(PASSWORD));
	return store;
}

const session = (store: MemoryStore, opts: FakeGitOptions = {}) => {
	const git = fakeGit(store, opts);
	return { git, s: new VaultSession(store, host, git) };
};

describe('session commit', () => {
	it('commits a locked vault', async () => {
		const { s } = session(await locked());
		expect(await s.commit()).toEqual({ kind: 'committed', sha: 'abc1234', subject: 'StillCrypt: 5 added', tooLarge: [] });
	});

	it('refuses an unlocked vault', async () => {
		const store = await locked();
		await unlockVault(ctx(store), ask(PASSWORD));
		expect(await session(store).s.commit()).toEqual({ kind: 'error', message: NOT_LOCKED });
	});

	it('nothing to commit', async () => {
		const { s } = session(await locked());
		await s.commit();
		expect(await s.commit()).toEqual({ kind: 'nothing' });
	});

	it("a git error is shown as git's words", async () => {
		const { s } = session(await locked(), { commitError: 'Author identity unknown' });
		expect(await s.commit()).toEqual({ kind: 'error', message: 'Git said: Author identity unknown' });
	});

	it('plaintext caught in the index is named', async () => {
		const store = await locked();
		const { s } = session(store, { onAdd: () => store.put('New.md', '# Secret\n') });
		expect(await s.commit()).toEqual({
			kind: 'error',
			message: 'These files would have been committed as plaintext, so nothing was committed: New.md. Lock the vault and try again.',
		});
	});

	it('a second click while a commit runs does not start a second one', async () => {
		const { s, git } = session(await locked());
		const first = s.commit();
		expect(await s.commit()).toEqual({ kind: 'error', message: BUSY });
		expect(await first).toMatchObject({ kind: 'committed' });
		expect(git.calls.filter((c) => c === 'commit')).toHaveLength(1);
	});

	it('a commit while a lock runs is refused', async () => {
		const store = await locked();
		await unlockVault(ctx(store), ask(PASSWORD));
		const { s } = session(store);
		const lock = s.main('unlocked', { password: PASSWORD, confirm: '' }, () => undefined);
		expect(await s.commit()).toEqual({ kind: 'error', message: BUSY });
		await lock;
	});
});

describe('session push', () => {
	it('pushes and says how many commits went', async () => {
		const { s } = session(await locked(), { repo: defaultRepo({ ahead: 2 }) });
		expect(await s.push()).toEqual({ kind: 'pushed', commits: 2, target: 'origin/main' });
	});

	it('nothing to push', async () => {
		const { s, git } = session(await locked(), { repo: defaultRepo({ ahead: 0 }) });
		expect(await s.push()).toEqual({ kind: 'error', message: 'Nothing to push.' });
		expect(git.calls).not.toContain('push');
	});

	it("a failed push keeps git's words", async () => {
		const { s } = session(await locked(), { repo: defaultRepo({ ahead: 1 }), pushError: ' ! [rejected] main -> main (fetch first)' });
		expect(await s.push()).toEqual({ kind: 'push-failed', gitSays: ' ! [rejected] main -> main (fetch first)' });
	});

	it('refuses an unlocked vault', async () => {
		const store = await locked();
		await unlockVault(ctx(store), ask(PASSWORD));
		expect(await session(store, { repo: defaultRepo({ ahead: 1 }) }).s.push()).toEqual({ kind: 'error', message: NOT_LOCKED });
	});

	it('a second click while a push runs does not start a second one', async () => {
		const { s, git } = session(await locked(), { repo: defaultRepo({ ahead: 1 }) });
		const first = s.push();
		expect(await s.push()).toEqual({ kind: 'error', message: BUSY });
		await first;
		expect(git.calls.filter((c) => c === 'push')).toHaveLength(1);
	});
});

describe('session gitStatus', () => {
	it('no runner means no git', async () => {
		expect(await new VaultSession(memoryStore({}), host).gitStatus({ skipHistory: false })).toEqual({ kind: 'no-git' });
	});

	it('the history count is read once, and again after a commit', async () => {
		const { s, git } = session(await locked(), { beforeSetup: 3 });
		expect(await s.gitStatus({ skipHistory: false })).toMatchObject({ plaintextHistory: 3 });
		await s.gitStatus({ skipHistory: false });
		expect(git.calls.filter((c) => c === 'commitsBeforeSetup')).toHaveLength(1);
		await s.commit();
		await s.gitStatus({ skipHistory: false });
		expect(git.calls.filter((c) => c === 'commitsBeforeSetup')).toHaveLength(2);
	});

	it('git found once is not asked again', async () => {
		const { s, git } = session(await locked());
		await s.gitStatus({ skipHistory: true });
		await s.gitStatus({ skipHistory: true });
		expect(git.calls.filter((c) => c === 'installed')).toHaveLength(1);
	});
});
