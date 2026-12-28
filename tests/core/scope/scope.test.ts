import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { defaultConfig, type VaultConfig } from '../../../src/core/config/config';
import { compileScope, isAlwaysExcluded, isAlwaysExcludedDir } from '../../../src/core/scope/scope';

const config = (over: Partial<VaultConfig>): VaultConfig => ({ ...defaultConfig(), ...over });

describe('always excluded', () => {
	it.each(['stillcrypt.json', '.gitignore', '.obsidian/app.json', '.git/HEAD', '.stillcrypt/staging/0', 'Notes/.hidden.md', 'a/.trash/x.md'])('excludes %s', (p) => {
		expect(isAlwaysExcluded(p)).toBe(true);
	});

	it.each(['Stillcrypt.json', 'STILLCRYPT.JSON'])('excludes the config in any case (case-insensitive filesystems): %s', (p) => {
		expect(isAlwaysExcluded(p)).toBe(true);
	});

	it.each(['Notes/a.md', 'stillcrypt.json.md', 'x/stillcrypt.json'])('does not exclude %s', (p) => {
		expect(isAlwaysExcluded(p)).toBe(false);
	});

	it('prunes dot-folders only', () => {
		expect(isAlwaysExcludedDir('.git')).toBe(true);
		expect(isAlwaysExcludedDir('.obsidian')).toBe(true);
		expect(isAlwaysExcludedDir('a/.trash')).toBe(true);
		expect(isAlwaysExcludedDir('Notes')).toBe(false);
	});
});

describe('compileScope', () => {
	it('covers Markdown by default, matching the extension in any case', () => {
		const s = compileScope(defaultConfig());
		expect(s.kindOf('a.md')).toBe('markdown');
		expect(s.kindOf('a.MD')).toBe('markdown');
		expect(s.kindOf('x.png')).toBeNull();
		expect(s.kindOf('Board.canvas')).toBeNull();
	});

	it('covers every other file with attachments on', () => {
		const s = compileScope(config({ attachments: true }));
		expect(s.kindOf('x.png')).toBe('attachment');
		expect(s.kindOf('Board.canvas')).toBe('attachment');
		expect(s.kindOf('a.md')).toBe('markdown');
	});

	it('exclude mode keeps matching files in plaintext', () => {
		const s = compileScope(config({ scope: { mode: 'exclude', patterns: ['Public/**'] } }));
		expect(s.kindOf('Public/a.md')).toBeNull();
		expect(s.kindOf('Public/deep/b.md')).toBeNull();
		expect(s.kindOf('Publications/a.md')).toBe('markdown');
	});

	it('include mode covers only matching files', () => {
		const s = compileScope(config({ scope: { mode: 'include', patterns: ['Private/**', 'Journal/*.md'] } }));
		expect(s.kindOf('Private/a.md')).toBe('markdown');
		expect(s.kindOf('Journal/x.md')).toBe('markdown');
		expect(s.kindOf('Journal/x/y.md')).toBeNull();
		expect(s.kindOf('Home.md')).toBeNull();
	});

	it('matches NFC patterns against NFD paths (macOS)', () => {
		const s = compileScope(config({ scope: { mode: 'exclude', patterns: ['Notes/Café.md'.normalize('NFC')] } }));
		expect(s.kindOf('Notes/Cafe\u0301.md')).toBeNull();
	});

	it('matches NFD patterns against both forms of a path', () => {
		const s = compileScope(config({ scope: { mode: 'include', patterns: ['Journal/Cafe\u0301/**'] } }));
		expect(s.kindOf('Journal/Caf\u00e9/a.md')).toBe('markdown');
		expect(s.kindOf('Journal/Cafe\u0301/a.md')).toBe('markdown');
	});

	it('treats parentheses and other punctuation in names literally', () => {
		const inc = compileScope(config({ scope: { mode: 'include', patterns: ['Journal (private)/**', 'Notes (draft/**', 'A+B/**', 'x|y.md', 'At @home/**'] } }));
		expect(inc.kindOf('Journal (private)/2026-12-28.md')).toBe('markdown');
		expect(inc.kindOf('Notes (draft/a.md')).toBe('markdown');
		expect(inc.kindOf('A+B/a.md')).toBe('markdown');
		expect(inc.kindOf('x|y.md')).toBe('markdown');
		expect(inc.kindOf('At @home/a.md')).toBe('markdown');
		expect(inc.kindOf('Journal/a.md')).toBeNull();
		const exc = compileScope(config({ scope: { mode: 'exclude', patterns: ['Archive (2024)/**'] } }));
		expect(exc.kindOf('Archive (2024)/a.md')).toBeNull();
	});

	it('keeps glob syntax working: *, **, ?, [], {a,b}', () => {
		const s = compileScope(config({ scope: { mode: 'include', patterns: ['{Work,Home}/**', 'Daily/202?-*.md', 'Log[12]/*.md'] } }));
		expect(s.kindOf('Work/a.md')).toBe('markdown');
		expect(s.kindOf('Home/b/c.md')).toBe('markdown');
		expect(s.kindOf('Daily/2026-12-28.md')).toBe('markdown');
		expect(s.kindOf('Log1/x.md')).toBe('markdown');
		expect(s.kindOf('Log3/x.md')).toBeNull();
	});

	it('a folder name, with or without a trailing slash, covers everything inside it', () => {
		for (const pattern of ['Private', 'Private/']) {
			const s = compileScope(config({ scope: { mode: 'include', patterns: [pattern] } }));
			expect(s.kindOf('Private/diary.md'), pattern).toBe('markdown');
			expect(s.kindOf('Private/deep/x.md'), pattern).toBe('markdown');
			expect(s.kindOf('Privateer.md'), pattern).toBeNull();
		}
	});

	it('a file named exactly as an include pattern is always in scope (property)', async () => {
		const segment = fc.stringMatching(/^[A-Za-z0-9 ()+@|!,'-]{1,8}$/).filter((s) => !s.startsWith('.') && !s.startsWith('!'));
		await fc.assert(
			fc.property(fc.array(segment, { minLength: 1, maxLength: 3 }), (segments) => {
				const path = segments.join('/') + '.md';
				const s = compileScope(config({ scope: { mode: 'include', patterns: [path] } }));
				return s.kindOf(path) === 'markdown';
			}),
		);
	});

	it('matches case-sensitively, as Git does', () => {
		const s = compileScope(config({ scope: { mode: 'exclude', patterns: ['Public/**'] } }));
		expect(s.kindOf('public/a.md')).toBe('markdown');
	});

	it('never covers always-excluded paths, even with an include-everything rule', () => {
		const s = compileScope(config({ attachments: true, scope: { mode: 'include', patterns: ['**'] } }));
		expect(s.kindOf('.obsidian/workspace.json')).toBeNull();
		expect(s.kindOf('stillcrypt.json')).toBeNull();
		expect(s.kindOf('Notes/.hidden.md')).toBeNull();
		expect(s.kindOf('Notes/a.md')).toBe('markdown');
	});
});
