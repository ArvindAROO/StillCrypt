/** Shared setup for the lock, unlock and password-change tests: a memory vault and quick accessors. */
import { utf8Decode, utf8Encode } from '../../src/core/format/bytes';
import type { Host } from '../../src/core/ports';
import type { OpContext } from '../../src/core/ops/prepare';
import type { MemoryStore } from './memory-store';

export const PASSWORD = 'correct horse battery staple';
export const OTHER = 'another long password';
export const host: Host = { pid: 4242, now: () => 0, isAlive: () => true };
export const ctx = (store: MemoryStore): OpContext => ({ store, host });
export const ask = (password: string) => {
	const calls: boolean[] = [];
	const f = (setup: boolean) => {
		calls.push(setup);
		return Promise.resolve(password);
	};
	return Object.assign(f, { calls });
};
export const text = (store: MemoryStore, path: string) => {
	const b = store.files()[path];
	return b && utf8Decode(b);
};
/** Every file but .gitignore (which every operation may add), as text-or-bytes for comparison. */
export const snapshot = (store: MemoryStore) =>
	Object.fromEntries(Object.entries(store.files()).filter(([p]) => p !== '.gitignore' && p !== '.stillcrypt/op.lock'));
export const edit = (store: MemoryStore, path: string, f: (t: string) => string) => store.put(path, utf8Encode(f(text(store, path)!)));
