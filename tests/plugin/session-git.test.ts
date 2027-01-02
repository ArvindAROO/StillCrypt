/** Commit and push from the panel's session (design section 12, M5a decisions): one run at a time, only while locked. */
import { describe, expect, it } from 'vitest';
import { lockVault } from '../../src/core/ops/lock';
import { unlockVault } from '../../src/core/ops/unlock';
import { VaultSession } from '../../src/plugin/session';
import { defaultRepo, fakeGit, type FakeGitOptions } from '../helpers/fake-git';
import { memoryStore, type MemoryStore } from '../helpers/memory-store';
import { ask, ctx, host, PASSWORD } from '../helpers/ops';

const notes = { 'a.md': '# A\n\nSee [[B]].\n', 'B.md': '# B\n' };
const NOT_LOCKED = 'Lock the vault first. Commit, pull and push work only on a locked vault.';
const BUSY = 'StillCrypt is already working; wait for it to finish.';

async function locked(): Promise<MemoryStore> {
	const store = memoryStore(notes);
	await lockVault(ctx(store), ask(PASSWORD));
	return store;
}

const session = (store: MemoryStore, opts: FakeGitOptions = {}, trash: ((path: string) => Promise<void>) | undefined = (p) => store.remove(p)) => {
	const git = fakeGit(store, opts);
	return { git, s: new VaultSession(store, host, git, trash) };
};
/** A locked vault whose files are all committed in the fake repository. */
async function committed(opts: FakeGitOptions = {}, trash?: (path: string) => Promise<void>) {
	const store = await locked();
	const r = session(store, opts, trash ?? ((p) => store.remove(p)));
	r.git.commitAll();
	return { store, ...r };
}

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

	it('without a runner, every Git action says Git is missing', async () => {
		const s = new VaultSession(memoryStore({}), host);
		const noGit = { kind: 'error', message: "Git isn't installed on this computer, or StillCrypt can't find it." };
		expect(await s.commit()).toEqual(noGit);
		expect(await s.push()).toEqual(noGit);
		expect(await s.pull(() => undefined)).toEqual(noGit);
		expect(await s.discard()).toEqual(noGit);
		expect(await s.restoreConfig()).toEqual(noGit);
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

describe('session pull', () => {
	it('nothing new', async () => {
		const { s } = await committed();
		const phases: string[] = [];
		expect(await s.pull((p) => phases.push(p))).toEqual({ kind: 'up-to-date' });
		expect(phases).toEqual(['Fetching from origin/main']);
	});

	it('the phases of a merge', async () => {
		const { s } = await committed({ pull: { behind: 2, ahead: 0, merge: { fastForward: true, unmerged: [], outside: [] } } });
		const phases: string[] = [];
		expect(await s.pull((p) => phases.push(p))).toEqual({ kind: 'pulled', from: 'origin/main', commits: 2, fastForward: true, summary: '', copies: [], kept: [] });
		expect(phases).toEqual(['Fetching from origin/main', 'Merging origin/main']);
	});

	it('refuses an unlocked vault', async () => {
		const { store, s } = await committed();
		await unlockVault(ctx(store), ask(PASSWORD));
		expect(await s.pull(() => undefined)).toEqual({ kind: 'error', message: NOT_LOCKED });
	});

	it('refuses uncommitted changes', async () => {
		const { s } = session(await locked());
		expect(await s.pull(() => undefined)).toEqual({
			kind: 'error',
			message: 'Commit your changes first. Pull works only when nothing in the vault is waiting to be committed.',
		});
	});

	it("a failed fetch is git's words", async () => {
		const { s } = await committed({ fetchError: "fatal: '/gone' does not appear to be a git repository" });
		expect(await s.pull(() => undefined)).toEqual({ kind: 'error', message: "Git said: fatal: '/gone' does not appear to be a git repository" });
	});

	it('a failure after the merge started says the pull was undone', async () => {
		const unmerged = [{ path: 'a.md', base: true, ours: true, theirs: true }];
		const { s, git } = await committed({ pull: { behind: 1, ahead: 1, merge: { fastForward: false, unmerged, outside: [] } } });
		expect(await s.pull(() => undefined)).toEqual({ kind: 'error', message: 'Git said: fakeGit does not merge. The pull was undone.' });
		expect(git.calls).toContain('abortMerge');
	});

	it('a second click while a pull runs does not start a second one', async () => {
		const { s, git } = await committed();
		const first = s.pull(() => undefined);
		expect(await s.pull(() => undefined)).toEqual({ kind: 'error', message: BUSY });
		expect(await first).toEqual({ kind: 'up-to-date' });
		expect(git.calls.filter((c) => c === 'fetch')).toHaveLength(1);
	});
});

describe('session discard', () => {
	it('the preview reads the changes and the count outside the vault folder when asked', async () => {
		const { store, s } = await committed({ outside: 2 });
		store.put('.obsidian/workspace.json', new TextEncoder().encode('{}'));
		expect(await s.discardPreview()).toEqual({ kind: 'preview', changes: [{ code: 'A', path: '.obsidian/workspace.json' }], outside: 2 });
	});

	it('while locked: says what went back', async () => {
		const { store, s } = await committed();
		store.put('B.md', store.files()['a.md']!);
		expect(await s.discard()).toEqual({ kind: 'discarded', summary: '1 changed' });
	});

	it('while unlocked: no summary, and the files are the committed ciphertext again', async () => {
		const { store, s } = await committed();
		const before = store.files()['a.md'];
		await unlockVault(ctx(store), ask(PASSWORD));
		expect(await s.discard()).toEqual({ kind: 'discarded', summary: null });
		expect(store.files()['a.md']).toEqual(before);
	});

	it('nothing to discard', async () => {
		const { s } = await committed();
		expect(await s.discard()).toEqual({ kind: 'nothing' });
	});

	it('new files go to the trash', async () => {
		const trashed: string[] = [];
		const { store, s } = await committed({}, (p) => {
			trashed.push(p);
			return store.remove(p);
		});
		store.put('Draft.md', '# Draft\n');
		expect(await s.discard()).toMatchObject({ kind: 'discarded' });
		expect(trashed).toEqual(['Draft.md']);
	});

	it('no system trash: nothing is discarded', async () => {
		const store = await locked();
		const git = fakeGit(store);
		git.commitAll();
		store.put('Draft.md', '# Draft\n');
		const s = new VaultSession(store, host, git);
		expect(await s.discard()).toEqual({ kind: 'error', message: "StillCrypt can't reach the system trash here, so nothing was discarded." });
		expect(git.calls).not.toContain('discardTracked');
	});

	it('a second click while a discard runs does not start a second one', async () => {
		const { store, s, git } = await committed();
		store.put('B.md', store.files()['a.md']!);
		const first = s.discard();
		expect(await s.discard()).toEqual({ kind: 'error', message: BUSY });
		await first;
		expect(git.calls.filter((c) => c === 'discardTracked')).toHaveLength(1);
	});
});

describe('session restoreConfig', () => {
	it('restores from the history', async () => {
		const { store, s } = await committed();
		const bytes = store.files()['stillcrypt.json']!;
		await store.remove('stillcrypt.json');
		const { s: s2 } = session(store, { history: { 'stillcrypt.json': { sha: 'abc1234', date: '2026-12-29', bytes } } });
		expect(await s2.restoreConfig()).toEqual({ kind: 'restored', sha: 'abc1234' });
		expect(store.files()['stillcrypt.json']).toEqual(bytes);
		expect(await s.restoreConfig()).toEqual({ kind: 'error', message: 'stillcrypt.json is already there.' });
	});
});
