import { describe, expect, it } from 'vitest';
import { scanNote } from '../../../src/core/footer/obsidian-syntax';

const targets = (text: string) => scanNote(text).links.map((l) => l.target);

describe('scanNote', () => {
	it('reads property links, frontmatter tags and the body (Project X)', () => {
		const text = '---\naliases: [PX]\ntags: [project, finance]\nowner: "[[Alice]]"\n---\nBudget [[data.csv]] #todo\n';
		const note = scanNote(text);
		expect(note.frontmatter).toBe('ok');
		expect(note.links.map((l) => [l.target, l.inProperties])).toEqual([
			['Alice', true],
			['data.csv', false],
		]);
		expect(note.tags).toEqual(['project', 'finance', 'todo']);
		const prop = note.links[0]!;
		expect(text.slice(prop.start, prop.end)).toBe('Alice');
		const body = note.links[1]!;
		expect(text.slice(body.start, body.end)).toBe('data.csv');
	});

	it('counts a property only when its whole value is one wikilink (as Obsidian does)', () => {
		expect(targets("---\nrel:\n  - '[[B]]'\n  - x [[C]] y\n  - ' [[D]] '\n  - '[[E]] [[F]]'\n---\n")).toEqual(['B', 'D']);
		expect(targets('---\nnote: "see [[Daily/2026-12-26]] here"\n---\n')).toEqual([]);
	});

	it('ignores an unquoted [[D]], which YAML reads as a nested list', () => {
		expect(targets('---\nbad: [[D]]\n---\n')).toEqual([]);
	});

	it('reads tags written as one string or a list, skipping non-tags', () => {
		expect(scanNote("---\ntags: '#a, b c'\n---\n").tags).toEqual(['a', 'b', 'c']);
		expect(scanNote('---\ntags:\n  - x\n  - 2024\n---\n').tags).toEqual(['x']);
	});

	it('sees the opt-out only as the YAML boolean false', () => {
		expect(scanNote('---\nstillcrypt-links: false\n---\n[[A]]').linksOptOut).toBe(true);
		expect(scanNote("---\nstillcrypt-links: 'false'\n---\n[[A]]").linksOptOut).toBe(false);
		expect(scanNote('[[A]]').linksOptOut).toBe(false);
	});

	it('reads frontmatter after a BOM, with offsets counting the BOM', () => {
		const text = '\uFEFF---\nup: "[[Home]]"\n---\n[[A]]\n';
		const note = scanNote(text);
		expect(note.frontmatter).toBe('ok');
		expect(note.links.map((l) => text.slice(l.start, l.end))).toEqual(['Home', 'A']);
	});

	it('marks invalid YAML', () => {
		expect(scanNote('---\na: [\n---\n[[X]]').frontmatter).toBe('invalid');
	});

	it('only treats --- on the first line as frontmatter', () => {
		const note = scanNote('# T\n\n---\ntags: [x]\n---\n[[A]]\n');
		expect(note.frontmatter).toBe('none');
		expect(note.tags).toEqual([]);
		expect(note.links.map((l) => l.target)).toEqual(['A']);
	});

	it('needs a closing --- line', () => {
		expect(scanNote('---\ntags: [x]\n[[A]]\n').frontmatter).toBe('none');
	});

	it('gives CRLF frontmatter the same result as its LF twin', () => {
		const lf = '---\ntags: [a]\nup: "[[B]]"\n---\n[[C]] #d\n';
		const crlf = lf.replace(/\n/g, '\r\n');
		const strip = (t: string) => {
			const n = scanNote(t);
			return { fm: n.frontmatter, links: n.links.map((l) => [l.target, t.slice(l.start, l.end)]), tags: n.tags };
		};
		expect(strip(crlf)).toEqual(strip(lf));
	});
});
