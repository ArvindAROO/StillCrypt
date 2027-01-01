/** Commit from the panel (design section 12, M5a decisions): only a Locked vault, and only what was checked in the index. */
import { describe, expect, it } from 'vitest';
import { StillCryptError } from '../../../src/core/errors';
import { utf8Decode, utf8Encode } from '../../../src/core/format/bytes';
import { commitVault } from '../../../src/core/ops/commit';
import { lockVault } from '../../../src/core/ops/lock';
import { unlockVault } from '../../../src/core/ops/unlock';
import { fakeGit } from '../../helpers/fake-git';
import { memoryStore, type MemoryStore } from '../../helpers/memory-store';
import { ask, ctx, PASSWORD } from '../../helpers/ops';

const notes = { 'Home.md': '# Home\n\nSee [[Project X]].\n', 'Project X.md': '# Project X\n' };

async function lockedVault(extra: Record<string, string> = {}, sizes?: Record<string, number>): Promise<MemoryStore> {
	const store = memoryStore({ ...notes, ...extra }, sizes ? { sizes } : {});
	await lockVault(ctx(store), ask(PASSWORD));
	return store;
}

const code = async (p: Promise<unknown>) => {
	try {
		await p;
	} catch (e) {
		if (e instanceof StillCryptError) return { code: e.code, paths: [...e.paths] };
		throw e;
	}
	throw new Error('did not throw');
};

describe('commitVault', () => {
	it('refuses an unlocked vault with NOT_LOCKED and never calls git add', async () => {
		const store = await lockedVault();
		await unlockVault(ctx(store), ask(PASSWORD));
		const git = fakeGit(store);
		expect((await code(commitVault(ctx(store), git))).code).toBe('NOT_LOCKED');
		expect(git.calls).not.toContain('addAll');
	});

	it('refuses a mixed vault', async () => {
		const store = await lockedVault();
		store.put('New.md', '# New\n');
		expect((await code(commitVault(ctx(store), fakeGit(store)))).code).toBe('NOT_LOCKED');
	});

	it('refuses while a journal exists', async () => {
		const store = await lockedVault();
		store.put('.stillcrypt/journal.json', '{}');
		expect((await code(commitVault(ctx(store), fakeGit(store)))).code).toBe('RECOVERY_NEEDED');
	});

	it('writes .gitattributes before git add', async () => {
		const store = await lockedVault();
		let seen: string | undefined;
		const git = fakeGit(store, { onAdd: () => void (seen = store.files()['.gitattributes'] && utf8Decode(store.files()['.gitattributes']!)) });
		await commitVault(ctx(store), git);
		expect(seen).toBe('* -text\nstillcrypt.json -merge\n');
	});

	it('nothing staged gives nothing and no commit', async () => {
		const store = await lockedVault();
		const git = fakeGit(store);
		await commitVault(ctx(store), git); // the first commit adds .gitattributes and everything else
		const r = await commitVault(ctx(store), git);
		expect(r).toEqual({ kind: 'nothing' });
		expect(git.calls.filter((c) => c === 'commit')).toHaveLength(1);
	});

	it('commits with the path-only message', async () => {
		const store = await lockedVault();
		const git = fakeGit(store);
		await commitVault(ctx(store), git);
		// Change two locked notes on disk (as a pull or a password change would) and commit again.
		await unlockVault(ctx(store), ask(PASSWORD));
		store.put('Home.md', '# Home\n\nEdited.\n');
		store.put('Project X.md', '# Project X\n\nEdited.\n');
		await lockVault(ctx(store), ask(PASSWORD));
		const r = await commitVault(ctx(store), git);
		expect(r).toEqual({ kind: 'committed', sha: 'abc1234', subject: 'StillCrypt: 2 changed', tooLarge: [] });
		expect(git.commits[1]).toEqual({ subject: 'StillCrypt: 2 changed', body: 'M Home.md\nM Project X.md' });
	});

	it('a plaintext note created between the scan and git add is unstaged and refused', async () => {
		const store = await lockedVault();
		const git = fakeGit(store, { onAdd: () => store.put('New.md', '# Secret\n') });
		expect(await code(commitVault(ctx(store), git))).toEqual({ code: 'STAGED_PLAINTEXT', paths: ['New.md'] });
		expect(git.calls).toContain('unstage New.md');
		expect(git.calls).not.toContain('commit');
	});

	it('a note whose header only looks locked is refused', async () => {
		const store = await lockedVault();
		const real = store.files()['Home.md']!;
		const git = fakeGit(store, { onAdd: () => store.put('Fake.md', real.slice(0, 24)) });
		expect(await code(commitVault(ctx(store), git))).toEqual({ code: 'STAGED_PLAINTEXT', paths: ['Fake.md'] });
	});

	it('out-of-scope plaintext is committed', async () => {
		const store = await lockedVault();
		const config = JSON.parse(utf8Decode(store.files()['stillcrypt.json']!)) as { scope: { patterns: string[] } };
		config.scope.patterns = ['Public/**'];
		store.put('stillcrypt.json', utf8Encode(`${JSON.stringify(config, null, '\t')}\n`));
		store.put('Public/About.md', '# About\n');
		const git = fakeGit(store);
		const r = await commitVault(ctx(store), git);
		expect(r.kind).toBe('committed');
		expect(git.commits[0]!.body).toContain('A Public/About.md');
	});

	it('in-scope plaintext over 100 MiB is committed and reported', async () => {
		const store = await lockedVault({ 'Big.md': '# Big\n' }, { 'Big.md': 200 * 1024 * 1024 });
		const r = await commitVault(ctx(store), fakeGit(store));
		expect(r).toMatchObject({ kind: 'committed', tooLarge: ['Big.md'] });
	});

	it('deleted files are not read', async () => {
		const store = await lockedVault();
		const git = fakeGit(store);
		git.commitAll();
		await store.remove('Home.md');
		const r = await commitVault(ctx(store), git);
		expect(r.kind).toBe('committed');
		expect(git.commits[0]!.body).toContain('D Home.md');
		expect(git.calls.filter((c) => c.startsWith('stagedHeads')).join()).not.toMatch(/Home\.md/);
	});

	it('every staged head is read in one call, with a limit no container can reach', async () => {
		const store = await lockedVault({ 'Huge.md': 'not a container' }, { 'Huge.md': 400 * 1024 * 1024 });
		const git = fakeGit(store);
		const r = await commitVault(ctx(store), git);
		expect(r).toMatchObject({ kind: 'committed', tooLarge: ['Huge.md'] });
		const reads = git.calls.filter((c) => c.startsWith('stagedHeads'));
		expect(reads).toHaveLength(1);
		expect(reads[0]).toMatch(/Huge\.md/);
		expect(reads[0]).toMatch(new RegExp(` limit ${3 * 100 * 1024 * 1024}$`));
	});

	it('holds the op lock while git runs', async () => {
		const store = await lockedVault();
		let held = false;
		const git = fakeGit(store, { onAdd: async () => void (held = await store.exists('.stillcrypt/op.lock')) });
		await commitVault(ctx(store), git);
		expect(held).toBe(true);
	});
});
