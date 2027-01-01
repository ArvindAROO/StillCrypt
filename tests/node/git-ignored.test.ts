/**
 * Files Git ignores are left alone (design section 10): the walk never enters a folder Git ignores and leaves out
 * ignored files, except those Git tracks anyway, because a commit still takes them. Real git in temp folders.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultConfig } from '../../src/core/config/config';
import { scanVault } from '../../src/core/state';
import { isAlwaysExcludedDir } from '../../src/core/scope/scope';
import { nodeFileStore } from '../../src/node/fs-store';
import { withGitIgnored } from '../../src/node/git-ignored';
import { cleanTemps, git, put, repo, runner, temp } from '../helpers/git-sandbox';

afterEach(cleanTemps);

async function walked(vault: string): Promise<string[]> {
	const out: string[] = [];
	for await (const e of withGitIgnored(nodeFileStore(vault), runner(vault)).walk(isAlwaysExcludedDir)) out.push(e.path);
	return out;
}

function withIgnoredFolders(root: string, vault = root): void {
	put(vault, '.gitignore', 'node_modules/\nvenv\n*.log\n');
	put(vault, 'Notes/a.md', '# a\n');
	put(vault, 'Notes/debug.log', 'x\n');
	put(vault, 'node_modules/pkg/README.md', '# readme\n');
	put(vault, 'venv/lib/DOC.md', '# doc\n');
	git(root, 'add', '-A');
	git(root, 'commit', '-q', '-m', 'c');
}

describe('GitRunner.ignored', () => {
	it('lists ignored folders with a trailing slash and ignored files, vault-relative', async () => {
		const root = repo();
		withIgnoredFolders(root);
		expect((await runner(root).ignored()).sort()).toEqual(['Notes/debug.log', 'node_modules/', 'venv/']);
	});

	it('is empty outside a repository', async () => {
		const vault = temp();
		put(vault, 'node_modules/pkg/README.md', '# readme\n');
		expect(await runner(vault).ignored()).toEqual([]);
	});

	it('is empty when git is not installed', async () => {
		const vault = temp();
		expect(await runner(vault, { PATH: '' }).ignored()).toEqual([]);
	});
});

describe('withGitIgnored', () => {
	it('never walks what Git ignores', async () => {
		const root = repo();
		withIgnoredFolders(root);
		expect(await walked(root)).toEqual(['.gitignore', 'Notes/a.md']);
	});

	it('still walks a file Git tracks inside an ignored folder, since a commit takes it', async () => {
		const root = repo();
		withIgnoredFolders(root);
		put(root, 'node_modules/kept.md', '# kept\n');
		git(root, 'add', '-f', 'node_modules/kept.md');
		expect(await walked(root)).toEqual(['.gitignore', 'Notes/a.md', 'node_modules/kept.md']);
	});

	it('uses vault-relative paths when the vault is a folder inside the repository', async () => {
		const root = repo();
		const vault = join(root, 'vault');
		mkdirSync(vault);
		withIgnoredFolders(root, vault);
		expect(await walked(vault)).toEqual(['.gitignore', 'Notes/a.md']);
	});

	it('leaves out an ignored file whose name the disk keeps decomposed (NFD)', async () => {
		const root = repo();
		const nfd = 'Caf\u0065\u0301.md';
		put(root, '.gitignore', 'Caf*\n');
		put(root, nfd, '# cafe\n');
		put(root, 'Notes/a.md', '# a\n');
		expect(await walked(root)).toEqual(['.gitignore', 'Notes/a.md']);
	});

	it("stops with git's words when git can't say what it ignores, rather than guess", async () => {
		const root = repo();
		withIgnoredFolders(root);
		put(root, '.git/index', 'garbage');
		await expect(walked(root)).rejects.toMatchObject({ code: 'GIT_IGNORED', message: expect.stringMatching(/^Git couldn't list the files it ignores, so nothing was changed\. Git said: .*index/) as unknown });
	});

	it('walks everything outside a repository', async () => {
		const vault = temp();
		put(vault, 'Notes/a.md', '# a\n');
		put(vault, 'node_modules/pkg/README.md', '# readme\n');
		expect(await walked(vault)).toEqual(['Notes/a.md', 'node_modules/pkg/README.md']);
	});

	it('keeps ignored notes out of the scan, so a lock never encrypts them', async () => {
		const root = repo();
		withIgnoredFolders(root);
		const scan = await scanVault(withGitIgnored(nodeFileStore(root), runner(root)), defaultConfig());
		expect(scan.toEncrypt.map((f) => f.path)).toEqual(['Notes/a.md']);
	});
});
