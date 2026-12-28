/**
 * One operation at a time per vault (design section 11 step 1, ATM-6): an exclusive create of
 * .stillcrypt/op.lock holding the process ID and start time. A lock whose process is dead is stale.
 */
import { StillCryptError } from '../errors';
import { utf8Decode, utf8Encode } from '../format/bytes';
import type { FileStore, Host } from '../ports';
import { OP_LOCK_PATH } from './paths';

/** An op.lock that doesn't parse may be mid-write by its owner; after this long it is a leftover. */
const UNREADABLE_STALE_MS = 10_000;

async function isStale(store: FileStore, host: Host): Promise<boolean> {
	let bytes: Uint8Array;
	try {
		bytes = await store.read(OP_LOCK_PATH);
	} catch {
		return true; // released in between
	}
	try {
		const { pid } = JSON.parse(utf8Decode(bytes)) as { pid: unknown };
		if (typeof pid === 'number' && Number.isInteger(pid) && pid > 0) return !host.isAlive(pid);
	} catch {
		// fall through
	}
	const s = await store.stat(OP_LOCK_PATH);
	return s === null || host.now() - s.mtimeMs > UNREADABLE_STALE_MS;
}

/** Returns the function that releases the lock. */
export async function acquireOpLock(store: FileStore, host: Host): Promise<() => Promise<void>> {
	const body = utf8Encode(JSON.stringify({ pid: host.pid, startedAt: host.now() }));
	for (let attempt = 0; attempt < 2; attempt++) {
		if (await store.createExclusive(OP_LOCK_PATH, body)) return () => store.remove(OP_LOCK_PATH);
		if (attempt === 0 && (await isStale(store, host))) await store.remove(OP_LOCK_PATH);
		else break;
	}
	throw new StillCryptError(
		'BUSY',
		`another StillCrypt operation is running on this vault (${OP_LOCK_PATH}); if none is, delete that file and try again`,
	);
}
