/**
 * The transaction engine (design section 11): every operation that changes files goes through here.
 * It knows nothing about locking or unlocking; a Change says how to produce and check one file.
 *
 * Steps: pre-check, journal, stage, verify (ATM-2) and re-check originals (ATM-5), COMMITTED
 * (the point of no return), swap, clean up. Any failure before COMMITTED rolls back and leaves
 * every original untouched (ATM-4). One file at a time: only paths, sizes, mtimes and
 * fingerprints are kept across files (memory rule, design section 5).
 */
import type { KdfParams, VaultKeys } from '../crypto/keys';
import { StillCryptError } from '../errors';
import { bufferOf } from '../format/bytes';
import type { FileStat, FileStore } from '../ports';
import { serializeJournal, type Journal, type JournalEntry, type OpKind } from './journal';
import { COMMITTED_PATH, JOURNAL_PATH, STAGING_DIR, stagedPath, TMP_DIR, WORK_DIR, writeAtomic } from './paths';

export interface Change {
	path: string;
	/** Size and mtime the scan saw; null when the change creates the file. */
	expect: { size: number; mtimeMs: number } | null;
	produce(original: Uint8Array | null): Promise<Uint8Array>;
	/** Throws if the staged bytes are wrong. beforeFp is the original's fingerprint (null when created). */
	verify(staged: Uint8Array, beforeFp: Uint8Array | null): Promise<void>;
}

/**
 * Sent before each file of a phase, and once when the phase ends (done === total, path ''). Sizes are as
 * planned (the original's), so the panel can weigh its bar by bytes (design section 13).
 */
export interface ProgressEvent {
	phase: 'stage' | 'verify' | 'swap';
	/** Files finished in this phase. */
	done: number;
	total: number;
	/** The file about to be worked on; '' on the closing event of a phase. */
	path: string;
	/** That file's planned size: the original's, 0 for a file being created. */
	bytes: number;
	/** Planned bytes of the files finished in this phase. */
	bytesDone: number;
	/** Planned bytes of every change. */
	bytesTotal: number;
}

export interface TxnOptions {
	signal?: AbortSignal;
	onProgress?: (e: ProgressEvent) => void;
}

/** Emits one phase's events around `step`, which runs once per file. */
async function phased(
	phase: ProgressEvent['phase'],
	files: ReadonlyArray<{ path: string; bytes: number }>,
	onProgress: TxnOptions['onProgress'],
	step: (i: number) => Promise<void>,
): Promise<void> {
	const total = files.length;
	const bytesTotal = files.reduce((t, f) => t + f.bytes, 0);
	let bytesDone = 0;
	for (let i = 0; i < total; i++) {
		const f = files[i]!;
		onProgress?.({ phase, done: i, total, path: f.path, bytes: f.bytes, bytesDone, bytesTotal });
		await step(i);
		bytesDone += f.bytes;
	}
	onProgress?.({ phase, done: total, total, path: '', bytes: 0, bytesDone, bytesTotal });
}

/** The key the journal's fingerprints are made with, and how to recognise its password again. */
export interface TxnKeys {
	keys: VaultKeys;
	kdf: KdfParams;
	check: Uint8Array;
}

/** HMAC-SHA256(K_fp, bytes) (ATM-7: never an unkeyed hash). */
export async function fingerprint(keys: VaultKeys, bytes: Uint8Array): Promise<Uint8Array> {
	return new Uint8Array(await crypto.subtle.sign('HMAC', keys.fp, bufferOf(bytes)));
}

const sameFp = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The original as planned: still the file the scan saw (or still missing, for a created file). */
export function matches(s: FileStat | null, expect: { size: number; mtimeMs: number } | null): boolean {
	if (expect === null) return s === null;
	return s !== null && s.kind === 'file' && s.size === expect.size && s.mtimeMs === expect.mtimeMs;
}

const changed = (paths: string[]) =>
	new StillCryptError('CHANGED', `changed during the operation, so nothing was changed; try again: ${paths.join(', ')}`, paths);

function withPath(e: unknown, path: string): unknown {
	if (e instanceof StillCryptError) return new StillCryptError(e.code, `${path}: ${e.message}`, e.paths);
	if (e instanceof Error) return Object.assign(new Error(`${path}: ${e.message}`), { cause: e });
	return e;
}

const parentOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

export async function runTransaction(store: FileStore, op: OpKind, fpKeys: TxnKeys, changes: Change[], opts: TxnOptions = {}): Promise<void> {
	const { signal, onProgress } = opts;
	const planned = changes.map((c) => ({ path: c.path, bytes: c.expect?.size ?? 0 }));
	if ((await store.exists(JOURNAL_PATH)) || (await store.exists(STAGING_DIR))) {
		throw new StillCryptError('RECOVERY_NEEDED', 'an earlier operation did not finish; run recovery first');
	}

	// Pre-check: nothing is written if any file moved on since the scan or can't be replaced.
	const stats: Array<FileStat | null> = [];
	const moved: string[] = [];
	const readOnly: string[] = [];
	for (const c of changes) {
		const s = await store.stat(c.path);
		stats.push(s);
		if (!matches(s, c.expect)) moved.push(c.path);
		else if (s && (s.mode & 0o200) === 0) readOnly.push(c.path);
	}
	if (moved.length > 0) throw changed(moved);
	if (readOnly.length > 0) {
		throw new StillCryptError('READ_ONLY', `read-only, so nothing was changed; make them writable and try again: ${readOnly.join(', ')}`, readOnly);
	}

	const journal: Journal = { version: 1, op, kdf: fpKeys.kdf, check: fpKeys.check, entries: [] };
	let committed = false;
	try {
		await writeAtomic(store, JOURNAL_PATH, serializeJournal(journal));

		const entries: JournalEntry[] = [];
		await phased('stage', planned, onProgress, async (i) => {
			const c = changes[i]!;
			if (signal?.aborted) throw new StillCryptError('CANCELLED', 'cancelled; nothing was changed');
			try {
				const original = c.expect === null ? null : await store.read(c.path);
				const fp = original && (await fingerprint(fpKeys.keys, original));
				const next = await c.produce(original);
				await store.write(stagedPath(i), next);
				const s = stats[i];
				if (s) await store.setMode(stagedPath(i), s.mode);
				entries.push({ path: c.path, staged: i, before: c.expect && fp && { ...c.expect, fp } });
			} catch (e) {
				throw withPath(e, c.path);
			}
		});

		const moved: string[] = [];
		await phased('verify', planned, onProgress, async (i) => {
			const c = changes[i]!;
			const before = entries[i]!.before;
			if (signal?.aborted) throw new StillCryptError('CANCELLED', 'cancelled; nothing was changed');
			try {
				await c.verify(await store.read(stagedPath(i)), before?.fp ?? null);
			} catch (e) {
				throw withPath(e, c.path);
			}
			const s = await store.stat(c.path);
			if (!matches(s, c.expect)) moved.push(c.path);
			else if (before && !sameFp(await fingerprint(fpKeys.keys, await store.read(c.path)), before.fp)) moved.push(c.path);
		});
		if (moved.length > 0) throw changed(moved);

		await writeAtomic(store, JOURNAL_PATH, serializeJournal({ ...journal, entries }));
		// Every staged file and the final journal must survive a power loss before COMMITTED can.
		await store.syncDir(STAGING_DIR);
		await store.syncDir(WORK_DIR);
		await store.write(COMMITTED_PATH, new Uint8Array(0));
		await store.syncDir(WORK_DIR);
		committed = true;

		const conflicts = await rollForward(store, { ...journal, entries }, { onProgress });
		if (conflicts.length > 0) {
			throw new StillCryptError(
				'RECOVERY_CONFLICT',
				`changed while being replaced; the operation is half done and needs recovery: ${conflicts.join(', ')}`,
				conflicts,
			);
		}
		await cleanUp(store, entries);
	} catch (e) {
		if (!committed) await rollBack(store).catch(() => undefined);
		throw e;
	}
}

/**
 * Renames every staged file that is still there over its original. Entries already swapped are
 * skipped, so it can run again after a crash. An original that no longer matches the journal is a
 * conflict, unless `resolve` decides it is safe to replace. So is a staged file that is gone while
 * its original still matches the journal: a swapped original carries the staged file's later
 * mtime, so that can only be a staged copy lost (a power loss), never one already swapped.
 * Returns the unresolved conflicts.
 */
export async function rollForward(
	store: FileStore,
	journal: Journal,
	opts: { onProgress?: TxnOptions['onProgress']; resolve?: (e: JournalEntry) => Promise<boolean> } = {},
): Promise<string[]> {
	const conflicts: string[] = [];
	const files = journal.entries.map((e) => ({ path: e.path, bytes: e.before?.size ?? 0 }));
	await phased('swap', files, opts.onProgress, async (i) => {
		const e = journal.entries[i]!;
		const staged = stagedPath(e.staged);
		const ok = matches(await store.stat(e.path), e.before && { size: e.before.size, mtimeMs: e.before.mtimeMs });
		if (await store.exists(staged)) {
			if (ok || (opts.resolve && (await opts.resolve(e)))) await store.rename(staged, e.path);
			else conflicts.push(e.path);
		} else if (ok) conflicts.push(e.path);
	});
	return conflicts;
}

/** Fsync the touched folders, then remove the working files: COMMITTED before the journal. */
export async function cleanUp(store: FileStore, entries: readonly JournalEntry[]): Promise<void> {
	for (const dir of new Set(entries.map((e) => parentOf(e.path)))) await store.syncDir(dir);
	await store.removeDir(STAGING_DIR);
	await store.remove(COMMITTED_PATH);
	await store.remove(JOURNAL_PATH);
	await store.removeDir(TMP_DIR);
}

/** Before COMMITTED: the originals were never touched, so only the working files go. */
export async function rollBack(store: FileStore): Promise<void> {
	await store.removeDir(STAGING_DIR);
	await store.remove(JOURNAL_PATH);
	await store.removeDir(TMP_DIR);
}
