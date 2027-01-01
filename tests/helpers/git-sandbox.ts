/**
 * Real git in temporary folders, for the runner and the Git operations' tests. Every remote is a bare repository in
 * a local folder, never a URL. The machine's own git settings are switched off, so a URL rewrite, a credential helper
 * or commit signing in someone's ~/.gitconfig can't take part. Call `cleanTemps()` in an afterEach.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeGitRunner, type GitRunnerOptions } from '../../src/node/git-runner';

const temps: string[] = [];

export function cleanTemps(): void {
	for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
}

export function temp(): string {
	const t = mkdtempSync(join(tmpdir(), 'stillcrypt-git-'));
	temps.push(t);
	return t;
}

const emptyConfig = (() => {
	const dir = mkdtempSync(join(tmpdir(), 'stillcrypt-gitcfg-'));
	const file = join(dir, 'empty');
	writeFileSync(file, '');
	return file;
})();
export const isolation = { GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1' };

export function git(cwd: string, ...args: string[]): string {
	return execFileSync('git', args, { cwd, env: { ...process.env, ...isolation }, encoding: 'utf8' });
}

/** Like git(), but a failure is returned instead of thrown (a merge conflict is often the point). */
export function gitTry(cwd: string, ...args: string[]): boolean {
	try {
		execFileSync('git', args, { cwd, env: { ...process.env, ...isolation }, stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
}

function identity(root: string): void {
	git(root, 'config', 'user.name', 'Test');
	git(root, 'config', 'user.email', 'test@example.invalid');
	git(root, 'config', 'commit.gpgsign', 'false');
}

/** A repository at `root`, with a local identity and no signing. */
export function repo(root = temp()): string {
	git(root, 'init', '-q', '-b', 'main');
	identity(root);
	return root;
}

/** A bare repository in a temporary folder, standing in for a remote. */
export function bareRemote(): string {
	const remote = temp();
	git(remote, 'init', '-q', '--bare', '-b', 'main');
	return remote;
}

/** A clone of a local remote, with a local identity. */
export function clone(remote: string): string {
	const root = temp();
	git(root, 'clone', '-q', remote, '.');
	identity(root);
	return root;
}

export function put(root: string, path: string, text: string | Uint8Array): void {
	const full = join(root, ...path.split('/'));
	mkdirSync(join(full, '..'), { recursive: true });
	writeFileSync(full, text);
}

export function read(root: string, path: string): Buffer {
	return readFileSync(join(root, ...path.split('/')));
}

export function commitAll(root: string, message = 'c'): void {
	git(root, 'add', '-A');
	git(root, 'commit', '-q', '-m', message);
}

export const runner = (vault: string, env: Record<string, string> = {}, opts: Omit<GitRunnerOptions, 'env'> = {}) =>
	nodeGitRunner(vault, { ...opts, env: { ...isolation, ...env } });

export const text = (b: Uint8Array | null | undefined) => (b ? new TextDecoder().decode(b) : b);

/** A hook script; git for Windows runs it through its own sh. */
export function hook(root: string, name: string, body: string): void {
	const file = join(root, '.git', 'hooks', name);
	writeFileSync(file, `#!/bin/sh\n${body}\n`);
	chmodSync(file, 0o755);
}
