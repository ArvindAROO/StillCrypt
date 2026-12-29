import { describe, expect, it } from 'vitest';
import type { ProgressEvent } from '../../src/core/txn/engine';
import { describeProgress, PER_FILE_COST, progressFraction } from '../../src/plugin/progress';

/** The events the engine emits for these sizes: per phase, one before each file and one closing event. */
function events(sizes: number[]): ProgressEvent[] {
	const bytesTotal = sizes.reduce((a, b) => a + b, 0);
	const out: ProgressEvent[] = [];
	for (const phase of ['stage', 'verify', 'swap'] as const) {
		let bytesDone = 0;
		sizes.forEach((bytes, i) => {
			out.push({ phase, done: i, total: sizes.length, path: `f${i}`, bytes, bytesDone, bytesTotal });
			bytesDone += bytes;
		});
		out.push({ phase, done: sizes.length, total: sizes.length, path: '', bytes: 0, bytesDone, bytesTotal });
	}
	return out;
}

describe('progressFraction (design section 13)', () => {
	// 1000 notes of 1 KB with a 95 MB file in the middle (Review Focus 5).
	const sizes = Array.from({ length: 1001 }, (_, i) => (i === 500 ? 95_000_000 : 1024));
	const seq = events(sizes);
	const fractions = seq.map(progressFraction);

	it('starts at 0, ends at exactly 1 and never goes back', () => {
		expect(fractions[0]).toBe(0);
		expect(fractions[fractions.length - 1]).toBe(1);
		for (let i = 1; i < fractions.length; i++) expect(fractions[i]!).toBeGreaterThanOrEqual(fractions[i - 1]!);
	});

	it('gives the big file its share of the bar, and each small file almost none', () => {
		const big = seq.findIndex((e) => e.phase === 'stage' && e.path === 'f500');
		const step = fractions[big + 1]! - fractions[big]!;
		expect(step).toBeGreaterThan(0.05);
		expect(step).toBeLessThan(0.15);
		for (let i = 1; i < fractions.length; i++) {
			if (i - 1 === big || seq[i - 1]!.path === 'f500') continue;
			expect(fractions[i]! - fractions[i - 1]!).toBeLessThan(0.001);
		}
	});

	it('weighs a rename by the per-file cost only', () => {
		const one = events([10 * PER_FILE_COST]);
		const swapStart = progressFraction(one.find((e) => e.phase === 'swap')!);
		// stage and verify weigh 11 units each, swap 1: swap starts at 22/23.
		expect(swapStart).toBeCloseTo(22 / 23, 10);
	});
});

describe('describeProgress', () => {
	const e = (over: Partial<ProgressEvent>): ProgressEvent => ({ phase: 'stage', done: 500, total: 1001, path: 'big.pdf', bytes: 95e6, bytesDone: 0, bytesTotal: 0, ...over });

	it('names the phase, counts from 1 and shows a large file with its size', () => {
		expect(describeProgress('lock', e({}))).toEqual({ phase: 'Encrypting', count: 'file 501 of 1001', file: 'big.pdf (95 MB)' });
	});

	it('uses Decrypting for unlock, Checking and Replacing for the later phases, and no size for small files', () => {
		expect(describeProgress('unlock', e({ bytes: 999_999, path: 'a.md' }))).toEqual({ phase: 'Decrypting', count: 'file 501 of 1001', file: 'a.md' });
		expect(describeProgress('lock', e({ phase: 'verify' })).phase).toBe('Checking');
		expect(describeProgress('recover', e({ phase: 'swap' })).phase).toBe('Replacing');
	});

	it('says Re-encrypting for a password change', () => {
		expect(describeProgress('passwd', e({})).phase).toBe('Re-encrypting');
	});

	it('has no count or file on the closing event', () => {
		expect(describeProgress('lock', e({ done: 1001, path: '', bytes: 0 }))).toEqual({ phase: 'Encrypting', count: '', file: '' });
	});
});
