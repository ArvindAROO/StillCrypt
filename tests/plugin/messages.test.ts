import { describe, expect, it, vi } from 'vitest';
import { CantMergeError, StillCryptError } from '../../src/core/errors';
import { describeError, keptSentence, PanelError } from '../../src/plugin/messages';

const err = (code: ConstructorParameters<typeof StillCryptError>[0], message = 'x', paths: string[] = []) => new StillCryptError(code, message, paths);

describe('describeError', () => {
	it('commit refusals (M5a)', () => {
		expect(describeError(err('NOT_LOCKED'), null)).toBe('Lock the vault first. Commit, pull and push work only on a locked vault.');
		expect(describeError(err('STAGED_PLAINTEXT', 'x', ['New.md', 'Old.md']), null)).toBe(
			'These files would have been committed as plaintext, so nothing was committed: New.md, Old.md. Lock the vault and try again.',
		);
	});

	it('pull refusals (M5b)', () => {
		expect(describeError(err('NO_UPSTREAM'), null)).toBe('This branch has no upstream branch to pull from.');
		expect(describeError(err('UNCOMMITTED'), null)).toBe('Commit your changes first. Pull works only when nothing in the vault is waiting to be committed.');
		const tail = ' Nothing was changed. Merge it yourself the standard Git way, outside StillCrypt.';
		expect(describeError(new CantMergeError('origin/main', 'password'), null)).toBe(
			"Pull can't merge this automatically: this vault and origin/main use different passwords, and both have new commits." + tail,
		);
		expect(describeError(new CantMergeError('origin/main', 'config'), null)).toBe(
			"Pull can't merge this automatically: stillcrypt.json was changed on both devices." + tail,
		);
	});

	it('discard and restore refusals (M5b)', () => {
		expect(describeError(err('NO_COMMITS'), null)).toBe('Nothing to go back to: this branch has no commits yet.');
		expect(describeError(err('TRASH_FAILED', 'x', ['Draft.md']), null)).toBe("Couldn't move Draft.md to the system trash, so nothing else was discarded.");
		expect(describeError(err('CONFIG_PRESENT'), null)).toBe('stillcrypt.json is already there.');
		expect(describeError(err('NOT_IN_HISTORY'), null)).toBe('No commit has stillcrypt.json.');
		expect(describeError(err('CONFIG_MISMATCH'), null)).toBe("That version uses a different password than the locked files, so it wasn't restored.");
	});

	it('a wrong password', () => {
		expect(describeError(err('WRONG_PASSWORD'), null)).toBe('Wrong password. Nothing was changed.');
	});

	it('a short password, at setup or as a new password', () => {
		expect(describeError(err('WEAK_PASSWORD', 'the password must be at least 12 characters'), null)).toBe('At least 12 characters.');
		expect(describeError(err('WEAK_PASSWORD', "this isn't the vault's current password, and a new one needs at least 12 characters"), null)).toBe(
			'Not the current password, and too short for a new one (at least 12 characters).',
		);
	});

	it('cancelled by the user or by an edit', () => {
		expect(describeError(err('CANCELLED'), 'user')).toBe('Cancelled. Nothing was changed.');
		expect(describeError(err('CANCELLED'), 'edited')).toBe('A note was edited, so this was cancelled. Nothing was changed; try again.');
	});

	it('changed and read-only files name their paths', () => {
		expect(describeError(err('CHANGED', 'x', ['a.md', 'b.md']), null)).toBe('These files changed while StillCrypt was working, so nothing was changed; try again: a.md, b.md');
		expect(describeError(err('READ_ONLY', 'x', ['a.md']), null)).toBe('These files are read-only, so nothing was changed: a.md');
	});

	it('another operation running', () => {
		expect(describeError(err('BUSY'), null)).toBe('Another StillCrypt operation is running, perhaps from the command line. Try again when it finishes.');
	});

	it("anything else from core: its message as a sentence", () => {
		expect(describeError(err('VAULT_PROBLEMS', 'the vault has problems, so nothing was changed: x'), null)).toBe('The vault has problems, so nothing was changed: x.');
		expect(describeError(err('RECOVERY_NEEDED', 'done already.'), null)).toBe('Done already.');
	});

	it('the panel\'s own refusals pass through', () => {
		expect(describeError(new PanelError('The two passwords differ.'), null)).toBe('The two passwords differ.');
	});

	it('an unexpected error is said plainly and logged', () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		expect(describeError(new Error('disk on fire'), null)).toBe('Something unexpected went wrong: disk on fire');
		expect(log).toHaveBeenCalled();
		log.mockRestore();
	});
});

describe('keptSentence', () => {
	it("names the dot files whose version this device kept", () => {
		expect(keptSentence([])).toBe('');
		expect(keptSentence(['.obsidian/appearance.json'])).toBe("Kept this device's version of 1 dot file: .obsidian/appearance.json.");
		expect(keptSentence(['.obsidian/a.json', '.gitignore'])).toBe("Kept this device's version of 2 dot files: .obsidian/a.json, .gitignore.");
	});
});
