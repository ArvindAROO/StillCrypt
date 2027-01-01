/**
 * Two devices sharing one vault through a bare remote in a temporary folder (never a URL), for the Pull,
 * Discard and Restore tests on real git and the real file store. The seed vault is locked and pushed once per
 * test file and copied for each test, so a test pays for no key derivation it doesn't make itself.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { utf8Encode } from '../../src/core/format/bytes';
import { commitVault } from '../../src/core/ops/commit';
import { lockVault } from '../../src/core/ops/lock';
import type { OpContext } from '../../src/core/ops/prepare';
import { nodeFileStore } from '../../src/node/fs-store';
import { clone, git, put, runner, temp } from './git-sandbox';
import { ask, host, PASSWORD } from './ops';

export const NOTES: Record<string, string> = {
	'Home.md': '# Home\n\nWelcome. See [[Project X]].\n',
	'Project X.md': '# Project X\n\nThe plan.\n',
	'Daily/2026-12-26.md': '# Boxing day\n\nQuiet.\n',
	'Ideas.md': '# Ideas\n\nMore later.\n',
};

/** The folder of the vault inside each device's repository: '' for the root, or a subfolder. */
export interface DeviceOptions {
	sub?: string;
	/** Files outside the vault folder, committed with the seed (only with `sub`). */
	outside?: Record<string, string>;
}

const seeds = new Map<string, string>();
const seedDirs: string[] = [];

export function cleanSeeds(): void {
	for (const d of seedDirs.splice(0)) rmSync(d, { recursive: true, force: true });
	seeds.clear();
}

async function seedRemote(opts: DeviceOptions): Promise<string> {
	const key = JSON.stringify(opts);
	const known = seeds.get(key);
	if (known) return known;
	const dir = mkdtempSync(join(tmpdir(), 'stillcrypt-seed-'));
	seedDirs.push(dir);
	const remote = join(dir, 'remote.git');
	const work = join(dir, 'work');
	git(dir, 'init', '-q', '--bare', '-b', 'main', remote);
	git(dir, 'init', '-q', '-b', 'main', work);
	for (const [k, v] of [['user.name', 'Test'], ['user.email', 'test@example.invalid'], ['commit.gpgsign', 'false']]) git(work, 'config', k!, v!);
	git(work, 'remote', 'add', 'origin', remote);
	const vault = opts.sub ? join(work, opts.sub) : work;
	for (const [p, t] of Object.entries(opts.outside ?? {})) put(work, p, t);
	for (const [p, t] of Object.entries(NOTES)) put(vault, p, t);
	const c = device(vault);
	await lockVault(c, ask(PASSWORD));
	await commitVault(c, runner(vault));
	if (opts.outside) {
		git(work, 'add', '-A');
		git(work, 'commit', '-q', '-m', 'outside');
	}
	await runner(vault).push();
	seeds.set(key, remote);
	return remote;
}

export interface Devices {
	remote: string;
	/** Repository folders of the two devices. */
	repoA: string;
	repoB: string;
	/** Their vault folders (the repository folder, or the subfolder in it). */
	a: string;
	b: string;
}

/** A fresh remote copied from the seed, and two clones of it: device A and device B, both locked. */
export async function twoDevices(opts: DeviceOptions = {}): Promise<Devices> {
	const seed = await seedRemote(opts);
	const remote = join(temp(), 'remote.git');
	cpSync(seed, remote, { recursive: true });
	const repoA = clone(remote);
	const repoB = clone(remote);
	const at = (r: string) => (opts.sub ? join(r, opts.sub) : r);
	return { remote, repoA, repoB, a: at(repoA), b: at(repoB) };
}

/** An operation context on a vault folder, with the node store. */
export const device = (vault: string): OpContext => ({ store: nodeFileStore(vault), host });

/** Copies one locked file's bytes over another path: a valid locked note with other content (paths aren't bound). */
export function copyCipher(vault: string, from: string, to: string): void {
	put(vault, to, readFileSync(join(vault, ...from.split('/'))));
}

export function commitIn(repoDir: string, message = 'c'): void {
	git(repoDir, 'add', '-A');
	git(repoDir, 'commit', '-q', '-m', message);
}

export function pushFrom(repoDir: string): void {
	git(repoDir, 'push', '-q');
}

/** Rewrites stillcrypt.json through a function of its JSON. */
export function editConfig(vault: string, f: (json: Record<string, unknown>) => void): void {
	const file = join(vault, 'stillcrypt.json');
	const json = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
	f(json);
	writeFileSync(file, utf8Encode(`${JSON.stringify(json, null, 2)}\n`));
}

