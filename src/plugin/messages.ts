/**
 * What the panel says when an operation is refused or fails. Messages name paths at most, never passwords,
 * keys or plaintext (ENC-8). No obsidian import: unit-tested in plain Node.
 */
import { StillCryptError } from '../core/errors';

/** A refusal the panel itself makes (a mismatched confirmation); its message is shown as it is. */
export class PanelError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'PanelError';
	}
}

/** A remembered key that no longer opens the vault (design section 13, M4b decisions). */
export const STALE_KEY = "The vault's password was changed elsewhere, so the remembered one no longer fits. Enter the password.";

const sentence = (m: string) => {
	const s = m.charAt(0).toUpperCase() + m.slice(1);
	return /[.!?]$/.test(s) ? s : `${s}.`;
};

export function describeError(e: unknown, cancelReason: 'user' | 'edited' | null): string {
	if (e instanceof PanelError) return e.message;
	if (e instanceof StillCryptError) {
		switch (e.code) {
			case 'WRONG_PASSWORD':
				return 'Wrong password. Nothing was changed.';
			case 'WEAK_PASSWORD':
				return e.message.includes("isn't the vault's current password")
					? 'Not the current password, and too short for a new one (at least 12 characters).'
					: 'At least 12 characters.';
			case 'CANCELLED':
				return cancelReason === 'edited'
					? 'A note was edited, so this was cancelled. Nothing was changed; try again.'
					: 'Cancelled. Nothing was changed.';
			case 'CHANGED':
				return `These files changed while StillCrypt was working, so nothing was changed; try again: ${e.paths.join(', ')}`;
			case 'READ_ONLY':
				return `These files are read-only, so nothing was changed: ${e.paths.join(', ')}`;
			case 'NOT_LOCKED':
				return 'Lock the vault first. Commit and push work only on a locked vault.';
			case 'STAGED_PLAINTEXT':
				return `These files would have been committed as plaintext, so nothing was committed: ${e.paths.join(', ')}. Lock the vault and try again.`;
			case 'VAULT_LOCKED':
				return 'Unlock the vault to change these.';
			case 'BUSY':
				return 'Another StillCrypt operation is running, perhaps from the command line. Try again when it finishes.';
			default:
				return sentence(e.message);
		}
	}
	console.error('StillCrypt:', e);
	return `Something unexpected went wrong: ${e instanceof Error ? e.message : String(e)}`;
}
