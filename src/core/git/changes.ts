/**
 * What a commit from the panel contains, in words (design section 12): the counts line and the commit message.
 * Built from paths only: never note contents, never AI.
 */
import type { GitChange } from '../ports';

/** "3 changed, 1 added, 1 deleted"; parts with nothing in them are left out; '' for no changes. */
export function summarize(changes: GitChange[]): string {
	const count = (code: GitChange['code']) => changes.filter((c) => c.code === code).length;
	const parts: Array<[number, string]> = [
		[count('M'), 'changed'],
		[count('A'), 'added'],
		[count('D'), 'deleted'],
	];
	return parts
		.filter(([n]) => n > 0)
		.map(([n, word]) => `${n} ${word}`)
		.join(', ');
}

/** Subject "StillCrypt: <summary>", body one "<code> <path>" line per file, in Git's order. */
export function commitMessage(changes: GitChange[]): { subject: string; body: string } {
	return { subject: `StillCrypt: ${summarize(changes)}`, body: changes.map((c) => `${c.code} ${c.path}`).join('\n') };
}
