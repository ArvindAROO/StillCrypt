/**
 * How a scope pattern is read (design section 9). Patterns are picomatch globs with three
 * changes that match what people expect from folder names:
 *
 * - `( ) | + @ !` are literal characters, so "Archive (2024)/**" matches that folder;
 *   picomatch would otherwise read them as regex groups or extglobs.
 * - A trailing `/` is dropped; a pattern matching a folder covers everything in it
 *   (applied in scope.ts), so "Private" and "Private/" mean the folder.
 * - The pattern is NFC-normalised, like the paths it is matched against.
 *
 * Negation (`!`) is not supported: in a list of globs it would match everything else.
 */
import picomatch from 'picomatch/posix';

const LITERAL = /[()|+@!]/g;

export function prepareGlob(pattern: string): string {
	return pattern.normalize('NFC').replace(/\/+$/, '').replace(LITERAL, '\\$&');
}

export const GLOB_OPTIONS = { dot: true, nonegate: true, noextglob: true } as const;

/** False for a pattern picomatch can't compile into anything that matches (e.g. "a{"). */
export function isUsableGlob(pattern: string): boolean {
	if (pattern.startsWith('!')) return false;
	const prepared = prepareGlob(pattern);
	if (prepared === '') return false;
	try {
		return picomatch.makeRe(prepared, GLOB_OPTIONS).source !== '$^';
	} catch {
		return false;
	}
}
