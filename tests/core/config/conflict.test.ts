import { describe, expect, it } from 'vitest';
import { defaultConfig, parseConfig, type VaultConfig } from '../../../src/core/config/config';
import { configDifferences, splitConflict } from '../../../src/core/config/conflict';
import { utf8Encode } from '../../../src/core/format/bytes';

const conflicted = [
	'{',
	'  "version": 1,',
	'<<<<<<< HEAD',
	'  "scope": { "mode": "exclude", "patterns": ["Public/**"] },',
	'=======',
	'  "scope": { "mode": "exclude", "patterns": ["Public/**", "Inbox/**"] },',
	'>>>>>>> origin/main',
	'  "attachments": false',
	'}',
	'',
].join('\n');

describe('splitConflict', () => {
	it('splits a file with conflict markers into two configs that parse', () => {
		const sides = splitConflict(conflicted)!;
		expect(parseConfig(utf8Encode(sides.ours)).scope.patterns).toEqual(['Public/**']);
		expect(parseConfig(utf8Encode(sides.theirs)).scope.patterns).toEqual(['Public/**', 'Inbox/**']);
	});

	it('drops the base section of a diff3-style conflict', () => {
		const diff3 = conflicted.replace('=======', '||||||| base\n  "scope": { "mode": "include", "patterns": [] },\n=======');
		const sides = splitConflict(diff3)!;
		expect(sides.ours).not.toContain('include');
		expect(sides.theirs).not.toContain('include');
		expect(parseConfig(utf8Encode(sides.theirs)).scope.patterns).toEqual(['Public/**', 'Inbox/**']);
	});

	it('gives null for text without markers', () => {
		expect(splitConflict('{"version": 1}\n')).toBeNull();
	});
});

describe('configDifferences', () => {
	const base = (over: Partial<VaultConfig> = {}): VaultConfig => ({ ...defaultConfig(), ...over });

	it('names the password when the salt differs', () => {
		const a = base({ kdf: { salt: new Uint8Array(16), iterations: 600_000 }, check: new Uint8Array(32) });
		const b = base({ kdf: { salt: new Uint8Array(16).fill(1), iterations: 600_000 }, check: new Uint8Array(32) });
		expect(configDifferences(a, b)).toEqual(['password']);
	});

	it('names the scope and tags when those differ, in a fixed order', () => {
		const a = base();
		const b = base({ scope: { mode: 'exclude', patterns: ['Public/**'] }, footer: { links: true, tags: true } });
		expect(configDifferences(a, b)).toEqual(['scope', 'tags']);
	});

	it('gives nothing for equal configs', () => {
		expect(configDifferences(base(), base())).toEqual([]);
	});
});
