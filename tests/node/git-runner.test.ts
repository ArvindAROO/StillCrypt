/**
 * The simple-git runner against real git, in temporary folders (design section 12, M5a decisions). Every remote is
 * a bare repository in a local folder, never a URL. The machine's own git settings are switched off, so a URL
 * rewrite, a credential helper or commit signing in someone's ~/.gitconfig can't take part.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanTemps, commitAll, git, gitTry, hook, put, read, repo, runner, temp, text, bareRemote, clone } from '../helpers/git-sandbox';

// Windows doesn't allow ':' in a file name, so that pathspec-magic name is only tried elsewhere.
const colonName = process.platform === 'win32' ? [] : [':colon.md'];

afterEach(cleanTemps);

describe('nodeGitRunner', () => {
	it("installed is false when git can't be found", async () => {
		expect(await runner(temp(), { PATH: '' }).installed()).toBe(false);
		expect(await runner(temp()).installed()).toBe(true);
	});

	it('repo is null outside a repository', async () => {
		expect(await runner(temp()).repo()).toBeNull();
	});

	it('a fresh repository: branch, no remotes, nothing ahead, and a first commit works', async () => {
		const root = repo();
		const g = runner(root);
		expect(await g.repo()).toEqual({ branch: 'main', operation: false, remotes: [], upstream: null, ahead: 0, pullFrom: null, hasCommits: false });
		expect(await g.commitsBeforeSetup()).toBe(0);
		put(root, 'a.md', 'x');
		await g.addAll();
		expect(await g.staged()).toEqual([{ code: 'A', path: 'a.md' }]);
		expect(await g.commit('StillCrypt: 1 added', 'A a.md')).toMatch(/^[0-9a-f]{7,}$/);
		expect(git(root, 'log', '-1', '--format=%B').trim()).toBe('StillCrypt: 1 added\n\nA a.md');
	});

	it('changes and staged use vault paths, with spaces and non-ASCII names', async () => {
		const root = repo();
		put(root, 'Home.md', 'a');
		put(root, 'Gone.md', 'g');
		commitAll(root);
		put(root, 'Home.md', 'b');
		rmSync(join(root, 'Gone.md'));
		put(root, 'Daily/2026 12 31.md', 'new');
		put(root, 'Caf\u00e9/\u65e5\u8a18.md', 'new');
		const g = runner(root);
		const sort = (cs: Array<{ code: string; path: string }>) => [...cs].sort((a, b) => (a.path < b.path ? -1 : 1));
		const expected = [
			{ code: 'A', path: 'Caf\u00e9/\u65e5\u8a18.md' },
			{ code: 'A', path: 'Daily/2026 12 31.md' },
			{ code: 'D', path: 'Gone.md' },
			{ code: 'M', path: 'Home.md' },
		];
		expect(sort(await g.changes())).toEqual(expected);
		await g.addAll();
		expect(sort(await g.staged())).toEqual(expected);
	});

	it('vault in a subfolder: paths are vault-relative and addAll stages only the vault', async () => {
		const root = repo();
		put(root, 'other.md', 'o');
		put(root, 'notes/vault/a.md', 'a');
		commitAll(root);
		put(root, 'other.md', 'o2');
		put(root, 'notes/vault/a.md', 'a2');
		const g = runner(join(root, 'notes', 'vault'));
		expect(await g.changes()).toEqual([{ code: 'M', path: 'a.md' }]);
		await g.addAll();
		expect(await g.staged()).toEqual([{ code: 'M', path: 'a.md' }]);
		expect(git(root, 'diff', '--cached', '--name-only').trim()).toBe('notes/vault/a.md');
		expect((await g.stagedHeads(['a.md'], 10, 1000)).get('a.md')).toMatchObject({ size: 2 });
	});

	it('stagedHeads reads the index, not the disk, and unstage takes a file back out', async () => {
		const root = repo();
		put(root, 'keep.md', 'k');
		commitAll(root);
		put(root, 'a.md', 'staged content');
		const g = runner(root);
		await g.addAll();
		put(root, 'a.md', 'changed on disk');
		const heads = await g.stagedHeads(['a.md'], 6, 1000);
		expect(text(heads.get('a.md')?.head)).toBe('staged');
		expect(heads.get('a.md')?.size).toBe(14);
		await g.unstage(['a.md']);
		expect(await g.staged()).toEqual([]);
	});

	it('stagedHeads reads many files in one pass, and skips the content of a file over the read limit', async () => {
		const root = repo();
		const names = ['plain.md', 'Daily/2026 12 31.md', '-n.md', ...colonName, 'a[1].md'];
		for (const n of names) put(root, n, `head of ${n} and more`);
		put(root, 'big.bin', 'x'.repeat(5000));
		const g = runner(root);
		await g.addAll();
		const heads = await g.stagedHeads([...names, 'big.bin'], 8, 1000);
		for (const n of names) expect(text(heads.get(n)?.head)).toBe('head of ');
		expect(heads.get('big.bin')).toEqual({ head: null, size: 5000 });
		expect(heads.size).toBe(names.length + 1);
	});

	it('paths stay right under diff.relative=true, with a folder named like the vault inside it', async () => {
		const root = repo();
		git(root, 'config', 'diff.relative', 'true');
		put(root, 'Notes/x.md', 'outer');
		put(root, 'Notes/Notes/x.md', 'inner');
		const g = runner(join(root, 'Notes'));
		await g.addAll();
		expect((await g.staged()).map((c) => c.path).sort()).toEqual(['Notes/x.md', 'x.md']);
		const heads = await g.stagedHeads(['x.md', 'Notes/x.md'], 10, 1000);
		expect(text(heads.get('x.md')?.head)).toBe('outer');
		expect(text(heads.get('Notes/x.md')?.head)).toBe('inner');
	});

	it('unstage takes names that look like options or pathspec magic literally', async () => {
		const root = repo();
		put(root, 'keep.md', 'k');
		commitAll(root);
		for (const n of [...colonName, '-n.md', 'a[1].md', 'a1.md']) put(root, n, n);
		const g = runner(root);
		await g.addAll();
		await g.unstage([...colonName, '-n.md', 'a[1].md']);
		expect(await g.staged()).toEqual([{ code: 'A', path: 'a1.md' }]);
	});

	it('a git command that fails without a word on stderr still fails', async () => {
		const root = repo();
		put(root, 'a.md', 'first');
		commitAll(root, 'first');
		hook(root, 'pre-commit', 'exit 1');
		put(root, 'a.md', 'second');
		const g = runner(root);
		await g.addAll();
		await expect(g.commit('StillCrypt: 1 changed', 'M a.md')).rejects.toThrow(/exited with code 1/);
		expect(git(root, 'log', '--format=%s').trim()).toBe('first');
	});

	it('a commit may take longer than the read timeout', async () => {
		const root = repo();
		put(root, 'a.md', 'a');
		hook(root, 'pre-commit', 'sleep 2');
		const g = runner(root, {}, { timeouts: { read: 1000, write: 20_000, push: 20_000 } });
		await g.addAll();
		expect(await g.commit('StillCrypt: 1 added', 'A a.md')).toMatch(/^[0-9a-f]{7,}$/);
	}, 15_000);

	it("a repository git can't read is an error with git's words, not 'no repository'", async () => {
		const root = repo();
		writeFileSync(join(root, '.git', 'config'), '[core\n');
		await expect(runner(root).repo()).rejects.toThrow(/bad config/);
	});

	it('unstage works before the first commit', async () => {
		const root = repo();
		put(root, 'a.md', 'x');
		const g = runner(root);
		await g.addAll();
		await g.unstage(['a.md']);
		expect(await g.staged()).toEqual([]);
	});

	it('isIgnored follows .gitignore', async () => {
		const root = repo();
		mkdirSync(join(root, '.trash'));
		put(root, '.trash/old.md', 'x');
		const g = runner(root);
		expect(await g.isIgnored('.trash/')).toBe(false);
		put(root, '.gitignore', '.trash/\n');
		expect(await g.isIgnored('.trash/')).toBe(true);
	});

	it('commitsBeforeSetup counts commits before stillcrypt.json was added', async () => {
		const root = repo();
		put(root, 'a.md', '1');
		commitAll(root);
		put(root, 'a.md', '2');
		commitAll(root);
		const g = runner(root);
		expect(await g.commitsBeforeSetup()).toBe(2);
		put(root, 'stillcrypt.json', '{}');
		commitAll(root);
		put(root, 'a.md', '3');
		commitAll(root);
		expect(await g.commitsBeforeSetup()).toBe(2);
	});

	it('operation is true during a merge conflict', async () => {
		const root = repo();
		put(root, 'a.md', 'base');
		commitAll(root);
		git(root, 'checkout', '-q', '-b', 'side');
		put(root, 'a.md', 'side');
		commitAll(root);
		git(root, 'checkout', '-q', 'main');
		put(root, 'a.md', 'main');
		commitAll(root);
		try {
			git(root, 'merge', '-q', 'side');
		} catch {
			// The conflict is the point.
		}
		expect((await runner(root).repo())?.operation).toBe(true);
	});

	it('detached HEAD has no branch', async () => {
		const root = repo();
		put(root, 'a.md', 'x');
		commitAll(root);
		git(root, 'checkout', '-q', '--detach');
		expect((await runner(root).repo())?.branch).toBeNull();
	});

	it('push sets the upstream the first time, then ahead is 0', async () => {
		const remote = temp();
		git(remote, 'init', '-q', '--bare', '-b', 'main');
		const root = repo();
		git(root, 'remote', 'add', 'origin', remote);
		put(root, 'a.md', 'x');
		commitAll(root);
		const g = runner(root);
		expect(await g.repo()).toMatchObject({ remotes: ['origin'], upstream: null, ahead: 1 });
		expect(await g.push()).toBe('origin/main');
		expect(await g.repo()).toMatchObject({ upstream: 'origin/main', ahead: 0 });
		put(root, 'a.md', 'y');
		commitAll(root);
		expect((await g.repo())?.ahead).toBe(1);
		expect(await g.push()).toBe('origin/main');
		expect(git(remote, 'rev-parse', 'main').trim()).toBe(git(root, 'rev-parse', 'HEAD').trim());
	});

	it("a rejected push throws git's message", async () => {
		const remote = temp();
		git(remote, 'init', '-q', '--bare', '-b', 'main');
		const other = repo();
		git(other, 'remote', 'add', 'origin', remote);
		put(other, 'b.md', 'theirs');
		commitAll(other);
		git(other, 'push', '-q', 'origin', 'main');
		const root = repo();
		git(root, 'remote', 'add', 'origin', remote);
		put(root, 'a.md', 'ours');
		commitAll(root);
		await expect(runner(root).push()).rejects.toThrow(/rejected|fetch first|non-fast-forward/);
	});
});

describe('nodeGitRunner: pull and discard primitives (M5b)', () => {
	/** A remote with one commit, a clone `ours` and a clone `theirs` of it. */
	function pair(files: Record<string, string> = { 'Home.md': 'base' }) {
		const remote = bareRemote();
		const seed = clone(remote);
		for (const [p, t] of Object.entries(files)) put(seed, p, t);
		commitAll(seed, 'base');
		git(seed, 'push', '-q', 'origin', 'main');
		return { remote, ours: clone(remote), theirs: clone(remote) };
	}
	const pushFrom = (root: string, path: string, t: string, message = 'theirs') => {
		put(root, path, t);
		commitAll(root, message);
		git(root, 'push', '-q', 'origin', 'main');
	};

	it('repo reports pullFrom and hasCommits', async () => {
		const root = repo();
		expect(await runner(root).repo()).toMatchObject({ pullFrom: null, hasCommits: false });
		git(root, 'remote', 'add', 'origin', bareRemote());
		put(root, 'a.md', 'x');
		commitAll(root);
		expect(await runner(root).repo()).toMatchObject({ pullFrom: 'origin/main', hasCommits: true, upstream: null });
		const { ours } = pair();
		expect(await runner(ours).repo()).toMatchObject({ pullFrom: 'origin/main', upstream: 'origin/main' });
	});

	it('fetch brings the remote commits without changing the working tree, and countBetween counts them both ways', async () => {
		const { ours, theirs } = pair();
		pushFrom(theirs, 'Home.md', 'one');
		pushFrom(theirs, 'Home.md', 'two');
		put(ours, 'Mine.md', 'mine');
		commitAll(ours, 'mine');
		const g = runner(ours);
		await g.fetch();
		expect(read(ours, 'Home.md').toString()).toBe('base');
		expect(await g.countBetween('HEAD', 'origin/main')).toBe(2);
		expect(await g.countBetween('origin/main', 'HEAD')).toBe(1);
		await expect(g.countBetween('HEAD', 'origin/nope')).rejects.toThrow(/doesn't exist yet/);
	});

	it('readFile reads a committed file at a ref, null when absent, and refuses one over maxBytes', async () => {
		const { ours } = pair({ 'stillcrypt.json': '{"version":1}\n', 'Notes/a b.md': 'n' });
		const g = runner(join(ours, 'Notes'));
		expect(text(await runner(ours).readFile('origin/main', 'stillcrypt.json', 1000))).toBe('{"version":1}\n');
		expect(text(await g.readFile('HEAD', 'a b.md', 1000))).toBe('n');
		expect(await g.readFile('HEAD', 'missing.md', 1000)).toBeNull();
		await expect(runner(ours).readFile('HEAD', 'stillcrypt.json', 4)).rejects.toThrow(/larger than 4 bytes/);
	});

	it('lastCommitted finds a file deleted in the last commit, or only on disk, and null when never committed', async () => {
		const root = repo();
		put(root, 'stillcrypt.json', 'v1');
		commitAll(root);
		put(root, 'stillcrypt.json', 'v2');
		commitAll(root);
		const g = runner(root);
		rmSync(join(root, 'stillcrypt.json'));
		expect(text((await g.lastCommitted('stillcrypt.json', 100))?.bytes)).toBe('v2');
		commitAll(root, 'deleted');
		const found = await g.lastCommitted('stillcrypt.json', 100);
		expect(text(found?.bytes)).toBe('v2');
		expect(found?.sha).toMatch(/^[0-9a-f]{7,}$/);
		expect(found?.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(await g.lastCommitted('never.json', 100)).toBeNull();
	});

	it('merge fast-forwards, and changesBetween lists what arrived', async () => {
		const { ours, theirs } = pair();
		pushFrom(theirs, 'New.md', 'n');
		const g = runner(ours);
		await g.fetch();
		const before = (await g.head())!;
		const r = await g.merge('origin/main', 'StillCrypt: merge origin/main');
		expect(r).toEqual({ fastForward: true, unmerged: [], outside: [] });
		expect(await g.changesBetween(before, 'HEAD')).toEqual([{ code: 'A', path: 'New.md' }]);
	});

	it('merge makes a merge commit with the subject', async () => {
		const { ours, theirs } = pair();
		pushFrom(theirs, 'Theirs.md', 't');
		put(ours, 'Ours.md', 'o');
		commitAll(ours, 'ours');
		const g = runner(ours);
		await g.fetch();
		expect(await g.merge('origin/main', 'StillCrypt: merge origin/main')).toEqual({ fastForward: false, unmerged: [], outside: [] });
		expect(git(ours, 'log', '-1', '--format=%s').trim()).toBe('StillCrypt: merge origin/main');
		expect(git(ours, 'rev-parse', 'HEAD^2').trim()).toBe(git(ours, 'rev-parse', 'origin/main').trim());
	});

	it('a conflicting merge lists vault paths with their stages and leaves the merge in progress', async () => {
		const { ours, theirs } = pair({ 'Home.md': 'base', 'Daily/2026 12 31.md': 'base' });
		pushFrom(theirs, 'Home.md', 'theirs');
		put(ours, 'Home.md', 'ours');
		commitAll(ours, 'ours');
		const g = runner(ours);
		await g.fetch();
		const r = await g.merge('origin/main', 'StillCrypt: merge origin/main');
		expect(r).toEqual({ fastForward: false, unmerged: [{ path: 'Home.md', base: true, ours: true, theirs: true }], outside: [] });
		expect((await g.repo())?.operation).toBe(true);
		await g.abortMerge();
		expect((await g.repo())?.operation).toBe(false);
		expect(read(ours, 'Home.md').toString()).toBe('ours');
	});

	it('modify/delete conflicts report the missing side', async () => {
		const { ours, theirs } = pair({ 'A.md': 'a', 'B.md': 'b' });
		put(theirs, 'A.md', 'changed there');
		rmSync(join(theirs, 'B.md'));
		commitAll(theirs);
		git(theirs, 'push', '-q', 'origin', 'main');
		rmSync(join(ours, 'A.md'));
		put(ours, 'B.md', 'changed here');
		commitAll(ours);
		const g = runner(ours);
		await g.fetch();
		const r = await g.merge('origin/main', 'm');
		const byPath = Object.fromEntries(r.unmerged.map((u) => [u.path, u]));
		expect(byPath['A.md']).toEqual({ path: 'A.md', base: true, ours: false, theirs: true });
		expect(byPath['B.md']).toEqual({ path: 'B.md', base: true, ours: true, theirs: false });
	});

	it('a conflict outside the vault folder is listed in outside', async () => {
		const { ours, theirs } = pair({ 'other.md': 'base', 'vault/Home.md': 'base' });
		put(theirs, 'other.md', 'theirs');
		put(theirs, 'vault/Home.md', 'theirs');
		commitAll(theirs);
		git(theirs, 'push', '-q', 'origin', 'main');
		put(ours, 'other.md', 'ours');
		put(ours, 'vault/Home.md', 'ours');
		commitAll(ours);
		const g = runner(join(ours, 'vault'));
		await g.fetch();
		const r = await g.merge('origin/main', 'm');
		expect(r.unmerged).toEqual([{ path: 'Home.md', base: true, ours: true, theirs: true }]);
		expect(r.outside).toEqual(['other.md']);
	});

	it("unrelated histories are refused with git's message", async () => {
		const { remote } = pair();
		const root = repo();
		put(root, 'Mine.md', 'm');
		commitAll(root);
		git(root, 'remote', 'add', 'origin', remote);
		const g = runner(root);
		await g.fetch();
		await expect(g.merge('origin/main', 'm')).rejects.toThrow(/unrelated histories/);
		expect((await g.repo())?.operation).toBe(false);
	});

	it('keepBoth writes theirs to the copy and leaves ours in place, both staged', async () => {
		const names = ['Daily/2026 12 31.md', 'Caf\u00e9/\u65e5\u8a18.md', '-dash.md'];
		const { ours, theirs } = pair(Object.fromEntries(names.map((n) => [n, 'base'])));
		for (const n of names) put(theirs, n, `theirs ${n}`);
		commitAll(theirs);
		git(theirs, 'push', '-q', 'origin', 'main');
		for (const n of names) put(ours, n, `ours ${n}`);
		commitAll(ours);
		const g = runner(ours);
		await g.fetch();
		const r = await g.merge('origin/main', 'm');
		expect(r.unmerged.map((u) => u.path).sort()).toEqual([...names].sort());
		for (const n of names) {
			const copy = n.replace(/\.md$/, ' (remote conflict).md');
			await g.keepBoth(n, copy);
			expect(read(ours, n).toString()).toBe(`ours ${n}`);
			expect(read(ours, copy).toString()).toBe(`theirs ${n}`);
		}
		expect(git(ours, 'ls-files', '-u').trim()).toBe('');
		await g.commit('StillCrypt: merge origin/main, 3 conflict copies', 'C ...');
		expect(git(ours, 'rev-parse', 'HEAD^2').trim()).toBe(git(ours, 'rev-parse', 'origin/main').trim());
	});

	it('takeSide keeps one side and stages it', async () => {
		const { ours, theirs } = pair({ 'A.md': 'a' });
		pushFrom(theirs, 'A.md', 'changed there');
		rmSync(join(ours, 'A.md'));
		commitAll(ours);
		const g = runner(ours);
		await g.fetch();
		await g.merge('origin/main', 'm');
		await g.takeSide('A.md', 'theirs');
		expect(read(ours, 'A.md').toString()).toBe('changed there');
		expect(git(ours, 'ls-files', '-u').trim()).toBe('');
	});

	it('stagePaths stages a file written by hand during a merge', async () => {
		const { ours, theirs } = pair({ 'stillcrypt.json': 'base' });
		pushFrom(theirs, 'stillcrypt.json', 'theirs');
		put(ours, 'stillcrypt.json', 'ours');
		commitAll(ours);
		const g = runner(ours);
		await g.fetch();
		await g.merge('origin/main', 'm');
		put(ours, 'stillcrypt.json', 'merged');
		await g.stagePaths(['stillcrypt.json']);
		expect(git(ours, 'ls-files', '-u').trim()).toBe('');
	});

	it('discardTracked restores changed and deleted files and unstages new ones, inside the vault only', async () => {
		const root = repo();
		put(root, 'other.md', 'o');
		put(root, 'vault/Home.md', 'h');
		put(root, 'vault/Gone.md', 'g');
		commitAll(root);
		put(root, 'other.md', 'o2');
		put(root, 'vault/Home.md', 'h2');
		rmSync(join(root, 'vault', 'Gone.md'));
		put(root, 'vault/New.md', 'n');
		git(root, 'add', '-A');
		const g = runner(join(root, 'vault'));
		await g.discardTracked();
		expect(read(root, 'vault/Home.md').toString()).toBe('h');
		expect(read(root, 'vault/Gone.md').toString()).toBe('g');
		expect(git(root, 'diff', '--cached', '--name-only', '--', 'vault').trim()).toBe('');
		expect(read(root, 'vault/New.md').toString()).toBe('n');
		expect(read(root, 'other.md').toString()).toBe('o2');
		expect(git(root, 'diff', '--cached', '--name-only').trim()).toBe('other.md');
	});

	it('discardTracked works when nothing under the vault was ever committed', async () => {
		const root = repo();
		put(root, 'other.md', 'o');
		commitAll(root);
		put(root, 'vault/New.md', 'n');
		git(root, 'add', '-A');
		await runner(join(root, 'vault')).discardTracked();
		expect(git(root, 'diff', '--cached', '--name-only').trim()).toBe('');
		expect(gitTry(root, 'rev-parse', '-q', '--verify', 'HEAD')).toBe(true);
	});

	it('outsideChanges counts changed files outside the vault folder, and 0 for a vault at the root', async () => {
		const root = repo();
		put(root, 'other.md', 'o');
		put(root, 'vault/Home.md', 'h');
		commitAll(root);
		put(root, 'other.md', 'o2');
		put(root, 'notes/new.md', 'n');
		put(root, 'vault/Home.md', 'h2');
		expect(await runner(join(root, 'vault')).outsideChanges()).toBe(2);
		expect(await runner(root).outsideChanges()).toBe(0);
	});
});
