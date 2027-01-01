/**
 * "Lock after idle time" (design section 13, M4b decisions): minutes with no keyboard, mouse or wheel input in
 * any Obsidian window. It needs Remember and only arms while the keys are held, since locking without them
 * would have to ask for the password. No obsidian import: unit-tested in plain Node.
 */
import type { PluginData } from './plugin-data';
import type { RecoveryState } from './session';
import type { PanelState } from './status';

export class IdleClock {
	private last: number;

	constructor(now: number) {
		this.last = now;
	}

	touch(now: number): void {
		this.last = now;
	}

	idleFor(now: number): number {
		return now - this.last;
	}
}

export interface IdleCheck {
	settings: PluginData;
	keyHeld: boolean;
	/** An operation is running, in the session or the panel. */
	busy: boolean;
	state: PanelState | null;
	/** Anything but null means recovery is running or waiting. */
	recovery: RecoveryState;
	idleMs: number;
}

export function shouldIdleLock(i: IdleCheck): boolean {
	return (
		i.settings.remember &&
		i.settings.idleLock &&
		i.keyHeld &&
		!i.busy &&
		i.recovery === null &&
		(i.state === 'unlocked' || i.state === 'mixed') &&
		i.idleMs >= i.settings.idleMinutes * 60_000
	);
}
