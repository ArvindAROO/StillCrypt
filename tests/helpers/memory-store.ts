import type { FileEntry, FileStat, FileStore } from '../../src/core/ports';

export interface MemoryStoreOptions {
	/** Throw `new Error('crash')` instead of applying this mutation (0-based), and every one after it. */
	crashAt?: number;
	/** Paths created read-only (mode 0o444). */
	readOnly?: string[];
	/** Reported sizes that differ from the real bytes, e.g. a file "over 100 MiB" without the memory. */
	sizes?: Record<string, number>;
}

export type MemoryStore = FileStore & {
	headReads: Array<[string, number]>;
	reads: string[];
	skipped: string[];
	/** How many mutations (write, createExclusive, rename, remove, removeDir, setMode) were attempted. */
	mutations: number;
	/** Every file, including .stillcrypt/, as a copy. */
	files(): Record<string, Uint8Array>;
	/** Called before each mutation with its number, before a crash check; may edit files with put(). */
	beforeMutation?: (n: number) => void;
	/** Writes without counting as a mutation of the operation under test (a user edit, a test setup). */
	put(path: string, bytes: string | Uint8Array): void;
	/** Stops crashing: the "machine" after a restart. */
	restart(): void;
};

interface Node {
	bytes: Uint8Array;
	mtimeMs: number;
	mode: number;
}

const enc = (v: string | Uint8Array) => (typeof v === 'string' ? new TextEncoder().encode(v) : v);

/** Path order of a folder-by-folder walk: compare segment by segment. */
function walkOrder(a: string, b: string): number {
	const x = a.split('/');
	const y = b.split('/');
	for (let i = 0; i < Math.min(x.length, y.length); i++) {
		if (x[i] === y[i]) continue;
		// Within one folder the Node walk sorts names; a folder and a file compare by name too.
		return x[i]! < y[i]! ? -1 : 1;
	}
	return x.length - y.length;
}

/** An in-memory FileStore for core tests. Records reads so tests can check the memory rule, and can crash on demand. */
export function memoryStore(files: Record<string, string | Uint8Array>, opts: MemoryStoreOptions = {}): MemoryStore {
	let clock = 1;
	const data = new Map<string, Node>();
	const readOnly = new Set(opts.readOnly ?? []);
	for (const [p, v] of Object.entries(files)) data.set(p, { bytes: enc(v), mtimeMs: clock++, mode: readOnly.has(p) ? 0o444 : 0o644 });
	let crashAt = opts.crashAt;
	const headReads: Array<[string, number]> = [];
	const reads: string[] = [];
	const skipped: string[] = [];

	const get = (p: string) => {
		const n = data.get(p);
		if (!n) throw Object.assign(new Error(`no such file: ${p}`), { code: 'ENOENT' });
		return n;
	};
	const isDir = (p: string) => p === '' || [...data.keys()].some((k) => k.startsWith(`${p}/`));
	const size = (p: string) => opts.sizes?.[p] ?? get(p).bytes.length;

	const store: MemoryStore = {
		headReads,
		reads,
		skipped,
		mutations: 0,
		files: () => Object.fromEntries([...data].map(([p, n]) => [p, n.bytes.slice()])),
		put(path, bytes) {
			const prev = data.get(path);
			data.set(path, { bytes: enc(bytes), mtimeMs: clock++, mode: prev?.mode ?? 0o644 });
		},
		restart() {
			crashAt = undefined;
		},
		async *walk(skipDir) {
			const paths = [...data.keys()].sort(walkOrder);
			for (const path of paths) {
				const parts = path.split('/');
				let pruned = false;
				for (let i = 1; i < parts.length; i++) {
					const dir = parts.slice(0, i).join('/');
					if (skipDir(dir)) {
						if (!skipped.includes(dir)) skipped.push(dir);
						pruned = true;
						break;
					}
				}
				if (!pruned && data.has(path)) yield { path, size: size(path), mtimeMs: get(path).mtimeMs } satisfies FileEntry;
			}
		},
		readHead(path, maxBytes) {
			headReads.push([path, maxBytes]);
			return Promise.resolve(get(path).bytes.slice(0, maxBytes));
		},
		read(path) {
			reads.push(path);
			try {
				return Promise.resolve(get(path).bytes.slice());
			} catch (e) {
				return Promise.reject(e as Error);
			}
		},
		exists(path) {
			return Promise.resolve(data.has(path) || isDir(path));
		},
		stat(path): Promise<FileStat | null> {
			const n = data.get(path);
			if (n) return Promise.resolve({ kind: 'file', size: size(path), mtimeMs: n.mtimeMs, mode: n.mode });
			if (isDir(path)) return Promise.resolve({ kind: 'dir', size: 0, mtimeMs: 0, mode: 0o755 });
			return Promise.resolve(null);
		},
		write: (path, bytes) =>
			mutate(() => {
				if (data.has(path) && data.get(path)!.mode === 0o444) throw Object.assign(new Error(`read-only: ${path}`), { code: 'EACCES' });
				store.put(path, bytes.slice());
			}),
		createExclusive: (path, bytes) =>
			mutate(() => {
				if (data.has(path)) return false;
				store.put(path, bytes.slice());
				return true;
			}),
		rename: (from, to) =>
			mutate(() => {
				const n = get(from);
				data.delete(from);
				data.set(to, n);
			}),
		remove: (path) =>
			mutate(() => {
				data.delete(path);
			}),
		removeDir: (path) =>
			mutate(() => {
				for (const k of [...data.keys()]) if (k.startsWith(`${path}/`)) data.delete(k);
			}),
		setMode: (path, mode) =>
			mutate(() => {
				get(path).mode = mode;
			}),
		syncDir: () => Promise.resolve(),
	};

	function mutate<T>(apply: () => T): Promise<T> {
		const n = store.mutations++;
		try {
			store.beforeMutation?.(n);
			if (crashAt !== undefined && n >= crashAt) throw new Error('crash');
			return Promise.resolve(apply());
		} catch (e) {
			return Promise.reject(e as Error);
		}
	}

	return store;
}
