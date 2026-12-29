/**
 * Downloads what the end-to-end tests run (Obsidian and its ChromeDriver) into .obsidian-cache/, then checks
 * every download against tests/e2e/downloads.sha256 before any test runs (design section 16: the tooling is
 * untrusted). A download with no recorded hash fails, unless --record is passed: then its hash is appended
 * and printed, to be committed. The first hashes are recorded on first download (trust on first use), so any
 * later change to those files is caught.
 *
 * Usage: node scripts/e2e-fetch.mjs [--record]
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import ObsidianLauncher from 'obsidian-launcher';

const CACHE = resolve('.obsidian-cache');
const HASHES = resolve('tests/e2e/downloads.sha256');
const record = process.argv.includes('--record');
/** @type {Array<{ appVersion: string; installerVersion: string }>} */
const ALL_VERSIONS = JSON.parse(readFileSync(resolve('tests/e2e/versions.json'), 'utf8')).versions;
// The same choice as wdio.conf.mts makes: the newest by default, E2E_VERSION=all, or one version.
const only = process.env.E2E_VERSION || 'newest';
const E2E_VERSIONS = only === 'all' ? ALL_VERSIONS : only === 'newest' ? ALL_VERSIONS.slice(-1) : ALL_VERSIONS.filter((v) => v.appVersion === only);
if (E2E_VERSIONS.length === 0) {
	console.error(`E2E_VERSION=${only} is not in tests/e2e/versions.json`);
	process.exit(1);
}

const launcher = new ObsidianLauncher({ cacheDir: CACHE, versionsUrl: pathToFileURL(resolve('tests/e2e/obsidian-versions.json')).href });

const downloaded = new Set();
for (const { appVersion, installerVersion } of E2E_VERSIONS) {
	downloaded.add(await launcher.downloadApp(appVersion));
	const binary = await launcher.downloadInstaller(installerVersion);
	// The installer folder: .../obsidian-installer/<platform>-<arch>/Obsidian-<version>
	downloaded.add(installerFolder(binary));
	downloaded.add(dirnameOf(await launcher.downloadChromedriver(installerVersion)));
}

/** A file's SHA-256, or for a folder one over its sorted paths, file hashes and symlink targets. */
function treeHash(path) {
	const h = createHash('sha256');
	const visit = (p) => {
		const s = lstatSync(p);
		const rel = relative(path, p).split('\\').join('/');
		if (s.isSymbolicLink()) h.update(`L ${rel}\0${readlinkSync(p)}\n`);
		else if (s.isDirectory()) {
			h.update(`D ${rel}\n`);
			for (const name of readdirSync(p).sort()) visit(join(p, name));
		} else h.update(`F ${rel}\0${createHash('sha256').update(readFileSync(p)).digest('hex')}\n`);
	};
	visit(path);
	return h.digest('hex');
}

function installerFolder(binary) {
	let p = binary;
	while (!/[/\\]Obsidian-[^/\\]+$/.test(p)) p = dirnameOf(p);
	return p;
}

function dirnameOf(p) {
	return resolve(p, '..');
}

const known = new Map();
if (existsSync(HASHES)) {
	for (const line of readFileSync(HASHES, 'utf8').split('\n')) {
		const m = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
		if (m) known.set(m[2], m[1]);
	}
}

let failed = false;
for (const abs of [...downloaded].sort()) {
	const rel = relative(CACHE, abs).split('\\').join('/');
	const hash = treeHash(abs);
	const expected = known.get(rel);
	if (expected === hash) continue;
	if (expected) {
		console.error(`HASH MISMATCH: ${rel}\n  expected ${expected}\n  got      ${hash}\nDelete .obsidian-cache/ and try again; if it persists, do not run the tests.`);
		failed = true;
	} else if (record) {
		appendFileSync(HASHES, `${hash}  ${rel}\n`);
		console.log(`recorded: ${hash}  ${rel}`);
	} else {
		console.error(`No recorded hash for ${rel}. To trust this download, add this line to tests/e2e/downloads.sha256:\n${hash}  ${rel}`);
		failed = true;
	}
}
if (failed) process.exit(1);
console.log(`Checked ${downloaded.size} downloads against tests/e2e/downloads.sha256.`);
