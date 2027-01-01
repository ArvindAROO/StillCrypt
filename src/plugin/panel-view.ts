/**
 * The StillCrypt side panel (design section 13; the approved mockup, with the M4b and M5a decisions). It only
 * draws: what to show comes from status.ts and notices.ts, and every action goes through the session. After
 * every action the vault is scanned again, so the panel never takes its state from an outcome.
 */
import { ItemView, Modal, Notice, setIcon, setTooltip, type App, type WorkspaceLeaf } from 'obsidian';
import { isValidPattern } from '../core/config/config';
import { commitMessage, summarize } from '../core/git/changes';
import type { VaultSettings } from '../core/ops/settings';
import type { ProgressEvent } from '../core/txn/engine';
import { discardExtras, discardReason, gitFirstLine, gitHeadline, gitReason, pullReason, pushReason, type GitStatus } from './git-status';
import { shouldIdleLock } from './idle';
import { describeError, keptSentence, STALE_KEY } from './messages';
import { guardOpenFiles } from './note-guard';
import { Dismissals, gitNoticesFor, noticesFor, type Notice as Card } from './notices';
import { MAX_IDLE_MINUTES, parseIdleMinutes, rememberConfig, type PluginData } from './plugin-data';
import { describeProgress, progressFraction } from './progress';
import type { FormInput, MainOutcome, OpName, RecoveryOutcome } from './session';
import type { PanelState, VaultStatus } from './status';
import type StillCryptPlugin from './main';

export const VIEW_TYPE = 'stillcrypt-panel';

const files = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;

/**
 * An operation the panel started. `phase` is what a step says it is doing (Pull reports fetching, then merging;
 * the password check says so). `guarded`: open notes were saved and their tabs emptied for it.
 */
type Running = { kind: 'running'; label: string; op: OpName; event: ProgressEvent | null; phase?: string; guarded: boolean };

/**
 * What the panel is doing; null when idle. While it isn't null nothing else starts, so a second click can't start
 * a second operation: a settings save, Discard reading what it would discard (before its confirmation), or an
 * operation.
 */
type Activity = null | { kind: 'saving' } | { kind: 'reading' } | Running;

const GIT_OPS: ReadonlySet<OpName> = new Set(['commit', 'push', 'pull', 'discard']);
const commits = (n: number) => `${n} ${n === 1 ? 'commit' : 'commits'}`;

/**
 * Discard's confirmation (the approved mockup): resolves true only for the Discard button. It warns when dot files
 * (.obsidian/ and the like) are among the changes, and says how many changes outside the vault folder stay.
 */
function confirmDiscard(app: App, text: string, extras: { dots: string[]; outside: string }): Promise<boolean> {
	return new Promise((resolve) => {
		let decided = false;
		const modal = new (class extends Modal {
			onOpen(): void {
				this.titleEl.setText('Discard changes?');
				this.contentEl.createEl('p', { text });
				if (extras.dots.length > 0) {
					const card = this.contentEl.createDiv({ cls: 'stillcrypt-card stillcrypt-card-warn stillcrypt-discard-dots' });
					card.createDiv({ cls: 'stillcrypt-card-icon', text: '!' });
					const body = card.createDiv();
					body.createSpan({ cls: 'stillcrypt-card-title', text: 'Not only notes and attachments' });
					body.createEl('p', { text: 'These are discarded too:' });
					const list = body.createEl('ul');
					for (const line of extras.dots) list.createEl('li', { text: line });
				}
				if (extras.outside) this.contentEl.createEl('p', { cls: 'stillcrypt-discard-outside', text: extras.outside });
				const row = this.contentEl.createDiv({ cls: 'modal-button-container' });
				row.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close());
				row.createEl('button', { cls: 'mod-warning stillcrypt-discard-go', text: 'Discard' }).addEventListener('click', () => {
					decided = true;
					resolve(true);
					this.close();
				});
			}
			onClose(): void {
				this.contentEl.empty();
				if (!decided) resolve(false);
			}
		})(app);
		modal.open();
	});
}

const minutes = (n: number) => `${n} ${n === 1 ? 'minute' : 'minutes'}`;
const PASSWD_HINT = 'At least 12 characters.';

/**
 * The first pattern line stillcrypt.json would refuse, as the panel's message; null when all are fine.
 * Lines are trimmed and empty ones dropped (design section 13, M4b decisions).
 */
export function patternLines(text: string): { patterns: string[]; problem: string | null } {
	const patterns = text
		.split('\n')
		.map((l) => l.trim())
		.filter((l) => l !== '');
	const i = patterns.findIndex((p) => !isValidPattern(p));
	if (i < 0) return { patterns, problem: null };
	return {
		patterns,
		problem: `Not saved: line ${i + 1} (${patterns[i]}) must be relative to the vault, without "\\" or "..", and not start with "!". Use "Only these patterns" instead of "!".`,
	};
}

export class PanelView extends ItemView {
	private status: VaultStatus | null = null;
	private error = '';
	private activity: Activity = null;
	/** Patterns typed but refused, kept in the box until they are fixed or saved. */
	private patternsDraft: string | null = null;
	private readonly dismissals = new Dismissals();

	private stateEl!: HTMLElement;
	private dotEl!: HTMLElement;
	private countsEl!: HTMLElement;
	private cardsEl!: HTMLElement;
	private formEl!: HTMLElement;
	private infoEl!: HTMLElement;
	private passwordWrap!: HTMLElement;
	private passwordLabel!: HTMLElement;
	private passwordEl!: HTMLInputElement;
	private rememberedEl!: HTMLElement;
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
	private cancelEl!: HTMLButtonElement;

	private gitStatus: GitStatus | null = null;
	private gitError = '';
	/** Git's words from the last failed push, until the next commit or push. */
	private pushFailure: string | null = null;
	private gitEl!: HTMLDetailsElement;
	private gitSubEl!: HTMLElement;
	private gitCardsEl!: HTMLElement;
	private gitControlsEl!: HTMLElement;
	private gitFields!: HTMLFieldSetElement;
	private gitLineEl!: HTMLElement;
	private gitFilesWrap!: HTMLElement;
	private gitFilesToggle!: HTMLButtonElement;
	private gitFilesEl!: HTMLElement;
	private commitEl!: HTMLButtonElement;
	private pushWrapEl!: HTMLElement;
	private pushEl!: HTMLButtonElement;
	private gitMsgEl!: HTMLElement;
	private pullWrapEl!: HTMLElement;
	private pullEl!: HTMLButtonElement;
	private discardWrapEl!: HTMLElement;
	private discardEl!: HTMLButtonElement;
	/** The last pull's conflict copies, for the card, until it is closed or the next pull. */
	private copies: string[] = [];
	private pushFailEl!: HTMLElement;

	private vaultEl!: HTMLDetailsElement;
	private vaultSubEl!: HTMLElement;
	private vaultLockedEl!: HTMLElement;
	private vaultFields!: HTMLFieldSetElement;
	private linksEl!: HTMLInputElement;
	private tagsEl!: HTMLInputElement;
	private attachmentsEl!: HTMLInputElement;
	private modeEl!: HTMLSelectElement;
	private patternsEl!: HTMLTextAreaElement;
	private vaultMsgEl!: HTMLElement;

	private deviceEl!: HTMLDetailsElement;
	private rememberEl!: HTMLInputElement;
	private idleEl!: HTMLInputElement;
	private idleMinutesEl!: HTMLInputElement;
	private idleWaitEl!: HTMLElement;
	private idleMsgEl!: HTMLElement;
	private attachmentsCountEl!: HTMLElement;

	private passwdEl!: HTMLDetailsElement;
	private passwdWarnEl!: HTMLElement;
	private passwdWarnTextEl!: HTMLElement;
	private passwdFields!: HTMLFieldSetElement;
	private cpCurrentEl!: HTMLInputElement;
	private cpNewEl!: HTMLInputElement;
	private cpConfirmEl!: HTMLInputElement;
	private cpMsgEl!: HTMLElement;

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
		if (!session || this.running || session.busy) return this.render();
		try {
			this.status = await session.status();
			if (session.noteSalt(this.status.salt)) this.error = STALE_KEY;
			const next = rememberConfig(this.plugin.settings, this.status);
			if (next) await this.plugin.saveSettings(next);
		} catch (e) {
			this.status = null;
			this.error = e instanceof Error ? e.message : String(e);
		}
		// Lock and Unlock first: git can be slow in a big repository, and the Git section fills in after.
		this.render();
		try {
			this.gitStatus = await session.gitStatus({ skipHistory: this.plugin.settings.historyDismissed });
			this.gitError = '';
		} catch (e) {
			this.gitStatus = null;
			this.gitError = e instanceof Error ? e.message : String(e);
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
		this.passwordWrap = this.formEl.createDiv();
		this.passwordLabel = this.passwordWrap.createEl('label', { cls: 'stillcrypt-label', text: 'Password' });
		this.passwordEl = this.passwordWrap.createEl('input', { cls: 'stillcrypt-password', type: 'password', attr: { autocomplete: 'off' } });
		this.passwordLabel.setAttr('for', 'stillcrypt-password');
		this.passwordEl.id = 'stillcrypt-password';
		this.rememberedEl = this.formEl.createDiv({ cls: 'stillcrypt-remembered' });
		this.rememberedEl.createSpan({ text: 'Password remembered until Obsidian closes.' });
		const forget = this.rememberedEl.createEl('button', { cls: 'stillcrypt-forget', text: 'Forget it' });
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
		const cancel = (this.cancelEl = this.progressEl.createEl('button', { cls: 'stillcrypt-cancel', text: 'Cancel' }));

		this.buildGit(root);
		this.buildVaultSettings(root);
		this.buildDeviceSettings(root);
		this.buildPasswd(root);
		this.registerDomEvent(forget, 'click', () => {
			this.plugin.session?.forget();
			this.render();
		});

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
		const status = this.status;
		const recovery = this.plugin.recovery;
		const conflict = recovery !== null && recovery !== 'running';
		const recovering = recovery === 'running' || status?.state === 'recovering';
		const pending = session.pendingNewPassword;
		const setup = status?.state === 'setup';

		// Status line.
		let label: string;
		let counts: string;
		let dot: 'ok' | 'warn' | 'busy' | 'err' | null;
		if (this.running) [label, counts, dot] = [this.running.label, '', 'busy'];
		else if (conflict) [label, counts, dot] = ['Recovery needs you', `${files(recovery.conflicts.length)} changed during an interrupted operation`, 'err'];
		else if (recovering) [label, counts, dot] = ['Recovering', 'An interrupted operation is being finished', 'busy'];
		else if (!status) [label, counts, dot] = ['StillCrypt', '', null];
		else if (status.state === 'broken-config') [label, counts, dot] = ['stillcrypt.json needs fixing', 'Nothing can be locked or unlocked until then', 'err'];
		else if (status.state === 'setup') [label, counts, dot] = ['Not set up', `${files(status.plaintext)}, none encrypted yet`, null];
		else if (status.state === 'unlocked') [label, counts, dot] = ['Unlocked', `${files(status.plaintext)} in plaintext, none encrypted`, 'warn'];
		else if (status.state === 'locked') [label, counts, dot] = ['Locked', `${files(status.encrypted)} encrypted`, 'ok'];
		else [label, counts, dot] = ['Partly locked', `${status.encrypted} encrypted, ${status.plaintext} in plaintext`, 'warn'];
		this.stateEl.setText(label);
		this.countsEl.setText(counts);
		this.dotEl.className = `stillcrypt-dot${dot ? ` stillcrypt-dot-${dot}` : ''}`;

		// Cards.
		this.cardsEl.empty();
		if (status) {
			const configInHistory = this.gitStatus?.kind === 'repo' ? this.gitStatus.configInHistory : null;
			const notices = noticesFor({ status, rememberedSalt: this.plugin.settings.configSalt, recovery, pendingNewPassword: pending, configInHistory });
			for (const n of this.dismissals.visible(notices, conflict ? 'recovering' : status.state)) this.drawCard(n, this.cardsEl);
		}

		// Form. With the keys remembered there is nothing to type; setup and recovery still ask.
		const useKey = session.keyHeld && !conflict && !recovering && (status?.state === 'unlocked' || status?.state === 'locked' || status?.state === 'mixed');
		const showForm = !this.running && recovery !== 'running';
		this.formEl.toggleClass('stillcrypt-hidden', !showForm);
		this.passwordWrap.toggleClass('stillcrypt-hidden', useKey);
		this.rememberedEl.toggleClass('stillcrypt-hidden', !useKey);
		this.infoEl.toggleClass('stillcrypt-hidden', !(status?.state === 'unlocked' && !pending && !conflict && !useKey));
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
		else if (status?.state === 'locked') main = 'Unlock';
		this.mainEl.setText(main);
		this.mainEl.disabled = !status || status.state === 'broken-config' || this.saving;

		// Progress.
		this.progressEl.toggleClass('stillcrypt-hidden', !this.running);
		this.renderProgress();

		this.renderGit(status, conflict);
		this.renderVaultSettings(status, conflict || recovering);
		this.renderDeviceSettings();
		this.renderPasswd(status, conflict || recovering);
	}

	/** Something is going on, in the panel or the session: nothing else may start. */
	private get blocked(): boolean {
		return this.activity !== null || this.plugin.session?.busy === true;
	}

	private get running(): Running | null {
		return this.activity?.kind === 'running' ? this.activity : null;
	}

	/** A settings save is running: short, so it shows no progress, but it blocks every other action. */
	private get saving(): boolean {
		return this.activity?.kind === 'saving';
	}

	/** Starts showing an operation; the caller has checked `blocked`. */
	private start(op: OpName, label: string, guarded: boolean, phase?: string): void {
		this.activity = { kind: 'running', label, op, event: null, phase, guarded };
		this.render();
	}

	/** Sets a control's value only when nobody is typing in it, so a refresh never eats what's being typed. */
	private setIfIdle(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, apply: () => void): void {
		// While a save runs, the controls show what was just chosen; the refresh after it shows what was saved.
		if (el.ownerDocument.activeElement !== el && !this.saving) apply();
	}

	/** `more` adds to the words beside the toggle, under its hint. */
	private toggleRow(parent: HTMLElement, cls: string, title: string, hint: string, more?: (words: HTMLElement) => void): HTMLInputElement {
		const row = parent.createEl('label', { cls: 'stillcrypt-row' });
		const words = row.createDiv({ cls: 'stillcrypt-row-text' });
		words.createDiv({ text: title });
		words.createDiv({ cls: 'stillcrypt-hint', text: hint });
		more?.(words);
		return row.createEl('input', { cls: cls, type: 'checkbox' });
	}

	private section(root: HTMLElement, cls: string, title: string): { details: HTMLDetailsElement; sub: HTMLElement } {
		const details = root.createEl('details', { cls: `stillcrypt-section stillcrypt-${cls}` });
		const summary = details.createEl('summary', { text: title });
		return { details, sub: summary.createSpan({ cls: 'stillcrypt-sub' }) };
	}

	private staticCard(parent: HTMLElement, id: 'vault-locked' | 'passwd-warn', tone: Card['tone'], title: string, text: string): { card: HTMLElement; p: HTMLElement } {
		const card = parent.createDiv({ cls: `stillcrypt-card stillcrypt-card-${tone}`, attr: { 'data-notice': id } });
		card.createDiv({ cls: 'stillcrypt-card-icon', text: tone === 'info' ? 'i' : '!' });
		const body = card.createDiv();
		body.createSpan({ cls: 'stillcrypt-card-title', text: title });
		return { card, p: body.createEl('p', { text }) };
	}

	private buildVaultSettings(root: HTMLElement): void {
		const { details, sub } = this.section(root, 'vault-settings', 'This vault');
		this.vaultEl = details;
		this.vaultSubEl = sub;
		this.vaultLockedEl = this.staticCard(
			details,
			'vault-locked',
			'info',
			'Unlock to change these',
			'Locked files keep the settings they were locked with, so changes only take effect at a lock after an unlock.',
		).card;
		const fieldset = (this.vaultFields = details.createEl('fieldset', { cls: 'stillcrypt-vault-fields' }));
		this.linksEl = this.toggleRow(fieldset, 'stillcrypt-links', 'Keep backlinks working', "Lists each locked note's links in plaintext under it, so the graph and backlinks keep working.");
		this.tagsEl = this.toggleRow(fieldset, 'stillcrypt-tags', 'Keep tags working', "Lists each locked note's tags in plaintext too.");
		this.attachmentsEl = this.toggleRow(
			fieldset,
			'stillcrypt-attachments',
			'Encrypt attachments',
			'Also encrypts every non-Markdown file in scope: images, PDFs, canvases. They show as broken while locked.',
			(words) => (this.attachmentsCountEl = words.createDiv({ cls: 'stillcrypt-hint stillcrypt-attachments-count' })),
		);
		fieldset.createEl('label', { cls: 'stillcrypt-label', text: 'What gets encrypted', attr: { for: 'stillcrypt-mode' } });
		this.modeEl = fieldset.createEl('select', { cls: 'dropdown stillcrypt-mode' });
		this.modeEl.id = 'stillcrypt-mode';
		this.modeEl.createEl('option', { value: 'exclude', text: 'Everything except these patterns' });
		this.modeEl.createEl('option', { value: 'include', text: 'Only these patterns' });
		fieldset.createEl('label', { cls: 'stillcrypt-label', text: 'Patterns, one per line', attr: { for: 'stillcrypt-patterns' } });
		this.patternsEl = fieldset.createEl('textarea', { cls: 'stillcrypt-patterns' });
		this.patternsEl.id = 'stillcrypt-patterns';
		fieldset.createDiv({
			cls: 'stillcrypt-hint',
			text: 'Folder names or globs, relative to the vault, such as Public/ or Journal/*.md. Files Git ignores are left alone. Already locked files stay locked until the next unlock.',
		});
		this.vaultMsgEl = fieldset.createDiv({ cls: 'stillcrypt-hint stillcrypt-vault-msg' });

		// Each value is read when it changes, not when the save runs: a redraw in between would put it back.
		const footer = (key: 'links' | 'tags', el: HTMLInputElement) =>
			this.registerDomEvent(el, 'change', () => {
				const on = el.checked;
				void this.saveVault((v) => ({ ...v, footer: { ...v.footer, [key]: on } }));
			});
		footer('links', this.linksEl);
		footer('tags', this.tagsEl);
		this.registerDomEvent(this.attachmentsEl, 'change', () => {
			const on = this.attachmentsEl.checked;
			void this.saveVault((v) => ({ ...v, attachments: on }));
		});
		this.registerDomEvent(this.modeEl, 'change', () => {
			const mode = this.modeEl.value === 'include' ? 'include' : 'exclude';
			void this.saveVault((v) => ({ ...v, scope: { ...v.scope, mode } }));
		});
		this.registerDomEvent(this.patternsEl, 'change', () => {
			const { patterns, problem } = patternLines(this.patternsEl.value);
			if (problem) {
				this.patternsDraft = this.patternsEl.value;
				this.setVaultMessage(problem, true);
				return;
			}
			this.patternsDraft = null;
			void this.saveVault((v) => ({ ...v, scope: { ...v.scope, patterns } }));
		});
	}

	private setVaultMessage(text: string, bad: boolean): void {
		this.vaultMsgEl.setText(text);
		this.vaultMsgEl.toggleClass('stillcrypt-bad', bad);
	}

	private async saveVault(update: (v: VaultSettings) => VaultSettings): Promise<void> {
		const session = this.plugin.session;
		if (!session || this.blocked) return;
		this.activity = { kind: 'saving' };
		this.render();
		let outcome;
		try {
			outcome = await session.saveSettings(update);
		} finally {
			this.activity = null;
		}
		if (outcome.kind === 'saved') this.setVaultMessage('Saved to stillcrypt.json.', false);
		else this.setVaultMessage(outcome.message, true);
		await this.refresh();
	}

	private renderVaultSettings(s: VaultStatus | null, recovering: boolean): void {
		const v = s?.settings ?? null;
		this.vaultEl.toggleClass('stillcrypt-hidden', v === null);
		if (!s || !v) return;
		const unlocked = s.state === 'setup' || s.state === 'unlocked';
		const editable = unlocked && !this.blocked && !recovering;
		this.vaultSubEl.setText(unlocked ? 'saved in stillcrypt.json, the same on every device' : 'read-only while anything is locked');
		this.vaultFields.disabled = !editable;
		this.vaultLockedEl.toggleClass('stillcrypt-hidden', unlocked || this.running !== null || recovering);
		this.setIfIdle(this.linksEl, () => (this.linksEl.checked = v.footer.links));
		this.setIfIdle(this.tagsEl, () => (this.tagsEl.checked = v.footer.tags));
		this.setIfIdle(this.attachmentsEl, () => (this.attachmentsEl.checked = v.attachments));
		const more = unlocked && !v.attachments ? s.attachmentsOff : 0;
		this.attachmentsCountEl.setText(more > 0 ? `Turning this on encrypts ${more} more ${more === 1 ? 'file' : 'files'}.` : '');
		this.attachmentsCountEl.toggleClass('stillcrypt-hidden', more === 0);
		this.setIfIdle(this.modeEl, () => (this.modeEl.value = v.scope.mode));
		this.setIfIdle(this.patternsEl, () => (this.patternsEl.value = this.patternsDraft ?? v.scope.patterns.join('\n')));
	}

	private buildDeviceSettings(root: HTMLElement): void {
		const { details, sub } = this.section(root, 'device-settings', 'This device');
		this.deviceEl = details;
		sub.setText('not shared');
		this.rememberEl = this.toggleRow(details, 'stillcrypt-remember', 'Remember until Obsidian closes', "Keeps the key in memory so you aren't asked again until Obsidian quits.");
		this.idleEl = this.toggleRow(
			details,
			'stillcrypt-idle',
			'Lock after idle time',
			'Locks after this many minutes with no keyboard or mouse use in Obsidian. Needs "Remember".',
		);
		const row = details.createDiv({ cls: 'stillcrypt-inline' });
		// Text, not a number field: a number field takes 1e3, -10 and 1.5 as it is typed.
		this.idleMinutesEl = row.createEl('input', { cls: 'stillcrypt-idle-minutes', type: 'text', attr: { inputmode: 'numeric' } });
		row.createSpan({ cls: 'stillcrypt-hint', text: 'minutes' });
		this.idleMsgEl = details.createDiv({ cls: 'stillcrypt-hint stillcrypt-bad stillcrypt-idle-msg stillcrypt-hidden' });
		this.idleWaitEl = details.createDiv({
			cls: 'stillcrypt-hint stillcrypt-idle-wait',
			text: 'Idle lock starts once the password is remembered: lock or unlock with it once.',
		});

		this.registerDomEvent(this.rememberEl, 'change', () => {
			const on = this.rememberEl.checked;
			const settings = this.plugin.settings;
			if (this.plugin.session) this.plugin.session.remember = on;
			void this.saveDevice({ ...settings, remember: on, idleLock: on && settings.idleLock });
		});
		this.registerDomEvent(this.idleEl, 'change', () => void this.saveDevice({ ...this.plugin.settings, idleLock: this.idleEl.checked }));
		// Digits only, as they are typed; the range is checked when the field is left or Enter is pressed.
		this.registerDomEvent(this.idleMinutesEl, 'input', () => {
			const digits = this.idleMinutesEl.value.replace(/[^0-9]/g, '');
			if (digits !== this.idleMinutesEl.value) this.idleMinutesEl.value = digits;
		});
		this.registerDomEvent(this.idleMinutesEl, 'change', () => {
			const minutes = parseIdleMinutes(this.idleMinutesEl.value);
			const kept = this.plugin.settings.idleMinutes;
			this.idleMsgEl.setText(minutes === null ? `Idle time is 1 to ${MAX_IDLE_MINUTES} minutes. Kept ${kept}.` : '');
			this.idleMsgEl.toggleClass('stillcrypt-hidden', minutes !== null);
			if (minutes === null) this.idleMinutesEl.value = String(kept);
			else void this.saveDevice({ ...this.plugin.settings, idleMinutes: minutes });
		});
	}

	private async saveDevice(next: PluginData): Promise<void> {
		await this.plugin.saveSettings(next);
		this.render();
	}

	private renderDeviceSettings(): void {
		const device = this.plugin.settings;
		const session = this.plugin.session;
		this.rememberEl.checked = device.remember;
		this.idleEl.checked = device.idleLock;
		this.idleEl.disabled = !device.remember;
		this.idleMinutesEl.disabled = !device.idleLock;
		this.setIfIdle(this.idleMinutesEl, () => (this.idleMinutesEl.value = String(device.idleMinutes)));
		this.idleWaitEl.toggleClass('stillcrypt-hidden', !(device.remember && device.idleLock && !session?.keyHeld));
	}

	private buildPasswd(root: HTMLElement): void {
		const { details } = this.section(root, 'passwd', 'Change password');
		this.passwdEl = details;
		const warn = this.staticCard(details, 'passwd-warn', 'warn', 'Every locked file will be re-encrypted', '');
		this.passwdWarnEl = warn.card;
		this.passwdWarnTextEl = warn.p;
		const fieldset = (this.passwdFields = details.createEl('fieldset', { cls: 'stillcrypt-passwd-fields' }));
		const field = (cls: string, label: string) => {
			fieldset.createEl('label', { cls: 'stillcrypt-label', text: label, attr: { for: cls } });
			const input = fieldset.createEl('input', { cls, type: 'password', attr: { autocomplete: 'off' } });
			input.id = cls;
			this.registerDomEvent(input, 'keydown', (e) => {
				if (e.key === 'Enter') void this.onPasswd();
			});
			return input;
		};
		this.cpCurrentEl = field('stillcrypt-cp-current', 'Current password');
		this.cpNewEl = field('stillcrypt-cp-new', 'New password');
		this.cpConfirmEl = field('stillcrypt-cp-confirm', 'Confirm new password');
		this.cpMsgEl = fieldset.createDiv({ cls: 'stillcrypt-hint stillcrypt-cp-msg', text: PASSWD_HINT });
		const go = fieldset.createEl('button', { cls: 'mod-cta stillcrypt-cp-go', text: 'Change password' });
		this.registerDomEvent(go, 'click', () => void this.onPasswd());
	}

	private renderPasswd(s: VaultStatus | null, recovering: boolean): void {
		// Hidden until the vault has a password (design section 13).
		const hidden = !s || s.state === 'setup' || s.state === 'broken-config' || s.state === 'recovering' || recovering;
		this.passwdEl.toggleClass('stillcrypt-hidden', hidden);
		if (!s || hidden) return;
		const n = s.encrypted;
		this.passwdWarnEl.toggleClass('stillcrypt-hidden', n === 0);
		this.passwdWarnTextEl.setText(
			n === 1 ? 'The 1 locked file changes once, so your next commit includes it.' : `All ${n} locked files change once, so your next commit includes all of them.`,
		);
		this.passwdFields.disabled = this.blocked;
	}

	private async onPasswd(): Promise<void> {
		const session = this.plugin.session;
		if (!session || this.blocked || !this.status) return;
		const form = { current: this.cpCurrentEl.value, next: this.cpNewEl.value, confirm: this.cpConfirmEl.value };
		for (const el of [this.cpCurrentEl, this.cpNewEl, this.cpConfirmEl]) el.value = '';
		this.cpMsgEl.setText(PASSWD_HINT);
		this.cpMsgEl.removeClass('stillcrypt-bad');
		this.error = '';
		this.start('passwd', 'Changing the password...', true);
		const outcome = await this.guarded(() => session.changePassword(form, (op, event) => this.onProgress(op, event)));
		if (outcome.kind === 'changed') {
			this.cpMsgEl.setText('Password changed.');
			new Notice(outcome.reencrypted > 0 ? `Password changed. Re-encrypted ${files(outcome.reencrypted)}.` : 'Password changed.');
		} else {
			this.cpMsgEl.setText(outcome.message);
			this.cpMsgEl.addClass('stillcrypt-bad');
		}
		await this.refresh();
	}

	private buildGit(root: HTMLElement): void {
		const { details, sub } = this.section(root, 'git', 'Git');
		details.open = true;
		this.gitEl = details;
		this.gitSubEl = sub;
		this.gitCardsEl = details.createDiv({ cls: 'stillcrypt-git-cards' });
		this.gitControlsEl = details.createDiv({ cls: 'stillcrypt-git-controls' });
		const fieldset = (this.gitFields = this.gitControlsEl.createEl('fieldset', { cls: 'stillcrypt-git-fields' }));
		this.gitLineEl = fieldset.createDiv({ cls: 'stillcrypt-hint stillcrypt-git-line' });
		this.gitFilesWrap = fieldset.createDiv();
		this.gitFilesToggle = this.gitFilesWrap.createEl('button', { cls: 'stillcrypt-git-files-toggle', text: 'Show the commit message' });
		this.gitFilesEl = this.gitFilesWrap.createEl('ul', { cls: 'stillcrypt-git-files stillcrypt-hidden' });
		const buttons = fieldset.createDiv({ cls: 'stillcrypt-git-buttons' });
		this.commitEl = buttons.createDiv().createEl('button', { cls: 'stillcrypt-commit', text: 'Commit' });
		this.pullWrapEl = buttons.createDiv({ cls: 'stillcrypt-pull-wrap' });
		this.pullEl = this.pullWrapEl.createEl('button', { cls: 'stillcrypt-pull', text: 'Pull' });
		this.pushWrapEl = buttons.createDiv({ cls: 'stillcrypt-push-wrap' });
		this.pushEl = this.pushWrapEl.createEl('button', { cls: 'stillcrypt-push', text: 'Push' });
		// Outside the fieldset: Discard stays usable while the vault is unlocked (2026-12-31).
		this.discardWrapEl = details.createDiv({ cls: 'stillcrypt-discard-wrap' });
		this.discardEl = this.discardWrapEl.createEl('button', { cls: 'stillcrypt-discard', text: 'Discard changes' });
		this.gitMsgEl = details.createDiv({ cls: 'stillcrypt-git-msg' });
		this.pushFailEl = details.createDiv();

		this.registerDomEvent(this.gitFilesToggle, 'click', () => {
			const hide = !this.gitFilesEl.hasClass('stillcrypt-hidden');
			this.gitFilesEl.toggleClass('stillcrypt-hidden', hide);
			this.gitFilesToggle.setText(hide ? 'Show the commit message' : 'Hide the commit message');
		});
		this.registerDomEvent(this.commitEl, 'click', () => void this.onCommit());
		this.registerDomEvent(this.pushEl, 'click', () => void this.onPush());
		this.registerDomEvent(this.pullEl, 'click', () => void this.onPull());
		this.registerDomEvent(this.discardEl, 'click', () => void this.onDiscard());
	}

	/** Where Push sends: the upstream, or origin/<branch> on the first push. */
	private pushTarget(): string {
		const g = this.gitStatus;
		if (g?.kind !== 'repo') return 'the remote';
		return g.repo.upstream ?? `origin/${g.repo.branch ?? ''}`;
	}

	private renderGit(s: VaultStatus | null, conflict: boolean): void {
		const g = this.gitStatus;
		this.gitSubEl.setText(g ? gitHeadline(g) : '');
		this.gitCardsEl.empty();
		if (g && s) for (const n of this.dismissals.visible(gitNoticesFor(g, this.plugin.settings.historyDismissed, this.copies), conflict ? 'recovering' : s.state)) this.drawCard(n, this.gitCardsEl);
		const ctx = { state: s?.state ?? null, busy: this.blocked, conflict };
		const reason = this.gitError || (g ? gitReason(g, ctx) : 'Reading the Git repository...');
		const pushWhy = reason || (g ? pushReason(g) : '');
		const pullWhy = reason || (g ? pullReason(g) : '');
		const discardWhy = this.gitError || (g ? discardReason(g, ctx) : 'Reading the Git repository...');
		this.gitFields.disabled = reason !== '';
		this.tooltip(this.gitControlsEl, reason);
		this.pushEl.disabled = pushWhy !== '';
		this.tooltip(this.pushWrapEl, reason === '' ? pushWhy : '');
		this.pullEl.disabled = pullWhy !== '';
		this.tooltip(this.pullWrapEl, reason === '' ? pullWhy : '');
		this.discardEl.disabled = discardWhy !== '';
		this.tooltip(this.discardWrapEl, discardWhy);
		this.gitLineEl.setText(reason || (g ? gitFirstLine(g) : ''));
		const changes = !reason && g?.kind === 'repo' ? g.changes : [];
		this.gitFilesWrap.toggleClass('stillcrypt-hidden', changes.length === 0);
		this.gitFilesEl.empty();
		if (changes.length > 0) {
			const { subject, body } = commitMessage(changes);
			for (const line of [subject, '', ...body.split('\n')]) this.gitFilesEl.createEl('li', { text: line });
		}
		this.gitMsgEl.toggleClass('stillcrypt-hidden', this.gitMsgEl.getText() === '');
		this.pushFailEl.empty();
		if (this.pushFailure !== null) {
			const card = this.pushFailEl.createDiv({ cls: 'stillcrypt-card stillcrypt-card-err', attr: { 'data-notice': 'push-failed' } });
			card.createDiv({ cls: 'stillcrypt-card-icon', text: '!' });
			const body = card.createDiv();
			body.createSpan({ cls: 'stillcrypt-card-title', text: 'The push failed' });
			body.createEl('p', { text: 'Git said:' });
			body.createEl('pre', { cls: 'stillcrypt-git-says', text: this.pushFailure });
			const x = card.createEl('button', { cls: 'stillcrypt-card-close', attr: { 'aria-label': 'Dismiss' } });
			setIcon(x, 'x');
			x.addEventListener('click', () => {
				this.pushFailure = null;
				this.render();
			});
		}
	}

	/** A hover text on a wrapper (a disabled button gets no hover events of its own); none when there is nothing to say. */
	private tooltip(el: HTMLElement, text: string): void {
		if (text) setTooltip(el, text);
		else el.removeAttribute('aria-label');
	}

	private setGitMessage(text: string): void {
		this.gitMsgEl.setText(text);
	}

	private async onCommit(): Promise<void> {
		const session = this.plugin.session;
		if (!session || this.blocked) return;
		this.setGitMessage('');
		this.pushFailure = null;
		this.start('commit', 'Committing...', false);
		let outcome;
		try {
			outcome = await session.commit();
		} finally {
			this.activity = null;
		}
		if (outcome.kind === 'nothing') new Notice('Nothing to commit.');
		else if (outcome.kind === 'committed') {
			const n = outcome.tooLarge.length;
			const large = n > 0 ? ` ${files(n)} over 100 MiB ${n === 1 ? 'was' : 'were'} committed as plaintext: ${outcome.tooLarge.join(', ')}.` : '';
			new Notice(`Committed ${outcome.sha}: ${outcome.subject}.${large}`);
		} else this.setGitMessage(outcome.message);
		await this.refresh();
	}

	private async onPush(): Promise<void> {
		const session = this.plugin.session;
		if (!session || this.blocked) return;
		this.setGitMessage('');
		this.pushFailure = null;
		this.start('push', 'Pushing...', false);
		let outcome;
		try {
			outcome = await session.push();
		} finally {
			this.activity = null;
		}
		if (outcome.kind === 'pushed') new Notice(`Pushed ${outcome.commits} ${outcome.commits === 1 ? 'commit' : 'commits'} to ${outcome.target}.`);
		else if (outcome.kind === 'push-failed') this.pushFailure = outcome.gitSays;
		else this.setGitMessage(outcome.message);
		await this.refresh();
	}

	private async onPull(): Promise<void> {
		const session = this.plugin.session;
		if (!session || this.blocked) return;
		this.setGitMessage('');
		this.pushFailure = null;
		this.copies = [];
		this.start('pull', 'Pulling...', true);
		const outcome = await this.guarded(() =>
			session.pull((phase) => {
				if (this.running) this.activity = { ...this.running, phase };
				this.renderProgress();
			}),
		);
		if (outcome.kind === 'up-to-date') new Notice('Already up to date.');
		else if (outcome.kind === 'pulled') {
			const n = commits(outcome.commits);
			const kept = outcome.kept.length > 0 ? ` ${keptSentence(outcome.kept)}` : '';
			if (outcome.fastForward) new Notice(`${outcome.summary ? `Pulled ${n} from ${outcome.from}: ${outcome.summary}.` : `Pulled ${n} from ${outcome.from}.`}${kept}`);
			else {
				const k = outcome.copies.length;
				const made = k === 0 ? '' : k === 1 ? ' 1 file became a conflict copy.' : ` ${k} files became conflict copies.`;
				new Notice(`Merged ${n} from ${outcome.from}.${made}${kept}`);
			}
			this.copies = outcome.copies;
			if (outcome.copies.length > 0) this.dismissals.reopen('conflict-copies');
		} else if (outcome.kind === 'outside-conflicts') {
			this.copies = outcome.copies;
			if (outcome.copies.length > 0) this.dismissals.reopen('conflict-copies');
			this.setGitMessage(
				`Files outside the vault folder conflict: ${outcome.outside.join(', ')}. StillCrypt handled the vault's own files; resolve these in a terminal, then commit the merge.${outcome.kept.length > 0 ? ` ${keptSentence(outcome.kept)}` : ''}`,
			);
		} else this.setGitMessage(outcome.message);
		await this.refresh();
	}

	private async onDiscard(): Promise<void> {
		const session = this.plugin.session;
		if (!session || this.blocked || this.gitStatus?.kind !== 'repo') return;
		// Read now, not from the last refresh: Obsidian sends no events for .obsidian/, and that's what the card warns about.
		// Marked as reading so a second click meanwhile can't open a second confirmation.
		this.activity = { kind: 'reading' };
		let preview;
		try {
			preview = await session.discardPreview();
		} finally {
			this.activity = null;
			// A refresh during the read drew the Git buttons greyed; draw them again now.
			this.render();
		}
		if (preview.kind === 'error') {
			this.setGitMessage(preview.message);
			return;
		}
		if (preview.changes.length === 0) {
			new Notice('Nothing to discard.');
			return;
		}
		const text =
			this.status?.state === 'locked'
				? `Discard ${summarize(preview.changes)}? Changed and deleted files go back to the last commit; added files go to the system trash. Changes can't be brought back.`
				: "Discard every change since the last commit? The vault goes back to the last commit and ends up locked. Notes changed or deleted since then are lost, and new notes go to the system trash as plaintext. Changes can't be brought back.";
		if (!(await confirmDiscard(this.app, text, discardExtras(preview.changes, preview.outside)))) return;
		// Something may have started while the confirmation was open.
		if (this.blocked) return;
		this.setGitMessage('');
		this.pushFailure = null;
		this.start('discard', 'Discarding...', true, 'Discarding changes');
		const outcome = await this.guarded(() => session.discard());
		if (outcome.kind === 'nothing') new Notice('Nothing to discard.');
		else if (outcome.kind === 'discarded') {
			new Notice(outcome.summary ? `Discarded ${outcome.summary}.` : 'Discarded every change since the last commit. The vault is back at the last commit.');
		} else this.setGitMessage(outcome.message);
		await this.refresh();
	}

	private async onRestoreConfig(): Promise<void> {
		const session = this.plugin.session;
		if (!session || this.blocked) return;
		this.setGitMessage('');
		const outcome = await session.restoreConfig();
		if (outcome.kind === 'restored') new Notice(`Restored stillcrypt.json from commit ${outcome.sha}. Commit it to keep it.`);
		else this.setGitMessage(outcome.message);
		await this.refresh();
	}

	private onProgress(op: OpName, event: ProgressEvent): void {
		const running = this.running;
		if (running) this.activity = { ...running, op: op === 'recover' ? running.op : op, event };
		this.renderProgress();
	}

	private drawCard(n: Card, parent: HTMLElement): void {
		const card = parent.createDiv({ cls: `stillcrypt-card stillcrypt-card-${n.tone}`, attr: { 'data-notice': n.id } });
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
		if (n.action && n.actionLabel) {
			const button = body.createEl('button', { cls: 'stillcrypt-card-action', text: n.actionLabel });
			button.disabled = this.blocked;
			button.addEventListener('click', () => void this.onRestoreConfig());
		}
		if (n.closable) {
			const x = card.createEl('button', { cls: 'stillcrypt-card-close', attr: { 'aria-label': 'Dismiss' } });
			setIcon(x, 'x');
			x.addEventListener('click', () => {
				this.dismissals.close(n.id);
				if (n.id === 'conflict-copies') this.copies = [];
				// The history card closes for good on this device (design section 12, M5a decisions).
				if (n.id === 'history') void this.plugin.saveSettings({ ...this.plugin.settings, historyDismissed: true });
				this.render();
			});
		}
	}

	private renderProgress(): void {
		const running = this.running;
		if (!running || !this.phaseEl) return;
		const git = GIT_OPS.has(running.op);
		// Git can't be cancelled from the panel, and the password check is over in a moment.
		this.cancelEl.toggleClass('stillcrypt-hidden', git || !running.guarded);
		if (git) {
			// Git reports no sizes: no count and a full bar, and it can't be cancelled from the panel.
			const phase = running.phase ?? (running.op === 'commit' ? 'Committing' : running.op === 'push' ? `Pushing to ${this.pushTarget()}` : '');
			this.phaseEl.setText(phase);
			this.countEl.setText('');
			this.fileEl.setText('');
			this.fillEl.setCssProps({ '--stillcrypt-progress': '100%' });
			const guarded = 'Git is running. Open notes were saved and closed, and reopen when this finishes.';
			this.footnoteEl.setText(
				running.op === 'pull' ? `${guarded} The vault stays locked.` : running.op === 'discard' ? guarded : 'Git is running. The vault stays locked until it finishes.',
			);
			return;
		}
		const event = running.event;
		const shown = event ? describeProgress(running.op, event) : { phase: running.phase ?? 'Preparing', count: '', file: '' };
		this.phaseEl.setText(shown.phase);
		this.countEl.setText(shown.count);
		this.fileEl.setText(shown.file);
		this.fillEl.setCssProps({ '--stillcrypt-progress': `${((event ? progressFraction(event) : 0) * 100).toFixed(1)}%` });
		this.footnoteEl.setText(
			running.guarded ? `Open notes were saved and closed, and reopen when this finishes. Editing a note now cancels the ${running.op === 'unlock' ? 'unlock' : 'lock'}.` : '',
		);
	}

	private async onMain(): Promise<void> {
		const session = this.plugin.session;
		const s = this.status;
		// this.activity is set before the first await below, so a second Enter or click while the password is checked
		// or open notes are saved can't start a second run (session.busy is only set while the session works).
		if (!session || this.blocked || !s) return;
		const recovery = this.plugin.recovery;
		if (recovery !== null && recovery !== 'running') return this.onRecovery({ password: this.passwordEl.value });
		if (recovery === 'running' || s.state === 'recovering') return this.onRecovery(null);
		const pending = session.pendingNewPassword;
		await this.runMain(s.state, { password: this.passwordEl.value, confirm: s.state === 'setup' || pending ? this.confirmEl.value : '' });
	}

	/**
	 * Lock or unlock as the main button does; the caller has checked that nothing is running. The password is
	 * checked first, so a missing or wrong one never saves and empties the open tabs.
	 */
	private async runMain(state: PanelState, form: FormInput): Promise<MainOutcome> {
		const session = this.plugin.session!;
		const unlocking = state === 'locked';
		const op = unlocking ? 'unlock' : 'lock';
		this.error = '';
		this.start(op, 'Checking the password...', false, 'Checking the password');
		const checked = await session.check(state, form);
		let outcome: MainOutcome;
		if (checked.kind !== 'go') {
			this.activity = null;
			outcome = checked;
		} else {
			this.start(op, unlocking ? 'Unlocking...' : session.pendingNewPassword ? 'Locking with the new password...' : 'Locking...', true);
			outcome = await this.guarded(() => session.main(state, form, (o, event) => this.onProgress(o, event), checked.key));
		}
		this.afterMain(outcome);
		await this.refresh();
		return outcome;
	}

	/**
	 * Lock after idle time (design section 13, M4b decisions): the same lock as the button, with the remembered
	 * key, re-checked against a fresh status. A refused lock says why in a notice.
	 */
	async lockFromIdle(): Promise<void> {
		await this.refresh();
		const session = this.plugin.session;
		const s = this.status;
		const settings = this.plugin.settings;
		const check = { settings, keyHeld: session?.keyHeld ?? false, busy: this.blocked, state: s?.state ?? null, recovery: this.plugin.recovery, idleMs: Infinity };
		if (!session || !s || !shouldIdleLock(check)) return;
		new Notice(`StillCrypt is locking the vault after ${minutes(settings.idleMinutes)} without use.`);
		const outcome = await this.runMain(s.state, { password: '', confirm: '' });
		if (outcome.kind === 'error') new Notice(`StillCrypt could not lock after idle time: ${outcome.message}`);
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
		if (!session || this.blocked) return;
		this.error = '';
		this.start('recover', 'Finishing the interrupted operation...', true);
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
			this.activity = null;
			return { kind: 'error', message: `A note couldn't be saved, so nothing was changed: ${describeError(e, null)}` };
		}
		try {
			return await run();
		} finally {
			this.activity = null;
			await restore();
		}
	}

	async onClose(): Promise<void> {
		this.contentEl.empty();
	}
}
