# StillCrypt file format, version 1

Status: normative. Anything that writes or reads StillCrypt v1 files must follow this document exactly. The keywords **must**, **must not** and **may** are used as in RFC 2119.

The format is built only from standard primitives available on every major platform: PBKDF2-HMAC-SHA256, HKDF-SHA256, HMAC-SHA256 and AES-256-GCM. Anyone with the password can decrypt a StillCrypt file with ordinary libraries; StillCrypt itself is not needed.

## 1. Overview

StillCrypt encrypts each file of an Obsidian vault in place. The same file content with the same password and vault salt always produces the same bytes, so version control only sees files that really changed.

- **Encrypted**: the complete original bytes of the file, including any properties (frontmatter), byte-order mark and line endings.
- **Not encrypted**: the file's path and name, its approximate size, and, for Markdown notes, an optional *footer* of link targets and tags written in plaintext after the encrypted block (section 11).
- **Revealed by design**: whether two encrypted files, or two versions of one file, have identical content.

Every encrypted file carries everything needed to decrypt it except the password: the format version, the password-hashing parameters and the vault salt. No other file is needed.

## 2. Password

The password **must** be normalized to Unicode Normalization Form C (NFC) and then encoded as UTF-8. The resulting bytes are the PBKDF2 password input.

This makes a password typed on different operating systems (some produce decomposed accents) derive the same key.

## 3. Root key (PBKDF2)

```
root = PBKDF2-HMAC-SHA256(password_bytes, salt, iterations, dkLen = 32)
```

- `salt`: 16 bytes, the vault salt from the payload header (section 5).
- `iterations`: from the payload header. Writers use 600,000. Readers **must** reject values below 600,000 or above 10,000,000.

One salt is shared by all files of a vault. It is random when the vault is first set up and changes only when the password changes.

## 4. Subkeys (HKDF)

Four 32-byte subkeys are derived from `root` with HKDF-SHA256 (RFC 5869):

```
K = HKDF-SHA256(IKM = root, salt = empty, info = <string>, L = 32)
```

An empty HKDF salt is, per RFC 5869, equivalent to a salt of 32 zero bytes. `info` is the UTF-8 encoding of exactly:

| Subkey | `info` | Used for |
|---|---|---|
| `K_enc` | `stillcrypt/v1/enc` | AES-256-GCM key |
| `K_iv` | `stillcrypt/v1/iv` | HMAC-SHA256 key for the synthetic IV |
| `K_fp` | `stillcrypt/v1/fp` | HMAC-SHA256 key for the plugin's private recovery journal (not needed to decrypt) |
| `K_check` | `stillcrypt/v1/check` | HMAC-SHA256 key for the password check value (section 12) |

## 5. Payload

The payload is a byte string:

| Offset | Length | Field | Value |
|---|---|---|---|
| 0 | 1 | version | `0x01` |
| 1 | 1 | suite | `0x01` = this document's algorithms |
| 2 | 4 | iterations | unsigned 32-bit, big-endian |
| 6 | 16 | salt | vault salt |
| 22 | 12 | iv | synthetic IV (section 6) |
| 34 | n + 16 | sealed | AES-256-GCM ciphertext of the n plaintext bytes, followed by the 16-byte tag |

`AAD` is bytes 0 to 21 inclusive (the 22 bytes before the IV). The file path is not part of the AAD.

## 6. Synthetic IV

```
iv = first 12 bytes of HMAC-SHA256(K_iv, AAD || plaintext)
```

`||` is concatenation. Because the IV is a keyed function of the content, identical content gives identical output and different content gives a different IV, so an IV is never reused for different content under one key.

## 7. Encryption

```
sealed  = AES-256-GCM-Encrypt(key = K_enc, iv = iv, plaintext, additional_data = AAD, tag = 128 bits)
payload = AAD || iv || sealed
```

## 8. Decryption

1. Parse and validate the payload header (section 13).
2. Derive `root` and the subkeys from the password, salt and iterations in the header.
3. `plaintext = AES-256-GCM-Decrypt(K_enc, iv, sealed, AAD)`. A tag failure means a wrong password or a damaged file; the two cannot be told apart.
4. Optional but recommended: recompute the synthetic IV from `AAD || plaintext` and reject the file if it differs from the stored `iv`. StillCrypt always does this. A decryptor that only wants the content may skip it.

## 9. Markdown container

A locked Markdown file (`.md`) is UTF-8 text with exactly this structure:

````
```stillcrypt-v1\n
<base64 line 1>\n
...
<base64 line k>\n
```\n
````

optionally followed by a footer:

```
%%stillcrypt-links%%\n
<footer line>\n
```

- `\n` is a line feed (`0x0A`). Writers **must** use LF only.
- The base64 text is the standard alphabet (RFC 4648 section 4) with `=` padding, in canonical form. It is split into lines of exactly 76 characters, the last line holding 1 to 76 characters. There are no blank lines.
- If present, the footer line is non-empty and contains no line break.
- Nothing may follow: the file ends with the LF after ```` ``` ```` or after the footer line.
- A file is a locked Markdown file if and only if it begins with the bytes ```` ```stillcrypt-v1 ```` followed by LF (or CR LF).

**Reader tolerance:** a version-control tool may convert line endings. Readers **must** accept CR LF wherever this section requires LF, by replacing every CR LF with LF before parsing. Any other deviation **must** be rejected.

## 10. Attachment container

Any other locked file, such as an image or PDF, is:

```
"stillcrypt-v1" 0x0A || payload
```

The payload bytes follow raw, not base64. The file keeps its original name and extension. Readers **must** also accept `"stillcrypt-v1" 0x0D 0x0A` as the first line.

## 11. Footer

The footer is plaintext written by the StillCrypt plugin so that Obsidian's graph can still see a locked note's links and tags. Its content is defined by the plugin, not by this format. Decryption ignores it: the encrypted payload always holds the complete original file, footer or not.

## 12. Password check value

StillCrypt stores a check value in the vault's `stillcrypt.json`, so it can verify a password when no encrypted file exists:

```
check = HMAC-SHA256(K_check, UTF-8 "stillcrypt-check")    (32 bytes, stored as base64)
```

## 13. Reader validation

Readers **must** reject a file, without producing any plaintext, when any of these hold:

- the container does not match section 9 or 10 exactly (after CR LF tolerance);
- the base64 is not canonical (re-encoding the decoded bytes must reproduce the text exactly);
- the payload is shorter than 50 bytes (34-byte header + 16-byte tag);
- version is not `0x01`, or suite is not `0x01`;
- iterations are outside 600,000 to 10,000,000;
- the GCM tag does not verify.

## 14. Decrypting without StillCrypt

Two decryptors are maintained alongside the plugin. Both implement this document and are tested against `test-vectors/v1.json`.

**Node CLI** (a single file; needs Node.js 22.22 or later, or 24.15 or later):

```sh
node stillcrypt-decrypt.mjs <file-or-vault-folder> [--out <folder>] [--password-stdin]
```

- With a single file and no `--out`, the plaintext is written to standard output.
- With a vault folder, `--out` is required: every locked file is decrypted into it, other files are copied, and `.git/` and `.stillcrypt/` are skipped.
- Without `--password-stdin`, the password is asked for interactively and not echoed. With it, the password is read from standard input, and one trailing line feed or CR LF is removed.
- `--out` must be outside the vault, so decrypted text never lands in it.
- The password is checked on up to three locked files before anything is written. After that, a damaged file is skipped and the export continues; damaged files are listed at the end.
- Exit codes: `0` success; `1` usage error; `2` wrong password, or one or more damaged files (the export is then incomplete); `3` the vault's files use different salts.

**Python reference** (`reference/python/stillcrypt_ref.py`, needs the `cryptography` package):

```sh
python stillcrypt_ref.py decrypt <file> --password-stdin < password.txt > note.md
```

It also removes one trailing line feed or CR LF from the password.

## 15. Test vectors

`test-vectors/v1.json` holds a password, salt and iteration count, the expected root key and check value, and for each case the plaintext, footer, IV, payload and complete file, all base64 or hex. An implementation is correct when it reproduces every field.
