import { describe, expect, it } from 'vitest';
import { CONFIG_PATH } from '../../src/core/config/config';
import { lockVault } from '../../src/core/ops/lock';
import { JOURNAL_PATH } from '../../src/core/txn/paths';
import { MAX_ENCRYPT_BYTES } from '../../src/core/constants';
import { readStatus } from '../../src/plugin/status';
import { memoryStore } from '../helpers/memory-store';
import { ask, ctx, PASSWORD } from '../helpers/ops';

const notes = { 'a.md': '# A\n\nSee [[B]].\n', 'B.md': '# B\n' };
const conflictedConfig = [
	'{',
	'  "version": 1,',
	'<<<<<<< HEAD',
	'  "scope": { "mode": "exclude", "patterns": [] }',
	'=======',
	'  "scope": { "mode": "exclude", "patterns": ["Public/**"] }',
	'>>>>>>> origin/main',
	'}',
	'',
].join('\n');

describe('readStatus', () => {
	it('a vault that never had a password is in setup, with stillcrypt.json missing', async () => {
		const s = await readStatus(memoryStore(notes));
		expect(s).toMatchObject({ state: 'setup', plaintext: 2, encrypted: 0, configPresent: false, salt: null, brokenConfig: null, problems: [] });
	});

	it('after a lock, it is locked with every note encrypted and the salt known', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const s = await readStatus(store);
		expect(s).toMatchObject({ state: 'locked', plaintext: 0, encrypted: 2, configPresent: true });
		expect(s.salt).toMatch(/^[A-Za-z0-9+/]+=*$/);
	});

	it('a plaintext note added while locked makes it mixed', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		store.put('new.md', '# New\n');
		expect(await readStatus(store)).toMatchObject({ state: 'mixed', plaintext: 1, encrypted: 2 });
	});

	it('lists files too large to encrypt, and says when links and tags are both off', async () => {
		const store = memoryStore({ ...notes, 'big.md': 'x', [CONFIG_PATH]: '{"version":1,"footer":{"links":false,"tags":false}}' }, { sizes: { 'big.md': MAX_ENCRYPT_BYTES + 1 } });
		const s = await readStatus(store);
		expect(s.tooLarge).toEqual([{ path: 'big.md', size: MAX_ENCRYPT_BYTES + 1 }]);
		expect(s.footerOff).toBe(true);
		expect(s.state).toBe('setup');
	});

	it('a stillcrypt.json with conflict markers is a broken config naming what differs', async () => {
		const s = await readStatus(memoryStore({ ...notes, [CONFIG_PATH]: conflictedConfig }));
		expect(s).toMatchObject({ state: 'broken-config', brokenConfig: { conflict: true, differences: ['scope'] } });
	});

	it('any other bad stillcrypt.json is a broken config with the reason', async () => {
		const s = await readStatus(memoryStore({ ...notes, [CONFIG_PATH]: '{"version": 0}' }));
		expect(s.state).toBe('broken-config');
		expect(s.brokenConfig).toEqual({ conflict: false, newer: false, reason: 'version: must be 1' });
	});

	it('a stillcrypt.json from a newer StillCrypt is not called damaged', async () => {
		const s = await readStatus(memoryStore({ ...notes, [CONFIG_PATH]: '{"version": 2}' }));
		expect(s.state).toBe('broken-config');
		expect(s.brokenConfig).toMatchObject({ conflict: false, newer: true });
	});

	it('files from a newer StillCrypt are listed apart from other problems', async () => {
		const s = await readStatus(memoryStore({ ...notes, 'x.md': '```stillcrypt-v2\nAAAA\n```\n' }));
		expect(s.newerFiles).toEqual(['x.md']);
		expect(s.problems).toEqual([]);
	});

	it('reports the vault settings, and none while broken', async () => {
		const cfg = '{"version":1,"scope":{"mode":"include","patterns":["Private/**"]},"attachments":true,"footer":{"links":false,"tags":true}}';
		const s = await readStatus(memoryStore({ ...notes, [CONFIG_PATH]: cfg }));
		expect(s.settings).toEqual({ scope: { mode: 'include', patterns: ['Private/**'] }, attachments: true, footer: { links: false, tags: true } });
		expect((await readStatus(memoryStore({ ...notes, [CONFIG_PATH]: '{' }))).settings).toBeNull();
		expect((await readStatus(memoryStore(notes))).settings).toEqual({ scope: { mode: 'exclude', patterns: [] }, attachments: false, footer: { links: true, tags: false } });
	});

	it('a journal means recovering', async () => {
		expect((await readStatus(memoryStore({ ...notes, [JOURNAL_PATH]: '{}' }))).state).toBe('recovering');
	});

	it('reads only: it changes nothing', async () => {
		const store = memoryStore(notes);
		await readStatus(store);
		expect(store.mutations).toBe(0);
	});
});
