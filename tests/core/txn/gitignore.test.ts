import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { utf8Decode } from '../../../src/core/format/bytes';
import { ensureGitignored } from '../../../src/core/txn/gitignore';
import { assertSafeWorkDir, TMP_DIR } from '../../../src/core/txn/paths';
import { nodeFileStore } from '../../../src/node/fs-store';
import { memoryStore } from '../../helpers/memory-store';
import { canSymlink } from '../../helpers/platform';

const after = async (before?: string) => {
	const store = memoryStore(before === undefined ? {} : { '.gitignore': before });
	const wrote = await ensureGitignored(store);
	const files = store.files();
	expect(Object.keys(files).filter((p) => p.startsWith(`${TMP_DIR}/`))).toEqual([]);
	return { wrote, text: utf8Decode(files['.gitignore']!) };
};

describe('ensureGitignored', () => {
	it('creates .gitignore when missing', async () => {
		expect(await after()).toEqual({ wrote: true, text: '.stillcrypt/\n' });
	});

	it('appends after the last line', async () => {
		expect((await after('node_modules/\n')).text).toBe('node_modules/\n.stillcrypt/\n');
		expect((await after('node_modules/')).text).toBe('node_modules/\n.stillcrypt/\n');
	});

	it('keeps CRLF line endings', async () => {
		expect((await after('a\r\nb\r\n')).text).toBe('a\r\nb\r\n.stillcrypt/\r\n');
	});

	it.each(['.stillcrypt/', '.stillcrypt', '/.stillcrypt/', '/.stillcrypt  \r'])('leaves %j alone', async (line) => {
		expect(await after(`x\n${line}\n`)).toEqual({ wrote: false, text: `x\n${line}\n` });
	});

	it('keeps a byte-order mark and bytes that are not UTF-8', async () => {
		const original = new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0xff, 0x0a]);
		const store = memoryStore({ '.gitignore': original });
		await ensureGitignored(store);
		expect([...store.files()['.gitignore']!]).toEqual([...original, ...new TextEncoder().encode('.stillcrypt/\n')]);
	});

	it('keeps the file mode', async () => {
		const store = memoryStore({ '.gitignore': 'x\n' });
		await store.setMode('.gitignore', 0o600);
		await ensureGitignored(store);
		expect((await store.stat('.gitignore'))!.mode).toBe(0o600);
	});
});

describe('assertSafeWorkDir', () => {
	it('accepts a missing or real folder', async () => {
		await assertSafeWorkDir(memoryStore({}));
		await assertSafeWorkDir(memoryStore({ '.stillcrypt/staging/0': 'x' }));
	});

	it('refuses .stillcrypt as a file', async () => {
		await expect(assertSafeWorkDir(memoryStore({ '.stillcrypt': 'x' }))).rejects.toMatchObject({ code: 'UNSAFE_WORKDIR' });
		await expect(assertSafeWorkDir(memoryStore({ '.stillcrypt/staging': 'x' }))).rejects.toMatchObject({ code: 'UNSAFE_WORKDIR' });
	});

	it.skipIf(!canSymlink)('refuses .stillcrypt as a symlink', async () => {
		const root = mkdtempSync(join(tmpdir(), 'stillcrypt-workdir-'));
		const outside = mkdtempSync(join(tmpdir(), 'stillcrypt-outside-'));
		try {
			mkdirSync(join(root, 'v'));
			symlinkSync(outside, join(root, 'v', '.stillcrypt'), 'junction');
			await expect(assertSafeWorkDir(nodeFileStore(join(root, 'v')))).rejects.toMatchObject({ code: 'UNSAFE_WORKDIR' });
		} finally {
			rmSync(root, { recursive: true, force: true });
			rmSync(outside, { recursive: true, force: true });
		}
	});
});
