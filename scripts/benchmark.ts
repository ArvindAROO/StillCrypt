/**
 * Measures locking 5,000 typical notes (SCP-5: target under 60 s on an SSD; measured, not asserted).
 *
 *   npm run benchmark
 *
 * Writes the same vault every run (a fixed seed) into a new temporary folder, locks and unlocks it with the real
 * engine and file store, prints the times, and deletes the folder, even when an operation fails. Exits 1 if one
 * fails; never because of the time.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { arch, cpus, platform, tmpdir } from 'node:os';
import { join } from 'node:path';
import { lockVault } from '../src/core/ops/lock';
import { unlockVault } from '../src/core/ops/unlock';
import { nodeFileStore } from '../src/node/fs-store';
import { nodeHost } from '../src/node/host';

const NOTES = 5000;
const FOLDERS = 50;
const PASSWORD = 'stillcrypt benchmark password';
const WORDS = 'the a note plan idea meeting project draft review list todo done later maybe because which there about'.split(' ');
const TAGS = ['work', 'home', 'reading', 'ideas', 'health', 'travel', 'money', 'people'];

/** A plain LCG (Numerical Recipes constants), so every run writes the same vault. */
let seed = 20270101;
function random(): number {
	seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
	return seed / 2 ** 32;
}
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)]!;

const name = (i: number) => `Note ${String(i).padStart(4, '0')}`;
const path = (i: number) => `Folder ${String(i % FOLDERS).padStart(2, '0')}/${name(i)}.md`;

/** 1 to 6 KiB of text with 3 wikilinks to other notes and 2 tags. */
function note(i: number): string {
	const target = 1024 + Math.floor(random() * 5 * 1024);
	const lines = [`# ${name(i)}`, ''];
	let size = 0;
	while (size < target) {
		const words = Array.from({ length: 8 + Math.floor(random() * 12) }, () => pick(WORDS));
		const line = `${words.join(' ')}.`;
		lines.push(line);
		size += line.length + 1;
	}
	for (let k = 0; k < 3; k++) lines.splice(2 + Math.floor(random() * (lines.length - 2)), 0, `See [[${name(Math.floor(random() * NOTES))}]].`);
	lines.push('', `#${pick(TAGS)} #${pick(TAGS)}`, '');
	return lines.join('\n');
}

const seconds = (ms: number) => (ms / 1000).toFixed(1);

async function main(): Promise<number> {
	const dir = mkdtempSync(join(tmpdir(), 'stillcrypt-bench-'));
	try {
		let bytes = 0;
		for (let f = 0; f < FOLDERS; f++) mkdirSync(join(dir, `Folder ${String(f).padStart(2, '0')}`));
		for (let i = 0; i < NOTES; i++) {
			const text = note(i);
			bytes += Buffer.byteLength(text);
			writeFileSync(join(dir, path(i)), text);
		}
		const ctx = { store: nodeFileStore(dir), host: nodeHost() };
		const ask = () => Promise.resolve(PASSWORD);
		console.log(`StillCrypt benchmark: ${NOTES} notes, ${(bytes / 1e6).toFixed(1)} MB, ${cpus()[0]?.model ?? 'unknown CPU'}, ${platform()} ${arch()}`);
		let t = performance.now();
		await lockVault(ctx, ask);
		console.log(`Lock:   ${seconds(performance.now() - t)} s (target: under 60 s)`);
		t = performance.now();
		await unlockVault(ctx, ask);
		console.log(`Unlock: ${seconds(performance.now() - t)} s`);
		return 0;
	} catch (e) {
		console.error(`Benchmark failed: ${e instanceof Error ? e.message : String(e)}`);
		return 1;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

process.exitCode = await main();
