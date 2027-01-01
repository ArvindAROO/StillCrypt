import { describe, expect, it } from 'vitest';
import { utf8Decode } from '../../../src/core/format/bytes';
import { ensureGitattributes, GITATTRIBUTES_LINES, readGitattributes } from '../../../src/core/txn/gitattributes';
import { memoryStore } from '../../helpers/memory-store';

const text = (s: ReturnType<typeof memoryStore>) => utf8Decode(s.files()['.gitattributes']!);
const both = { state: 'ok', missing: [] };

describe('.gitattributes (design section 12, M5a and M5b decisions)', () => {
	it('has the two lines', () => {
		expect(GITATTRIBUTES_LINES).toEqual(['* -text', 'stillcrypt.json -merge']);
	});

	it('a missing file is created with both lines', async () => {
		const store = memoryStore({ 'a.md': 'x' });
		expect(await readGitattributes(store)).toEqual({ state: 'missing', missing: ['* -text', 'stillcrypt.json -merge'] });
		expect(await ensureGitattributes(store)).toEqual(both);
		expect(text(store)).toBe('* -text\nstillcrypt.json -merge\n');
	});

	it("an M5a vault's file gets the new line, in its own line endings", async () => {
		for (const [body, after] of [
			['* -text\n', '* -text\nstillcrypt.json -merge\n'],
			['* -text\r\n', '* -text\r\nstillcrypt.json -merge\r\n'],
			['* -text', '* -text\nstillcrypt.json -merge\n'],
			['  * -text  \n\n', '  * -text  \n\nstillcrypt.json -merge\n'],
			['stillcrypt.json -merge\n', 'stillcrypt.json -merge\n* -text\n'],
		]) {
			const store = memoryStore({ '.gitattributes': body! });
			expect(await readGitattributes(store)).toMatchObject({ state: 'ok' });
			expect(await ensureGitattributes(store)).toEqual(both);
			expect(text(store)).toBe(after);
		}
	});

	it('a file with both lines and other rules is ok and unchanged', async () => {
		const body = '*.png binary\r\n* -text\r\nstillcrypt.json -merge\r\n';
		const store = memoryStore({ '.gitattributes': body });
		expect(await ensureGitattributes(store)).toEqual(both);
		expect(text(store)).toBe(body);
		expect(store.mutations).toBe(0);
	});

	it('a file with rules of its own is never edited, and says which lines it lacks', async () => {
		for (const [body, missing] of [
			['*.png binary\n', ['* -text', 'stillcrypt.json -merge']],
			['*.png binary\n* -text\n', ['stillcrypt.json -merge']],
		] as const) {
			const store = memoryStore({ '.gitattributes': body });
			expect(await ensureGitattributes(store)).toEqual({ state: 'other-rules', missing });
			expect(text(store)).toBe(body);
			expect(store.mutations).toBe(0);
		}
	});

	it('reading writes nothing', async () => {
		const store = memoryStore({ '.gitattributes': '* -text\n' });
		await readGitattributes(store);
		expect(store.mutations).toBe(0);
	});
});
