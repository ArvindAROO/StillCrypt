/**
 * Which files StillCrypt encrypts (design section 9, SCP-1, SCP-2). Paths are vault-relative
 * POSIX; patterns are picomatch globs, matched case-sensitively (as Git does) against the
 * NFC form of the path, because macOS can report NFD names.
 */
import picomatch from 'picomatch/posix';
import { CONFIG_PATH, type VaultConfig } from '../config/config';
import { GLOB_OPTIONS, prepareGlob } from './glob';

export type FileKind = 'markdown' | 'attachment';

export interface Scope {
	/** The container kind a file would be locked with, or null when it stays plaintext. */
	kindOf(path: string): FileKind | null;
}

/**
 * stillcrypt.json (in any letter case, since macOS and Windows filesystems ignore case), and anything
 * with a dot-segment (.obsidian, .git, .stillcrypt, .gitignore, .trash ...).
 */
export function isAlwaysExcluded(path: string): boolean {
	return path.toLowerCase() === CONFIG_PATH || path.split('/').some((segment) => segment.startsWith('.'));
}

/** A path with a part that starts with a dot (.obsidian/, .gitignore): never encrypted, and Pull keeps this device's version. */
export function isDotPath(path: string): boolean {
	return path.split('/').some((segment) => segment.startsWith('.'));
}

/** A folder the vault walk never enters. */
export function isAlwaysExcludedDir(dirPath: string): boolean {
	return isDotPath(dirPath);
}

export function compileScope(config: VaultConfig): Scope {
	const { mode, patterns } = config.scope;
	const glob = patterns.length > 0 ? picomatch(patterns.map(prepareGlob), GLOB_OPTIONS) : () => false;
	// A file matches when its path, or any folder it is in, matches: a folder pattern covers its contents.
	const matches = (path: string): boolean => {
		const segments = path.split('/');
		for (let i = 1; i <= segments.length; i++) if (glob(segments.slice(0, i).join('/'))) return true;
		return false;
	};
	return {
		kindOf(path: string): FileKind | null {
			if (isAlwaysExcluded(path)) return null;
			const matched = matches(path.normalize('NFC'));
			if (mode === 'exclude' ? matched : !matched) return null;
			if (path.toLowerCase().endsWith('.md')) return 'markdown';
			return config.attachments ? 'attachment' : null;
		},
	};
}
