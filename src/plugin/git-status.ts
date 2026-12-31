/**
 * What the panel's Git section shows (design section 12, M5a decisions; the approved mockup): whether Git can be
 * used, why not, the headline, and the counts line. Read-only: nothing is written. No obsidian import.
 */
import { summarize } from '../core/git/changes';
import type { FileStore, GitChange, GitRepo, GitRunner } from '../core/ports';
import { readGitattributes, type GitattributesState } from '../core/txn/gitattributes';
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
			gitattributes: GitattributesState;
			/** Commits from before StillCrypt was set up; 0 when not looked for. */
			plaintextHistory: number;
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
	};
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

/** Why the whole Git section is greyed, or '' when Commit can run. */
export function gitReason(g: GitStatus, p: PanelGitContext): string {
	if (g.kind === 'no-git') return "Git isn't installed on this computer, or StillCrypt can't find it.";
	if (g.kind === 'no-repo') return "This vault isn't in a Git repository.";
	if (g.repo.operation) return 'Finish the merge or rebase in progress first.';
	if (g.repo.branch === null) return 'No branch is checked out.';
	if (p.busy) return 'Wait for the current operation to finish.';
	if (p.conflict) return 'Finish the interrupted operation first.';
	if (p.state !== 'locked') return 'Lock the vault first. Commit and push work only on a locked vault.';
	return '';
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
