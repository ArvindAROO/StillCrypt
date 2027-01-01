/**
 * Pull and Discard in the panel (design section 12, M5b decisions). The vault copy gets its own repository; its
 * only remote is a bare repository in a local temporary folder, and the "other device" is a clone of it there,
 * driven with git. The other device's edits copy one locked note's bytes over another (a valid locked note with
 * other content), so no password is needed outside Obsidian. Nothing goes to the real system trash: no test
 * leaves an untracked file for Discard.
 */
import { $, $$, browser } from '@wdio/globals';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import 'wdio-obsidian-service';
import { freshVault, openPanel, openSection, refreshPanels, setUpAndLock, unlock, vaultPath, waitForNotice, waitForState } from '../helpers';

const cfgDir = mkdtempSync(join(tmpdir(), 'stillcrypt-e2e-gitcfg-'));
writeFileSync(join(cfgDir, 'empty'), '');
const env = { ...process.env, GIT_CONFIG_GLOBAL: join(cfgDir, 'empty'), GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
const remote = mkdtempSync(join(tmpdir(), 'stillcrypt-e2e-remote-'));
const other = mkdtempSync(join(tmpdir(), 'stillcrypt-e2e-other-'));
/** The first commit: its Project X.md is a locked note whose bytes no other test puts anywhere. */
let first = '';

const tooltip = async (selector: string) => String(await $(selector).getAttribute('aria-label'));
const disabled = async (selector: string) => (await $(selector).getProperty('disabled')) === true;
const bytes = (dir: string, path: string) => readFileSync(join(dir, ...path.split('/')));
/** A locked note's bytes copied over another path: still a valid locked note (paths aren't bound). */
const copyCipher = (dir: string, from: string, to: string) => writeFileSync(join(dir, ...to.split('/')), bytes(dir, from));
function identity(dir: string): void {
	git(dir, 'config', 'user.name', 'Test');
	git(dir, 'config', 'user.email', 'test@example.invalid');
	git(dir, 'config', 'commit.gpgsign', 'false');
}
/** The other device changes a note, commits and pushes. */
function otherDevice(from: string, to: string): void {
	git(other, 'pull', '-q', '--ff-only');
	copyCipher(other, from, to);
	git(other, 'commit', '-q', '-am', 'other device');
	git(other, 'push', '-q');
}
async function clickWhenEnabled(selector: string): Promise<void> {
	await refreshPanels();
	await browser.waitUntil(async () => !(await disabled(selector)), { timeout: 15_000, timeoutMsg: `${selector} stayed disabled` });
	await $(selector).click();
}
async function confirmDiscard(): Promise<void> {
	const go = $('.modal .stillcrypt-discard-go');
	await go.waitForExist({ timeout: 10_000 });
	await go.click();
}

describe('Pull and Discard (design section 12, M5b decisions)', () => {
	before(async () => {
		await freshVault();
		await openPanel();
		const v = vaultPath();
		git(v, 'init', '-q', '-b', 'main');
		identity(v);
		writeFileSync(join(v, '.gitignore'), '.obsidian/\n');
		git(remote, 'init', '-q', '--bare', '-b', 'main');
		git(v, 'remote', 'add', 'origin', remote);
		await setUpAndLock();
		await openSection('git');
		await clickWhenEnabled('button.stillcrypt-commit');
		await waitForNotice(/^Committed /);
		git(v, 'push', '-q', '-u', 'origin', 'main');
		first = git(v, 'rev-parse', 'HEAD');
		git(other, 'clone', '-q', remote, '.');
		identity(other);
	});

	after(() => {
		for (const d of [remote, other, cfgDir]) rmSync(d, { recursive: true, force: true });
	});

	it('Pull is greyed while there are uncommitted changes', async () => {
		const v = vaultPath();
		copyCipher(v, 'Alice.md', 'Project X.md');
		await refreshPanels();
		await browser.waitUntil(() => disabled('button.stillcrypt-pull'), { timeout: 10_000 });
		assert.equal(await tooltip('.stillcrypt-pull-wrap'), 'Commit your changes first. Pull works only when nothing in the vault is waiting to be committed.');
		git(v, 'checkout', '-q', '--', 'Project X.md');
	});

	it("pull fast-forwards the other device's commit", async () => {
		otherDevice('Alice.md', 'Project X.md');
		await clickWhenEnabled('button.stillcrypt-pull');
		await waitForNotice(/^Pulled 1 commit from origin\/main: 1 changed\.$/);
		assert.deepEqual(bytes(vaultPath(), 'Project X.md'), bytes(other, 'Project X.md'));
		await waitForState('Locked');
	});

	it('a note changed on both devices becomes a conflict copy and the merge is committed', async () => {
		const v = vaultPath();
		otherDevice('Daily/2026-12-26.md', 'Alice.md');
		// Neither side's bytes: the original Project X.md (Project X.md itself has Alice's bytes since the last test).
		writeFileSync(join(v, 'Alice.md'), execFileSync('git', ['show', `${first}:Project X.md`], { cwd: v, env }));
		git(v, 'commit', '-q', '-am', 'this device');
		const mine = bytes(v, 'Alice.md');
		await clickWhenEnabled('button.stillcrypt-pull');
		await waitForNotice(/^Merged 1 commit from origin\/main\. 1 file became a conflict copy\.$/);
		assert.deepEqual(bytes(v, 'Alice.md'), mine);
		assert.deepEqual(bytes(v, 'Alice (remote conflict).md'), bytes(other, 'Alice.md'));
		git(v, 'rev-parse', '-q', '--verify', 'HEAD^2');
		assert.equal(existsSync(join(v, '.git', 'MERGE_HEAD')), false);
		const card = $('.stillcrypt-git .stillcrypt-card[data-notice="conflict-copies"]');
		await card.waitForExist({ timeout: 10_000 });
		assert.match(String(await card.getProperty('textContent')), /Alice \(remote conflict\)\.md/);
		await waitForState('Locked');
	});

	it('discard while locked restores a changed note', async () => {
		const v = vaultPath();
		const before = bytes(v, 'Project X.md');
		copyCipher(v, 'Daily/2026-12-26.md', 'Project X.md');
		await clickWhenEnabled('button.stillcrypt-discard');
		await confirmDiscard();
		await waitForNotice(/^Discarded 1 changed\.$/);
		assert.deepEqual(bytes(v, 'Project X.md'), before);
		assert.equal(git(v, 'status', '--porcelain'), '');
	});

	it('two clicks on Discard at once open one confirmation', async () => {
		const v = vaultPath();
		copyCipher(v, 'Daily/2026-12-26.md', 'Project X.md');
		await refreshPanels();
		await browser.waitUntil(async () => !(await disabled('button.stillcrypt-discard')), { timeout: 15_000 });
		// Both clicks land before the first one's read of the changes finishes.
		await browser.execute(() => {
			const button = document.querySelector<HTMLButtonElement>('button.stillcrypt-discard');
			button?.click();
			button?.click();
		});
		await $('.modal .stillcrypt-discard-go').waitForExist({ timeout: 10_000 });
		await browser.pause(1000);
		assert.equal((await $$('.modal')).length, 1);
		await $('.modal .modal-button-container button:not(.stillcrypt-discard-go)').click();
		await browser.waitUntil(async () => !(await $('.modal').isExisting()), { timeout: 10_000 });
		git(v, 'checkout', '-q', '--', 'Project X.md');
	});

	it('a dot file among the changes: Pull stays usable and Discard warns', async () => {
		const v = vaultPath();
		writeFileSync(join(v, '.gitignore'), '.obsidian/\n.stillcrypt/\nextra/\n');
		await clickWhenEnabled('button.stillcrypt-discard');
		const card = $('.modal .stillcrypt-discard-dots');
		await card.waitForExist({ timeout: 10_000 });
		assert.match(String(await card.getProperty('textContent')), /Not only notes and attachments.*These are discarded too:.*M \.gitignore/);
		await $('.modal .modal-button-container button:not(.stillcrypt-discard-go)').click();
		await browser.waitUntil(async () => !(await $('.modal').isExisting()), { timeout: 10_000 });
		assert.equal(await disabled('button.stillcrypt-pull'), false);
		git(v, 'checkout', '-q', '--', '.gitignore');
	});

	it('discard while unlocked asks, then leaves the vault locked', async () => {
		const v = vaultPath();
		const before = bytes(v, 'Project X.md');
		await unlock();
		writeFileSync(join(v, 'Project X.md'), '# Project X\n\nEdited while unlocked.\n');
		await clickWhenEnabled('button.stillcrypt-discard');
		const text = $('.modal p');
		await text.waitForExist({ timeout: 10_000 });
		assert.match(String(await text.getProperty('textContent')), /^Discard every change since the last commit\? The vault goes back to the last commit and ends up locked\./);
		await confirmDiscard();
		await waitForNotice(/^Discarded every change since the last commit\. The vault is back at the last commit\.$/);
		await waitForState('Locked');
		assert.deepEqual(bytes(v, 'Project X.md'), before);
	});
});
