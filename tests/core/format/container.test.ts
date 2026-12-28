import { describe, expect, it } from 'vitest';
import { StillCryptError } from '../../../src/core/errors';
import { utf8Decode, utf8Encode } from '../../../src/core/format/bytes';
import {
	buildAttachmentContainer,
	buildMarkdownContainer,
	containerKindFor,
	isLocked,
	parseAttachmentContainer,
	parseMarkdownContainer,
} from '../../../src/core/format/container';
import { loadVectors } from '../../helpers/vectors';

const v = loadVectors();
const md = v.cases.filter((c) => c.path.endsWith('.md'));
const att = v.cases.filter((c) => !c.path.endsWith('.md'));

describe('container kinds', () => {
	it('chooses Markdown for .md only, case-insensitively', () => {
		expect(containerKindFor('Notes/a.md')).toBe('markdown');
		expect(containerKindFor('Notes/A.MD')).toBe('markdown');
		expect(containerKindFor('img/a.png')).toBe('attachment');
		expect(containerKindFor('a.canvas')).toBe('attachment');
		expect(containerKindFor('md')).toBe('attachment');
	});

	it('isLocked recognises only the exact magic', () => {
		expect(isLocked('a.md', utf8Encode('```stillcrypt-v1\nAAAA\n```\n'))).toBe(true);
		expect(isLocked('a.md', utf8Encode('```stillcrypt-v1\r\nAAAA\r\n```\r\n'))).toBe(true);
		expect(isLocked('a.md', utf8Encode('# heading\n```stillcrypt-v1\n'))).toBe(false);
		expect(isLocked('a.md', utf8Encode('```stillcrypt-v10\n'))).toBe(true);
		expect(isLocked('a.md', utf8Encode('```stillcrypt-v2\r\n'))).toBe(true);
		expect(isLocked('a.md', utf8Encode('```stillcrypt-vx\n'))).toBe(false);
		expect(isLocked('a.md', utf8Encode('```stillcrypt-v1 \n'))).toBe(false);
		expect(isLocked('a.png', utf8Encode('stillcrypt-v3\n'))).toBe(true);
		expect(isLocked('a.md', new Uint8Array(0))).toBe(false);
		expect(isLocked('a.png', utf8Encode('stillcrypt-v1\n'))).toBe(true);
		expect(isLocked('a.png', utf8Encode('stillcrypt-v1\r\n'))).toBe(true);
		expect(isLocked('a.png', new Uint8Array([0x89, 0x50]))).toBe(false);
	});
});

describe('Markdown container (FORMAT.md section 9)', () => {
	it.each(md)('builds $name byte-identical to the reference', (c) => {
		expect(buildMarkdownContainer(c.payload, c.footer)).toEqual(c.file);
	});

	it.each(md)('parses $name', (c) => {
		expect(parseMarkdownContainer(c.file)).toEqual({ payload: c.payload, footer: c.footer });
	});

	it.each(md)('survives CRLF conversion of $name', (c) => {
		const crlf = utf8Encode(utf8Decode(c.file).replace(/\n/g, '\r\n'));
		expect(parseMarkdownContainer(crlf)).toEqual({ payload: c.payload, footer: c.footer });
	});

	it('refuses an empty or multi-line footer when building', () => {
		const p = md[0]!.payload;
		for (const bad of ['', 'a\nb', 'a\rb']) {
			expect(() => buildMarkdownContainer(p, bad)).toThrow(expect.objectContaining({ code: 'BAD_CONTAINER' }));
		}
	});

	describe('damaged containers are rejected cleanly', () => {
		const good = utf8Decode(md.find((c) => c.name === 'md-with-footer')!.file);
		const long = utf8Decode(md.find((c) => c.name === 'md-long')!.file);
		const damaged: Record<string, string> = {
			'missing closing fence': good.replace('```\n%%', '%%'),
			'truncated base64': good.slice(0, 60),
			'blank line inside block': good.replace('\n', '\n\n'),
			'text after footer': good + 'extra\n',
			'text after block': utf8Decode(md[1]!.file) + 'x\n',
			'wrong fence tag': good.replace('stillcrypt-v1', 'stillcrypt-v9'),
			'footer marker without footer line': good.replace(/%%stillcrypt-links%%\n.*\n$/, '%%stillcrypt-links%%\n'),
			'footer without final newline': good.slice(0, -1),
			'second footer line': good + 'more\n',
			'short line in the middle': long.replace(/\n(.{76})\n/, '\n$1\nAAAA\n'),
			'trailing space on a line': long.replace(/\n(.{76})\n/, '\n$1 \n'),
			// md-empty's base64 ends 'd9M='; 'N' sets the unused low bits, so it decodes but is not canonical.
			'non-canonical base64': utf8Decode(md[0]!.file).replace('d9M=\n', 'd9N=\n'),
			'leading BOM': '\uFEFF' + good,
			'empty block': '```stillcrypt-v1\n```\n',
		};
		it.each(Object.entries(damaged))('%s', (_, text) => {
			expect(text).not.toBe(good);
			expect(() => parseMarkdownContainer(utf8Encode(text))).toThrow(StillCryptError);
		});

		it('a future container version is UNSUPPORTED_VERSION, not damage', () => {
			expect(() => parseMarkdownContainer(utf8Encode(good.replace('stillcrypt-v1', 'stillcrypt-v2')))).toThrow(
				expect.objectContaining({ code: 'UNSUPPORTED_VERSION' }),
			);
			expect(() => parseAttachmentContainer(utf8Encode('stillcrypt-v3\nxyz'))).toThrow(
				expect.objectContaining({ code: 'UNSUPPORTED_VERSION' }),
			);
		});

		it('invalid UTF-8 in the container', () => {
			const bytes = new Uint8Array([...md[1]!.file, 0xff]);
			expect(() => parseMarkdownContainer(bytes)).toThrow(expect.objectContaining({ code: 'BAD_CONTAINER' }));
		});
	});
});

describe('attachment container (FORMAT.md section 10)', () => {
	it.each(att)('builds and parses $name', (c) => {
		expect(buildAttachmentContainer(c.payload)).toEqual(c.file);
		expect(parseAttachmentContainer(c.file)).toEqual(c.payload);
	});

	it('accepts a CRLF magic line and rejects a missing one', () => {
		const p = att[0]!.payload;
		expect(parseAttachmentContainer(new Uint8Array([...utf8Encode('stillcrypt-v1\r\n'), ...p]))).toEqual(p);
		expect(() => parseAttachmentContainer(p)).toThrow(expect.objectContaining({ code: 'BAD_CONTAINER' }));
	});
});
