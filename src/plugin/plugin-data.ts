/**
 * The plugin's own data (Obsidian's data.json for this plugin): only what this device needs to remember.
 * - The salt is remembered so a vanished stillcrypt.json is reported as deleted, not as a new vault (design
 *   section 9). It is never used to make file bytes (CFG-1), and isn't secret.
 * - The device settings (design section 9): "Remember until Obsidian closes" and "Lock after idle time".
 *   They never reach stillcrypt.json, and no key or password is ever kept here (ENC-8).
 * - welcomed: the panel has opened by itself once, on the plugin's first run in this vault.
 * - historyDismissed: the "Earlier commits are still readable" card was closed for good (design section 12, M5a).
 */
import type { VaultStatus } from './status';

export interface PluginData {
	version: 1;
	configSalt: string | null;
	remember: boolean;
	idleLock: boolean;
	/** Whole minutes, 1 to 1440. */
	idleMinutes: number;
	welcomed: boolean;
	historyDismissed: boolean;
}

export const DEFAULT_IDLE_MINUTES = 15;
export const MAX_IDLE_MINUTES = 1440;

const DEFAULT: PluginData = { version: 1, configSalt: null, remember: false, idleLock: false, idleMinutes: DEFAULT_IDLE_MINUTES, welcomed: false, historyDismissed: false };

export const isIdleMinutes = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_IDLE_MINUTES;

/** The idle minutes field's text as minutes: digits only, 1 to 1440; null for anything else (1e3, -10, 1.5). */
export function parseIdleMinutes(text: string): number | null {
	if (!/^[0-9]+$/.test(text)) return null;
	const minutes = Number(text);
	return isIdleMinutes(minutes) ? minutes : null;
}

const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);

/** Whatever loadData() returned. Another version gives the defaults; within version 1 a bad field resets only itself. */
export function parsePluginData(raw: unknown): PluginData {
	if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT };
	const o = raw as Record<string, unknown>;
	if (o.version !== 1) return { ...DEFAULT };
	return {
		version: 1,
		configSalt: typeof o.configSalt === 'string' ? o.configSalt : null,
		remember: bool(o.remember, DEFAULT.remember),
		idleLock: bool(o.idleLock, DEFAULT.idleLock),
		idleMinutes: isIdleMinutes(o.idleMinutes) ? o.idleMinutes : DEFAULT.idleMinutes,
		welcomed: bool(o.welcomed, DEFAULT.welcomed),
		historyDismissed: bool(o.historyDismissed, DEFAULT.historyDismissed),
	};
}

/** The data to save after a status read, or null when nothing changed. A missing config never clears it. */
export function rememberConfig(data: PluginData, status: VaultStatus): PluginData | null {
	if (status.salt === null || status.salt === data.configSalt) return null;
	return { ...data, configSalt: status.salt };
}
