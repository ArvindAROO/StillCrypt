/**
 * The GitRunner on the user's own `git`, through simple-git (design section 12, M5a decisions). simple-git runs
 * git with arguments, never through a shell, and never sees keys or tokens: SSH keys and saved logins stay with git
 * and the system. Git gets GIT_TERMINAL_PROMPT=0, so a missing login fails with git's message instead of waiting
 * for a terminal that isn't there, and GIT_OPTIONAL_LOCKS=0, so a status read never holds the index lock. Every
 * call has a timeout, measured from git's last output, and any non-zero exit is a failure even when git said
 * nothing. Paths in and out are vault-relative: git is asked for them that way, or they are mapped strictly.
 */
import { isGuardedEnvKey } from '@simple-git/argv-parser';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
// Node's own timers: this file runs in Node (and in Obsidian's renderer through Node), never in a popout window.
import { clearTimeout, setTimeout } from 'node:timers';
import { simpleGit, type SimpleGit } from 'simple-git';
import type { GitChange, GitRepo, GitRunner } from '../core/ports';

/**
 * Reads are quick. `git add` and `git commit` print nothing while they hash a big vault or run the user's
 * hooks, so they get much longer. Push prints progress (--progress), which keeps it alive while data moves.
 */
const TIMEOUTS = { read: 30_000, write: 600_000, push: 120_000 };
const OWN_ENV = { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
/** Files git keeps in its folder while a merge, rebase, cherry-pick or revert waits to be finished. */
const IN_PROGRESS = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'];

export interface GitRunnerOptions {
	/** Extra environment for git, set after the inherited one (tests use it to switch off the machine's git settings). */
	env?: Record<string, string>;
	/** Milliseconds without output before git is stopped (tests shorten them). */
	timeouts?: Partial<typeof TIMEOUTS>;
}

/** Git's own message, without simple-git's wrapping. */
function gitMessage(e: unknown): Error {
	const text = e instanceof Error ? e.message : String(e);
	return new Error(text.trim() || 'git failed without a message');
}

/** Git's words from a failed push, without the progress lines --progress adds. */
function withoutProgress(e: Error): Error {
	const lines = e.message.split(/[\r\n]+/).filter((l) => !/^(remote: )?(Enumerating|Counting|Compressing|Writing|Delta compression|Total|Resolving)\b/.test(l.trim()));
	return new Error(lines.join('\n').trim() || e.message);
}

/** NUL-separated output, empty entries dropped. */
const fields = (out: string): string[] => out.split('\0').filter((s) => s !== '');

export function nodeGitRunner(vaultPath: string, opts: GitRunnerOptions = {}): GitRunner {
	// simple-git refuses environment keys that change what git runs (GIT_*, EDITOR, PAGER and the like) unless they
	// are named, and .env() replaces the whole environment: so pass the inherited one without those, plus ours.
	const extra = { ...OWN_ENV, ...opts.env };
	const env: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !isGuardedEnvKey(k)) env[k] = v;
	Object.assign(env, extra);
	const timeouts = { ...TIMEOUTS, ...opts.timeouts };
	const make = (block: number): SimpleGit =>
		simpleGit({
			baseDir: vaultPath,
			strict: true,
			allowEnvironment: Object.keys(extra),
			timeout: { block },
			// simple-git's own check lets a non-zero exit with an empty stderr through as success (a silent hook).
			errors: (error, result) => {
				if (error || result.exitCode === 0) return error;
				const said = Buffer.concat([...result.stdOut, ...result.stdErr]);
				return said.toString('utf8').trim() ? said : Buffer.from(`git exited with code ${result.exitCode}`);
			},
		}).env(env);
	const git = make(timeouts.read);
	const writer = make(timeouts.write);
	const pusher = make(timeouts.push);

	const run = async (g: SimpleGit, args: string[]): Promise<string> => {
		try {
			return await g.raw(args);
		} catch (e) {
			throw gitMessage(e);
		}
	};
	const raw = (args: string[]) => run(git, args);
	const write = (args: string[]) => run(writer, args);

	/**
	 * `git cat-file` with one object per stdin line; every stdout chunk goes to onData as it comes, so a big
	 * file is never held whole. Stopped after `timeouts.read` without output.
	 */
	const catFile = (mode: '--batch' | '--batch-check', objects: string[], onData: (chunk: Buffer) => void): Promise<void> =>
		new Promise((resolve, reject) => {
			const child = spawn('git', ['cat-file', mode], { cwd: vaultPath, env, windowsHide: true });
			let said = '';
			let failed: Error | null = null;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const fail = (e: Error) => {
				failed ??= e;
				child.kill();
			};
			const arm = () => {
				clearTimeout(timer);
				timer = setTimeout(() => fail(new Error(`git cat-file stopped answering for ${timeouts.read / 1000} s`)), timeouts.read);
			};
			arm();
			child.stdout.on('data', (chunk: Buffer) => {
				arm();
				try {
					onData(chunk);
				} catch (e) {
					fail(e instanceof Error ? e : new Error(String(e)));
				}
			});
			child.stderr.on('data', (chunk: Buffer) => void (said += chunk.toString('utf8')));
			child.stdin.on('error', () => undefined); // git gone: its exit code says why
			child.on('error', (e) => fail(e));
			child.on('close', (code) => {
				clearTimeout(timer);
				if (failed) reject(failed);
				else if (code !== 0) reject(new Error(said.trim() || `git cat-file exited with code ${code}`));
				else resolve();
			});
			child.stdin.end(objects.map((o) => `${o}\n`).join(''));
		});
	/**
	 * Null for questions git answers with a failure ("no upstream", "no HEAD"). simple-git resolves, not rejects,
	 * when git exits non-zero with nothing on stderr (the -q forms), so empty output counts as no answer too.
	 */
	const maybe = (args: string[]): Promise<string | null> =>
		git.raw(args).then(
			(s) => (s.trim() === '' ? null : s.trim()),
			() => null,
		);

	let prefixCache: string | null = null;
	const prefix = async (): Promise<string> => (prefixCache ??= (await raw(['rev-parse', '--show-prefix'])).trim());
	/** A repo-relative path from `git status` made vault-relative; anything outside the vault is a bug, not a path. */
	const toVault = async (repoPath: string): Promise<string> => {
		const p = await prefix();
		if (!repoPath.startsWith(p)) throw new Error(`git returned a path outside the vault folder: ${repoPath}`);
		return repoPath.slice(p.length);
	};
	const hasHead = async (): Promise<boolean> => (await maybe(['rev-parse', '-q', '--verify', 'HEAD'])) !== null;

	return {
		async installed() {
			try {
				return (await git.version()).installed;
			} catch {
				return false;
			}
		},

		async repo(): Promise<GitRepo | null> {
			let inside: string;
			try {
				inside = (await git.raw(['rev-parse', '--is-inside-work-tree'])).trim();
			} catch (e) {
				// Only "not a repository" means no repository; a config git can't read, or a folder git refuses
				// ("dubious ownership" on a USB or network drive), is shown in git's words.
				const said = gitMessage(e);
				if (/not a git repository/i.test(said.message)) return null;
				throw said;
			}
			if (inside !== 'true') return null;
			const branch = await maybe(['symbolic-ref', '-q', '--short', 'HEAD']);
			const gitDir = (await raw(['rev-parse', '--absolute-git-dir'])).trim();
			const operation = IN_PROGRESS.some((f) => existsSync(join(gitDir, f)));
			const remotes = (await raw(['remote'])).split('\n').map((s) => s.trim()).filter((s) => s !== '');
			const upstream = await maybe(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
			let ahead = 0;
			if (await hasHead()) {
				const counted = upstream ? await maybe(['rev-list', '--count', '@{u}..HEAD']) : await maybe(['rev-list', '--count', 'HEAD', '--not', '--remotes']);
				ahead = Number(counted ?? 0);
			}
			return { branch, operation, remotes, upstream, ahead };
		},

		async changes() {
			const out: GitChange[] = [];
			for (const entry of fields(await raw(['status', '--porcelain=v1', '-z', '-uall', '--no-renames', '--', '.']))) {
				const xy = entry.slice(0, 2);
				const code: GitChange['code'] = xy === '??' || xy.includes('A') ? 'A' : xy.includes('D') ? 'D' : 'M';
				out.push({ code, path: await toVault(entry.slice(3)) });
			}
			return out;
		},

		async staged() {
			// --relative: vault-relative paths from git itself, whatever diff.relative says.
			const parts = fields(await raw(['diff', '--cached', '--name-status', '-z', '--no-renames', '--relative', '--', '.']));
			const out: GitChange[] = [];
			for (let i = 0; i + 1 < parts.length; i += 2) {
				const letter = parts[i]!.charAt(0);
				const code: GitChange['code'] = letter === 'A' ? 'A' : letter === 'D' ? 'D' : 'M';
				out.push({ code, path: parts[i + 1]! });
			}
			return out;
		},

		async isIgnored(path) {
			// check-ignore prints the path when it is ignored and exits 1 (an error to simple-git) when it isn't.
			return (await maybe(['check-ignore', '--', path])) !== null;
		},

		async commitsBeforeSetup() {
			if (!(await hasHead())) return 0;
			const adds = fields((await raw(['log', '--format=%H', '-z', '--diff-filter=A', '--', 'stillcrypt.json'])).replaceAll('\n', '\0'));
			const oldest = adds[adds.length - 1];
			if (!oldest) return Number((await raw(['rev-list', '--count', 'HEAD', '--', '.'])).trim());
			return Number((await maybe(['rev-list', '--count', `${oldest}~1`, '--', '.'])) ?? 0);
		},

		async addAll() {
			await write(['add', '-A', '--', '.']);
		},

		async stagedHeads(paths, maxBytes, readLimit) {
			const out = new Map<string, { head: Uint8Array | null; size: number }>();
			// The index entries under the vault folder; ls-files prints them relative to it.
			const blobOf = new Map<string, string>();
			for (const entry of fields(await raw(['ls-files', '--stage', '-z', '--', '.']))) {
				const tab = entry.indexOf('\t');
				const [, blob, stage] = entry.slice(0, tab).split(' ');
				if (blob && stage === '0') blobOf.set(entry.slice(tab + 1), blob);
			}
			const wanted = paths.flatMap((path) => {
				const blob = blobOf.get(path);
				return blob ? [{ path, blob }] : [];
			});
			if (wanted.length === 0) return out;

			let listing = '';
			await catFile('--batch-check', wanted.map((w) => w.blob), (chunk) => void (listing += chunk.toString('utf8')));
			const lines = listing.split('\n');
			const read: Array<{ path: string; blob: string; size: number }> = [];
			wanted.forEach((w, i) => {
				const m = /^[0-9a-f]+ blob (\d+)$/.exec(lines[i] ?? '');
				if (!m) return; // not a readable blob: left out, so it counts as plaintext
				const size = Number(m[1]);
				if (size > readLimit) out.set(w.path, { head: null, size });
				else read.push({ ...w, size });
			});
			if (read.length === 0) return out;

			// One `cat-file --batch` stream: "<blob> blob <size>\n<content>\n" per object, keeping maxBytes of each.
			let i = 0;
			let header: Buffer[] = [];
			let left = -1; // content bytes still to come for read[i - 1]; -1 while a header is being read
			let newline = false;
			let parts: Buffer[] = [];
			let kept = 0;
			const finish = () => {
				const w = read[i - 1]!;
				out.set(w.path, { head: new Uint8Array(Buffer.concat(parts)), size: w.size });
				left = -1;
			};
			await catFile('--batch', read.map((w) => w.blob), (chunk) => {
				let at = 0;
				while (at < chunk.length) {
					if (newline) {
						newline = false;
						at += 1;
						finish();
					} else if (left < 0) {
						const nl = chunk.indexOf(10, at);
						if (nl < 0) {
							header.push(Buffer.from(chunk.subarray(at)));
							return;
						}
						const line = Buffer.concat([...header, chunk.subarray(at, nl)]).toString('utf8');
						header = [];
						at = nl + 1;
						const w = read[i++];
						if (!w || line !== `${w.blob} blob ${w.size}`) throw new Error(`git cat-file answered "${line}"`);
						left = w.size;
						parts = [];
						kept = 0;
						if (left === 0) newline = true;
					} else {
						const n = Math.min(left, chunk.length - at);
						const k = Math.min(n, maxBytes - kept);
						if (k > 0) {
							parts.push(Buffer.from(chunk.subarray(at, at + k)));
							kept += k;
						}
						at += n;
						left -= n;
						if (left === 0) newline = true;
					}
				}
			});
			return out;
		},

		async unstage(paths) {
			if (paths.length === 0) return;
			// --literal-pathspecs: a note named ':x.md' or 'a[1].md' is that file, not pathspec magic or a pattern.
			if (await hasHead()) await write(['--literal-pathspecs', 'reset', '-q', '--', ...paths]);
			else await write(['--literal-pathspecs', 'rm', '--cached', '-q', '--', ...paths]);
		},

		async commit(subject, body) {
			await write(['commit', '-q', '-m', subject, '-m', body]);
			return (await raw(['rev-parse', '--short', 'HEAD'])).trim();
		},

		async push() {
			const upstream = await maybe(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
			try {
				if (upstream) {
					await pusher.raw(['push', '--progress']);
					return upstream;
				}
				const branch = (await raw(['symbolic-ref', '--short', 'HEAD'])).trim();
				await pusher.raw(['push', '--progress', '-u', 'origin', branch]);
				return `origin/${branch}`;
			} catch (e) {
				throw withoutProgress(gitMessage(e));
			}
		},
	};
}
