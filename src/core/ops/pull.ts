/**
 * Pull from the panel (design section 12, M5b decisions): fetch, then merge the branch's upstream, on a Locked
 * vault with nothing uncommitted. It never needs the password: what arrives is ciphertext, and a conflict keeps
 * this device's file in place with the other device's version written beside it by git itself, so no note passes
 * through memory. What can't merge automatically (different passwords with commits on both sides, stillcrypt.json
 * changed on both) stops with nothing changed, for the developer to merge the standard Git way. The op
 * lock is held throughout, and a failure while resolving conflicts undoes the merge, except when files outside
 * the vault folder conflict: those are the user's to finish in a terminal. Anything git itself refuses or leaves
 * half-done (a hook, signing, a rename on both sides) is shown in git's words, for the developer to finish.
 *
 * Dot files (.obsidian/, .gitignore; design section 12, dot files) are this device's: uncommitted ones don't stop
 * a pull, and a conflict in one keeps this device's version with no copy. One the pull would overwrite makes git
 * refuse, in its own words.
 */
import { CONFIG_PATH, parseConfig, type VaultConfig } from '../config/config';
import { CONFIG_MAX } from '../constants';
import { CantMergeError, StillCryptError } from '../errors';
import { bytesEqual, toBase64 } from '../format/bytes';
import { summarize } from '../git/changes';
import { copyName } from '../git/copy-name';
import type { GitRunner, UnmergedPath } from '../ports';
import { isDotPath } from '../scope/scope';
import type { ScanResult } from '../state';
import { withVault, type OpContext } from './prepare';

export type PullResult =
	| { kind: 'up-to-date' }
	| { kind: 'pulled'; from: string; commits: number; fastForward: boolean; summary: string; copies: string[]; kept: string[] }
	| { kind: 'outside-conflicts'; from: string; outside: string[]; copies: string[]; kept: string[] };

/** A config from Git, or null when this StillCrypt can't read it (a newer one, or damaged). */
function readable(bytes: Uint8Array | null): VaultConfig | null {
	if (!bytes) return null;
	try {
		return parseConfig(bytes);
	} catch (e) {
		if (e instanceof StillCryptError) return null;
		throw e;
	}
}

/** True when the other side's password is known to differ from this vault's. */
function passwordDiffers(config: VaultConfig, scan: ScanResult, theirs: VaultConfig | null): boolean {
	if (!theirs?.kdf) return false;
	const salt = config.kdf ? toBase64(config.kdf.salt) : scan.kdfGroups[0]?.salt;
	const iterations = config.kdf?.iterations ?? scan.kdfGroups[0]?.iterations;
	if (salt === undefined) return false;
	if (salt !== toBase64(theirs.kdf.salt) || iterations !== theirs.kdf.iterations) return true;
	return !!(config.check && theirs.check && !bytesEqual(config.check, theirs.check));
}

const copies = (n: number) => `${n} conflict ${n === 1 ? 'copy' : 'copies'}`;

export async function pullVault(ctx: OpContext, git: GitRunner, onPhase: (phase: string) => void = () => undefined): Promise<PullResult> {
	return withVault(ctx, async ({ config, scan }) => {
		if (scan.state !== 'locked') throw new StillCryptError('NOT_LOCKED', 'lock the vault first');
		const repo = await git.repo();
		const from = repo?.pullFrom;
		if (!from) throw new StillCryptError('NO_UPSTREAM', 'this branch has no upstream and there is no remote named origin');
		if ((await git.changes()).some((c) => !isDotPath(c.path))) throw new StillCryptError('UNCOMMITTED', 'commit your changes first');

		onPhase(`Fetching from ${from}`);
		await git.fetch();
		const behind = await git.countBetween('HEAD', from);
		if (behind === 0) return { kind: 'up-to-date' };
		const ahead = await git.countBetween(from, 'HEAD');
		// Files under two salts can't live in one vault; with nothing new here, the fast-forward brings all of them.
		if (ahead > 0 && passwordDiffers(config, scan, readable(await git.readFile(from, CONFIG_PATH, CONFIG_MAX)))) {
			throw new CantMergeError(from, 'password');
		}

		onPhase(`Merging ${from}`);
		// Never null here: on a branch with no commits every file is uncommitted, so the check above refused.
		const before = (await git.head()) ?? from;
		const subject = `StillCrypt: merge ${from}`;
		const merged = await git.merge(from, subject);
		if (merged.unmerged.length === 0 && merged.outside.length === 0) {
			const summary = merged.fastForward ? summarize(await git.changesBetween(before, 'HEAD')) : '';
			return { kind: 'pulled', from, commits: behind, fastForward: merged.fastForward, summary, copies: [], kept: [] };
		}

		const made: string[] = [];
		const kept: string[] = [];
		try {
			await resolve(ctx, git, merged.unmerged, from, made, kept);
			if (merged.outside.length > 0) return { kind: 'outside-conflicts', from, outside: merged.outside, copies: made, kept };
			const body = made.map((c) => `C ${c}`).join('\n');
			await git.commit(made.length > 0 ? `${subject}, ${copies(made.length)}` : subject, body);
			return { kind: 'pulled', from, commits: behind, fastForward: false, summary: '', copies: made, kept };
		} catch (e) {
			await undo(ctx, git, made);
			throw e;
		}
	});
}

/** Resolves the vault's conflicts; stillcrypt.json first, so a change on both sides stops before any copy. */
async function resolve(ctx: OpContext, git: GitRunner, unmerged: UnmergedPath[], from: string, made: string[], kept: string[]): Promise<void> {
	const ordered = [...unmerged.filter((u) => u.path === CONFIG_PATH), ...unmerged.filter((u) => u.path !== CONFIG_PATH)];
	const chosen = new Set<string>();
	const taken = async (p: string) => chosen.has(p) || (await ctx.store.exists(p));
	for (const u of ordered) {
		if (u.path !== CONFIG_PATH && isDotPath(u.path) && (u.ours || u.theirs)) {
			// This device's version, with no copy: deleted here stays deleted.
			if (u.ours) await git.takeSide(u.path, 'ours');
			else await git.dropPath(u.path);
			kept.push(u.path);
			continue;
		}
		if (u.ours && u.theirs) {
			if (u.path === CONFIG_PATH) throw new CantMergeError(from, 'config');
			const copy = await copyName(u.path, taken);
			chosen.add(copy);
			made.push(copy);
			await git.keepBoth(u.path, copy);
		} else {
			await git.takeSide(u.path, u.ours ? 'ours' : 'theirs');
		}
	}
}

/** Back to before the pull: the merge undone, and the conflict copies (untracked once it is) removed. */
async function undo(ctx: OpContext, git: GitRunner, made: string[]): Promise<void> {
	await git.abortMerge();
	for (const copy of made) if (await ctx.store.exists(copy)) await ctx.store.remove(copy);
}
