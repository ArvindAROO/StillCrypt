import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isLocked } from '../../src/core/format/container';

const CLI = 'dist/tools/stillcrypt.mjs';
const PASSWORD = 'correct horse battery staple';
const OTHER = 'another long password';
const SAMPLE_PASSWORD = 'stillcrypt sample password';
let root: string;
let n = 0;

const run = (args: string[], input?: string) =>
	spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 60_000, input: input ?? '' });

function vault(files: Record<string, string>): string {
	const dir = join(root, `v${n++}`);
	mkdirSync(dir, { recursive: true });
	for (const [rel, data] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, rel)), { recursive: true });
		writeFileSync(join(dir, rel), data);
	}
	return dir;
}

function list(dir: string): string[] {
	const out: string[] = [];
	const walk = (d: string) => {
		for (const name of readdirSync(d)) {
			const p = join(d, name);
			if (statSync(p).isDirectory()) walk(p);
			else out.push(relative(dir, p).split('\\').join('/'));
		}
	};
	walk(dir);
	return out.sort();
}
const bytes = (dir: string, rel: string) => new Uint8Array(readFileSync(join(dir, rel)));
const workFiles = (dir: string) => (existsSync(join(dir, '.stillcrypt')) ? list(join(dir, '.stillcrypt')) : []);

const notes = { 'a.md': '# A\n\nSee [[b]].\n', 'n/b.md': '# B\n' };

beforeAll(() => {
	const build = spawnSync(process.execPath, ['esbuild.tools.mjs'], { encoding: 'utf8' });
	expect(build.status, build.stderr).toBe(0);
	root = mkdtempSync(join(tmpdir(), 'stillcrypt-lock-cli-'));
}, 120_000);

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('stillcrypt lock and unlock', () => {
	it('round-trips a vault byte for byte and keeps .stillcrypt/ out of Git', () => {
		const dir = vault(notes);
		const lock = run(['lock', dir, '--password-stdin'], `${PASSWORD}\n`);
		expect(lock.status, lock.stderr).toBe(0);
		expect(lock.stdout).toContain('Locked 2 files.');
		expect(isLocked('a.md', bytes(dir, 'a.md'))).toBe(true);
		expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe('.stillcrypt/\n');
		const unlock = run(['unlock', dir, '--password-stdin'], `${PASSWORD}\n`);
		expect(unlock.status, unlock.stderr).toBe(0);
		expect(unlock.stdout).toContain('Unlocked 2 files.');
		expect(readFileSync(join(dir, 'a.md'), 'utf8')).toBe(notes['a.md']);
		expect(readFileSync(join(dir, 'n/b.md'), 'utf8')).toBe(notes['n/b.md']);
		expect(workFiles(dir)).toEqual([]);
	});

	it('a wrong password exits 2 and leaves nothing behind', () => {
		const dir = vault(notes);
		expect(run(['lock', dir, '--password-stdin'], `${PASSWORD}\n`).status).toBe(0);
		const r = run(['unlock', dir, '--password-stdin'], `${OTHER}\n`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain('wrong password');
		expect(isLocked('a.md', bytes(dir, 'a.md'))).toBe(true);
		expect(workFiles(dir)).toEqual([]);
	});

	it('a short first password exits 2', () => {
		const r = run(['lock', vault(notes), '--password-stdin'], 'short\n');
		expect(r.status).toBe(2);
		expect(r.stderr).toContain('at least 12 characters');
	});

	it('exits 4 while another live operation holds the lock', () => {
		const dir = vault({ ...notes, '.stillcrypt/op.lock': JSON.stringify({ pid: process.pid, startedAt: 0 }) });
		const r = run(['lock', dir, '--password-stdin'], `${PASSWORD}\n`);
		expect(r.status).toBe(4);
		expect(r.stderr).toContain('.stillcrypt/op.lock');
	});

	it('recovers an unfinished operation first, then locks', () => {
		const dir = vault({ ...notes, '.stillcrypt/journal.json': '{}', '.stillcrypt/staging/0': 'leftover plaintext' });
		const r = run(['lock', dir, '--password-stdin'], `${PASSWORD}\n`);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain('Rolled back an unfinished operation');
		expect(r.stdout).toContain('Locked 2 files.');
		expect(workFiles(dir)).toEqual([]);
	});

	it('prints what recovery did even when the operation after it fails', () => {
		const dir = vault(notes);
		expect(run(['lock', dir, '--password-stdin'], `${PASSWORD}\n`).status).toBe(0);
		mkdirSync(join(dir, '.stillcrypt/staging'), { recursive: true });
		writeFileSync(join(dir, '.stillcrypt/journal.json'), '{}');
		writeFileSync(join(dir, '.stillcrypt/staging/0'), 'leftover');
		const r = run(['unlock', dir, '--password-stdin'], `${OTHER}\n`);
		expect(r.status).toBe(2);
		expect(r.stdout).toContain('Rolled back an unfinished operation');
	});

	it('a refused operation leaves nothing that the next run reports as unfinished', () => {
		const dir = vault(notes);
		expect(run(['lock', dir, '--password-stdin'], 'short\n').status).toBe(2);
		const r = run(['lock', dir, '--password-stdin'], `${PASSWORD}\n`);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).not.toContain('Rolled back');
		expect(workFiles(dir)).toEqual([]);
	});

	it('refuses a read-only note with exit 3, naming it, and changes nothing', () => {
		const dir = vault(notes);
		chmodSync(join(dir, 'n/b.md'), 0o444);
		const before = bytes(dir, 'a.md');
		const r = run(['lock', dir, '--password-stdin'], `${PASSWORD}\n`);
		chmodSync(join(dir, 'n/b.md'), 0o644);
		expect(r.status).toBe(3);
		expect(r.stderr).toContain('n/b.md');
		expect(bytes(dir, 'a.md')).toEqual(before);
		expect(existsSync(join(dir, 'stillcrypt.json'))).toBe(false);
	});

	it('passwd reads the current and the new password, one per line', () => {
		const dir = vault(notes);
		expect(run(['lock', dir, '--password-stdin'], `${PASSWORD}\n`).status).toBe(0);
		const r = run(['passwd', dir, '--password-stdin'], `${PASSWORD}\n${OTHER}\n`);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain('Password changed; re-encrypted 2 files.');
		expect(run(['unlock', dir, '--password-stdin'], `${PASSWORD}\n`).status).toBe(2);
		expect(run(['unlock', dir, '--password-stdin'], `${OTHER}\n`).status).toBe(0);
	});

	it('recover says when there is nothing to do', () => {
		const r = run(['recover', vault(notes)]);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain('Nothing to recover.');
	});

	describe('a new password at lock (design section 6)', () => {
		/** A vault locked and unlocked with PASSWORD through the CLI. */
		const lockedThenUnlocked = () => {
			const dir = vault(notes);
			expect(run(['lock', dir, '--password-stdin'], `${PASSWORD}\n`).status).toBe(0);
			expect(run(['unlock', dir, '--password-stdin'], `${PASSWORD}\n`).status).toBe(0);
			return dir;
		};
		const everything = (dir: string) => Object.fromEntries(list(dir).map((rel) => [rel, readFileSync(join(dir, rel), 'utf8')]));

		it('another password without --new-password exits 2, says how, and changes nothing', () => {
			const dir = lockedThenUnlocked();
			const before = everything(dir);
			const r = run(['lock', dir, '--password-stdin'], `${OTHER}\n`);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("isn't the vault's current password");
			expect(r.stderr).toContain('--new-password');
			expect(everything(dir)).toEqual(before);
		});

		it('--new-password locks under the new password', () => {
			const dir = lockedThenUnlocked();
			const r = run(['lock', dir, '--new-password', '--password-stdin'], `${OTHER}\n`);
			expect(r.status, r.stderr).toBe(0);
			expect(r.stdout).toContain('Locked 2 files.');
			expect(r.stdout).toContain('New password set');
			expect(run(['unlock', dir, '--password-stdin'], `${PASSWORD}\n`).status).toBe(2);
			const u = run(['unlock', dir, '--password-stdin'], `${OTHER}\n`);
			expect(u.status, u.stderr).toBe(0);
			expect(readFileSync(join(dir, 'a.md'), 'utf8')).toBe(notes['a.md']);
		});

		it('--new-password on a locked vault with a wrong password exits 2 and points to passwd', () => {
			const dir = vault(notes);
			expect(run(['lock', dir, '--password-stdin'], `${PASSWORD}\n`).status).toBe(0);
			writeFileSync(join(dir, 'c.md'), '# C\n');
			const r = run(['lock', dir, '--new-password', '--password-stdin'], `${OTHER}\n`);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain('wrong password');
			expect(r.stderr).toContain('stillcrypt passwd');
			expect(readFileSync(join(dir, 'c.md'), 'utf8')).toBe('# C\n');
		});

		it('--new-password with nothing to encrypt says the password was not changed (Review Focus 3)', () => {
			const dir = lockedThenUnlocked();
			rmSync(join(dir, 'a.md'));
			rmSync(join(dir, 'n'), { recursive: true });
			const config = readFileSync(join(dir, 'stillcrypt.json'), 'utf8');
			const r = run(['lock', dir, '--new-password', '--password-stdin'], `${OTHER}\n`);
			expect(r.status, r.stderr).toBe(0);
			expect(r.stdout).toContain('password was not changed');
			expect(readFileSync(join(dir, 'stillcrypt.json'), 'utf8')).toBe(config);
		});

		it('a first lock with nothing to encrypt says the password was set, not that it was not changed', () => {
			const r = run(['lock', vault({ 'x.png': 'png bytes' }), '--new-password', '--password-stdin'], `${PASSWORD}\n`);
			expect(r.status, r.stderr).toBe(0);
			expect(r.stdout).toContain('Password set; nothing to encrypt yet.');
			expect(r.stdout).not.toContain('was not changed');
		});

		it('--new-password is only for lock', () => {
			const r = run(['unlock', vault(notes), '--new-password']);
			expect(r.status).toBe(1);
			expect(r.stderr).toContain('--new-password');
		});

		it('first lock without stillcrypt.json says the default settings are used', () => {
			const r = run(['lock', vault(notes), '--password-stdin'], `${PASSWORD}\n`);
			expect(r.status, r.stderr).toBe(0);
			expect(r.stderr).toContain('No stillcrypt.json');
			expect(r.stderr).toContain('default settings');
			const again = run(['lock', vault({ ...notes, 'stillcrypt.json': '{"version":1}' }), '--password-stdin'], `${PASSWORD}\n`);
			expect(again.stderr).not.toContain('No stillcrypt.json');
		});
	});

	it('rejects unknown commands with usage', () => {
		const r = run(['frobnicate']);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain('usage');
	});
});

describe('the sample vault (Review Focus 4, on disk)', () => {
	it('unlock then lock gives the in-scope locked samples back byte-identical, and lock is repeatable', () => {
		const dir = join(root, 'sample');
		cpSync('sample-vault', dir, { recursive: true, filter: (src) => !/[\\/]\.(obsidian|trash|stillcrypt)$/.test(src) });
		const lockedBefore = list(dir).filter((rel) => isLocked(rel, bytes(dir, rel)));
		const inScope = lockedBefore.filter((rel) => rel.endsWith('.md'));
		const original = Object.fromEntries(inScope.map((rel) => [rel, bytes(dir, rel)]));

		expect(run(['unlock', dir, '--password-stdin'], `${SAMPLE_PASSWORD}\n`).status).toBe(0);
		const lock1 = run(['lock', dir, '--password-stdin'], `${SAMPLE_PASSWORD}\n`);
		expect(lock1.status, lock1.stderr).toBe(0);
		for (const rel of inScope) expect(bytes(dir, rel), rel).toEqual(original[rel]);
		const first = Object.fromEntries(list(dir).map((rel) => [rel, bytes(dir, rel)]));

		expect(run(['unlock', dir, '--password-stdin'], `${SAMPLE_PASSWORD}\n`).status).toBe(0);
		expect(run(['lock', dir, '--password-stdin'], `${SAMPLE_PASSWORD}\n`).status).toBe(0);
		for (const rel of Object.keys(first)) if (isLocked(rel, first[rel]!)) expect(bytes(dir, rel), rel).toEqual(first[rel]);
	}, 120_000);
});
