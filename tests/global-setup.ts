/**
 * Once per `npm test`: an empty file for GIT_CONFIG_GLOBAL, so real-git tests never read the machine's
 * ~/.gitconfig (tests/helpers/git-sandbox.ts). Its folder is removed when the run ends.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
	export interface ProvidedContext {
		emptyGitConfig: string;
	}
}

export default function setup(project: TestProject): () => void {
	const dir = mkdtempSync(join(tmpdir(), 'stillcrypt-gitcfg-'));
	const file = join(dir, 'empty');
	writeFileSync(file, '');
	project.provide('emptyGitConfig', file);
	return () => rmSync(dir, { recursive: true, force: true });
}
