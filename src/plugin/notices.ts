/**
 * The panel's notice cards (design section 13, the M4 mockup): which show, in what order, with what copy.
 * Closed cards stay closed until the panel state changes or Obsidian restarts; cards that need action can't
 * be closed. No obsidian import: unit-tested in plain Node.
 */
import type { ConfigField } from '../core/config/conflict';
import type { GitStatus } from './git-status';
import type { RecoveryBlock } from './session';
import type { PanelState, VaultStatus } from './status';

export type NoticeId =
	| 'recovering'
	| 'conflict'
	| 'broken-config'
	| 'newer-config'
	| 'newer-files'
	| 'problems'
	| 'new-password'
	| 'no-config'
	| 'unlocked'
	| 'mixed'
	| 'too-large'
	| 'no-footer'
	| 'trash'
	| 'history'
	| 'gitattributes';

export interface Notice {
	id: NoticeId;
	tone: 'info' | 'warn' | 'err';
	title: string;
	/** Paragraphs. `list`, when not empty, is shown after the first one. */
	body: string[];
	list: string[];
	closable: boolean;
}

export interface NoticeContext {
	status: VaultStatus;
	rememberedSalt: string | null;
	recovery: null | 'running' | { conflicts: string[]; blocked: RecoveryBlock };
	pendingNewPassword: boolean;
}

const DEFAULTS = 'encrypt every note, links on, tags and attachments off';

/** The conflict card's text; the list of files goes after the first paragraph. */
const CONFLICT_BODY: Record<NonNullable<RecoveryBlock> | 'files', string[]> = {
	files: [
		'These files changed after the interrupted operation began, so StillCrypt stopped instead of replacing them:',
		'Enter your password to check whether their content really changed, or leave them as they are.',
	],
	config: [
		'stillcrypt.json changed after the interrupted operation began. Finishing without it would leave the settings and the password disagreeing with the files, so StillCrypt stopped:',
		'Put back the version of stillcrypt.json from before, then enter your password to finish.',
	],
	passwd: [
		'A password change was interrupted, and these files changed after it began:',
		"A password change can't leave files behind, or the vault would have two passwords. Put back the versions from before, then enter the old password to finish.",
	],
};

const FIELD_NAMES: Record<ConfigField, string> = {
	password: 'the password',
	scope: 'the scope rules',
	attachments: 'attachments',
	links: 'links',
	tags: 'tags',
};

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
const files = (n: number) => `${n} ${plural(n, 'file', 'files')}`;
const listing = (items: string[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
const mib = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MiB`;

function note(id: NoticeId, tone: Notice['tone'], closable: boolean, title: string, body: string[], list: string[] = []): Notice {
	return { id, tone, title, body, list, closable };
}

/** In display order, which is the NoticeId order. */
export function noticesFor(c: NoticeContext): Notice[] {
	const s = c.status;
	const out: Notice[] = [];
	if (c.recovery === 'running') {
		out.push(
			note('recovering', 'info', false, 'Finishing an interrupted operation', [
				'Obsidian closed while StillCrypt was working. It is completing that now; nothing has been lost.',
			]),
		);
	} else if (c.recovery) {
		out.push(
			note(
				'conflict',
				'err',
				false,
				'Recovery needs you',
				CONFLICT_BODY[c.recovery.blocked ?? 'files'],
				c.recovery.conflicts,
			),
		);
	}
	const broken = s.brokenConfig;
	if (broken?.conflict) {
		const body = ["Nothing will be locked or unlocked until it's fixed."];
		if (broken.differences === null) body.push("One side of the conflict isn't valid either.");
		else if (broken.differences.length > 0) body.push(`The two versions differ in ${listing(broken.differences.map((f) => FIELD_NAMES[f]))}.`);
		if (broken.differences?.includes('password')) body.push('A different password means the other device changed it, or was set up separately.');
		out.push(note('broken-config', 'err', false, 'stillcrypt.json has a merge conflict', body));
	} else if (broken?.newer) {
		out.push(
			note('newer-config', 'err', false, 'stillcrypt.json is from a newer StillCrypt', [
				'Update StillCrypt on this device to use this vault. Nothing will be locked or unlocked until then.',
			]),
		);
	} else if (broken) {
		out.push(note('broken-config', 'err', false, 'stillcrypt.json is damaged', [`${broken.reason}. Nothing will be locked or unlocked until it's fixed.`]));
	}
	if (s.newerFiles.length > 0) {
		out.push(
			note(
				'newer-files',
				'err',
				false,
				'Some files are from a newer StillCrypt',
				['Update StillCrypt on this device to open them. Nothing will be locked or unlocked until then.'],
				s.newerFiles,
			),
		);
	}
	if (s.problems.length > 0) {
		out.push(note('problems', 'err', false, 'The vault has problems, so nothing will change', ['Fix these, then try again:'], s.problems));
	}
	if (c.pendingNewPassword) {
		out.push(
			note('new-password', 'warn', false, "This isn't the vault's current password.", [
				'Locking with it sets a new password: every file is encrypted under it, so your next commit changes all of them, ' +
					'and other devices will need the new password. Type it again to confirm.',
			]),
		);
	}
	const normal = s.state !== 'recovering' && s.state !== 'broken-config';
	// A brand-new vault never had one: only say so once the plugin has seen it (the approved mockup).
	if (normal && !s.configPresent && (s.state !== 'setup' || c.rememberedSalt)) {
		const title = c.rememberedSalt ? 'stillcrypt.json was deleted' : 'stillcrypt.json is missing';
		const body =
			s.state === 'locked' || s.state === 'mixed'
				? `Locked files keep their password, but this lock uses the default settings (${DEFAULTS}). If it was deleted by mistake, put it back before locking.`
				: `This lock uses the default settings (${DEFAULTS}) and a new password. If it was deleted by mistake, put it back before locking.`;
		out.push(note('no-config', 'warn', true, title, [body]));
	}
	if (s.state === 'unlocked' && s.configPresent) {
		out.push(note('unlocked', 'warn', true, 'The vault is unlocked', ['Notes are plaintext on this disk. Lock before you commit, or before you step away.']));
	}
	if (s.state === 'mixed') {
		const locked = s.encrypted === 1 ? 'the 1 locked file stays as it is' : `the ${s.encrypted} locked files stay as they are`;
		out.push(
			note('mixed', 'info', true, `${files(s.plaintext)} ${plural(s.plaintext, 'is', 'are')} not encrypted yet`, [
				`They were created or pulled while the vault was locked. Lock encrypts them; ${locked}.`,
			]),
		);
	}
	if (normal && s.tooLarge.length > 0) {
		out.push(
			note(
				'too-large',
				'warn',
				true,
				`${files(s.tooLarge.length)} can't be encrypted`,
				['Files over 100 MiB stay as plaintext. Exclude them in the scope rules or move them out of the vault.'],
				s.tooLarge.map((f) => `${f.path} (${mib(f.size)})`),
			),
		);
	}
	if (s.footerOff) {
		out.push(note('no-footer', 'info', true, 'Links and tags are off', ['Whole notes are encrypted, and the graph shows no connections while the vault is locked.']));
	}
	return out;
}

/** The cards inside the Git section (design section 12, M5a decisions), in display order. */
export function gitNoticesFor(g: GitStatus, historyDismissed: boolean): Notice[] {
	if (g.kind !== 'repo') return [];
	const out: Notice[] = [];
	if (g.trashExposed) {
		out.push(
			note('trash', 'warn', true, "Deleted notes in .trash/ aren't encrypted", [
				"Obsidian keeps deleted notes there as plaintext, and Git will commit them. Add .trash/ to this vault's .gitignore, or empty the trash.",
			]),
		);
	}
	if (g.plaintextHistory > 0 && !historyDismissed) {
		const n = g.plaintextHistory;
		out.push(
			note('history', 'warn', true, 'Earlier commits are still readable', [
				`This repository has ${n} ${plural(n, 'commit', 'commits')} from before StillCrypt was set up. The notes in them stay readable on the remote and in every clone; encryption protects new commits only. To remove them, rewrite the history or start a new repository.`,
			]),
		);
	}
	if (g.gitattributes === 'other-rules') {
		out.push(
			note(
				'gitattributes',
				'info',
				true,
				'Add a line to .gitattributes',
				["This vault's .gitattributes has rules of its own, so StillCrypt didn't change it. Add this line so Git never changes the line endings of encrypted files:"],
				['* -text'],
			),
		);
	}
	return out;
}

/** Closed cards stay closed until the panel state changes (or Obsidian restarts); unclosable ones always show. */
export class Dismissals {
	private closed = new Set<NoticeId>();
	private state: PanelState | null = null;

	close(id: NoticeId): void {
		this.closed.add(id);
	}

	visible(notices: Notice[], state: PanelState): Notice[] {
		if (state !== this.state) {
			this.closed.clear();
			this.state = state;
		}
		return notices.filter((n) => !n.closable || !this.closed.has(n.id));
	}
}
