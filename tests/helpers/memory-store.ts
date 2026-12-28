import type { FileEntry, FileStore } from '../../src/core/ports';

/** An in-memory FileStore for core tests. Records readHead and read calls so tests can check the memory rule. */
export function memoryStore(
	files: Record<string, string | Uint8Array>,
): FileStore & { headReads: Array<[string, number]>; reads: string[]; skipped: string[] } {
	const data = new Map(Object.entries(files).map(([p, v]) => [p, typeof v === 'string' ? new TextEncoder().encode(v) : v]));
	const headReads: Array<[string, number]> = [];
	const reads: string[] = [];
	const skipped: string[] = [];
	const get = (p: string) => {
		const b = data.get(p);
		if (!b) throw new Error(`no such file: ${p}`);
		return b;
	};
	return {
		headReads,
		reads,
		skipped,
		async *walk(skipDir) {
			const paths = [...data.keys()].sort();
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
				if (!pruned) yield { path, size: get(path).length, mtimeMs: 0 } satisfies FileEntry;
			}
		},
		readHead(path, maxBytes) {
			headReads.push([path, maxBytes]);
			return Promise.resolve(get(path).slice(0, maxBytes));
		},
		read(path) {
			reads.push(path);
			return Promise.resolve(get(path).slice());
		},
		exists(path) {
			return Promise.resolve(data.has(path));
		},
	};
}
