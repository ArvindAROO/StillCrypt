/**
 * StillCrypt v1 format constants. Every value here is pinned by docs/FORMAT.md and
 * design sections 6-7; changing one is a format change, not a refactor.
 */

export const FORMAT_VERSION = 1;
/** PBKDF2-HMAC-SHA256 / HKDF-SHA256 / HMAC-SHA256 synthetic IV / AES-256-GCM. */
export const SUITE_V1 = 1;

export const DEFAULT_ITERATIONS = 600_000;
/** Reader bounds are format policy, independent of the writer default. */
export const MIN_ITERATIONS = 600_000;
export const MAX_ITERATIONS = 10_000_000;

export const SALT_LENGTH = 16;
export const IV_LENGTH = 12;
export const TAG_LENGTH = 16;
/** version(1) + suite(1) + iterations(4) + salt(16): the bytes authenticated as AAD. */
export const AAD_LENGTH = 22;
/** AAD followed by the IV. */
export const HEADER_LENGTH = 34;

export const BASE64_LINE_LENGTH = 76;
export const MIN_PASSWORD_LENGTH = 12;

export const HKDF_INFO = {
	enc: 'stillcrypt/v1/enc',
	iv: 'stillcrypt/v1/iv',
	fp: 'stillcrypt/v1/fp',
	check: 'stillcrypt/v1/check',
} as const;

export const CHECK_MESSAGE = 'stillcrypt-check';
/** HMAC-SHA256 output: the check value's length in bytes. */
export const CHECK_LENGTH = 32;

export const MD_OPEN = '```stillcrypt-v1\n';
export const MD_CLOSE = '```\n';
export const FOOTER_MARKER = '%%stillcrypt-links%%';
export const ATTACHMENT_MAGIC = 'stillcrypt-v1\n';

/**
 * Plaintext files larger than this are never encrypted; lock leaves them as they are and lists them
 * (owner's decision, 2026-12-28). 100 MiB is also GitHub's limit for a single file.
 */
export const MAX_ENCRYPT_BYTES = 100 * 1024 * 1024;

/** The most of stillcrypt.json Pull reads from Git (design section 12, M5b decisions); a real one is under 1 KiB. */
export const CONFIG_MAX = 1024 * 1024;
