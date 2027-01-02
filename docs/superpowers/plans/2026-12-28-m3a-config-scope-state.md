# StillCrypt M3a: config, scope and vault state, implementation plan

**Status:** Done in commit 74acb6f (2026-12-28).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** M3a is the read-only half of the vault engine. It covers four things:
- reading and validating `stillcrypt.json`;
- deciding which files are in scope;
- scanning a vault into its state (Recovering, Locked, Unlocked or Mixed), including any problems found;
- a `stillcrypt status` command that shows what a lock would do.

Nothing in M3a writes to a vault. Transactions, lock and unlock are M3b.

**Architecture:**
- **Core, host-independent:**
  - `src/core/config/config.ts` parses, validates and serialises the config.
  - `src/core/scope/scope.ts` holds the always-excluded rules and the picomatch rules.
  - `src/core/ports.ts` defines the `FileStore` read interface.
  - `src/core/state.ts` walks a `FileStore` one file at a time, reading at most `KDF_PROBE_BYTES` per file.
- **Node implementation:** `src/node/fs-store.ts` implements `FileStore`.
- **CLI:** `tools/stillcrypt.ts` is a new CLI, and `status` is its first subcommand. `lock` and `unlock` join it in M3b.

**Tech Stack:** TypeScript (strict), `picomatch` 4.0.7 (exact, imported as `picomatch/posix`) with `@types/picomatch`, vitest and fast-check. Node `fs/promises` is used only in `src/node`.

**Spec:** `docs/superpowers/specs/2026-12-26-stillcrypt-design.md` sections 5, 9 and 10, plus the requirements doc SCP-1 and SCP-2 and the settings table. Roadmap: M3, split into M3a and M3b on 2026-12-28.

## Global Constraints

- **Imports in `src/core/**`.** No `obsidian` and no `node:*`. The new allowed library is `picomatch/posix`, which does no platform detection and always uses `/`.
- **Memory.** Never load the whole vault. The scan reads only the first `KDF_PROBE_BYTES` (128) of each file and keeps only paths and small metadata (the per-file rule).
- **Paths.** Every path in core is vault-relative POSIX: separated by `/`, with no leading `/` or `./`, and no `..` segments. Matching uses the NFC form of the path. The original string is kept for I/O, because macOS can report NFD names.
- **Always excluded** (spec section 9, SCP-1):
  - `stillcrypt.json`;
  - any path with a segment that starts with `.`, which covers `.obsidian/`, `.git/`, `.stillcrypt/`, `.gitignore`, `.trash/` and dot-files in general.
- **Defaults** (from the requirements settings table) when `stillcrypt.json` is missing or a field is absent: `scope: { mode: 'exclude', patterns: [] }`, `attachments: false`, `footer: { links: true, tags: false }`, and no `kdf` or `check`.
- **Config strictness.**
  - `version` must be `1`.
  - Unknown keys at any level are rejected, so a typo like `"atachments"` can't be silently ignored.
  - `kdf` and `check` are either both present or both absent.
  - The salt is canonical base64 of 16 bytes, iterations are within 600,000 to 10,000,000, and `check` is canonical base64 of 32 bytes.
  - Patterns are non-empty strings with no leading `/`, no `\` and no `..` segment.
  - Errors are `StillCryptError('BAD_CONFIG', ...)` and name the field.
- **Serialising.** Output is deterministic: fixed key order, 2-space indentation, and a trailing LF. Reading and writing again gives identical bytes, so the config never churns in Git.
- **State rules** (spec section 10):
  - **Recovering** if `.stillcrypt/journal.json` exists.
  - Otherwise **Unlocked** if there are no encrypted files. This covers an empty vault too (designer's call).
  - Otherwise **Locked** if there is no in-scope plaintext.
  - Otherwise **Mixed**.
  - Out-of-scope plaintext never counts. An encrypted file counts whatever the scope says.
- **Problems are reported, never thrown.** A scan never throws because of a file's contents. These are reported:
  - `mixed-salts`: encrypted files disagree on (salt, iterations);
  - `config-mismatch`: the files' salt and iterations differ from those in the config;
  - `damaged-header`: a file is locked but its header won't parse, including a plaintext note that starts with the StillCrypt fence;
  - `unsupported-version`: a file uses a format version this build doesn't know.
- **Commits.** Work happens on `main`, and nothing is committed without the maintainer's say-so. The commit steps record messages only.

## Review Focus

1. **A large `.git` folder.** The walk must not go into always-excluded folders at all. Test in Task 4.
2. **macOS NFD names.** `Notes/Café.md` reported in NFD must still match the pattern `Notes/Café.md` written in NFC. Test in Task 2.
3. **Hand-edited config.** Typos in key names, `"/Public/**"`, `"../x"`, `"a\\b"`, a 15-byte salt, and `kdf` without `check` must all be rejected with the field named. Test in Task 1.
4. **Strange file contents.** A note that starts with the StillCrypt fence but is garbage, a future-version file, and a zero-byte file must be reported or classified, never crash the scan. Test in Task 3.
5. **Symlinks and special files.** The walk skips them without following them. Test in Task 4.

---

### Task 1: The config file

**Files:**
- Create: `src/core/config/config.ts`
- Modify: `src/core/errors.ts` (add `'BAD_CONFIG'`)
- Test: `tests/core/config/config.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface ScopeConfig { mode: 'exclude' | 'include'; patterns: string[] }
  export interface VaultConfig {
    version: 1;
    kdf: KdfParams | null;        // from crypto/keys
    check: Uint8Array | null;     // 32 bytes
    scope: ScopeConfig;
    attachments: boolean;
    footer: FooterOptions;        // from footer/footer
  }
  export const CONFIG_PATH = 'stillcrypt.json';
  export function defaultConfig(): VaultConfig;
  export function parseConfig(bytes: Uint8Array): VaultConfig;      // throws BAD_CONFIG
  export function serializeConfig(c: VaultConfig): Uint8Array;
  ```

- [ ] **Step 1: Write the failing tests**
  - `parseConfig(utf8('{"version":1}'))` deep-equals `defaultConfig()`.
  - A full config round-trips: parse, serialise, then parse again gives an equal object, and serialising twice gives identical bytes. The exact bytes for the spec section 9 example, with real base64 values, are pinned in the test as a string literal: keys in the order `version, kdf{salt, iterations}, check, scope{mode, patterns}, attachments, footer{links, tags}`, 2-space indentation, trailing `\n`.
  - Each of these throws `BAD_CONFIG`, and the message contains the named field:
    - not JSON (`config`);
    - a JSON array (`config`);
    - `version: 2` (`version`);
    - an unknown key `atachments` (`atachments`);
    - an unknown key inside `footer` (`footer.x`);
    - `kdf` without `check` (`check`);
    - a 15-byte salt (`kdf.salt`);
    - non-canonical base64 (`kdf.salt`);
    - iterations of 599,999 (`kdf.iterations`);
    - a 31-byte `check` (`check`);
    - mode `"only"` (`scope.mode`);
    - the patterns `"/Public/**"`, `"../x"`, `"a/../b"`, `"a\\b"` and `""` (`scope.patterns`);
    - `attachments: "yes"` (`attachments`);
    - `footer.tags: 1` (`footer.tags`).
  - A property test (fast-check): any valid config built from arbitraries survives serialise, parse and serialise again byte for byte.

- [ ] **Step 2: Run them to see them fail**
  Run: `npx vitest run tests/core/config`
  Expected: FAIL, because the `config` module cannot be found.

- [ ] **Step 3: Implement**
  - Use plain TypeScript validation; there's no schema library, because the schema is tiny.
  - Decode with `utf8Decode` and `JSON.parse`, catching a parse error as `BAD_CONFIG` (`config`).
  - Reuse `fromBase64Strict` and `validateKdfParams`.
  - The serialiser builds a fresh object in the fixed key order, then `JSON.stringify(o, null, 2) + '\n'`.

- [ ] **Step 4: Run them to see them pass**
  Run: `npx vitest run tests/core/config && npm run lint && npm run typecheck`
  Expected: all pass.

- [ ] **Step 5: Commit** (message only): `M3a: stillcrypt.json parse, validate and deterministic serialise`

### Task 2: Scope rules

**Files:**
- Modify: `package.json` (`"picomatch": "4.0.7"` exact, and the dev dependency `@types/picomatch`)
- Create: `src/core/scope/scope.ts`
- Test: `tests/core/scope/scope.test.ts`

**Interfaces:**
- Consumes: `VaultConfig`.
- Produces:
  ```ts
  export type FileKind = 'markdown' | 'attachment';
  export function isAlwaysExcluded(path: string): boolean;
  export function isAlwaysExcludedDir(dirPath: string): boolean; // for pruning the walk
  export interface Scope { kindOf(path: string): FileKind | null } // null = stays plaintext
  export function compileScope(config: VaultConfig): Scope;
  ```

- [ ] **Step 1: Write the failing tests**
  - `isAlwaysExcluded` is true for `stillcrypt.json`, `.gitignore`, `.obsidian/app.json`, `.git/HEAD`, `.stillcrypt/staging/0`, `Notes/.hidden.md` and `a/.trash/x.md`. It is false for `Notes/a.md`, `stillcrypt.json.md` and `x/stillcrypt.json`, because only the root `stillcrypt.json` is excluded.
  - `isAlwaysExcludedDir` is true for `.git`, `.obsidian` and `a/.trash`, and false for `Notes`.
  - With the default config, `kindOf('a.md')` is `'markdown'` and `kindOf('a.MD')` is `'markdown'` (the extension check ignores case). `kindOf('x.png')` and `kindOf('Board.canvas')` are `null`.
  - With `attachments: true`, `kindOf('x.png')` and `kindOf('Board.canvas')` are `'attachment'`.
  - Exclude mode, `['Public/**']`: `Public/a.md` gives null and `Publications/a.md` gives `'markdown'`.
  - Include mode, `['Private/**', 'Journal/*.md']`: only matching files are in scope, so `Journal/x/y.md` gives null.
  - Review Focus 2: the pattern `Notes/Café.md` (NFC) matches the path `'Notes/Cafe\u0301.md'` (NFD).
  - Patterns match case-sensitively, as in Git (designer's call): `public/a.md` is not excluded by `Public/**`.
  - An always-excluded path gives null even in include mode with `**`.

- [ ] **Step 2: Run them to see them fail**
  Run: `npx vitest run tests/core/scope`
  Expected: FAIL, because the module cannot be found.

- [ ] **Step 3: Implement**
  - Install with `npm i -E picomatch@4.0.7 && npm i -D @types/picomatch`.
  - Build one matcher with `picomatch(patterns, { dot: true })` from `picomatch/posix`, and match `path.normalize('NFC')`.
  - A file is Markdown when its extension, lower-cased, is `.md`.

- [ ] **Step 4: Run them to see them pass**
  Run: `npx vitest run tests/core/scope && npm run lint && npm run typecheck`
  Expected: all pass.

- [ ] **Step 5: Commit** (message only): `M3a: scope rules (always-excluded, include/exclude globs, attachments)`

### Task 3: The FileStore port and the vault scan

**Files:**
- Create: `src/core/ports.ts`, `src/core/state.ts`, `tests/helpers/memory-store.ts`
- Test: `tests/core/state.test.ts`

**Interfaces:**
- Consumes: `compileScope`, `isAlwaysExcludedDir`, `isLocked` (format/container), `peekKdfParams` and `KDF_PROBE_BYTES` (file-codec), `VaultConfig`.
- Produces:
  ```ts
  // ports.ts
  export interface FileEntry { path: string; size: number; mtimeMs: number }
  export interface FileStore {
    /** Regular files only, vault-relative POSIX paths, sorted; never descends into a dir for which skipDir(dirPath) is true. */
    walk(skipDir: (dirPath: string) => boolean): AsyncIterable<FileEntry>;
    readHead(path: string, maxBytes: number): Promise<Uint8Array>;
    read(path: string): Promise<Uint8Array>;
    exists(path: string): Promise<boolean>;
  }
  // state.ts
  export type VaultState = 'recovering' | 'locked' | 'unlocked' | 'mixed';
  export type ScanProblem =
    | { kind: 'mixed-salts' }
    | { kind: 'config-mismatch' }
    | { kind: 'damaged-header'; path: string }
    | { kind: 'unsupported-version'; path: string };
  export interface KdfGroup { salt: string /* base64 */; iterations: number; count: number; example: string }
  export interface ScanResult {
    state: VaultState;
    toEncrypt: Array<{ path: string; kind: FileKind }>; // in-scope plaintext, in walk order
    encrypted: string[];                                // every locked file, in walk order
    encryptedOutOfScope: string[];                      // locked files the rules no longer cover (stay locked until unlock)
    kdfGroups: KdfGroup[];                              // one per distinct (salt, iterations) among readable headers
    problems: ScanProblem[];
  }
  export const JOURNAL_PATH = '.stillcrypt/journal.json';
  export async function scanVault(store: FileStore, config: VaultConfig): Promise<ScanResult>;
  ```
- `tests/helpers/memory-store.ts` exports `memoryStore(files: Record<string, string | Uint8Array>): FileStore & { headReads: Array<[string, number]> }`. It records every `readHead` call and has no `read` calls from the scan.

- [ ] **Step 1: Write the failing tests.** The fixtures use real locked files, made with `encryptFile` and the M1 test-vector password and salt.
  - A plaintext-only vault is `unlocked`, and `toEncrypt` lists its `.md` files.
  - Every Markdown file locked, with an excluded `Public/a.md` left plaintext, is `locked`.
  - A locked file plus an in-scope plaintext note is `mixed`.
  - An empty vault is `unlocked`.
  - `.stillcrypt/journal.json` present gives `recovering`, and the rest of the result is still filled in.
  - A locked file under an excluded folder appears in both `encrypted` and `encryptedOutOfScope`, and the state is `locked`.
  - Files with two different salts give one `mixed-salts` problem and two `kdfGroups`.
  - A config with a different `kdf` gives `config-mismatch`. A config with no `kdf` gives no mismatch.
  - Review Focus 4:
    - `'```stillcrypt-v1\nnot base64!\n```\n'` gives `damaged-header` with its path, and still counts as encrypted;
    - `'```stillcrypt-v2\n...'` gives `unsupported-version`;
    - a zero-byte `a.md` is plaintext in scope.
  - Memory rule: the scan makes no `read` calls, and every `readHead` asks for at most `KDF_PROBE_BYTES`.
  - The walk is called with a `skipDir` that is true for `.git`.

- [ ] **Step 2: Run them to see them fail**
  Run: `npx vitest run tests/core/state.test.ts`
  Expected: FAIL, because the module cannot be found.

- [ ] **Step 3: Implement `scanVault`**
  - Walk with `isAlwaysExcludedDir`, skipping always-excluded files.
  - Read each file's head with `readHead(path, KDF_PROBE_BYTES)`.
    - `isLocked` on the head means the file is encrypted. Then `peekKdfParams`: on `UNSUPPORTED_VERSION` report `unsupported-version`, and on any other `StillCryptError` report `damaged-header`. Otherwise group by `(toBase64(salt), iterations)`.
    - A file that isn't locked and has a non-null `scope.kindOf` goes to `toEncrypt`.
  - Problems: more than one group gives `mixed-salts`. If the config has `kdf` and any group differs from it, report `config-mismatch`.
  - Check `exists(JOURNAL_PATH)` separately, because `.stillcrypt` is pruned from the walk.

- [ ] **Step 4: Run them to see them pass**
  Run: `npx vitest run tests/core && npm run lint && npm run typecheck`
  Expected: all pass.

- [ ] **Step 5: Commit** (message only): `M3a: FileStore port and vault scan (state, kdf groups, problems)`

### Task 4: The Node FileStore

**Files:**
- Create: `src/node/fs-store.ts`
- Test: `tests/node/fs-store.test.ts`

**Interfaces:**
- Consumes: `FileStore` and `FileEntry`.
- Produces: `export function nodeFileStore(root: string): FileStore`.

- [ ] **Step 1: Write the failing tests.** Each test uses a temporary folder from `mkdtempSync`.
  - Walk yields regular files with POSIX vault-relative paths, sorted by code unit at each level, with `size` and `mtimeMs` from `lstat`.
  - Review Focus 1: given `skipDir = (d) => d === '.git' || d.endsWith('/.git')`, the walk never opens `.git`. Test it with a `.git` folder whose permissions are `0o000`: walking into it would fail. Restore the permissions in `finally`.
  - Review Focus 5: a symlink to a file, a symlink to a folder (on platforms that allow it) and a FIFO (with `mkfifo` where available) are not yielded or followed.
  - `readHead(p, 128)` on a 1 MB file returns 128 bytes, and on a 10-byte file returns 10.
  - `read` returns the full bytes, and `exists` is true or false as appropriate.
  - Paths given to `readHead`, `read` and `exists` are vault-relative POSIX. A path with `..` or an absolute path throws, never reading outside the root.

- [ ] **Step 2: Run them to see them fail**
  Run: `npx vitest run tests/node`
  Expected: FAIL, because the module cannot be found.

- [ ] **Step 3: Implement**
  - Walk with `fs.promises.readdir(dir, { withFileTypes: true })`, sorted by name, recursing on `isDirectory()`, yielding on `isFile()` with an `lstat`, and ignoring everything else.
  - `readHead` opens the file, reads into a buffer of `maxBytes`, and returns a subarray of the bytes actually read.
  - Resolve each vault path against `root` and reject results outside it.

- [ ] **Step 4: Run them to see them pass**
  Run: `npx vitest run tests/node && npm run lint && npm run typecheck`
  Expected: all pass.

- [ ] **Step 5: Commit** (message only): `M3a: Node FileStore (pruned, sorted, POSIX, no symlinks)`

### Task 5: The `stillcrypt status` command, and the sample vault's config

**Files:**
- Create: `tools/stillcrypt.ts`
- Modify: `esbuild.tools.mjs` (add the entry `stillcrypt`), `scripts/make-sample-vault.ts` (write `stillcrypt.json`), `tests/scripts/sample-vault.test.ts`, `README.md` (the CLI section), `sample-vault/**` (regenerated)
- Test: `tests/tools/status-cli.test.ts`

**Interfaces:**
- Consumes: `nodeFileStore`, `parseConfig`, `defaultConfig`, `CONFIG_PATH` and `scanVault`.
- Produces: `dist/tools/stillcrypt.mjs`, with the usage `stillcrypt status [<vault>] [--list]`. The vault defaults to the current directory.

- [ ] **Step 1: Write the failing tests.** Run the built CLI with `spawnSync` against temporary vaults.
  - An unlocked vault prints lines including `State: unlocked`, `Would encrypt: 2 files`, `Encrypted: 0 files` and `Problems: none`, and exits 0.
  - The sample vault prints `State: mixed`. It reports one KDF group, salt `c3RpbGxjcnlwdC1kZW1vIQ==` with 600000 iterations. `Problems: none`, exit 0.
  - `--list` prints one `encrypt  <path>` line per file to encrypt, and one `locked   <path>` line per encrypted file, in walk order.
  - Mixed salts print a `Problem: encrypted files use different salts` line and exit 3. A damaged header prints `Problem: damaged header: <path>` and exits 3.
  - A bad `stillcrypt.json` prints `stillcrypt.json: <message>` to stderr and exits 1. No argument, or an unknown subcommand, prints usage and exits 1.
  - The output never contains plaintext file contents. The test checks that a sentinel phrase inside a note never appears.

- [ ] **Step 2: Run them to see them fail**
  Run: `npm run build:tools && npx vitest run tests/tools/status-cli.test.ts`
  Expected: FAIL, because the `stillcrypt` entry doesn't exist yet.

- [ ] **Step 3: Implement**
  - The CLI follows the style of `tools/stillcrypt-decrypt.ts`: hand-rolled argument parsing and the same exit-code style. Exit codes are 0 for OK, 1 for usage or a bad config, and 3 for problems.
  - The sample-vault generator writes `stillcrypt.json` with `SAMPLE_KDF`, `check` from `computeCheck`, `scope { exclude, ['Public/**'] }`, `attachments: false` and `footer { links: true, tags: true }`. Footers keep tags on, so the existing footers stay the same.
  - Regenerate with `npm run sample-vault`.
  - In the README, document `status` under "Decrypting without StillCrypt", or under a short new "Command line" section.

- [ ] **Step 4: Run everything**
  Run: `npm test && npm run lint && npm run typecheck && npm run build && npm run build:tools && (cd reference/python && .venv/bin/pytest -q)`
  Expected: all pass. The regenerated sample vault differs only by the new `stillcrypt.json`.

- [ ] **Step 5: Commit** (message only): `M3a: stillcrypt status CLI; sample vault gets stillcrypt.json`
