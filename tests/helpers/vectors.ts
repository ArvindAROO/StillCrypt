import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deriveVaultKeys, type KdfParams, type VaultKeys } from '../../src/core/crypto/keys';
import { fromBase64Strict } from '../../src/core/format/bytes';

interface RawCase {
	name: string;
	path: string;
	plaintext_b64: string;
	footer: string | null;
	iv_hex: string;
	payload_b64: string;
	file_b64: string;
	/** Present when the case belongs to a different vault (own salt and iterations). */
	kdf?: { salt_b64: string; iterations: number };
}

interface RawReject {
	name: string;
	path: string;
	file_b64: string;
	locked: boolean;
	reason: string;
}

interface RawVectors {
	format: number;
	password: string;
	password_nfd: string;
	kdf: { salt_b64: string; iterations: number };
	root_hex: string;
	check_b64: string;
	cases: RawCase[];
	reject: RawReject[];
}

export interface VectorCase extends RawCase {
	params: KdfParams;
	plaintext: Uint8Array;
	iv: Uint8Array;
	payload: Uint8Array;
	file: Uint8Array;
}

export interface VectorReject extends RawReject {
	file: Uint8Array;
}

export interface Vectors extends Omit<RawVectors, 'kdf' | 'cases' | 'reject'> {
	kdf: RawVectors['kdf'] & { salt: Uint8Array };
	cases: VectorCase[];
	reject: VectorReject[];
}

const hexToBytes = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((x) => parseInt(x, 16)));

/** test-vectors/v1.json, produced by the independent Python reference (reference/python). */
export function loadVectors(): Vectors {
	const raw = JSON.parse(
		readFileSync(fileURLToPath(new URL('../../test-vectors/v1.json', import.meta.url)), 'utf8'),
	) as RawVectors;
	const kdf = (k: { salt_b64: string; iterations: number }): KdfParams => ({
		salt: fromBase64Strict(k.salt_b64),
		iterations: k.iterations,
	});
	return {
		...raw,
		kdf: { ...raw.kdf, salt: fromBase64Strict(raw.kdf.salt_b64) },
		reject: raw.reject.map((r) => ({ ...r, file: fromBase64Strict(r.file_b64) })),
		cases: raw.cases.map((c) => ({
			...c,
			params: kdf(c.kdf ?? raw.kdf),
			plaintext: fromBase64Strict(c.plaintext_b64),
			iv: hexToBytes(c.iv_hex),
			payload: fromBase64Strict(c.payload_b64),
			file: fromBase64Strict(c.file_b64),
		})),
	};
}

const keyCache = new Map<string, Promise<VaultKeys>>();

/** Keys for a case's own KDF params, derived once per distinct params. */
export function keysFor(password: string, params: KdfParams): Promise<VaultKeys> {
	const id = `${params.iterations}:${Array.from(params.salt).join(',')}`;
	let keys = keyCache.get(id);
	if (!keys) {
		keys = deriveVaultKeys(password, params);
		keyCache.set(id, keys);
	}
	return keys;
}
