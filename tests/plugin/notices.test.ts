import { describe, expect, it } from 'vitest';
import { Dismissals, noticesFor, type NoticeContext, type NoticeId } from '../../src/plugin/notices';
import type { VaultStatus } from '../../src/plugin/status';

const status = (over: Partial<VaultStatus> = {}): VaultStatus => ({
	state: 'unlocked',
	plaintext: 3,
	encrypted: 0,
	tooLarge: [],
	configPresent: true,
	salt: 'c2FsdA==',
	footerOff: false,
	brokenConfig: null,
	settings: null,
	problems: [],
	newerFiles: [],
	...over,
});
const ctx = (over: Partial<NoticeContext> = {}, s: Partial<VaultStatus> = {}): NoticeContext => ({
	status: status(s),
	rememberedSalt: null,
	recovery: null,
	pendingNewPassword: false,
	...over,
});
const ids = (c: NoticeContext): NoticeId[] => noticesFor(c).map((n) => n.id);
const one = (c: NoticeContext, id: NoticeId) => noticesFor(c).find((n) => n.id === id)!;

describe('noticesFor (design section 13)', () => {
	it('unlocked: only the reminder that the vault is unlocked', () => {
		expect(ids(ctx())).toEqual(['unlocked']);
		expect(one(ctx(), 'unlocked')).toMatchObject({ tone: 'warn', title: 'The vault is unlocked', closable: true });
	});

	it('setup and locked: no unlocked reminder', () => {
		expect(ids(ctx({}, { state: 'setup' }))).toEqual([]);
		expect(ids(ctx({}, { state: 'locked', plaintext: 0, encrypted: 3 }))).toEqual([]);
	});

	it('mixed: says how many files are not encrypted yet', () => {
		const n = one(ctx({}, { state: 'mixed', plaintext: 1, encrypted: 5 }), 'mixed');
		expect(n).toMatchObject({ tone: 'info', title: '1 file is not encrypted yet', closable: true });
		expect(n.body.join(' ')).toContain('the 5 locked files stay as they are');
		expect(one(ctx({}, { state: 'mixed', plaintext: 3, encrypted: 1 }), 'mixed').title).toBe('3 files are not encrypted yet');
	});

	it('too large: lists each file with its size in MiB', () => {
		const n = one(ctx({}, { tooLarge: [{ path: 'a.mov', size: 412 * 1024 * 1024 }] }), 'too-large');
		expect(n).toMatchObject({ tone: 'warn', title: "1 file can't be encrypted", list: ['a.mov (412 MiB)'], closable: true });
	});

	it('missing stillcrypt.json: "is missing", or "was deleted" when the plugin remembers it', () => {
		const missing = ctx({}, { configPresent: false, salt: null });
		expect(one(missing, 'no-config')).toMatchObject({ tone: 'warn', title: 'stillcrypt.json is missing', closable: true });
		expect(one(missing, 'no-config').body.join(' ')).toContain('and a new password');
		expect(one({ ...missing, rememberedSalt: 'c2FsdA==' }, 'no-config').title).toBe('stillcrypt.json was deleted');
		expect(ids(missing)).not.toContain('unlocked');
	});

	it('a brand-new vault shows no stillcrypt.json card; one that had it does (the approved mockup)', () => {
		const fresh = ctx({}, { state: 'setup', configPresent: false, salt: null, plaintext: 3 });
		expect(ids(fresh)).toEqual([]);
		expect(one({ ...fresh, rememberedSalt: 'c2FsdA==' }, 'no-config').title).toBe('stillcrypt.json was deleted');
	});

	it('a recovery that skipping cannot finish says what to do instead', () => {
		const config = one(ctx({ recovery: { conflicts: ['stillcrypt.json'], blocked: 'config' } }), 'conflict');
		expect(config.body.join(' ')).toContain('Put back the version of stillcrypt.json from before, then enter your password');
		expect(config.body.join(' ')).not.toContain('leave them as they are');
		const passwd = one(ctx({ recovery: { conflicts: ['a.md'], blocked: 'passwd' } }), 'conflict');
		expect(passwd.body.join(' ')).toContain('then enter the old password');
		expect(passwd.list).toEqual(['a.md']);
		expect(one(ctx({ recovery: { conflicts: ['a.md'], blocked: null } }), 'conflict').body.join(' ')).toContain('leave them as they are');
	});

	it('missing stillcrypt.json while locked: the password stays, only the settings fall back', () => {
		const body = one(ctx({}, { state: 'locked', configPresent: false, salt: null }), 'no-config').body.join(' ');
		expect(body).toContain('Locked files keep their password');
		expect(body).not.toContain('a new password');
	});

	it('links and tags off: an info card', () => {
		expect(one(ctx({}, { footerOff: true }), 'no-footer')).toMatchObject({ tone: 'info', title: 'Links and tags are off', closable: true });
	});

	it('a merge conflict in stillcrypt.json names what differs and cannot be closed', () => {
		const n = one(ctx({}, { state: 'broken-config', brokenConfig: { conflict: true, differences: ['password', 'scope'] } }), 'broken-config');
		expect(n).toMatchObject({ tone: 'err', title: 'stillcrypt.json has a merge conflict', closable: false });
		expect(n.body.join(' ')).toContain("Nothing will be locked or unlocked until it's fixed.");
		expect(n.body.join(' ')).toContain('the password and the scope rules');
	});

	it('a damaged stillcrypt.json gives the reason', () => {
		const n = one(ctx({}, { state: 'broken-config', brokenConfig: { conflict: false, newer: false, reason: 'version: must be 1' } }), 'broken-config');
		expect(n.title).toBe('stillcrypt.json is damaged');
		expect(n.body[0]).toBe("version: must be 1. Nothing will be locked or unlocked until it's fixed.");
	});

	it('a stillcrypt.json from a newer StillCrypt asks for an update, not a fix', () => {
		const c = ctx({}, { state: 'broken-config', brokenConfig: { conflict: false, newer: true, reason: 'x' } });
		expect(ids(c)).toEqual(['newer-config']);
		expect(one(c, 'newer-config')).toEqual({
			id: 'newer-config',
			tone: 'err',
			closable: false,
			title: 'stillcrypt.json is from a newer StillCrypt',
			body: ['Update StillCrypt on this device to use this vault. Nothing will be locked or unlocked until then.'],
			list: [],
		});
	});

	it('files from a newer StillCrypt get their own card, before other problems', () => {
		const c = ctx({}, { state: 'mixed', newerFiles: ['x.md'], problems: ["can't read: a.md"] });
		expect(one(c, 'newer-files')).toEqual({
			id: 'newer-files',
			tone: 'err',
			closable: false,
			title: 'Some files are from a newer StillCrypt',
			body: ['Update StillCrypt on this device to open them. Nothing will be locked or unlocked until then.'],
			list: ['x.md'],
		});
		expect(ids(c).slice(0, 2)).toEqual(['newer-files', 'problems']);
	});

	it('recovery, its conflicts, scan problems and a pending new password cannot be closed', () => {
		const c = ctx({ recovery: { conflicts: ['Daily/x.md'], blocked: null }, pendingNewPassword: true }, { problems: ["can't read: a.md"] });
		const all = noticesFor(c);
		for (const id of ['conflict', 'problems', 'new-password'] as const) expect(all.find((n) => n.id === id)!.closable).toBe(false);
		expect(all.find((n) => n.id === 'conflict')!.list).toEqual(['Daily/x.md']);
		expect(one(ctx({ recovery: 'running' }, { state: 'recovering' }), 'recovering').closable).toBe(false);
	});

	it('keeps the order of NoticeId', () => {
		const c = ctx(
			{ recovery: { conflicts: ['x.md'], blocked: null }, pendingNewPassword: true, rememberedSalt: 'a' },
			{ state: 'mixed', configPresent: false, tooLarge: [{ path: 'b', size: 1 }], footerOff: true, problems: ['p'] },
		);
		expect(ids(c)).toEqual(['conflict', 'problems', 'new-password', 'no-config', 'mixed', 'too-large', 'no-footer']);
	});
});

describe('Dismissals', () => {
	it('hides a closed card until the state changes', () => {
		const d = new Dismissals();
		const shown = noticesFor(ctx());
		expect(d.visible(shown, 'unlocked').map((n) => n.id)).toEqual(['unlocked']);
		d.close('unlocked');
		expect(d.visible(shown, 'unlocked')).toEqual([]);
		d.visible([], 'locked');
		expect(d.visible(shown, 'unlocked').map((n) => n.id)).toEqual(['unlocked']);
	});

	it('never hides a card that cannot be closed', () => {
		const d = new Dismissals();
		const shown = noticesFor(ctx({ pendingNewPassword: true }));
		d.close('new-password');
		expect(d.visible(shown, 'unlocked').map((n) => n.id)).toContain('new-password');
	});
});
