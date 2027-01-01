import { openPayload, sealParts } from './crypto/cipher';
import type { KdfParams, VaultKeys } from './crypto/keys';
import { StillCryptError } from './errors';
import {
	buildAttachmentContainer,
	buildMarkdownContainer,
	containerKindFor,
	parseAttachmentContainer,
	parseMarkdownContainer,
	payloadHead,
} from './format/container';
import { concatBytes } from './format/bytes';
import { parseHeader, parsePayload } from './format/payload';

export interface DecryptedFile {
	readonly plaintext: Uint8Array;
	readonly footer: string | null;
}

/** Whole original bytes in, locked file bytes out; the container is chosen by the path's extension. */
export async function encryptFile(
	keys: VaultKeys,
	p: KdfParams,
	path: string,
	plaintext: Uint8Array,
	footer: string | null,
): Promise<Uint8Array> {
	const kind = containerKindFor(path);
	if (kind === 'attachment' && footer !== null) {
		throw new StillCryptError('BAD_CONTAINER', 'attachments cannot carry a footer');
	}
	const { header, sealed } = await sealParts(keys, p, plaintext);
	return kind === 'markdown'
		? buildMarkdownContainer(concatBytes(header, sealed), footer)
		: buildAttachmentContainer(header, sealed);
}

function unwrap(path: string, file: Uint8Array): { payload: Uint8Array; footer: string | null } {
	return containerKindFor(path) === 'markdown'
		? parseMarkdownContainer(file)
		: { payload: parseAttachmentContainer(file), footer: null };
}

export async function decryptFile(keys: VaultKeys, path: string, file: Uint8Array): Promise<DecryptedFile> {
	const { payload, footer } = unwrap(path, file);
	return { plaintext: await openPayload(keys, payload), footer };
}

/** Salt and iterations from a locked file's header; needs no password (salt discovery, status). */
export function readKdfParams(path: string, file: Uint8Array): KdfParams {
	return parsePayload(unwrap(path, file).payload).params;
}

/** How many leading bytes peekKdfParams needs: the longest magic line plus one 76-character base64 line. */
export const KDF_PROBE_BYTES = 128;

/**
 * KDF params from only the first KDF_PROBE_BYTES of a locked file, so a vault can be grouped by
 * salt without reading whole files. Unlike readKdfParams, it does not validate the rest of the file.
 */
export function peekKdfParams(path: string, head: Uint8Array): KdfParams {
	return parseHeader(payloadHead(path, head)).params;
}
