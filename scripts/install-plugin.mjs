/**
 * Copies the built plugin (main.js, manifest.json, styles.css) into a vault and marks it enabled, for trying it
 * by hand. Run `npm run build` first; `npm run sample-vault:plugin` does both for sample-vault/.
 *
 * Usage: node scripts/install-plugin.mjs [vault]     (default: sample-vault)
 *
 * Obsidian still asks once per vault to turn on community plugins (Settings, Community plugins). Never point
 * this at a vault you care about while StillCrypt is in development.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const vault = resolve(process.argv[2] ?? 'sample-vault');
const files = ['main.js', 'manifest.json', 'styles.css'];
for (const f of files) {
	if (!existsSync(f)) {
		console.error(`${f} is missing: run npm run build first.`);
		process.exit(1);
	}
}
if (!existsSync(vault)) {
	console.error(`${vault} does not exist.`);
	process.exit(1);
}

const { id } = JSON.parse(readFileSync('manifest.json', 'utf8'));
const pluginDir = join(vault, '.obsidian', 'plugins', id);
mkdirSync(pluginDir, { recursive: true });
// Copies, not links: Obsidian writing into its plugin folder must never reach this repo's files.
for (const f of files) copyFileSync(f, join(pluginDir, f));

const listPath = join(vault, '.obsidian', 'community-plugins.json');
const enabled = existsSync(listPath) ? JSON.parse(readFileSync(listPath, 'utf8')) : [];
if (!enabled.includes(id)) writeFileSync(listPath, `${JSON.stringify([...enabled, id], null, 2)}\n`);
console.log(`Installed ${id} into ${pluginDir}. In Obsidian, reload the vault and turn on community plugins if asked.`);
