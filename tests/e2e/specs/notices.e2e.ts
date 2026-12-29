import { $ } from '@wdio/globals';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import 'wdio-obsidian-service';
import { cardShown, clickMain, freshVault, openPanel, PASSWORD, setUpAndLock, typePassword, unlock, vaultPath, waitForState } from '../helpers';

const card = (id: string) => $(`.stillcrypt-card[data-notice="${id}"]`);
/** Reopening the panel re-reads the vault, as a vault event would after a moment. */
const refresh = openPanel;

describe('notices (design section 13)', () => {
	before(async () => {
		await freshVault();
		await setUpAndLock();
		await unlock();
	});

	it('"The vault is unlocked" closes with its X, and is back after a lock and an unlock', async () => {
		assert.equal(await cardShown('unlocked'), true);
		await card('unlocked').$('.stillcrypt-card-close').click();
		assert.equal(await cardShown('unlocked'), false);
		await typePassword(PASSWORD);
		await clickMain();
		await waitForState('Locked');
		await unlock();
		assert.equal(await cardShown('unlocked'), true);
	});

	it('a plaintext note created while locked makes it partly locked, and Lock encrypts it', async () => {
		await typePassword(PASSWORD);
		await clickMain();
		await waitForState('Locked');
		writeFileSync(join(vaultPath(), 'New.md'), '# New\n');
		await refresh();
		await waitForState('Partly locked');
		assert.equal(await cardShown('mixed'), true);
		await typePassword(PASSWORD);
		await clickMain();
		await waitForState('Locked');
		assert.ok(readFileSync(join(vaultPath(), 'New.md'), 'utf8').startsWith('```stillcrypt-v1'));
		await unlock();
	});

	it('a merge conflict in stillcrypt.json shows the card and disables the button', async () => {
		const path = join(vaultPath(), 'stillcrypt.json');
		const original = readFileSync(path, 'utf8');
		// stillcrypt.json is written with one setting per line, so this conflicts on the patterns alone.
		const conflicted = original.replace(/^(\s*)"patterns": \[\]$/m, '<<<<<<< HEAD\n$1"patterns": []\n=======\n$1"patterns": ["Public/**"]\n>>>>>>> origin/main');
		assert.notEqual(conflicted, original);
		writeFileSync(path, conflicted);
		await refresh();
		await waitForState('stillcrypt.json needs fixing');
		assert.match(await card('broken-config').getText(), /the scope rules/);
		assert.equal(await $('button.stillcrypt-main').isEnabled(), false);
		writeFileSync(path, original);
		await refresh();
		await waitForState('Unlocked');
	});

	it('deleting stillcrypt.json while unlocked says it was deleted', async () => {
		rmSync(join(vaultPath(), 'stillcrypt.json'));
		await refresh();
		assert.match(await card('no-config').getText(), /stillcrypt\.json was deleted/);
	});
});
