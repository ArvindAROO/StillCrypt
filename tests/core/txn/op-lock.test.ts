import { describe, expect, it } from 'vitest';
import type { Host } from '../../../src/core/ports';
import { acquireOpLock } from '../../../src/core/txn/op-lock';
import { OP_LOCK_PATH } from '../../../src/core/txn/paths';
import { memoryStore } from '../../helpers/memory-store';

const body = (store: ReturnType<typeof memoryStore>) =>
	JSON.parse(new TextDecoder().decode(store.files()[OP_LOCK_PATH])) as { pid: number; startedAt: number };
const host = (over: Partial<Host> = {}): Host => ({ pid: 100, now: () => 1_000_000, isAlive: () => true, ...over });

describe('acquireOpLock', () => {
	it('is exclusive until released', async () => {
		const store = memoryStore({});
		const release = await acquireOpLock(store, host());
		expect(body(store)).toEqual({ pid: 100, startedAt: 1_000_000 });
		await expect(acquireOpLock(store, host({ pid: 200 }))).rejects.toThrow(OP_LOCK_PATH);
		await release();
		expect(store.files()[OP_LOCK_PATH]).toBeUndefined();
		await (await acquireOpLock(store, host({ pid: 200 })))();
	});

	it('takes over a lock whose process is dead', async () => {
		const store = memoryStore({ [OP_LOCK_PATH]: JSON.stringify({ pid: 7, startedAt: 1 }) });
		await acquireOpLock(store, host({ isAlive: (pid) => pid !== 7 }));
		expect(body(store).pid).toBe(100);
	});

	it('takes over an unreadable lock only once it is old', async () => {
		const store = memoryStore({ [OP_LOCK_PATH]: 'garbage' });
		const mtime = (await store.stat(OP_LOCK_PATH))!.mtimeMs;
		await expect(acquireOpLock(store, host({ now: () => mtime + 5_000 }))).rejects.toMatchObject({ code: 'BUSY' });
		await acquireOpLock(store, host({ now: () => mtime + 11_000 }));
		expect(body(store).pid).toBe(100);
	});
});
