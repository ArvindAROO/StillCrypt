import { $ } from '@wdio/globals';
import assert from 'node:assert/strict';
import 'wdio-obsidian-service';
import { cardShown, clickMain, waitForCard, errorText, freshVault, notesOnDisk, OTHER, PASSWORD, setUpAndLock, stateText, typePassword, unlock, waitForState } from '../helpers';

describe('a new password at lock (design section 13)', () => {
	before(async () => {
		await freshVault();
		await setUpAndLock();
		await unlock();
	});

	it('a different password shows the warning and the confirm field, and changes nothing', async () => {
		const before = notesOnDisk();
		await typePassword(OTHER);
		await clickMain();
		await waitForCard('new-password');
		assert.equal(await $('input.stillcrypt-confirm').isDisplayed(), true);
		assert.deepEqual(notesOnDisk(), before);
	});

	it('a confirmation that differs is refused', async () => {
		const before = notesOnDisk();
		await $('input.stillcrypt-confirm').setValue('typo typo typo');
		await clickMain();
		assert.equal(await errorText(), 'The two passwords differ.');
		assert.deepEqual(notesOnDisk(), before);
	});

	it('typing in the password field drops the warning', async () => {
		await $('input.stillcrypt-password').addValue('x');
		assert.equal(await cardShown('new-password'), false);
	});

	it('the matching confirmation locks under the new password', async () => {
		await typePassword(OTHER);
		await clickMain();
		await $('input.stillcrypt-confirm').setValue(OTHER);
		await clickMain();
		await waitForState('Locked');
		await typePassword(PASSWORD);
		await clickMain();
		assert.equal(await errorText(), 'Wrong password. Nothing was changed.');
		assert.equal(await stateText(), 'Locked');
		await unlock(OTHER);
	});
});
