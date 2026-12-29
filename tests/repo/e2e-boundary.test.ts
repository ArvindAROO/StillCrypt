/**
 * The end-to-end tooling is untrusted (design section 16): it never reaches the plugin, it is pinned exactly,
 * it downloads only Obsidian's own releases, and install scripts never run.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const TOOLING = /^(webdriverio|@wdio\/|wdio-obsidian-|obsidian-launcher|mocha$|@types\/mocha$)/;
const IMPORT = /\bfrom\s+['"](webdriverio|@wdio\/[^'"]*|wdio-obsidian-[^'"]*|obsidian-launcher|mocha)['"]|\brequire\(\s*['"](webdriverio|@wdio\/|wdio-obsidian-|obsidian-launcher|mocha)/;

function filesUnder(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const p = join(dir, name);
		return statSync(p).isDirectory() ? filesUnder(p) : [p];
	});
}

describe('the end-to-end tooling stays out of the plugin', () => {
	it('nothing under src/ imports it', () => {
		const offenders = filesUnder('src').filter((f) => IMPORT.test(readFileSync(f, 'utf8')));
		expect(offenders).toEqual([]);
	});

	it('every one of its packages is pinned to an exact version', () => {
		const dev = (JSON.parse(readFileSync('package.json', 'utf8')) as { devDependencies: Record<string, string> }).devDependencies;
		const pinned = Object.entries(dev).filter(([name]) => TOOLING.test(name));
		expect(pinned.length).toBeGreaterThanOrEqual(8);
		for (const [name, version] of pinned) expect(version, name).toMatch(/^\d+\.\d+\.\d+$/);
	});

	it('npm never runs install scripts', () => {
		expect(readFileSync('.npmrc', 'utf8')).toMatch(/^ignore-scripts=true$/m);
	});
});

describe('tests/e2e/obsidian-versions.json', () => {
	const file = JSON.parse(readFileSync('tests/e2e/obsidian-versions.json', 'utf8')) as {
		versions: Array<{ version: string; downloads: Record<string, string> }>;
	};

	it("links only to Obsidian's own releases", () => {
		const urls = file.versions.flatMap((v) => Object.values(v.downloads));
		expect(urls.length).toBeGreaterThan(0);
		for (const url of urls) expect(url).toMatch(/^https:\/\/github\.com\/obsidianmd\/obsidian-releases\/releases\/download\//);
	});

	it('holds exactly the versions the tests use', () => {
		const used = (JSON.parse(readFileSync('tests/e2e/versions.json', 'utf8')) as { versions: Array<{ appVersion: string; installerVersion: string }> }).versions;
		const wanted = [...new Set(used.flatMap((v) => [v.appVersion, v.installerVersion]))].sort();
		expect(file.versions.map((v) => v.version).sort()).toEqual(wanted);
	});
});

describe('tests/e2e/downloads.sha256', () => {
	it('has one "<sha256>  <path under .obsidian-cache/>" per line', () => {
		const lines = readFileSync('tests/e2e/downloads.sha256', 'utf8').split('\n').filter((l) => l !== '');
		for (const line of lines) expect(line).toMatch(/^[0-9a-f]{64} {2}(obsidian-app|obsidian-installer|electron-chromedriver)\/\S+$/);
	});
});
