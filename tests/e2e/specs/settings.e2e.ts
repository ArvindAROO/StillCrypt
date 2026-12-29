import { $, browser } from '@wdio/globals';
import assert from 'node:assert/strict';
import 'wdio-obsidian-service';
import { freshVault, openSection, readVaultFile, refreshPanels, setUpAndLock, textOf, unlock } from '../helpers';

const config = () => JSON.parse(readVaultFile('stillcrypt.json').toString('utf8')) as { footer: { links: boolean }; scope: { patterns: string[] } };

describe('This vault settings (design section 13, M4b decisions)', () => {
	before(async () => {
		await freshVault();
		await setUpAndLock();
	});

	it('read-only while locked, with a note to unlock first', async () => {
		await openSection('vault-settings');
		assert.equal(await $('fieldset.stillcrypt-vault-fields').getProperty('disabled'), true);
		assert.match(await textOf('.stillcrypt-vault-settings'), /Unlock to change these/);
	});

	it('turning links off saves stillcrypt.json', async () => {
		await unlock();
		await $('input.stillcrypt-links').click();
		await browser.waitUntil(async () => (await textOf('.stillcrypt-vault-msg')) !== '', { timeout: 10_000, timeoutMsg: 'no save message' });
		assert.equal(await textOf('.stillcrypt-vault-msg'), 'Saved to stillcrypt.json.');
		assert.equal(config().footer.links, false);
	});

	it('an invalid pattern is named and not saved', async () => {
		const before = config().scope.patterns;
		await $('textarea.stillcrypt-patterns').setValue('Public/**\n../x');
		// Leave the box without touching another control (which would save and replace the message).
		await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
		await browser.waitUntil(async () => /Not saved: line 2/.test(await textOf('.stillcrypt-vault-msg')), { timeout: 10_000 });
		assert.deepEqual(config().scope.patterns, before);
	});

	it('typing in patterns survives a refresh', async () => {
		const box = $('textarea.stillcrypt-patterns');
		await box.setValue('Journal/**');
		await refreshPanels();
		assert.equal(await box.getValue(), 'Journal/**');
	});
});
