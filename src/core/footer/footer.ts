/**
 * The footer line of a locked note (design section 8): built only from the note's plaintext
 * and the vault's footer options, never from an Obsidian cache.
 */
import { formatLink, formatTag, scanBody, scanNote, type LinkKind, type LinkRef } from './obsidian-syntax';

export interface FooterOptions {
	links: boolean;
	tags: boolean;
}

export type FooterEntry =
	| { kind: LinkKind; target: string; rawTarget: string; subpath: string; angle: boolean }
	| { kind: 'tag'; tag: string };

export type FooterSkip = 'options-off' | 'opted-out' | 'bad-frontmatter' | 'nothing-to-list';

export type FooterResult = { footer: string; entries: FooterEntry[] } | { footer: null; skipped: FooterSkip };

function linkEntry(l: LinkRef): FooterEntry {
	return { kind: l.kind, target: l.target, rawTarget: l.rawTarget, subpath: l.subpath, angle: l.angle };
}

function formatEntry(e: FooterEntry): string {
	return e.kind === 'tag' ? formatTag(e.tag) : formatLink(e);
}

export function buildFooterFromText(text: string, options: FooterOptions): FooterResult {
	if (!options.links && !options.tags) return { footer: null, skipped: 'options-off' };
	const note = scanNote(text);
	if (note.frontmatter === 'invalid') return { footer: null, skipped: 'bad-frontmatter' };
	if (note.linksOptOut) return { footer: null, skipped: 'opted-out' };

	const entries: FooterEntry[] = [];
	if (options.links) {
		const seen = new Set<string>();
		for (const l of note.links) {
			const key = `${l.kind}\0${l.target}\0${l.subpath}`;
			if (seen.has(key)) continue;
			seen.add(key);
			entries.push(linkEntry(l));
		}
	}
	if (options.tags) {
		for (const tag of new Set(note.tags)) entries.push({ kind: 'tag', tag });
	}
	if (entries.length === 0) return { footer: null, skipped: 'nothing-to-list' };
	return { footer: entries.map(formatEntry).join(' '), entries };
}

/** Decodes leniently (as Obsidian displays it) and keeps a BOM as text so offsets match. */
export function buildFooter(plaintext: Uint8Array, options: FooterOptions): FooterResult {
	return buildFooterFromText(new TextDecoder('utf-8', { ignoreBOM: true }).decode(plaintext), options);
}

/** Reads a footer line the way Obsidian does. Links first, then tags; aliases and embed markers ignored; no dedup. */
export function parseFooter(line: string): FooterEntry[] {
	const { links, tags } = scanBody(line, 0);
	return [...links.map(linkEntry), ...tags.map((tag): FooterEntry => ({ kind: 'tag', tag }))];
}

export function sameEntry(a: FooterEntry, b: FooterEntry): boolean {
	if (a.kind === 'tag' || b.kind === 'tag') return a.kind === 'tag' && b.kind === 'tag' && a.tag === b.tag;
	return a.kind === b.kind && a.target === b.target && a.subpath === b.subpath;
}
