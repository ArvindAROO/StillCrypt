/**
 * The simple-git runner against real git, in temporary folders (design section 12, M5a decisions). Every remote is
 * a bare repository in a local folder, never a URL. The machine's own git settings are switched off, so a URL
 * rewrite, a credential helper or commit signing in someone's ~/.gitconfig can't take part.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { nodeGitRunner, type GitRunnerOptions } from '../../src/node/git-runner';

const temps: string[] = [];
afterEach(() => {
	for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

function temp(): string {
	const t = mkdtempSync(join(tmpdir(), 'stillcrypt-git-'));
	temps.push(t);
	return t;
}

const emptyConfig = (() => {
	const dir = mkdtempSync(join(tmpdir(), 'stillcrypt-gitcfg-'));
	const file = join(dir, 'empty');
	writeFileSync(file, '');
	return file;
})();
const isolation = { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };

function git(cwd: string, ...args: string[]): string {
	return execFileSync('git', args, { cwd, env: { ...process.env, ...isolation }, encoding: 'utf8' });
}

/** A repository at `root`, with a local identity and no signing. */
function repo(root = temp()): string {
	git(root, 'init', '-q', '-b', 'main');
	git(root, 'config', 'user.name', 'Test');
	git(root, 'config', 'user.email', 'test@example.invalid');
	git(root, 'config', 'commit.gpgsign', 'false');
	return root;
}

function put(root: string, path: string, text: string): void {
	const full = join(root, ...path.split('/'));
	mkdirSync(join(full, '..'), { recursive: true });
	writeFileSync(full, text);
}

function commitAll(root: string, message = 'c'): void {
	git(root, 'add', '-A');
	git(root, 'commit', '-q', '-m', message);
}

const runner = (vault: string, env: Record<string, string> = {}, opts: Omit<GitRunnerOptions, 'env'> = {}) =>
	nodeGitRunner(vault, { ...opts, env: { ...isolation, ...env } });
const text = (b: Uint8Array | null | undefined) => (b ? new TextDecoder().decode(b) : b);

/** A hook script; git for Windows runs it through its own sh. */
function hook(root: string, name: string, body: string): void {
	const file = join(root, '.git', 'hooks', name);
	writeFileSync(file, `#!/bin/sh\n${body}\n`);
	chmodSync(file, 0o755);
}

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
		expect(await g.repo()).toEqual({ branch: 'main', operation: false, remotes: [], upstream: null, ahead: 0 });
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
		const names = ['plain.md', 'Daily/2026 12 31.md', '-n.md', ':colon.md', 'a[1].md'];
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
		for (const n of [':colon.md', '-n.md', 'a[1].md', 'a1.md']) put(root, n, n);
		const g = runner(root);
		await g.addAll();
		await g.unstage([':colon.md', '-n.md', 'a[1].md']);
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
