import obsidianmd from 'eslint-plugin-obsidianmd';
import globals from 'globals';
import { globalIgnores, defineConfig } from 'eslint/config';

export default defineConfig(
	globalIgnores([
		'node_modules',
		'dist',
		'esbuild.config.mjs',
		'version-bump.mjs',
		'versions.json',
		'main.js',
		'package.json',
		'package-lock.json',
		'tsconfig.json',
		'esbuild.tools.mjs',
		'reference',
		'test-vectors',
		'coverage',
		'.superpowers',
		// Obsidian's own settings and the copied plugin (scripts/install-plugin.mjs), git-ignored.
		'sample-vault/.obsidian',
		'.obsidian-cache',
	]),
	{
		languageOptions: {
			globals: {
				...globals.browser,
			},
			parserOptions: {
				projectService: {
					allowDefaultProject: ['eslint.config.mts', 'manifest.json', 'wdio.conf.mts', 'scripts/e2e-fetch.mjs', 'scripts/install-plugin.mjs'],
				},
				tsconfigRootDir: import.meta.dirname,
				extraFileExtensions: ['.json'],
			},
		},
	},
	...obsidianmd.configs.recommended,
	{
		// Design section 5: the core must run unchanged in Obsidian, Node CLIs and future hosts.
		files: ['src/core/**/*.ts'],
		rules: {
			'no-restricted-imports': [
				'error',
				{
					patterns: [
						{
							group: ['obsidian', 'electron', 'node:*', 'fs', 'fs/*', 'path', 'path/*'],
							message: 'src/core must stay host-independent (design section 5)',
						},
					],
				},
			],
		},
	},
);
