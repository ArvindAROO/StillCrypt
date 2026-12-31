import { describe, expect, it, vi } from 'vitest';
import { StillCryptError } from '../../src/core/errors';
import { describeError, PanelError } from '../../src/plugin/messages';

const err = (code: ConstructorParameters<typeof StillCryptError>[0], message = 'x', paths: string[] = []) => new StillCryptError(code, message, paths);

describe('describeError', () => {
	it('commit refusals (M5a)', () => {
		expect(describeError(err('NOT_LOCKED'), null)).toBe('Lock the vault first. Commit and push work only on a locked vault.');
		expect(describeError(err('STAGED_PLAINTEXT', 'x', ['New.md', 'Old.md']), null)).toBe(
			'These files would have been committed as plaintext, so nothing was committed: New.md, Old.md. Lock the vault and try again.',
		);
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
