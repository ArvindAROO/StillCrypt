/**
 * What the machine running the tests can do, for tests that need a POSIX feature.
 * Use with vitest's `it.skipIf(...)`, so a test that can't run here shows as skipped, never as passed.
 */
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const isWindows = process.platform === 'win32';

/** chmod-based tests need POSIX permissions, which root (e.g. many CI containers) ignores. */
export const permissionsEnforced = !isWindows && process.getuid?.() !== 0;

/** File symlinks need Developer Mode or admin rights on Windows. */
export const canSymlink = (() => {
	const dir = mkdtempSync(join(tmpdir(), 'stillcrypt-probe-'));
	try {
		writeFileSync(join(dir, 'target'), '');
		symlinkSync(join(dir, 'target'), join(dir, 'link'));
		return true;
	} catch {
		return false;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
})();

/** The flag that makes /usr/bin/time report peak memory, or null where that tool isn't available. */
export const timeFlag = !existsSync('/usr/bin/time') ? null : process.platform === 'darwin' ? '-l' : process.platform === 'linux' ? '-v' : null;
