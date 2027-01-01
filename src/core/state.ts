/**
 * Vault state from a scan, not from stored flags (design section 10). The scan reads only the
 * first KDF_PROBE_BYTES of each file and keeps only paths (memory rule, design section 5).
 * File contents never make it throw: anything odd is reported as a problem.
 */
import type { VaultConfig } from './config/config';
import { StillCryptError } from './errors';
import { KDF_PROBE_BYTES, peekKdfParams } from './file-codec';
import { toBase64 } from './format/bytes';
import { isLocked } from './format/container';
import type { FileStore } from './ports';
import { compileScope, isAlwaysExcluded, isAlwaysExcludedDir, type FileKind } from './scope/scope';
import { MAX_ENCRYPT_BYTES } from './constants';
import { JOURNAL_PATH } from './txn/paths';

export type VaultState = 'recovering' | 'locked' | 'unlocked' | 'mixed';

export type ScanProblem =
	| { kind: 'mixed-salts' }
	| { kind: 'config-mismatch' }
	| { kind: 'damaged-header'; path: string }
	/** Couldn't be listed or read; a lock must not go ahead while it isn't known what this holds (ATM-4). */
	| { kind: 'unreadable'; path: string };

export interface KdfGroup {
	/** base64 */
	salt: string;
	iterations: number;
	count: number;
	example: string;
}

export interface ScanResult {
	state: VaultState;
	/** In-scope plaintext: what a lock would encrypt, in walk order. */
	toEncrypt: Array<{ path: string; kind: FileKind; size: number; mtimeMs: number }>;
	/** In-scope plaintext over MAX_ENCRYPT_BYTES: never encrypted, left as it is, shown as a warning. */
	tooLarge: Array<{ path: string; kind: FileKind; size: number }>;
	/** Every locked file, in walk order, whatever the scope says. */
	encrypted: Array<{ path: string; size: number; mtimeMs: number }>;
	/** Locked files the rules no longer cover; they stay locked until the next unlock. */
	encryptedOutOfScope: string[];
	/** In-scope plaintext that isn't Markdown, up to MAX_ENCRYPT_BYTES: what turning attachments on would add (0 when on). */
	attachmentsOff: number;
	/** One per distinct (salt, iterations) among readable headers. */
	kdfGroups: KdfGroup[];
	problems: ScanProblem[];
}

export { JOURNAL_PATH };

/** One line per problem, for messages and the CLI; names paths only. */
export function describeProblem(p: ScanProblem): string {
	switch (p.kind) {
		case 'mixed-salts':
			return 'encrypted files use different salts';
		case 'config-mismatch':
			return 'stillcrypt.json\'s salt or iterations differ from the encrypted files';
		case 'damaged-header':
			return `damaged header: ${p.path}`;
		case 'unreadable':
			return `can't read: ${p.path}`;
	}
}

export async function scanVault(store: FileStore, config: VaultConfig): Promise<ScanResult> {
	const scope = compileScope(config);
	const withAttachments = config.attachments ? null : compileScope({ ...config, attachments: true });
	let attachmentsOff = 0;
	const toEncrypt: ScanResult['toEncrypt'] = [];
	const tooLarge: ScanResult['tooLarge'] = [];
	const encrypted: ScanResult['encrypted'] = [];
	const encryptedOutOfScope: string[] = [];
	const groups = new Map<string, KdfGroup>();
	const fileProblems: ScanProblem[] = [];

	for await (const entry of store.walk(isAlwaysExcludedDir)) {
		const { path, size, mtimeMs } = entry;
		if (isAlwaysExcluded(path)) continue;
		if (entry.unreadable) {
			fileProblems.push({ kind: 'unreadable', path });
			continue;
		}
		let head: Uint8Array;
		try {
			head = await store.readHead(path, KDF_PROBE_BYTES);
		} catch {
			// Gone since the walk listed it (an edit, a Git pull): nothing to report.
			if (!(await store.exists(path).catch(() => true))) continue;
			fileProblems.push({ kind: 'unreadable', path });
			continue;
		}
		const kind = scope.kindOf(path);
		if (!isLocked(path, head)) {
			if (kind && entry.size > MAX_ENCRYPT_BYTES) tooLarge.push({ path, kind, size: entry.size });
			else if (kind) toEncrypt.push({ path, kind, size, mtimeMs });
			else if (withAttachments?.kindOf(path) === 'attachment' && entry.size <= MAX_ENCRYPT_BYTES) attachmentsOff++;
			continue;
		}
		encrypted.push({ path, size, mtimeMs });
		if (!kind) encryptedOutOfScope.push(path);
		try {
			const { salt, iterations } = peekKdfParams(path, head);
			const key = `${toBase64(salt)}:${iterations}`;
			const group = groups.get(key);
			if (group) group.count++;
			else groups.set(key, { salt: toBase64(salt), iterations, count: 1, example: path });
		} catch (e) {
			if (!(e instanceof StillCryptError)) throw e;
			fileProblems.push({ kind: 'damaged-header', path });
		}
	}

	const kdfGroups = [...groups.values()];
	const problems: ScanProblem[] = [];
	if (kdfGroups.length > 1) problems.push({ kind: 'mixed-salts' });
	const kdf = config.kdf;
	if (kdf && kdfGroups.some((g) => g.salt !== toBase64(kdf.salt) || g.iterations !== kdf.iterations)) {
		problems.push({ kind: 'config-mismatch' });
	}
	problems.push(...fileProblems);

	const state: VaultState = (await store.exists(JOURNAL_PATH))
		? 'recovering'
		: encrypted.length === 0
			? 'unlocked'
			: toEncrypt.length === 0
				? 'locked'
				: 'mixed';
	return { state, toEncrypt, tooLarge, encrypted, encryptedOutOfScope, attachmentsOff, kdfGroups, problems };
}
