/**
 * Restoring stillcrypt.json from Git (design sections 9 and 12, M5b decisions): the last committed version, only
 * when it matches the locked files' password.
 */
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { StillCryptError } from '../../src/core/errors';
import { changePassword } from '../../src/core/ops/passwd';
import { restoreConfig } from '../../src/core/ops/restore-config';
import { cleanSeeds, commitIn, device, twoDevices } from '../helpers/devices';
import { cleanTemps, commitAll, git, put, repo, runner } from '../helpers/git-sandbox';
import { OTHER, PASSWORD } from '../helpers/ops';

afterEach(cleanTemps);
afterAll(cleanSeeds);

const bytes = (dir: string, path: string) => readFileSync(join(dir, ...path.split('/')));
const code = async (p: Promise<unknown>) => {
	const e: unknown = await p.then(() => null, (x: unknown) => x);
	expect(e).toBeInstanceOf(StillCryptError);
	return (e as StillCryptError).code;
};

describe('restoreConfig', { timeout: 60_000 }, () => {
	it('deleted and committed: restored from the commit before, bytes equal', async () => {
		const d = await twoDevices();
		const config = bytes(d.a, 'stillcrypt.json');
		const had = git(d.repoA, 'rev-parse', '--short', 'HEAD').trim();
		rmSync(join(d.a, 'stillcrypt.json'));
		commitIn(d.repoA, 'deleted');
		expect(await restoreConfig(device(d.a), runner(d.a))).toEqual({ sha: had });
		expect(bytes(d.a, 'stillcrypt.json')).toEqual(config);
	});

	it('never committed: NOT_IN_HISTORY', async () => {
		const root = repo();
		put(root, 'a.md', 'x');
		commitAll(root);
		expect(await code(restoreConfig(device(root), runner(root)))).toBe('NOT_IN_HISTORY');
	});

	it('present: CONFIG_PRESENT', async () => {
		const d = await twoDevices();
		expect(await code(restoreConfig(device(d.a), runner(d.a)))).toBe('CONFIG_PRESENT');
	});

	it('a version under another password than the locked files: CONFIG_MISMATCH, nothing written', async () => {
		const d = await twoDevices();
		await changePassword(device(d.a), () => Promise.resolve(PASSWORD), () => Promise.resolve(OTHER));
		rmSync(join(d.a, 'stillcrypt.json'));
		expect(await code(restoreConfig(device(d.a), runner(d.a)))).toBe('CONFIG_MISMATCH');
		expect(() => bytes(d.a, 'stillcrypt.json')).toThrow();
	});
});
