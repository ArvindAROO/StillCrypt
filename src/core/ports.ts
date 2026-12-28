/**
 * What core needs from the host (design §5). M3a defines the read side; M3b adds writes.
 * Paths are vault-relative POSIX.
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
}
