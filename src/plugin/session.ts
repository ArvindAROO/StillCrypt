/**
 * The panel's operations (design sections 6, 11 and 13): lock, unlock, first setup, a new password at lock,
 * change password, saving the vault settings, recovery and cancel, on top of core. It holds no password
 * between calls; with "Remember until Obsidian closes" on it holds the derived keys of the last operation
 * that used the password (M4b decisions). It never decides the panel's state from an outcome: the panel
 * re-reads the status after every call. No obsidian import.
 */
import { StillCryptError } from '../core/errors';
import { lockVault } from '../core/ops/lock';
import type { AskPassword, ConfirmNewPassword, HeldKey } from '../core/ops/open-vault';
import { changePassword } from '../core/ops/passwd';
import { saveVaultSettings, type VaultSettings } from '../core/ops/settings';
import { toBase64 } from '../core/format/bytes';
import type { OpContext } from '../core/ops/prepare';
import { unlockVault } from '../core/ops/unlock';
import type { FileStore, Host } from '../core/ports';
import type { ProgressEvent } from '../core/txn/engine';
import { parseJournal } from '../core/txn/journal';
import { JOURNAL_PATH } from '../core/txn/paths';
import { recoverVault, type RecoverOptions } from '../core/txn/recover';
import { CONFIG_PATH } from '../core/config/config';
import { describeError, PanelError, STALE_KEY } from './messages';
import { readStatus, type PanelState, type VaultStatus } from './status';

export interface FormInput {
	password: string;
	/** The confirm field: '' when it isn't shown. */
	confirm: string;
}

export type OpName = 'lock' | 'unlock' | 'recover' | 'passwd';

/**
 * Why leaving conflicting files as they are can't finish a recovery: stillcrypt.json is among them (its staged
 * copy holds the password check the swapped files are under), or the operation was a password change (it
 * can't leave files under the old password). Null when leaving them is allowed.
 */
export type RecoveryBlock = null | 'config' | 'passwd';

export type MainOutcome =
	| { kind: 'locked'; encrypted: number; newPassword: boolean; tooLarge: string[] }
	| { kind: 'unlocked'; decrypted: number; renamed: number; footerReports: string[] }
	| { kind: 'confirm-new-password' }
	| { kind: 'recovery-conflict'; paths: string[]; blocked: RecoveryBlock }
	| { kind: 'error'; message: string };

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

	constructor(
		private readonly store: FileStore,
		private readonly host: Host,
	) {}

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
	 * Lock when state is setup, unlocked or mixed; unlock when locked. Runs recovery (no password) first, as the
	 * CLI does. With a key held and no password typed, the key is used; if it no longer fits, it is forgotten
	 * and the outcome says so (core asks for a password only then).
	 */
	main(state: PanelState, form: FormInput, onProgress: Progress): Promise<MainOutcome> {
		if (this.running) return Promise.resolve({ kind: 'error', message: BUSY_MESSAGE });
		const held = state !== 'setup' && form.password === '' ? this.key : null;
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
				const r = await unlockVault(ctx('unlock'), held ? stale : () => Promise.resolve(form.password), { held });
				this.keep(r.key);
				return {
					kind: 'unlocked',
					decrypted: r.decrypted,
					renamed: r.renamed.reduce((n, f) => n + f.renames.length, 0),
					footerReports: r.footerReports.map((f) => f.path),
				};
			}
			return this.lock(ctx('lock'), form, held, stale);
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

	private async lock(ctx: OpContext, form: FormInput, held: HeldKey | null, stale: () => Promise<never>): Promise<MainOutcome> {
		const ask: AskPassword = (setup) => {
			if (held) return stale();
			if (setup && form.confirm === '') return Promise.reject(new PanelError('Type the password again to confirm.'));
			if (setup && form.confirm !== form.password) return Promise.reject(new PanelError('The two passwords differ.'));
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
