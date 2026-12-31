/**
 * A GitRunner over the memory store, for core and session tests. The "repository" is the vault itself: HEAD
 * is a snapshot of files, addAll copies the vault (minus .stillcrypt/ and ignored paths) into the index, and
 * staged() compares the index with HEAD. Every call is logged in `calls`.
 */
import type { GitChange, GitRepo, GitRunner } from '../../src/core/ports';
import type { MemoryStore } from './memory-store';

interface Entry {
	bytes: Uint8Array;
	size: number;
}

export interface FakeGitOptions {
	installed?: boolean;
	repo?: GitRepo | null;
	/** Paths (or folder prefixes ending in '/') Git ignores; .stillcrypt/ always is. */
	ignored?: string[];
	beforeSetup?: number;
	/** commitsBeforeSetup() rejects with this (a log walk that timed out). */
	historyError?: string;
	/** Runs inside addAll, before the index is taken: a user creating a note at that moment. */
	onAdd?: () => void | Promise<void>;
	/** commit() and push() reject with this, as git's message. */
	commitError?: string;
	pushError?: string;
}

export type FakeGit = GitRunner & {
	calls: string[];
	commits: Array<{ subject: string; body: string }>;
	repoState: GitRepo | null;
	/** Makes HEAD equal to the vault now: everything committed. */
	commitAll(): void;
};

export const defaultRepo = (over: Partial<GitRepo> = {}): GitRepo => ({
	branch: 'main',
	operation: false,
	remotes: ['origin'],
	upstream: 'origin/main',
	ahead: 0,
	...over,
});

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

function diff(from: Map<string, Entry>, to: Map<string, Entry>): GitChange[] {
	const out: GitChange[] = [];
	for (const [path, e] of [...to].sort(([a], [b]) => (a < b ? -1 : 1))) {
		const old = from.get(path);
		if (!old) out.push({ code: 'A', path });
		else if (!same(old.bytes, e.bytes)) out.push({ code: 'M', path });
	}
	for (const path of [...from.keys()].sort()) if (!to.has(path)) out.push({ code: 'D', path });
	return out;
}

export function fakeGit(store: MemoryStore, opts: FakeGitOptions = {}): FakeGit {
	const ignored = ['.stillcrypt/', ...(opts.ignored ?? [])];
	const isIgnored = (p: string) => ignored.some((i) => (i.endsWith('/') ? p.startsWith(i) : p === i));
	let head = new Map<string, Entry>();
	let index: Map<string, Entry> | null = null;
	const calls: string[] = [];
	const commits: Array<{ subject: string; body: string }> = [];

	async function snapshot(): Promise<Map<string, Entry>> {
		const out = new Map<string, Entry>();
		for (const [path, bytes] of Object.entries(store.files())) {
			if (isIgnored(path)) continue;
			out.set(path, { bytes, size: (await store.stat(path))?.size ?? bytes.length });
		}
		return out;
	}

	const fake: FakeGit = {
		calls,
		commits,
		repoState: opts.repo === undefined ? defaultRepo() : opts.repo,
		commitAll() {
			head = new Map(Object.entries(store.files()).filter(([p]) => !isIgnored(p)).map(([p, b]) => [p, { bytes: b, size: b.length }]));
			index = null;
		},
		installed: () => {
			calls.push('installed');
			return Promise.resolve(opts.installed ?? true);
		},
		repo: () => {
			calls.push('repo');
			return Promise.resolve(fake.repoState && { ...fake.repoState });
		},
		async changes() {
			calls.push('changes');
			return diff(head, await snapshot());
		},
		staged() {
			calls.push('staged');
			return Promise.resolve(diff(head, index ?? head));
		},
		isIgnored(path) {
			calls.push(`isIgnored ${path}`);
			return Promise.resolve(isIgnored(path));
		},
		commitsBeforeSetup() {
			calls.push('commitsBeforeSetup');
			if (opts.historyError) return Promise.reject(new Error(opts.historyError));
			return Promise.resolve(opts.beforeSetup ?? 0);
		},
		async addAll() {
			calls.push('addAll');
			await opts.onAdd?.();
			index = await snapshot();
		},
		stagedHeads(paths, maxBytes, readLimit) {
			calls.push(`stagedHeads ${paths.join(',')} limit ${readLimit}`);
			const out = new Map<string, { head: Uint8Array | null; size: number }>();
			for (const path of paths) {
				const e = (index ?? head).get(path);
				if (!e) return Promise.reject(new Error(`fatal: path '${path}' does not exist in the index`));
				out.set(path, { head: e.size > readLimit ? null : e.bytes.slice(0, maxBytes), size: e.size });
			}
			return Promise.resolve(out);
		},
		unstage(paths) {
			calls.push(`unstage ${paths.join(',')}`);
			if (index) for (const p of paths) {
				const old = head.get(p);
				if (old) index.set(p, old);
				else index.delete(p);
			}
			return Promise.resolve();
		},
		commit(subject, body) {
			calls.push('commit');
			if (opts.commitError) return Promise.reject(new Error(opts.commitError));
			commits.push({ subject, body });
			head = index ?? head;
			index = null;
			if (fake.repoState) fake.repoState.ahead += 1;
			return Promise.resolve('abc1234');
		},
		push() {
			calls.push('push');
			if (opts.pushError) return Promise.reject(new Error(opts.pushError));
			const target = fake.repoState?.upstream ?? `origin/${fake.repoState?.branch ?? 'main'}`;
			if (fake.repoState) fake.repoState = { ...fake.repoState, ahead: 0, upstream: target };
			return Promise.resolve(target);
		},
	};
	return fake;
}
