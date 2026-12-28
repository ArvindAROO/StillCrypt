/**
 * Golden footers. These pin the footer format (design section 8): if one changes, footer
 * bytes of locked notes change, which is a format change, not a refactor.
 */
import { describe, expect, it } from 'vitest';
import { buildFooter, parseFooter } from '../../../src/core/footer/footer';
import { SAMPLE_NOTES } from '../../../scripts/make-sample-vault';

const bytes = (v: string | Uint8Array | undefined) => (typeof v === 'string' ? new TextEncoder().encode(v) : v!);

const CASES: Array<{ name: string; note: string | Uint8Array; footer: string | null }> = [
	{
		name: 'Home',
		note: SAMPLE_NOTES['Home.md']!,
		footer:
			'[[Project X]] [[Alice#Meeting]] [[Alice#^a1b2]] [](Notes/Markdown%20Link%20Target.md) [[diagram.png]] [[document.pdf]] [[drawing.svg]] [[sound.wav]] [[data.csv]] [[Daily/2026-12-26]] [[Notes/Unicode ☕ Café]] [[M0 checks/Swap target]] [[Comment Link]] #home #index #home/nested #idea',
	},
	{ name: 'Project X', note: SAMPLE_NOTES['Project X.md']!, footer: '[[Alice]] [[data.csv]] [[diagram.png]] #project #finance #todo' },
	{ name: 'Alice', note: SAMPLE_NOTES['Alice.md']!, footer: '[[Project X]] #people' },
	{ name: 'Daily', note: SAMPLE_NOTES['Daily/2026-12-26.md']!, footer: '[[Alice]] [[Project X]] [[Public/Readme for the world]] #work/meeting' },
	{ name: 'Windows line endings', note: SAMPLE_NOTES['Notes/Windows line endings.md']!, footer: '[[Alice]]' },
	{ name: 'With BOM', note: SAMPLE_NOTES['Notes/With BOM.md']!, footer: '[[Home]]' },
	{ name: 'Unicode', note: SAMPLE_NOTES['Notes/Unicode ☕ Café.md']!, footer: '[[Home]] #unicode #नोट' },
	{ name: 'No footer', note: SAMPLE_NOTES['Notes/No footer.md']!, footer: null },
	{ name: 'M0 locked note', note: '# Locked note\n\nThis text is encrypted. It links to [[Other]] and has the tag #m0tag.\n', footer: '[[Other]] #m0tag' },
	{ name: 'M0 Markdown link footer', note: '# Markdown link footer\n\nLinks to [Other](Other.md) in Markdown style.\n', footer: '[](Other.md)' },
];

describe('golden footers', () => {
	it.each(CASES)('$name', ({ note, footer }) => {
		const result = buildFooter(bytes(note), { links: true, tags: true });
		expect(result.footer).toBe(footer);
		if (result.footer !== null) expect(parseFooter(result.footer)).toEqual(result.entries);
	});

	it('the opted-out sample is skipped for that reason', () => {
		expect(buildFooter(bytes(SAMPLE_NOTES['Notes/No footer.md']), { links: true, tags: true })).toEqual({ footer: null, skipped: 'opted-out' });
	});
});
