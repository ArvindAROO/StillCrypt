# Lock With a New Password Implementation Plan

**Status:** Done in commit 0594e25 (2026-12-28).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** While a vault is fully unlocked, lock accepts a password that doesn't match `check` once the caller confirms it, and starts over under a new salt and key; the CLI exposes this as `stillcrypt lock --new-password`.

**Architecture:** Core gets the rule, the CLI and (in M4) the panel only supply the confirmation. `openVault` takes an optional `confirmNewPassword` callback, called only when nothing on disk is encrypted and the password doesn't match `check`. Without it, or when it says no, lock refuses with a new error code, `NOT_CURRENT_PASSWORD`, so the CLI can explain the flag. The new kdf and check go into `stillcrypt.json` in the same transaction, as at first lock.

**Tech Stack:** TypeScript, vitest, the existing core ops and `tools/stillcrypt.ts`.

**Spec:** `docs/superpowers/specs/2026-12-26-stillcrypt-design.md`, sections 6 ("Locking with a new password"), 9, 11 and 13; roadmap section "M4 changes to M3 behaviour".

## Global Constraints

- New passwords: at least 12 characters, counted as NFC code points (`assertStrongPassword`).
- A new password gets a new salt (`newKdfParams()`), never the old one.
- Locked or mixed vaults never accept a new password at lock: a password that opens no locked file stays `WRONG_PASSWORD`.
- Error messages never contain passwords, keys or plaintext (ENC-8).
- Exit codes: `NOT_CURRENT_PASSWORD` exits 2, like the other password errors.
- ASCII only in code, comments and docs.

## Review Focus

1. A crash during a new-password lock: the journal must carry the new kdf and check, so recovery accepts the new password and refuses the old one.
2. A weak new password is refused before `confirmNewPassword` is asked, so nobody retypes a password that would be rejected.
3. `--new-password` on a vault with nothing to encrypt: lock returns before asking for a password, so the password is not changed; the CLI must say so, not print a plain "Locked 0 files."
4. `--new-password` with the right current password: an ordinary lock, the salt is kept.
5. Unlock and passwd never pass `confirmNewPassword`, so their behaviour is unchanged.

---

### Task 1: Core: accept a confirmed new password at lock

**Files:**
- Modify: `src/core/errors.ts` (add `'NOT_CURRENT_PASSWORD'`)
- Modify: `src/core/ops/open-vault.ts`
- Modify: `src/core/ops/lock.ts`
- Test: `tests/core/ops/lock.test.ts`

**Interfaces:**
- Produces:
  - `export type ConfirmNewPassword = (password: string) => Promise<boolean>;` in `open-vault.ts`. Resolves true when the person confirmed locking with this password as the new one (the panel: retyped it under the warning; the CLI: `--new-password`).
  - `openVault(store, config, scan, ask, confirmNewPassword?: ConfirmNewPassword): Promise<OpenedVault>`; `OpenedVault` gains `newPassword: boolean`.
  - `lockVault(ctx, ask, options?: { confirmNewPassword?: ConfirmNewPassword }): Promise<LockResult>`; `LockResult` gains `newPassword: boolean`.

- [ ] **Step 1: Write the failing tests** in `tests/core/ops/lock.test.ts`, each on a vault that was locked then unlocked with `PASSWORD`:
  - `refuses another password on an unlocked vault without a confirmation (Review Focus 3)`: the existing test, now expecting `{ code: 'NOT_CURRENT_PASSWORD' }` and an unchanged snapshot.
  - `refuses another password when the confirmation says no`: `confirmNewPassword` resolves false; `NOT_CURRENT_PASSWORD`, snapshot unchanged, the callback was called once with `OTHER`.
  - `locks with a confirmed new password under a new salt`: resolves true; result `newPassword: true`; every note locked; the config's salt differs from before and its check equals the check for `OTHER`; unlock with `OTHER` restores the notes; unlock with `PASSWORD` rejects `WRONG_PASSWORD`.
  - `refuses a short new password before asking for confirmation`: `OTHER` replaced by `'short'`; `WEAK_PASSWORD`, callback never called, snapshot unchanged.
  - `never asks for confirmation when the password is the current one`: callback never called, salt unchanged, `newPassword: false`.
  - `a mixed vault refuses another password as wrong, without asking`: lock with `PASSWORD`, add a plaintext note, lock with `OTHER` and a callback resolving true; `WRONG_PASSWORD`, callback never called.
  - `a crash after commit recovers with the new password, not the old one (Review Focus 1)`: lock with `memoryStore(..., { crashAt })`, crashing at the first mutation after `COMMITTED` is written (find its number with the store's mutation hook on a clean run, as the fault-injection test does); `recoverVault` with `OTHER` rolls forward; then unlock with `OTHER` succeeds.

- [ ] **Step 2: Run** `npx vitest run tests/core/ops/lock.test.ts`. Expected: the new tests fail (unknown option or wrong error code); the others pass.

- [ ] **Step 3: Implement.** In `openVault`, keep the existing order. Replace the final `config.check` mismatch throw with: if `scan.encrypted.length === 0`, `confirmNewPassword` is given, `assertStrongPassword(password)` passes and `await confirmNewPassword(password)` is true, derive again under `newKdfParams()` and return `{ keys, kdf, check, setup: false, newPassword: true }`; otherwise throw `NOT_CURRENT_PASSWORD` with the message "this isn't the vault's current password". `lockVault` passes `options?.confirmNewPassword` through and returns `newPassword`. `configOutdated` already stages the new kdf and check.

- [ ] **Step 4: Run** `npx vitest run tests/core` and `npm run typecheck`. Expected: all pass. Unlock, passwd and recover tests are untouched and still pass.

### Task 2: CLI: `stillcrypt lock --new-password`

**Files:**
- Modify: `tools/stillcrypt.ts`
- Modify: `README.md` (the CLI section near line 165)
- Test: `tests/tools/lock-cli.test.ts`

**Interfaces:**
- Consumes: `lockVault(ctx, ask, { confirmNewPassword })` and `LockResult.newPassword` from Task 1.

- [ ] **Step 1: Write the failing tests** in `tests/tools/lock-cli.test.ts`, each on a vault locked and unlocked with `PASSWORD` through the CLI:
  - `another password without --new-password exits 2, says how, and changes nothing`: stderr contains `--new-password`; the vault's files are byte-identical to before.
  - `--new-password locks under the new password`: `lock --new-password --password-stdin` with `OTHER` exits 0; stdout contains `New password set`; `unlock` with `PASSWORD` exits 2 and with `OTHER` exits 0.
  - `--new-password on a locked vault with a wrong password exits 2 and points to passwd`: stderr contains `stillcrypt passwd`.
  - `--new-password with nothing to encrypt says the password was not changed (Review Focus 3)`: an unlocked vault whose only files are out of scope; exit 0, stdout contains `password was not changed`.
  - `--new-password is only for lock`: `unlock --new-password` exits 1 with usage.
  - `first lock without stillcrypt.json says the defaults are used`: stderr contains `default settings`.

- [ ] **Step 2: Run** `npx vitest run tests/tools/lock-cli.test.ts`. Expected: the new tests fail.

- [ ] **Step 3: Implement.**
  - Add `'new-password': { type: 'boolean' }` to `parseArgs`, with `onlyFor(command === 'lock', '--new-password')`. Add `NOT_CURRENT_PASSWORD: 2` to `EXIT`.
  - `confirmNewPassword`: given only with the flag. With `--password-stdin` it resolves true (the flag is the confirmation; stdin reads one line, as at first setup). Typed, it asks "New StillCrypt password again" and throws `CliExit(2, 'the two passwords differ')` on a mismatch.
  - On `NOT_CURRENT_PASSWORD` without the flag, exit 2 with: "That isn't the vault's current password. To lock with it as a new password instead, run again with --new-password: every file is then encrypted under it, and other devices will need it."
  - On `WRONG_PASSWORD` with the flag, append: "A new password can only be set at lock while nothing is encrypted; use \"stillcrypt passwd\" to change it."
  - After a lock with `newPassword: true`, print "New password set: every file is encrypted under it, and other devices need it after they pull." With the flag and `encrypted === 0` and `newPassword: false`, print "Nothing to encrypt, so the password was not changed (use stillcrypt passwd)."
  - Before `lockVault`, if `<vault>/stillcrypt.json` doesn't exist, write to stderr: "No stillcrypt.json: this lock uses the default settings (encrypt every note, links on, tags and attachments off)."
  - Update the usage lines and the header comment, and add one sentence on `--new-password` to the README's CLI section.

- [ ] **Step 4: Run** `npm test && npm run lint && npm run typecheck && npm run build && npm run build:tools`. Expected: exit 0. Then the ASCII checks from memory. Expected: no output.

- [ ] **Step 5: Manual check of the typed confirm** (not automatable, inquirer needs a TTY): `stillcrypt lock <tmp vault> --new-password`, typing two different passwords, exits 2 with "the two passwords differ" and changes nothing.

- [ ] **Step 6: Hand over a commit message** to the maintainer; do not commit.
