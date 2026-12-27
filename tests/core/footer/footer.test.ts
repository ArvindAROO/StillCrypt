import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildFooter, buildFooterFromText, parseFooter } from '../../../src/core/footer/footer';

const both = { links: true, tags: true };
const footerOf = (text: string, options = both) => buildFooterFromText(text, options).footer;

describe('buildFooterFromText', () => {
	it('follows the link and tag options', () => {
		expect(footerOf('[[A]] #t', { links: true, tags: false })).toBe('[[A]]');
		expect(footerOf('[[A]] #t', { links: false, tags: true })).toBe('#t');
		expect(buildFooterFromText('[[A]] #t', { links: false, tags: false })).toEqual({ footer: null, skipped: 'options-off' });
	});

	it('skips opted-out notes, invalid frontmatter and notes with nothing to list', () => {
		expect(buildFooterFromText('---\nstillcrypt-links: false\n---\n[[A]] #t', both)).toEqual({ footer: null, skipped: 'opted-out' });
		expect(buildFooterFromText('---\na: [\n---\n[[A]]', both)).toEqual({ footer: null, skipped: 'bad-frontmatter' });
		expect(buildFooterFromText('Just a paragraph.\n', both)).toEqual({ footer: null, skipped: 'nothing-to-list' });
		expect(buildFooterFromText('[[A]]', { links: false, tags: true })).toEqual({ footer: null, skipped: 'nothing-to-list' });
	});

	it('deduplicates by kind, target and subpath, and drops aliases and embed markers', () => {
		expect(footerOf('[[A]] [[A|x]] ![[A]] [[A#h]] [A](A)')).toBe('[[A]] [[A#h]] [](A)');
		expect(footerOf('#a #a')).toBe('#a');
	});

	it('keeps angle brackets', () => {
		expect(footerOf('[x](<B c.md>)')).toBe('[](<B c.md>)');
	});

	it('never contains a line break', async () => {
		const piece = fc.constantFrom('[[', ']]', 'A', 'b c', '\n', '\r\n', '\r', '#', 't', '(', ')', '[', ']', '<', '>', '%%', ' ', '---', '|', '!', '`');
		await fc.assert(
			fc.property(fc.array(piece, { maxLength: 40 }), (parts) => {
				const footer = footerOf(parts.join(''));
				return footer === null || (footer.length > 0 && !/[\r\n]/.test(footer));
			}),
		);
	});
});

describe('line endings', () => {
	it('a CRLF note gives the same footer as its LF twin (property)', async () => {
		const line = fc.constantFrom('<div>', '</div>', '<br>', '<!-- x -->', '', '```', '    [[I]]', '%%', '[[A]]', '#t', 'text [[B]] #u', '<details>', '</details>', '---', '| [[C\\|c]] |', '> [[Q]]');
		await fc.assert(
			fc.property(fc.array(line, { maxLength: 12 }), (lines) => {
				const lf = lines.join('\n') + '\n';
				return footerOf(lf.replace(/\n/g, '\r\n')) === footerOf(lf);
			}),
			{ numRuns: 2000 },
		);
	});
});

describe('buildFooter', () => {
	it('decodes UTF-8 leniently and reads a note behind a BOM', () => {
		const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('---\ntags: [x]\n---\n[[A]]')]);
		expect(buildFooter(bom, both).footer).toBe('[[A]] #x');
		expect(buildFooter(new Uint8Array([0xff, 0x20, ...new TextEncoder().encode('[[A]]')]), both).footer).toBe('[[A]]');
	});
});

describe('parseFooter', () => {
	it('reads what Obsidian writes after a rename, ignoring aliases', () => {
		expect(parseFooter('[[Other 2|Other]] [](Other%202.md) #m0tag')).toEqual([
			{ kind: 'wiki', target: 'Other 2', rawTarget: 'Other 2', subpath: '', angle: false },
			{ kind: 'markdown', target: 'Other 2.md', rawTarget: 'Other%202.md', subpath: '', angle: false },
			{ kind: 'tag', tag: 'm0tag' },
		]);
	});
});
