/**
 * What the panel's Git section shows (design section 12, M5a and M5b decisions; the approved mockup): whether Git
 * can be used, why not, the headline, and the counts line. Read-only: nothing is written, and nothing contacts a
 * remote (only Pull and Push do, when pressed). No obsidian import.
 */
import { summarize } from '../core/git/changes';
import { CONFIG_PATH } from '../core/config/config';
import { CONFIG_MAX } from '../core/constants';
import type { FileStore, GitChange, GitRepo, GitRunner } from '../core/ports';
import { isDotPath } from '../core/scope/scope';
import { readGitattributes, type Gitattributes } from '../core/txn/gitattributes';
import type { PanelState } from './status';

export type GitStatus =
	| { kind: 'no-git' }
	| { kind: 'no-repo' }
	| {
			kind: 'repo';
			repo: GitRepo;
			changes: GitChange[];
			/** .trash/ exists and Git doesn't ignore it: deleted notes there are plaintext. */
			trashExposed: boolean;
			gitattributes: Gitattributes;
			/** Commits from before StillCrypt was set up; 0 when not looked for. */
			plaintextHistory: number;
			/** The last commit with stillcrypt.json, looked for only when the file is missing; null when none or unknown. */
			configInHistory: { sha: string; date: string } | null;
	  };

export interface GitStatusOptions {
	/** The history card was closed for good: don't spend a log walk on it. */
	skipHistory: boolean;
	/** A count already read this session, or null to read it. */
	history: number | null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export async function readGitStatus(store: FileStore, git: GitRunner, opts: GitStatusOptions): Promise<GitStatus> {
	if (!(await git.installed())) return { kind: 'no-git' };
	const repo = await git.repo();
	if (!repo) return { kind: 'no-repo' };
	const trash = await store.stat('.trash');
	return {
		kind: 'repo',
		repo,
		changes: await git.changes(),
		trashExposed: trash?.kind === 'dir' && !(await git.isIgnored('.trash/')),
		gitattributes: await readGitattributes(store),
		plaintextHistory: opts.skipHistory ? 0 : (opts.history ?? (await historyCount(git))),
		configInHistory: (await store.exists(CONFIG_PATH)) ? null : await lastConfig(git),
	};
}

/** Only for the restore card: a log that fails (or a version too big to be real) shows no card. */
async function lastConfig(git: GitRunner): Promise<{ sha: string; date: string } | null> {
	try {
		const found = await git.lastCommitted(CONFIG_PATH, CONFIG_MAX);
		return found && { sha: found.sha, date: found.date };
	} catch {
		return null;
	}
}

/** Only a warning: a log walk that fails (a timeout in a huge repository) must not grey the whole section. */
async function historyCount(git: GitRunner): Promise<number> {
	try {
		return await git.commitsBeforeSetup();
	} catch {
		return 0;
	}
}

export interface PanelGitContext {
	state: PanelState | null;
	/** An operation, a save or a git command is running. */
	busy: boolean;
	/** A recovery waits for the user. */
	conflict: boolean;
}

/** Why Git can't be used at all, whatever the vault's state, or ''. */
export function hardGitReason(g: GitStatus, p: PanelGitContext): string {
	if (g.kind === 'no-git') return "Git isn't installed on this computer, or StillCrypt can't find it.";
	if (g.kind === 'no-repo') return "This vault isn't in a Git repository.";
	if (g.repo.operation) return 'Finish the merge or rebase in progress first.';
	if (g.repo.branch === null) return 'No branch is checked out.';
	if (p.busy) return 'Wait for the current operation to finish.';
	if (p.conflict) return 'Finish the interrupted operation first.';
	return '';
}

/** Why Commit, Pull and Push are greyed, or '' when Commit can run. */
export function gitReason(g: GitStatus, p: PanelGitContext): string {
	const hard = hardGitReason(g, p);
	if (hard) return hard;
	if (p.state !== 'locked') return 'Lock the vault first. Commit, pull and push work only on a locked vault.';
	return '';
}

/** Why Pull alone is greyed, or '' when it can run (gitReason is checked on its own). */
export function pullReason(g: GitStatus): string {
	if (g.kind !== 'repo') return '';
	if (g.repo.remotes.length === 0) return 'This repository has no remote to pull from.';
	if (!g.repo.pullFrom) return 'This branch has no upstream branch to pull from.';
	// Dot files (.obsidian/ and the like) are this device's: Pull keeps them (design section 12, dot files).
	if (g.changes.some((c) => !isDotPath(c.path))) return 'Commit your changes first. Pull works only when nothing in the vault is waiting to be committed.';
	return '';
}

/** Why Discard is greyed, or '' when it can run: it works locked, unlocked, mixed or with a broken config. */
export function discardReason(g: GitStatus, p: PanelGitContext): string {
	const hard = hardGitReason(g, p);
	if (hard) return hard;
	if (p.state === 'recovering') return 'Finish the interrupted operation first.';
	if (g.kind === 'repo' && !g.repo.hasCommits) return 'Nothing to go back to: this branch has no commits yet.';
	return '';
}

/** What Discard's confirmation adds (the approved mockup): the dot files it resets too, and what it leaves outside. */
export function discardExtras(changes: GitChange[], outside: number): { dots: string[]; outside: string } {
	const dots = changes.filter((c) => isDotPath(c.path)).map((c) => `${c.code} ${c.path}${c.code === 'A' ? ' (to the system trash)' : ''}`);
	const line =
		outside === 0
			? ''
			: outside === 1
				? '1 changed file outside the vault folder stays as it is.'
				: `${outside} changed files outside the vault folder stay as they are.`;
	return { dots, outside: line };
}

/** Why Push alone is greyed, or '' when it can run (gitReason is checked on its own). */
export function pushReason(g: GitStatus): string {
	if (g.kind !== 'repo') return '';
	const { remotes, upstream, ahead } = g.repo;
	if (remotes.length === 0) return 'This repository has no remote to push to.';
	if (!upstream && !remotes.includes('origin')) return 'This branch has no upstream branch to push to.';
	if (ahead === 0) return upstream ? `Nothing to push: every commit is already on ${upstream}.` : 'Nothing to push.';
	return '';
}

/** The section's summary line, next to "Git". */
export function gitHeadline(g: GitStatus): string {
	if (g.kind !== 'repo') return 'not available';
	const { branch, operation, remotes, upstream, ahead } = g.repo;
	if (branch === null) return 'no branch checked out';
	if (operation) return `${branch}, merge in progress`;
	if (remotes.length === 0) return `${branch}, no remote`;
	if (!upstream) return `${branch}, not pushed yet`;
	return ahead > 0 ? `${branch}, ${plural(ahead, 'commit', 'commits')} ahead of ${upstream}` : `${branch}, up to date with ${upstream}`;
}

/** The line above the buttons when Git can be used. */
export function gitFirstLine(g: GitStatus): string {
	if (g.kind !== 'repo') return '';
	const counts = g.changes.length > 0 ? `${summarize(g.changes)}. Only this vault's folder is committed.` : 'Nothing to commit.';
	const { ahead, remotes } = g.repo;
	return ahead > 0 && remotes.length > 0 ? `${counts} ${plural(ahead, 'commit', 'commits')} to push.` : counts;
}
