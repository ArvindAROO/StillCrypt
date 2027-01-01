/**
 * The acceptance rows (requirements doc, design section 16) that no other test covers, on the real file store and
 * the user's git in temporary folders. `docs/acceptance.md` maps every row to its test.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { peekKdfParams } from '../../src/core/file-codec';
import { isLocked } from '../../src/core/format/container';
import { StillCryptError } from '../../src/core/errors';
import { commitVault } from '../../src/core/ops/commit';
import { lockVault } from '../../src/core/ops/lock';
import { unlockVault } from '../../src/core/ops/unlock';
import { device, editConfig } from '../helpers/devices';
import { cleanTemps, commitAll, git, isolation, put, read, repo, runner } from '../helpers/git-sandbox';
import { ask, PASSWORD } from '../helpers/ops';

afterEach(cleanTemps);

const NOTES: Record<string, string> = {
	'Home.md': '# Home\n\nSee [[Project X]] and #work.\n',
	'Project X.md': '# Project X\n\nBack to [[Home]]. #plan\n',
	'Daily/2027-01-01.md': 'Plain day, CRLF\r\nsecond line\r\n',
};

function vault(): string {
	const root = repo();
	for (const [p, t] of Object.entries(NOTES)) put(root, p, t);
	return root;
}

const lock = (root: string) => lockVault(device(root), ask(PASSWORD));
const unlock = (root: string) => unlockVault(device(root), ask(PASSWORD));

/** Every file under the vault except .git, with its bytes. */
function snapshot(root: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const e of readdirSync(root, { recursive: true, withFileTypes: true })) {
		if (!e.isFile()) continue;
		const p = relative(root, join(e.parentPath, e.name)).split('\\').join('/');
		if (p.startsWith('.git/')) continue;
		out[p] = readFileSync(join(root, p)).toString('base64');
	}
	return out;
}

const locked = (path: string, bytes: Uint8Array) => {
	if (!isLocked(path, bytes)) return false;
	peekKdfParams(path, bytes);
	return true;
};

describe('acceptance (requirements doc table)', { timeout: 60_000 }, () => {
	it('edit one note, then lock: only that note differs in Git (ENC-2)', async () => {
		const root = vault();
		await lock(root);
		commitAll(root);
		await unlock(root);
		put(root, 'Home.md', `${NOTES['Home.md']}One more line.\n`);
		await lock(root);
		expect(locked('Home.md', read(root, 'Home.md'))).toBe(true);
		expect(git(root, 'status', '--porcelain').split('\n').filter(Boolean)).toEqual([' M Home.md']);
	});

	it('links and tags both off: no link or tag text in any locked note (LNK-2)', async () => {
		const root = vault();
		await lock(root);
		await unlock(root);
		editConfig(root, (j) => {
			j.footer = { links: false, tags: false };
		});
		await lock(root);
		for (const p of Object.keys(NOTES)) {
			const onDisk = read(root, p);
			expect(locked(p, onDisk)).toBe(true);
			// The base64 block is ciphertext; what could leak is the text around it, and a footer would follow the fence.
			const s = onDisk.toString('latin1');
			const end = s.indexOf('\n```\n') + 5;
			expect(s.slice(end), `${p} has a footer`).toBe('');
			const outside = `${s.slice(0, s.indexOf('\n') + 1)}${s.slice(end)}`;
			for (const word of ['Project X', 'Home', 'work', 'plan', '[[']) expect(outside, `${p} has ${word}`).not.toContain(word);
		}
	});

	it('one changed byte in a locked note: unlock is cancelled and names the file, nothing changes (ATM-4, FSK-3)', async () => {
		const root = vault();
		await lock(root);
		const file = join(root, 'Project X.md');
		const bytes = readFileSync(file);
		// A base64 character near the end of the payload (the ciphertext and tag, FORMAT.md section 9), not the
		// padding and not the payload header, so the file still parses and only decryption can notice.
		const at = bytes.indexOf('\n```\n') - 6;
		bytes[at] = bytes[at] === 0x41 ? 0x42 : 0x41;
		writeFileSync(file, bytes);
		const before = snapshot(root);
		const e: unknown = await unlock(root).then(
			() => null,
			(x: unknown) => x,
		);
		expect(e).toBeInstanceOf(StillCryptError);
		expect((e as StillCryptError).code).toBe('DECRYPT_FAILED');
		expect((e as Error).message).toContain('Project X.md');
		expect(snapshot(root)).toEqual(before);
	});

	it('a commit leaves no plaintext note in HEAD', async () => {
		const root = vault();
		await lock(root);
		const r = await commitVault(device(root), runner(root));
		expect(r.kind).toBe('committed');
		const tree = git(root, 'ls-tree', '-r', '-z', '--name-only', 'HEAD').split('\0').filter(Boolean);
		const notes = tree.filter((p) => p.endsWith('.md'));
		expect(notes.sort()).toEqual(Object.keys(NOTES).sort());
		for (const p of notes) {
			const blob = execFileSync('git', ['show', `HEAD:${p}`], { cwd: root, env: { ...process.env, ...isolation } });
			expect(locked(p, blob), p).toBe(true);
		}
	});

	it('deleting stillcrypt.json while locked loses nothing', async () => {
		const root = vault();
		await lock(root);
		const config = read(root, 'stillcrypt.json');
		rmSync(join(root, 'stillcrypt.json'));
		await unlock(root);
		for (const [p, t] of Object.entries(NOTES)) expect(read(root, p).toString('utf8'), p).toBe(t);
		expect(read(root, 'stillcrypt.json')).toEqual(config);
	});
});
