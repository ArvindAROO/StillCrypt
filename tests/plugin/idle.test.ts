import { describe, expect, it } from 'vitest';
import { IdleClock, shouldIdleLock } from '../../src/plugin/idle';
import { parsePluginData } from '../../src/plugin/plugin-data';

const MIN = 60_000;
const settings = { ...parsePluginData(undefined), remember: true, idleLock: true, idleMinutes: 15 };
const due = { settings, keyHeld: true, busy: false, state: 'unlocked' as const, recovery: null, idleMs: 15 * MIN };

describe('shouldIdleLock (design section 13, M4b decisions)', () => {
	it('locks an unlocked or mixed vault once the idle time has passed', () => {
		expect(shouldIdleLock(due)).toBe(true);
		expect(shouldIdleLock({ ...due, state: 'mixed' })).toBe(true);
	});

	it.each([
		['Remember off', { settings: { ...settings, remember: false } }],
		['idle lock off', { settings: { ...settings, idleLock: false } }],
		['no key held', { keyHeld: false }],
		['an operation running', { busy: true }],
		['recovery running', { recovery: 'running' }],
		['recovery waiting for the user', { recovery: { conflicts: ['a.md'], blocked: null } }],
		['already locked', { state: 'locked' }],
		['not set up', { state: 'setup' }],
		['recovering', { state: 'recovering' }],
		['a broken config', { state: 'broken-config' }],
		['no status yet', { state: null }],
		['one millisecond short', { idleMs: 15 * MIN - 1 }],
	] as const)('does nothing with %s', (_name, over) => {
		expect(shouldIdleLock({ ...due, ...over })).toBe(false);
	});
});

describe('IdleClock', () => {
	it('counts from the last input', () => {
		const c = new IdleClock(0);
		expect(c.idleFor(5000)).toBe(5000);
		c.touch(1000);
		expect(c.idleFor(61_000)).toBe(60_000);
	});
});
