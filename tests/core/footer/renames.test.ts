import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildFooter } from '../../../src/core/footer/footer';
import { applyFooterRenames } from '../../../src/core/footer/renames';

const both = { links: true, tags: true };
const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(b);

function renamed(note: string | Uint8Array, disk: string): string {
	const r = applyFooterRenames(typeof note === 'string' ? enc(note) : note, disk, both);
	if (r.kind !== 'renamed') throw new Error(`expected renamed, got ${JSON.stringify(r)}`);
	return dec(r.plaintext);
}
const report = (note: string, disk: string | null) => applyFooterRenames(enc(note), disk, both);

describe('applyFooterRenames', () => {
	it('leaves a note unchanged when the footers match or there is no footer on disk', () => {
		expect(report('[[A]] #t', '[[A]] #t')).toEqual({ kind: 'unchanged' });
		expect(report('[[A]] #t', null)).toEqual({ kind: 'unchanged' });
	});

	it('carries the M0 wikilink rename into the note', () => {
		const note = '# Locked note\n\nIt links to [[Other]] and has the tag #m0tag.\n';
		const r = applyFooterRenames(enc(note), '[[Other 2]] #m0tag', both);
		expect(r).toEqual({ kind: 'renamed', plaintext: enc(note.replace('[[Other]]', '[[Other 2]]')), renames: [{ kind: 'wiki', from: 'Other', to: 'Other 2' }] });
	});

	it('carries the M0 Markdown rename, as Obsidian encoded it', () => {
		expect(renamed('Links to [Other](Other.md).\n', '[](Other%202.md)')).toBe('Links to [Other](Other%202.md).\n');
	});

	it('keeps angle brackets', () => {
		expect(renamed('[x](<Other.md>)', '[](<Other 2.md>)')).toBe('[x](<Other 2.md>)');
	});

	it('decides which link was renamed by its position in the footer', () => {
		const note = '[[a]] and [[b]]';
		expect(renamed(note, '[[x]] [[b]]')).toBe('[[x]] and [[b]]');
		expect(renamed(note, '[[a]] [[x]]')).toBe('[[a]] and [[x]]');
		expect(renamed(note, '[[x]] [[y]]')).toBe('[[x]] and [[y]]');
	});

	it('handles a swap through a temporary name without chaining', () => {
		expect(renamed('[[a]] [[b]]', '[[b]] [[a]]')).toBe('[[b]] [[a]]');
	});

	it('rewrites every use of a target and keeps aliases, subpaths and embed markers', () => {
		const note = '---\nup: "[[Alice]]"\n---\n[[Alice|Al]] ![[Alice#Meeting]] [[Alice]]\n';
		expect(renamed(note, '[[Alicia]] [[Alicia#Meeting]]')).toBe('---\nup: "[[Alicia]]"\n---\n[[Alicia|Al]] ![[Alicia#Meeting]] [[Alicia]]\n');
	});

	it('applies a rename that merges two spellings of one note', () => {
		expect(renamed('[[Alice]] and [[People/Alice]]', '[[Alicia]] [[Alicia]]')).toBe('[[Alicia]] and [[Alicia]]');
		expect(renamed('[[a]] [[b]]', '[[b]] [[b]]')).toBe('[[b]] [[b]]');
	});

	it('keeps every CR of a CRLF note', () => {
		const note = '# T\r\n\r\nSee [[Other]].\r\n```\r\ncode\r\n```\r\n';
		expect(renamed(note, '[[Other 2]]')).toBe(note.replace('[[Other]]', '[[Other 2]]'));
	});

	it('keeps a BOM byte for byte', () => {
		const note = new Uint8Array([0xef, 0xbb, 0xbf, ...enc('See [[Home]].\n')]);
		const r = applyFooterRenames(note, '[[Start]]', both);
		expect(r.kind).toBe('renamed');
		if (r.kind === 'renamed') expect(r.plaintext).toEqual(new Uint8Array([0xef, 0xbb, 0xbf, ...enc('See [[Start]].\n')]));
	});

	it('never rewrites a note that is not valid UTF-8', () => {
		expect(applyFooterRenames(new Uint8Array([0xff, ...enc(' [[A]]')]), '[[B]]', both)).toEqual({ kind: 'report', reason: 'not-utf8' });
	});

	it.each([
		['entry-count', '[[A]] [[B]]', '[[A]]'],
		['entry-changed', '[[A]] #t', '[[A]] #u'],
		['entry-changed', '[[A#h]]', '[[A#k]]'],
		['entry-changed', '[[A]]', '[](A)'],
		['conflicting-renames', '[[A]] [[A#h]]', '[[B]] [[C#h]]'],
		['footer-not-expected', '---\nstillcrypt-links: false\n---\n[[A]]', '[[A]]'],
		['verify-failed', '[x](Other.md)', '[](<Other 2.md>)'],
	])('reports %s', (reason, note, disk) => {
		expect(report(note, disk)).toEqual({ kind: 'report', reason });
	});

	it('any consistent rename of footer links round-trips (property)', async () => {
		const link = fc.record({
			kind: fc.constantFrom('wiki', 'markdown'),
			name: fc.constantFrom('a', 'b', 'c', 'd'),
			filler: fc.constantFrom('', ' ', ' x ', '\n', ' and ', '\n\n'),
		});
		await fc.assert(
			fc.property(fc.array(link, { minLength: 1, maxLength: 8 }), (links) => {
				const note = links.map((l) => l.filler + (l.kind === 'wiki' ? `[[${l.name}]]` : `[t](${l.name}.md)`)).join('');
				const built = buildFooter(enc(note), both);
				if (built.footer === null) return false;
				const disk = built.entries.map((e, i) => (e.kind === 'wiki' ? `[[x${i}]]` : `[](x${i}.md)`)).join(' ');
				const r = applyFooterRenames(enc(note), disk, both);
				return r.kind === 'renamed' && buildFooter(r.plaintext, both).footer === disk;
			}),
		);
	});
});
