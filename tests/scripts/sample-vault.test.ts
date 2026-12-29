import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveVaultKeys } from '../../src/core/crypto/keys';
import { decryptFile, readKdfParams } from '../../src/core/file-codec';
import { utf8Decode } from '../../src/core/format/bytes';
import { isLocked } from '../../src/core/format/container';
import { buildFooter } from '../../src/core/footer/footer';
import { ensureGitignored } from '../../src/core/txn/gitignore';
import { nodeFileStore } from '../../src/node/fs-store';

const SAMPLE_PASSWORD = 'stillcrypt sample password';
let root: string;
let a: string;
let b: string;

function generate(out: string) {
	// npm is npm.cmd on Windows, which Node only runs through a shell, and a shell takes one command string
	// (passing arguments alongside shell: true is deprecated, DEP0190).
	const r =
		process.platform === 'win32'
			? spawnSync(`npm run --silent sample-vault -- "${out}"`, { encoding: 'utf8', shell: true })
			: spawnSync('npm', ['run', '--silent', 'sample-vault', '--', out], { encoding: 'utf8' });
	expect(r.status, r.stderr + r.stdout).toBe(0);
}

function files(dir: string): string[] {
	const out: string[] = [];
	const walk = (d: string) => {
		for (const name of readdirSync(d)) {
			const p = join(d, name);
			if (statSync(p).isDirectory()) walk(p);
			else out.push(relative(dir, p).split(sep).join('/')); // vault paths are POSIX, also on Windows
		}
	};
	walk(dir);
	return out.sort();
}

const read = (dir: string, rel: string) => new Uint8Array(readFileSync(join(dir, rel)));

beforeAll(() => {
	root = mkdtempSync(join(tmpdir(), 'stillcrypt-sample-'));
	a = join(root, 'a');
	b = join(root, 'b');
	generate(a);
	generate(b);
}, 120_000);

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('sample vault generator', () => {
	it('regenerating gives byte-identical files (unchanged notes stay still)', () => {
		const list = files(a);
		expect(files(b)).toEqual(list);
		for (const rel of list) expect(read(b, rel), rel).toEqual(read(a, rel));
	});

	it('contains notes, a canvas, a base and several attachment types', () => {
		const list = files(a);
		for (const rel of [
			'README.md',
			'Home.md',
			'Alice.md',
			'Project X.md',
			'Notes/Windows line endings.md',
			'Notes/With BOM.md',
			'Canvas/Board.canvas',
			'Bases/Projects.base',
			'attachments/diagram.png',
			'attachments/document.pdf',
			'attachments/drawing.svg',
			'attachments/sound.wav',
			'attachments/data.csv',
			'M0 checks/Locked note.md',
			'M0 checks/Other.md',
			'M0 checks/locked-image.png',
		]) {
			expect(list, rel).toContain(rel);
		}
	});

	it('writes real file formats', () => {
		expect([...read(a, 'attachments/diagram.png').slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
		expect(utf8Decode(read(a, 'attachments/document.pdf').slice(0, 5))).toBe('%PDF-');
		expect(utf8Decode(read(a, 'attachments/sound.wav').slice(0, 4))).toBe('RIFF');
		expect(utf8Decode(read(a, 'Notes/Windows line endings.md'))).toContain('\r\n');
		expect([...read(a, 'Notes/With BOM.md').slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
		expect(() => JSON.parse(utf8Decode(read(a, "Canvas/Board.canvas"))) as unknown).not.toThrow();
	});

	it('locked samples decrypt with the documented password and carry the expected footers', async () => {
		const locked = files(a).filter((rel) => isLocked(rel, read(a, rel)));
		expect(locked.sort()).toEqual([
			'Footer check/Home (locked).md',
			'Footer check/Project X (locked).md',
			'M0 checks/Locked note.md',
			'M0 checks/Markdown link footer.md',
			'M0 checks/locked-image.png',
		]);
		const keys = await deriveVaultKeys(SAMPLE_PASSWORD, readKdfParams(locked[0]!, read(a, locked[0]!)));
		const note = await decryptFile(keys, 'M0 checks/Locked note.md', read(a, 'M0 checks/Locked note.md'));
		expect(note.footer).toBe('[[Other]] #m0tag');
		expect(utf8Decode(note.plaintext)).toContain('[[Other]]');
		const md = await decryptFile(keys, 'M0 checks/Markdown link footer.md', read(a, 'M0 checks/Markdown link footer.md'));
		expect(md.footer).toBe('[](Other.md)');
		const img = await decryptFile(keys, 'M0 checks/locked-image.png', read(a, 'M0 checks/locked-image.png'));
		expect(img.plaintext).toEqual(read(a, 'attachments/diagram.png'));
		expect(readFileSync(join(a, 'README.md'), 'utf8')).toContain(SAMPLE_PASSWORD);
	});

	it('every locked note carries the footer buildFooter gives for its plaintext', async () => {
		const notes = files(a).filter((rel) => rel.endsWith('.md') && isLocked(rel, read(a, rel)));
		expect(notes.length).toBeGreaterThan(0);
		const keys = await deriveVaultKeys(SAMPLE_PASSWORD, readKdfParams(notes[0]!, read(a, notes[0]!)));
		for (const rel of notes) {
			const note = await decryptFile(keys, rel, read(a, rel));
			expect(note.footer, rel).toBe(buildFooter(note.plaintext, { links: true, tags: true }).footer);
		}
	});

	it('has a plain twin of the locked Project X for the graph check', () => {
		expect(existsSync(join(a, 'Footer check/Project X (plain).md'))).toBe(true);
		expect(readFileSync(join(a, 'Footer check/Project X (plain).md'), 'utf8')).toContain('note: "see [[Daily/2026-12-26]] here"');
	});

	it('ships no .stillcrypt/ working folder: check 5 creates its swap file when run', () => {
		expect(existsSync(join(a, '.stillcrypt'))).toBe(false);
		expect(existsSync(join(a, 'M0 checks/Swap target.md'))).toBe(true);
		expect(readFileSync(join(a, 'README.md'), 'utf8')).toContain('mkdir -p .stillcrypt/staging');
	});

	it('ships the .gitignore StillCrypt would write, so locking it changes nothing in Git', async () => {
		expect(readFileSync(join(a, '.gitignore'), 'utf8')).toBe('.stillcrypt/\n');
		expect(await ensureGitignored(nodeFileStore(a))).toBe(false);
	});

	it('the repo does not track a .stillcrypt/ folder in the sample vault', () => {
		const r = spawnSync('git', ['ls-files', 'sample-vault/.stillcrypt'], { encoding: 'utf8' });
		expect(r.status).toBe(0);
		expect(r.stdout).toBe('');
	});
});
