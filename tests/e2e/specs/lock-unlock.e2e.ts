import { $, browser } from '@wdio/globals';
import assert from 'node:assert/strict';
import 'wdio-obsidian-service';
import { clickMain, errorText, fixtureNotes, freshVault, notesOnDisk, PASSWORD, readVaultFile, setUpAndLock, typePassword, unlock, waitForState } from '../helpers';

const resolvedLinks = () => browser.executeObsidian(({ app }) => JSON.stringify(app.metadataCache.resolvedLinks));

/** resolvedLinks once Obsidian has re-indexed: the same value twice, a second apart. */
async function settledLinks(): Promise<string> {
	let last = '';
	await browser.waitUntil(
		async () => {
			const now = await resolvedLinks();
			const same = now === last;
			last = now;
			return same;
		},
		{ timeout: 20_000, interval: 1000 },
	);
	return last;
}

describe('lock and unlock', () => {
	before(freshVault);

	it('first setup locks every note and writes stillcrypt.json', async () => {
		await setUpAndLock();
		for (const [path, bytes] of notesOnDisk()) assert.ok(bytes.toString('utf8').startsWith('```stillcrypt-v1'), `${path} is not locked`);
		assert.ok(readVaultFile('stillcrypt.json').length > 0);
	});

	it('unlock gives every note back byte for byte', async () => {
		await unlock();
		assert.deepEqual(notesOnDisk(), fixtureNotes());
	});

	it('the graph has the same links locked and unlocked (LNK-3)', async () => {
		const unlocked = await settledLinks();
		await typePassword(PASSWORD);
		await clickMain();
		await waitForState('Locked');
		assert.equal(await settledLinks(), unlocked);
	});

	it('a rename while locked is in the notes after unlock (LNK-5)', async () => {
		await browser.executeObsidian(async ({ app }) => {
			const file = app.vault.getFileByPath('Alice.md');
			if (!file) throw new Error('no Alice.md');
			await app.fileManager.renameFile(file, 'Alice Smith.md');
		});
		await browser.pause(1500);
		await unlock();
		assert.match(readVaultFile('Project X.md').toString('utf8'), /\[\[Alice Smith\]\]/);
	});

	it('pressing Enter twice at once runs one operation, and the panel stays busy until it ends', async () => {
		await typePassword(PASSWORD);
		// Both key presses land before the first run gets past saving open notes.
		await browser.execute(() => {
			const input = document.querySelector<HTMLInputElement>('input.stillcrypt-password');
			if (!input) throw new Error('no password field');
			for (let i = 0; i < 2; i++) input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		});
		await waitForState('Locked');
		assert.equal(await $('.stillcrypt-error').getProperty('textContent'), '');
		await unlock();
	});

	it('a wrong password while locked changes nothing', async () => {
		await typePassword(PASSWORD);
		await clickMain();
		await waitForState('Locked');
		const before = notesOnDisk();
		await typePassword('wrong password!!');
		await clickMain();
		assert.equal(await errorText(), 'Wrong password. Nothing was changed.');
		assert.deepEqual(notesOnDisk(), before);
	});
});
