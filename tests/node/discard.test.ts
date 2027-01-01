/**
 * Discard on real git and the real file store (design section 12, M5b decisions): changed and deleted files go
 * back to the last commit, new ones go to the trash first. Works locked, unlocked or mixed.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { StillCryptError } from '../../src/core/errors';
import { discardVault } from '../../src/core/ops/discard';
import { unlockVault } from '../../src/core/ops/unlock';
import { readStatus } from '../../src/plugin/status';
import { cleanSeeds, copyCipher, device, twoDevices } from '../helpers/devices';
import { cleanTemps, git, put, repo, runner } from '../helpers/git-sandbox';
import { ask, PASSWORD } from '../helpers/ops';

afterEach(cleanTemps);
afterAll(cleanSeeds);

const bytes = (dir: string, path: string) => readFileSync(join(dir, ...path.split('/')));
/** A trash that records what it was given and removes it, as the system trash would. */
function fakeTrash(vault: string, failOn?: string) {
	const trashed: string[] = [];
	const trash = (path: string) => {
		if (path === failOn) return Promise.reject(new Error('the trash is full'));
		trashed.push(path);
		rmSync(join(vault, ...path.split('/')));
		return Promise.resolve();
	};
	return Object.assign(trash, { trashed });
}
const code = async (p: Promise<unknown>) => {
	const e: unknown = await p.then(() => null, (x: unknown) => x);
	expect(e).toBeInstanceOf(StillCryptError);
	return (e as StillCryptError).code;
};

describe('discardVault', { timeout: 60_000 }, () => {
	it('on a locked vault: changed and deleted files come back, new ones go to the trash, ignored ones stay', async () => {
		const d = await twoDevices();
		const home = bytes(d.a, 'Home.md');
		const ideas = bytes(d.a, 'Ideas.md');
		copyCipher(d.a, 'Project X.md', 'Home.md');
		rmSync(join(d.a, 'Ideas.md'));
		copyCipher(d.a, 'Project X.md', 'Staged.md');
		git(d.repoA, 'add', 'Staged.md');
		put(d.a, 'Draft.md', '# Draft\n');
		put(d.a, '.stillcrypt/keep.txt', 'ignored');
		const trash = fakeTrash(d.a);
		const r = await discardVault(device(d.a), runner(d.a), trash);
		expect(r.kind).toBe('discarded');
		expect(trash.trashed.sort()).toEqual(['Draft.md', 'Staged.md']);
		expect(bytes(d.a, 'Home.md')).toEqual(home);
		expect(bytes(d.a, 'Ideas.md')).toEqual(ideas);
		expect(existsSync(join(d.a, '.stillcrypt', 'keep.txt'))).toBe(true);
		expect(git(d.repoA, 'status', '--porcelain', '-uall')).toBe('');
		expect((await readStatus(device(d.a).store)).state).toBe('locked');
	});

	it('on an unlocked vault the files go back to the committed ciphertext, and the vault reads as locked', async () => {
		const d = await twoDevices();
		const home = bytes(d.a, 'Home.md');
		await unlockVault(device(d.a), ask(PASSWORD));
		put(d.a, 'Home.md', '# Home\n\nEdited while unlocked.\n');
		const r = await discardVault(device(d.a), runner(d.a), fakeTrash(d.a));
		expect(r.kind).toBe('discarded');
		expect(bytes(d.a, 'Home.md')).toEqual(home);
		expect((await readStatus(device(d.a).store)).state).toBe('locked');
	});

	it('a file staged and then deleted is not sent to the trash', async () => {
		const d = await twoDevices();
		copyCipher(d.a, 'Project X.md', 'Staged.md');
		git(d.repoA, 'add', 'Staged.md');
		rmSync(join(d.a, 'Staged.md'));
		const trash = fakeTrash(d.a);
		expect((await discardVault(device(d.a), runner(d.a), trash)).kind).toBe('discarded');
		expect(trash.trashed).toEqual([]);
		expect(git(d.repoA, 'status', '--porcelain', '-uall')).toBe('');
	});

	it('nothing changed: nothing, and Git is not touched', async () => {
		const d = await twoDevices();
		const head = git(d.repoA, 'rev-parse', 'HEAD');
		expect(await discardVault(device(d.a), runner(d.a), fakeTrash(d.a))).toEqual({ kind: 'nothing' });
		expect(git(d.repoA, 'rev-parse', 'HEAD')).toBe(head);
	});

	it('a branch with no commits: NO_COMMITS', async () => {
		const root = repo();
		put(root, 'a.md', 'x');
		expect(await code(discardVault(device(root), runner(root), fakeTrash(root)))).toBe('NO_COMMITS');
		expect(existsSync(join(root, 'a.md'))).toBe(true);
	});

	it('a file the trash refuses: TRASH_FAILED naming it, and Git is not touched', async () => {
		const d = await twoDevices();
		copyCipher(d.a, 'Project X.md', 'Home.md');
		put(d.a, 'Draft.md', '# Draft\n');
		const changed = bytes(d.a, 'Home.md');
		const p = discardVault(device(d.a), runner(d.a), fakeTrash(d.a, 'Draft.md'));
		const e: unknown = await p.then(() => null, (x: unknown) => x);
		expect((e as StillCryptError).code).toBe('TRASH_FAILED');
		expect((e as StillCryptError).paths).toEqual(['Draft.md']);
		expect(bytes(d.a, 'Home.md')).toEqual(changed);
	});

	it('a vault in a subfolder: only the vault folder goes back', async () => {
		const d = await twoDevices({ sub: 'vault', outside: { 'other.md': 'base\n' } });
		put(d.repoA, 'other.md', 'changed outside\n');
		copyCipher(d.a, 'Project X.md', 'Home.md');
		await discardVault(device(d.a), runner(d.a), fakeTrash(d.a));
		expect(bytes(d.repoA, 'other.md').toString()).toBe('changed outside\n');
		expect(git(d.repoA, 'status', '--porcelain', '-uall').trim()).toBe('M other.md');
	});

	it('refuses while a journal waits for recovery', async () => {
		const d = await twoDevices();
		put(d.a, '.stillcrypt/journal.json', '{}');
		copyCipher(d.a, 'Project X.md', 'Home.md');
		expect(await code(discardVault(device(d.a), runner(d.a), fakeTrash(d.a)))).toBe('RECOVERY_NEEDED');
	});

	it('works with a stillcrypt.json StillCrypt cannot read', async () => {
		const d = await twoDevices();
		const config = bytes(d.a, 'stillcrypt.json');
		put(d.a, 'stillcrypt.json', '{ broken');
		expect((await readStatus(device(d.a).store)).state).toBe('broken-config');
		await discardVault(device(d.a), runner(d.a), fakeTrash(d.a));
		expect(bytes(d.a, 'stillcrypt.json')).toEqual(config);
	});
});
