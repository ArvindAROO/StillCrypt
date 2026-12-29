import { $, browser } from '@wdio/globals';
import assert from 'node:assert/strict';
import 'wdio-obsidian-service';
import { freshVault } from '../helpers';

/**
 * Obsidian loads a hand-installed plugin even when its manifest's minAppVersion is newer than the app (checked
 * 2026-12-29), so StillCrypt checks for itself. This spec raises minAppVersion in Obsidian's copy of the
 * manifest, reloads the plugin, and expects it to refuse to work.
 */
describe('an Obsidian older than minAppVersion', () => {
	before(freshVault);

	it('the plugin does nothing but say which Obsidian it needs', async () => {
		// In Obsidian's memory only: the vault's plugin files are hard links to this repo's, so writing its manifest.json
		// would change the repo's own file.
		await browser.executeObsidian(async ({ app }) => {
			// Not in Obsidian's public types: the community plugin manager.
			const plugins = (app as unknown as {
				plugins: { manifests: Record<string, { minAppVersion: string }>; disablePlugin(id: string): Promise<void>; enablePlugin(id: string): Promise<void> };
			}).plugins;
			const m = plugins.manifests['stillcrypt'];
			if (!m) throw new Error('no stillcrypt manifest');
			await plugins.disablePlugin('stillcrypt');
			m.minAppVersion = '99.0.0';
			await plugins.enablePlugin('stillcrypt');
		});

		const hasSession = await browser.executeObsidian(({ app }) => {
			const p = (app as unknown as { plugins: { plugins: Record<string, { session?: unknown }> } }).plugins.plugins['stillcrypt'];
			return p !== undefined && p.session !== null && p.session !== undefined;
		});
		assert.equal(hasSession, false);

		await browser.executeObsidianCommand('stillcrypt:open-panel');
		const message = $('.stillcrypt-unavailable');
		await message.waitForDisplayed({ timeout: 10_000 });
		// textContent, not getText: the sidebar may still be opening, and getText reads text mid-animation as empty.
		assert.match(String(await message.getProperty('textContent')), /StillCrypt needs Obsidian 99\.0\.0 or newer; this is \d/);
		assert.equal(await $('button.stillcrypt-main').isExisting(), false);
	});
});
