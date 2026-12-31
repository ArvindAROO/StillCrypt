export type StillCryptErrorCode =
	| 'BAD_BASE64'
	| 'BAD_CONTAINER'
	| 'BAD_HEADER'
	| 'UNSUPPORTED_VERSION'
	| 'UNSUPPORTED_SUITE'
	| 'BAD_ITERATIONS'
	| 'DECRYPT_FAILED'
	| 'IV_MISMATCH'
	| 'BAD_CONFIG'
	| 'NEWER_CONFIG'
	| 'VAULT_LOCKED'
	| 'BAD_JOURNAL'
	| 'WRONG_PASSWORD'
	| 'NOT_CURRENT_PASSWORD'
	| 'WEAK_PASSWORD'
	| 'NO_PASSWORD_SET'
	| 'VAULT_PROBLEMS'
	| 'RECOVERY_NEEDED'
	| 'RECOVERY_CONFLICT'
	| 'READ_ONLY'
	| 'CHANGED'
	| 'CANCELLED'
	| 'BUSY'
	| 'UNSAFE_WORKDIR'
	| 'NOT_LOCKED'
	| 'STAGED_PLAINTEXT';

/**
 * The only error type core throws. Messages must never contain passwords, key
 * bytes or plaintext (ENC-8).
 */
export class StillCryptError extends Error {
	readonly code: StillCryptErrorCode;
	/** The vault paths the message names, for callers that list them (the panel). */
	readonly paths: readonly string[];

	constructor(code: StillCryptErrorCode, message: string, paths: readonly string[] = []) {
		super(message);
		this.name = 'StillCryptError';
		this.code = code;
		this.paths = paths;
	}
}
