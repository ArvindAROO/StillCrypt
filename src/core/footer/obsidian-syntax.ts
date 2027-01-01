/**
 * The only module that knows Obsidian's note syntax: [[wikilinks]], ![[embeds]],
 * Markdown links, #tags and frontmatter (design sections 5, 8).
 *
 * Code structure (code blocks, inline code, HTML, Markdown links) comes from
 * @lezer/markdown, pinned to an exact version: a change in what this module
 * recognises changes footer bytes, which is a format change.
 */
import { parser } from '@lezer/markdown';
import { isScalar, parseDocument, visit } from 'yaml';

export type LinkKind = 'wiki' | 'markdown';

export interface LinkRef {
	kind: LinkKind;
	/** `![[...]]` or `![...](...)`. */
	embed: boolean;
	/** Decoded path. Wikilinks: as written. Markdown: percent-decoded, or raw if decoding fails. */
	target: string;
	/** Exact source text of the path part: no angle brackets, no subpath. */
	rawTarget: string;
	/** `''` or the raw `#...` text after the path. */
	subpath: string;
	/** Markdown destination written as `<...>`. */
	angle: boolean;
	/** Offsets of `rawTarget` in the analysed text. */
	start: number;
	end: number;
	/** Offsets of the whole link, from `[[`/`![[`/`[`/`![` to `]]`/`)`. */
	linkStart: number;
	linkEnd: number;
	inProperties: boolean;
}

type Range = [number, number];

const EXCLUDED_NODES = new Set([
	'FencedCode',
	'CodeBlock',
	'InlineCode',
	'HTMLBlock',
	'HTMLTag',
	'CommentBlock',
	'Comment',
	'ProcessingInstructionBlock',
	'ProcessingInstruction',
]);
const WIKILINK = /(!?)\[\[([^[\]\r\n]+?)\]\]/g;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
/** A # after the start or whitespace, then anything but whitespace and ASCII punctuation other than - / _. */
const TAG = /(?<=^|\s)#([^\s!-,.:-@[-^`{-~]+)/gu;
const ALL_DIGITS = /^\d+$/;
const TAG_BODY = /^[^\s!-,.:-@[-^`{-~]+$/u;
const FENCE_LINE = /^---[ \t]*\r?$/;
const OPT_OUT_KEY = 'stillcrypt-links';
/** Obsidian counts a property as a link only when its whole value is one wikilink. */
const WHOLE_VALUE_LINK = /^\s*!?\[\[[^[\]\r\n]+?\]\]\s*$/;

export function isExternal(target: string): boolean {
	return SCHEME.test(target) || target.startsWith('//');
}

function inRanges(pos: number, ranges: readonly Range[]): boolean {
	for (const [from, to] of ranges) {
		if (pos >= from && pos < to) return true;
		if (from > pos) break;
	}
	return false;
}

function overlaps(from: number, to: number, ranges: readonly Range[]): boolean {
	for (const [rFrom, rTo] of ranges) {
		if (rFrom >= to) break;
		if (rTo > from) return true;
	}
	return false;
}

function safeDecode(raw: string): string {
	try {
		return decodeURIComponent(raw);
	} catch {
		return raw;
	}
}

interface MdLinkNode {
	from: number;
	to: number;
	embed: boolean;
	urlFrom: number;
	urlTo: number;
}

interface BodyAnalysis {
	excluded: Range[];
	mdLinks: MdLinkNode[];
}

function analyse(text: string): BodyAnalysis {
	const code: Range[] = [];
	const mdLinks: MdLinkNode[] = [];
	// lezer does not treat a line holding only \r as blank, so an HTML block in a CRLF
	// note would never end. Parse a same-length copy with each such \r as a space.
	parser.parse(text.replace(/\r(?=\n)/g, ' ')).iterate({
		enter(node) {
			if (EXCLUDED_NODES.has(node.name)) {
				code.push([node.from, node.to]);
				return false;
			}
			if (node.name === 'Link' || node.name === 'Image') {
				const url = node.node.getChild('URL');
				if (url) mdLinks.push({ from: node.from, to: node.to, embed: node.name === 'Image', urlFrom: url.from, urlTo: url.to });
			}
			return undefined;
		},
	});
	code.sort((a, b) => a[0] - b[0]);

	// %% comments are not excluded: Obsidian still counts the links and tags inside them
	// (decided 2026-12-27: follow Obsidian). Code inside a comment is excluded above.
	return { excluded: code, mdLinks };
}

/** Code, inline code, HTML blocks, tags and comments, and processing instructions, sorted by start. */
export function excludedRanges(text: string): Array<[number, number]> {
	return analyse(text).excluded;
}

function wikiLinks(text: string, offset: number, excluded: readonly Range[]): LinkRef[] {
	const out: LinkRef[] = [];
	for (const m of text.matchAll(WIKILINK)) {
		const at = m.index;
		// A link that starts in or runs into code or HTML is not a link (and must not leak it).
		if (overlaps(at, at + m[0].length, excluded)) continue;
		const embed = m[1] === '!';
		const inner = m[2] ?? '';
		const pipe = inner.indexOf('|');
		let targetPart = pipe === -1 ? inner : inner.slice(0, pipe);
		// Inside a table, the alias pipe is written \| and the backslash belongs to it.
		if (pipe !== -1 && targetPart.endsWith('\\')) targetPart = targetPart.slice(0, -1);
		const hash = targetPart.indexOf('#');
		const path = hash === -1 ? targetPart : targetPart.slice(0, hash);
		const subpath = hash === -1 ? '' : targetPart.slice(hash);
		if (path === '' || isExternal(path)) continue;
		const start = at + (embed ? 3 : 2);
		out.push({
			kind: 'wiki',
			embed,
			target: path,
			rawTarget: path,
			subpath,
			angle: false,
			start: start + offset,
			end: start + path.length + offset,
			linkStart: at + offset,
			linkEnd: at + m[0].length + offset,
			inProperties: false,
		});
	}
	return out;
}

function markdownLinks(text: string, offset: number, a: BodyAnalysis): LinkRef[] {
	const out: LinkRef[] = [];
	for (const n of a.mdLinks) {
		// Inline code in the link text is fine; a destination in code or HTML is not a link.
		if (inRanges(n.from, a.excluded) || overlaps(n.urlFrom, n.urlTo, a.excluded)) continue;
		let from = n.urlFrom;
		let raw = text.slice(n.urlFrom, n.urlTo);
		const angle = raw.startsWith('<') && raw.endsWith('>') && raw.length >= 2;
		if (angle) {
			raw = raw.slice(1, -1);
			from += 1;
		}
		const hash = raw.indexOf('#');
		const path = hash === -1 ? raw : raw.slice(0, hash);
		const subpath = hash === -1 ? '' : raw.slice(hash);
		if (path === '' || isExternal(path)) continue;
		out.push({
			kind: 'markdown',
			embed: n.embed,
			target: safeDecode(path),
			rawTarget: path,
			subpath,
			angle,
			start: from + offset,
			end: from + path.length + offset,
			linkStart: n.from + offset,
			linkEnd: n.to + offset,
			inProperties: false,
		});
	}
	return out;
}

function bodyTags(text: string, excluded: readonly Range[], links: readonly LinkRef[], offset: number): string[] {
	const spans: Range[] = links.map((l) => [l.linkStart - offset, l.linkEnd - offset]);
	spans.sort((a, b) => a[0] - b[0]);
	const out: string[] = [];
	for (const m of text.matchAll(TAG)) {
		const tag = m[1] ?? '';
		if (ALL_DIGITS.test(tag) || inRanges(m.index, excluded) || inRanges(m.index, spans)) continue;
		out.push(tag);
	}
	return out;
}

/** Links (sorted by position) and tags (in order) of body text, from one parse. */
export function scanBody(text: string, offset: number): { links: LinkRef[]; tags: string[] } {
	const analysis = analyse(text);
	const links = [...wikiLinks(text, offset, analysis.excluded), ...markdownLinks(text, offset, analysis)].sort((x, y) => x.start - y.start);
	return { links, tags: bodyTags(text, analysis.excluded, links, offset) };
}

/** Links in body text, sorted by position. Offsets are text index + `offset`. */
export function scanBodyLinks(text: string, offset: number): LinkRef[] {
	return scanBody(text, offset).links;
}

/** Tags in body text without the #, in order of appearance, not deduplicated. */
export function scanBodyTags(text: string): string[] {
	return scanBody(text, 0).tags;
}

export interface NoteSyntax {
	frontmatter: 'none' | 'ok' | 'invalid';
	/** The YAML boolean `stillcrypt-links: false` (LNK-7). */
	linksOptOut: boolean;
	/** Property links first (`inProperties: true`), then body links. */
	links: LinkRef[];
	/** Frontmatter tags first, then body tags; not deduplicated. */
	tags: string[];
}

function isTag(tag: string): boolean {
	return TAG_BODY.test(tag) && !ALL_DIGITS.test(tag);
}

/** Locates frontmatter: a first line of `---` (after an optional BOM) up to the next `---` line. */
function findFrontmatter(text: string): { yamlStart: number; yamlEnd: number; bodyStart: number } | null {
	const first = text.startsWith('\uFEFF') ? 1 : 0;
	let lineEnd = text.indexOf('\n', first);
	if (lineEnd === -1 || !FENCE_LINE.test(text.slice(first, lineEnd))) return null;
	const yamlStart = lineEnd + 1;
	for (let lineStart = yamlStart; lineStart < text.length; lineStart = lineEnd + 1) {
		lineEnd = text.indexOf('\n', lineStart);
		const end = lineEnd === -1 ? text.length : lineEnd;
		if (FENCE_LINE.test(text.slice(lineStart, end))) {
			return { yamlStart, yamlEnd: lineStart, bodyStart: lineEnd === -1 ? text.length : lineEnd + 1 };
		}
		if (lineEnd === -1) break;
	}
	return null;
}

function frontmatterTags(value: unknown): string[] {
	const raw = Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : typeof value === 'string' ? value.split(/[,\s]+/) : [];
	return raw.map((t) => (t.startsWith('#') ? t.slice(1) : t)).filter(isTag);
}

export function scanNote(text: string): NoteSyntax {
	const fm = findFrontmatter(text);
	if (!fm) {
		const body = scanBody(text, 0);
		return { frontmatter: 'none', linksOptOut: false, links: body.links, tags: body.tags };
	}
	const body = scanBody(text.slice(fm.bodyStart), fm.bodyStart);
	const yamlSource = text.slice(fm.yamlStart, fm.yamlEnd);
	const doc = parseDocument(yamlSource);
	if (doc.errors.length > 0) return { frontmatter: 'invalid', linksOptOut: false, links: body.links, tags: body.tags };

	const propLinks: LinkRef[] = [];
	visit(doc, {
		Scalar(key, node) {
			if (key === 'key' || !isScalar(node) || typeof node.value !== 'string' || !node.range) return;
			if (!WHOLE_VALUE_LINK.test(node.value)) return;
			const [from, to] = node.range;
			for (const l of wikiLinks(yamlSource.slice(from, to), fm.yamlStart + from, [])) propLinks.push({ ...l, inProperties: true });
		},
	});
	let data: unknown;
	try {
		data = doc.toJS();
	} catch {
		return { frontmatter: 'invalid', linksOptOut: false, links: body.links, tags: body.tags };
	}
	const props = data !== null && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
	return {
		frontmatter: 'ok',
		linksOptOut: props[OPT_OUT_KEY] === false,
		links: [...propLinks, ...body.links],
		tags: [...frontmatterTags(props.tags), ...body.tags],
	};
}

/** A footer link: `[[raw#sub]]`, `[](raw#sub)` or `[](<raw#sub>)`. Embeds and aliases are never written. */
export function formatLink(l: Pick<LinkRef, 'kind' | 'rawTarget' | 'subpath' | 'angle'>): string {
	if (l.kind === 'wiki') return `[[${l.rawTarget}${l.subpath}]]`;
	const dest = `${l.rawTarget}${l.subpath}`;
	return l.angle ? `[](<${dest}>)` : `[](${dest})`;
}

export function formatTag(tag: string): string {
	return `#${tag}`;
}
