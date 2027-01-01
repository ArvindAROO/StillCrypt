import { browser } from '@wdio/globals';
import assert from 'node:assert/strict';
import { obsidianPage } from 'wdio-obsidian-service';
import { clickMain, errorText, freshVault, PASSWORD, readVaultFile, setUpAndLock, stateText, typePassword, unlock, waitForState } from '../helpers';

const projectXOpen = () =>
	browser.executeObsidian(({ app, obsidian }) =>
		app.workspace.getLeavesOfType('markdown').some((l) => l.view instanceof obsidian.MarkdownView && l.view.file?.path === 'Project X.md'),
	);

describe('the open-note guard (Review Focus 1)', () => {
	before(async () => {
		await freshVault();
		await setUpAndLock();
		await unlock();
	});

	it('typing in an open note and locking at once keeps the typing, and the tab comes back', async () => {
		await obsidianPage.openFile('Project X.md');
		await typePassword(PASSWORD);
		// Typed into the editor, not saved yet: the guard must save it before the lock reads the file.
		await browser.executeObsidian(({ app, obsidian }) => {
			const leaf = app.workspace.getLeavesOfType('markdown').find((l) => l.view instanceof obsidian.MarkdownView && l.view.file?.path === 'Project X.md');
			if (!leaf || !(leaf.view instanceof obsidian.MarkdownView)) throw new Error('Project X.md is not open');
			leaf.view.editor.replaceRange('typed just now\n', { line: 0, ch: 0 });
		});
		await clickMain();
		await waitForState('Locked');
		assert.equal(await projectXOpen(), true);
		await unlock();
		assert.match(readVaultFile('Project X.md').toString('utf8'), /^typed just now\n/);
		assert.equal(await projectXOpen(), true);
	});

	it('a note that fails to save stops the lock with a message, and the panel works again', async () => {
		await browser.executeObsidian(({ app, obsidian }) => {
			const leaf = app.workspace.getLeavesOfType('markdown').find((l) => l.view instanceof obsidian.MarkdownView && l.view.file?.path === 'Project X.md');
			if (!leaf || !(leaf.view instanceof obsidian.MarkdownView)) throw new Error('Project X.md is not open');
			// As if the disk were full: this view's next save fails.
			const view = leaf.view as unknown as { save: () => Promise<void> };
			view.save = () => Promise.reject(new Error('simulated full disk'));
		});
		await typePassword(PASSWORD);
		await clickMain();
		assert.match(await errorText(), /simulated full disk/);
		assert.equal(await stateText(), 'Unlocked');
		assert.doesNotMatch(readVaultFile('Project X.md').toString('utf8'), /^```stillcrypt-v1/);

		await browser.executeObsidian(({ app, obsidian }) => {
			for (const l of app.workspace.getLeavesOfType('markdown')) {
				if (l.view instanceof obsidian.MarkdownView) delete (l.view as unknown as { save?: unknown }).save;
			}
		});
		await typePassword(PASSWORD);
		await clickMain();
		await waitForState('Locked');
	});

	it('an empty or wrong password never empties the open tabs; the right one does', async () => {
		await browser.executeObsidian(({ app, obsidian }) => {
			const leaf = app.workspace.getLeavesOfType('markdown').find((l) => l.view instanceof obsidian.MarkdownView && l.view.file?.path === 'Project X.md');
			if (!leaf) throw new Error('Project X.md is not open');
			const counter = window as unknown as { stillcryptEmptied: number };
			counter.stillcryptEmptied = 0;
			const setViewState = leaf.setViewState.bind(leaf);
			leaf.setViewState = (state, result) => {
				if (state.type === 'empty') counter.stillcryptEmptied++;
				return setViewState(state, result);
			};
		});
		const emptied = () => browser.execute(() => (window as unknown as { stillcryptEmptied: number }).stillcryptEmptied);
		const saysError = (text: string) => browser.waitUntil(async () => (await errorText()) === text, { timeout: 15_000, timeoutMsg: `the panel never said "${text}"` });

		await clickMain();
		await saysError('Enter a password.');
		await typePassword('wrong password!!');
		await clickMain();
		await saysError('Wrong password. Nothing was changed.');
		assert.equal(await emptied(), 0);

		await unlock();
		assert.ok((await emptied()) > 0, 'the unlock saved and emptied the tab first');
	});
});
