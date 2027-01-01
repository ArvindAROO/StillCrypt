/**
 * What the panel shows about the vault (design sections 10 and 13), from a read-only scan: no op lock,
 * nothing written. No obsidian import: unit-tested with the memory store.
 */
import { CONFIG_PATH, parseConfig, readConfig, type VaultConfig } from '../core/config/config';
import { configDifferences, splitConflict, type ConfigField } from '../core/config/conflict';
import { StillCryptError } from '../core/errors';
import { toBase64, utf8Decode, utf8Encode } from '../core/format/bytes';
import { needsSetup } from '../core/ops/open-vault';
import type { VaultSettings } from '../core/ops/settings';
import type { FileStore } from '../core/ports';
import { describeProblem, scanVault } from '../core/state';
import { JOURNAL_PATH } from '../core/txn/paths';

export type PanelState = 'setup' | 'unlocked' | 'locked' | 'mixed' | 'recovering' | 'broken-config';

export type BrokenConfig =
	| { conflict: true; /** null when a side of the conflict doesn't parse either */ differences: ConfigField[] | null }
	| { conflict: false; reason: string };

export interface VaultStatus {
	state: PanelState;
	/** In-scope plaintext: what a lock would encrypt. */
	plaintext: number;
	encrypted: number;
	/** Files turning "Encrypt attachments" on would add; 0 when it is on. */
	attachmentsOff: number;
	tooLarge: Array<{ path: string; size: number }>;
	configPresent: boolean;
	/** The config's salt (base64) when it has one. */
	salt: string | null;
	/** Links and tags both off: whole notes encrypted, no graph while locked. */
	footerOff: boolean;
	brokenConfig: BrokenConfig | null;
	/** The "This vault" settings from stillcrypt.json (or the defaults); null while recovering or broken. */
	settings: VaultSettings | null;
	/** describeProblem() of each scan problem. */
	problems: string[];
}

const empty = (over: Partial<VaultStatus>): VaultStatus => ({
	state: 'unlocked',
	plaintext: 0,
	attachmentsOff: 0,
	encrypted: 0,
	tooLarge: [],
	configPresent: true,
	salt: null,
	footerOff: false,
	brokenConfig: null,
	settings: null,
	problems: [],
	...over,
});

export async function readStatus(store: FileStore): Promise<VaultStatus> {
	if (await store.exists(JOURNAL_PATH)) return empty({ state: 'recovering' });
	let config: VaultConfig;
	let present: boolean;
	try {
		({ config, present } = await readConfig(store));
	} catch (e) {
		if (!(e instanceof StillCryptError) || e.code !== 'BAD_CONFIG') throw e;
		return empty({ state: 'broken-config', brokenConfig: await describeBroken(store, e.message) });
	}
	const scan = await scanVault(store, config);
	const state = scan.state === 'unlocked' && needsSetup(config, scan) ? 'setup' : scan.state;
	return {
		state,
		plaintext: scan.toEncrypt.length,
		encrypted: scan.encrypted.length,
		attachmentsOff: scan.attachmentsOff,
		tooLarge: scan.tooLarge.map((f) => ({ path: f.path, size: f.size })),
		configPresent: present,
		salt: config.kdf ? toBase64(config.kdf.salt) : null,
		footerOff: !config.footer.links && !config.footer.tags,
		brokenConfig: null,
		settings: { scope: config.scope, attachments: config.attachments, footer: config.footer },
		problems: scan.problems.map(describeProblem),
	};
}

async function describeBroken(store: FileStore, reason: string): Promise<BrokenConfig> {
	const sides = splitConflict(utf8Decode(await store.read(CONFIG_PATH)));
	if (!sides) return { conflict: false, reason };
	try {
		return { conflict: true, differences: configDifferences(parseConfig(utf8Encode(sides.ours)), parseConfig(utf8Encode(sides.theirs))) };
	} catch {
		return { conflict: true, differences: null };
	}
}
