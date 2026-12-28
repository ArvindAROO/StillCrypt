/**
 * stillcrypt: work with a StillCrypt vault from the command line.
 *
 *   stillcrypt status [<vault>] [--list]
 *
 * `status` is read-only and needs no password: it shows the vault's state (design §10),
 * what a lock would encrypt, and any problems. `lock` and `unlock` arrive in M3b.
 *
 * Exit codes: 0 ok, 1 usage or bad stillcrypt.json, 3 problems found.
 * Output never contains file contents, only paths and counts.
 */
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { CONFIG_PATH, defaultConfig, parseConfig, type VaultConfig } from '../src/core/config/config';
import { StillCryptError } from '../src/core/errors';
import type { FileStore } from '../src/core/ports';
import { JOURNAL_PATH, scanVault, type ScanProblem } from '../src/core/state';
import { nodeFileStore } from '../src/node/fs-store';

const usage = 'usage: stillcrypt status [<vault>] [--list]';

class CliExit extends Error {
	constructor(
		readonly code: number,
		message: string,
	) {
		super(message);
	}
}

const files = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;

function describeProblem(p: ScanProblem): string {
	switch (p.kind) {
		case 'mixed-salts':
			return 'encrypted files use different salts';
		case 'config-mismatch':
			return `${CONFIG_PATH}'s salt or iterations differ from the encrypted files`;
		case 'damaged-header':
			return `damaged header: ${p.path}`;
		case 'unsupported-version':
			return `unsupported format version: ${p.path}`;
		case 'unreadable':
			return `can't read: ${p.path}`;
	}
}

async function loadConfig(store: FileStore): Promise<{ config: VaultConfig; present: boolean }> {
	if (!(await store.exists(CONFIG_PATH))) return { config: defaultConfig(), present: false };
	try {
		return { config: parseConfig(await store.read(CONFIG_PATH)), present: true };
	} catch (e) {
		if (e instanceof StillCryptError) throw new CliExit(1, `${CONFIG_PATH}: ${e.message}`);
		throw e;
	}
}

async function status(vaultArg: string | undefined, list: boolean): Promise<number> {
	const vault = resolve(vaultArg ?? '.');
	let isDir = false;
	try {
		isDir = statSync(vault).isDirectory();
	} catch {
		isDir = false;
	}
	if (!isDir) throw new CliExit(1, `not a folder: ${vault}`);

	const store = nodeFileStore(vault);
	const { config, present } = await loadConfig(store);
	const scan = await scanVault(store, config);
	const out: string[] = [
		`Vault: ${vault}`,
		`Config: ${present ? CONFIG_PATH : `no ${CONFIG_PATH}, using defaults`}`,
		`State: ${scan.state}`,
	];
	if (scan.state === 'recovering') out.push(`An unfinished operation needs recovery (${JOURNAL_PATH}).`);
	out.push(`Would encrypt: ${files(scan.toEncrypt.length)}`, `Encrypted: ${files(scan.encrypted.length)}`);
	for (const g of scan.kdfGroups) out.push(`  salt ${g.salt}, ${g.iterations} iterations: ${files(g.count)}`);
	if (scan.tooLarge.length > 0) out.push(`Too large to encrypt, left as plaintext (over 100 MiB): ${files(scan.tooLarge.length)}`);
	if (scan.encryptedOutOfScope.length > 0) out.push(`Encrypted but no longer in scope (decrypted at the next unlock): ${files(scan.encryptedOutOfScope.length)}`);
	if (scan.problems.length === 0) out.push('Problems: none');
	else for (const p of scan.problems) out.push(`Problem: ${describeProblem(p)}`);
	if (list) {
		for (const path of scan.encrypted) out.push(`locked   ${path}`);
		for (const f of scan.toEncrypt) out.push(`encrypt  ${f.path}`);
		for (const f of scan.tooLarge) out.push(`too-big  ${f.path}`);
	}
	process.stdout.write(out.join('\n') + '\n');
	return scan.problems.length > 0 ? 3 : 0;
}

async function main(argv: string[]): Promise<number> {
	let parsed;
	try {
		parsed = parseArgs({ args: argv, allowPositionals: true, options: { list: { type: 'boolean' } } });
	} catch (e) {
		throw new CliExit(1, `${(e as Error).message}\n${usage}`);
	}
	const [command, vault, ...rest] = parsed.positionals;
	if (command !== 'status' || rest.length > 0) throw new CliExit(1, usage);
	return status(vault, parsed.values.list ?? false);
}

main(process.argv.slice(2)).then(
	(code) => process.exit(code),
	(e: unknown) => {
		if (e instanceof CliExit) {
			process.stderr.write(e.message + '\n');
			process.exit(e.code);
		}
		process.stderr.write(`unexpected error: ${(e as Error).message}\n`);
		process.exit(1);
	},
);
