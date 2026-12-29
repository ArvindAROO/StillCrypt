/**
 * `stillcrypt.json` (design section 9): the committed vault config that holds every setting
 * that affects file bytes, so every machine behaves the same.
 *
 * Parsing is strict (unknown keys are errors, so a typo can't be silently ignored)
 * and serialising is deterministic, so the file never churns in Git.
 */
import { CHECK_LENGTH } from '../constants';
import { validateKdfParams, type KdfParams } from '../crypto/keys';
import { StillCryptError } from '../errors';
import type { FooterOptions } from '../footer/footer';
import { fromBase64Strict, toBase64, utf8Decode, utf8Encode } from '../format/bytes';
import type { FileStore } from '../ports';
import { isUsableGlob } from '../scope/glob';

export const CONFIG_PATH = 'stillcrypt.json';

export interface ScopeConfig {
	mode: 'exclude' | 'include';
	patterns: string[];
}

export interface VaultConfig {
	version: 1;
	kdf: KdfParams | null;
	/** HMAC-SHA256(K_check, "stillcrypt-check"), 32 bytes (FORMAT.md section 12). */
	check: Uint8Array | null;
	scope: ScopeConfig;
	attachments: boolean;
	footer: FooterOptions;
}

export function defaultConfig(): VaultConfig {
	return {
		version: 1,
		kdf: null,
		check: null,
		scope: { mode: 'exclude', patterns: [] },
		attachments: false,
		footer: { links: true, tags: false },
	};
}

type Json = Record<string, unknown>;

const bad = (field: string, why: string): StillCryptError => new StillCryptError('BAD_CONFIG', `${field}: ${why}`);

function object(v: unknown, field: string, allowed: readonly string[]): Json {
	if (v === null || typeof v !== 'object' || Array.isArray(v)) throw bad(field, 'must be an object');
	const o = v as Json;
	for (const key of Object.keys(o)) {
		if (!allowed.includes(key)) throw bad(field === 'config' ? key : `${field}.${key}`, 'unknown setting');
	}
	return o;
}

function boolean(v: unknown, field: string, fallback: boolean): boolean {
	if (v === undefined) return fallback;
	if (typeof v !== 'boolean') throw bad(field, 'must be true or false');
	return v;
}

function base64(v: unknown, field: string, length: number): Uint8Array {
	if (typeof v !== 'string') throw bad(field, 'must be a base64 string');
	let bytes: Uint8Array;
	try {
		bytes = fromBase64Strict(v);
	} catch {
		throw bad(field, 'must be canonical base64');
	}
	if (bytes.length !== length) throw bad(field, `must be ${length} bytes`);
	return bytes;
}

export function isValidPattern(p: unknown): p is string {
	return typeof p === 'string' && p !== '' && !p.startsWith('/') && !p.includes('\\') && !p.split('/').includes('..') && isUsableGlob(p);
}

function scope(v: unknown): ScopeConfig {
	if (v === undefined) return defaultConfig().scope;
	const o = object(v, 'scope', ['mode', 'patterns']);
	const mode = o.mode ?? 'exclude';
	if (mode !== 'exclude' && mode !== 'include') throw bad('scope.mode', 'must be "exclude" or "include"');
	const patterns = o.patterns ?? [];
	if (!Array.isArray(patterns)) throw bad('scope.patterns', 'must be a list of globs');
	for (const p of patterns) {
		if (!isValidPattern(p)) throw bad('scope.patterns', 'each glob must be non-empty, relative to the vault, without "\\" or "..", not start with "!" (use include mode instead), and be a valid glob');
	}
	return { mode, patterns: [...(patterns as string[])] };
}

function kdf(v: unknown): KdfParams {
	const o = object(v, 'kdf', ['salt', 'iterations']);
	const salt = base64(o.salt, 'kdf.salt', 16);
	const iterations = o.iterations;
	if (typeof iterations !== 'number') throw bad('kdf.iterations', 'must be a number');
	try {
		validateKdfParams({ salt, iterations });
	} catch {
		throw bad('kdf.iterations', 'must be a whole number from 600000 to 10000000');
	}
	return { salt, iterations };
}

export function parseConfig(bytes: Uint8Array): VaultConfig {
	let json: unknown;
	try {
		json = JSON.parse(utf8Decode(bytes));
	} catch {
		throw bad('config', 'not valid JSON');
	}
	// The version first: a newer StillCrypt's file usually adds settings this one doesn't know.
	const version = json !== null && typeof json === 'object' && !Array.isArray(json) ? (json as Json).version : undefined;
	if (typeof version === 'number' && Number.isInteger(version) && version > 1) {
		throw new StillCryptError('NEWER_CONFIG', `stillcrypt.json was written by a newer StillCrypt (version ${version})`);
	}
	const o = object(json, 'config', ['version', 'kdf', 'check', 'scope', 'attachments', 'footer']);
	if (o.version !== 1) throw bad('version', 'must be 1');
	if ((o.kdf === undefined) !== (o.check === undefined)) throw bad(o.kdf === undefined ? 'kdf' : 'check', 'kdf and check must be set together');
	const footer = o.footer === undefined ? undefined : object(o.footer, 'footer', ['links', 'tags']);
	const defaults = defaultConfig();
	return {
		version: 1,
		kdf: o.kdf === undefined ? null : kdf(o.kdf),
		check: o.check === undefined ? null : base64(o.check, 'check', CHECK_LENGTH),
		scope: scope(o.scope),
		attachments: boolean(o.attachments, 'attachments', defaults.attachments),
		footer: {
			links: boolean(footer?.links, 'footer.links', defaults.footer.links),
			tags: boolean(footer?.tags, 'footer.tags', defaults.footer.tags),
		},
	};
}

/** Fixed key order, 2-space indent, trailing LF: the same config always gives the same bytes. */
export function serializeConfig(c: VaultConfig): Uint8Array {
	const o: Json = { version: c.version };
	if (c.kdf && c.check) {
		o.kdf = { salt: toBase64(c.kdf.salt), iterations: c.kdf.iterations };
		o.check = toBase64(c.check);
	}
	o.scope = { mode: c.scope.mode, patterns: [...c.scope.patterns] };
	o.attachments = c.attachments;
	o.footer = { links: c.footer.links, tags: c.footer.tags };
	return utf8Encode(JSON.stringify(o, null, 2) + '\n');
}

/** The vault's config, or the defaults when it has none. Throws BAD_CONFIG as parseConfig does. */
export async function readConfig(store: FileStore): Promise<{ config: VaultConfig; present: boolean }> {
	if (!(await store.exists(CONFIG_PATH))) return { config: defaultConfig(), present: false };
	return { config: parseConfig(await store.read(CONFIG_PATH)), present: true };
}
