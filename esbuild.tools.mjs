// Builds the standalone CLIs in tools/ from src/core (design section 15). Output is self-contained:
// no node_modules needed at runtime.
import esbuild from 'esbuild';

const production = process.argv.includes('production');

await esbuild.build({
	entryPoints: { 'stillcrypt-decrypt': 'tools/stillcrypt-decrypt.ts', stillcrypt: 'tools/stillcrypt.ts' },
	outdir: 'dist/tools',
	outExtension: { '.js': '.mjs' },
	bundle: true,
	platform: 'node',
	format: 'esm',
	target: 'node22',
	banner: {
		js: [
			'#!/usr/bin/env node',
			"import { createRequire as __stillcryptCreateRequire } from 'node:module';",
			'const require = __stillcryptCreateRequire(import.meta.url);',
		].join('\n'),
	},
	minify: production,
	sourcemap: production ? false : 'inline',
	logLevel: 'warning',
});
