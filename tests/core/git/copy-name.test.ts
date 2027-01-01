import { describe, expect, it } from 'vitest';
import { copyName } from '../../../src/core/git/copy-name';

const none = () => Promise.resolve(false);
const takenSet = (...paths: string[]) => (p: string) => Promise.resolve(paths.includes(p));

describe('copyName (design section 12, M5b decisions)', () => {
	it('puts the suffix before the extension, in the same folder', async () => {
		expect(await copyName('Daily/2026-12-26.md', none)).toBe('Daily/2026-12-26 (remote conflict).md');
		expect(await copyName('Home.md', none)).toBe('Home (remote conflict).md');
		expect(await copyName('a.tar.gz', none)).toBe('a.tar (remote conflict).gz');
		expect(await copyName('notes/README', none)).toBe('notes/README (remote conflict)');
	});

	it('a dot-file keeps its whole name', async () => {
		expect(await copyName('.gitignore', none)).toBe('.gitignore (remote conflict)');
		expect(await copyName('sub/.env.local', none)).toBe('sub/.env (remote conflict).local');
	});

	it('a leading dash, spaces and non-ASCII stay as they are', async () => {
		expect(await copyName('notes/-x.md', none)).toBe('notes/-x (remote conflict).md');
		expect(await copyName('Caf\u00e9/\u65e5\u8a18 one.md', none)).toBe('Caf\u00e9/\u65e5\u8a18 one (remote conflict).md');
	});

	it('a dot in a folder name is not an extension', async () => {
		expect(await copyName('v1.2/notes', none)).toBe('v1.2/notes (remote conflict)');
	});

	it('a taken name counts up from 2', async () => {
		expect(await copyName('a.md', takenSet('a (remote conflict).md'))).toBe('a (remote conflict 2).md');
		expect(await copyName('a.md', takenSet('a (remote conflict).md', 'a (remote conflict 2).md'))).toBe('a (remote conflict 3).md');
	});
});
