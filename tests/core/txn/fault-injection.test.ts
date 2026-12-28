/**
 * Review Focus 1: a crash at any mutation. After recovery every user file is wholly old or
 * wholly new, all of them together (the transaction is all-or-nothing), and no working files remain.
 */
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { computeCheck, type KdfParams } from '../../../src/core/crypto/keys';
import { bytesEqual, utf8Decode, utf8Encode } from '../../../src/core/format/bytes';
import type { Host } from '../../../src/core/ports';
import { runTransaction, type Change, type TxnKeys } from '../../../src/core/txn/engine';
import { COMMITTED_PATH, WORK_DIR } from '../../../src/core/txn/paths';
import { recoverVault } from '../../../src/core/txn/recover';
import { memoryStore, type MemoryStore } from '../../helpers/memory-store';
import { keysFor } from '../../helpers/vectors';

const KDF: KdfParams = { salt: utf8Encode('stillcrypt-salt1'), iterations: 600_000 };
let fpKeys: TxnKeys;
const deadHost: Host = { pid: 1, now: () => 0, isAlive: () => false };

beforeAll(async () => {
	const keys = await keysFor('correct horse battery staple', KDF);
	fpKeys = { keys, kdf: KDF, check: await computeCheck(keys) };
}, 30_000);

async function plan(store: MemoryStore, next: Record<string, string>): Promise<Change[]> {
	return Promise.all(
		Object.entries(next).map(async ([path, t]) => {
			const s = await store.stat(path);
			const want = utf8Encode(t);
			return {
				path,
				expect: s && { size: s.size, mtimeMs: s.mtimeMs },
				produce: () => Promise.resolve(want),
				verify: (staged: Uint8Array) => (bytesEqual(staged, want) ? Promise.resolve() : Promise.reject(new Error('differs'))),
			};
		}),
	);
}

/** Everything but the working folder, and the .gitignore line recovery adds. */
const userFiles = (store: MemoryStore) =>
	Object.fromEntries(Object.entries(store.files()).filter(([p]) => !p.startsWith(`${WORK_DIR}/`) && p !== '.gitignore').map(([p, b]) => [p, utf8Decode(b)]));

describe('a crash at any point', () => {
	it('recovers to all-old or all-new, losing nothing', async () => {
		const vault = fc.uniqueArray(fc.constantFrom('a.md', 'b.md', 'n/c.md', 'n/m/d.md', 'e.md', 'f.md'), { minLength: 1, maxLength: 6 });
		await fc.assert(
			fc.property(vault, fc.boolean(), fc.nat(), async (paths, creates, pick) => {
				const old = Object.fromEntries(paths.map((p) => [p, `old ${p}`]));
				const next: Record<string, string> = Object.fromEntries(paths.map((p) => [p, `new ${p}`]));
				if (creates) next['stillcrypt.json'] = 'new config';

				// A clean run tells how many mutations there are to crash at.
				const clean = memoryStore(old);
				await runTransaction(clean, 'lock', fpKeys, await plan(clean, next));
				const crashAt = pick % (clean.mutations + 1);

				const store = memoryStore(old, { crashAt });
				const run = await runTransaction(store, 'lock', fpKeys, await plan(store, next)).then(
					() => 'done',
					(e: unknown) => (e as Error).message,
				);
				expect(run === 'done' || run.endsWith('crash'), run).toBe(true);
				const committed = store.files()[COMMITTED_PATH] !== undefined;

				store.restart();
				await recoverVault(store, deadHost);
				const after = userFiles(store);
				const allNew = Object.entries(next).every(([p, t]) => after[p] === t);
				const allOld = Object.entries(old).every(([p, t]) => after[p] === t) && (!creates || after['stillcrypt.json'] === undefined);
				expect(allNew || allOld, JSON.stringify({ crashAt, after })).toBe(true);
				if (committed || run === 'done') expect(allNew).toBe(true);
				expect(Object.keys(store.files()).filter((p) => p.startsWith(`${WORK_DIR}/`))).toEqual([]);

				if (allOld) {
					await runTransaction(store, 'lock', fpKeys, await plan(store, next));
					expect(userFiles(store)).toEqual(next);
				}
			}),
			{ numRuns: 50 },
		);
	});
});
