import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const json = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;

// minAppVersion is a version the end-to-end tests run on: the first entry of tests/e2e/versions.json.
it('sets minAppVersion to the oldest Obsidian the end-to-end tests run on', () => {
	const manifest = json<{ version: string; minAppVersion: string }>('manifest.json');
	const e2e = json<{ versions: { appVersion: string }[] }>('tests/e2e/versions.json');
	expect(manifest.minAppVersion).toBe(e2e.versions[0]?.appVersion);
	// Obsidian reads versions.json to offer older apps a compatible release.
	expect(json<Record<string, string>>('versions.json')[manifest.version]).toBe(manifest.minAppVersion);
});
