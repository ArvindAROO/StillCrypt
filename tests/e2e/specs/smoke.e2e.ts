import { browser } from '@wdio/globals';
import assert from 'node:assert/strict';
import 'wdio-obsidian-service';

describe('StillCrypt in Obsidian', () => {
	before(async () => {
		await browser.reloadObsidian({ vault: 'tests/e2e/vaults/basic' });
	});

	it('loads as a community plugin', async () => {
		const loaded = await browser.executeObsidian(({ app }) => {
			const plugins = (app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins.plugins;
			return Boolean(plugins['stillcrypt']);
		});
		assert.equal(loaded, true);
	});

	it('opens its panel by itself the first time it runs in a vault, and remembers that it did', async () => {
		await browser.waitUntil(() => browser.executeObsidian(({ app }) => app.workspace.getLeavesOfType('stillcrypt-panel').length > 0), {
			timeout: 15_000,
			timeoutMsg: 'the panel never opened',
		});
		const welcomed = await browser.executeObsidian(({ app }) => {
			const p = (app as unknown as { plugins: { plugins: Record<string, { settings: { welcomed: boolean } }> } }).plugins.plugins['stillcrypt'];
			return p?.settings.welcomed;
		});
		assert.equal(welcomed, true);
	});
});
