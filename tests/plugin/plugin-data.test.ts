import { describe, expect, it } from 'vitest';
import { parsePluginData, rememberConfig } from '../../src/plugin/plugin-data';
import type { VaultStatus } from '../../src/plugin/status';

const status = (salt: string | null) => ({ salt }) as VaultStatus;

describe('plugin data', () => {
	it('anything unexpected gives the default', () => {
		for (const raw of [undefined, null, 'x', [], { configSalt: 5 }, { version: 2, configSalt: 'a' }]) {
			expect(parsePluginData(raw)).toEqual({ version: 1, configSalt: null });
		}
		expect(parsePluginData({ version: 1, configSalt: 'abc=' })).toEqual({ version: 1, configSalt: 'abc=' });
	});

	it('remembers a new salt once, and never forgets it when stillcrypt.json disappears', () => {
		const d = parsePluginData(undefined);
		const next = rememberConfig(d, status('abc='))!;
		expect(next).toEqual({ version: 1, configSalt: 'abc=' });
		expect(rememberConfig(next, status('abc='))).toBeNull();
		expect(rememberConfig(next, status(null))).toBeNull();
	});
});
