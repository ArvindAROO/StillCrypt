/**
 * Lifecycle only (design section 5): the panel, the command and ribbon icon, recovery at startup, and
 * cancelling an operation when a note is edited mid-way. The plugin reaches the files through the M3 Node
 * file store on the vault folder (desktop only).
 */
import { apiVersion, debounce, FileSystemAdapter, Notice, Plugin, requireApiVersion } from 'obsidian';
import { nodeFileStore } from '../node/fs-store';
import { nodeHost } from '../node/host';
import { guardOpenFiles } from './note-guard';
import { PanelView, VIEW_TYPE } from './panel-view';
import { parsePluginData, type PluginData } from './plugin-data';
import { VaultSession, type RecoveryBlock, type RecoveryOutcome } from './session';

export default class StillCryptPlugin extends Plugin {
	session: VaultSession | null = null;
	/** Why the plugin can't work here, shown in the panel instead of the form; null when it can. */
	unavailable: string | null = null;
	settings: PluginData = parsePluginData(undefined);
	/** Recovery at startup: running, or waiting for the user because files changed. */
	recovery: null | 'running' | { conflicts: string[]; blocked: RecoveryBlock } = null;

	private readonly refreshSoon = debounce(() => this.refreshPanels(), 2000, true);

	async onload(): Promise<void> {
		this.settings = parsePluginData(await this.loadData());
		const adapter = this.app.vault.adapter;
		// Obsidian loads a hand-installed plugin even on an older app than minAppVersion (checked 2026-12-29), so
		// the plugin checks for itself before it can touch a file, rather than fail part-way on a missing API.
		if (!requireApiVersion(this.manifest.minAppVersion)) {
			this.unavailable = `StillCrypt needs Obsidian ${this.manifest.minAppVersion} or newer; this is ${apiVersion}. Update Obsidian to use it. Nothing was changed.`;
			new Notice(this.unavailable);
		} else if (adapter instanceof FileSystemAdapter) this.session = new VaultSession(nodeFileStore(adapter.getBasePath()), nodeHost());
		else this.unavailable = 'StillCrypt needs the desktop app.';

		this.registerView(VIEW_TYPE, (leaf) => new PanelView(leaf, this));
		this.addRibbonIcon('lock', 'Open StillCrypt', () => void this.openPanel());
		this.addCommand({ id: 'open-panel', name: 'Open panel', callback: () => void this.openPanel() });

		const changed = () => this.vaultChanged();
		this.registerEvent(this.app.vault.on('modify', changed));
		this.registerEvent(this.app.vault.on('create', changed));
		this.registerEvent(this.app.vault.on('delete', changed));
		this.registerEvent(this.app.vault.on('rename', changed));

		this.app.workspace.onLayoutReady(() => void this.recoverAtStartup());
	}

	onunload(): void {
		this.session?.cancel('user');
	}

	async saveSettings(next: PluginData): Promise<void> {
		this.settings = next;
		await this.saveData(next);
	}

	/** Opens the panel in the right sidebar, or shows and refreshes it if it is open already. */
	async openPanel(): Promise<void> {
		const { workspace } = this.app;
		let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0] ?? null;
		if (!leaf) {
			leaf = workspace.getRightLeaf(false);
			if (!leaf) return;
			await leaf.setViewState({ type: VIEW_TYPE, active: true });
		}
		await workspace.revealLeaf(leaf);
		if (leaf.view instanceof PanelView) await leaf.view.refresh();
	}

	applyRecovery(outcome: RecoveryOutcome): void {
		this.recovery = outcome.kind === 'conflict' ? { conflicts: outcome.paths, blocked: outcome.blocked } : null;
		if (outcome.kind === 'rolled-forward' || outcome.kind === 'rolled-back') new Notice('StillCrypt finished an interrupted operation.');
	}

	/** Recovery runs before the panel accepts anything (design section 11, ATM-3). */
	private async recoverAtStartup(): Promise<void> {
		if (!this.session) return;
		this.recovery = 'running';
		await this.refreshPanels();
		// Tabs restored at startup may show files recovery is about to swap: guard them only when it will.
		// A tab that can't be saved here holds nothing unsaved (nothing was typed yet), so recovery goes ahead.
		const restore = (await this.session.hasUnfinishedOperation()) ? await guardOpenFiles(this.app).catch(() => null) : null;
		let outcome: RecoveryOutcome;
		try {
			outcome = await this.session.recoverAtStartup();
		} finally {
			if (restore) await restore();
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

	private async refreshPanels(): Promise<void> {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
			if (leaf.view instanceof PanelView) await leaf.view.refresh();
		}
	}
}
