/**
 * stillcrypt: work with a StillCrypt vault from the command line.
 *
 *   stillcrypt status  [<vault>] [--list]
 *   stillcrypt lock    [<vault>] [--password-stdin] [--new-password]
 *   stillcrypt unlock  [<vault>] [--password-stdin]
 *   stillcrypt passwd  [<vault>] [--password-stdin]   (stdin: the current password, then the new one, one per line)
 *   stillcrypt recover [<vault>] [--password-stdin] [--skip-conflicts]
 *
 * `status` is read-only and needs no password: it shows the vault's state (design section 10), what a
 * lock would encrypt, and any problems. lock, unlock and passwd first finish or undo any
 * operation a crash left behind (design section 11), then run as one transaction.
 *
 * lock --new-password: while nothing is encrypted, lock with a password that isn't the vault's current
 * one, under a new salt (design section 6). Typed, it is asked for twice; with --password-stdin the flag
 * itself is the confirmation, as at first setup. A locked or mixed vault still refuses it as wrong.
 *
 * Exit codes: 0 ok; 1 usage or bad stillcrypt.json; 2 wrong or weak password, or the two entries
 * differ; 3 the vault has problems (unreadable or damaged files, mixed salts, read-only files, an
 * unsafe .stillcrypt, or Git unable to say what it ignores); 4 busy, changed during the operation, or recovery needed or in conflict.
 * Output never contains file contents, only paths and counts. Files Git ignores are left alone, as in the panel.
 */
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { CONFIG_PATH, readConfig } from '../src/core/config/config';
import { StillCryptError, type StillCryptErrorCode } from '../src/core/errors';
import { lockVault } from '../src/core/ops/lock';
import type { AskPassword, ConfirmNewPassword } from '../src/core/ops/open-vault';
import { changePassword } from '../src/core/ops/passwd';
import type { OpContext } from '../src/core/ops/prepare';
import { unlockVault } from '../src/core/ops/unlock';
import { describeProblem, JOURNAL_PATH, scanVault } from '../src/core/state';
import { recoverVault, type RecoverResult } from '../src/core/txn/recover';
import { nodeFileStore } from '../src/node/fs-store';
import { withGitIgnored } from '../src/node/git-ignored';
import { nodeGitRunner } from '../src/node/git-runner';
import { nodeHost } from '../src/node/host';

/** The vault as the panel sees it: files Git ignores are left out. */
const vaultStore = (vault: string) => withGitIgnored(nodeFileStore(vault), nodeGitRunner(vault));

const usage = [
	'usage: stillcrypt status  [<vault>] [--list]',
	'       stillcrypt lock    [<vault>] [--password-stdin] [--new-password]',
	'       stillcrypt unlock  [<vault>] [--password-stdin]',
	'       stillcrypt passwd  [<vault>] [--password-stdin]',
	'       stillcrypt recover [<vault>] [--password-stdin] [--skip-conflicts]',
].join('\n');

class CliExit extends Error {
	constructor(
		readonly code: number,
		message: string,
	) {
		super(message);
	}
}

const EXIT: Partial<Record<StillCryptErrorCode, number>> = {
	BAD_CONFIG: 1,
	WRONG_PASSWORD: 2,
	NOT_CURRENT_PASSWORD: 2,
	WEAK_PASSWORD: 2,
	NO_PASSWORD_SET: 2,
	VAULT_PROBLEMS: 3,
	READ_ONLY: 3,
	UNSAFE_WORKDIR: 3,
	GIT_IGNORED: 3,
	BUSY: 4,
	CHANGED: 4,
	CANCELLED: 4,
	RECOVERY_NEEDED: 4,
	RECOVERY_CONFLICT: 4,
	BAD_JOURNAL: 4,
};

const files = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;

function vaultDir(arg: string | undefined): string {
	const vault = resolve(arg ?? '.');
	let isDir = false;
	try {
		isDir = statSync(vault).isDirectory();
	} catch {
		isDir = false;
	}
	if (!isDir) throw new CliExit(1, `not a folder: ${vault}`);
	return vault;
}

/** Passwords in order: from stdin one per line (only the line break removed, FORMAT.md section 14), or typed. */
function passwordSource(fromStdin: boolean): (prompt: string, confirm: boolean) => Promise<string> {
	let lines: Promise<string[]> | undefined;
	let next = 0;
	const readStdin = async () => {
		const chunks: Buffer[] = [];
		for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
		return Buffer.concat(chunks).toString('utf8').split(/\r?\n/);
	};
	return async (prompt, confirm) => {
		if (fromStdin) {
			lines ??= readStdin();
			const all = await lines;
			const line = all[next++];
			if (line === undefined || (line === '' && next === all.length)) throw new CliExit(2, `no ${prompt.toLowerCase()} on stdin`);
			return line;
		}
		const { default: password } = await import('@inquirer/password');
		const first = await password({ message: prompt, mask: true });
		if (confirm && (await password({ message: `${prompt} again`, mask: true })) !== first) {
			throw new CliExit(2, 'the two passwords differ');
		}
		return first;
	};
}

function describeRecovery(r: RecoverResult): string[] {
	switch (r.kind) {
		case 'nothing':
			return [];
		case 'rolled-back':
			return ['Rolled back an unfinished operation; its files had not been changed.'];
		case 'rolled-forward':
			return [
				'Finished an unfinished operation.',
				...r.skipped.map((p) => `left as it was (changed since the operation began): ${p}`),
			];
	}
}

async function status(vault: string, list: boolean): Promise<number> {
	const store = vaultStore(vault);
	const { config, present } = await readConfig(store);
	const scan = await scanVault(store, config);
	const out: string[] = [
		`Vault: ${vault}`,
		`Config: ${present ? CONFIG_PATH : `no ${CONFIG_PATH}, using defaults`}`,
		`State: ${scan.state}`,
	];
	if (scan.state === 'recovering') out.push(`An unfinished operation needs recovery (${JOURNAL_PATH}); run stillcrypt recover.`);
	out.push(`Would encrypt: ${files(scan.toEncrypt.length)}`, `Encrypted: ${files(scan.encrypted.length)}`);
	for (const g of scan.kdfGroups) out.push(`  salt ${g.salt}, ${g.iterations} iterations: ${files(g.count)}`);
	if (scan.tooLarge.length > 0) out.push(`Too large to encrypt, left as plaintext (over 100 MiB): ${files(scan.tooLarge.length)}`);
	if (scan.encryptedOutOfScope.length > 0) out.push(`Encrypted but no longer in scope (decrypted at the next unlock): ${files(scan.encryptedOutOfScope.length)}`);
	if (scan.problems.length === 0) out.push('Problems: none');
	else for (const p of scan.problems) out.push(`Problem: ${describeProblem(p)}`);
	if (list) {
		for (const f of scan.encrypted) out.push(`locked   ${f.path}`);
		for (const f of scan.toEncrypt) out.push(`encrypt  ${f.path}`);
		for (const f of scan.tooLarge) out.push(`too-big  ${f.path}`);
	}
	process.stdout.write(out.join('\n') + '\n');
	return scan.problems.length > 0 ? 3 : 0;
}

async function operate(command: 'lock' | 'unlock' | 'passwd', vault: string, fromStdin: boolean, newPassword: boolean): Promise<number> {
	const ctx: OpContext = { store: vaultStore(vault), host: nodeHost() };
	const out: string[] = [];
	try {
		// Printed at once: the operation that follows may fail, and what recovery did must still be said.
		const recovered = describeRecovery(await recoverVault(ctx.store, ctx.host));
		if (recovered.length > 0) process.stdout.write(recovered.join('\n') + '\n');
	} catch (e) {
		if (e instanceof StillCryptError && e.code === 'RECOVERY_CONFLICT') {
			throw new CliExit(
				4,
				`${e.message}\nRun "stillcrypt recover" to finish it: it can check those files with your password, ` +
					'and "stillcrypt recover --skip-conflicts" leaves them as they are (not after a password change, and never for stillcrypt.json).',
			);
		}
		throw e;
	}
	const passwords = passwordSource(fromStdin);
	const ask: AskPassword = (setup) => passwords(setup ? 'New StillCrypt password' : 'StillCrypt password', setup);

	if (command === 'lock') {
		if (!existsSync(join(vault, CONFIG_PATH))) {
			process.stderr.write(`No ${CONFIG_PATH}: this lock uses the default settings (encrypt every note, links on, tags and attachments off).\n`);
		}
		// Only with --new-password. Typed, the password is asked for again, so one typo can't become the new password.
		const confirmNewPassword: ConfirmNewPassword | undefined = newPassword
			? async (password) => {
					if (fromStdin) return true;
					process.stderr.write("That isn't the vault's current password. Locking with it sets a new password and encrypts every file under it.\n");
					if ((await passwords('New StillCrypt password again', false)) !== password) throw new CliExit(2, 'the two passwords differ');
					return true;
				}
			: undefined;
		let r;
		try {
			r = await lockVault(ctx, ask, { confirmNewPassword });
		} catch (e) {
			if (e instanceof StillCryptError && e.code === 'NOT_CURRENT_PASSWORD') {
				throw new CliExit(
					2,
					"That isn't the vault's current password. To lock with it as a new password instead, run again with " +
						'--new-password: every file is then encrypted under it, and other devices will need it.',
				);
			}
			if (e instanceof StillCryptError && e.code === 'WRONG_PASSWORD' && newPassword) {
				throw new CliExit(2, `${e.message}\nA new password can only be set at lock while nothing is encrypted; use "stillcrypt passwd" to change it.`);
			}
			throw e;
		}
		if (r.setup && r.encrypted === 0) out.push('Password set; nothing to encrypt yet.');
		else out.push(`Locked ${files(r.encrypted)}.`);
		if (r.newPassword) out.push('New password set: every file is encrypted under it, and other devices need it after they pull.');
		else if (newPassword && !r.setup && r.encrypted === 0) out.push('Nothing to encrypt, so the password was not changed (use stillcrypt passwd).');
		if (r.tooLarge.length > 0) {
			out.push(`Too large to encrypt, left as plaintext (over 100 MiB): ${files(r.tooLarge.length)}`);
			for (const p of r.tooLarge) out.push(`too-big  ${p}`);
		}
	} else if (command === 'unlock') {
		const r = await unlockVault(ctx, ask);
		out.push(`Unlocked ${files(r.decrypted)}.`);
		for (const f of r.renamed) for (const x of f.renames) out.push(`renamed  ${f.path}: ${x.from} -> ${x.to}`);
		for (const f of r.footerReports) out.push(`footer not carried back: ${f.path} (${f.reason})`);
	} else {
		const r = await changePassword(
			ctx,
			() => passwords('Current StillCrypt password', false),
			() => passwords('New StillCrypt password', true),
		);
		out.push(`Password changed; re-encrypted ${files(r.reencrypted)}.`);
	}
	process.stdout.write(out.join('\n') + '\n');
	return 0;
}

async function recover(vault: string, fromStdin: boolean, skipConflicts: boolean): Promise<number> {
	const store = vaultStore(vault);
	const passwords = passwordSource(fromStdin);
	const r = await recoverVault(store, nodeHost(), { askPassword: () => passwords('StillCrypt password', false), skipConflicts });
	const out = describeRecovery(r);
	process.stdout.write((out.length > 0 ? out : ['Nothing to recover.']).join('\n') + '\n');
	return 0;
}

async function main(argv: string[]): Promise<number> {
	let parsed;
	try {
		parsed = parseArgs({
			args: argv,
			allowPositionals: true,
			options: {
				list: { type: 'boolean' },
				'password-stdin': { type: 'boolean' },
				'skip-conflicts': { type: 'boolean' },
				'new-password': { type: 'boolean' },
			},
		});
	} catch (e) {
		throw new CliExit(1, `${(e as Error).message}\n${usage}`);
	}
	const [command, vaultArg, ...rest] = parsed.positionals;
	const v = parsed.values;
	const fromStdin = v['password-stdin'] === true;
	if (rest.length > 0) throw new CliExit(1, usage);
	const onlyFor = (allowed: boolean, flag: string) => {
		if (!allowed) throw new CliExit(1, `${flag} doesn't apply to ${command}\n${usage}`);
	};
	if (v.list) onlyFor(command === 'status', '--list');
	if (fromStdin) onlyFor(command !== 'status', '--password-stdin');
	if (v['skip-conflicts']) onlyFor(command === 'recover', '--skip-conflicts');
	if (v['new-password']) onlyFor(command === 'lock', '--new-password');
	switch (command) {
		case 'status':
			return status(vaultDir(vaultArg), v.list ?? false);
		case 'lock':
		case 'unlock':
		case 'passwd':
			return operate(command, vaultDir(vaultArg), fromStdin, v['new-password'] ?? false);
		case 'recover':
			return recover(vaultDir(vaultArg), fromStdin, v['skip-conflicts'] ?? false);
		default:
			throw new CliExit(1, usage);
	}
}

main(process.argv.slice(2)).then(
	(code) => process.exit(code),
	(e: unknown) => {
		if (e instanceof CliExit) {
			process.stderr.write(e.message + '\n');
			process.exit(e.code);
		}
		if (e instanceof StillCryptError) {
			const prefix = e.code === 'BAD_CONFIG' ? `${CONFIG_PATH}: ` : '';
			process.stderr.write(`${prefix}${e.message}\n`);
			process.exit(EXIT[e.code] ?? 3);
		}
		process.stderr.write(`unexpected error: ${(e as Error).message}\n`);
		process.exit(1);
	},
);
