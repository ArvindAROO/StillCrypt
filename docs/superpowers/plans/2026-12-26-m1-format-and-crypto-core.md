# StillCrypt M1: format and crypto core, implementation plan

**Status:** Done in commit 05df16b (2026-12-27). Later: the consistency check (fsck) this plan mentions was dropped on 2027-01-01 (design section 14).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A project scaffold plus an Obsidian-free core that encrypts and decrypts any file into the StillCrypt v1 format byte-for-byte as specified, proven against test vectors from an independent Python implementation, with a standalone decrypt CLI.

**Architecture:** `src/core/` is pure TypeScript using only Web Crypto (`globalThis.crypto.subtle`) and `@scure/base`. It never imports Obsidian, Electron or Node built-ins (enforced by ESLint). `reference/python/` is written from `docs/FORMAT.md` alone and generates `test-vectors/v1.json`; the TypeScript tests must reproduce those vectors exactly. `tools/stillcrypt-decrypt.ts` is a Node CLI bundled from core.

**Tech Stack:** TypeScript 5.x (strict), esbuild, vitest, fast-check, ESLint with eslint-plugin-obsidianmd, @scure/base, @inquirer/password (CLI only), Python 3.9+ with `cryptography` and `pytest` in a venv.

**Spec:** `docs/superpowers/specs/2026-12-26-stillcrypt-design.md` (sections 5, 6, 7, 15). Roadmap: `docs/superpowers/plans/2026-12-26-stillcrypt-roadmap.md`.

## Global Constraints

- Node >= 24, npm. TypeScript `^5.8` (not 7.x). tsconfig as in the official sample plugin, `strict`, `noUncheckedIndexedAccess`.
- `src/core/**` may import only other core files, `@scure/base`, and later-approved libraries. No `obsidian`, `electron`, `node:*`, `fs` or `path`. ESLint enforces this.
- Use a maintained library wherever one exists. Custom code only for the format and the synthetic-IV construction.
- File contents are handled as `Uint8Array` end to end. Plaintext is never decoded to a string and re-encoded on the encrypt or decrypt path (ENC-3).
- Errors are `StillCryptError` with a `code`. No message, log or exception may contain a password, key bytes or plaintext (ENC-8).
- No network requests (SCP-3).
- Pinned values (spec sections 6-7): format version `1`; suite `1`; `DEFAULT_ITERATIONS = 600000`; reader bounds `600000`-`10000000`; salt 16 bytes; IV 12 bytes; GCM tag 16 bytes; header 34 bytes, AAD = first 22; base64 lines 76 chars; HKDF-SHA256 with empty salt and `info` strings `stillcrypt/v1/enc`, `stillcrypt/v1/iv`, `stillcrypt/v1/fp`, `stillcrypt/v1/check`; check message `stillcrypt-check`; password NFC-normalized then UTF-8; `MIN_PASSWORD_LENGTH = 12`.
- Container bytes (spec section 7): Markdown = ```` ```stillcrypt-v1\n ```` + base64 lines each ending `\n` + ```` ```\n ````, then if a footer exists `%%stillcrypt-links%%\n` + footer + `\n`. Attachment = `stillcrypt-v1\n` + raw payload. Writers emit LF only. Readers accept CRLF in the Markdown container and in the attachment magic line.
- `manifest.json`: `id` `stillcrypt`, `isDesktopOnly: true`. Never change the id after release.
- The Python reference must be written from `docs/FORMAT.md` only, without reading `src/`. Its independence is the guard against a shared bug.

## Review Focus

1. **Passwords typed differently on different OSes** (macOS may produce NFD `é`, Windows NFC) must derive the same key. Test in Task 4.
2. **Damaged locked files** (truncated base64, missing closing fence, extra trailing text, a blank line inside the block, wrong magic) must raise `BAD_CONTAINER` or `BAD_BASE64`. Never partial output, never an unhandled exception. Test in Task 6.
3. **Git line-ending rewrites** (`\r\n` throughout a locked `.md`) must still decrypt to the exact original bytes. Test in Task 6.
4. **Wrong password versus damaged file** look identical to AES-GCM. The CLI must say "wrong password or damaged file" and exit 2, without echoing the password. Test in Task 7.
5. **Large attachments** (8 MiB) must round-trip in one pass without timing out. Test in Task 5.

---

### Task 1: Project scaffold

**Files:**
- Create: `package.json`, `tsconfig.json`, `esbuild.config.mjs`, `eslint.config.mts`, `vitest.config.ts`, `manifest.json`, `versions.json`, `.gitignore`, `.editorconfig`
- Create: `src/plugin/main.ts`, `src/core/constants.ts`, `src/core/errors.ts`
- Test: `tests/core/constants.test.ts`, `tests/lint/core-boundary.test.ts`

**Interfaces:**
- Produces:
  - `src/core/constants.ts` exports `FORMAT_VERSION = 1`, `SUITE_V1 = 1`, `DEFAULT_ITERATIONS = 600_000`, `MIN_ITERATIONS = 600_000`, `MAX_ITERATIONS = 10_000_000`, `SALT_LENGTH = 16`, `IV_LENGTH = 12`, `TAG_LENGTH = 16`, `AAD_LENGTH = 22`, `HEADER_LENGTH = 34`, `BASE64_LINE_LENGTH = 76`, `MIN_PASSWORD_LENGTH = 12`, `HKDF_INFO = { enc: 'stillcrypt/v1/enc', iv: 'stillcrypt/v1/iv', fp: 'stillcrypt/v1/fp', check: 'stillcrypt/v1/check' } as const`, `CHECK_MESSAGE = 'stillcrypt-check'`, `MD_OPEN = '```stillcrypt-v1\n'`, `MD_CLOSE = '```\n'`, `FOOTER_MARKER = '%%stillcrypt-links%%'`, `ATTACHMENT_MAGIC = 'stillcrypt-v1\n'`.
  - `src/core/errors.ts` exports `type StillCryptErrorCode = 'BAD_BASE64' | 'BAD_CONTAINER' | 'BAD_HEADER' | 'UNSUPPORTED_VERSION' | 'UNSUPPORTED_SUITE' | 'BAD_ITERATIONS' | 'DECRYPT_FAILED' | 'IV_MISMATCH'` and `class StillCryptError extends Error { readonly code: StillCryptErrorCode; constructor(code, message) }`.
  - npm scripts `dev`, `build`, `build:tools`, `typecheck`, `lint`, `test`.

- [ ] **Step 1: Initialise the repository and tooling**

Run `git init`, then create the config files, copying the official sample plugin (`obsidianmd/obsidian-sample-plugin`) for `tsconfig.json`, `esbuild.config.mjs` (entry `src/plugin/main.ts`, output `main.js`) and `eslint.config.mts`.

- `package.json`: `"type": "module"`. Scripts:
  - `build`: `tsc -noEmit -skipLibCheck && node esbuild.config.mjs production`
  - `build:tools`: `node esbuild.tools.mjs` (created in Task 7; until then a script that exits 0)
  - `test`: `vitest run`
  - `typecheck`: `tsc -noEmit`
  - `lint`: `eslint .`
- Dev dependencies: `obsidian`, `typescript@^5.8`, `esbuild`, `eslint`, `eslint-plugin-obsidianmd`, `typescript-eslint`, `@eslint/js`, `globals`, `jiti`, `vitest`, `fast-check`, `@types/node`. Dependency: `@scure/base`.
- `eslint.config.mts`: add a block for `src/core/**/*.ts` with `no-restricted-imports` banning the patterns `obsidian`, `electron`, `node:*`, `fs`, `fs/*` and `path`, message `"src/core must stay host-independent (design section 5)"`.
- `manifest.json`: `{ "id": "stillcrypt", "name": "StillCrypt", "version": "0.1.0", "minAppVersion": "1.13.0", "description": "Lock and unlock a vault with a password; unchanged notes encrypt to identical bytes.", "author": "Arvind Krishna", "isDesktopOnly": true }`. `versions.json`: `{ "0.1.0": "1.13.0" }`.
- `.gitignore`: `node_modules/`, `main.js`, `dist/`, `coverage/`, `reference/python/.venv/`, `__pycache__/`, `.obsidian-cache/`.
- `src/plugin/main.ts`: `export default class StillCryptPlugin extends Plugin {}` with empty `onload`.

- [ ] **Step 2: Write the failing tests**

```ts
// tests/core/constants.test.ts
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
});

// tests/lint/core-boundary.test.ts
// Probes are real files under src/ (so the type-aware ESLint project includes them), removed in finally.
import { ESLint } from 'eslint';
async function restricted(path: string, mod: string): Promise<boolean> {
  writeFileSync(path, `import '${mod}';\nexport {};\n`);
  try {
    const [res] = await new ESLint().lintFiles([path]);
    return res!.messages.some(m => m.ruleId === 'no-restricted-imports');
  } finally { rmSync(path); }
}
it('rejects obsidian and node imports inside src/core', async () => {
  for (const mod of ['obsidian', 'node:fs', 'fs', 'path', 'electron']) {
    expect(await restricted('src/core/__probe__.ts', mod)).toBe(true);
  }
});
it('allows them in src/plugin', async () => {
  expect(await restricted('src/plugin/__probe__.ts', 'obsidian')).toBe(false);
});
```

- [ ] **Step 3: Run the tests to make sure they fail**

Run: `npx vitest run tests/core tests/lint`
Expected: FAIL (`constants` module not found).

- [ ] **Step 4: Add `src/core/constants.ts` and `src/core/errors.ts` with the values in Interfaces**

- [ ] **Step 5: Run everything and make sure it passes**

Run: `npm test && npm run lint && npm run build`
Expected: tests pass, lint is clean, `main.js` is produced.

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "Scaffold StillCrypt plugin with host-independent core boundary"
```

---

### Task 2: FORMAT.md, Python reference and test vectors

**Files:**
- Create: `docs/FORMAT.md`
- Create: `reference/python/stillcrypt_ref.py`, `reference/python/gen_vectors.py`, `reference/python/requirements.txt`, `reference/python/test_ref.py`
- Create (generated, committed): `test-vectors/v1.json`

**Interfaces:**
- Produces:
  - `test-vectors/v1.json` with the schema below. Tasks 4-7 read it.

```json
{
  "format": 1,
  "password": "correct horse battery staple ✓ é",
  "password_nfd": "<same password, NFD-normalized>",
  "kdf": { "salt_b64": "AAECAwQFBgcICQoLDA0ODw==", "iterations": 600000 },
  "root_hex": "...",
  "check_b64": "...",
  "cases": [
    { "name": "...", "path": "Notes/a.md", "plaintext_b64": "...", "footer": null, "iv_hex": "...", "payload_b64": "...", "file_b64": "..." }
  ]
}
```

  - Python functions:
    - `derive_root(password: str, salt: bytes, iterations: int) -> bytes`
    - `subkeys(root: bytes) -> dict` (keys `enc`, `iv`, `fp`, `check`)
    - `check_value(keys) -> bytes`
    - `seal(keys, salt, iterations, plaintext) -> bytes`
    - `open_payload(keys, payload) -> bytes`
    - `build_markdown(payload, footer)`, `parse_markdown(data) -> (payload, footer)`
    - `build_attachment(payload)`, `parse_attachment(data)`
    - `decrypt_file(password, path, data) -> bytes`
    - CLI `python stillcrypt_ref.py decrypt FILE --password-stdin`

- [ ] **Step 1: Write `docs/FORMAT.md`**

It is the normative spec, from design sections 6-7. Required sections:
1. Overview: what is encrypted, and what is not (paths, footer).
2. Password normalization (NFC, UTF-8).
3. PBKDF2-HMAC-SHA256 parameters.
4. HKDF-SHA256: empty salt, which RFC 5869 defines as equal to 32 zero bytes; the four exact `info` strings; 32-byte outputs.
5. Payload byte table, with AAD = bytes 0-21.
6. Synthetic IV: `HMAC-SHA256(K_iv, aad || plaintext)[0..12]`.
7. AES-256-GCM with 128-bit tag.
8. Decryption, including the optional IV re-check.
9. Markdown container: the exact bytes, the base64 alphabet (standard, padded), 76-character lines, an LF writer and CRLF-tolerant readers.
10. Attachment container.
11. Footer: opaque to decryption; its content is defined by the plugin.
12. Check value.
13. Reader validation rules: reject unknown version or suite, iterations outside 600000-10000000, salt not 16 bytes, non-canonical base64, payload shorter than 34+16 bytes.
14. "Decrypting without StillCrypt": the Node CLI and the Python reference.

- [ ] **Step 2: Write the failing Python tests**

`reference/python/test_ref.py`:
- `test_roundtrip_all_cases`: `open_payload(seal(x)) == x` for each case's plaintext.
- `test_deterministic`: `seal` twice gives identical bytes.
- `test_nfd_password_same_root`: `derive_root(password_nfd) == derive_root(password)`.
- `test_tamper_rejected`: flipping a byte in the payload body raises.
- `test_crlf_container_parses`: `parse_markdown(file.replace(b"\n", b"\r\n"))` returns the same payload and footer.
- `test_vectors_reproducible`: running the generator again gives bytes identical to the committed `test-vectors/v1.json`.

- [ ] **Step 3: Create the venv and run the tests to make sure they fail**

Run: `python3 -m venv reference/python/.venv && reference/python/.venv/bin/pip install -r reference/python/requirements.txt && reference/python/.venv/bin/pytest reference/python -q`
(`requirements.txt`: `cryptography>=46,<52`, `pytest>=8`.)
Expected: FAIL (module not found).

- [ ] **Step 4: Implement `stillcrypt_ref.py` from FORMAT.md only, then `gen_vectors.py`**

Use `cryptography`'s `PBKDF2HMAC`, `HKDF`, `HMAC` and `AESGCM`, and `unicodedata.normalize('NFC', ...)`. The generator is deterministic: fixed salt `000102...0f`, and plaintexts fixed or from `random.Random(1)`.

Cases (names exact):
- `md-empty`: 0 bytes, `.md`
- `md-ascii-lf`
- `md-crlf-bom`: `\xEF\xBB\xBF` and `\r\n` line endings
- `md-invalid-utf8`: contains `\xFF\xFE`
- `md-unicode`: emoji and CJK
- `md-with-footer`: footer `[[Project X]] [[Alice#Meeting]] [[diagram.png]] #finance`
- `md-footer-unicode`: footer `[[Café ☕]] #日本`
- `md-long`: 10 000 seeded bytes of text
- `att-png`: 300 seeded bytes, path `img/a.png`
- `att-empty`: 0 bytes, path `a.bin`

Paths: Markdown cases are `Notes/<name>.md`, attachments as given. Write the JSON with sorted keys, 2-space indent and a trailing newline.

- [ ] **Step 5: Generate the vectors and run the tests**

Run: `reference/python/.venv/bin/python reference/python/gen_vectors.py > test-vectors/v1.json && reference/python/.venv/bin/pytest reference/python -q`
Expected: all pass.

- [ ] **Step 6: Commit**

```bash
git add docs/FORMAT.md reference/python test-vectors && git commit -m "Add normative FORMAT.md, independent Python reference and v1 test vectors"
```

---

### Task 3: Byte and base64 helpers

**Files:**
- Create: `src/core/format/bytes.ts`
- Test: `tests/core/format/bytes.test.ts`

**Interfaces:**
- Consumes: `StillCryptError` (Task 1).
- Produces:
  - `concatBytes(...parts: Uint8Array[]): Uint8Array`
  - `bytesEqual(a: Uint8Array, b: Uint8Array): boolean` (constant time when lengths match)
  - `writeUint32BE(n: number): Uint8Array`, `readUint32BE(b: Uint8Array, offset: number): number`
  - `toBase64(b: Uint8Array): string`, `toHex(b: Uint8Array): string` (lowercase)
  - `fromBase64Strict(s: string): Uint8Array` (throws `BAD_BASE64`)
  - `wrapBase64(s: string): string[]` (76-char lines)
  - `utf8Encode(s: string): Uint8Array`, `utf8Decode(b: Uint8Array): string` (decode is fatal: it throws on invalid UTF-8; used only for container text, never for plaintext)

- [ ] **Step 1: Write the failing tests**

```ts
it('encodes uint32 big-endian', () => {
  expect([...writeUint32BE(600000)]).toEqual([0x00, 0x09, 0x27, 0xc0]);
  expect(readUint32BE(writeUint32BE(10_000_000), 0)).toBe(10_000_000);
});
it('accepts canonical base64 only', () => {
  expect([...fromBase64Strict('YQ==')]).toEqual([0x61]);
  for (const bad of ['YQ', 'YR==', 'Y Q==', 'YQ==\n', '****']) {
    expect(() => fromBase64Strict(bad)).toThrow(expect.objectContaining({ code: 'BAD_BASE64' }));
  }
});
it('wraps at 76 characters', () => {
  const lines = wrapBase64('A'.repeat(200));
  expect(lines.map(l => l.length)).toEqual([76, 76, 48]);
  expect(wrapBase64('')).toEqual([]);
});
it('bytesEqual compares content', () => {
  expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
  expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
  expect(bytesEqual(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
});
```

- [ ] **Step 2: Run the tests to make sure they fail**

Run: `npx vitest run tests/core/format/bytes.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `bytes.ts`**

Base64 uses `base64` from `@scure/base`. Strictness: decode inside a try (wrapping errors as `BAD_BASE64`), then require `toBase64(decoded) === s`.

- [ ] **Step 4: Run the tests and make sure they pass**

Run: `npx vitest run tests/core/format/bytes.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/format/bytes.ts tests/core/format/bytes.test.ts && git commit -m "Add strict base64 and byte helpers"
```

---

### Task 4: Key derivation

**Files:**
- Create: `src/core/crypto/keys.ts`
- Test: `tests/core/crypto/keys.test.ts`, `tests/helpers/vectors.ts`

**Interfaces:**
- Consumes: constants, errors (Task 1), bytes helpers (Task 3), `test-vectors/v1.json` (Task 2).
- Produces:
  - `interface KdfParams { readonly salt: Uint8Array; readonly iterations: number }`
  - `interface VaultKeys { readonly enc: CryptoKey; readonly iv: CryptoKey; readonly fp: CryptoKey; readonly check: CryptoKey }`
  - `validateKdfParams(p: KdfParams): void` (`BAD_HEADER` when the salt isn't 16 bytes; `BAD_ITERATIONS` outside the bounds)
  - `newKdfParams(): KdfParams` (16 random bytes from `crypto.getRandomValues`, `DEFAULT_ITERATIONS`)
  - `deriveRootKey(password: string, p: KdfParams): Promise<Uint8Array>` (32 bytes)
  - `deriveSubkeys(root: Uint8Array): Promise<VaultKeys>` (non-extractable; `enc` is AES-GCM-256 for encrypt and decrypt; the rest are HMAC-SHA-256 for sign)
  - `deriveVaultKeys(password: string, p: KdfParams): Promise<VaultKeys>`
  - `computeCheck(keys: VaultKeys): Promise<Uint8Array>` (32 bytes)
  - `tests/helpers/vectors.ts` exports `loadVectors()`, returning the parsed JSON unchanged (all `_b64`/`_hex` fields kept) plus decoded `Uint8Array` fields `kdf.salt`, and per case `plaintext`, `iv`, `payload`, `file`.

- [ ] **Step 1: Write the failing tests**

```ts
const v = loadVectors();
const params = { salt: v.kdf.salt, iterations: v.kdf.iterations };
it('root key matches the Python reference', async () => {
  expect(toHex(await deriveRootKey(v.password, params))).toBe(v.root_hex);
});
it('NFD and NFC passwords derive the same root', async () => {
  expect(v.password_nfd).not.toBe(v.password);
  expect(await deriveRootKey(v.password_nfd, params)).toEqual(await deriveRootKey(v.password, params));
});
it('check value matches the Python reference', async () => {
  expect(toBase64(await computeCheck(await deriveVaultKeys(v.password, params)))).toBe(v.check_b64);
});
it('validates KDF params', () => {
  expect(() => validateKdfParams({ salt: new Uint8Array(15), iterations: 600000 })).toThrow(expect.objectContaining({ code: 'BAD_HEADER' }));
  expect(() => validateKdfParams({ salt: new Uint8Array(16), iterations: 599999 })).toThrow(expect.objectContaining({ code: 'BAD_ITERATIONS' }));
  expect(() => validateKdfParams({ salt: new Uint8Array(16), iterations: 10_000_001 })).toThrow(expect.objectContaining({ code: 'BAD_ITERATIONS' }));
});
it('new params are random and default', () => {
  const a = newKdfParams(), b = newKdfParams();
  expect(a.iterations).toBe(600000);
  expect(a.salt).toHaveLength(16);
  expect(a.salt).not.toEqual(b.salt);
});
```

- [ ] **Step 2: Run the tests to make sure they fail**

Run: `npx vitest run tests/core/crypto/keys.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `keys.ts`**

- PBKDF2 via `subtle.importKey('raw', utf8Encode(password.normalize('NFC')), 'PBKDF2', ...)` then `deriveBits(256)`.
- HKDF: import the root key as `'HKDF'`, then call `deriveKey` once per `HKDF_INFO` entry, with `salt: new Uint8Array(0)` and hash `SHA-256`.
- Call `validateKdfParams` first.

- [ ] **Step 4: Run the tests and make sure they pass**

Run: `npx vitest run tests/core/crypto/keys.test.ts`
Expected: PASS. If a vector mismatches, compare against FORMAT.md before touching either implementation, and fix whichever one disagrees with the spec.

- [ ] **Step 5: Commit**

```bash
git add src/core/crypto/keys.ts tests/core/crypto tests/helpers && git commit -m "Derive vault keys from password with PBKDF2 and HKDF"
```

---

### Task 5: Payload sealing and opening

**Files:**
- Create: `src/core/format/payload.ts`, `src/core/crypto/cipher.ts`
- Test: `tests/core/crypto/cipher.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 3 and 4.
- Produces:
  - `payload.ts`:
    - `interface ParsedPayload { readonly params: KdfParams; readonly aad: Uint8Array; readonly iv: Uint8Array; readonly sealed: Uint8Array }`
    - `encodeAad(p: KdfParams): Uint8Array` (22 bytes)
    - `parsePayload(bytes: Uint8Array): ParsedPayload` (throws `BAD_HEADER` when shorter than 50 bytes, `UNSUPPORTED_VERSION`, `UNSUPPORTED_SUITE`, and the `validateKdfParams` errors)
  - `cipher.ts`:
    - `sealPayload(keys: VaultKeys, p: KdfParams, plaintext: Uint8Array): Promise<Uint8Array>`
    - `openPayload(keys: VaultKeys, payload: Uint8Array): Promise<Uint8Array>` (throws `DECRYPT_FAILED` when GCM fails, `IV_MISMATCH` when GCM succeeds but the IV doesn't recompute)

- [ ] **Step 1: Write the failing tests**

```ts
let keys: VaultKeys; beforeAll(async () => { keys = await deriveVaultKeys(v.password, params); });
it.each(v.cases)('seals $name exactly like the reference', async c => {
  expect(toBase64(await sealPayload(keys, params, c.plaintext))).toBe(c.payload_b64);
});
it.each(v.cases)('opens $name', async c => {
  expect(await openPayload(keys, c.payload)).toEqual(c.plaintext);
});
it('rejects a wrong password', async () => {
  const other = await deriveVaultKeys('wrong password!!', params);
  await expect(openPayload(other, v.cases[1]!.payload)).rejects.toMatchObject({ code: 'DECRYPT_FAILED' });
});
it('rejects any single flipped byte', async () => {
  const p = v.cases[1]!.payload;
  for (let i = 0; i < p.length; i++) {
    const t = p.slice(); t[i] = t[i]! ^ 1;
    await expect(openPayload(keys, t)).rejects.toBeInstanceOf(StillCryptError);
  }
});
it('detects a payload whose IV is not the synthetic one', async () => {
  // Encrypt with the right key but a random IV, then splice it into the payload.
  const aad = encodeAad(params), iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, keys.enc, utf8Encode('hi')));
  await expect(openPayload(keys, concatBytes(aad, iv, sealed))).rejects.toMatchObject({ code: 'IV_MISMATCH' });
});
it('round-trips, repeats and separates arbitrary bytes', async () => {
  await fc.assert(fc.asyncProperty(fc.uint8Array({ maxLength: 4096 }), fc.uint8Array({ maxLength: 4096 }), async (a, b) => {
    const sa = await sealPayload(keys, params, a);
    expect(await openPayload(keys, sa)).toEqual(a);
    expect(await sealPayload(keys, params, a)).toEqual(sa);
    if (!bytesEqual(a, b)) expect(sa.slice(22, 34)).not.toEqual((await sealPayload(keys, params, b)).slice(22, 34));
  }), { numRuns: 200 });
});
it('handles an 8 MiB attachment', async () => {
  const big = new Uint8Array(8 * 1024 * 1024).map((_, i) => (i * 31) & 255);
  expect(await openPayload(keys, await sealPayload(keys, params, big))).toEqual(big);
}, 30_000);
```

- [ ] **Step 2: Run the tests to make sure they fail**

Run: `npx vitest run tests/core/crypto/cipher.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `payload.ts` and `cipher.ts`**

- **Seal:**
  1. `aad = encodeAad(p)`
  2. `iv = HMAC(keys.iv, aad || plaintext)[0..12]`
  3. `sealed = AES-GCM(keys.enc, iv, plaintext, aad, tagLength 128)`
  4. return `aad || iv || sealed`
- **Open:**
  1. `parsePayload`
  2. GCM decrypt; any failure becomes `DECRYPT_FAILED`
  3. recompute the IV; if it differs (compare with `bytesEqual`), throw `IV_MISMATCH`

- [ ] **Step 4: Run the tests and make sure they pass**

Run: `npx vitest run tests/core/crypto/cipher.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/format/payload.ts src/core/crypto/cipher.ts tests/core/crypto/cipher.test.ts && git commit -m "Seal and open payloads with synthetic-IV AES-256-GCM"
```

---

### Task 6: Containers and file codec

**Files:**
- Create: `src/core/format/container.ts`, `src/core/file-codec.ts`
- Test: `tests/core/format/container.test.ts`, `tests/core/file-codec.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 3, 4 and 5.
- Produces:
  - `container.ts`:
    - `type ContainerKind = 'markdown' | 'attachment'`
    - `containerKindFor(path: string): ContainerKind` (`.md`, case-insensitive, gives `'markdown'`)
    - `isLocked(path: string, file: Uint8Array): boolean` (checks only the magic prefix; LF or CRLF)
    - `buildMarkdownContainer(payload: Uint8Array, footer: string | null): Uint8Array`
    - `parseMarkdownContainer(file: Uint8Array): { payload: Uint8Array; footer: string | null }`
    - `buildAttachmentContainer(payload: Uint8Array): Uint8Array`
    - `parseAttachmentContainer(file: Uint8Array): Uint8Array`
  - `file-codec.ts`:
    - `encryptFile(keys: VaultKeys, p: KdfParams, path: string, plaintext: Uint8Array, footer: string | null): Promise<Uint8Array>` (a non-null footer for an attachment throws `BAD_CONTAINER`)
    - `decryptFile(keys: VaultKeys, path: string, file: Uint8Array): Promise<{ plaintext: Uint8Array; footer: string | null }>`
    - `readKdfParams(path: string, file: Uint8Array): KdfParams` (no password needed; for salt discovery and fsck)

- [ ] **Step 1: Write the failing tests**

```ts
it.each(v.cases)('builds $name byte-identical to the reference', async c => {
  expect(toBase64(await encryptFile(keys, params, c.path, c.plaintext, c.footer))).toBe(c.file_b64);
});
it.each(v.cases)('decrypts $name to the exact original bytes and footer', async c => {
  expect(await decryptFile(keys, c.path, c.file)).toEqual({ plaintext: c.plaintext, footer: c.footer });
});
it.each(v.cases.filter(c => c.path.endsWith('.md')))('survives CRLF conversion of $name', async c => {
  const crlf = utf8Encode(utf8Decode(c.file).replace(/\n/g, '\r\n'));
  expect(await decryptFile(keys, c.path, crlf)).toEqual({ plaintext: c.plaintext, footer: c.footer });
});
it('reads KDF params without the password', () => {
  const p = readKdfParams('Notes/a.md', v.cases[1]!.file);
  expect(p.iterations).toBe(600000);
  expect(p.salt).toEqual(v.kdf.salt);
});
describe('damaged Markdown containers', () => {
  const good = utf8Decode(v.cases.find(c => c.name === 'md-with-footer')!.file);
  const damaged: Record<string, string> = {
    'missing closing fence': good.replace('```\n%%', '%%'),
    'truncated base64': good.slice(0, 60),
    'blank line inside block': good.replace('\n', '\n\n'),
    'text after footer': good + 'extra\n',
    'wrong fence tag': good.replace('stillcrypt-v1', 'stillcrypt-v9'),
    'footer marker without footer line': good.replace(/%%stillcrypt-links%%\n.*\n$/, '%%stillcrypt-links%%\n'),
  };
  it.each(Object.entries(damaged))('%s is rejected cleanly', (_, text) => {
    expect(() => parseMarkdownContainer(utf8Encode(text))).toThrow(StillCryptError);
  });
});
it('isLocked recognises only the exact magic', () => {
  expect(isLocked('a.md', utf8Encode('```stillcrypt-v1\nAAAA\n```\n'))).toBe(true);
  expect(isLocked('a.md', utf8Encode('```stillcrypt-v1\r\nAAAA\r\n```\r\n'))).toBe(true);
  expect(isLocked('a.md', utf8Encode('# heading\n```stillcrypt-v1\n'))).toBe(false);
  expect(isLocked('a.png', utf8Encode('stillcrypt-v1\n'))).toBe(true);
  expect(isLocked('a.png', new Uint8Array([0x89, 0x50]))).toBe(false);
});
it('refuses a footer on an attachment', async () => {
  await expect(encryptFile(keys, params, 'a.png', new Uint8Array(1), '[[x]]')).rejects.toMatchObject({ code: 'BAD_CONTAINER' });
});
```

- [ ] **Step 2: Run the tests to make sure they fail**

Run: `npx vitest run tests/core/format/container.test.ts tests/core/file-codec.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `container.ts` and `file-codec.ts`**

- **Markdown parse:** decode as fatal UTF-8 (a failure becomes `BAD_CONTAINER`), replace `\r\n` with `\n`, then require the exact grammar from Global Constraints:
  - `MD_OPEN`
  - one or more base64 lines: all but the last exactly 76 characters, the last 1-76
  - `MD_CLOSE`
  - then either end of file, or `FOOTER_MARKER\n` + one non-empty line + `\n` + end of file

  Join the lines and decode with `fromBase64Strict`. Anything else is `BAD_CONTAINER`.
- **Attachment parse:** strip `ATTACHMENT_MAGIC` or its CRLF variant.
- **The codec** picks the container with `containerKindFor`.

- [ ] **Step 4: Run all tests and make sure they pass**

Run: `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core tests/core && git commit -m "Add Markdown and attachment containers and the file codec"
```

---

### Task 7: Standalone decrypt CLI

**Files:**
- Create: `tools/stillcrypt-decrypt.ts`, `esbuild.tools.mjs`
- Modify: `package.json` (`build:tools`; add `@inquirer/password` as a dev dependency, since it is bundled), `docs/FORMAT.md` ("Decrypting without StillCrypt" usage)
- Test: `tests/tools/decrypt-cli.test.ts`

**Interfaces:**
- Consumes: `decryptFile`, `readKdfParams`, `isLocked`, `deriveVaultKeys` (Tasks 4 and 6).
- Produces: `dist/tools/stillcrypt-decrypt.mjs` (esbuild: `platform: 'node'`, `format: 'esm'`, `bundle: true`, `target: 'node20'`).
  - **Usage:** `stillcrypt-decrypt <file|vault-dir> [--out <dir>] [--password-stdin]`
  - **A single file:** plaintext goes to stdout, or to `--out/<basename>`.
  - **A vault directory:** requires `--out`. It mirrors the tree: locked files are decrypted, other files copied, and `.git/` and `.stillcrypt/` skipped.
  - **Password:** `--password-stdin` reads stdin and strips one trailing `\n`. Otherwise it prompts with `@inquirer/password` (masked).
  - **Exit codes:** `0` ok; `1` usage error; `2` "wrong password or damaged file: <path>"; `3` "files use different salts: <paths>". Messages never contain the password.

- [ ] **Step 1: Write the failing tests**

The fixture vault is built in a temp directory from the vectors: every case file at its `path`, plus `plain.md` (plaintext) and `.git/config`. The tests spawn `node dist/tools/stillcrypt-decrypt.mjs` with `spawnSync`, after `npm run build:tools` in `beforeAll`.

```ts
it('decrypts a single file to stdout', () => {
  const c = v.cases.find(x => x.name === 'md-ascii-lf')!;
  const r = run([join(vault, c.path), '--password-stdin'], v.password);
  expect(r.status).toBe(0);
  expect(new Uint8Array(r.stdout)).toEqual(c.plaintext);
});
it('decrypts a whole vault into --out', () => {
  expect(run([vault, '--out', out, '--password-stdin'], v.password).status).toBe(0);
  for (const c of v.cases) expect(new Uint8Array(readFileSync(join(out, c.path)))).toEqual(c.plaintext);
  expect(readFileSync(join(out, 'plain.md'), 'utf8')).toBe(plainText);
  expect(existsSync(join(out, '.git'))).toBe(false);
});
it('reports a wrong password without echoing it', () => {
  const r = run([vault, '--out', out2, '--password-stdin'], 'hunter2-wrong-pass');
  expect(r.status).toBe(2);
  expect(r.stderr.toString()).toMatch(/wrong password or damaged file/);
  expect(r.stderr.toString()).not.toContain('hunter2');
});
it('refuses a vault with mixed salts', async () => {
  const other = newKdfParams();
  const odd = await encryptFile(await deriveVaultKeys(v.password, other), other, 'Odd.md', utf8Encode('x'), null);
  writeFileSync(join(vault, 'Odd.md'), odd);
  const r = run([vault, '--out', out3, '--password-stdin'], v.password);
  expect(r.status).toBe(3);
  expect(r.stderr.toString()).toContain('Odd.md');
  rmSync(join(vault, 'Odd.md'));
});
```

- [ ] **Step 2: Run the tests to make sure they fail**

Run: `npx vitest run tests/tools/decrypt-cli.test.ts`
Expected: FAIL (the build script is missing).

- [ ] **Step 3: Implement the CLI and `esbuild.tools.mjs`**

1. Walk the tree and collect the locked files.
2. Read their KDF params and check that every file uses the same salt and iteration count; otherwise exit 3.
3. Derive the keys once.
4. Decrypt each file, writing atomically per file into `--out`. The first failure exits 2.

Then add the usage section to FORMAT.md.

- [ ] **Step 4: Run the full verification**

Run: `npm run build:tools && npm test && npm run lint && npm run typecheck && reference/python/.venv/bin/pytest reference/python -q`
Expected: everything passes.

- [ ] **Step 5: Commit**

```bash
git add tools esbuild.tools.mjs package.json package-lock.json docs/FORMAT.md tests/tools && git commit -m "Add standalone stillcrypt-decrypt CLI"
```
