# Pre-release fixes Implementation Plan

**Status:** Done in commit fd6bf8e (2027-01-01); a Windows test fix followed in fb8e720 (2027-01-02).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix what the pre-release audit (2027-01-01) found: personal details in the repo, leaked test temp folders, Git-ignored folders being scanned and encrypted, tabs closed before the password is checked, loose panel state, loose types, the idle minutes field, and short names over long scopes.

**Architecture:** Git-ignored files are dropped by a FileStore wrapper in `src/node` that asks `git ls-files` once per walk, so core stays host-independent and every caller (panel, CLI) gets the same view. The password is checked by a new session step before the open-note guard. The panel's `busy` and `saving` become one `activity` field.

**Tech Stack:** TypeScript, Obsidian API, vitest, the user's `git` through simple-git.

**Spec:** `docs/superpowers/specs/2026-12-26-stillcrypt-design.md`

## Global Constraints

- ASCII only in code and docs; run the three checks in memory `ascii-only`.
- No usernames, home paths, device names or remarks naming who decided in any tracked file.
- Core (`src/core`) imports nothing from Obsidian, Node or Git.
- Per-file processing: nothing loads the whole vault into memory.
- Tests write only to temp folders and remove what they create; no remotes except bare repos in temp folders.
- User-facing text is blunt and contains no Git commands.
- No handling for 0.1% cases.

## Review Focus

1. A file that is tracked by Git but matches `.gitignore` must still be scanned and encrypted (Git still commits it).
2. A vault that is not a Git repository, or a machine without Git, scans everything as before.
3. A wrong or empty password never empties the open tabs; a right one still guards them before any file changes.
4. Nothing can start a second operation while the Discard preview is being read.
5. Startup recovery never leaves the panel stuck on "Recovering" when a read fails.

---

### Task 1: Scrub personal details and who-decided remarks

**Files:** every tracked file that the personal-details grep in memory `no-personal-info` flags.

- [ ] Reword remarks that name who decided something to "(decided <date>)" or drop them; hardware names to "an Apple Silicon Mac"; the dry-run path in the M5b plan to "a kept dry-run copy outside the repo".
- [ ] Run the grep again. Expected: only the allowed hits.

### Task 2: Test temp folders

**Files:** Create `tests/global-setup.ts`; Modify `vitest.config.ts`, `tests/helpers/git-sandbox.ts`, `wdio.conf.mts`.

- [ ] `tests/global-setup.ts`: makes one `stillcrypt-gitcfg-` folder with an empty file, passes its path to workers via `provide('gitConfig', file)`, and removes the folder in its teardown.
- [ ] `git-sandbox.ts`: `isolation.GIT_CONFIG_GLOBAL` comes from `inject('gitConfig')`; no folder is made at import.
- [ ] `wdio.conf.mts`: `onPrepare` records the `obsidian-launcher-config-*` folders in the temp folder; `onComplete` removes the ones that appeared during the run.
- [ ] Run `npm test`, then count `stillcrypt-gitcfg-*` in `$TMPDIR` before and after. Expected: same count, suite green.
- [ ] Remove the leftover `stillcrypt-gitcfg-*` and `obsidian-launcher-config-*` folders, one command each.

### Task 3: Git-ignored files are left alone

**Files:** Modify `src/core/ports.ts`, `src/node/git-runner.ts`, `src/plugin/main.ts`, `tools/stillcrypt.ts`, `tests/helpers/fake-git.ts`; Create `src/node/git-ignored.ts`; Test `tests/node/git-ignored.test.ts`, `tests/node/git-runner.test.ts`.

**Interfaces:**
- Produces: `GitRunner.ignored(): Promise<string[]>` - vault-relative paths Git ignores and doesn't track, folders with a trailing `/`; `[]` when Git is missing or the vault isn't in a repository; other failures throw Git's words. Runs `git ls-files --others --ignored --exclude-standard --directory -z` in the vault folder.
- Produces: `withGitIgnored(store: FileStore, git: Pick<GitRunner, 'ignored'>): FileStore` - the same store whose `walk` asks `ignored()` once, never enters a listed folder and leaves out listed files.

- [ ] Tests first (real git in temp folders): a `node_modules/` folder and a `*.log` file in `.gitignore` are not walked; a file tracked with `git add -f` inside an ignored folder still is; a vault folder that is a subfolder of the repository gets vault-relative paths; a folder that isn't a repository walks everything; `scanVault` over the wrapped store doesn't list the ignored files.
- [ ] Implement; wire it into `main.ts` (`withGitIgnored(nodeFileStore(root), git)`) and into each CLI command.
- [ ] Spec section on scope, README "What gets encrypted": files Git ignores (untracked, matched by `.gitignore`, `.git/info/exclude` or the global excludes file) are never read or encrypted; a file locked before it became ignored stays locked until it is no longer ignored.

### Task 4: Attachments count

**Files:** Modify `src/core/state.ts`, `src/plugin/status.ts`, `src/plugin/panel-view.ts`; Test `tests/core/state.test.ts`, `tests/plugin/status.test.ts`.

- [ ] `ScanResult.attachmentsOff: number` - in-scope plaintext non-Markdown files up to MAX_ENCRYPT_BYTES that a lock would encrypt only if attachments were on (0 when they are on). `VaultStatus.attachmentsOff` copies it.
- [ ] Panel (after the mockup is approved): under the toggle, while unlocked, attachments off and the count above 0: "Turning this on encrypts N more files." The patterns hint gains "Files Git ignores are left alone."

### Task 5: Password checked before open notes close

**Files:** Modify `src/plugin/session.ts`, `src/plugin/panel-view.ts`; Test `tests/plugin/session.test.ts`.

**Interfaces:**
- Produces: `VaultSession.check(state: PanelState, form: FormInput): Promise<CheckOutcome>` where `CheckOutcome = { kind: 'go'; key: HeldKey | null } | { kind: 'confirm-new-password' } | { kind: 'error'; message: string }`. Read-only, one at a time with other operations.
- Changes: `main(state, form, onProgress, checked?: HeldKey | null)` uses `checked` as the held key when given.

- [ ] Tests first: empty password with no key -> error "Enter a password.", nothing read; setup with a missing or different confirmation -> error, no key derived; a wrong password on a locked vault -> error "Wrong password. Nothing was changed."; the right one -> `go` with a key that `main` then uses (no second derivation); an unlocked vault and a password that isn't the current one -> `confirm-new-password`, then with the confirmation typed -> `go` with key null; a journal waiting -> `go` with key null (recovery needs the guard).
- [ ] Panel `runMain`: busy label "Checking the password..." with no footnote; only on `go` save and empty the tabs and run `main`. The footnote about open notes shows only while the guard is active.

### Task 6: One panel activity field

**Files:** Modify `src/plugin/panel-view.ts`, `src/plugin/main.ts`.

- [ ] `activity: null | { kind: 'saving' } | { kind: 'reading' } | ({ kind: 'running' } & Busy)` replaces `busy` and `saving`; `blocked` is `activity !== null || session.busy`.
- [ ] Discard sets `{ kind: 'reading' }` before its preview and clears it before the confirmation opens; the check after the confirmation stays.
- [ ] `recoverAtStartup`: everything after `recovery = 'running'` is inside the `try`, and a throw ends in `applyRecovery({ kind: 'error', ... })`.

### Task 7: Types

- [ ] `staticCard` id: `'vault-locked' | 'passwd-warn'`. `IdleCheck.recovery`: the plugin's recovery type, exported from `main.ts`'s neighbour `session.ts` as `RecoveryState`.

### Task 8: Idle minutes field (after the mockup is approved)

- [ ] `type: 'text'`, `inputmode: 'numeric'` (no maxlength, so an over-long paste gets the range message); an `input` handler strips non-digits; on `change` a value outside 1 to 1440 is put back and "Idle time is 1 to 1440 minutes. Kept N." shows in red under it; a good value clears it.

### Task 9: Names

- [ ] Rename one-letter names whose scope is longer than a few lines: the fieldsets (`f`), `a = analyse`, `v = openVault`, the parser objects (`o`, `k`, `b`, `e`), the `cat-file` reader (`w`, `n`, `k`). Loop counters and short lambdas stay.

### Final

- [ ] `npm test`, typecheck, lint, `npm run build`, `npm run build:tools`, `npm run test:e2e`, the ASCII checks, the personal-details grep.
- [ ] One Opus reviewer over the whole change; one fix pass; dry run in the sample vault; commit message.
