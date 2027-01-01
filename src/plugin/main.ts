/**
 * Lifecycle only (design section 5): the panel, the command and ribbon icon, recovery at startup, cancelling
 * an operation when a note is edited mid-way, counting input for idle lock, and opening the panel on the
 * first run. The plugin reaches the files through the M3 Node file store on the vault folder (desktop only).
 */
import { apiVersion, debounce, FileSystemAdapter, Notice, Plugin, requireApiVersion } from 'obsidian';
import { nodeFileStore } from '../node/fs-store';
import { nodeGitRunner } from '../node/git-runner';
import { withGitIgnored } from '../node/git-ignored';
import { nodeHost } from '../node/host';
import { IdleClock, shouldIdleLock } from './idle';
import { describeError } from './messages';
import { guardOpenFiles } from './note-guard';
import { PanelView, VIEW_TYPE } from './panel-view';
import { parsePluginData, type PluginData } from './plugin-data';
import { VaultSession, type RecoveryOutcome, type RecoveryState } from './session';

export default class StillCryptPlugin extends Plugin {
	session: VaultSession | null = null;
	/** Why the plugin can't work here, shown in the panel instead of the form; null when it can. */
	unavailable: string | null = null;
	settings: PluginData = parsePluginData(undefined);
	recovery: RecoveryState = null;

	private readonly refreshSoon = debounce(() => this.refreshPanels(), 2000, true);
	/** Public for the end-to-end tests. */
	readonly idle = new IdleClock(Date.now());
	private readonly listened = new Set<Window>();
	private idleChecking = false;

	async onload(): Promise<void> {
		this.settings = parsePluginData(await this.loadData());
		const adapter = this.app.vault.adapter;
		// Obsidian loads a hand-installed plugin even on an older app than minAppVersion (checked 2026-12-29), so
		// the plugin checks for itself before it can touch a file, rather than fail part-way on a missing API.
		if (!requireApiVersion(this.manifest.minAppVersion)) {
			this.unavailable = `StillCrypt needs Obsidian ${this.manifest.minAppVersion} or newer; this is ${apiVersion}. Update Obsidian to use it. Nothing was changed.`;
			new Notice(this.unavailable);
		} else if (adapter instanceof FileSystemAdapter) {
			const root = adapter.getBasePath();
			// Discard puts new files in the system trash; if the trash refuses one, nothing is discarded (decision 3).
			const trash = async (path: string): Promise<void> => {
				if (!(await adapter.trashSystem(path))) throw new Error("the system trash refused it");
			};
			const git = nodeGitRunner(root);
			this.session = new VaultSession(withGitIgnored(nodeFileStore(root), git), nodeHost(), git, trash);
		}
		else this.unavailable = 'StillCrypt needs the desktop app.';
		if (this.session) this.session.remember = this.settings.remember;

		this.registerView(VIEW_TYPE, (leaf) => new PanelView(leaf, this));
		this.addRibbonIcon('lock', 'Open StillCrypt', () => void this.openPanel());
		this.addCommand({ id: 'open-panel', name: 'Open panel', callback: () => void this.openPanel() });

		const changed = () => this.vaultChanged();
		this.registerEvent(this.app.vault.on('modify', changed));
		this.registerEvent(this.app.vault.on('create', changed));
		this.registerEvent(this.app.vault.on('delete', changed));
		this.registerEvent(this.app.vault.on('rename', changed));

		// Idle lock counts keyboard, mouse and wheel input in every Obsidian window, popouts included: those open
		// later, and those already open when the plugin is turned on. Capture, so a handler that stops an event
		// can't hide it, which could otherwise lock the vault under someone typing.
		const touch = () => this.idle.touch(Date.now());
		const listen = (win: Window) => {
			if (this.listened.has(win)) return;
			this.listened.add(win);
			for (const type of ['keydown', 'mousedown', 'mousemove', 'wheel'] as const) this.registerDomEvent(win, type, touch, { capture: true, passive: true });
		};
		listen(window);
		this.registerEvent(this.app.workspace.on('window-open', (w) => listen(w.win)));
		this.registerEvent(this.app.workspace.on('window-close', (w) => this.listened.delete(w.win)));
		this.registerInterval(window.setInterval(() => void this.checkIdle(), 15_000));

		this.app.workspace.onLayoutReady(() => {
			this.app.workspace.iterateAllLeaves((leaf) => listen(leaf.view.containerEl.win));
			void this.recoverAtStartup().then(() => this.welcome());
		});
	}

	onunload(): void {
		this.session?.cancel('user');
		this.session?.forget();
	}

	/**
	 * Lock after idle time (design section 13, M4b decisions). Cheap checks first; then one status read, so a
	 * locked vault doesn't pop the panel open; then the panel locks as its button does. One try per idle period.
	 * Public so the end-to-end tests can pass a time in the future.
	 */
	async checkIdle(now = Date.now()): Promise<void> {
		const session = this.session;
		if (!session || this.idleChecking) return;
		const base = { settings: this.settings, keyHeld: session.keyHeld, busy: session.busy, recovery: this.recovery, idleMs: this.idle.idleFor(now) };
		if (!shouldIdleLock({ ...base, state: 'unlocked' })) return;
		this.idleChecking = true;
		try {
			this.idle.touch(now);
			const status = await session.status().catch(() => null);
			if (!shouldIdleLock({ ...base, state: status?.state ?? null })) return;
			const view = await this.openPanel();
			await view?.lockFromIdle();
		} finally {
			this.idleChecking = false;
		}
	}

	/** The first time the plugin runs in this vault, the panel opens by itself, so it can be found even with the ribbon hidden. */
	private async welcome(): Promise<void> {
		if (this.settings.welcomed) return;
		// Saved first: the panel's first read waits on git, and the welcome happens once either way.
		await this.saveSettings({ ...this.settings, welcomed: true });
		await this.openPanel();
	}

	async saveSettings(next: PluginData): Promise<void> {
		this.settings = next;
		await this.saveData(next);
	}

	/** Opens the panel in the right sidebar, or shows and refreshes it if it is open already. */
	async openPanel(): Promise<PanelView | null> {
		const { workspace } = this.app;
		let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0] ?? null;
		if (!leaf) {
			leaf = workspace.getRightLeaf(false);
			if (!leaf) return null;
			await leaf.setViewState({ type: VIEW_TYPE, active: true });
		}
		await workspace.revealLeaf(leaf);
		if (!(leaf.view instanceof PanelView)) return null;
		await leaf.view.refresh();
		return leaf.view;
	}

	applyRecovery(outcome: RecoveryOutcome): void {
		this.recovery = outcome.kind === 'conflict' ? { conflicts: outcome.paths, blocked: outcome.blocked } : null;
		if (outcome.kind === 'rolled-forward' || outcome.kind === 'rolled-back') new Notice('StillCrypt finished an interrupted operation.');
	}

	/** Recovery runs before the panel accepts anything (design section 11, ATM-3). */
	private async recoverAtStartup(): Promise<void> {
		if (!this.session) return;
		this.recovery = 'running';
		let outcome: RecoveryOutcome;
		// Everything after 'running' is inside the try: a read that throws ends as an error, never stuck on "Recovering".
		try {
			await this.refreshPanels();
			// Tabs restored at startup may show files recovery is about to swap: guard them only when it will.
			// A tab that can't be saved here holds nothing unsaved (nothing was typed yet), so recovery goes ahead.
			const restore = (await this.session.hasUnfinishedOperation()) ? await guardOpenFiles(this.app).catch(() => null) : null;
			try {
				outcome = await this.session.recoverAtStartup();
			} finally {
				if (restore) await restore();
			}
		} catch (e) {
			outcome = { kind: 'error', message: describeError(e, null) };
		}
		this.applyRecovery(outcome);
		if (outcome.kind === 'error') new Notice(`StillCrypt couldn't finish an interrupted operation: ${outcome.message}`);
		if (outcome.kind === 'conflict') await this.openPanel();
		await this.refreshPanels();
	}

	/** An edit while an operation runs cancels it (ATM-5); otherwise an open panel re-reads the vault soon. */
	private vaultChanged(): void {
		if (this.session?.busy) this.session.cancel('edited');
		else this.refreshSoon();
	}

	async refreshPanels(): Promise<void> {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
			if (leaf.view instanceof PanelView) await leaf.view.refresh();
		}
	}
}
