/**
 * A stillcrypt.json that Git left with conflict markers (design section 13): its two sides, and which
 * settings they differ in, so the panel can say what needs deciding. Read-only; merging is M5.
 */
import { bytesEqual } from '../format/bytes';
import type { VaultConfig } from './config';

/** The two sides of a file with Git conflict markers (<<<<<<<, an optional ||||||| base, =======, >>>>>>>); null if it has none. */
export function splitConflict(text: string): { ours: string; theirs: string } | null {
	const ours: string[] = [];
	const theirs: string[] = [];
	let section: 'both' | 'ours' | 'base' | 'theirs' = 'both';
	let found = false;
	for (const line of text.split('\n')) {
		if (line.startsWith('<<<<<<<')) {
			section = 'ours';
			found = true;
		} else if (line.startsWith('|||||||') && section === 'ours') section = 'base';
		else if (line.startsWith('=======') && section !== 'both') section = 'theirs';
		else if (line.startsWith('>>>>>>>') && section === 'theirs') section = 'both';
		else {
			if (section === 'both' || section === 'ours') ours.push(line);
			if (section === 'both' || section === 'theirs') theirs.push(line);
		}
	}
	return found ? { ours: ours.join('\n'), theirs: theirs.join('\n') } : null;
}

export type ConfigField = 'password' | 'scope' | 'attachments' | 'links' | 'tags';

/** Which settings differ, in a fixed order. 'password' when kdf or check differ. */
export function configDifferences(a: VaultConfig, b: VaultConfig): ConfigField[] {
	const sameBytes = (x: Uint8Array | null | undefined, y: Uint8Array | null | undefined) => (x && y ? bytesEqual(x, y) : !x && !y);
	const out: ConfigField[] = [];
	const samePassword =
		sameBytes(a.kdf?.salt, b.kdf?.salt) && a.kdf?.iterations === b.kdf?.iterations && sameBytes(a.check, b.check);
	if (!samePassword) out.push('password');
	if (a.scope.mode !== b.scope.mode || a.scope.patterns.join('\n') !== b.scope.patterns.join('\n')) out.push('scope');
	if (a.attachments !== b.attachments) out.push('attachments');
	if (a.footer.links !== b.footer.links) out.push('links');
	if (a.footer.tags !== b.footer.tags) out.push('tags');
	return out;
}
