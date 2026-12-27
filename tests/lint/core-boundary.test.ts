import { ESLint } from 'eslint';
import { rmSync, writeFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// Probes are real files under src/ so the type-aware ESLint project includes them; removed in finally.
async function restricted(path: string, mod: string): Promise<boolean> {
	writeFileSync(path, `import '${mod}';\nexport {};\n`);
	try {
		const [res] = await new ESLint().lintFiles([path]);
		return res!.messages.some((m) => m.ruleId === 'no-restricted-imports');
	} finally {
		rmSync(path);
	}
}

it('rejects obsidian and node imports inside src/core', async () => {
	for (const mod of ['obsidian', 'node:fs', 'fs', 'path', 'electron']) {
		expect(await restricted('src/core/__probe__.ts', mod), mod).toBe(true);
	}
}, 60_000);

it('allows them in src/plugin', async () => {
	expect(await restricted('src/plugin/__probe__.ts', 'obsidian')).toBe(false);
}, 60_000);
