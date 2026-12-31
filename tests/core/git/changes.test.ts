import { describe, expect, it } from 'vitest';
import { commitMessage, summarize } from '../../../src/core/git/changes';
import type { GitChange } from '../../../src/core/ports';

const c = (code: GitChange['code'], path: string): GitChange => ({ code, path });

describe('summarize', () => {
	it('counts changed, added and deleted, in that order', () => {
		expect(summarize([c('M', 'a'), c('M', 'b'), c('A', 'd'), c('M', 'c'), c('D', 'e')])).toBe('3 changed, 1 added, 1 deleted');
	});

	it('leaves out parts with nothing in them', () => {
		expect(summarize([c('A', 'x')])).toBe('1 added');
		expect(summarize([c('D', 'x'), c('M', 'y')])).toBe('1 changed, 1 deleted');
	});

	it('is empty for no changes', () => {
		expect(summarize([])).toBe('');
	});
});

describe('commitMessage', () => {
	it('is built from paths only', () => {
		expect(commitMessage([c('M', 'Home.md'), c('A', 'Daily/2026 12 31.md')])).toEqual({
			subject: 'StillCrypt: 1 changed, 1 added',
			body: 'M Home.md\nA Daily/2026 12 31.md',
		});
	});
});
