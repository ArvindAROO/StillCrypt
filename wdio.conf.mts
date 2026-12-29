/**
 * End-to-end tests in real Obsidian (design section 16), with wdio-obsidian-service. On macOS, Obsidian opens
 * as a normal, visible window. The tooling is untrusted: the Obsidian versions come from
 * tests/e2e/obsidian-versions.json in this repo, not the author's live list, and scripts/e2e-fetch.mjs checks
 * every download against committed hashes before this runs.
 *
 * Run with: npm run test:e2e
 *   (default)            the newest Obsidian in tests/e2e/versions.json (the last entry)
 *   E2E_VERSION=all      every version there, the oldest supported one included (before a release)
 *   E2E_VERSION=1.13.4   only that Obsidian version
 *   E2E_SLOW_MS=600      pause this long after each interaction, one window at a time, to watch it
 */
/// <reference types="@wdio/globals/types" />
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

interface E2EVersion {
	appVersion: string;
	installerVersion: string;
}

const all = (JSON.parse(readFileSync('tests/e2e/versions.json', 'utf8')) as { versions: E2EVersion[] }).versions;
// The same choice as scripts/e2e-fetch.mjs makes; keep the two in step.
const only = process.env.E2E_VERSION || 'newest';
const versions = only === 'all' ? all : only === 'newest' ? all.slice(-1) : all.filter((v) => v.appVersion === only);
if (versions.length === 0) throw new Error(`E2E_VERSION=${only} is not in tests/e2e/versions.json`);
const slow = Number(process.env.E2E_SLOW_MS || 0);

export const config: WebdriverIO.Config = {
	runner: 'local',
	framework: 'mocha',
	specs: ['./tests/e2e/specs/**/*.e2e.ts'],
	maxInstances: slow > 0 ? 1 : Number(process.env.WDIO_MAX_INSTANCES || 2),
	capabilities: versions.map(({ appVersion, installerVersion }) => ({
		browserName: 'obsidian',
		'wdio:obsidianOptions': {
			appVersion,
			installerVersion,
			plugins: ['.'],
			vault: 'tests/e2e/vaults/basic',
		},
	})),
	services: [['obsidian', { versionsUrl: pathToFileURL(path.resolve('tests/e2e/obsidian-versions.json')).href }]],
	reporters: ['obsidian'],
	cacheDir: path.resolve('.obsidian-cache'),
	injectGlobals: false,
	mochaOpts: { ui: 'bdd', timeout: slow > 0 ? 600_000 : 60_000 },
	waitforInterval: 250,
	waitforTimeout: 5_000,
	logLevel: 'warn',
};
