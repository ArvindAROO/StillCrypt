import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { nodeHost } from '../../src/node/host';

describe('nodeHost', () => {
	it('knows this process is alive', () => {
		expect(nodeHost().isAlive(process.pid)).toBe(true);
		expect(nodeHost().pid).toBe(process.pid);
	});

	it('knows an exited process is not', () => {
		const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
		expect(nodeHost().isAlive(Number(child.stdout))).toBe(false);
	});

	it('tells the time', () => {
		const t = nodeHost().now();
		expect(Math.abs(t - Date.now())).toBeLessThan(1000);
	});
});
