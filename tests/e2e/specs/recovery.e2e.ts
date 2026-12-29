import { browser } from '@wdio/globals';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { obsidianPage } from 'wdio-obsidian-service';
import { lockVault } from '../../../src/core/ops/lock';
import { unlockVault } from '../../../src/core/ops/unlock';
import type { FileStore } from '../../../src/core/ports';
import { nodeFileStore } from '../../../src/node/fs-store';
import { nodeHost } from '../../../src/node/host';
import { cardShown, clickMain, closeStartupDialogs, freshVault, notesOnDisk, openPanel, PASSWORD, readVaultFile, typePassword, vaultPath, waitForCard, waitForState } from '../helpers';

/** The Node file store, except that it fails at the first swap: the point just after COMMITTED. */
function crashingAtSwap(root: string): FileStore {
	const store = nodeFileStore(root);
	return {
		...store,
		rename: (from, to) => (from.startsWith('.stillcrypt/staging/') ? Promise.reject(new Error('simulated crash')) : store.rename(from, to)),
	};
}

/** A vault whose lock crashed just after COMMITTED, with Obsidian not yet restarted. */
async function crashedLock(): Promise<string> {
	const root = vaultPath();
	const ctx = { store: nodeFileStore(root), host: nodeHost() };
	// Give the vault a password first, then unlock it, so the crashing lock has notes to encrypt.
	await lockVault(ctx, () => Promise.resolve(PASSWORD));
	await unlockVault(ctx, () => Promise.resolve(PASSWORD));
	await assert.rejects(lockVault({ ...ctx, store: crashingAtSwap(root) }, () => Promise.resolve(PASSWORD)), /simulated crash/);
	assert.ok(existsSync(join(root, '.stillcrypt', 'COMMITTED')));
	return root;
}

describe('recovery at startup (Review Focus 3)', () => {
	beforeEach(freshVault);

	it('a lock interrupted after COMMITTED is finished when Obsidian starts again', async () => {
		const root = await crashedLock();

		// Restart Obsidian on this same folder, without copying the fixture again.
		await browser.reloadObsidian();
		await closeStartupDialogs();
		await openPanel();
		await waitForState('Locked');
		assert.equal(await cardShown('recovering'), false);
		assert.equal(await cardShown('conflict'), false);
		for (const [path, bytes] of notesOnDisk()) assert.ok(bytes.toString('utf8').startsWith('```stillcrypt-v1'), `${path} is not locked`);
		for (const f of ['journal.json', 'COMMITTED', 'staging']) assert.equal(existsSync(join(root, '.stillcrypt', f)), false, f);
	});

	it('checking with the password saves open notes first, so no file is swapped under an editor', async () => {
		const root = await crashedLock();
		// The same bytes written again: recovery can't tell it's unchanged without the password.
		const alice = readVaultFile('Alice.md');
		await rm(join(root, 'Alice.md'));
		writeFileSync(join(root, 'Alice.md'), alice);
		await browser.reloadObsidian();
		await closeStartupDialogs();
		await openPanel();
		await waitForCard('conflict');

		// Typed into the open note and not saved yet, then the password check at once.
		await obsidianPage.openFile('Alice.md');
		await browser.executeObsidian(({ app, obsidian }) => {
			const leaf = app.workspace.getLeavesOfType('markdown').find((l) => l.view instanceof obsidian.MarkdownView && l.view.file?.path === 'Alice.md');
			if (!leaf || !(leaf.view instanceof obsidian.MarkdownView)) throw new Error('Alice.md is not open');
			leaf.view.editor.replaceRange('typed during the card\n', { line: 0, ch: 0 });
		});
		assert.doesNotMatch(readVaultFile('Alice.md').toString('utf8'), /typed during the card/);
		await typePassword(PASSWORD);
		await clickMain();
		// The guard saved the typing before recovery looked, so recovery saw a real change and left the note.
		await waitForCard('conflict');
		assert.match(readVaultFile('Alice.md').toString('utf8'), /^typed during the card\n# Alice/);
	});
});
