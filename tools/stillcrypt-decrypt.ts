/**
 * stillcrypt-decrypt: decrypt StillCrypt v1 files without Obsidian (docs/FORMAT.md section 14).
 *
 *   stillcrypt-decrypt <file|vault-dir> [--out <dir>] [--password-stdin]
 *
 * Exit codes: 0 ok, 1 usage, 2 wrong password or damaged file(s), 3 mixed salts.
 *
 * Every file is its own event: the vault is scanned for paths only, each file is read, decrypted
 * and written on its own, and plaintext files are copied without being read into memory.
 */
import { closeSync, copyFileSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { deriveVaultKeys, type KdfParams, type VaultKeys } from '../src/core/crypto/keys';
import { StillCryptError } from '../src/core/errors';
import { decryptFile, KDF_PROBE_BYTES, peekKdfParams } from '../src/core/file-codec';
import { toBase64 } from '../src/core/format/bytes';
import { isLocked } from '../src/core/format/container';

const SKIP_DIRS = new Set(['.git', '.stillcrypt']);
/** If this many locked files all fail, the password is wrong (or every one of them is damaged). */
const PASSWORD_PROBES = 3;

const usage = 'usage: stillcrypt-decrypt <file|vault-dir> [--out <dir>] [--password-stdin]';

class CliExit extends Error {
	constructor(
		readonly code: number,
		message: string,
	) {
		super(message);
	}
}

/** Paths only: files are read one at a time, so memory stays bounded by the largest file. */
interface Entry {
	readonly rel: string;
	readonly abs: string;
}

function walk(dir: string, base: string, out: Entry[]): void {
	for (const d of readdirSync(dir, { withFileTypes: true })) {
		const abs = join(dir, d.name);
		if (d.isDirectory()) {
			if (!(dir === base && SKIP_DIRS.has(d.name))) walk(abs, base, out);
		} else if (d.isFile()) {
			out.push({ rel: relative(base, abs).split(sep).join('/'), abs });
		}
	}
}

function readHead(abs: string): Uint8Array {
	const fd = openSync(abs, 'r');
	try {
		const buf = new Uint8Array(KDF_PROBE_BYTES);
		return buf.subarray(0, readSync(fd, buf, 0, KDF_PROBE_BYTES, 0));
	} finally {
		closeSync(fd);
	}
}

function writeAtomic(path: string, data: Uint8Array): void {
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.stillcrypt-tmp`;
	writeFileSync(tmp, data);
	renameSync(tmp, path);
}

function copyInto(out: string, e: Entry): void {
	const dest = join(out, e.rel);
	mkdirSync(dirname(dest), { recursive: true });
	copyFileSync(e.abs, dest);
}

/** Real path of `p`, or of its nearest existing ancestor joined with the rest (for a not-yet-created --out). */
function realish(p: string): string {
	const abs = resolve(p);
	let probe = abs;
	while (true) {
		try {
			return join(realpathSync.native(probe), relative(probe, abs));
		} catch {
			const parent = dirname(probe);
			if (parent === probe) return abs;
			probe = parent;
		}
	}
}

/** macOS and Windows file systems are case-insensitive by default. */
const fold = (p: string) => (process.platform === 'darwin' || process.platform === 'win32' ? p.toLowerCase() : p);

function isInside(child: string, parent: string): boolean {
	const c = fold(realish(child));
	const p = fold(realish(parent));
	return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep);
}

/** Reads the password, removing one trailing "\n" or "\r\n" (FORMAT.md section 14). */
async function readPassword(fromStdin: boolean): Promise<string> {
	if (fromStdin) {
		const chunks: Buffer[] = [];
		for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
		const text = Buffer.concat(chunks).toString('utf8');
		return text.replace(/\r?\n$/, '');
	}
	const { default: password } = await import('@inquirer/password');
	return password({ message: 'StillCrypt password', mask: true });
}

const paramsKey = (p: KdfParams) => `${p.iterations}:${toBase64(p.salt)}`;

/** Groups locked files by salt using only their first bytes; a vault must use one salt. */
function kdfParamsOf(locked: Entry[]): KdfParams {
	const groups = new Map<string, { params: KdfParams; paths: string[] }>();
	for (const e of locked) {
		let p: KdfParams;
		try {
			p = peekKdfParams(e.rel, readHead(e.abs));
		} catch (err) {
			if (!(err instanceof StillCryptError)) throw err;
			throw new CliExit(2, `damaged or unsupported file: ${e.rel} (${err.message})`);
		}
		const g = groups.get(paramsKey(p)) ?? { params: p, paths: [] };
		g.paths.push(e.rel);
		groups.set(paramsKey(p), g);
	}
	if (groups.size > 1) {
		const lines = [...groups.values()].map((g, i) => `  salt ${i + 1}: ${g.paths.join(', ')}`);
		throw new CliExit(3, `files use different salts:\n${lines.join('\n')}`);
	}
	return [...groups.values()][0]!.params;
}

async function tryDecrypt(keys: VaultKeys, e: Entry): Promise<Uint8Array | null> {
	try {
		return (await decryptFile(keys, e.rel, new Uint8Array(readFileSync(e.abs)))).plaintext;
	} catch (err) {
		if (err instanceof StillCryptError) return null;
		throw err;
	}
}

async function main(argv: string[]): Promise<void> {
	let parsed;
	try {
		parsed = parseArgs({
			args: argv,
			allowPositionals: true,
			options: { out: { type: 'string' }, 'password-stdin': { type: 'boolean' }, help: { type: 'boolean' } },
		});
	} catch (e) {
		throw new CliExit(1, `${(e as Error).message}\n${usage}`);
	}
	if (parsed.values.help) {
		process.stdout.write(usage + '\n');
		return;
	}
	if (parsed.positionals.length !== 1) throw new CliExit(1, usage);
	const target = resolve(parsed.positionals[0]!);
	const out = parsed.values.out === undefined ? undefined : resolve(parsed.values.out);
	const isDir = statSync(target, { throwIfNoEntry: false })?.isDirectory();
	if (isDir === undefined) throw new CliExit(1, `not found: ${parsed.positionals[0]}`);

	let entries: Entry[];
	if (isDir) {
		if (out === undefined) throw new CliExit(1, `--out is required when decrypting a folder\n${usage}`);
		if (isInside(out, target)) throw new CliExit(1, '--out must be outside the vault, or plaintext would land in it');
		entries = [];
		walk(target, target, entries);
	} else {
		entries = [{ rel: basename(target), abs: target }];
		if (!isLocked(entries[0]!.rel, readHead(target))) throw new CliExit(1, `not a locked StillCrypt file: ${entries[0]!.rel}`);
		if (out !== undefined && fold(realish(join(out, entries[0]!.rel))) === fold(realish(target))) {
			throw new CliExit(1, '--out would overwrite the locked file itself');
		}
	}

	const locked = entries.filter((e) => isLocked(e.rel, readHead(e.abs)));
	const lockedSet = new Set(locked);
	if (locked.length === 0) {
		for (const e of entries) copyInto(out!, e);
		process.stderr.write(`no locked files; copied ${entries.length} into ${out}\n`);
		return;
	}

	const keys = await deriveVaultKeys(await readPassword(parsed.values['password-stdin'] === true), kdfParamsOf(locked));

	// Prove the password before writing anything. AES-GCM can't tell a wrong password from a
	// damaged file, but across several files it can: if every probe fails, the password is wrong.
	const probed = new Map<Entry, Uint8Array | null>();
	for (const e of locked.slice(0, PASSWORD_PROBES)) {
		const plaintext = await tryDecrypt(keys, e);
		probed.set(e, plaintext);
		if (plaintext !== null) break;
	}
	if (![...probed.values()].some((p) => p !== null)) {
		const tried = [...probed.keys()].map((e) => e.rel);
		throw new CliExit(2, `wrong password (or every file tried is damaged: ${tried.join(', ')})`);
	}

	if (!isDir && out === undefined) {
		process.stdout.write(probed.get(entries[0]!)!);
		return;
	}

	const damaged: string[] = [];
	for (const e of entries) {
		if (!lockedSet.has(e)) {
			copyInto(out!, e);
			continue;
		}
		const plaintext = probed.has(e) ? probed.get(e)! : await tryDecrypt(keys, e);
		if (plaintext === null) damaged.push(e.rel);
		else writeAtomic(join(out!, e.rel), plaintext);
	}
	const copied = entries.length - locked.length;
	if (damaged.length > 0) {
		throw new CliExit(
			2,
			`could not decrypt ${damaged.length} damaged file(s):\n  ${damaged.join('\n  ')}\n` +
				`the export in ${out} is incomplete: ${locked.length - damaged.length} decrypted, ${copied} copied`,
		);
	}
	process.stderr.write(`decrypted ${locked.length} file(s), copied ${copied} into ${out}\n`);
}

main(process.argv.slice(2)).catch((err: unknown) => {
	if (err instanceof CliExit) {
		process.stderr.write(err.message + '\n');
		process.exit(err.code);
	}
	process.stderr.write(`unexpected error: ${(err as Error).message}\n`);
	process.exit(1);
});
