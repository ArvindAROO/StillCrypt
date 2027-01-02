import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

interface Pkg {
	dependencies: Record<string, string>;
	overrides?: Record<string, Record<string, string>>;
}
interface Lock {
	packages: Record<string, { version: string }>;
}

// simple-git is bundled into main.js, so it and what it pulls in are pinned exactly (design section 12, M5a
// decisions). debug 4.4.2 was the malicious release of September 2025.
it('pins simple-git and debug exactly', () => {
	const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as Pkg;
	expect(pkg.dependencies['simple-git']).toBe('4.3.0');
	// Used directly for its list of environment keys that change what git runs (src/node/git-runner.ts).
	expect(pkg.dependencies['@simple-git/argv-parser']).toBe('3.1.3');
	// Scoped to simple-git's tree: a global override would also move dev tools that need debug 3.
	expect(pkg.overrides?.['simple-git']?.debug).toBe('4.4.3');
	const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as Lock;
	expect(lock.packages['node_modules/simple-git']?.version).toBe('4.3.0');
	expect(lock.packages['node_modules/debug']?.version).toBe('4.4.3');
});

// The e2e tooling's tar is moved past the 7.x advisories (README, Development). tar 8 is a new API; the one
// tar call in wdio-obsidian-service packs a vault for Android, which these tests never run.
it('overrides the e2e tooling tar to 8.2.5', () => {
	const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as Pkg;
	expect(pkg.overrides?.['wdio-obsidian-service']?.tar).toBe('8.2.5');
	const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as Lock;
	expect(lock.packages['node_modules/tar']?.version).toBe('8.2.5');
});

// README, Development: every dependency is an exact version, the one package-lock.json installs.
it('pins every dependency exactly, to the version the lock file installs', () => {
	const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as Pkg & { devDependencies: Record<string, string> };
	const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as Lock;
	const all = { ...pkg.dependencies, ...pkg.devDependencies };
	const loose = Object.entries(all).filter(([name, spec]) => spec !== lock.packages[`node_modules/${name}`]?.version);
	expect(loose).toEqual([]);
});

// The Python reference too: one exact version per line, with the package's own marker where it has one.
it('pins every Python reference dependency exactly', () => {
	const lines = readFileSync('reference/python/requirements.txt', 'utf8')
		.split('\n')
		.map((l) => l.trim())
		.filter((l) => l !== '' && !l.startsWith('#'));
	expect(lines.filter((l) => !/^[A-Za-z0-9_.-]+==[0-9][0-9A-Za-z.]*(; .+)?$/.test(l))).toEqual([]);
	expect(lines.length).toBeGreaterThan(0);
});
