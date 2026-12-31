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

/** One changed file under the vault folder, as Git sees it (design section 12). Renames show as a delete and an add. */
export interface GitChange {
	code: 'M' | 'A' | 'D';
	/** Vault-relative POSIX. */
	path: string;
}

export interface GitRepo {
	/** Null when no branch is checked out (detached HEAD). */
	branch: string | null;
	/** A merge, rebase, cherry-pick or revert is in progress. */
	operation: boolean;
	remotes: string[];
	/** For example 'origin/main'; null when the branch has none. */
	upstream: string | null;
	/** Commits on HEAD not on the upstream (with no upstream: not on any remote); 0 while HEAD has no commit. */
	ahead: number;
}

/**
 * The user's own `git`, run on the vault folder (design section 12, M5a decisions). Core reaches Git only through
 * this port; the Node implementation uses simple-git. Paths in and out are vault-relative POSIX.
 */
export interface GitRunner {
	/** False when git can't be run (not installed, not on PATH). Never throws. */
	installed(): Promise<boolean>;
	/** Null when the vault folder isn't inside a Git repository. */
	repo(): Promise<GitRepo | null>;
	/** Working-tree changes under the vault folder against HEAD; untracked files count as added. */
	changes(): Promise<GitChange[]>;
	/** What a commit would record under the vault folder. */
	staged(): Promise<GitChange[]>;
	isIgnored(path: string): Promise<boolean>;
	/** Commits that touched the vault folder before the first commit that added stillcrypt.json (all of them if none did). */
	commitsBeforeSetup(): Promise<number>;
	/** Stages every change under the vault folder, and nothing outside it. */
	addAll(): Promise<void>;
	/**
	 * For each path, its staged size and up to maxBytes of its staged content, read in one pass that keeps only
	 * the heads (memory rule). A file over readLimit gets head null: its content isn't read at all. A path with
	 * no staged content is left out of the map.
	 */
	stagedHeads(paths: string[], maxBytes: number, readLimit: number): Promise<Map<string, { head: Uint8Array | null; size: number }>>;
	unstage(paths: string[]): Promise<void>;
	/** Commits the index; resolves to the short hash. */
	commit(subject: string, body: string): Promise<string>;
	/** Pushes to the upstream, or with none sets origin/<branch> as the upstream. Resolves to the target, e.g. 'origin/main'. */
	push(): Promise<string>;
}
