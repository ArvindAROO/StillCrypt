import { describe, expect, it } from 'vitest';
import { utf8Decode, utf8Encode } from '../../../src/core/format/bytes';
import { parseJournal, serializeJournal, type Journal } from '../../../src/core/txn/journal';

const journal: Journal = {
	version: 1,
	op: 'lock',
	kdf: { salt: utf8Encode('stillcrypt-salt1'), iterations: 600_000 },
	check: new Uint8Array(32).fill(7),
	entries: [
		{ path: 'a.md', staged: 0, before: { size: 3, mtimeMs: 1234.5, fp: new Uint8Array(32).fill(1) } },
		{ path: 'stillcrypt.json', staged: 1, before: null },
	],
};
const mutate = (f: (o: Record<string, unknown>) => void) => {
	const o = JSON.parse(utf8Decode(serializeJournal(journal))) as Record<string, unknown>;
	f(o);
	return utf8Encode(JSON.stringify(o));
};
const entry0 = (o: Record<string, unknown>) => (o.entries as Array<Record<string, unknown>>)[0]!;

describe('journal', () => {
	it('round-trips and serialises deterministically', () => {
		const bytes = serializeJournal(journal);
		expect(parseJournal(bytes)).toEqual(journal);
		expect(serializeJournal(parseJournal(bytes))).toEqual(bytes);
	});

	it.each([
		['not JSON', utf8Encode('{')],
		['an unknown key', mutate((o) => (o.extra = 1))],
		['version 2', mutate((o) => (o.version = 2))],
		['an unknown op', mutate((o) => (o.op = 'x'))],
		['a 31-byte fp', mutate((o) => ((entry0(o).before as Record<string, unknown>).fp = Buffer.alloc(31).toString('base64')))],
		['a negative staged index', mutate((o) => (entry0(o).staged = -1))],
		['a fractional staged index', mutate((o) => (entry0(o).staged = 1.5))],
		['an unknown entry key', mutate((o) => (entry0(o).x = 1))],
		['a short check', mutate((o) => (o.check = Buffer.alloc(31).toString('base64')))],
	])('rejects %s', (_name, bytes) => {
		expect(() => parseJournal(bytes)).toThrow(expect.objectContaining({ code: 'BAD_JOURNAL' }));
	});
});
