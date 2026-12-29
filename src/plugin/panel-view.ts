/**
 * The StillCrypt side panel (design section 13; the approved M4 mockup, without its M4b sections). It only
 * draws: what to show comes from status.ts and notices.ts, and every action goes through the session. After
 * every action the vault is scanned again, so the panel never takes its state from an outcome.
 */
import { ItemView, Notice, setIcon, type WorkspaceLeaf } from 'obsidian';
import type { ProgressEvent } from '../core/txn/engine';
import { describeError } from './messages';
import { guardOpenFiles } from './note-guard';
import { Dismissals, noticesFor, type Notice as Card } from './notices';
import { rememberConfig } from './plugin-data';
import { describeProgress, progressFraction } from './progress';
import type { MainOutcome, OpName, RecoveryOutcome } from './session';
import type { VaultStatus } from './status';
import type StillCryptPlugin from './main';

export const VIEW_TYPE = 'stillcrypt-panel';

const files = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;

type Busy = { label: string; op: OpName; event: ProgressEvent | null };

export class PanelView extends ItemView {
	private status: VaultStatus | null = null;
	private error = '';
	private busy: Busy | null = null;
	private readonly dismissals = new Dismissals();

	private stateEl!: HTMLElement;
	private dotEl!: HTMLElement;
	private countsEl!: HTMLElement;
	private cardsEl!: HTMLElement;
	private formEl!: HTMLElement;
	private infoEl!: HTMLElement;
	private passwordLabel!: HTMLElement;
	private passwordEl!: HTMLInputElement;
	private errorEl!: HTMLElement;
	private confirmWrap!: HTMLElement;
	private confirmEl!: HTMLInputElement;
	private confirmHint!: HTMLElement;
	private mainEl!: HTMLButtonElement;
	private actionsEl!: HTMLElement;
	private progressEl!: HTMLElement;
	private phaseEl!: HTMLElement;
	private countEl!: HTMLElement;
	private fillEl!: HTMLElement;
	private fileEl!: HTMLElement;
	private footnoteEl!: HTMLElement;

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: StillCryptPlugin,
	) {
		super(leaf);
	}

	getViewType(): string {
		return VIEW_TYPE;
	}

	getDisplayText(): string {
		return 'StillCrypt';
	}

	getIcon(): string {
		return 'lock';
	}

	async onOpen(): Promise<void> {
		this.build();
		await this.refresh();
	}

	/** Re-reads the vault and redraws; skipped while an operation runs (it redraws when it ends). */
	async refresh(): Promise<void> {
		const session = this.plugin.session;
		if (!session || this.busy || session.busy) return this.render();
		try {
			this.status = await session.status();
			const next = rememberConfig(this.plugin.settings, this.status);
			if (next) await this.plugin.saveSettings(next);
		} catch (e) {
			this.status = null;
			this.error = e instanceof Error ? e.message : String(e);
		}
		this.render();
	}

	private build(): void {
		const root = this.contentEl;
		root.empty();
		root.addClass('stillcrypt-panel');
		root.createEl('h4', { text: 'StillCrypt' });
		if (!this.plugin.session) {
			root.createEl('p', { cls: 'stillcrypt-unavailable', text: this.plugin.unavailable ?? 'StillCrypt needs the desktop app.' });
			return;
		}

		const status = root.createDiv({ cls: 'stillcrypt-status' });
		this.dotEl = status.createDiv({ cls: 'stillcrypt-dot' });
		const words = status.createDiv();
		this.stateEl = words.createDiv({ cls: 'stillcrypt-state' });
		this.countsEl = words.createDiv({ cls: 'stillcrypt-counts' });

		this.cardsEl = root.createDiv({ cls: 'stillcrypt-cards' });

		this.formEl = root.createDiv({ cls: 'stillcrypt-form' });
		this.infoEl = this.formEl.createDiv({
			cls: 'stillcrypt-hint',
			text: "Enter the vault's password to lock, or a new password to lock with that one instead. A new password encrypts every file again.",
		});
		this.passwordLabel = this.formEl.createEl('label', { cls: 'stillcrypt-label', text: 'Password' });
		this.passwordEl = this.formEl.createEl('input', { cls: 'stillcrypt-password', type: 'password', attr: { autocomplete: 'off' } });
		this.passwordLabel.setAttr('for', 'stillcrypt-password');
		this.passwordEl.id = 'stillcrypt-password';
		this.errorEl = this.formEl.createDiv({ cls: 'stillcrypt-error' });
		this.confirmWrap = this.formEl.createDiv();
		this.confirmWrap.createEl('label', { cls: 'stillcrypt-label', text: 'Confirm password', attr: { for: 'stillcrypt-confirm' } });
		this.confirmEl = this.confirmWrap.createEl('input', { cls: 'stillcrypt-confirm', type: 'password', attr: { autocomplete: 'off', placeholder: 'Type it again' } });
		this.confirmEl.id = 'stillcrypt-confirm';
		this.confirmHint = this.confirmWrap.createDiv({
			cls: 'stillcrypt-hint',
			text: 'At least 12 characters. There is no way to recover a forgotten password, so keep it somewhere safe.',
		});
		this.mainEl = this.formEl.createEl('button', { cls: 'mod-cta stillcrypt-main', text: 'Lock' });
		this.actionsEl = this.formEl.createDiv({ cls: 'stillcrypt-actions' });
		const skip = this.actionsEl.createEl('button', { cls: 'stillcrypt-skip', text: 'Leave them as they are' });

		this.progressEl = root.createDiv({ cls: 'stillcrypt-progress' });
		const what = this.progressEl.createDiv({ cls: 'stillcrypt-progress-what' });
		this.phaseEl = what.createSpan();
		this.countEl = what.createSpan();
		this.fillEl = this.progressEl.createDiv({ cls: 'stillcrypt-bar' }).createDiv({ cls: 'stillcrypt-bar-fill' });
		this.fileEl = this.progressEl.createDiv({ cls: 'stillcrypt-hint' });
		this.footnoteEl = this.progressEl.createDiv({ cls: 'stillcrypt-hint' });
		const cancel = this.progressEl.createEl('button', { cls: 'stillcrypt-cancel', text: 'Cancel' });

		this.registerDomEvent(this.mainEl, 'click', () => void this.onMain());
		this.registerDomEvent(skip, 'click', () => void this.onRecovery('skip'));
		this.registerDomEvent(cancel, 'click', () => this.plugin.session?.cancel('user'));
		this.registerDomEvent(this.passwordEl, 'input', () => {
			const session = this.plugin.session;
			if (session?.pendingNewPassword) {
				session.passwordEdited();
				this.confirmEl.value = '';
				this.render();
			}
		});
		for (const input of [this.passwordEl, this.confirmEl]) {
			this.registerDomEvent(input, 'keydown', (e) => {
				if (e.key === 'Enter' && !this.mainEl.disabled) void this.onMain();
			});
		}
	}

	private render(): void {
		const session = this.plugin.session;
		if (!session || !this.stateEl) return;
		const s = this.status;
		const recovery = this.plugin.recovery;
		const conflict = recovery !== null && recovery !== 'running';
		const recovering = recovery === 'running' || s?.state === 'recovering';
		const pending = session.pendingNewPassword;
		const setup = s?.state === 'setup';

		// Status line.
		let label: string;
		let counts: string;
		let dot: 'ok' | 'warn' | 'busy' | 'err' | null;
		if (this.busy) [label, counts, dot] = [this.busy.label, '', 'busy'];
		else if (conflict) [label, counts, dot] = ['Recovery needs you', `${files(recovery.conflicts.length)} changed during an interrupted operation`, 'err'];
		else if (recovering) [label, counts, dot] = ['Recovering', 'An interrupted operation is being finished', 'busy'];
		else if (!s) [label, counts, dot] = ['StillCrypt', '', null];
		else if (s.state === 'broken-config') [label, counts, dot] = ['stillcrypt.json needs fixing', 'Nothing can be locked or unlocked until then', 'err'];
		else if (s.state === 'setup') [label, counts, dot] = ['Not set up', `${files(s.plaintext)}, none encrypted yet`, null];
		else if (s.state === 'unlocked') [label, counts, dot] = ['Unlocked', `${files(s.plaintext)} in plaintext, none encrypted`, 'warn'];
		else if (s.state === 'locked') [label, counts, dot] = ['Locked', `${files(s.encrypted)} encrypted`, 'ok'];
		else [label, counts, dot] = ['Partly locked', `${s.encrypted} encrypted, ${s.plaintext} in plaintext`, 'warn'];
		this.stateEl.setText(label);
		this.countsEl.setText(counts);
		this.dotEl.className = `stillcrypt-dot${dot ? ` stillcrypt-dot-${dot}` : ''}`;

		// Cards.
		this.cardsEl.empty();
		if (s) {
			const notices = noticesFor({ status: s, rememberedSalt: this.plugin.settings.configSalt, recovery, pendingNewPassword: pending });
			for (const n of this.dismissals.visible(notices, conflict ? 'recovering' : s.state)) this.drawCard(n);
		}

		// Form.
		const showForm = !this.busy && recovery !== 'running';
		this.formEl.toggleClass('stillcrypt-hidden', !showForm);
		this.infoEl.toggleClass('stillcrypt-hidden', !(s?.state === 'unlocked' && !pending && !conflict));
		this.passwordLabel.setText(setup ? 'New password' : 'Password');
		this.confirmWrap.toggleClass('stillcrypt-hidden', !(setup || pending) || conflict);
		this.confirmHint.toggleClass('stillcrypt-hidden', !setup);
		this.errorEl.setText(this.error);
		this.errorEl.toggleClass('stillcrypt-hidden', this.error === '');
		// Leaving the files as they are can't finish a blocked recovery: offer only the password.
		this.actionsEl.toggleClass('stillcrypt-hidden', !conflict || recovery.blocked !== null);
		let main = 'Lock';
		if (conflict) main = 'Check with password';
		else if (recovering) main = 'Finish the interrupted operation';
		else if (setup) main = 'Set password and lock';
		else if (pending) main = 'Lock with the new password';
		else if (s?.state === 'locked') main = 'Unlock';
		this.mainEl.setText(main);
		this.mainEl.disabled = !s || s.state === 'broken-config';

		// Progress.
		this.progressEl.toggleClass('stillcrypt-hidden', !this.busy);
		this.renderProgress();
	}

	private drawCard(n: Card): void {
		const card = this.cardsEl.createDiv({ cls: `stillcrypt-card stillcrypt-card-${n.tone}`, attr: { 'data-notice': n.id } });
		card.createDiv({ cls: 'stillcrypt-card-icon', text: n.tone === 'info' ? 'i' : '!' });
		const body = card.createDiv();
		body.createSpan({ cls: 'stillcrypt-card-title', text: n.title });
		n.body.forEach((p, i) => {
			body.createEl('p', { text: p });
			if (i === 0 && n.list.length > 0) {
				const ul = body.createEl('ul');
				for (const item of n.list) ul.createEl('li', { text: item });
			}
		});
		if (n.closable) {
			const x = card.createEl('button', { cls: 'stillcrypt-card-close', attr: { 'aria-label': 'Dismiss' } });
			setIcon(x, 'x');
			x.addEventListener('click', () => {
				this.dismissals.close(n.id);
				this.render();
			});
		}
	}

	private renderProgress(): void {
		const b = this.busy;
		if (!b || !this.phaseEl) return;
		const e = b.event;
		const d = e ? describeProgress(b.op, e) : { phase: 'Preparing', count: '', file: '' };
		this.phaseEl.setText(d.phase);
		this.countEl.setText(d.count);
		this.fileEl.setText(d.file);
		this.fillEl.setCssProps({ '--stillcrypt-progress': `${((e ? progressFraction(e) : 0) * 100).toFixed(1)}%` });
		this.footnoteEl.setText(
			`Open notes were saved and closed, and reopen when this finishes. Editing a note now cancels the ${b.op === 'unlock' ? 'unlock' : 'lock'}.`,
		);
	}

	private async onMain(): Promise<void> {
		const session = this.plugin.session;
		const s = this.status;
		// this.busy is set before the first await below, so a second Enter or click while open notes are still
		// being saved can't start a second run (session.busy is only set once the session starts).
		if (!session || this.busy || session.busy || !s) return;
		const recovery = this.plugin.recovery;
		if (recovery !== null && recovery !== 'running') return this.onRecovery({ password: this.passwordEl.value });
		if (recovery === 'running' || s.state === 'recovering') return this.onRecovery(null);

		const pending = session.pendingNewPassword;
		const form = { password: this.passwordEl.value, confirm: s.state === 'setup' || pending ? this.confirmEl.value : '' };
		const unlocking = s.state === 'locked';
		this.error = '';
		this.busy = { label: unlocking ? 'Unlocking...' : pending ? 'Locking with the new password...' : 'Locking...', op: unlocking ? 'unlock' : 'lock', event: null };
		this.render();
		const outcome = await this.guarded(() =>
			session.main(s.state, form, (op, event) => {
				if (this.busy) this.busy = { ...this.busy, op: op === 'recover' ? this.busy.op : op, event };
				this.renderProgress();
			}),
		);
		this.afterMain(outcome);
		await this.refresh();
	}

	private afterMain(outcome: MainOutcome): void {
		const session = this.plugin.session!;
		// Passwords are cleared after every attempt, except while a new password waits to be typed again.
		if (session.pendingNewPassword) this.confirmEl.value = '';
		else {
			this.passwordEl.value = '';
			this.confirmEl.value = '';
		}
		switch (outcome.kind) {
			case 'locked':
				new Notice(`Locked ${files(outcome.encrypted)}.${outcome.newPassword ? ' New password set.' : ''}`);
				break;
			case 'unlocked': {
				let text = `Unlocked ${files(outcome.decrypted)}.`;
				if (outcome.renamed > 0) text += ` Carried ${outcome.renamed} renamed ${outcome.renamed === 1 ? 'link' : 'links'} back into the notes.`;
				if (outcome.footerReports.length > 0) text += ` Links changed while locked couldn't be carried back in: ${outcome.footerReports.join(', ')}.`;
				new Notice(text);
				break;
			}
			case 'recovery-conflict':
				this.plugin.recovery = { conflicts: outcome.paths, blocked: outcome.blocked };
				break;
			case 'error':
				this.error = outcome.message;
				break;
			case 'confirm-new-password':
				break;
		}
	}

	/** Finishes an interrupted operation: with the password, by leaving conflicts as they are, or plainly. */
	private async onRecovery(choice: { password: string } | 'skip' | null): Promise<void> {
		const session = this.plugin.session;
		if (!session || this.busy || session.busy) return;
		this.error = '';
		this.busy = { label: 'Finishing the interrupted operation...', op: 'recover', event: null };
		this.render();
		const outcome: RecoveryOutcome = await this.guarded(() => (choice === null ? session.recoverAtStartup() : session.resolveRecovery(choice)));
		this.passwordEl.value = '';
		this.plugin.applyRecovery(outcome);
		if (outcome.kind === 'error') this.error = outcome.message;
		await this.refresh();
	}

	/**
	 * Runs an operation with open notes saved and their tabs emptied (design section 11), and always ends the
	 * busy state. A note that can't be saved (a full disk, a file made read-only) stops it before it starts.
	 */
	private async guarded<T>(run: () => Promise<T>): Promise<T | { kind: 'error'; message: string }> {
		let restore: () => Promise<void>;
		try {
			restore = await guardOpenFiles(this.app);
		} catch (e) {
			this.busy = null;
			return { kind: 'error', message: `A note couldn't be saved, so nothing was changed: ${describeError(e, null)}` };
		}
		try {
			return await run();
		} finally {
			this.busy = null;
			await restore();
		}
	}

	async onClose(): Promise<void> {
		this.contentEl.empty();
	}
}
