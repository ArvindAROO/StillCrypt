/**
 * Renames made while locked (design section 8, LNK-5). Obsidian rewrites links in the
 * plaintext footer but cannot touch the encrypted note. On unlock, the footer the
 * note would produce is compared position by position with the footer on disk; a
 * link whose target alone changed becomes a rename, applied to every matching link
 * in the note. Anything else leaves the note unchanged and is reported.
 */
import { buildFooterFromText, parseFooter, sameEntry, type FooterEntry, type FooterOptions } from './footer';
import { scanNote, type LinkKind } from './obsidian-syntax';

export type RenameReport =
	/** Disk footer and expected footer have different lengths. */
	| 'entry-count'
	/** An entry changed in more than its target, or a tag changed. */
	| 'entry-changed'
	/** One (kind, old target) maps to two new targets. */
	| 'conflicting-renames'
	/** The disk has a footer, but the note now yields none. */
	| 'footer-not-expected'
	| 'not-utf8'
	/** The footer rebuilt after rewriting does not match the disk footer. */
	| 'verify-failed';

export type UnlockFooterResult =
	| { kind: 'unchanged' }
	| { kind: 'renamed'; plaintext: Uint8Array; renames: Array<{ kind: LinkKind; from: string; to: string }> }
	| { kind: 'report'; reason: RenameReport };

const report = (reason: RenameReport): UnlockFooterResult => ({ kind: 'report', reason });

/** Disk entries as the rebuilt footer would list them: Obsidian may rename two spellings of one note to the same text. */
function dedupe(entries: readonly FooterEntry[]): FooterEntry[] {
	const out: FooterEntry[] = [];
	for (const e of entries) if (!out.some((o) => sameEntry(o, e))) out.push(e);
	return out;
}

function sameEntries(a: readonly FooterEntry[], b: readonly FooterEntry[]): boolean {
	return a.length === b.length && a.every((e, i) => sameEntry(e, b[i]!));
}

export function applyFooterRenames(plaintext: Uint8Array, diskFooter: string | null, options: FooterOptions): UnlockFooterResult {
	if (diskFooter === null) return { kind: 'unchanged' };
	let text: string;
	try {
		text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(plaintext);
	} catch {
		return report('not-utf8');
	}

	const expected = buildFooterFromText(text, options);
	if (expected.footer === null) return report('footer-not-expected');
	const disk = parseFooter(diskFooter);
	if (sameEntries(expected.entries, disk)) return { kind: 'unchanged' };
	if (expected.entries.length !== disk.length) return report('entry-count');

	const map = new Map<string, { raw: string; target: string }>();
	const renames: Array<{ kind: LinkKind; from: string; to: string }> = [];
	for (let i = 0; i < disk.length; i++) {
		const was = expected.entries[i]!;
		const now = disk[i]!;
		if (sameEntry(was, now)) continue;
		if (was.kind === 'tag' || now.kind === 'tag' || was.kind !== now.kind || was.subpath !== now.subpath) return report('entry-changed');
		const key = `${was.kind}\0${was.target}`;
		const prior = map.get(key);
		if (prior) {
			if (prior.target !== now.target) return report('conflicting-renames');
			continue;
		}
		map.set(key, { raw: now.rawTarget, target: now.target });
		renames.push({ kind: was.kind, from: was.target, to: now.target });
	}

	// Splice from the end so earlier offsets stay valid. Every rewrite reads the
	// original targets, so a swap (a->b, b->a) never chains.
	const targets = scanNote(text)
		.links.filter((l) => map.has(`${l.kind}\0${l.target}`))
		.sort((a, b) => b.start - a.start);
	let out = text;
	for (const l of targets) out = out.slice(0, l.start) + map.get(`${l.kind}\0${l.target}`)!.raw + out.slice(l.end);

	const rebuilt = buildFooterFromText(out, options);
	if (rebuilt.footer === null || !sameEntries(rebuilt.entries, dedupe(disk))) return report('verify-failed');
	return { kind: 'renamed', plaintext: new TextEncoder().encode(out), renames };
}
