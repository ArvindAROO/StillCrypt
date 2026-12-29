/** Saving the "This vault" settings (design section 13, M4b decisions). */
import { describe, expect, it } from 'vitest';
import { CONFIG_PATH, parseConfig } from '../../../src/core/config/config';
import { bytesEqual } from '../../../src/core/format/bytes';
import { lockVault } from '../../../src/core/ops/lock';
import { saveVaultSettings } from '../../../src/core/ops/settings';
import { unlockVault } from '../../../src/core/ops/unlock';
import { JOURNAL_PATH } from '../../../src/core/txn/paths';
import { readStatus } from '../../../src/plugin/status';
import { memoryStore, type MemoryStore } from '../../helpers/memory-store';
import { ask, ctx, PASSWORD, snapshot } from '../../helpers/ops';

const notes = { 'a.md': '# A\n', 'Public/p.md': '# P\n' };
const config = (store: MemoryStore) => parseConfig(store.files()[CONFIG_PATH]!);

async function unlocked(): Promise<MemoryStore> {
	const store = memoryStore(notes);
	await lockVault(ctx(store), ask(PASSWORD));
	await unlockVault(ctx(store), ask(PASSWORD));
	return store;
}

describe('saveVaultSettings', () => {
	it('writes stillcrypt.json while unlocked and keeps kdf and check', async () => {
		const store = await unlocked();
		const before = config(store);
		const r = await saveVaultSettings(ctx(store), (s) => ({ ...s, footer: { ...s.footer, links: false } }));
		expect(r).toEqual({ written: true });
		const after = config(store);
		expect(after.footer.links).toBe(false);
		expect(bytesEqual(after.kdf!.salt, before.kdf!.salt)).toBe(true);
		expect(bytesEqual(after.check!, before.check!)).toBe(true);
	});

	it('kdf and check come from the file even if the update returns others', async () => {
		const store = await unlocked();
		const before = config(store);
		await saveVaultSettings(ctx(store), (s) => ({ ...s, kdf: null, check: null, attachments: true }) as typeof s);
		const after = config(store);
		expect(after.attachments).toBe(true);
		expect(bytesEqual(after.check!, before.check!)).toBe(true);
	});

	it('creates stillcrypt.json at setup, and the vault is still in setup', async () => {
		const store = memoryStore(notes);
		await saveVaultSettings(ctx(store), (s) => ({ ...s, scope: { mode: 'exclude', patterns: ['Public/**'] } }));
		expect(config(store)).toMatchObject({ kdf: null, check: null, scope: { mode: 'exclude', patterns: ['Public/**'] } });
		const status = await readStatus(store);
		expect(status.state).toBe('setup');
		expect(status.plaintext).toBe(1);
	});

	it('refused while anything is encrypted', async () => {
		const store = memoryStore(notes);
		await lockVault(ctx(store), ask(PASSWORD));
		const before = snapshot(store);
		await expect(saveVaultSettings(ctx(store), (s) => ({ ...s, attachments: true }))).rejects.toMatchObject({ code: 'VAULT_LOCKED' });
		expect(snapshot(store)).toEqual(before);
	});

	it('refused while op.lock is held', async () => {
		const store = await unlocked();
		store.put('.stillcrypt/op.lock', JSON.stringify({ pid: 99, startedAt: 0 }));
		const before = store.files()[CONFIG_PATH];
		await expect(saveVaultSettings(ctx(store), (s) => ({ ...s, attachments: true }))).rejects.toMatchObject({ code: 'BUSY' });
		expect(store.files()[CONFIG_PATH]).toEqual(before);
	});

	it('refused while recovery is pending', async () => {
		const store = await unlocked();
		store.put(JOURNAL_PATH, '{}');
		const before = store.files()[CONFIG_PATH];
		await expect(saveVaultSettings(ctx(store), (s) => ({ ...s, attachments: true }))).rejects.toMatchObject({ code: 'RECOVERY_NEEDED' });
		expect(store.files()[CONFIG_PATH]).toEqual(before);
	});

	it('an invalid pattern writes nothing', async () => {
		const store = await unlocked();
		const before = store.files()[CONFIG_PATH];
		await expect(saveVaultSettings(ctx(store), (s) => ({ ...s, scope: { mode: 'exclude', patterns: ['../x'] } }))).rejects.toMatchObject({
			code: 'BAD_CONFIG',
		});
		expect(store.files()[CONFIG_PATH]).toEqual(before);
	});

	it('the same settings write nothing', async () => {
		const store = await unlocked();
		const mtime = (await store.stat(CONFIG_PATH))!.mtimeMs;
		expect(await saveVaultSettings(ctx(store), (s) => s)).toEqual({ written: false });
		expect((await store.stat(CONFIG_PATH))!.mtimeMs).toBe(mtime);
	});

	it("scan problems don't block it: changing the scope can be the fix", async () => {
		const store = await unlocked();
		store.put('Private/x.md', '# X\n');
		const readHead = store.readHead.bind(store);
		store.readHead = (p, n) => (p === 'Private/x.md' ? Promise.reject(new Error('EACCES')) : readHead(p, n));
		await saveVaultSettings(ctx(store), (s) => ({ ...s, scope: { mode: 'exclude', patterns: ['Private/**'] } }));
		expect(config(store).scope.patterns).toEqual(['Private/**']);
	});

	it('a broken stillcrypt.json is refused, not overwritten', async () => {
		const store = memoryStore({ ...notes, [CONFIG_PATH]: '{' });
		await expect(saveVaultSettings(ctx(store), (s) => s)).rejects.toMatchObject({ code: 'BAD_CONFIG' });
		expect(new TextDecoder().decode(store.files()[CONFIG_PATH])).toBe('{');
	});

	it('releases the op lock and leaves no temporary file', async () => {
		const store = await unlocked();
		await saveVaultSettings(ctx(store), (s) => ({ ...s, attachments: true }));
		expect(Object.keys(store.files()).filter((p) => p.startsWith('.stillcrypt/'))).toEqual([]);
	});
});
