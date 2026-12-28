import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('plugin bundle', () => {
	it('bundles its own pinned lezer instead of using Obsidian\'s copy (design section 8: an Obsidian update must not change footer bytes)', () => {
		const config = readFileSync('esbuild.config.mjs', 'utf8');
		expect(config).not.toMatch(/'@lezer\/common'/);
		expect(config).not.toMatch(/'@lezer\/highlight'/);
	});
});
