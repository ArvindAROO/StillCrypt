import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { defaultConfig, parseConfig, serializeConfig, type VaultConfig } from '../../../src/core/config/config';
import { StillCryptError } from '../../../src/core/errors';
import { utf8Decode, utf8Encode } from '../../../src/core/format/bytes';

const SALT = 'c3RpbGxjcnlwdC1kZW1vIQ==';
const CHECK = 'A'.repeat(43) + '=';

const FULL = `{
  "version": 1,
  "kdf": {
    "salt": "${SALT}",
    "iterations": 600000
  },
  "check": "${CHECK}",
  "scope": {
    "mode": "exclude",
    "patterns": [
      "Public/**"
    ]
  },
  "attachments": false,
  "footer": {
    "links": true,
    "tags": false
  }
}
`;

const parse = (json: unknown) => parseConfig(utf8Encode(typeof json === 'string' ? json : JSON.stringify(json)));
const base = () => JSON.parse(FULL) as Record<string, unknown>;

function rejects(json: unknown, field: string) {
	let err: unknown;
	try {
		parse(json);
	} catch (e) {
		err = e;
	}
	expect(err, field).toBeInstanceOf(StillCryptError);
	expect((err as StillCryptError).code).toBe('BAD_CONFIG');
	expect((err as StillCryptError).message).toContain(field);
}

describe('parseConfig', () => {
	it('a whole-number version above 1 is from a newer StillCrypt, not damaged', () => {
		expect(() => parse({ ...base(), version: 2 })).toThrow(
			expect.objectContaining({ code: 'NEWER_CONFIG', message: expect.stringContaining('newer StillCrypt (version 2)') as unknown }),
		);
	});

	it('a newer version that also adds a setting is still newer, not an unknown setting', () => {
		expect(() => parse({ ...base(), version: 2, newOption: true })).toThrow(expect.objectContaining({ code: 'NEWER_CONFIG' }));
	});

	it('fills in the defaults for a minimal config', () => {
		expect(parse('{"version":1}')).toEqual(defaultConfig());
		expect(defaultConfig()).toEqual({
			version: 1,
			kdf: null,
			check: null,
			scope: { mode: 'exclude', patterns: [] },
			attachments: false,
			footer: { links: true, tags: false },
		});
	});

	it('reads the full form and writes it back byte for byte', () => {
		const c = parse(FULL);
		expect(c.kdf?.iterations).toBe(600000);
		expect(c.check?.length).toBe(32);
		expect(utf8Decode(serializeConfig(c))).toBe(FULL);
		expect(serializeConfig(parseConfig(serializeConfig(c)))).toEqual(serializeConfig(c));
	});

	it('omits kdf and check when they are not set', () => {
		expect(utf8Decode(serializeConfig(defaultConfig()))).not.toContain('kdf');
	});

	it.each<[string, () => unknown, string]>([
		['not JSON', () => '{', 'config'],
		['an array', () => [], 'config'],
		['version 0', () => ({ ...base(), version: 0 }), 'version'],
		['version as a string', () => ({ ...base(), version: '2' }), 'version'],
		['version 1.5', () => ({ ...base(), version: 1.5 }), 'version'],
		['a typo key', () => ({ ...base(), atachments: true }), 'atachments'],
		['an unknown footer key', () => ({ ...base(), footer: { links: true, tags: false, x: 1 } }), 'footer.x'],
		['kdf without check', () => ({ ...base(), check: undefined }), 'check'],
		['check without kdf', () => ({ ...base(), kdf: undefined }), 'kdf'],
		['a 15-byte salt', () => ({ ...base(), kdf: { salt: 'AAAAAAAAAAAAAAAAAAAA', iterations: 600000 } }), 'kdf.salt'],
		['non-canonical base64 salt', () => ({ ...base(), kdf: { salt: 'c3RpbGxjcnlwdC1kZW1vIR==', iterations: 600000 } }), 'kdf.salt'],
		['too few iterations', () => ({ ...base(), kdf: { salt: SALT, iterations: 599999 } }), 'kdf.iterations'],
		['a 31-byte check', () => ({ ...base(), check: 'A'.repeat(40) + 'AA==' }), 'check'],
		['an unknown mode', () => ({ ...base(), scope: { mode: 'only', patterns: [] } }), 'scope.mode'],
		['an absolute pattern', () => ({ ...base(), scope: { mode: 'exclude', patterns: ['/Public/**'] } }), 'scope.patterns'],
		['a parent pattern', () => ({ ...base(), scope: { mode: 'exclude', patterns: ['../x'] } }), 'scope.patterns'],
		['a .. segment', () => ({ ...base(), scope: { mode: 'exclude', patterns: ['a/../b'] } }), 'scope.patterns'],
		['a backslash', () => ({ ...base(), scope: { mode: 'exclude', patterns: ['a\\b'] } }), 'scope.patterns'],
		['an empty pattern', () => ({ ...base(), scope: { mode: 'exclude', patterns: [''] } }), 'scope.patterns'],
		['a negated pattern', () => ({ ...base(), scope: { mode: 'exclude', patterns: ['Public/**', '!Public/secret/**'] } }), 'scope.patterns'],
		['a pattern that can never match', () => ({ ...base(), scope: { mode: 'exclude', patterns: ['a{'] } }), 'scope.patterns'],
		['attachments as a string', () => ({ ...base(), attachments: 'yes' }), 'attachments'],
		['footer.tags as a number', () => ({ ...base(), footer: { links: true, tags: 1 } }), 'footer.tags'],
	])('rejects %s', (_name, make, field) => {
		rejects(make(), field);
	});

	it('survives serialise -> parse -> serialise for any valid config (property)', async () => {
		const pattern = fc.stringMatching(/^[A-Za-z0-9 _*-]{1,8}(\/[A-Za-z0-9 _*-]{1,8}){0,2}$/);
		const config: fc.Arbitrary<VaultConfig> = fc.record({
			version: fc.constant(1 as const),
			kdf: fc.option(fc.record({ salt: fc.uint8Array({ minLength: 16, maxLength: 16 }), iterations: fc.integer({ min: 600_000, max: 10_000_000 }) }), { nil: null }),
			check: fc.constant(null),
			scope: fc.record({ mode: fc.constantFrom('exclude' as const, 'include' as const), patterns: fc.array(pattern, { maxLength: 4 }) }),
			attachments: fc.boolean(),
			footer: fc.record({ links: fc.boolean(), tags: fc.boolean() }),
		}).map((c) => ({ ...c, check: c.kdf ? new Uint8Array(32).fill(7) : null }));
		await fc.assert(
			fc.property(config, (c) => {
				const once = serializeConfig(c);
				return utf8Decode(serializeConfig(parseConfig(once))) === utf8Decode(once);
			}),
		);
	});
});
