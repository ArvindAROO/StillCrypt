/**
 * Files Git ignores are left alone (design section 10): they never leave the machine through a commit, so there is
 * nothing to protect, and a vault with node_modules/ or a venv would otherwise have every file in them read on
 * each scan. Git is asked once per walk; a file Git tracks stays in the walk even when it matches, because a
 * commit still takes it. Without git or outside a repository, nothing is left out.
 */
import type { FileStore, GitRunner } from '../core/ports';

export function withGitIgnored(store: FileStore, git: Pick<GitRunner, 'ignored'>): FileStore {
	return {
		...store,
		async *walk(skipDir) {
			// NFC on both sides: git on macOS prints composed names, while the disk may keep a name decomposed.
			const listed = (await git.ignored()).map((p) => p.normalize('NFC'));
			const folders = new Set(listed.filter((p) => p.endsWith('/')).map((p) => p.slice(0, -1)));
			const files = new Set(listed.filter((p) => !p.endsWith('/')));
			for await (const entry of store.walk((dir) => skipDir(dir) || folders.has(dir.normalize('NFC')))) {
				if (!files.has(entry.path.normalize('NFC'))) yield entry;
			}
		},
	};
}
