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
