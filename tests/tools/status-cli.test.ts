import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { KdfParams, VaultKeys } from '../../src/core/crypto/keys';
import { encryptFile } from '../../src/core/file-codec';
import { utf8Encode } from '../../src/core/format/bytes';
import { keysFor } from '../helpers/vectors';

const CLI = 'dist/tools/stillcrypt.mjs';
const SENTINEL = 'sentinel-plaintext-7f3a';
const A: KdfParams = { salt: utf8Encode('stillcrypt-salt1'), iterations: 600_000 };
const B: KdfParams = { salt: utf8Encode('stillcrypt-salt2'), iterations: 600_000 };
let keysA: VaultKeys;
let keysB: VaultKeys;
let root: string;

const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 60_000 });

function vault(name: string, files: Record<string, string | Uint8Array>): string {
	const dir = join(root, name);
	for (const [rel, data] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, rel)), { recursive: true });
		writeFileSync(join(dir, rel), data);
	}
	mkdirSync(dir, { recursive: true });
	return dir;
}

beforeAll(async () => {
	const build = spawnSync(process.execPath, ['esbuild.tools.mjs'], { encoding: 'utf8' });
	expect(build.status, build.stderr).toBe(0);
	root = mkdtempSync(join(tmpdir(), 'stillcrypt-status-'));
	[keysA, keysB] = await Promise.all([keysFor('correct horse battery staple', A), keysFor('correct horse battery staple', B)]);
}, 120_000);

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('stillcrypt status', () => {
	it('lists files over 100 MiB as left in plaintext, without failing', () => {
		const dir = vault('big', { 'a.md': '# A', 'huge.md': '' });
		truncateSync(join(dir, 'huge.md'), 100 * 1024 * 1024 + 1); // sparse: takes no real disk space
		const r = run('status', dir, '--list');
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain('Would encrypt: 1 file');
		expect(r.stdout).toContain('Too large to encrypt, left as plaintext (over 100 MiB): 1 file');
		expect(r.stdout).toMatch(/^too-big {2}huge\.md$/m);
		expect(r.stdout).toContain('Problems: none');
	});

	it('reports an unlocked vault', () => {
		const dir = vault('plain', { 'a.md': `# A ${SENTINEL}`, 'b/c.md': '# C', 'x.png': 'png', '.obsidian/app.json': '{}' });
		const r = run('status', dir);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain('State: unlocked');
		expect(r.stdout).toContain('Would encrypt: 2 files');
		expect(r.stdout).toContain('Encrypted: 0 files');
		expect(r.stdout).toContain('Problems: none');
		expect(r.stdout + r.stderr).not.toContain(SENTINEL);
	});

	it('reports the sample vault as mixed, with one salt', () => {
		const r = run('status', 'sample-vault');
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain('State: mixed');
		expect(r.stdout).toContain('salt c3RpbGxjcnlwdC1kZW1vIQ==, 600000 iterations');
		expect(r.stdout).toContain('Problems: none');
	});

	it('lists files with --list, in walk order', async () => {
		const dir = vault('list', { 'a.md': await encryptFile(keysA, A, 'a.md', utf8Encode(`# ${SENTINEL}`), null), 'b.md': '# B' });
		const r = run('status', dir, '--list');
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toMatch(/^locked {3}a\.md$/m);
		expect(r.stdout).toMatch(/^encrypt {2}b\.md$/m);
		expect(r.stdout).not.toContain(SENTINEL);
	});

	it('exits 3 on mixed salts and damaged headers', async () => {
		const mixed = vault('mixed', {
			'a.md': await encryptFile(keysA, A, 'a.md', utf8Encode('# A'), null),
			'b.md': await encryptFile(keysB, B, 'b.md', utf8Encode('# B'), null),
		});
		const r = run('status', mixed);
		expect(r.status).toBe(3);
		expect(r.stdout).toContain('Problem: encrypted files use different salts');
		const damaged = vault('damaged', { 'fake.md': '```stillcrypt-v1\nnot base64!\n```\n' });
		const d = run('status', damaged);
		expect(d.status).toBe(3);
		expect(d.stdout).toContain('Problem: damaged header: fake.md');
	});

	it('exits 1 on a stillcrypt.json from a newer StillCrypt, as on a bad one', () => {
		const dir = vault('newerconfig', { 'stillcrypt.json': '{"version":2}', 'a.md': '# A' });
		const r = run('status', dir);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain('stillcrypt.json: stillcrypt.json was written by a newer StillCrypt');
	});

	it('exits 1 on a bad stillcrypt.json, a missing folder or bad usage', () => {
		const dir = vault('badconfig', { 'stillcrypt.json': '{"version":1,"atachments":true}', 'a.md': '# A' });
		const r = run('status', dir);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain('stillcrypt.json: atachments');
		expect(run('status', join(root, 'nope')).status).toBe(1);
		const none = run();
		expect(none.status).toBe(1);
		expect(none.stderr).toContain('usage');
		expect(run('frobnicate').status).toBe(1);
	});
});
