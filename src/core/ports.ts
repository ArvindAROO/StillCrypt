/**
 * What core needs from the host (design section 5). Paths are vault-relative POSIX.
 */
export interface FileEntry {
	path: string;
	size: number;
	mtimeMs: number;
	/** A folder or file the walk could not list or stat (e.g. permission denied); size and mtime are 0. */
	unreadable?: true;
}

export interface FileStore {
	/**
	 * Regular files only, sorted, never descending into a folder for which skipDir(dirPath) is true.
	 * Files that vanish mid-walk are left out; folders or files it can't read are yielded with `unreadable`.
	 */
	walk(skipDir: (dirPath: string) => boolean): AsyncIterable<FileEntry>;
	/** Up to maxBytes from the start of the file; fewer if the file is shorter. */
	readHead(path: string, maxBytes: number): Promise<Uint8Array>;
	read(path: string): Promise<Uint8Array>;
	exists(path: string): Promise<boolean>;
	/** Like lstat: never follows a symlink. Null if the path or a parent is missing. */
	stat(path: string): Promise<FileStat | null>;
	/** Creates parent folders, replaces any existing file, and fsyncs before returning. */
	write(path: string, bytes: Uint8Array): Promise<void>;
	/** Creates parent folders; false (and nothing written) if the file already exists. Fsyncs. */
	createExclusive(path: string, bytes: Uint8Array): Promise<boolean>;
	/** Atomic replace on the same volume. */
	rename(from: string, to: string): Promise<void>;
	/** A missing file is fine. */
	remove(path: string): Promise<void>;
	/** Recursive; a missing folder is fine. */
	removeDir(path: string): Promise<void>;
	/** Permission bits (mode & 0o777). On Windows only the write bit has an effect. */
	setMode(path: string, mode: number): Promise<void>;
	/** Fsync a folder so renames in it are durable; '' is the vault root. A no-op where the OS can't. */
	syncDir(path: string): Promise<void>;
}

export interface FileStat {
	kind: 'file' | 'dir' | 'other';
	size: number;
	mtimeMs: number;
	/** Permission bits, mode & 0o777. A file is read-only when (mode & 0o200) === 0. */
	mode: number;
}

/** The running process, for the op lock (design section 11 step 1, ATM-6). */
export interface Host {
	pid: number;
	now(): number;
	isAlive(pid: number): boolean;
}
