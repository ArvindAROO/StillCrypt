import { beforeAll, describe, expect, it } from 'vitest';
import { computeCheck, type KdfParams } from '../../../src/core/crypto/keys';
import { bytesEqual, utf8Decode, utf8Encode } from '../../../src/core/format/bytes';
import type { Host } from '../../../src/core/ports';
import { type ProgressEvent, fingerprint, runTransaction, type Change, type TxnKeys } from '../../../src/core/txn/engine';
import { serializeJournal } from '../../../src/core/txn/journal';
import { COMMITTED_PATH, JOURNAL_PATH, STAGING_DIR, stagedPath, TMP_DIR, WORK_DIR } from '../../../src/core/txn/paths';
import { recoverVault } from '../../../src/core/txn/recover';
import { memoryStore, type MemoryStore } from '../../helpers/memory-store';
import { keysFor } from '../../helpers/vectors';

const PASSWORD = 'correct horse battery staple';
const KDF: KdfParams = { salt: utf8Encode('stillcrypt-salt1'), iterations: 600_000 };
let fpKeys: TxnKeys;
const deadHost: Host = { pid: 1, now: () => 0, isAlive: () => false };

beforeAll(async () => {
	const keys = await keysFor(PASSWORD, KDF);
	fpKeys = { keys, kdf: KDF, check: await computeCheck(keys) };
}, 30_000);

const text = (store: MemoryStore, path: string) => {
	const b = store.files()[path];
	return b && utf8Decode(b);
};
const workFiles = (store: MemoryStore) => Object.keys(store.files()).filter((p) => p.startsWith(`${WORK_DIR}/`));

/** A change that replaces a file's text with `next`; verify checks the staged bytes are exactly that. */
async function change(store: MemoryStore, path: string, next: string): Promise<Change> {
	const s = await store.stat(path);
	const want = utf8Encode(next);
	return {
		path,
		expect: s && { size: s.size, mtimeMs: s.mtimeMs },
		produce: () => Promise.resolve(want),
		verify: (staged) => (bytesEqual(staged, want) ? Promise.resolve() : Promise.reject(new Error('staged bytes differ'))),
	};
}
const changes = (store: MemoryStore, next: Record<string, string>) => Promise.all(Object.entries(next).map(([p, t]) => change(store, p, t)));

describe('runTransaction', () => {
	it('changes every file and leaves no working files', async () => {
		const store = memoryStore({ 'a.md': 'a', 'b/c.md': 'c', 'd.md': 'd' });
		await runTransaction(store, 'lock', fpKeys, await changes(store, { 'a.md': 'A', 'b/c.md': 'C', 'd.md': 'D' }));
		expect([text(store, 'a.md'), text(store, 'b/c.md'), text(store, 'd.md')]).toEqual(['A', 'C', 'D']);
		expect(workFiles(store)).toEqual([]);
	});

	it('creates a file whose change expects none', async () => {
		const store = memoryStore({ 'a.md': 'a' });
		await runTransaction(store, 'lock', fpKeys, await changes(store, { 'a.md': 'A', 'stillcrypt.json': '{}' }));
		expect(text(store, 'stillcrypt.json')).toBe('{}');
	});

	it('keeps each original file mode', async () => {
		const store = memoryStore({ 'a.md': 'a' });
		await store.setMode('a.md', 0o600);
		await runTransaction(store, 'lock', fpKeys, await changes(store, { 'a.md': 'A' }));
		expect((await store.stat('a.md'))!.mode).toBe(0o600);
	});

	it('writes the journal before the first staged file', async () => {
		const store = memoryStore({ 'a.md': 'a' });
		let journalAtFirstStage: boolean | undefined;
		const write = store.write.bind(store);
		store.write = async (path, bytes) => {
			if (path === stagedPath(0)) journalAtFirstStage = store.files()[JOURNAL_PATH] !== undefined;
			return write(path, bytes);
		};
		await runTransaction(store, 'lock', fpKeys, await changes(store, { 'a.md': 'A' }));
		expect(journalAtFirstStage).toBe(true);
	});

	it('cancels when a note is edited during the operation, and the edit survives', async () => {
		const store = memoryStore({ 'a.md': 'a', 'b.md': 'b', 'c.md': 'c' });
		const plan = await changes(store, { 'a.md': 'A', 'b.md': 'B', 'c.md': 'C' });
		let edited = false;
		const write = store.write.bind(store);
		store.write = async (path, bytes) => {
			await write(path, bytes);
			if (path === stagedPath(2) && !edited) {
				edited = true;
				store.put('b.md', 'edited by the user');
			}
		};
		await expect(runTransaction(store, 'lock', fpKeys, plan)).rejects.toMatchObject({ code: 'CHANGED', paths: ['b.md'], message: expect.stringContaining('b.md') as unknown });
		expect([text(store, 'a.md'), text(store, 'b.md'), text(store, 'c.md')]).toEqual(['a', 'edited by the user', 'c']);
		expect(workFiles(store)).toEqual([]);
	});

	it('refuses when a file changed since the scan, before writing anything', async () => {
		const store = memoryStore({ 'a.md': 'a' });
		const plan = await changes(store, { 'a.md': 'A' });
		store.put('a.md', 'newer');
		await expect(runTransaction(store, 'lock', fpKeys, plan)).rejects.toMatchObject({ code: 'CHANGED', paths: ['a.md'] });
		expect(store.mutations).toBe(0);
	});

	it('refuses read-only files before writing anything, naming them all', async () => {
		const store = memoryStore({ 'a.md': 'a', 'b.md': 'b', 'c.md': 'c' }, { readOnly: ['a.md', 'c.md'] });
		const err = await runTransaction(store, 'lock', fpKeys, await changes(store, { 'a.md': 'A', 'b.md': 'B', 'c.md': 'C' })).catch((e: unknown) => e);
		expect(err).toMatchObject({ code: 'READ_ONLY', paths: ['a.md', 'c.md'] });
		expect((err as Error).message).toMatch(/a\.md.*c\.md/);
		expect(store.mutations).toBe(0);
	});

	it('an aborted signal cancels and leaves the vault as it was', async () => {
		const store = memoryStore({ 'a.md': 'a', 'b.md': 'b' });
		const ac = new AbortController();
		const plan = await changes(store, { 'a.md': 'A', 'b.md': 'B' });
		const write = store.write.bind(store);
		store.write = async (path, bytes) => {
			await write(path, bytes);
			if (path === stagedPath(0)) ac.abort();
		};
		await expect(runTransaction(store, 'lock', fpKeys, plan, { signal: ac.signal })).rejects.toMatchObject({ code: 'CANCELLED' });
		expect([text(store, 'a.md'), text(store, 'b.md')]).toEqual(['a', 'b']);
		expect(workFiles(store)).toEqual([]);
	});

	it('a failed verify cancels everything and names the file', async () => {
		const store = memoryStore({ 'a.md': 'a', 'b.md': 'b' });
		const plan = await changes(store, { 'a.md': 'A', 'b.md': 'B' });
		plan[1]!.verify = () => Promise.reject(new Error('bad'));
		await expect(runTransaction(store, 'lock', fpKeys, plan)).rejects.toThrow(/b\.md/);
		expect([text(store, 'a.md'), text(store, 'b.md')]).toEqual(['a', 'b']);
		expect(workFiles(store)).toEqual([]);
	});

	it('refuses to start while an earlier operation needs recovery', async () => {
		const store = memoryStore({ 'a.md': 'a', [JOURNAL_PATH]: '{}' });
		await expect(runTransaction(store, 'lock', fpKeys, await changes(store, { 'a.md': 'A' }))).rejects.toMatchObject({ code: 'RECOVERY_NEEDED' });
	});

	it('an edit that lands during the swap is a conflict: the edit survives and recovery is left to finish', async () => {
		const store = memoryStore({ 'a.md': 'a', 'b.md': 'b' });
		const plan = await changes(store, { 'a.md': 'A', 'b.md': 'B' });
		const write = store.write.bind(store);
		store.write = async (path, bytes) => {
			await write(path, bytes);
			if (path === COMMITTED_PATH) store.put('b.md', 'edited during the swap');
		};
		await expect(runTransaction(store, 'lock', fpKeys, plan)).rejects.toMatchObject({ code: 'RECOVERY_CONFLICT' });
		expect([text(store, 'a.md'), text(store, 'b.md')]).toEqual(['A', 'edited during the swap']);
		expect(store.files()[JOURNAL_PATH]).toBeDefined();
	});

	it('makes the staged files durable before writing COMMITTED', async () => {
		const store = memoryStore({ 'a.md': 'a' });
		const events: string[] = [];
		const [write, syncDir] = [store.write.bind(store), store.syncDir.bind(store)];
		store.write = (path, bytes) => (events.push(`write ${path}`), write(path, bytes));
		store.syncDir = (path) => (events.push(`sync ${path}`), syncDir(path));
		await runTransaction(store, 'lock', fpKeys, await changes(store, { 'a.md': 'A' }));
		const committed = events.indexOf(`write ${COMMITTED_PATH}`);
		expect(events.indexOf(`sync ${STAGING_DIR}`)).toBeGreaterThanOrEqual(0);
		expect(events.indexOf(`sync ${STAGING_DIR}`)).toBeLessThan(committed);
		expect(events.indexOf(`sync ${WORK_DIR}`)).toBeLessThan(committed);
		expect(events.lastIndexOf(`sync ${WORK_DIR}`)).toBeGreaterThan(committed);
	});

	it('reports progress before each file and at the end of each phase, with planned bytes', async () => {
		const store = memoryStore({ 'a.md': 'a'.repeat(10), 'b.md': 'b'.repeat(30) });
		const seen: ProgressEvent[] = [];
		await runTransaction(store, 'lock', fpKeys, await changes(store, { 'a.md': 'A', 'b.md': 'B' }), { onProgress: (e) => seen.push(e) });
		const phase = (p: ProgressEvent['phase']) => [
			{ phase: p, done: 0, total: 2, path: 'a.md', bytes: 10, bytesDone: 0, bytesTotal: 40 },
			{ phase: p, done: 1, total: 2, path: 'b.md', bytes: 30, bytesDone: 10, bytesTotal: 40 },
			{ phase: p, done: 2, total: 2, path: '', bytes: 0, bytesDone: 40, bytesTotal: 40 },
		];
		expect(seen).toEqual([...phase('stage'), ...phase('verify'), ...phase('swap')]);
	});
});

describe('recoverVault', () => {
	/** A vault after a crash just after COMMITTED was written: a.md swapped already, b.md not. */
	async function committedHalfway(over: { bEdited?: boolean; bTouched?: boolean; op?: 'lock' | 'passwd'; lostStaging?: boolean } = {}) {
		const store = memoryStore({ 'a.md': 'a', 'b.md': 'b' });
		const sA = (await store.stat('a.md'))!;
		const sB = (await store.stat('b.md'))!;
		const journal = serializeJournal({
			version: 1,
			op: over.op ?? 'lock',
			kdf: KDF,
			check: fpKeys.check,
			entries: [
				{ path: 'a.md', staged: 0, before: { size: sA.size, mtimeMs: sA.mtimeMs, fp: await fingerprint(fpKeys.keys, utf8Encode('a')) } },
				{ path: 'b.md', staged: 1, before: { size: sB.size, mtimeMs: sB.mtimeMs, fp: await fingerprint(fpKeys.keys, utf8Encode('b')) } },
			],
		});
		store.put(JOURNAL_PATH, journal);
		store.put(COMMITTED_PATH, '');
		store.put('a.md', 'A'); // swapped
		store.put(stagedPath(1), 'B');
		if (over.bEdited) store.put('b.md', 'b edited');
		if (over.bTouched) store.put('b.md', 'b'); // same bytes, newer mtime
		if (over.lostStaging) await store.remove(stagedPath(1)); // a power loss took the staged copy
		store.mutations = 0;
		return store;
	}

	it('has nothing to do on a clean vault', async () => {
		expect(await recoverVault(memoryStore({ 'a.md': 'a' }), deadHost)).toEqual({ kind: 'nothing' });
	});

	it('rolls back when the crash came before COMMITTED', async () => {
		const store = memoryStore({ 'a.md': 'a', [JOURNAL_PATH]: '{}', [stagedPath(0)]: 'A' });
		expect(await recoverVault(store, deadHost)).toEqual({ kind: 'rolled-back' });
		expect(text(store, 'a.md')).toBe('a');
		expect(workFiles(store)).toEqual([]);
	});

	it('rolls back a staging folder left without a journal', async () => {
		const store = memoryStore({ 'a.md': 'a', [stagedPath(0)]: 'plaintext' });
		expect(await recoverVault(store, deadHost)).toEqual({ kind: 'rolled-back' });
		expect(workFiles(store)).toEqual([]);
	});

	it('rolls forward after COMMITTED, skipping what was already swapped', async () => {
		const store = await committedHalfway();
		expect(await recoverVault(store, deadHost)).toEqual({ kind: 'rolled-forward', skipped: [] });
		expect([text(store, 'a.md'), text(store, 'b.md')]).toEqual(['A', 'B']);
		expect(workFiles(store)).toEqual([]);
	});

	it('reports swap progress while rolling forward', async () => {
		const store = await committedHalfway();
		const seen: ProgressEvent[] = [];
		await recoverVault(store, deadHost, { onProgress: (e) => seen.push(e) });
		expect(seen.map((e) => `${e.phase} ${e.done}/${e.total} ${e.path}`)).toEqual(['swap 0/2 a.md', 'swap 1/2 b.md', 'swap 2/2 ']);
		expect(seen.every((e) => e.bytesTotal === 2)).toBe(true);
	});

	it('stops on an original that changed, and leaves the journal', async () => {
		const store = await committedHalfway({ bEdited: true });
		await expect(recoverVault(store, deadHost)).rejects.toMatchObject({ code: 'RECOVERY_CONFLICT', paths: ['b.md'], message: expect.stringContaining('b.md') as unknown });
		expect(text(store, 'b.md')).toBe('b edited');
		expect(store.files()[JOURNAL_PATH]).toBeDefined();
	});

	it('with the password, an original whose bytes are unchanged is swapped', async () => {
		const store = await committedHalfway({ bTouched: true });
		expect(await recoverVault(store, deadHost, { askPassword: () => Promise.resolve(PASSWORD) })).toEqual({ kind: 'rolled-forward', skipped: [] });
		expect(text(store, 'b.md')).toBe('B');
	});

	it('with the wrong password, refuses', async () => {
		const store = await committedHalfway({ bTouched: true });
		await expect(recoverVault(store, deadHost, { askPassword: () => Promise.resolve('wrong password!!') })).rejects.toMatchObject({
			code: 'WRONG_PASSWORD',
			message: expect.stringMatching(/after a lock with a new password, the new one/) as unknown,
		});
	});

	it('skipConflicts finishes and leaves the edited original as it is', async () => {
		const store = await committedHalfway({ bEdited: true });
		expect(await recoverVault(store, deadHost, { skipConflicts: true })).toEqual({ kind: 'rolled-forward', skipped: ['b.md'] });
		expect([text(store, 'a.md'), text(store, 'b.md')]).toEqual(['A', 'b edited']);
		expect(workFiles(store)).toEqual([]);
	});

	it('a staged file lost after COMMITTED is reported, not taken as already swapped', async () => {
		const store = await committedHalfway({ lostStaging: true });
		await expect(recoverVault(store, deadHost)).rejects.toMatchObject({ code: 'RECOVERY_CONFLICT', message: expect.stringContaining('b.md') as unknown });
		expect(store.files()[JOURNAL_PATH]).toBeDefined();
	});

	it('refuses to skip the conflicts of a password change, which would leave two passwords in the vault', async () => {
		const store = await committedHalfway({ bEdited: true, op: 'passwd' });
		const err = await recoverVault(store, deadHost, { skipConflicts: true }).catch((e: unknown) => e);
		expect(err).toMatchObject({ code: 'RECOVERY_CONFLICT', paths: ['b.md'] });
		expect((err as Error).message).toMatch(/password change.*old password/);
		expect(store.files()[stagedPath(1)]).toBeDefined();
		expect(store.files()[JOURNAL_PATH]).toBeDefined();
	});

	it('a wrong password says which password recovery needs', async () => {
		const store = await committedHalfway({ bTouched: true, op: 'passwd' });
		await expect(recoverVault(store, deadHost, { askPassword: () => Promise.resolve('wrong password!!') })).rejects.toThrow(
			/password from before the change/,
		);
	});

	it('quietly clears a temp folder left on its own (a refused operation, not an unfinished one)', async () => {
		const store = memoryStore({ 'a.md': 'a', [`${TMP_DIR}/_gitignore`]: 'x' });
		expect(await recoverVault(store, deadHost)).toEqual({ kind: 'nothing' });
		expect(workFiles(store)).toEqual([]);
	});

	it('is refused while another live operation holds the lock', async () => {
		const store = await committedHalfway();
		store.put('.stillcrypt/op.lock', JSON.stringify({ pid: 5, startedAt: 0 }));
		await expect(recoverVault(store, { ...deadHost, isAlive: () => true })).rejects.toMatchObject({ code: 'BUSY' });
	});
});
