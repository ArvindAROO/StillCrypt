import { $, browser } from '@wdio/globals';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import 'wdio-obsidian-service';
import { checkIdle, clickMain, errorText, freshVault, notesOnDisk, openSection, readVaultFile, refreshPanels, setUpAndLock, stateText, textOf, unlock, vaultPath, waitForState } from '../helpers';

const MIN = 60_000;
const allLocked = () => [...notesOnDisk().values()].every((b) => b.toString('utf8').startsWith('```stillcrypt-v1'));

describe('Remember until Obsidian closes, and idle lock (design section 13, M4b decisions)', () => {
	beforeEach(async () => {
		await freshVault();
		await setUpAndLock();
		await openSection('device-settings');
		await $('input.stillcrypt-remember').click();
	});

	it('remembered after unlock, then lock without typing', async () => {
		await unlock();
		assert.equal(await $('input.stillcrypt-password').isDisplayed(), false);
		assert.match(await textOf('.stillcrypt-remembered'), /Password remembered until Obsidian closes\./);
		await clickMain();
		await waitForState('Locked');
		assert.ok(allLocked());
	});

	it('Forget it brings the password field back', async () => {
		await unlock();
		await $('button.stillcrypt-forget').click();
		await $('input.stillcrypt-password').waitForDisplayed({ timeout: 10_000 });
	});

	it('idle lock locks once the idle time has passed', async () => {
		await $('input.stillcrypt-idle').click();
		await unlock();
		await checkIdle(Date.now() + 16 * MIN);
		await waitForState('Locked');
		assert.ok(allLocked());
	});

	it('idle lock does nothing without a remembered key', async () => {
		await $('input.stillcrypt-idle').click();
		await unlock();
		await $('button.stillcrypt-forget').click();
		assert.match(await textOf('.stillcrypt-idle-wait'), /Idle lock starts once the password is remembered/);
		await checkIdle(Date.now() + 16 * MIN);
		await browser.pause(1500);
		assert.equal(await stateText(), 'Unlocked');
	});

	it('a remembered key for another salt is dropped with a message, not silently', async () => {
		await unlock();
		// As a pull from a device that changed the password would leave it: another salt in stillcrypt.json.
		const config = JSON.parse(readVaultFile('stillcrypt.json').toString('utf8')) as { kdf: { salt: string } };
		config.kdf.salt = 'AAAAAAAAAAAAAAAAAAAAAA==';
		writeFileSync(join(vaultPath(), 'stillcrypt.json'), JSON.stringify(config, null, 2) + '\n');
		await refreshPanels();
		await $('input.stillcrypt-password').waitForDisplayed({ timeout: 10_000 });
		assert.equal(await errorText(), "The vault's password was changed elsewhere, so the remembered one no longer fits. Enter the password.");
	});

	it('input counts even when a handler stops it from reaching the window', async () => {
		const idleMs = await browser.executeObsidian(({ app }) => {
			const p = (app as unknown as { plugins: { plugins: Record<string, { idle: { touch(n: number): void; idleFor(n: number): number } }> } }).plugins.plugins['stillcrypt'];
			if (!p) throw new Error('no stillcrypt plugin');
			p.idle.touch(0);
			const el = document.body.createDiv();
			el.addEventListener('keydown', (e) => e.stopPropagation());
			el.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
			el.remove();
			return p.idle.idleFor(Date.now());
		});
		assert.ok(idleMs < 60_000, `idle for ${idleMs} ms after a keypress`);
	});
});
