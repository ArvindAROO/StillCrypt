import { browser } from '@wdio/globals';
import assert from 'node:assert/strict';
import 'wdio-obsidian-service';

describe('StillCrypt in Obsidian', () => {
	it('loads as a community plugin', async () => {
		await browser.reloadObsidian({ vault: 'tests/e2e/vaults/basic' });
		const loaded = await browser.executeObsidian(({ app }) => {
			const plugins = (app as unknown as { plugins: { plugins: Record<string, unknown> } }).plugins.plugins;
			return Boolean(plugins['stillcrypt']);
		});
		assert.equal(loaded, true);
	});
});
