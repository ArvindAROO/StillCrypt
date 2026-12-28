import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

// Byte-exact fixtures must never be rewritten by Git's line-ending conversion (design section 12).
it.each(['sample-vault/Notes/Windows line endings.md', 'test-vectors/v1.json', 'sample-vault/M0 checks/Locked note.md'])(
	'%s is not subject to line-ending conversion',
	(path) => {
		const r = spawnSync('git', ['check-attr', 'text', '--', path], { encoding: 'utf8' });
		expect(r.status).toBe(0);
		expect(r.stdout.trim()).toBe(`${path}: text: unset`);
	},
);
