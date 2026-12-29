/**
 * The panel's progress bar (design section 13): weighted by bytes plus a fixed cost per file, so one huge
 * file among many small ones neither stalls the bar near the end nor lets the small ones race through 1%.
 * No obsidian import: unit-tested in plain Node.
 */
import type { ProgressEvent } from '../core/txn/engine';
import type { OpName } from './session';

/** Bytes-equivalent cost of opening, syncing and renaming one file. */
export const PER_FILE_COST = 256 * 1024;

const ORDER = ['stage', 'verify', 'swap'] as const;

/** 0..1 over the whole operation. Stage and verify weigh each file's bytes plus PER_FILE_COST; a rename costs no bytes, so swap weighs PER_FILE_COST per file. */
export function progressFraction(e: ProgressEvent): number {
	const heavy = e.bytesTotal + e.total * PER_FILE_COST;
	const weights = { stage: heavy, verify: heavy, swap: e.total * PER_FILE_COST };
	const all = weights.stage + weights.verify + weights.swap;
	if (all === 0) return e.phase === 'swap' && e.done === e.total ? 1 : 0;
	let before = 0;
	for (const p of ORDER) {
		if (p === e.phase) break;
		before += weights[p];
	}
	const within = e.phase === 'swap' ? e.done * PER_FILE_COST : e.bytesDone + e.done * PER_FILE_COST;
	return Math.min(1, (before + within) / all);
}

const PHASES = { verify: 'Checking', swap: 'Replacing' } as const;

export function describeProgress(op: OpName, e: ProgressEvent): { phase: string; count: string; file: string } {
	const stage = op === 'unlock' ? 'Decrypting' : op === 'passwd' ? 'Re-encrypting' : 'Encrypting';
	const phase = e.phase === 'stage' ? stage : PHASES[e.phase];
	if (e.path === '') return { phase, count: '', file: '' };
	const size = e.bytes >= 1_000_000 ? ` (${Math.round(e.bytes / 1_000_000)} MB)` : '';
	return { phase, count: `file ${e.done + 1} of ${e.total}`, file: e.path + size };
}
