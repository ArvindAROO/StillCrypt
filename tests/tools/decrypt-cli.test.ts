import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, writeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveVaultKeys, newKdfParams } from '../../src/core/crypto/keys';
import { encryptFile } from '../../src/core/file-codec';
import { utf8Encode } from '../../src/core/format/bytes';
import { loadVectors } from '../helpers/vectors';

const v = loadVectors();
const CLI = 'dist/tools/stillcrypt-decrypt.mjs';
const plainText = '# Public note\n\nNot encrypted.\n';
const vaultCases = v.cases.filter((c) => c.kdf === undefined);
let root: string;
let vault: string;

function run(args: string[], password: string): SpawnSyncReturns<Buffer> {
	return spawnSync(process.execPath, [CLI, ...args], { input: password + '\n', timeout: 60_000 });
}

function write(path: string, data: Uint8Array | string) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, data);
}

beforeAll(() => {
	const build = spawnSync(process.execPath, ['esbuild.tools.mjs'], { encoding: 'utf8' });
	expect(build.status, build.stderr).toBe(0);
	root = mkdtempSync(join(tmpdir(), 'stillcrypt-cli-'));
	vault = join(root, 'vault');
	// md-kdf-override belongs to a different vault (own salt), so it is not part of this one.
	for (const c of vaultCases) write(join(vault, c.path), c.file);
	write(join(vault, 'plain.md'), plainText);
	write(join(vault, '.git/config'), '[core]\n');
	write(join(vault, '.stillcrypt/journal.json'), '{}');
}, 120_000);

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('stillcrypt-decrypt CLI (FORMAT.md §14)', () => {
	it('decrypts a single file to stdout', () => {
		const c = v.cases.find((x) => x.name === 'md-ascii-lf')!;
		const r = run([join(vault, c.path), '--password-stdin'], v.password);
		expect(r.status, r.stderr.toString()).toBe(0);
		expect(new Uint8Array(r.stdout)).toEqual(c.plaintext);
	});

	it('decrypts a single file into --out', () => {
		const c = v.cases.find((x) => x.name === 'att-png')!;
		const out = join(root, 'single');
		expect(run([join(vault, c.path), '--out', out, '--password-stdin'], v.password).status).toBe(0);
		expect(new Uint8Array(readFileSync(join(out, 'a.png')))).toEqual(c.plaintext);
	});

	it('decrypts a whole vault into --out', () => {
		const out = join(root, 'out');
		const r = run([vault, '--out', out, '--password-stdin'], v.password);
		expect(r.status, r.stderr.toString()).toBe(0);
		for (const c of vaultCases) expect(new Uint8Array(readFileSync(join(out, c.path))), c.name).toEqual(c.plaintext);
		expect(readFileSync(join(out, 'plain.md'), 'utf8')).toBe(plainText);
		expect(existsSync(join(out, '.git'))).toBe(false);
		expect(existsSync(join(out, '.stillcrypt'))).toBe(false);
	});

	it('reports a wrong password without echoing it, and writes nothing', () => {
		const out = join(root, 'out-wrong');
		const r = run([vault, '--out', out, '--password-stdin'], 'hunter2-wrong-pass');
		expect(r.status).toBe(2);
		expect(r.stderr.toString()).toMatch(/wrong password/);
		expect(r.stderr.toString()).not.toContain('hunter2');
		expect(existsSync(out)).toBe(false);
	});

	it('keeps going past a damaged file, then lists it and says the export is incomplete', () => {
		const damagedVault = join(root, 'damaged-vault');
		for (const c of vaultCases) write(join(damagedVault, c.path), c.file);
		const png = vaultCases.find((c) => c.name === 'att-png')!;
		const broken = png.file.slice();
		broken[broken.length - 1] = broken[broken.length - 1]! ^ 1;
		write(join(damagedVault, png.path), broken);
		const out = join(root, 'out-damaged');
		const r = run([damagedVault, '--out', out, '--password-stdin'], v.password);
		expect(r.status).toBe(2);
		const err = r.stderr.toString();
		expect(err).toContain(png.path);
		expect(err).toMatch(/incomplete/);
		expect(err).not.toMatch(/wrong password/);
		for (const c of vaultCases.filter((x) => x !== png)) {
			expect(new Uint8Array(readFileSync(join(out, c.path))), c.name).toEqual(c.plaintext);
		}
		expect(existsSync(join(out, png.path))).toBe(false);
	});

	it('accepts a password piped with a Windows line ending', () => {
		const c = vaultCases.find((x) => x.name === 'md-ascii-lf')!;
		const r = spawnSync(process.execPath, [CLI, join(vault, c.path), '--password-stdin'], { input: v.password + '\r\n' });
		expect(r.status, r.stderr.toString()).toBe(0);
		expect(new Uint8Array(r.stdout)).toEqual(c.plaintext);
	});

	it('refuses an --out that is the vault in another letter case or through a symlink', () => {
		const link = join(root, 'vault-link');
		symlinkSync(vault, link);
		const caseInsensitive = existsSync(vault.toUpperCase());
		const targets = [join(link, 'inside'), ...(caseInsensitive ? [join(vault.toUpperCase(), 'inside')] : [])];
		for (const out of targets) {
			const r = run([vault, '--out', out, '--password-stdin'], v.password);
			expect(r.status, out).toBe(1);
			expect(r.stderr.toString()).toMatch(/outside the vault/);
		}
		expect(readdirSync(vault)).not.toContain('inside');
	});

	it('refuses to overwrite the locked file itself in single-file mode', () => {
		const c = vaultCases.find((x) => x.name === 'md-ascii-lf')!;
		const r = run([join(vault, c.path), '--out', join(vault, 'Notes'), '--password-stdin'], v.password);
		expect(r.status).toBe(1);
		expect(new Uint8Array(readFileSync(join(vault, c.path)))).toEqual(c.file);
	});

	it('decrypts a 100 MB locked attachment in bounded memory', async () => {
		const bigVault = join(root, 'big-locked');
		const plaintext = new Uint8Array(100 * 1024 * 1024);
		for (let i = 0; i < plaintext.length; i += 65536) plaintext.set(randomBytes(65536), i);
		const keys = await deriveVaultKeys(v.password, { salt: v.kdf.salt, iterations: v.kdf.iterations });
		write(join(bigVault, 'video.mp4'), await encryptFile(keys, { salt: v.kdf.salt, iterations: v.kdf.iterations }, 'video.mp4', plaintext, null));
		const flag = process.platform === 'darwin' ? '-l' : '-v';
		const r = spawnSync('/usr/bin/time', [flag, process.execPath, CLI, bigVault, '--out', join(root, 'big-locked-out'), '--password-stdin'], {
			input: v.password + '\n',
			timeout: 120_000,
		});
		expect(r.status, r.stderr.toString()).toBe(0);
		const err = r.stderr.toString();
		const rss = process.platform === 'darwin'
			? Number(/(\d+)\s+maximum resident set size/.exec(err)![1])
			: Number(/Maximum resident set size \(kbytes\): (\d+)/.exec(err)![1]) * 1024;
		expect(rss).toBeLessThan(4 * plaintext.length + 100 * 1024 * 1024);
		expect(readFileSync(join(root, 'big-locked-out/video.mp4')).equals(Buffer.from(plaintext))).toBe(true);
	}, 180_000);

	it('documents the Node version the bundled prompt library needs', () => {
		const engines = (JSON.parse(readFileSync('node_modules/@inquirer/password/package.json', 'utf8')) as { engines: { node: string } }).engines.node;
		expect(engines).toMatch(/22\.22/);
		expect(readFileSync('docs/FORMAT.md', 'utf8')).toMatch(/Node\.js 22\.22 or later/);
		expect(readFileSync('esbuild.tools.mjs', 'utf8')).toMatch(/target: 'node22'/);
	});

	it('reports a damaged file by path', () => {
		const bad = join(root, 'damaged.md');
		write(bad, '```stillcrypt-v1\nnot base64!\n```\n');
		const r = run([bad, '--password-stdin'], v.password);
		expect(r.status).toBe(2);
		expect(r.stderr.toString()).toContain('damaged.md');
	});

	it('refuses a vault with mixed salts', async () => {
		const other = newKdfParams();
		const odd = await encryptFile(await deriveVaultKeys(v.password, other), other, 'Odd.md', utf8Encode('x'), null);
		write(join(vault, 'Odd.md'), odd);
		try {
			const r = run([vault, '--out', join(root, 'out-mixed'), '--password-stdin'], v.password);
			expect(r.status).toBe(3);
			expect(r.stderr.toString()).toContain('Odd.md');
		} finally {
			rmSync(join(vault, 'Odd.md'));
		}
	});

	it('rejects bad usage', () => {
		expect(run([], v.password).status).toBe(1);
		expect(run([vault, '--password-stdin'], v.password).status).toBe(1);
		expect(run([vault, '--out', join(vault, 'inside'), '--password-stdin'], v.password).status).toBe(1);
		expect(run([join(vault, 'plain.md'), '--password-stdin'], v.password).status).toBe(1);
	});

	// Review finding: the CLI held the whole vault in memory. Peak RSS must stay well below the vault size.
	const timeFlag = process.platform === 'darwin' ? '-l' : process.platform === 'linux' ? '-v' : null;
	it.skipIf(timeFlag === null || !existsSync('/usr/bin/time'))(
		'streams a 300 MB vault without loading it into memory',
		() => {
			const big = join(root, 'big');
			mkdirSync(join(big, 'media'), { recursive: true });
			for (let i = 0; i < 3; i++) {
				const fd = openSync(join(big, 'media', `video${i}.bin`), 'w');
				for (let mb = 0; mb < 100; mb++) writeSync(fd, randomBytes(1024 * 1024));
				closeSync(fd);
			}
			const note = v.cases.find((x) => x.name === 'md-with-footer')!;
			write(join(big, 'note.md'), note.file);
			const r = spawnSync('/usr/bin/time', [timeFlag!, process.execPath, CLI, big, '--out', join(root, 'big-out'), '--password-stdin'], {
				input: v.password + '\n',
				timeout: 120_000,
			});
			expect(r.status, r.stderr.toString()).toBe(0);
			const err = r.stderr.toString();
			const rss = process.platform === 'darwin'
				? Number(/(\d+)\s+maximum resident set size/.exec(err)![1])
				: Number(/Maximum resident set size \(kbytes\): (\d+)/.exec(err)![1]) * 1024;
			expect(rss).toBeLessThan(200 * 1024 * 1024);
			expect(readFileSync(join(root, 'big-out/media/video2.bin')).length).toBe(100 * 1024 * 1024);
			expect(new Uint8Array(readFileSync(join(root, 'big-out/note.md')))).toEqual(note.plaintext);
		},
		180_000,
	);
});
