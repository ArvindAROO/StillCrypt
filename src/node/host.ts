/** The Node Host (design section 11 step 1): this process, the clock, and whether another process still runs. */
import type { Host } from '../core/ports';

export function nodeHost(): Host {
	return {
		pid: process.pid,
		now: () => Date.now(),
		isAlive(pid) {
			try {
				process.kill(pid, 0);
				return true;
			} catch (e) {
				// EPERM: it exists but belongs to someone else.
				return (e as NodeJS.ErrnoException).code === 'EPERM';
			}
		},
	};
}
