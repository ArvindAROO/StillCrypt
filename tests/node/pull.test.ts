/**
 * Pull on real git and the real file store (design section 12, M5b decisions). Two devices share a bare remote in
 * a temporary folder, never a URL. Notes are changed by copying another locked file's bytes over them (a valid
 * locked note with other content), so most tests derive no key at all.
 */
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { CantMergeError, StillCryptError } from '../../src/core/errors';
import { changePassword } from '../../src/core/ops/passwd';
import { pullVault } from '../../src/core/ops/pull';
import { unlockVault } from '../../src/core/ops/unlock';
import type { GitRunner } from '../../src/core/ports';
import { scanVault } from '../../src/core/state';
import { readConfig } from '../../src/core/config/config';
import { cleanSeeds, commitIn, copyCipher, device, editConfig, pushFrom, twoDevices } from '../helpers/devices';
import { bareRemote, cleanTemps, commitAll, git, gitTry, put, repo, runner } from '../helpers/git-sandbox';
import { ask, OTHER, PASSWORD } from '../helpers/ops';

afterEach(cleanTemps);
afterAll(cleanSeeds);

const bytes = (dir: string, path: string) => readFileSync(join(dir, ...path.split('/')));
const pull = (vault: string, g: GitRunner = runner(vault)) => pullVault(device(vault), g);
const rejects = async (p: Promise<unknown>, code: string) => {
	const e: unknown = await p.then(() => null, (x: unknown) => x);
	expect(e).toBeInstanceOf(StillCryptError);
	expect((e as StillCryptError).code).toBe(code);
	return e as StillCryptError;
};
/** Everything that says "nothing changed": HEAD, no merge in progress, a clean status. */
const state = (repoDir: string) => ({
	head: git(repoDir, 'rev-parse', 'HEAD').trim(),
	merging: gitTry(repoDir, 'rev-parse', '-q', '--verify', 'MERGE_HEAD'),
	status: git(repoDir, 'status', '--porcelain', '-uall'),
});
/** Device B changes a note (by copying another locked note over it), commits and pushes. */
function theirs(d: { b: string; repoB: string }, from: string, to: string) {
	copyCipher(d.b, from, to);
	commitIn(d.repoB, 'theirs');
	pushFrom(d.repoB);
}
function ours(d: { a: string; repoA: string }, from: string, to: string) {
	copyCipher(d.a, from, to);
	commitIn(d.repoA, 'ours');
}

describe('pullVault', { timeout: 60_000 }, () => {
	it('refuses an unlocked vault', async () => {
		const d = await twoDevices();
		await unlockVault(device(d.a), ask(PASSWORD));
		await rejects(pull(d.a), 'NOT_LOCKED');
	});

	it('refuses uncommitted changes', async () => {
		const d = await twoDevices();
		copyCipher(d.a, 'Ideas.md', 'Home.md');
		await rejects(pull(d.a), 'UNCOMMITTED');
	});

	it('refuses a branch with nothing to pull from', async () => {
		const d = await twoDevices();
		git(d.repoA, 'remote', 'remove', 'origin');
		await rejects(pull(d.a), 'NO_UPSTREAM');
	});

	it('nothing new: up-to-date, no merge', async () => {
		const d = await twoDevices();
		const before = state(d.repoA);
		expect(await pull(d.a)).toEqual({ kind: 'up-to-date' });
		expect(state(d.repoA)).toEqual(before);
	});

	it("fast-forward: the other device's files arrive, summary counts them", async () => {
		const d = await twoDevices();
		copyCipher(d.b, 'Ideas.md', 'Home.md');
		copyCipher(d.b, 'Ideas.md', 'New.md');
		commitIn(d.repoB, 'one');
		copyCipher(d.b, 'Ideas.md', 'Project X.md');
		commitIn(d.repoB, 'two');
		pushFrom(d.repoB);
		const r = await pull(d.a);
		expect(r).toEqual({ kind: 'pulled', from: 'origin/main', commits: 2, fastForward: true, summary: '2 changed, 1 added', copies: [], kept: [] });
		expect(bytes(d.a, 'New.md')).toEqual(bytes(d.b, 'New.md'));
		expect(state(d.repoA).head).toBe(state(d.repoB).head);
	});

	it('different files changed on both sides: a merge commit with both', async () => {
		const d = await twoDevices();
		theirs(d, 'Ideas.md', 'Home.md');
		ours(d, 'Ideas.md', 'Project X.md');
		const r = await pull(d.a);
		expect(r).toEqual({ kind: 'pulled', from: 'origin/main', commits: 1, fastForward: false, summary: '', copies: [], kept: [] });
		expect(bytes(d.a, 'Home.md')).toEqual(bytes(d.b, 'Home.md'));
		expect(git(d.repoA, 'log', '-1', '--format=%s').trim()).toBe('StillCrypt: merge origin/main');
		expect(git(d.repoA, 'rev-list', '--parents', '-1', 'HEAD').trim().split(' ')).toHaveLength(3);
	});

	it("the same note changed on both: this device's stays, the other's is the copy", async () => {
		const d = await twoDevices();
		theirs(d, 'Daily/2026-12-26.md', 'Home.md');
		ours(d, 'Project X.md', 'Home.md');
		const mine = bytes(d.a, 'Home.md');
		const r = await pull(d.a);
		expect(r).toMatchObject({ kind: 'pulled', fastForward: false, copies: ['Home (remote conflict).md'] });
		expect(bytes(d.a, 'Home.md')).toEqual(mine);
		expect(bytes(d.a, 'Home (remote conflict).md')).toEqual(bytes(d.b, 'Home.md'));
		const s = state(d.repoA);
		expect(s.merging).toBe(false);
		expect(s.status).toBe('');
		expect(git(d.repoA, 'log', '-1', '--format=%s%n%b').trim()).toBe('StillCrypt: merge origin/main, 1 conflict copy\nC Home (remote conflict).md');
		await unlockVault(device(d.a), ask(PASSWORD));
		expect(bytes(d.a, 'Home.md').toString()).toContain('The plan.');
		expect(bytes(d.a, 'Home (remote conflict).md').toString()).toContain('Quiet.');
	});

	it('a copy name already taken gets (remote conflict 2)', async () => {
		const d = await twoDevices();
		copyCipher(d.b, 'Ideas.md', 'Home (remote conflict).md');
		theirs(d, 'Daily/2026-12-26.md', 'Home.md');
		ours(d, 'Project X.md', 'Home.md');
		const r = await pull(d.a);
		expect(r).toMatchObject({ kind: 'pulled', copies: ['Home (remote conflict 2).md'] });
		expect(bytes(d.a, 'Home (remote conflict 2).md')).toEqual(bytes(d.b, 'Home.md'));
	});

	it('changed here, deleted there keeps the change, and the reverse', async () => {
		const d = await twoDevices();
		rmSync(join(d.b, 'Home.md'));
		copyCipher(d.b, 'Ideas.md', 'Project X.md');
		commitIn(d.repoB, 'theirs');
		pushFrom(d.repoB);
		copyCipher(d.a, 'Ideas.md', 'Home.md');
		rmSync(join(d.a, 'Project X.md'));
		commitIn(d.repoA, 'ours');
		const r = await pull(d.a);
		expect(r).toMatchObject({ kind: 'pulled', copies: [] });
		expect(bytes(d.a, 'Home.md')).toEqual(bytes(d.a, 'Ideas.md'));
		expect(bytes(d.a, 'Project X.md')).toEqual(bytes(d.b, 'Project X.md'));
		expect(state(d.repoA)).toMatchObject({ merging: false, status: '' });
	});

	it('an out-of-scope plaintext conflict becomes a copy too', async () => {
		const d = await twoDevices();
		put(d.b, 'data.csv', 'theirs');
		commitIn(d.repoB);
		pushFrom(d.repoB);
		put(d.a, 'data.csv', 'ours');
		commitIn(d.repoA);
		const r = await pull(d.a);
		expect(r).toMatchObject({ kind: 'pulled', copies: ['data (remote conflict).csv'], kept: [] });
		expect(bytes(d.a, 'data.csv').toString()).toBe('ours');
		expect(bytes(d.a, 'data (remote conflict).csv').toString()).toBe('theirs');
	});

	it('stillcrypt.json changed on one side arrives with the pull', async () => {
		const d = await twoDevices();
		editConfig(d.b, (j) => void (j.attachments = true));
		commitIn(d.repoB);
		pushFrom(d.repoB);
		ours(d, 'Ideas.md', 'Alice.md');
		const r = await pull(d.a);
		expect(r).toMatchObject({ kind: 'pulled', fastForward: false, copies: [] });
		const { config } = await readConfig(device(d.a).store);
		expect(config.attachments).toBe(true);
		expect(state(d.repoA)).toMatchObject({ merging: false, status: '' });
	});

	it("stillcrypt.json changed on both sides can't merge, even different settings", async () => {
		const d = await twoDevices();
		editConfig(d.b, (j) => void (j.attachments = true));
		commitIn(d.repoB);
		pushFrom(d.repoB);
		editConfig(d.a, (j) => void (j.footer = { links: true, tags: true }));
		ours(d, 'Ideas.md', 'Home.md');
		theirs(d, 'Daily/2026-12-26.md', 'Home.md');
		const before = state(d.repoA);
		const e = await rejects(pull(d.a), 'CANT_MERGE');
		expect((e as CantMergeError).reason).toBe('config');
		expect((e as CantMergeError).from).toBe('origin/main');
		expect(state(d.repoA)).toEqual(before);
		expect(existsSync(join(d.a, 'Home (remote conflict).md'))).toBe(false);
	});

	it('the other device changed the password and this one has nothing new: fast-forward, every file under the new salt, still locked', async () => {
		const d = await twoDevices();
		await changePassword(device(d.b), () => Promise.resolve(PASSWORD), () => Promise.resolve(OTHER));
		commitIn(d.repoB, 'new password');
		pushFrom(d.repoB);
		const r = await pull(d.a);
		expect(r).toMatchObject({ kind: 'pulled', fastForward: true });
		const store = device(d.a).store;
		const { config } = await readConfig(store);
		const scan = await scanVault(store, config);
		expect(scan.state).toBe('locked');
		expect(scan.kdfGroups).toHaveLength(1);
		expect(scan.problems).toEqual([]);
		await unlockVault(device(d.a), ask(OTHER));
	});

	it('the other device changed the password and both have new commits: stops before merging', async () => {
		const d = await twoDevices();
		await changePassword(device(d.b), () => Promise.resolve(PASSWORD), () => Promise.resolve(OTHER));
		commitIn(d.repoB, 'new password');
		pushFrom(d.repoB);
		ours(d, 'Ideas.md', 'Home.md');
		const before = state(d.repoA);
		const e = await rejects(pull(d.a), 'CANT_MERGE');
		expect((e as CantMergeError).reason).toBe('password');
		expect(state(d.repoA)).toEqual(before);
	});

	it('this device changed the password and the other kept committing: stops too', async () => {
		const d = await twoDevices();
		theirs(d, 'Ideas.md', 'Home.md');
		await changePassword(device(d.a), () => Promise.resolve(PASSWORD), () => Promise.resolve(OTHER));
		commitIn(d.repoA, 'new password');
		const before = state(d.repoA);
		const e = await rejects(pull(d.a), 'CANT_MERGE');
		expect((e as CantMergeError).reason).toBe('password');
		expect(state(d.repoA)).toEqual(before);
	});

	it('a failed resolution aborts the merge and removes the copies already made', async () => {
		const d = await twoDevices();
		copyCipher(d.b, 'Daily/2026-12-26.md', 'Home.md');
		copyCipher(d.b, 'Daily/2026-12-26.md', 'Project X.md');
		commitIn(d.repoB);
		pushFrom(d.repoB);
		copyCipher(d.a, 'Ideas.md', 'Home.md');
		copyCipher(d.a, 'Ideas.md', 'Project X.md');
		commitIn(d.repoA);
		const before = state(d.repoA);
		const real = runner(d.a);
		let n = 0;
		const failing: GitRunner = {
			...real,
			keepBoth: async (path, copy) => {
				if (n++ > 0) throw new Error('disk full');
				await real.keepBoth(path, copy);
			},
		};
		await expect(pull(d.a, failing)).rejects.toThrow('disk full');
		expect(state(d.repoA)).toEqual(before);
		expect(existsSync(join(d.a, 'Home (remote conflict).md'))).toBe(false);
		expect(existsSync(join(d.a, 'Project X (remote conflict).md'))).toBe(false);
	});

	it('a conflict outside the vault folder: the vault is resolved and staged, the outside file stays unmerged', async () => {
		const d = await twoDevices({ sub: 'vault', outside: { 'other.md': 'base\n' } });
		put(d.repoB, 'other.md', 'theirs\n');
		copyCipher(d.b, 'Daily/2026-12-26.md', 'Home.md');
		commitIn(d.repoB);
		pushFrom(d.repoB);
		put(d.repoA, 'other.md', 'ours\n');
		copyCipher(d.a, 'Ideas.md', 'Home.md');
		commitIn(d.repoA);
		const r = await pull(d.a);
		expect(r).toEqual({ kind: 'outside-conflicts', from: 'origin/main', outside: ['other.md'], copies: ['Home (remote conflict).md'], kept: [] });
		expect(gitTry(d.repoA, 'rev-parse', '-q', '--verify', 'MERGE_HEAD')).toBe(true);
		expect(git(d.repoA, 'diff', '--name-only', '--diff-filter=U').trim()).toBe('other.md');
		expect(bytes(d.a, 'Home (remote conflict).md')).toEqual(bytes(d.b, 'Home.md'));
	});

	it("unrelated histories are refused with git's message, nothing changed", async () => {
		const d = await twoDevices();
		const other = repo();
		put(other, 'x.md', 'x');
		commitAll(other);
		const otherRemote = bareRemote();
		git(other, 'remote', 'add', 'origin', otherRemote);
		git(other, 'push', '-q', 'origin', 'main');
		git(d.repoA, 'remote', 'set-url', 'origin', otherRemote);
		ours(d, 'Ideas.md', 'Home.md');
		const before = state(d.repoA);
		await expect(pull(d.a)).rejects.toThrow(/unrelated histories/);
		expect(state(d.repoA)).toEqual(before);
	});

	it('holds the op lock during the merge', async () => {
		const d = await twoDevices();
		theirs(d, 'Ideas.md', 'Home.md');
		const real = runner(d.a);
		let locked: boolean | null = null;
		const watching: GitRunner = {
			...real,
			merge: (ref, subject) => {
				locked = existsSync(join(d.a, '.stillcrypt', 'op.lock'));
				return real.merge(ref, subject);
			},
		};
		await pull(d.a, watching);
		expect(locked).toBe(true);
		expect(existsSync(join(d.a, '.stillcrypt', 'op.lock'))).toBe(false);
	});

	describe('dot files', () => {
		/** A committed dot file both devices have, from the same commit. */
		function share(d: { a: string; repoA: string; repoB: string }, path: string, text: string) {
			put(d.a, path, text);
			commitIn(d.repoA, 'share');
			pushFrom(d.repoA);
			git(d.repoB, 'pull', '-q', '--no-rebase');
		}
		const W = '.obsidian/workspace.json';

		it('uncommitted dot files do not stop a pull', async () => {
			const d = await twoDevices();
			put(d.a, '.obsidian/app.json', 'local');
			theirs(d, 'Ideas.md', 'Home.md');
			const r = await pull(d.a);
			expect(r).toMatchObject({ kind: 'pulled', fastForward: true, kept: [] });
			expect(bytes(d.a, '.obsidian/app.json').toString()).toBe('local');
			expect(git(d.repoA, 'status', '--porcelain', '-uall')).toBe('?? .obsidian/app.json\n');
		});

		it('a dot file changed on both devices keeps this device\'s version, with no copy', async () => {
			const d = await twoDevices();
			share(d, W, 'base');
			put(d.b, W, 'theirs');
			theirs(d, 'Ideas.md', 'Home.md');
			put(d.a, W, 'ours');
			ours(d, 'Ideas.md', 'Alice.md');
			const r = await pull(d.a);
			expect(r).toMatchObject({ kind: 'pulled', fastForward: false, copies: [], kept: [W] });
			expect(bytes(d.a, W).toString()).toBe('ours');
			expect(existsSync(join(d.a, '.obsidian', 'workspace (remote conflict).json'))).toBe(false);
			expect(git(d.repoA, 'status', '--porcelain', '-uall')).toBe('');
			expect(git(d.repoA, 'rev-list', '--count', '--merges', 'HEAD', '-1').trim()).toBe('1');
		});

		it('a dot file deleted here and changed there stays deleted', async () => {
			const d = await twoDevices();
			share(d, W, 'base');
			put(d.b, W, 'theirs');
			theirs(d, 'Ideas.md', 'Home.md');
			git(d.repoA, 'rm', '-q', W);
			ours(d, 'Ideas.md', 'Alice.md');
			const r = await pull(d.a);
			expect(r).toMatchObject({ kind: 'pulled', kept: [W] });
			expect(existsSync(join(d.a, ...W.split('/')))).toBe(false);
			expect(git(d.repoA, 'status', '--porcelain', '-uall')).toBe('');
		});

		it('an uncommitted dot file the pull would overwrite: git refuses, nothing changes', async () => {
			const d = await twoDevices();
			share(d, W, 'base');
			put(d.b, W, 'theirs');
			theirs(d, 'Ideas.md', 'Home.md');
			put(d.a, W, 'local');
			const before = state(d.repoA);
			const e: unknown = await pull(d.a).then(() => null, (x: unknown) => x);
			expect(e).toBeInstanceOf(Error);
			expect(e).not.toBeInstanceOf(StillCryptError);
			expect(state(d.repoA)).toEqual(before);
			expect(bytes(d.a, W).toString()).toBe('local');
		});

		it('a changed note still stops a pull', async () => {
			const d = await twoDevices();
			put(d.a, W, 'local');
			copyCipher(d.a, 'Ideas.md', 'Home.md');
			await rejects(pull(d.a), 'UNCOMMITTED');
		});
	});
});
