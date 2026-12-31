import { describe, expect, it } from 'vitest';
import { utf8Decode } from '../../../src/core/format/bytes';
import { ensureGitattributes, readGitattributes } from '../../../src/core/txn/gitattributes';
import { memoryStore } from '../../helpers/memory-store';

const text = (s: ReturnType<typeof memoryStore>) => utf8Decode(s.files()['.gitattributes']!);

describe('.gitattributes (design section 12, M5a decisions)', () => {
	it('a missing file is created with the line', async () => {
		const store = memoryStore({ 'a.md': 'x' });
		expect(await readGitattributes(store)).toBe('missing');
		expect(await ensureGitattributes(store)).toBe('ok');
		expect(text(store)).toBe('* -text\n');
	});

	it('the line with CRLF or spaces around it counts', async () => {
		for (const body of ['* -text\r\n', '  * -text  \n', '*.png binary\n* -text\n']) {
			const store = memoryStore({ '.gitattributes': body });
			expect(await ensureGitattributes(store)).toBe('ok');
			expect(text(store)).toBe(body);
		}
	});

	it('a file with rules of its own is never edited', async () => {
		const store = memoryStore({ '.gitattributes': '*.png binary\n' });
		expect(await ensureGitattributes(store)).toBe('other-rules');
		expect(text(store)).toBe('*.png binary\n');
	});

	it('reading writes nothing', async () => {
		const store = memoryStore({});
		await readGitattributes(store);
		expect(store.mutations).toBe(0);
	});
});
