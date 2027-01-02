import { describe, expect, it } from 'vitest';
import { scanBody } from '../../../src/core/footer/obsidian-syntax';

const scanBodyLinks = (text: string, offset: number) => scanBody(text, offset).links;

const links = (text: string) => scanBodyLinks(text, 0).map((l) => ({ kind: l.kind, embed: l.embed, target: l.target, subpath: l.subpath }));
const targets = (text: string) => scanBodyLinks(text, 0).map((l) => l.target);

describe('scanBodyLinks', () => {
	it('reads wikilinks; the alias is not part of the target', () => {
		expect(links('[[Project X]] [[Project X|the project]]')).toEqual([
			{ kind: 'wiki', embed: false, target: 'Project X', subpath: '' },
			{ kind: 'wiki', embed: false, target: 'Project X', subpath: '' },
		]);
	});

	it('splits heading and block subpaths', () => {
		expect(links('[[Alice#Meeting]] [[Alice#^a1b2]]')).toEqual([
			{ kind: 'wiki', embed: false, target: 'Alice', subpath: '#Meeting' },
			{ kind: 'wiki', embed: false, target: 'Alice', subpath: '#^a1b2' },
		]);
	});

	it('marks wikilink embeds', () => {
		expect(links('![[diagram.png]]')).toEqual([{ kind: 'wiki', embed: true, target: 'diagram.png', subpath: '' }]);
	});

	it('decodes Markdown link targets and keeps the raw text', () => {
		const [l] = scanBodyLinks('[t](Notes/Markdown%20Link%20Target.md)', 0);
		expect(l).toMatchObject({ kind: 'markdown', embed: false, target: 'Notes/Markdown Link Target.md', rawTarget: 'Notes/Markdown%20Link%20Target.md', angle: false });
	});

	it('reads angle-bracket destinations with a subpath', () => {
		const text = '[t](<Other 2.md#Sec>)';
		const [l] = scanBodyLinks(text, 0);
		expect(l).toMatchObject({ kind: 'markdown', angle: true, target: 'Other 2.md', subpath: '#Sec' });
		expect(text.slice(l!.start, l!.end)).toBe('Other 2.md');
	});

	it('marks Markdown image embeds and ignores the title', () => {
		expect(links('![i](x.png "title")')).toEqual([{ kind: 'markdown', embed: true, target: 'x.png', subpath: '' }]);
	});

	it('keeps the raw target when percent-decoding fails', () => {
		expect(targets('[t](100%.md)')).toEqual(['100%.md']);
	});

	it('strips the backslash of a pipe escaped inside a table', () => {
		const text = '| [[Alice\\|Al]] |';
		const [l] = scanBodyLinks(text, 0);
		expect(l!.target).toBe('Alice');
		expect(text.slice(l!.start, l!.end)).toBe('Alice');
	});

	it('applies the offset to start and end', () => {
		const [l] = scanBodyLinks('[[A]]', 10);
		expect([l!.start, l!.end]).toEqual([12, 13]);
	});

	it.each([
		['inline code', '`[[C]]`'],
		['fenced block', '```\n[[C]]\n```\n'],
		['fenced block with CRLF', '```\r\n[[C]]\r\n```\r\n'],
		['unclosed fence', '```\n[[C]]'],
		['indented code block', 'para\n\n    [[C]]\n'],
		['HTML block', '<div>\n[[H]]\n</div>'],
		['bare URL', 'see https://obsidian.md'],
		['external Markdown link', '[x](https://a.b)'],
		['mailto link', '[x](mailto:a@b)'],
		['protocol-relative link', '[x](//host/p)'],
		['same-note wikilink', '[[#Heading]]'],
		['same-note Markdown link', '[x](#h)'],
		['reference-style link', '[r][ref]\n\n[ref]: z.md'],
		['HTML comment block', '<!-- [[secret]] -->\n'],
		['inline HTML comment', 'text <!-- [[secret]] --> more\n'],
		['multi-line HTML comment', '<!--\n[[secret]]\n-->\n'],
		['processing instruction', '<?x [[secret]] ?>\n'],
		['wikilink running into inline code', '[[A `x]] y`'],
	])('ignores %s', (_name, text) => {
		expect(targets(text)).toEqual([]);
	});

	it('counts links inside %% comments, as Obsidian does, but not code inside them', () => {
		expect(targets('%%[[C]]%%')).toEqual(['C']);
		expect(targets('%%\n[[C]]\n%%')).toEqual(['C']);
		expect(targets('%% [[C]]\n\n[[D]]')).toEqual(['C', 'D']);
		expect(targets('%% `[[C]]` %%')).toEqual([]);
	});

	it('counts a Markdown link whose text has inline code', () => {
		expect(targets('[`code`](x.md)')).toEqual(['x.md']);
	});

	it('ends HTML blocks at a blank CRLF line', () => {
		expect(targets('<br>\r\n\r\nSee [[Project X]]\r\n')).toEqual(['Project X']);
		expect(targets('<details>\r\n<summary>x</summary>\r\n\r\nbody [[A]]\r\n\r\n</details>\r\n\r\n[[B]]\r\n')).toEqual(['A', 'B']);
	});

	it('gives a CRLF note the same links as its LF twin', () => {
		expect(targets('a [[A]]\r\n```\r\n[[B]]\r\n```\r\n[[C]]\r\n')).toEqual(['A', 'C']);
		expect(targets('a [[A]]\n```\n[[B]]\n```\n[[C]]\n')).toEqual(['A', 'C']);
	});
});
