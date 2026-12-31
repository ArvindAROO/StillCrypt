/** Shared steps for the end-to-end specs. E2E_SLOW_MS pauses after each step, to watch the window. */
import { $, browser } from '@wdio/globals';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { obsidianPage } from 'wdio-obsidian-service';

export const PASSWORD = 'correct horse battery staple';
export const OTHER = 'another long password';
const SLOW = Number(process.env.E2E_SLOW_MS || 0);

export const pause = (): Promise<unknown> => (SLOW > 0 ? browser.pause(SLOW) : Promise.resolve());

/** A fresh copy of the fixture vault, with the plugin enabled. */
export async function freshVault(): Promise<void> {
	await browser.reloadObsidian({ vault: 'tests/e2e/vaults/basic' });
	await closeStartupDialogs();
	await pause();
}

/**
 * Obsidian can open a dialog of its own at startup (seen on 1.13.4), which would sit over the panel. Close
 * any, naming each in the log, so a dialog that matters is still seen.
 */
export async function closeStartupDialogs(): Promise<void> {
	await browser.pause(1000);
	const titles = await browser.execute(() => {
		const names: string[] = [];
		for (const m of Array.from(document.querySelectorAll('.modal-container'))) {
			names.push((m.querySelector('.modal-title')?.textContent ?? m.textContent ?? '').trim().slice(0, 80));
			m.querySelector<HTMLElement>('.modal-close-button')?.click();
		}
		return names;
	});
	for (const t of titles) console.log(`closed an Obsidian dialog at startup: "${t}"`);
}

export async function openPanel(): Promise<void> {
	await browser.executeObsidianCommand('stillcrypt:open-panel');
	await $('.stillcrypt-panel').waitForExist({ timeout: 10_000 });
	await pause();
}

export async function typePassword(password: string, confirm?: string): Promise<void> {
	await $('input.stillcrypt-password').setValue(password);
	if (confirm !== undefined) await $('input.stillcrypt-confirm').setValue(confirm);
	await pause();
}

export async function clickMain(): Promise<void> {
	await $('button.stillcrypt-main').click();
	await pause();
}

export async function stateText(): Promise<string> {
	return $('.stillcrypt-state').getText();
}

export async function waitForState(label: string): Promise<void> {
	await browser.waitUntil(async () => (await stateText()) === label, { timeout: 30_000, timeoutMsg: `panel never said "${label}"` });
	await pause();
}

export async function errorText(): Promise<string> {
	const e = $('.stillcrypt-error');
	await e.waitForDisplayed({ timeout: 10_000 });
	return e.getText();
}

/** Waits for a card: it appears once the operation behind it has finished. */
export async function waitForCard(id: string): Promise<void> {
	await $(`.stillcrypt-card[data-notice="${id}"]`).waitForExist({ timeout: 30_000 });
	await pause();
}

export async function cardShown(id: string): Promise<boolean> {
	return $(`.stillcrypt-card[data-notice="${id}"]`).isExisting();
}

/** Set up the vault's first password and lock it. */
export async function setUpAndLock(password = PASSWORD): Promise<void> {
	await openPanel();
	await typePassword(password, password);
	await clickMain();
	await waitForState('Locked');
}

export async function unlock(password = PASSWORD): Promise<void> {
	await typePassword(password);
	await clickMain();
	await waitForState('Unlocked');
}

export function vaultPath(): string {
	return obsidianPage.getVaultPath();
}

export function readVaultFile(path: string): Buffer {
	return readFileSync(join(vaultPath(), path));
}

/** Every Markdown note in the vault, by path. */
export function notesOnDisk(): Map<string, Buffer> {
	const root = vaultPath();
	const out = new Map<string, Buffer>();
	const walk = (dir: string) => {
		for (const name of readdirSync(dir)) {
			if (name.startsWith('.')) continue;
			const p = join(dir, name);
			if (statSync(p).isDirectory()) walk(p);
			else if (name.endsWith('.md')) out.set(relative(root, p).split('\\').join('/'), readFileSync(p));
		}
	};
	walk(root);
	return out;
}

/** The fixture's notes as they are in the repo. */
export function fixtureNotes(): Map<string, Buffer> {
	const root = 'tests/e2e/vaults/basic';
	const out = new Map<string, Buffer>();
	const walk = (dir: string) => {
		for (const name of readdirSync(dir)) {
			const p = join(dir, name);
			if (statSync(p).isDirectory()) walk(p);
			else if (name.endsWith('.md')) out.set(relative(root, p).split('\\').join('/'), readFileSync(p));
		}
	};
	walk(root);
	return out;
}

type PluginHandle = { checkIdle(now: number): Promise<void>; refreshPanels(): Promise<void>; settings: { welcomed: boolean } };

/** Runs the plugin's idle check as if `now` were the time (a test can't wait 15 minutes). */
export async function checkIdle(now: number): Promise<void> {
	await browser.executeObsidian(async ({ app }, at) => {
		const p = (app as unknown as { plugins: { plugins: Record<string, PluginHandle> } }).plugins.plugins['stillcrypt'];
		if (!p) throw new Error('no stillcrypt plugin');
		await p.checkIdle(at);
	}, now);
	await pause();
}

/** What a vault event does about 2 s later: every open panel re-reads the vault and redraws. */
export async function refreshPanels(): Promise<void> {
	await browser.executeObsidian(async ({ app }) => {
		const p = (app as unknown as { plugins: { plugins: Record<string, PluginHandle> } }).plugins.plugins['stillcrypt'];
		if (!p) throw new Error('no stillcrypt plugin');
		await p.refreshPanels();
	});
}

/** Opens one of the panel's collapsible sections. */
export async function openSection(name: 'vault-settings' | 'device-settings' | 'passwd' | 'git'): Promise<void> {
	const d = $(`details.stillcrypt-${name}`);
	await d.waitForExist({ timeout: 10_000 });
	if (!(await d.getProperty('open'))) await d.$('summary').click();
	await pause();
}

/** textContent, not getText: the sidebar may still be animating, and getText reads that as empty. */
export async function textOf(selector: string): Promise<string> {
	return String(await $(selector).getProperty('textContent'));
}

/** Waits for an Obsidian notice (top right) whose text matches. */
export async function waitForNotice(text: RegExp): Promise<void> {
	let seen: string[] = [];
	try {
		await browser.waitUntil(
			async () => {
				seen = await browser.execute(() => Array.from(document.querySelectorAll('.notice')).map((n) => n.textContent ?? ''));
				return seen.some((t) => text.test(t));
			},
			{ timeout: 15_000 },
		);
	} catch {
		throw new Error(`no notice matching ${String(text)}; seen: ${JSON.stringify(seen)}`);
	}
	await pause();
}
