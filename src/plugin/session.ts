/**
 * The panel's operations (design sections 6, 11 and 13): lock, unlock, first setup, a new password at lock,
 * change password, saving the vault settings, recovery and cancel, commit and push (M5a), and pull, discard and restoring
 * stillcrypt.json from Git (M5b), on top of core. It holds no password
 * between calls; with "Remember until Obsidian closes" on it holds the derived keys of the last operation
 * that used the password (M4b decisions). It never decides the panel's state from an outcome: the panel
 * re-reads the status after every call. No obsidian import.
 */
import { StillCryptError } from '../core/errors';
import { commitVault } from '../core/ops/commit';
import { discardVault } from '../core/ops/discard';
import { lockVault } from '../core/ops/lock';
import { assertStrongPassword, declineNewPassword, openVault, type AskPassword, type ConfirmNewPassword, type HeldKey } from '../core/ops/open-vault';
import { changePassword } from '../core/ops/passwd';
import { pullVault, type PullResult } from '../core/ops/pull';
import { restoreConfig } from '../core/ops/restore-config';
import { saveVaultSettings, type VaultSettings } from '../core/ops/settings';
import { toBase64 } from '../core/format/bytes';
import type { OpContext } from '../core/ops/prepare';
import { unlockVault } from '../core/ops/unlock';
import type { FileStore, GitChange, GitRunner, Host } from '../core/ports';
import type { ProgressEvent } from '../core/txn/engine';
import { parseJournal } from '../core/txn/journal';
import { JOURNAL_PATH } from '../core/txn/paths';
import { recoverVault, type RecoverOptions } from '../core/txn/recover';
import { CONFIG_PATH, readConfig } from '../core/config/config';
import { scanVault } from '../core/state';
import { summarize } from '../core/git/changes';
import { describeError, PanelError, STALE_KEY } from './messages';
import { readGitStatus, type GitStatus } from './git-status';
import { readStatus, type PanelState, type VaultStatus } from './status';

export interface FormInput {
	password: string;
	/** The confirm field: '' when it isn't shown. */
	confirm: string;
}

export type OpName = 'lock' | 'unlock' | 'recover' | 'passwd' | 'commit' | 'push' | 'pull' | 'discard';

/**
 * Why leaving conflicting files as they are can't finish a recovery: stillcrypt.json is among them (its staged
 * copy holds the password check the swapped files are under), or the operation was a password change (it
 * can't leave files under the old password). Null when leaving them is allowed.
 */
export type RecoveryBlock = null | 'config' | 'passwd';

/** Recovery at startup: null when nothing is waiting, running, or waiting for the user because files changed. */
export type RecoveryState = null | 'running' | { conflicts: readonly string[]; blocked: RecoveryBlock };

export type MainOutcome =
	| { kind: 'locked'; encrypted: number; newPassword: boolean; tooLarge: string[] }
	| { kind: 'unlocked'; decrypted: number; renamed: number; footerReports: string[] }
	| { kind: 'confirm-new-password' }
	| { kind: 'recovery-conflict'; paths: string[]; blocked: RecoveryBlock }
	| { kind: 'error'; message: string };

/**
 * The password check before the panel saves and empties the open tabs: 'go' carries the keys it checked (null when
 * main has to find them itself: a remembered key, first setup, a new password, or an unfinished operation).
 */
export type CheckOutcome = { kind: 'go'; key: HeldKey | null } | { kind: 'confirm-new-password' } | { kind: 'error'; message: string };

export type RecoveryOutcome =
	| { kind: 'nothing' | 'rolled-back' }
	| { kind: 'rolled-forward'; skipped: string[] }
	| { kind: 'conflict'; paths: string[]; blocked: RecoveryBlock }
	| { kind: 'error'; message: string };

export interface PasswdForm {
	current: string;
	next: string;
	confirm: string;
}

export type PasswdOutcome = { kind: 'changed'; reencrypted: number } | { kind: 'error'; message: string };

export type CommitOutcome =
	| { kind: 'nothing' }
	| { kind: 'committed'; sha: string; subject: string; tooLarge: string[] }
	| { kind: 'error'; message: string };

export type PushOutcome = { kind: 'pushed'; commits: number; target: string } | { kind: 'push-failed'; gitSays: string } | { kind: 'error'; message: string };

export type PullOutcome = PullResult | { kind: 'error'; message: string };

/** `summary` is null when the vault wasn't locked: every note shows as changed then, so a count says nothing. */
export type DiscardOutcome = { kind: 'nothing' } | { kind: 'discarded'; summary: string | null } | { kind: 'error'; message: string };

/** What Discard's confirmation shows, read when Discard is pressed (Obsidian sends no events for .obsidian/). */
export type DiscardPreview = { kind: 'preview'; changes: GitChange[]; outside: number } | { kind: 'error'; message: string };

export type RestoreOutcome = { kind: 'restored'; sha: string } | { kind: 'error'; message: string };

const NOT_LOCKED = 'Lock the vault first. Commit, pull and push work only on a locked vault.';
const NO_GIT = "Git isn't installed on this computer, or StillCrypt can't find it.";
const NO_TRASH = "StillCrypt can't reach the system trash here, so nothing was discarded.";

/** What's wrong with a first password before anything is derived, or null. */
function setupProblem(form: FormInput): string | null {
	if (form.confirm === '') return 'Type the password again to confirm.';
	if (form.confirm !== form.password) return 'The two passwords differ.';
	try {
		assertStrongPassword(form.password);
	} catch (e) {
		return describeError(e, null);
	}
	return null;
}

const gitSaid = (e: unknown) => (e instanceof Error ? e.message : String(e));

export type SaveOutcome = { kind: 'saved'; written: boolean } | { kind: 'error'; message: string };

type Progress = (op: OpName, e: ProgressEvent) => void;

const BUSY_MESSAGE = 'StillCrypt is already working; wait for it to finish.';

const isConflict = (e: unknown): e is StillCryptError => e instanceof StillCryptError && e.code === 'RECOVERY_CONFLICT';

export class VaultSession {
	private running: AbortController | null = null;
	private cancelReason: 'user' | 'edited' | null = null;
	private pending = false;
	private key: HeldKey | null = null;
	private rememberOn = false;
	/** Git ran once: not asked again this session (installing it later needs a restart). */
	private gitFound = false;
	/** Commits from before setup, read once per session and again after a commit. */
	private history: number | null = null;
	private readonly git: GitRunner | null;

	constructor(
		private readonly store: FileStore,
		private readonly host: Host,
		git: GitRunner | null = null,
		/** Moves a vault file to the system trash (Discard puts new files there); none means Discard can't run. */
		private readonly trash: ((path: string) => Promise<void>) | null = null,
	) {
		this.git = git && {
			...git,
			installed: async () => (this.gitFound ||= await git.installed()),
		};
	}

	get busy(): boolean {
		return this.running !== null;
	}

	/** A password that isn't the vault's current one is waiting to be typed again (design section 13). */
	get pendingNewPassword(): boolean {
		return this.pending;
	}

	/** "Remember until Obsidian closes": turning it off forgets the held key at once. */
	get remember(): boolean {
		return this.rememberOn;
	}

	set remember(on: boolean) {
		this.rememberOn = on;
		if (!on) this.forget();
	}

	/** Keys are held: lock and unlock need no password. */
	get keyHeld(): boolean {
		return this.key !== null;
	}

	forget(): void {
		this.key = null;
	}

	/**
	 * The vault's salt as the last status read saw it: a held key for another salt can't fit, so drop it now.
	 * True when a key was dropped, so the panel can say why the password field came back.
	 */
	noteSalt(salt: string | null): boolean {
		if (!this.key || salt === null || salt === toBase64(this.key.kdf.salt)) return false;
		this.forget();
		return true;
	}

	/** The vault as the panel shows it: a read-only scan. */
	status(): Promise<VaultStatus> {
		return readStatus(this.store);
	}

	/** The password field changed: drop a pending confirmation, so the warning always matches what's typed. */
	passwordEdited(): void {
		this.pending = false;
	}

	/** Aborts a running operation; ignored when idle. After COMMITTED it has no effect: the engine finishes. */
	cancel(reason: 'user' | 'edited'): void {
		if (!this.running) return;
		this.cancelReason ??= reason;
		this.running.abort();
	}

	/**
	 * The password check, read-only, before the panel saves and empties the open tabs (design section 11), so a
	 * missing or wrong password never touches them. One at a time with every other operation.
	 */
	check(state: PanelState, form: FormInput): Promise<CheckOutcome> {
		if (this.running) return Promise.resolve({ kind: 'error', message: BUSY_MESSAGE });
		const remembered = state !== 'setup' && form.password === '' ? this.key : null;
		if (form.password === '' && !remembered) return Promise.resolve({ kind: 'error', message: 'Enter a password.' });
		if (state === 'setup') {
			const problem = setupProblem(form);
			return Promise.resolve(problem === null ? { kind: 'go', key: null } : { kind: 'error', message: problem });
		}
		return this.exclusive(async (): Promise<CheckOutcome> => {
			const go: CheckOutcome = { kind: 'go', key: null };
			if (await this.store.exists(JOURNAL_PATH)) return go;
			const { config } = await readConfig(this.store);
			const scan = await scanVault(this.store, config);
			// As lockVault: nothing in plaintext and a password already set means the lock returns at once.
			if (state !== 'locked' && scan.toEncrypt.length === 0 && config.kdf && config.check) return go;
			if (remembered) {
				const stale = (): Promise<never> => {
					this.forget();
					return Promise.reject(new PanelError(STALE_KEY));
				};
				await openVault(this.store, config, scan, stale, undefined, remembered);
				return go;
			}
			const confirm: ConfirmNewPassword = (password) => {
				if (!this.pending) return declineNewPassword(password);
				if (password !== form.confirm) return Promise.reject(new PanelError('The two passwords differ.'));
				return Promise.resolve(true);
			};
			try {
				const opened = await openVault(this.store, config, scan, () => Promise.resolve(form.password), state === 'locked' ? undefined : confirm);
				// A confirmed new password gets a new salt at the lock: nothing to hand over.
				return { kind: 'go', key: opened.newPassword ? null : { kdf: opened.kdf, keys: opened.keys, check: opened.check } };
			} catch (e) {
				if (e instanceof StillCryptError && e.code === 'NOT_CURRENT_PASSWORD') {
					this.pending = true;
					return { kind: 'confirm-new-password' };
				}
				throw e;
			}
		});
	}

	/**
	 * Lock when state is setup, unlocked or mixed; unlock when locked. Runs recovery (no password) first, as the
	 * CLI does. With a key held and no password typed, the key is used; if it no longer fits, it is forgotten
	 * and the outcome says so (core asks for a password only then). `checked` is the key check() passed, used
	 * first; the typed password stays the fallback.
	 */
	main(state: PanelState, form: FormInput, onProgress: Progress, checked: HeldKey | null = null): Promise<MainOutcome> {
		if (this.running) return Promise.resolve({ kind: 'error', message: BUSY_MESSAGE });
		const remembered = !checked && state !== 'setup' && form.password === '' ? this.key : null;
		const held = checked ?? remembered;
		if (form.password === '' && !held) return Promise.resolve({ kind: 'error', message: 'Enter a password.' });
		const stale = (): Promise<never> => {
			this.forget();
			return Promise.reject(new PanelError(STALE_KEY));
		};
		return this.exclusive(async (signal) => {
			try {
				await recoverVault(this.store, this.host, { onProgress: (e) => onProgress('recover', e) });
			} catch (e) {
				if (isConflict(e)) return { kind: 'recovery-conflict', paths: [...e.paths], blocked: await this.blockOf(e.paths) };
				throw e;
			}
			const ctx = (op: OpName): OpContext => ({ store: this.store, host: this.host, signal, onProgress: (e) => onProgress(op, e) });
			if (state === 'locked') {
				const r = await unlockVault(ctx('unlock'), remembered ? stale : () => Promise.resolve(form.password), { held });
				this.keep(r.key);
				return {
					kind: 'unlocked',
					decrypted: r.decrypted,
					renamed: r.renamed.reduce((n, f) => n + f.renames.length, 0),
					footerReports: r.footerReports.map((f) => f.path),
				};
			}
			return this.lock(ctx('lock'), form, held, remembered ? stale : null);
		});
	}

	/** Change password (design section 11): recovery first, then core's passwd. Remembered keys follow the new password. */
	changePassword(form: PasswdForm, onProgress: Progress): Promise<PasswdOutcome> {
		if (this.running) return Promise.resolve({ kind: 'error', message: BUSY_MESSAGE });
		const refuse = (message: string) => Promise.resolve({ kind: 'error' as const, message });
		if (form.current === '') return refuse('Enter the current password.');
		if (form.next === '') return refuse('Enter a new password.');
		if (form.next !== form.confirm) return refuse('The two new passwords differ.');
		return this.exclusive(async (signal) => {
			try {
				await recoverVault(this.store, this.host, { onProgress: (e) => onProgress('recover', e) });
			} catch (e) {
				if (isConflict(e)) throw new PanelError('An interrupted operation needs finishing first.');
				throw e;
			}
			const ctx: OpContext = { store: this.store, host: this.host, signal, onProgress: (e) => onProgress('passwd', e) };
			try {
				const r = await changePassword(ctx, () => Promise.resolve(form.current), () => Promise.resolve(form.next));
				if (this.rememberOn) this.key = r.key;
				else this.forget();
				return { kind: 'changed' as const, reencrypted: r.reencrypted };
			} catch (e) {
				if (e instanceof StillCryptError && e.code === 'WRONG_PASSWORD') throw new PanelError('The current password is wrong. Nothing was changed.');
				if (e instanceof StillCryptError && e.code === 'WEAK_PASSWORD') throw new PanelError('The new password needs at least 12 characters.');
				throw e;
			}
		});
	}

	/** Saves the "This vault" settings to stillcrypt.json, one at a time with every other operation. */
	saveSettings(update: (current: VaultSettings) => VaultSettings): Promise<SaveOutcome> {
		if (this.running) return Promise.resolve({ kind: 'error', message: BUSY_MESSAGE });
		return this.exclusive(async () => ({ kind: 'saved' as const, written: (await saveVaultSettings({ store: this.store, host: this.host }, update)).written }));
	}

	/** The Git section's view (design section 12, M5a decisions): read-only. */
	async gitStatus(opts: { skipHistory: boolean }): Promise<GitStatus> {
		if (!this.git) return { kind: 'no-git' };
		const status = await readGitStatus(this.store, this.git, { skipHistory: opts.skipHistory, history: this.history });
		if (status.kind === 'repo' && !opts.skipHistory) this.history = status.plaintextHistory;
		return status;
	}

	/** Commit, only while Locked; one at a time with every other operation. Git never locks or unlocks. */
	commit(): Promise<CommitOutcome> {
		const git = this.git;
		if (!git) return Promise.resolve({ kind: 'error', message: NOT_LOCKED });
		if (this.running) return Promise.resolve({ kind: 'error', message: BUSY_MESSAGE });
		return this.exclusive(async () => {
			try {
				const r = await commitVault({ store: this.store, host: this.host }, git);
				this.history = null;
				return r;
			} catch (e) {
				if (e instanceof StillCryptError || e instanceof PanelError) throw e;
				throw new PanelError(`Git said: ${e instanceof Error ? e.message : String(e)}`);
			}
		});
	}

	/** Push the commits not yet on the remote, only while Locked; one at a time with every other operation. */
	push(): Promise<PushOutcome> {
		const git = this.git;
		if (!git) return Promise.resolve({ kind: 'error', message: NOT_LOCKED });
		if (this.running) return Promise.resolve({ kind: 'error', message: BUSY_MESSAGE });
		return this.exclusive(async () => {
			if ((await readStatus(this.store)).state !== 'locked') throw new PanelError(NOT_LOCKED);
			const commits = (await git.repo())?.ahead ?? 0;
			if (commits === 0) throw new PanelError('Nothing to push.');
			try {
				return { kind: 'pushed' as const, commits, target: await git.push() };
			} catch (e) {
				return { kind: 'push-failed' as const, gitSays: e instanceof Error ? e.message : String(e) };
			}
		});
	}

	/**
	 * Pull from the branch's upstream, only while Locked; one at a time with every other operation. Never needs
	 * the password. `onPhase` gets "Fetching from <from>", then "Merging <from>".
	 */
	pull(onPhase: (phase: string) => void): Promise<PullOutcome> {
		const git = this.git;
		if (!git) return Promise.resolve({ kind: 'error', message: NO_GIT });
		if (this.running) return Promise.resolve({ kind: 'error', message: BUSY_MESSAGE });
		return this.exclusive(async () => {
			let undone = false;
			const watched: GitRunner = {
				...git,
				abortMerge: async () => {
					await git.abortMerge();
					undone = true;
				},
			};
			try {
				return await pullVault({ store: this.store, host: this.host }, watched, onPhase);
			} catch (e) {
				if (e instanceof StillCryptError || e instanceof PanelError) throw e;
				const said = gitSaid(e);
				throw new PanelError(`Git said: ${said}${undone ? `${/[.!?]$/.test(said) ? '' : '.'} The pull was undone.` : ''}`);
			}
		});
	}

	/** Everything in the vault folder back to the last commit, new files to the trash; one at a time. */
	discard(): Promise<DiscardOutcome> {
		const git = this.git;
		const trash = this.trash;
		if (!git) return Promise.resolve({ kind: 'error', message: NO_GIT });
		if (this.running) return Promise.resolve({ kind: 'error', message: BUSY_MESSAGE });
		if (!trash) return Promise.resolve({ kind: 'error', message: NO_TRASH });
		return this.exclusive(async () => {
			const wasLocked = (await readStatus(this.store)).state === 'locked';
			try {
				const r = await discardVault({ store: this.store, host: this.host }, git, trash);
				if (r.kind === 'nothing') return r;
				this.pending = false;
				return { kind: 'discarded' as const, summary: wasLocked ? summarize(r.changes) : null };
			} catch (e) {
				if (e instanceof StillCryptError || e instanceof PanelError) throw e;
				throw new PanelError(`Git said: ${gitSaid(e)}`);
			}
		});
	}

	/** The changes Discard would throw away and the count it leaves outside the vault folder, read now. */
	async discardPreview(): Promise<DiscardPreview> {
		const git = this.git;
		if (!git) return { kind: 'error', message: NO_GIT };
		try {
			return { kind: 'preview', changes: await git.changes(), outside: await git.outsideChanges() };
		} catch (e) {
			return { kind: 'error', message: `Git said: ${gitSaid(e)}` };
		}
	}

	/** Puts back stillcrypt.json from the last commit that has it (the no-config card's button). */
	restoreConfig(): Promise<RestoreOutcome> {
		const git = this.git;
		if (!git) return Promise.resolve({ kind: 'error', message: NO_GIT });
		if (this.running) return Promise.resolve({ kind: 'error', message: BUSY_MESSAGE });
		return this.exclusive(async () => {
			try {
				return { kind: 'restored' as const, ...(await restoreConfig({ store: this.store, host: this.host }, git)) };
			} catch (e) {
				if (e instanceof StillCryptError || e instanceof PanelError) throw e;
				throw new PanelError(`Git said: ${gitSaid(e)}`);
			}
		});
	}

	/** Holds the keys an operation used, while Remember is on. */
	private keep(key: HeldKey | null): void {
		if (this.rememberOn && key) this.key = key;
	}

	/** A journal is waiting: recovery will swap files, so open notes must be guarded first. */
	hasUnfinishedOperation(): Promise<boolean> {
		return this.store.exists(JOURNAL_PATH);
	}

	recoverAtStartup(onProgress?: Progress): Promise<RecoveryOutcome> {
		return this.recover({ onProgress: onProgress && ((e) => onProgress('recover', e)) });
	}

	resolveRecovery(choice: { password: string } | 'skip'): Promise<RecoveryOutcome> {
		return this.recover(choice === 'skip' ? { skipConflicts: true } : { askPassword: () => Promise.resolve(choice.password) });
	}

	/** `stale` is set when the held key is a remembered one: no password was typed to fall back on. */
	private async lock(ctx: OpContext, form: FormInput, held: HeldKey | null, stale: (() => Promise<never>) | null): Promise<MainOutcome> {
		const ask: AskPassword = (setup) => {
			if (stale) return stale();
			const problem = setup ? setupProblem(form) : null;
			if (problem !== null) return Promise.reject(new PanelError(problem));
			return Promise.resolve(form.password);
		};
		const confirmNewPassword: ConfirmNewPassword = (password) => {
			if (!this.pending) return Promise.resolve(false);
			if (password !== form.confirm) return Promise.reject(new PanelError('The two passwords differ.'));
			return Promise.resolve(true);
		};
		try {
			const r = await lockVault(ctx, ask, { confirmNewPassword, held });
			this.pending = false;
			this.keep(r.key);
			return { kind: 'locked', encrypted: r.encrypted, newPassword: r.newPassword, tooLarge: r.tooLarge };
		} catch (e) {
			if (e instanceof StillCryptError && e.code === 'NOT_CURRENT_PASSWORD') {
				this.pending = true;
				return { kind: 'confirm-new-password' };
			}
			throw e;
		}
	}

	private recover(opts: RecoverOptions): Promise<RecoveryOutcome> {
		if (this.running) return Promise.resolve({ kind: 'error', message: BUSY_MESSAGE });
		return this.exclusive(async () => {
			try {
				return await recoverVault(this.store, this.host, opts);
			} catch (e) {
				if (isConflict(e)) return { kind: 'conflict', paths: [...e.paths], blocked: await this.blockOf(e.paths) };
				throw e;
			}
		});
	}

	private async blockOf(paths: readonly string[]): Promise<RecoveryBlock> {
		if (paths.includes(CONFIG_PATH)) return 'config';
		try {
			return parseJournal(await this.store.read(JOURNAL_PATH)).op === 'passwd' ? 'passwd' : null;
		} catch {
			// A journal that can't be read now made recovery fail before it found a conflict; nothing to add.
			return null;
		}
	}

	/** Runs one operation at a time; any failure becomes an error outcome with the panel's wording. */
	private async exclusive<T extends { kind: string }>(run: (signal: AbortSignal) => Promise<T>): Promise<T | { kind: 'error'; message: string }> {
		const controller = new AbortController();
		this.running = controller;
		this.cancelReason = null;
		try {
			return await run(controller.signal);
		} catch (e) {
			return { kind: 'error', message: describeError(e, this.cancelReason) };
		} finally {
			this.running = null;
		}
	}
}
