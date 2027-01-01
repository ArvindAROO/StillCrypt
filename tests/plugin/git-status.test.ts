/** What the panel's Git section shows (design section 12, M5a decisions; the approved mockup). */
import { describe, expect, it } from 'vitest';
import type { GitChange, GitRepo } from '../../src/core/ports';
import { discardExtras, discardReason, gitFirstLine, gitHeadline, gitReason, hardGitReason, pullReason, pushReason, readGitStatus, type GitStatus } from '../../src/plugin/git-status';
import { gitNoticesFor } from '../../src/plugin/notices';
import { defaultRepo, fakeGit } from '../helpers/fake-git';
import { memoryStore } from '../helpers/memory-store';

const repoStatus = (repo: Partial<GitRepo> = {}, over: Partial<Extract<GitStatus, { kind: 'repo' }>> = {}): GitStatus => ({
	kind: 'repo',
	repo: defaultRepo(repo),
	changes: [],
	trashExposed: false,
	gitattributes: { state: 'ok', missing: [] },
	plaintextHistory: 0,
	configInHistory: null,
	...over,
});
const idle = { state: 'locked' as const, busy: false, conflict: false };
const ch = (code: GitChange['code'], path: string): GitChange => ({ code, path });

describe('gitReason', () => {
	it('names the first thing in the way, in order', () => {
		expect(gitReason({ kind: 'no-git' }, { ...idle, state: 'unlocked' })).toBe("Git isn't installed on this computer, or StillCrypt can't find it.");
		expect(gitReason({ kind: 'no-repo' }, { ...idle, state: 'unlocked' })).toBe("This vault isn't in a Git repository.");
		expect(gitReason(repoStatus({ operation: true, branch: null }), { ...idle, busy: true })).toBe('Finish the merge or rebase in progress first.');
		expect(gitReason(repoStatus({ branch: null }), { ...idle, busy: true })).toBe('No branch is checked out.');
		expect(gitReason(repoStatus(), { ...idle, busy: true, conflict: true })).toBe('Wait for the current operation to finish.');
		expect(gitReason(repoStatus(), { ...idle, conflict: true, state: 'unlocked' })).toBe('Finish the interrupted operation first.');
		for (const state of ['unlocked', 'mixed', 'setup', 'recovering', 'broken-config', null] as const) {
			expect(gitReason(repoStatus(), { ...idle, state })).toBe('Lock the vault first. Commit, pull and push work only on a locked vault.');
		}
		expect(gitReason(repoStatus(), idle)).toBe('');
	});
});

describe('hardGitReason', () => {
	it('the same reasons as gitReason, without the lock check', () => {
		expect(hardGitReason({ kind: 'no-git' }, idle)).toBe("Git isn't installed on this computer, or StillCrypt can't find it.");
		expect(hardGitReason(repoStatus({ operation: true }), idle)).toBe('Finish the merge or rebase in progress first.');
		expect(hardGitReason(repoStatus(), { ...idle, busy: true })).toBe('Wait for the current operation to finish.');
		expect(hardGitReason(repoStatus(), { ...idle, conflict: true })).toBe('Finish the interrupted operation first.');
		for (const state of ['unlocked', 'mixed', 'setup', 'broken-config', null] as const) expect(hardGitReason(repoStatus(), { ...idle, state })).toBe('');
	});
});

describe('pullReason', () => {
	it('says why Pull is greyed', () => {
		expect(pullReason(repoStatus({ remotes: [], upstream: null, pullFrom: null }))).toBe('This repository has no remote to pull from.');
		expect(pullReason(repoStatus({ remotes: ['backup'], upstream: null, pullFrom: null }))).toBe('This branch has no upstream branch to pull from.');
		expect(pullReason(repoStatus({}, { changes: [ch('M', 'a.md')] }))).toBe(
			'Commit your changes first. Pull works only when nothing in the vault is waiting to be committed.',
		);
		expect(pullReason(repoStatus({ upstream: null, pullFrom: 'origin/main' }))).toBe('');
		expect(pullReason(repoStatus({}, { changes: [ch('M', '.obsidian/workspace.json'), ch('A', 'Notes/.draft'), ch('M', '.gitignore')] }))).toBe('');
		expect(pullReason(repoStatus())).toBe('');
	});
});

describe('discardReason', () => {
	it('usable while unlocked, mixed or with a broken config; greyed while recovering and with no commits', () => {
		for (const state of ['locked', 'unlocked', 'mixed', 'broken-config', 'setup'] as const) expect(discardReason(repoStatus(), { ...idle, state })).toBe('');
		expect(discardReason(repoStatus(), { ...idle, state: 'recovering' })).toBe('Finish the interrupted operation first.');
		expect(discardReason(repoStatus({ hasCommits: false }), idle)).toBe('Nothing to go back to: this branch has no commits yet.');
		expect(discardReason(repoStatus({ operation: true }), idle)).toBe('Finish the merge or rebase in progress first.');
		expect(discardReason(repoStatus(), { ...idle, busy: true })).toBe('Wait for the current operation to finish.');
	});
});

describe('pushReason', () => {
	it('says why Push is greyed', () => {
		expect(pushReason(repoStatus({ remotes: [], upstream: null, ahead: 2 }))).toBe('This repository has no remote to push to.');
		expect(pushReason(repoStatus({ remotes: ['backup'], upstream: null, ahead: 2 }))).toBe('This branch has no upstream branch to push to.');
		expect(pushReason(repoStatus({ ahead: 0 }))).toBe('Nothing to push: every commit is already on origin/main.');
		expect(pushReason(repoStatus({ upstream: null, ahead: 0 }))).toBe('Nothing to push.');
		expect(pushReason(repoStatus({ ahead: 1 }))).toBe('');
		expect(pushReason(repoStatus({ upstream: null, ahead: 1 }))).toBe('');
	});
});

describe('gitHeadline', () => {
	it('matches the mockup', () => {
		expect(gitHeadline({ kind: 'no-git' })).toBe('not available');
		expect(gitHeadline({ kind: 'no-repo' })).toBe('not available');
		expect(gitHeadline(repoStatus({ operation: true }))).toBe('main, merge in progress');
		expect(gitHeadline(repoStatus({ branch: null }))).toBe('no branch checked out');
		expect(gitHeadline(repoStatus({ remotes: [], upstream: null }))).toBe('main, no remote');
		expect(gitHeadline(repoStatus({ ahead: 1 }))).toBe('main, 1 commit ahead of origin/main');
		expect(gitHeadline(repoStatus({ ahead: 3 }))).toBe('main, 3 commits ahead of origin/main');
		expect(gitHeadline(repoStatus())).toBe('main, up to date with origin/main');
		expect(gitHeadline(repoStatus({ upstream: null, ahead: 2 }))).toBe('main, not pushed yet');
	});
});

describe('gitFirstLine', () => {
	it('counts what a commit would contain, and what is waiting to be pushed', () => {
		expect(gitFirstLine(repoStatus({}, { changes: [ch('M', 'a'), ch('A', 'b')] }))).toBe("1 changed, 1 added. Only this vault's folder is committed.");
		expect(gitFirstLine(repoStatus())).toBe('Nothing to commit.');
		expect(gitFirstLine(repoStatus({ ahead: 2 }))).toBe('Nothing to commit. 2 commits to push.');
		expect(gitFirstLine(repoStatus({ ahead: 1 }, { changes: [ch('D', 'a')] }))).toBe("1 deleted. Only this vault's folder is committed. 1 commit to push.");
		expect(gitFirstLine(repoStatus({ ahead: 2, remotes: [], upstream: null }))).toBe('Nothing to commit.');
	});
});

describe('readGitStatus', () => {
	it('no git, and no repository', async () => {
		const store = memoryStore({});
		expect(await readGitStatus(store, fakeGit(store, { installed: false }), { skipHistory: false, history: null })).toEqual({ kind: 'no-git' });
		expect(await readGitStatus(store, fakeGit(store, { repo: null }), { skipHistory: false, history: null })).toEqual({ kind: 'no-repo' });
	});

	it('.trash/ counts only when it exists and Git does not ignore it', async () => {
		const read = async (files: Record<string, string>, ignored: string[]) => {
			const store = memoryStore(files);
			const s = await readGitStatus(store, fakeGit(store, { ignored }), { skipHistory: true, history: null });
			return s.kind === 'repo' && s.trashExposed;
		};
		expect(await read({ '.trash/old.md': 'x' }, [])).toBe(true);
		expect(await read({ '.trash/old.md': 'x' }, ['.trash/'])).toBe(false);
		expect(await read({ 'a.md': 'x' }, [])).toBe(false);
	});

	it('the history count: skipped, cached, or read', async () => {
		const store = memoryStore({ '.gitattributes': '*.png binary\n' });
		const git = fakeGit(store, { beforeSetup: 42 });
		const skipped = await readGitStatus(store, git, { skipHistory: true, history: null });
		expect(skipped).toMatchObject({ plaintextHistory: 0, gitattributes: { state: 'other-rules' } });
		expect(git.calls).not.toContain('commitsBeforeSetup');
		expect(await readGitStatus(store, git, { skipHistory: false, history: 7 })).toMatchObject({ plaintextHistory: 7 });
		expect(git.calls).not.toContain('commitsBeforeSetup');
		expect(await readGitStatus(store, git, { skipHistory: false, history: null })).toMatchObject({ plaintextHistory: 42 });
	});
});

describe('readGitStatus, best effort', () => {
	it('a history count that fails leaves the section usable, without the card', async () => {
		const store = memoryStore({});
		const s = await readGitStatus(store, fakeGit(store, { historyError: 'timed out' }), { skipHistory: false, history: null });
		expect(s).toMatchObject({ kind: 'repo', plaintextHistory: 0 });
	});

	it('looks for stillcrypt.json in the history only when it is missing', async () => {
		const history = { 'stillcrypt.json': { sha: 'abc1234', date: '2026-12-29', bytes: new Uint8Array(1) } };
		const present = memoryStore({ 'stillcrypt.json': '{"version":1}' });
		const g1 = fakeGit(present, { history });
		expect(await readGitStatus(present, g1, { skipHistory: true, history: null })).toMatchObject({ configInHistory: null });
		expect(g1.calls).not.toContain('lastCommitted stillcrypt.json');
		const missing = memoryStore({});
		expect(await readGitStatus(missing, fakeGit(missing, { history }), { skipHistory: true, history: null })).toMatchObject({
			configInHistory: { sha: 'abc1234', date: '2026-12-29' },
		});
	});

	it('the two-line .gitattributes state', async () => {
		const store = memoryStore({ '.gitattributes': '*.png binary\n* -text\n' });
		expect(await readGitStatus(store, fakeGit(store), { skipHistory: true, history: null })).toMatchObject({
			gitattributes: { state: 'other-rules', missing: ['stillcrypt.json -merge'] },
		});
	});
});

describe('gitNoticesFor', () => {
	it('the four cards, in order, with the approved copy', () => {
		const n = gitNoticesFor(
			repoStatus({}, { trashExposed: true, plaintextHistory: 42, gitattributes: { state: 'other-rules', missing: ['* -text', 'stillcrypt.json -merge'] } }),
			false,
			['Home (remote conflict).md', 'Daily/x (remote conflict).md'],
		);
		expect(n.map((c) => [c.id, c.tone, c.closable])).toEqual([
			['conflict-copies', 'warn', true],
			['trash', 'warn', true],
			['history', 'warn', true],
			['gitattributes', 'info', true],
		]);
		expect(n.shift()).toMatchObject({
			title: '2 files were changed on both devices',
			body: [
				"This device's version stays as it is. The other device's version is saved as a separate note in the same folder, named '<name> (remote conflict)'. Both stay encrypted: unlock to compare them, keep what you want, and delete the copy.",
			],
			list: ['Home (remote conflict).md', 'Daily/x (remote conflict).md'],
		});
		expect(n[0]).toMatchObject({
			title: "Deleted notes in .trash/ aren't encrypted",
			body: ["Obsidian keeps deleted notes there as plaintext, and Git will commit them. Add .trash/ to this vault's .gitignore, or empty the trash."],
		});
		expect(n[1]).toMatchObject({
			title: 'Earlier commits are still readable',
			body: [
				'This repository has 42 commits from before StillCrypt was set up. The notes in them stay readable on the remote and in every clone; encryption protects new commits only. To remove them, rewrite the history or start a new repository.',
			],
		});
		expect(n[2]).toMatchObject({
			title: 'Add lines to .gitattributes',
			body: [
				"This vault's .gitattributes has rules of its own, so StillCrypt didn't change it. Add these lines so Git never changes the line endings of encrypted files, and never writes conflict markers into stillcrypt.json:",
			],
			list: ['* -text', 'stillcrypt.json -merge'],
		});
		const single = gitNoticesFor(repoStatus({}, { gitattributes: { state: 'other-rules', missing: ['stillcrypt.json -merge'] } }), false, ['A (remote conflict).md']);
		expect(single.map((c) => c.title)).toEqual(['1 file was changed on both devices', 'Add a line to .gitattributes']);
		expect(single[1]!.body[0]).toBe(
			"This vault's .gitattributes has rules of its own, so StillCrypt didn't change it. Add this line so Git never changes the line endings of encrypted files, and never writes conflict markers into stillcrypt.json:",
		);
		expect(single[1]!.list).toEqual(['stillcrypt.json -merge']);
	});

	it('one commit is singular, a dismissed history card stays hidden, and no repository has no cards', () => {
		expect(gitNoticesFor(repoStatus({}, { plaintextHistory: 1 }), false, [])[0]!.body[0]).toMatch(/^This repository has 1 commit from before/);
		expect(gitNoticesFor(repoStatus({}, { plaintextHistory: 5 }), true, [])).toEqual([]);
		expect(gitNoticesFor({ kind: 'no-repo' }, false, ['x (remote conflict).md'])).toEqual([]);
		expect(gitNoticesFor(repoStatus({}, { gitattributes: { state: 'missing', missing: ['* -text', 'stillcrypt.json -merge'] } }), false, [])).toEqual([]);
	});
});

describe('discardExtras', () => {

	it('lists the dot files among the changes, new ones going to the trash', () => {
		const changes = [ch('M', 'Home.md'), ch('M', '.obsidian/workspace.json'), ch('D', '.gitignore'), ch('A', '.obsidian/plugins/calendar/main.js'), ch('M', 'stillcrypt.json')];
		expect(discardExtras(changes, 0).dots).toEqual(['M .obsidian/workspace.json', 'D .gitignore', 'A .obsidian/plugins/calendar/main.js (to the system trash)']);
	});

	it('says how many changes outside the vault folder stay', () => {
		expect(discardExtras([], 0).outside).toBe('');
		expect(discardExtras([], 1).outside).toBe('1 changed file outside the vault folder stays as it is.');
		expect(discardExtras([], 2).outside).toBe('2 changed files outside the vault folder stay as they are.');
	});
});
