/**
 * The Git section (design section 12, M5a decisions). The vault copy gets its own repository, and its only remote
 * is a bare repository in a local temporary folder: nothing reaches a real remote. The machine's own git settings
 * are switched off for the git calls made here.
 */
import { $, browser } from '@wdio/globals';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import 'wdio-obsidian-service';
import { clickMain, PASSWORD, freshVault, openPanel, openSection, refreshPanels, setUpAndLock, textOf, typePassword, unlock, vaultPath, waitForNotice, waitForState } from '../helpers';

const cfgDir = mkdtempSync(join(tmpdir(), 'stillcrypt-e2e-gitcfg-'));
writeFileSync(join(cfgDir, 'empty'), '');
const env = { ...process.env, GIT_CONFIG_GLOBAL: join(cfgDir, 'empty'), GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
const remote = mkdtempSync(join(tmpdir(), 'stillcrypt-e2e-remote-'));

const tooltip = async (selector: string) => String(await $(selector).getAttribute('aria-label'));
const disabled = async (selector: string) => (await $(selector).getProperty('disabled')) === true;

describe('Git section (design section 12, M5a decisions)', () => {
	before(async () => {
		await freshVault();
		await openPanel();
	});

	after(() => {
		rmSync(remote, { recursive: true, force: true });
		rmSync(cfgDir, { recursive: true, force: true });
	});

	it('not a repository: the section is greyed with the reason', async () => {
		await openSection('git');
		assert.equal(await disabled('fieldset.stillcrypt-git-fields'), true);
		assert.equal(await tooltip('.stillcrypt-git-controls'), "This vault isn't in a Git repository.");
		assert.equal(await textOf('.stillcrypt-git-line'), "This vault isn't in a Git repository.");
	});

	it('unlocked: greyed with "Lock the vault first"', async () => {
		const v = vaultPath();
		git(v, 'init', '-q', '-b', 'main');
		git(v, 'config', 'user.name', 'Test');
		git(v, 'config', 'user.email', 'test@example.invalid');
		git(v, 'config', 'commit.gpgsign', 'false');
		writeFileSync(join(v, '.gitignore'), '.obsidian/\n');
		git(remote, 'init', '-q', '--bare', '-b', 'main');
		git(v, 'remote', 'add', 'origin', remote);
		await setUpAndLock();
		await unlock();
		await refreshPanels();
		assert.equal(await tooltip('.stillcrypt-git-controls'), 'Lock the vault first. Commit, pull and push work only on a locked vault.');
	});

	it('locked: commit records encrypted notes with a path-only message', async () => {
		await typePassword(PASSWORD);
		await clickMain();
		await waitForState('Locked');
		await refreshPanels();
		assert.equal(await disabled('fieldset.stillcrypt-git-fields'), false);
		await $('button.stillcrypt-commit').click();
		await waitForNotice(/^Committed [0-9a-f]+: StillCrypt: /);
		const v = vaultPath();
		assert.match(git(v, 'log', '-1', '--format=%s'), /^StillCrypt: \d+ added$/);
		assert.match(git(v, 'show', 'HEAD:Project X.md'), /^```stillcrypt-v1/);
		assert.equal(git(v, 'show', 'HEAD:.gitattributes'), '* -text\nstillcrypt.json -merge');
	});

	it('commit again with nothing changed shows "Nothing to commit."', async () => {
		// The panel re-reads the vault after a commit; the buttons come back when it says Locked again.
		await waitForState('Locked');
		await $('button.stillcrypt-commit').click();
		await waitForNotice(/^Nothing to commit\.$/);
	});

	it('push sends the commit and then greys Push', async () => {
		await waitForState('Locked');
		await refreshPanels();
		assert.equal(await disabled('button.stillcrypt-push'), false);
		await $('button.stillcrypt-push').click();
		await waitForNotice(/^Pushed 1 commit to origin\/main\.$/);
		assert.equal(git(remote, 'rev-parse', 'main'), git(vaultPath(), 'rev-parse', 'HEAD'));
		await refreshPanels();
		await browser.waitUntil(() => disabled('button.stillcrypt-push'), { timeout: 10_000 });
		assert.equal(await tooltip('.stillcrypt-push-wrap'), 'Nothing to push: every commit is already on origin/main.');
	});

	it('.trash/ not ignored shows the card in the Git section', async () => {
		mkdirSync(join(vaultPath(), '.trash'), { recursive: true });
		writeFileSync(join(vaultPath(), '.trash', 'old.md'), '# Old\n');
		await refreshPanels();
		assert.equal(await $('.stillcrypt-git .stillcrypt-card[data-notice="trash"]').isExisting(), true);
	});
});
