import { $ } from '@wdio/globals';
import assert from 'node:assert/strict';
import 'wdio-obsidian-service';
import { clickMain, errorText, freshVault, openPanel, openSection, OTHER, PASSWORD, pause, setUpAndLock, textOf, typePassword, unlock } from '../helpers';

async function changePassword(current: string, next: string, confirm = next): Promise<string> {
	await openSection('passwd');
	await $('input.stillcrypt-cp-current').setValue(current);
	await $('input.stillcrypt-cp-new').setValue(next);
	await $('input.stillcrypt-cp-confirm').setValue(confirm);
	await $('button.stillcrypt-cp-go').click();
	await pause();
	const msg = $('.stillcrypt-cp-msg');
	await msg.waitUntil(async () => !/^At least 12 characters\.$/.test(String(await msg.getProperty('textContent'))), { timeout: 30_000 });
	return textOf('.stillcrypt-cp-msg');
}

describe('Change password (design section 11)', () => {
	it('hidden before setup', async () => {
		await freshVault();
		await openPanel();
		assert.equal(await $('details.stillcrypt-passwd').isDisplayed(), false);
	});

	it("changes a locked vault's password", async () => {
		await setUpAndLock();
		assert.match(await textOf('.stillcrypt-passwd'), /Every locked file will be re-encrypted/);
		assert.equal(await changePassword(PASSWORD, OTHER), 'Password changed.');
		await typePassword(PASSWORD);
		await clickMain();
		assert.equal(await errorText(), 'Wrong password. Nothing was changed.');
		await unlock(OTHER);
	});

	it('a wrong current password changes nothing', async () => {
		assert.equal(await changePassword(PASSWORD, 'yet another long one'), 'The current password is wrong. Nothing was changed.');
		assert.equal(await $('input.stillcrypt-cp-current').getValue(), '');
	});
});
