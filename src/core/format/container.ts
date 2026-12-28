import { ATTACHMENT_MAGIC, BASE64_LINE_LENGTH, FOOTER_MARKER, MD_CLOSE, MD_OPEN } from '../constants';
import { StillCryptError } from '../errors';
import { concatBytes, fromBase64Strict, toBase64, utf8Decode, utf8Encode, wrapBase64 } from './bytes';

export type ContainerKind = 'markdown' | 'attachment';

const ATT_MAGIC_BYTES = utf8Encode(ATTACHMENT_MAGIC);
const FENCE = MD_CLOSE.slice(0, -1);

/**
 * Any container version counts as locked (FORMAT.md section 9.1), so a file from a newer StillCrypt is
 * never mistaken for plaintext. Only version 1 can be read.
 */
const MD_ANY_VERSION = /^```stillcrypt-v([0-9]+)\r?\n/;
const ATT_ANY_VERSION = /^stillcrypt-v([0-9]+)\r?\n/;
/** Longer than any magic line we recognise; prefix checks look at no more than this. */
const MAGIC_PREFIX_BYTES = 32;

const bad = (message: string) => new StillCryptError('BAD_CONTAINER', message);
const unsupported = () => new StillCryptError('UNSUPPORTED_VERSION', 'unsupported container version');

/** Bytes as Latin-1 characters: safe on arbitrary bytes, exact for the ASCII magic lines. */
function asciiPrefix(file: Uint8Array, n: number): string {
	return String.fromCharCode(...file.subarray(0, n));
}

export function containerKindFor(path: string): ContainerKind {
	return /\.md$/i.test(path) ? 'markdown' : 'attachment';
}

/** Checks only the magic prefix of any version (LF or CRLF); true does not mean the file is intact or readable. */
export function isLocked(path: string, file: Uint8Array): boolean {
	const pattern = containerKindFor(path) === 'markdown' ? MD_ANY_VERSION : ATT_ANY_VERSION;
	return pattern.test(asciiPrefix(file, MAGIC_PREFIX_BYTES));
}

/** Throws UNSUPPORTED_VERSION for a newer container, BAD_CONTAINER for no magic; returns the magic's length. */
function matchMagic(pattern: RegExp, text: string, missing: string): number {
	const m = pattern.exec(text);
	if (!m) throw bad(missing);
	if (m[1] !== '1') throw unsupported();
	return m[0].length;
}

function assertFooterLine(footer: string): void {
	if (footer === '' || /[\r\n]/.test(footer)) throw bad('footer must be one non-empty line');
}

export function buildMarkdownContainer(payload: Uint8Array, footer: string | null): Uint8Array {
	let text = MD_OPEN + wrapBase64(toBase64(payload)).map((l) => l + '\n').join('') + MD_CLOSE;
	if (footer !== null) {
		assertFooterLine(footer);
		text += `${FOOTER_MARKER}\n${footer}\n`;
	}
	return utf8Encode(text);
}

/** Exact grammar of FORMAT.md section 9, after CRLF->LF; anything else is BAD_CONTAINER or BAD_BASE64. */
export function parseMarkdownContainer(file: Uint8Array): { payload: Uint8Array; footer: string | null } {
	let text: string;
	try {
		text = utf8Decode(file);
	} catch {
		throw bad('container is not valid UTF-8');
	}
	if (text.includes('\r')) text = text.replace(/\r\n/g, '\n');
	matchMagic(MD_ANY_VERSION, text, 'missing stillcrypt-v1 fence');
	const lines = text.slice(MD_OPEN.length).split('\n');
	if (lines.pop() !== '') throw bad('file must end with a line feed');

	const close = lines.indexOf(FENCE);
	if (close < 1) throw bad('missing encrypted block or closing fence');
	const body = lines.slice(0, close);
	body.forEach((line, i) => {
		const ok = i < body.length - 1 ? line.length === BASE64_LINE_LENGTH : line.length >= 1 && line.length <= BASE64_LINE_LENGTH;
		if (!ok) throw bad('base64 lines must be 76 characters, the last 1 to 76');
	});
	const payload = fromBase64Strict(body.join(''));

	const rest = lines.slice(close + 1);
	if (rest.length === 0) return { payload, footer: null };
	if (rest.length !== 2 || rest[0] !== FOOTER_MARKER) throw bad('unexpected text after the encrypted block');
	const footer = rest[1]!;
	assertFooterLine(footer);
	return { payload, footer };
}

/** Parts are joined in one allocation: attachments can be large. */
export function buildAttachmentContainer(...payloadParts: Uint8Array[]): Uint8Array {
	return concatBytes(ATT_MAGIC_BYTES, ...payloadParts);
}

/** Returns a view into `file` (no copy). */
export function parseAttachmentContainer(file: Uint8Array): Uint8Array {
	return file.subarray(matchMagic(ATT_ANY_VERSION, asciiPrefix(file, MAGIC_PREFIX_BYTES), 'missing stillcrypt-v1 magic'));
}

/**
 * The payload's first bytes from the start of a locked file, enough for its header: the first
 * base64 line of a Markdown container, or the bytes after an attachment's magic line.
 */
export function payloadHead(path: string, head: Uint8Array): Uint8Array {
	if (containerKindFor(path) === 'attachment') return parseAttachmentContainer(head);
	// The magic line plus one 76-character line fits well within 160 bytes; never look further.
	let text = asciiPrefix(head, Math.min(head.length, 160));
	if (text.includes('\r')) text = text.replace(/\r\n/g, '\n');
	const start = matchMagic(MD_ANY_VERSION, text, 'missing stillcrypt-v1 fence');
	const end = text.indexOf('\n', start);
	if (end < 0) throw bad('the first base64 line is incomplete');
	const line = text.slice(start, end);
	if (line.length < 1 || line.length > BASE64_LINE_LENGTH) throw bad('base64 lines must be 76 characters, the last 1 to 76');
	return fromBase64Strict(line);
}
