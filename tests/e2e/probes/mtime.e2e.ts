/**
 * The modified-time probe behind the design's "Modified times are not restored" (section 13). It records what Obsidian notices when
 * a note is replaced the way the transaction engine replaces it (written to staging, renamed over the note),
 * with the original modified time put back, and once more without, as the control. It asserts nothing about
 * StillCrypt. Run it alone: npx wdio run ./wdio.conf.mts --spec tests/e2e/probes/mtime.e2e.ts
 */
import { browser } from '@wdio/globals';
import { mkdir, readFile, rename, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { obsidianPage } from 'wdio-obsidian-service';
import { closeStartupDialogs } from '../helpers';

const NOTE = 'Project X.md';

interface Seen {
	cachedRead: boolean;
	metadataLinks: boolean;
	editor: boolean;
	tfileMtime: boolean;
}

/** sameSize swaps the marker in for text of its length, so only the contents differ. */
async function replaceNote(root: string, marker: string, keepMtime: boolean, sameSize = false): Promise<void> {
	const path = join(root, NOTE);
	const before = await stat(path);
	const text = await readFile(path, 'utf8');
	const staged = join(root, '.stillcrypt', 'staging', '0');
	await mkdir(join(root, '.stillcrypt', 'staging'), { recursive: true });
	const next = sameSize ? text.replace('Planning notes', marker.padEnd(14, 'x').slice(0, 14)) : `${text}\n${marker} [[${marker}]]\n`;
	if (sameSize && next.length !== text.length) throw new Error('probe: sizes differ');
	await writeFile(staged, next);
	if (keepMtime) await utimes(staged, before.atime, before.mtime);
	await rename(staged, path);
}

async function look(marker: string, mtimeBefore: number): Promise<Seen> {
	return browser.executeObsidian(
		async ({ app, obsidian }, note, m, before) => {
			const file = app.vault.getFileByPath(note);
			if (!file) throw new Error(`no ${note}`);
			const leaf = app.workspace.getLeavesOfType('markdown').find((l) => l.view instanceof obsidian.MarkdownView && l.view.file?.path === note);
			const editor = leaf && leaf.view instanceof obsidian.MarkdownView ? leaf.view.editor.getValue() : '';
			return {
				cachedRead: (await app.vault.cachedRead(file)).includes(m),
				// The same-size case adds no link; it checks the heading-free text through cachedRead and the editor.
				metadataLinks: (app.metadataCache.getFileCache(file)?.links ?? []).some((l) => l.link === m),
				editor: editor.includes(m),
				tfileMtime: file.stat.mtime !== before,
			};
		},
		NOTE,
		marker,
		mtimeBefore,
	);
}

describe('modified-time probe', () => {
	before(async () => {
		await browser.reloadObsidian({ vault: 'tests/e2e/vaults/basic' });
		await closeStartupDialogs();
		await obsidianPage.openFile(NOTE);
	});

	for (const [label, marker, keepMtime, sameSize] of [
		['mtime put back', 'ProbeKept', true, false],
		['mtime put back, same size', 'ProbeSameSize1', true, true],
		['control, new mtime', 'ProbeNew', false, false],
	] as const) {
		it(`records what Obsidian sees: ${label}`, async () => {
			const root = obsidianPage.getVaultPath();
			const mtimeBefore = await browser.executeObsidian(({ app }, note) => app.vault.getFileByPath(note)?.stat.mtime ?? 0, NOTE);
			await replaceNote(root, marker, keepMtime, sameSize);
			await browser.pause(3000);
			const seen = await look(marker, mtimeBefore);
			console.log(`mtime probe (${label}): ${JSON.stringify(seen)}`);
		});
	}
});
