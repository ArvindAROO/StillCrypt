/**
 * The Node FileStore (design §5): a vault folder on disk. Paths in and out are
 * vault-relative POSIX. Symlinks and special files are skipped, never followed.
 */
import { lstat, open, readdir, readFile, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import type { FileEntry, FileStore } from '../core/ports';

export function nodeFileStore(root: string): FileStore {
	const resolve = (path: string): string => {
		if (path === '' || path.startsWith('/') || path.split('/').some((s) => s === '..' || s === '') || /^[A-Za-z]:/.test(path)) {
			throw new Error(`path outside the vault or not vault-relative: ${path}`);
		}
		return join(root, ...path.split('/'));
	};

	const code = (e: unknown) => (e as NodeJS.ErrnoException).code;
	const unreadable = (path: string): FileEntry => ({ path, size: 0, mtimeMs: 0, unreadable: true });

	async function* walkDir(dir: string, rel: string, skipDir: (dirPath: string) => boolean): AsyncGenerator<FileEntry> {
		let entries;
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch (e) {
			if (rel === '') throw e;
			if (code(e) !== 'ENOENT') yield unreadable(rel);
			return;
		}
		entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		for (const entry of entries) {
			const path = rel === '' ? entry.name : `${rel}/${entry.name}`;
			const abs = dir + sep + entry.name;
			if (entry.isDirectory()) {
				if (!skipDir(path)) yield* walkDir(abs, path, skipDir);
			} else if (entry.isFile()) {
				let s;
				try {
					s = await lstat(abs);
				} catch (e) {
					if (code(e) !== 'ENOENT') yield unreadable(path);
					continue;
				}
				yield { path, size: s.size, mtimeMs: s.mtimeMs };
			}
		}
	}

	return {
		walk: (skipDir) => walkDir(root, '', skipDir),
		async readHead(path, maxBytes) {
			const handle = await open(resolve(path), 'r');
			try {
				const buf = new Uint8Array(maxBytes);
				const { bytesRead } = await handle.read(buf, 0, maxBytes, 0);
				return buf.subarray(0, bytesRead);
			} finally {
				await handle.close();
			}
		},
		async read(path) {
			return new Uint8Array(await readFile(resolve(path)));
		},
		async exists(path) {
			try {
				await stat(resolve(path));
				return true;
			} catch (e) {
				if (code(e) === 'ENOENT' || code(e) === 'ENOTDIR') return false;
				throw e;
			}
		},
	};
}
