/**
 * The plugin's own data (Obsidian's data.json for this plugin): only what the panel needs to remember.
 * The salt is remembered so a vanished stillcrypt.json is reported as deleted, not as a new vault (design
 * section 9). It is never used to make file bytes (CFG-1), and isn't secret.
 */
import type { VaultStatus } from './status';

export interface PluginData {
	version: 1;
	configSalt: string | null;
}

const DEFAULT: PluginData = { version: 1, configSalt: null };

/** Whatever loadData() returned; anything unexpected gives the default. */
export function parsePluginData(raw: unknown): PluginData {
	if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT };
	const o = raw as Record<string, unknown>;
	if (o.version !== 1 || (o.configSalt !== null && typeof o.configSalt !== 'string')) return { ...DEFAULT };
	return { version: 1, configSalt: o.configSalt };
}

/** The data to save after a status read, or null when nothing changed. A missing config never clears it. */
export function rememberConfig(data: PluginData, status: VaultStatus): PluginData | null {
	if (status.salt === null || status.salt === data.configSalt) return null;
	return { ...data, configSalt: status.salt };
}
