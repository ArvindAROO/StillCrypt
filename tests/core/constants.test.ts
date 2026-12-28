import { describe, expect, it } from 'vitest';
import * as C from '../../src/core/constants';

describe('format constants (design section 7)', () => {
	it('header layout adds up', () => {
		expect(C.AAD_LENGTH).toBe(1 + 1 + 4 + C.SALT_LENGTH);
		expect(C.HEADER_LENGTH).toBe(C.AAD_LENGTH + C.IV_LENGTH);
		expect(C.HEADER_LENGTH).toBe(34);
	});

	it('pins the KDF defaults', () => {
		expect([C.DEFAULT_ITERATIONS, C.MIN_ITERATIONS, C.MAX_ITERATIONS]).toEqual([600000, 600000, 10000000]);
	});

	it('pins the container and HKDF strings', () => {
		expect(C.HKDF_INFO).toEqual({
			enc: 'stillcrypt/v1/enc',
			iv: 'stillcrypt/v1/iv',
			fp: 'stillcrypt/v1/fp',
			check: 'stillcrypt/v1/check',
		});
		expect(C.MD_OPEN).toBe('```stillcrypt-v1\n');
		expect(C.ATTACHMENT_MAGIC).toBe('stillcrypt-v1\n');
		expect(C.FOOTER_MARKER).toBe('%%stillcrypt-links%%');
	});
});
