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
	| 'STAGED_PLAINTEXT'
	| 'NO_UPSTREAM'
	| 'UNCOMMITTED'
	| 'CANT_MERGE'
	| 'NO_COMMITS'
	| 'TRASH_FAILED'
	| 'CONFIG_PRESENT'
	| 'NOT_IN_HISTORY'
	| 'CONFIG_MISMATCH'
	/** Git couldn't say which files it ignores, so the vault walk can't be trusted. */
	| 'GIT_IGNORED';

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

/**
 * Pull stopped because the merge can't be done automatically (design section 12, M5b decisions): the passwords
 * differ and both sides have commits, or stillcrypt.json changed on both sides. Nothing was changed.
 */
export class CantMergeError extends StillCryptError {
	readonly reason: 'password' | 'config';
	readonly from: string;

	constructor(from: string, reason: 'password' | 'config') {
		const why =
			reason === 'password' ? `this vault and ${from} use different passwords, and both have new commits` : 'stillcrypt.json was changed on both devices';
		super('CANT_MERGE', `can't merge automatically: ${why}`);
		this.name = 'CantMergeError';
		this.reason = reason;
		this.from = from;
	}
}
