/**
 * The Node FileStore (design section 5): a vault folder on disk. Paths in and out are
 * vault-relative POSIX. Symlinks and special files are skipped, never followed.
 * Writes fsync before returning; on Windows a rename that hits a briefly held file is retried.
 */
import { chmod, lstat, mkdir, open, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FileEntry, FileStat, FileStore } from '../core/ports';

const isWindows = process.platform === 'win32';
/** Windows renames fail while another program (antivirus, indexer, Obsidian) briefly holds the file. */
const RENAME_RETRIES = 5;
const RENAME_RETRY_MS = 100;

export function nodeFileStore(root: string): FileStore {
	const resolve = (path: string): string => {
		if (path === '' || path.startsWith('/') || path.split('/').some((s) => s === '..' || s === '') || /^[A-Za-z]:/.test(path)) {
			throw new Error(`path outside the vault or not vault-relative: ${path}`);
		}
		return join(root, ...path.split('/'));
	};

	const code = (e: unknown) => (e as NodeJS.ErrnoException).code;
	const missing = (e: unknown) => code(e) === 'ENOENT' || code(e) === 'ENOTDIR';

	async function writeWith(abs: string, bytes: Uint8Array, flag: 'w' | 'wx'): Promise<void> {
		await mkdir(dirname(abs), { recursive: true });
		const handle = await open(abs, flag);
		try {
			await handle.writeFile(bytes);
			await handle.sync();
		} finally {
			await handle.close();
		}
	}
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
				if (missing(e)) return false;
				throw e;
			}
		},
		async stat(path): Promise<FileStat | null> {
			try {
				const s = await lstat(resolve(path));
				const kind = s.isFile() ? 'file' : s.isDirectory() ? 'dir' : 'other';
				return { kind, size: s.size, mtimeMs: s.mtimeMs, mode: s.mode & 0o777 };
			} catch (e) {
				if (missing(e)) return null;
				throw e;
			}
		},
		async write(path, bytes) {
			await writeWith(resolve(path), bytes, 'w');
		},
		async createExclusive(path, bytes) {
			try {
				await writeWith(resolve(path), bytes, 'wx');
				return true;
			} catch (e) {
				if (code(e) === 'EEXIST') return false;
				throw e;
			}
		},
		async rename(from, to) {
			const [a, b] = [resolve(from), resolve(to)];
			for (let attempt = 0; ; attempt++) {
				try {
					return await rename(a, b);
				} catch (e) {
					const busy = code(e) === 'EBUSY' || code(e) === 'EPERM' || code(e) === 'EACCES';
					if (!isWindows || !busy || attempt >= RENAME_RETRIES) throw e;
					await sleep(RENAME_RETRY_MS);
				}
			}
		},
		async remove(path) {
			await rm(resolve(path), { force: true });
		},
		async removeDir(path) {
			await rm(resolve(path), { recursive: true, force: true });
		},
		async setMode(path, mode) {
			await chmod(resolve(path), mode);
		},
		async syncDir(path) {
			if (isWindows) return; // Windows can't open a folder for fsync; NTFS journals the rename itself.
			let handle;
			try {
				handle = await open(path === '' ? root : resolve(path), 'r');
				await handle.sync();
			} catch (e) {
				if (!['EISDIR', 'EINVAL', 'EPERM', 'EBADF'].includes(code(e) ?? '')) throw e;
			} finally {
				await handle?.close();
			}
		},
	};
}
