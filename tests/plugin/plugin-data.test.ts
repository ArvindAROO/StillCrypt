import { describe, expect, it } from 'vitest';
import { parseIdleMinutes, parsePluginData, rememberConfig } from '../../src/plugin/plugin-data';
import type { VaultStatus } from '../../src/plugin/status';

const status = (salt: string | null) => ({ salt }) as VaultStatus;

describe('plugin data', () => {
	const DEFAULT = { version: 1, configSalt: null, remember: false, idleLock: false, idleMinutes: 15, welcomed: false, historyDismissed: false };

	it('anything unexpected gives the default', () => {
		for (const raw of [undefined, null, 'x', [], { version: 2, configSalt: 'a' }]) {
			expect(parsePluginData(raw)).toEqual(DEFAULT);
		}
		expect(parsePluginData({ version: 1, configSalt: 'abc=' })).toEqual({ ...DEFAULT, configSalt: 'abc=' });
	});

	it('M4a data gives the new device settings their defaults', () => {
		expect(parsePluginData({ version: 1, configSalt: 'abc=' })).toEqual({ ...DEFAULT, configSalt: 'abc=' });
	});

	it('M4b data gives historyDismissed its default (M5a)', () => {
		expect(parsePluginData({ version: 1, configSalt: null, welcomed: true })).toEqual({ ...DEFAULT, welcomed: true, historyDismissed: false });
		expect(parsePluginData({ version: 1, historyDismissed: 'yes' }).historyDismissed).toBe(false);
	});

	it('a bad field resets only itself', () => {
		const good = { version: 1, configSalt: 'abc=', remember: true, idleLock: true, idleMinutes: 30, welcomed: true, historyDismissed: true };
		expect(parsePluginData(good)).toEqual(good);
		for (const idleMinutes of [0, 1441, 2.5, '10', null]) expect(parsePluginData({ ...good, idleMinutes })).toEqual({ ...good, idleMinutes: 15 });
		expect(parsePluginData({ ...good, configSalt: 5 })).toEqual({ ...good, configSalt: null });
		expect(parsePluginData({ ...good, remember: 'yes' })).toEqual({ ...good, remember: false });
		expect(parsePluginData({ ...good, idleLock: 1 })).toEqual({ ...good, idleLock: false });
		expect(parsePluginData({ ...good, welcomed: null })).toEqual({ ...good, welcomed: false });
		for (const idleMinutes of [1, 1440]) expect(parsePluginData({ ...good, idleMinutes }).idleMinutes).toBe(idleMinutes);
	});

	it('remembers a new salt once, and never forgets it when stillcrypt.json disappears', () => {
		const d = parsePluginData(undefined);
		const next = rememberConfig(d, status('abc='))!;
		expect(next).toEqual({ ...DEFAULT, configSalt: 'abc=' });
		expect(rememberConfig(next, status('abc='))).toBeNull();
		expect(rememberConfig(next, status(null))).toBeNull();
	});
});

describe('parseIdleMinutes: what the idle minutes field accepts', () => {
	it.each(['1', '15', '1440', '0015'])('takes %j', (text) => {
		expect(parseIdleMinutes(text)).toBe(Number(text));
	});

	it.each(['', '0', '1441', '1e3', '-10', '+3', '1.5', ' 5 ', '0x10', 'abc'])('refuses %j', (text) => {
		expect(parseIdleMinutes(text)).toBeNull();
	});
});
