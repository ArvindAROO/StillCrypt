import { describe, expect, it } from 'vitest';
import { scanBody } from '../../../src/core/footer/obsidian-syntax';

const scanBodyTags = (text: string) => scanBody(text, 0).tags;

describe('scanBodyTags', () => {
	it('reads tags and stops at punctuation', () => {
		expect(scanBodyTags('#idea and #home/nested.')).toEqual(['idea', 'home/nested']);
	});

	it('accepts non-ASCII tags', () => {
		expect(scanBodyTags('#unicode #नोट #🚀')).toEqual(['unicode', 'नोट', '🚀']);
	});

	it('rejects all-digit tags and keeps - and _', () => {
		expect(scanBodyTags('#2024 #a-b_c')).toEqual(['a-b_c']);
	});

	it('does not read headings as tags', () => {
		expect(scanBodyTags('# Heading\n## Two\n#tag')).toEqual(['tag']);
	});

	it('needs the start of a line or whitespace before the #', () => {
		expect(scanBodyTags('a#b c(#d)')).toEqual([]);
	});

	it.each([
		['inline code', '`#c`'],
		['fenced block', '```\n#c\n```\n'],
		['HTML block', '<div>\n#h\n</div>'],
		['wikilink text', '[[A #b]]'],
		['Markdown link destination', '[x](y.md#b)'],
		['URL fragment', 'https://x.y/#frag'],
		['HTML comment', '<!-- #secret -->\n'],
		['multi-line HTML comment', '<!--\n#secret\n-->\n'],
	])('ignores tags in %s', (_name, text) => {
		expect(scanBodyTags(text)).toEqual([]);
	});

	it('counts tags inside %% comments, as Obsidian does', () => {
		expect(scanBodyTags('%% #c %%')).toEqual(['c']);
		expect(scanBodyTags('%% #c')).toEqual(['c']);
	});

	it('reads CRLF text', () => {
		expect(scanBodyTags('#a\r\n#b\r\n')).toEqual(['a', 'b']);
	});
});
