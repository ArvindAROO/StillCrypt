# StillCrypt M3b: transactions, lock, unlock and password change, implementation plan

**Status:** Done in commit 56db674 (2026-12-28).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** M3b is the writing half of the vault engine. It adds:
- one crash-safe transaction engine;
- lock, unlock and password change on top of it;
- recovery after a crash;
- the CLI commands `stillcrypt lock`, `unlock`, `passwd` and `recover`.

**Architecture:**
- **Core, host-independent:**
  - `src/core/txn/` has the op lock, the journal, the `.gitignore` guard, the engine (`runTransaction`) and recovery (`recoverVault`).
  - `src/core/ops/` builds each operation's list of changes and hands it to the engine.
- **Node implementation:**
  - `src/node/fs-store.ts` gains the write side of `FileStore`.
  - `src/node/host.ts` provides the process ID, the clock and an is-the-process-alive check.
- **CLI:** `tools/stillcrypt.ts` gains the four new subcommands.

**Tech Stack:** TypeScript (strict), vitest and fast-check. No new runtime dependency.

**Spec:** `docs/superpowers/specs/2026-12-26-stillcrypt-design.md` sections 5, 6 (password check, keys), sections 9, 10 and 11. Roadmap: M3, split into M3a and M3b on 2026-12-28. The maintainer approved the M3b design on 2026-12-28, adding that ops must put `.stillcrypt/` into the vault's `.gitignore` now rather than in M5.

## Global Constraints

- **Imports in `src/core/**`.** No `obsidian` and no `node:*`. `AbortSignal` is a global and is allowed.
- **Memory.** Every file is its own event. It is read, transformed, written to staging and dropped before the next file is read. The engine keeps only paths, sizes, mtimes and 32-byte fingerprints in memory, and never collects file contents across files.
- **Paths.** Every path is vault-relative POSIX. The working folder is `.stillcrypt/`, which holds:
  - `op.lock`;
  - `journal.json`;
  - `COMMITTED`;
  - `staging/<index>`;
  - `tmp/` for atomic writes of the journal and `.gitignore`.
- **Fingerprints.** A fingerprint is `HMAC-SHA256(K_fp, bytes)`. Unkeyed hashes are never used (ATM-7). The journal records the KDF parameters and the `check` value of the key it used, so recovery can verify a password against it.
- **Refusals.** Operations refuse, without writing anything, in these cases:
  - the scan reports any problem (`unreadable`, `mixed-salts`, `config-mismatch`, `damaged-header`, `unsupported-version`);
  - a journal exists, until recovery has run;
  - the password is wrong;
  - a new password is shorter than 12 characters, counted as code points of the NFC form;
  - a file to be changed is read-only (approved);
  - `.stillcrypt` or `.stillcrypt/staging` exists but isn't a real folder, for example a symlink;
  - another operation holds `op.lock`.
- **Errors.** Refusals throw `StillCryptError` with a new code, one of `'WRONG_PASSWORD' | 'WEAK_PASSWORD' | 'NO_PASSWORD_SET' | 'VAULT_PROBLEMS' | 'RECOVERY_NEEDED' | 'READ_ONLY' | 'CHANGED' | 'CANCELLED' | 'BUSY' | 'UNSAFE_WORKDIR' | 'BAD_JOURNAL' | 'RECOVERY_CONFLICT'`. A message can name paths, but never passwords, keys or plaintext (ENC-8).
- **Config.** `stillcrypt.json` changes ride in the same transaction as one more staged file:
  - `kdf` and `check` are written on first lock, and when they were missing but the headers supply them;
  - `passwd` writes a new salt and a new check.
  - Unlock keeps `kdf` and `check`, so the next lock reuses the salt and gives identical bytes.
  - This replaces `write-file-atomic` from the spec's library table. Ledger it as a ruling.
- **Windows.**
  - `rename` retries on `EBUSY`, `EPERM` and `EACCES` 5 times, 100 ms apart, on `win32` only.
  - Fsyncing a folder is skipped on `win32` and ignored where the OS rejects it (`EISDIR`, `EINVAL`, `EPERM`).
- **Commits.** Work happens on `main`, and nothing is committed without the maintainer's say-so. The commit steps record messages only.

## Review Focus

1. **A crash at any write.** After recovery, every user file is wholly old or wholly new, none is lost, and `.stillcrypt/` is gone. Test: the fault-injection property test in Task 3.
2. **A note edited during an operation**, between staging and the commit. The whole operation cancels and the edit survives. Test in Task 3.
3. **A wrong password on an unlocked vault that already has `check`.** Lock must refuse, or the vault ends up with two keys under one salt. Test in Task 4.
4. **Determinism.** Lock, unlock and lock again gives byte-identical locked files. A rename made in the footer while locked is carried into the note on unlock. Test in Task 4, and on disk with the sample vault in Task 5.
5. **Windows.** A read-only file is refused before anything is written, and a `.stillcrypt` symlink is refused. Test in Task 1 (Node store) and Task 4, and run on the CI's Windows runner.

---

### Task 1: The write side of the ports, scan metadata and the test store

**Files:**
- Modify: `src/core/ports.ts`, `src/core/state.ts`, `src/node/fs-store.ts`, `tests/helpers/memory-store.ts`, `tools/stillcrypt.ts` (now `encrypted` has entries), `tests/core/state.test.ts`, `tests/node/fs-store.test.ts`
- Create: `src/node/host.ts`, `tests/node/host.test.ts`

**Interfaces:**
- Produces in `ports.ts`:
  ```ts
  export interface FileStat { kind: 'file' | 'dir' | 'other'; size: number; mtimeMs: number; /** permission bits, mode & 0o777 */ mode: number }
  export interface FileStore {          // existing walk/readHead/read/exists, plus:
    stat(path: string): Promise<FileStat | null>;     // lstat: never follows a symlink; null if missing (ENOENT/ENOTDIR)
    write(path: string, bytes: Uint8Array): Promise<void>; // creates parent folders, replaces, fsyncs the file
    createExclusive(path: string, bytes: Uint8Array): Promise<boolean>; // creates parent folders; false if it exists ('wx')
    rename(from: string, to: string): Promise<void>;  // atomic replace on the same volume
    remove(path: string): Promise<void>;              // a missing file is fine
    removeDir(path: string): Promise<void>;           // recursive; a missing folder is fine
    setMode(path: string, mode: number): Promise<void>;
    syncDir(path: string): Promise<void>;             // '' is the vault root
  }
  export interface Host { pid: number; now(): number; isAlive(pid: number): boolean }
  ```
- Produces in `state.ts`: `toEncrypt` entries gain `size` and `mtimeMs`, and `encrypted` becomes `Array<{ path: string; size: number; mtimeMs: number }>`. `encryptedOutOfScope` stays `string[]`.
- Produces in `src/node/host.ts`: `nodeHost(): Host`. `isAlive` uses `process.kill(pid, 0)`: `ESRCH` means dead, and `EPERM` means alive.
- Produces in the test store:
  ```ts
  memoryStore(files, opts?: { crashAt?: number; readOnly?: string[]; sizes?: Record<string, number> /* reported size override, for files over 100 MiB */ })
  // plus: mutations: number (counts write/createExclusive/rename/remove/removeDir/setMode),
  // files(): Record<string, Uint8Array> (every path, including .stillcrypt/), and
  // a hook beforeMutation?: (n: number) => void for tests that edit files mid-operation.
  ```
  - When mutation number `crashAt` (0-based) is reached, it throws `new Error('crash')` before applying it.
  - mtimes come from a counter that increases on each write, and `rename` keeps the source's mtime.
  - `walk` sorts per folder level, as the Node store does: `a/b.md` comes before `a-c.md`.

- [ ] **Step 1: Write the failing tests**
  - Node store (temp dir):
    - `write` creates `x/y/z.md`, and `read` returns the bytes.
    - `createExclusive` returns true and then false.
    - `rename` replaces an existing file.
    - `remove` and `removeDir` on a missing path don't throw.
    - `stat` on a file gives `kind: 'file'` with its size, and on a folder gives `'dir'`.
    - With `skipIf(!canSymlink)`: `stat` on a symlink gives `'other'`, and a symlink to a folder isn't followed.
    - `setMode(p, 0o444)` makes `stat(p).mode & 0o200` equal 0. This works on Windows too.
    - `syncDir('')` and `syncDir('x')` resolve.
    - `stat('missing/x')` gives null.
  - Host:
    - `nodeHost().isAlive(process.pid)` is true.
    - `isAlive` of an exited child's pid is false. Spawn `node -e ""` and wait for it to exit.
  - State: `toEncrypt[0]` and `encrypted[0]` carry the entry's `size` and `mtimeMs`.
  - Memory store: walk order `['a/b.md', 'a-c.md']`.

- [ ] **Step 2: Run them to see them fail**
  Run: `npx vitest run tests/node tests/core/state.test.ts`
  Expected: FAIL, because `stat`, `write`, `nodeHost` and the others don't exist yet.

- [ ] **Step 3: Implement.** Use `node:fs/promises`. `write` opens with `'w'`, writes, calls `handle.sync()` and closes. Keep the existing `resolve()` path guard on every method. Update the CLI's `--list` loop to use `.path`.

- [ ] **Step 4: Run them to see them pass**
  Run: `npm test && npm run lint && npm run typecheck`
  Expected: all pass.

- [ ] **Step 5: Commit** (message only): `M3b: write side of FileStore, Host port, scan sizes and mtimes`

### Task 2: The op lock, the journal and the `.gitignore` guard

**Files:**
- Create: `src/core/txn/paths.ts`, `src/core/txn/op-lock.ts`, `src/core/txn/journal.ts`, `src/core/txn/gitignore.ts`
- Modify: `src/core/errors.ts`, `src/core/state.ts` (import `JOURNAL_PATH` from `txn/paths`, and keep it re-exported)
- Test: `tests/core/txn/op-lock.test.ts`, `tests/core/txn/journal.test.ts`, `tests/core/txn/gitignore.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // paths.ts
  export const WORK_DIR = '.stillcrypt', OP_LOCK_PATH = '.stillcrypt/op.lock', JOURNAL_PATH = '.stillcrypt/journal.json',
    COMMITTED_PATH = '.stillcrypt/COMMITTED', STAGING_DIR = '.stillcrypt/staging', TMP_DIR = '.stillcrypt/tmp';
  export const stagedPath = (i: number) => `${STAGING_DIR}/${i}`;
  export async function assertSafeWorkDir(store: FileStore): Promise<void>; // UNSAFE_WORKDIR unless each of WORK_DIR, STAGING_DIR is missing or kind 'dir'
  export async function writeAtomic(store: FileStore, path: string, bytes: Uint8Array): Promise<void>; // TMP_DIR/<name>, then rename
  // op-lock.ts
  export async function acquireOpLock(store: FileStore, host: Host): Promise<() => Promise<void>>; // returns release
  // journal.ts
  export type OpKind = 'lock' | 'unlock' | 'passwd';
  export interface JournalEntry { path: string; staged: number; before: { size: number; mtimeMs: number; fp: Uint8Array } | null }
  export interface Journal { version: 1; op: OpKind; kdf: KdfParams; check: Uint8Array; entries: JournalEntry[] }
  export function serializeJournal(j: Journal): Uint8Array;  // deterministic JSON, base64 for bytes
  export function parseJournal(bytes: Uint8Array): Journal;  // strict; BAD_JOURNAL
  // gitignore.ts
  export async function ensureGitignored(store: FileStore): Promise<boolean>; // true if it wrote
  ```
- `op.lock` holds the JSON `{"pid":n,"startedAt":ms}`. On `createExclusive` failure it reads the lock. The lock is stale, and is removed and retried once, when either:
  - the pid isn't alive; or
  - the content doesn't parse and the file's mtime is more than 10 s old.

  Otherwise it throws `BUSY`, and the message says that deleting `.stillcrypt/op.lock` frees it when no StillCrypt is running.
- `ensureGitignored` treats any line equal to `.stillcrypt/`, `.stillcrypt`, `/.stillcrypt/` or `/.stillcrypt` as present, after removing a trailing `\r` and surrounding spaces. Otherwise it appends `.stillcrypt/`:
  - it uses the file's own line ending (CRLF if the file contains `\r\n`);
  - it adds a line break first when the file doesn't end with one;
  - it creates the file if it's missing;
  - it keeps the file's mode;
  - it writes through `writeAtomic`.

- [ ] **Step 1: Write the failing tests**
  - Op lock:
    - acquire, then a second acquire throws `BUSY`;
    - after release, acquire works again;
    - a lock with a dead pid (`isAlive: () => false`) is taken over;
    - garbage content with an old mtime is taken over;
    - garbage content with a fresh mtime throws `BUSY`.
  - Journal:
    - a round trip deep-equals the input;
    - serialising twice gives identical bytes;
    - each of these throws `BAD_JOURNAL`: an unknown key, `version: 2`, op `"x"`, a 31-byte fp, a staged index of -1 or 1.5, and not JSON.
  - `.gitignore`:
    - a missing file becomes `.stillcrypt/\n`;
    - `node_modules/` becomes `node_modules/\n.stillcrypt/\n`;
    - `a\r\nb\r\n` becomes `a\r\nb\r\n.stillcrypt/\r\n`;
    - `/.stillcrypt  \r\n` is left alone and returns false;
    - writing leaves no file under `.stillcrypt/tmp`.
  - `assertSafeWorkDir` throws `UNSAFE_WORKDIR` when `.stillcrypt` is a file (memory store), and when `.stillcrypt` is a symlink (Node store, with `skipIf(!canSymlink)`).

- [ ] **Step 2: Run them to see them fail**
  Run: `npx vitest run tests/core/txn`
  Expected: FAIL, because the modules can't be found.

- [ ] **Step 3: Implement.** Use the same strict JSON style as `config.ts`, and reuse `fromBase64Strict` and `validateKdfParams`.

- [ ] **Step 4: Run them to see them pass**
  Run: `npx vitest run tests/core/txn && npm run lint && npm run typecheck`
  Expected: all pass.

- [ ] **Step 5: Commit** (message only): `M3b: op lock, journal and .gitignore guard`

### Task 3: The transaction engine and recovery

**Files:**
- Create: `src/core/txn/engine.ts`, `src/core/txn/recover.ts`
- Test: `tests/core/txn/engine.test.ts`, `tests/core/txn/fault-injection.test.ts`

**Interfaces:**
- Consumes: Task 1's `FileStore` and `Host`, and all of Task 2.
- Produces:
  ```ts
  export interface Change {
    path: string;
    /** Size and mtime the scan saw; null when the file is created (stillcrypt.json on first lock). */
    expect: { size: number; mtimeMs: number } | null;
    produce(original: Uint8Array | null): Promise<Uint8Array>;
    /** Throws if the staged bytes are wrong. beforeFp is the original's fingerprint (null when created). */
    verify(staged: Uint8Array, beforeFp: Uint8Array | null): Promise<void>;
  }
  export interface TxnOptions { signal?: AbortSignal; onProgress?: (phase: 'stage' | 'verify' | 'swap', done: number, total: number) => void }
  export interface TxnKeys { keys: VaultKeys; kdf: KdfParams; check: Uint8Array } // the key fingerprints are made with
  export async function runTransaction(store: FileStore, op: OpKind, fpKeys: TxnKeys, changes: Change[], opts?: TxnOptions): Promise<void>;
  export function fingerprint(keys: VaultKeys, bytes: Uint8Array): Promise<Uint8Array>; // HMAC with keys.fp
  export type RecoverResult = { kind: 'nothing' } | { kind: 'rolled-back' } | { kind: 'rolled-forward'; skipped: string[] };
  export async function recoverVault(store: FileStore, host: Host, opts?: {
    askPassword?: () => Promise<string>;   // asked only when an original no longer matches
    skipConflicts?: boolean;                // leave conflicting originals as they are and finish
  }): Promise<RecoverResult>;
  export async function rollForward(store: FileStore, journal: Journal, opts: ...): Promise<string[]>; // shared by engine and recovery
  ```
- **`runTransaction` steps.** The caller holds the op lock and has already run `assertSafeWorkDir` and `ensureGitignored`.
  1. Throw `RECOVERY_NEEDED` if `JOURNAL_PATH` or `STAGING_DIR` exists.
  2. Pre-check every change with `stat`, collecting all failures before throwing:
     - a size or mtime that differs from `expect`, or a file that appeared or vanished, throws `CHANGED`;
     - `(mode & 0o200) === 0` throws `READ_ONLY`.

     Each message lists the paths.
  3. Write the initial journal with `entries: []` through `writeAtomic`.
  4. For each change `i`, one at a time:
     - read the original (null when `expect` is null);
     - take its fingerprint;
     - call `produce`;
     - `write(stagedPath(i))`;
     - `setMode` to the original's mode, when there is an original;
     - check the signal.
  5. For each entry:
     - read the staged file and call `verify`;
     - `stat` the original and check it against `expect`;
     - re-read the original and compare its fingerprint.

     A mismatch throws `CHANGED`.
  6. Write the final journal through `writeAtomic`. Then write `COMMITTED` and call `syncDir(WORK_DIR)`.
  7. Call `rollForward`. A conflict here leaves the journal in place and throws `RECOVERY_CONFLICT`.
  8. `syncDir` every distinct parent folder that was touched, then `removeDir(STAGING_DIR)`, `remove(COMMITTED_PATH)`, `remove(JOURNAL_PATH)` and `removeDir(TMP_DIR)`.

  Any throw before step 6 completes, including `CANCELLED` from an aborted signal, rolls back first: it removes the staging folder and the journal. An error from `produce` or `verify` is rethrown with the same code and the path added to the message.
- **`rollForward`.** For each entry whose staged file still exists:
  - if the original matches `before` by size and mtime (or `before` is null and the original is missing), it renames the staged file over it;
  - otherwise it records a conflict.

  Entries already swapped are skipped, so it is idempotent.
- **`recoverVault`.**
  - With no journal and no staging folder, it returns `nothing`.
  - It takes the op lock.
  - Without `COMMITTED`, it rolls back.
  - With `COMMITTED`, it parses the journal and runs `rollForward`. For conflicts:
    - if `askPassword` is given, it derives keys from `journal.kdf`, checks them against `journal.check` (`WRONG_PASSWORD` if they don't match), and swaps every conflicting original whose fingerprint still equals `before.fp`, because only its mtime changed;
    - if conflicts remain and `skipConflicts` is off, it throws `RECOVERY_CONFLICT` with the paths and leaves the journal;
    - with `skipConflicts` on, it removes those staged copies and finishes cleanup.

- [ ] **Step 1: Write the failing tests** (memory store; the produce and verify functions are simple byte transforms)
  - A transaction over 3 files changes all three, and `files()` then holds no `.stillcrypt/` path.
  - A file created by a change with `expect: null` is created.
  - Review Focus 2: `beforeMutation` edits `b.md` once staging has finished. The edit counts as a mutation, so the hook picks the call number. `runTransaction` throws `CHANGED`, every original except the edited `b.md` is untouched, the edit is still there, and `.stillcrypt/` is gone.
  - An aborted signal throws `CANCELLED` and leaves the store as it was, apart from `.gitignore`.
  - A read-only file throws `READ_ONLY` before any mutation.
  - A `verify` that throws leaves the store untouched and names the path.
  - The journal exists during staging. `beforeMutation` records whether `JOURNAL_PATH` existed at the first staged write.
  - `recoverVault` returns `nothing`, `rolled-back` and `rolled-forward` in the right situations. A conflict without a password throws `RECOVERY_CONFLICT`. With the right password and an original whose bytes are the same but whose mtime is newer, it rolls forward. `skipConflicts` finishes and lists the path.
  - Fault injection (fast-check, 50 runs):
    - Pick a vault of 1 to 6 files, a crash point `n` from 0 to the mutation count of a clean run, and whether one change creates a file.
    - Run, expect `crash` (or success when `n` is past the end), then call `recoverVault` with a non-crashing view.
    - Afterwards, every user file equals either its old or its new bytes, and all of them are new if the crash came after `COMMITTED` was written. Nothing is lost and `.stillcrypt/` is empty.
    - A second `runTransaction` over the remaining changes completes.

- [ ] **Step 2: Run them to see them fail**
  Run: `npx vitest run tests/core/txn`
  Expected: FAIL, because `engine` and `recover` can't be found.

- [ ] **Step 3: Implement** to the steps above. Keep `engine.ts` free of anything specific to lock or unlock.

- [ ] **Step 4: Run them to see them pass**
  Run: `npx vitest run tests/core/txn && npm run lint && npm run typecheck`
  Expected: all pass.

- [ ] **Step 5: Commit** (message only): `M3b: transaction engine with recovery and fault-injection tests`

### Task 4: Lock, unlock and password change

**Files:**
- Create: `src/core/ops/open-vault.ts`, `src/core/ops/lock.ts`, `src/core/ops/unlock.ts`, `src/core/ops/passwd.ts`, `src/core/ops/prepare.ts`
- Modify: `src/core/config/config.ts` (add `readConfig`)
- Test: `tests/core/ops/lock.test.ts`, `tests/core/ops/unlock.test.ts`, `tests/core/ops/passwd.test.ts`

**Interfaces:**
- Consumes: `scanVault`, `encryptFile`, `decryptFile`, `buildFooter`, `applyFooterRenames`, `deriveVaultKeys`, `computeCheck`, `newKdfParams`, and Tasks 2 and 3.
- Produces:
  ```ts
  export async function readConfig(store: FileStore): Promise<{ config: VaultConfig; present: boolean }>; // BAD_CONFIG as parseConfig
  export type AskPassword = (setup: boolean) => Promise<string>; // setup: first lock, the caller confirms it
  export interface OpContext { store: FileStore; host: Host; signal?: AbortSignal; onProgress?: TxnOptions['onProgress'] }
  export interface LockResult { encrypted: number; tooLarge: string[] }
  export interface UnlockResult { decrypted: number; renamed: Array<{ path: string; renames: Array<{ from: string; to: string }> }>; footerReports: Array<{ path: string; reason: RenameReport }> }
  export interface PasswdResult { reencrypted: number }
  export async function lockVault(ctx: OpContext, ask: AskPassword): Promise<LockResult>;
  export async function unlockVault(ctx: OpContext, ask: AskPassword): Promise<UnlockResult>;
  export async function changePassword(ctx: OpContext, current: () => Promise<string>, next: () => Promise<string>): Promise<PasswdResult>;
  ```
- **`prepare.ts`** is the shared start of every op:
  - `acquireOpLock`, then `assertSafeWorkDir` and `ensureGitignored`;
  - `readConfig` and `scanVault`;
  - `RECOVERY_NEEDED` if the state is `recovering`;
  - `VAULT_PROBLEMS` if there are any problems, with the message listing them.

  It releases the lock in `finally`.
- **`open-vault.ts`**, `openVault(store, config, scan, ask)` returns `{ keys, kdf, check, setup }` (ENC-6):
  - The KDF params come from `scan.kdfGroups[0]`, else `config.kdf`, else `newKdfParams()` with `setup: true`.
  - If files are encrypted, it tries up to 3 of them. One success is enough; if all 3 fail with `DECRYPT_FAILED` or `IV_MISMATCH`, it throws `WRONG_PASSWORD`.
  - Otherwise, if `config.check` exists, it compares; a mismatch throws `WRONG_PASSWORD`.
  - Otherwise it's setup, and the password must be at least 12 code points (`WEAK_PASSWORD`).
- **Lock:**
  - There is one change per `toEncrypt` entry. `produce` builds the footer with `buildFooter(plaintext, config.footer).footer` for Markdown (null for attachments) and calls `encryptFile`. `verify` calls `decryptFile(staged)` and checks that the plaintext's fingerprint equals `beforeFp`.
  - Plus a `stillcrypt.json` change when the config lacks `kdf` or `check`.
  - With nothing to change, it returns `{ encrypted: 0 }` and runs no transaction.
- **Unlock:**
  - There is one change per `encrypted` entry. `produce` decrypts and, for Markdown, runs `applyFooterRenames(plaintext, footer, config.footer)`:
    - `renamed` uses the rewritten plaintext and records the renames;
    - `report` uses the plaintext unchanged and records the reason.
  - `verify` checks that the staged bytes' fingerprint equals the fingerprint of the bytes `produce` returned, which `produce` stored in a closure.
  - The results are recorded only after the transaction succeeds.
  - Plus a `stillcrypt.json` change when the config lacks `kdf` or `check`.
- **`passwd`:**
  - `current` goes through `openVault`; if it reports `setup`, throw `NO_PASSWORD_SET`. `next` must be at least 12 code points.
  - It creates new params and new keys.
  - There is one change per `encrypted` entry: decrypt with the old keys, then `encryptFile(newKeys, newKdf, path, plaintext, diskFooter)`, keeping the footer exactly as it was. `verify` decrypts with the new keys and compares fingerprints, using the old `K_fp`, against the one stored by `produce`.
  - Plus the config change with the new `kdf` and `check`. Fingerprints use the old keys, and the journal records the old `kdf` and `check`.
  - Plaintext files stay as they are.

- [ ] **Step 1: Write the failing tests** (memory store and `nodeHost`-like stubs; use the 600k minimum and derive keys once per describe)
  - Lock on an unlocked vault with no config, `ask` returning a 12-code-point password:
    - every in-scope note is locked;
    - `stillcrypt.json` gets `kdf` and `check`;
    - `.gitignore` contains `.stillcrypt/`;
    - a file over 100 MiB, made sparse in the memory store with a size override, stays plaintext and is listed;
    - `ask` was called with `true`.
  - Lock with an 11-code-point password throws `WEAK_PASSWORD` and writes nothing except `.gitignore`. The same holds for each refusal below.
  - Review Focus 3: unlock, then lock with a different password, throws `WRONG_PASSWORD`.
  - Review Focus 4:
    - lock, unlock and lock gives locked bytes equal to the first lock's;
    - unlock restores the original bytes exactly;
    - after editing a locked note's footer `[[Old]]` to `[[New]]`, unlock rewrites the note's link to `[[New]]` and reports the rename.
  - A footer that can't be mapped back (an entry count change) is decrypted unchanged and listed in `footerReports`.
  - Unlock with the wrong password throws `WRONG_PASSWORD`.
  - A vault with `mixed-salts` throws `VAULT_PROBLEMS`. A vault with a journal throws `RECOVERY_NEEDED`.
  - Lock on a vault that's already locked runs no transaction (`mutations` is 0, apart from a `.gitignore` already present).
  - Lock in Mixed encrypts only the plaintext and leaves the locked bytes as they are.
  - `passwd` while locked:
    - every locked file's salt changes;
    - unlocking with the new password gives the original bytes;
    - the old password then throws `WRONG_PASSWORD`;
    - a footer edited before `passwd` is unchanged afterwards.
  - `passwd` while unlocked changes only `stillcrypt.json`.
  - `passwd` on a fresh vault throws `NO_PASSWORD_SET`.

- [ ] **Step 2: Run them to see them fail**
  Run: `npx vitest run tests/core/ops`
  Expected: FAIL, because the modules can't be found.

- [ ] **Step 3: Implement** to the rules above.

- [ ] **Step 4: Run them to see them pass**
  Run: `npm test && npm run lint && npm run typecheck`
  Expected: all pass.

- [ ] **Step 5: Commit** (message only): `M3b: lock, unlock and password change`

### Task 5: The CLI, the sample vault and the docs

**Files:**
- Modify: `tools/stillcrypt.ts`, `scripts/make-sample-vault.ts`, `sample-vault/README.md` (regenerated), `.gitignore`, `README.md`, the design doc section 11, and the roadmap
- Delete: `sample-vault/.stillcrypt/staging/0` (`git rm`)
- Test: `tests/tools/lock-cli.test.ts`, `tests/scripts/sample-vault.test.ts`

**Interfaces:**
- CLI:
  ```
  stillcrypt status  [<vault>] [--list]
  stillcrypt lock    [<vault>] [--password-stdin]
  stillcrypt unlock  [<vault>] [--password-stdin]
  stillcrypt passwd  [<vault>] [--password-stdin]      # stdin: current, then new, one per line
  stillcrypt recover [<vault>] [--password-stdin] [--skip-conflicts]
  ```
  - `lock`, `unlock` and `passwd` first run `recoverVault` without a password. A conflict exits 4 and says to run `stillcrypt recover`.
  - An interactive setup or new password is asked twice and must match, otherwise exit 2.
  - Output gives counts, then:
    - the too-large list (`too-big  p`);
    - renames (`renamed  p: Old -> New`);
    - footer reports (`footer not carried back: p (<reason>)`).
  - Exit codes:
    - 0: ok;
    - 1: usage or bad config;
    - 2: wrong or weak password, or the two entries don't match;
    - 3: vault problems, read-only files, an unsafe work folder;
    - 4: busy, changed during the operation, recovery needed or a recovery conflict.
- Sample vault: drop the `.stillcrypt/staging/0` fixture. Check 5 now tells the reader to create it first: `mkdir -p .stillcrypt/staging && printf '# Swap target\n\nReplaced by a rename (check 5).\n' > .stillcrypt/staging/0`, then the `mv`. Add `sample-vault/.stillcrypt/` to the repo's `.gitignore`.

- [ ] **Step 1: Write the failing tests** (the built CLI, a temp copy of a vault, the password on stdin)
  - `lock` then `unlock` on a 3-note vault exits 0. The files come back byte-identical and `.gitignore` lists `.stillcrypt/`.
  - A wrong password on `unlock` exits 2 and leaves no `.stillcrypt/`.
  - A `.stillcrypt/op.lock` holding a live pid (the test's own `process.pid`) makes `lock` exit 4.
  - A journal without `COMMITTED`, plus a staging file, makes `lock` recover first and then lock: exit 0, and no `.stillcrypt/` afterwards.
  - A note chmodded to `0o444` makes `lock` exit 3, naming the file, and nothing changes. There's no skip: the check reads the mode bits, so it holds as root and on Windows.
  - `passwd` with stdin `old\nnew\n` exits 0, and `unlock` with the new password works.
  - On a copy of the sample vault:
    - `unlock` then `lock` gives every originally locked file byte-identical;
    - `lock`, `unlock` and `lock` gives identical locked bytes;
    - the repo no longer tracks `sample-vault/.stillcrypt/`.

- [ ] **Step 2: Run them to see them fail**
  Run: `npx vitest run tests/tools tests/scripts`
  Expected: FAIL, because of an unknown command.

- [ ] **Step 3: Implement** the CLI, the generator change and `git rm`. Docs:
  - Design doc section 11:
    - config changes ride in the transaction, replacing `write-file-atomic` in the section 5 table;
    - read-only files are refused;
    - every op (plugin and CLI) adds `.stillcrypt/` to `.gitignore` (2026-12-28);
    - `passwd` keeps footers verbatim;
    - the journal records the fingerprint key's `kdf` and `check`.
  - README: add the commands to "Checking a vault from the command line", and update the roadmap row for M3.
  - Roadmap: M3 is done.

- [ ] **Step 4: Run everything**
  Run: `npm test && npm run lint && npm run typecheck && npm run build && npm run build:tools && reference/python/.venv/bin/python -m pytest -q reference/python`
  Expected: all pass.

- [ ] **Step 5: Commit** (message only): `M3b: lock, unlock, passwd and recover CLI; .stillcrypt/ kept out of Git`

## Final check

- `stillcrypt status sample-vault` exits 0, with the same counts as before M3b (Would encrypt 13, Encrypted 5).
- `git ls-files sample-vault/.stillcrypt` prints nothing.
