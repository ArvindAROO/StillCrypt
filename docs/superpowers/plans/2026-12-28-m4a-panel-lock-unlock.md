# StillCrypt M4a: the side panel, lock and unlock in Obsidian, implementation plan

**Status:** Done in commit 06c02a1 (2026-12-29). Later: the modified-time probe led to the decision not to restore modified times (2026-12-29, design section 13, M4b decisions).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** M4a makes StillCrypt usable inside Obsidian. It adds:
- a side panel that locks, unlocks, sets the first password and locks with a new password;
- the notices from the mockup, including a missing or broken `stillcrypt.json`;
- recovery at startup, before the panel accepts anything;
- the open-note guard, and cancelling when a note is edited mid-operation;
- progress weighted by bytes;
- end-to-end tests in real Obsidian.

It starts with the fixes from the review of `lock --new-password`, and ends with the modified-time probe, whose result goes to the maintainer.

**Architecture:**
- **Core** changes are small: structured paths on errors, recovery refusing to skip `stillcrypt.json`, `setup` in the lock result, byte-level progress events, and a parser for a conflicted `stillcrypt.json`.
- **`src/plugin/`** splits in two:
  - **Logic, with no `obsidian` import**, so vitest runs it against the memory store: `status.ts`, `notices.ts`, `plugin-data.ts`, `progress.ts`, `messages.ts`, `session.ts`.
  - **Obsidian glue**, tested end to end: `main.ts` (lifecycle), `panel-view.ts` (the `ItemView`), `note-guard.ts`.
- The plugin reads and writes through the M3 Node file store (`nodeFileStore(basePath)`) and `nodeHost()`, as the roadmap's "M4 split" records.
- The DOM is built with Obsidian's helpers (`createEl`, `createDiv`, `setIcon`); styles live in `styles.css` and use Obsidian's CSS variables. No UI framework.

**Tech Stack:** TypeScript (strict), vitest, the Obsidian API (types only). Dev only: WebdriverIO 10.2.0 with `wdio-obsidian-service` 3.5.0, mocha. No new runtime dependency.

**Spec:** `docs/superpowers/specs/2026-12-26-stillcrypt-design.md` sections 6, 9, 10, 11 and 13 (panel, notices, new password at lock, missing and broken config, progress, too-large files) and 16 (end-to-end tests, and the safeguards for their tooling). Roadmap: "M4 split", "M4 checks to verify explicitly" and "M4 changes to M3 behaviour". UI reference: `docs/superpowers/mockups/2026-12-28-m4-side-panel.html` (approved; its "This vault", "This device" and "Change password" sections are M4b).

## Global Constraints

- **Imports.**
  - `src/core/**`: no `obsidian`, no `node:*` (lint-enforced).
  - `src/plugin/{status,notices,plugin-data,progress,messages,session}.ts`: no `obsidian` import, so vitest can load them.
  - Nothing under `src/` imports `webdriverio`, `@wdio/*`, `wdio-obsidian-*`, `obsidian-launcher` or `mocha` (a test enforces it).
- **Dependencies.** No new runtime dependency. New dev dependencies are pinned to exact versions (no `^`): `@wdio/cli`, `@wdio/local-runner`, `@wdio/mocha-framework`, `@wdio/globals` at `10.2.0`; `wdio-obsidian-service` and `wdio-obsidian-reporter` at `3.5.0`; `mocha` `12.0.3`; `@types/mocha` `10.0.10`. The Android peers (`appium`, `appium-uiautomator2-driver`) are optional and not installed.
- **The e2e tooling is untrusted** (design section 16): the Obsidian versions come from `tests/e2e/obsidian-versions.json` in this repo (service option `versionsUrl`), every download link in it starts with `https://github.com/obsidianmd/obsidian-releases/releases/download/`, the CI job has `permissions: contents: read`, no secrets and no `OBSIDIAN_EMAIL`/`OBSIDIAN_PASSWORD`, and CI checks after the build that `main.js` doesn't contain `wdio` or `obsidian-launcher`. Also (decided 2026-12-28):
  - **Exact pins.** Every e2e dev dependency is an exact version, with no `^` or `~`, in `package.json`; the lockfile pins everything they pull in by hash.
  - **No install scripts.** `.npmrc` gets `ignore-scripts=true`, so `npm install` and `npm ci` never run a package's install step, locally or in CI.
  - **Updates.** A version is taken only once it has been published for at least 14 days, and after reading what changed (the README says so).
  - **Downloads are checked.** The Obsidian and ChromeDriver files are fetched in a step of their own and checked against SHA-256 hashes committed in `tests/e2e/downloads.sha256` before any test runs. The first hashes are recorded on first download (trust on first use), so any later change is caught.
- **Memory.** Every file is its own event (design section 5). The status scan keeps paths and sizes only.
- **Passwords.** They are never stored, logged, put in plugin data or in an error message (ENC-8). Both fields are cleared after every attempt, except when the outcome is "confirm the new password": then the typed password stays and the confirm field appears. Typing in the password field drops a pending confirmation.
- **Copy.** Sentence case, ASCII only (three dots, not an ellipsis character), and the exact strings given in this plan where it gives them; elsewhere the mockup's wording. Counts say "file"/"files" (attachments can be in scope), with "1 file" and "N files".
- **Styles.** In `styles.css`, with Obsidian's variables (`--text-muted`, `--background-modifier-border`, `--interactive-accent`, `--text-error`, `--text-warning`, `--text-success`). No inline styles (the `obsidianmd` lint rules forbid them). CSS classes start with `stillcrypt-`.
- **Desktop only.** If `app.vault.adapter` isn't a `FileSystemAdapter`, the panel says "StillCrypt needs the desktop app." and does nothing else.
- **Commits.** Work on `main`. The maintainer commits; each task's commit step gives the message only. Never commit `logs_*.zip`.

## Review Focus

1. **The guard's own save must not cancel the lock it guards.** A note typed into a moment before Lock is saved by the guard, and that save's `modify` event, or a late echo of it from the file watcher, must not abort the operation. Test: e2e "typing in an open note and locking at once keeps the typing" (Task 6).
2. **A typo can't become the new password through the panel.** A confirm that differs gives "The two passwords differ." and changes nothing, and editing the password after the warning drops the pending confirmation. Test: session tests in Task 4 and the e2e new-password spec in Task 6.
3. **Obsidian quits in the middle of a lock.** At the next start, recovery finishes before the panel accepts input, and every note is wholly locked. Test: e2e "recovery at startup" (Task 6).
4. **A file written during the swap.** For example, a note opened and saved while files are being replaced. The panel's state comes from a fresh scan after every operation, never from the outcome, so it shows Mixed rather than Locked. Test: session test in Task 4.
5. **One huge file among many small ones.** The bar moves in proportion to the work and never sits near 99%. Test: progress test in Task 2.

---

### Task 1: Fixes from the review of `lock --new-password`

**Files:**
- Modify: `src/core/errors.ts`, `src/core/txn/engine.ts`, `src/core/txn/recover.ts`, `src/core/ops/lock.ts`, `src/core/ops/open-vault.ts`, `tools/stillcrypt.ts`, `README.md`
- Test: `tests/core/ops/lock.test.ts`, `tests/core/txn/engine.test.ts`, `tests/tools/lock-cli.test.ts`

**Interfaces:**
- Produces: `new StillCryptError(code, message, paths?: readonly string[])` with `readonly paths: readonly string[]` (default `[]`). `CHANGED`, `READ_ONLY` and every `RECOVERY_CONFLICT` set it to the paths their message names.
- Produces: `LockResult.setup: boolean`, true when this lock set the vault's first password.

- [ ] **Step 1: Write the failing tests**
  - `lock.test.ts`, in "a new password at lock": "recovery never skips a changed stillcrypt.json after a crashed new-password lock". Crash at the first mutation after `COMMITTED` (as the existing crash test does), `restart()`, `put('stillcrypt.json', <its old bytes>)` so its mtime moves, then:
    - `recoverVault(store, host, { skipConflicts: true })` rejects with `code: 'RECOVERY_CONFLICT'`, `paths: ['stillcrypt.json']`, and a message matching `/stillcrypt\.json/`; the journal still exists.
    - `recoverVault(store, host, { askPassword: () => Promise.resolve(OTHER) })` (the new password) resolves `kind: 'rolled-forward'`, and `unlockVault` with `OTHER` then succeeds.
  - `lock.test.ts`: the first lock returns `setup: true`; a second lock, and a new-password lock, return `setup: false`. Update the existing `toEqual` results with `setup`.
  - `engine.test.ts`: the existing "a note edited mid-operation" test also expects `paths` to equal the edited path; the existing conflict test expects `paths: ['b.md']`.
  - `engine.test.ts`: with the wrong password, recovery's message matches `/after a lock with a new password, the new one/`.
  - `lock-cli.test.ts`: `lock --new-password --password-stdin` on a vault with no `stillcrypt.json` and nothing in scope exits 0 and prints `Password set; nothing to encrypt yet.`, and not "was not changed".

- [ ] **Step 2: Run them to see them fail**
  Run: `npx vitest run tests/core/ops/lock.test.ts tests/core/txn/engine.test.ts tests/tools/lock-cli.test.ts`
  Expected: FAIL. Recovery skips the config, `paths` and `setup` are undefined, and the CLI prints the old line.

- [ ] **Step 3: Implement**
  - `recover.ts`: after `rollForward`, if the conflicts include `CONFIG_PATH`, throw `RECOVERY_CONFLICT` whatever `skipConflicts` says, with the message "stillcrypt.json changed since the unfinished operation began, and skipping it would leave the settings and password disagreeing with the files. Put back the version from before and run recovery again, giving the password if asked." Leave the journal in place, as the passwd branch does.
  - Add ", or after a lock with a new password, the new one" inside the wrong-password message's parenthesis.
  - `open-vault.ts`: make the condition explicit: `scan.encrypted.length === 0 && config.check && !bytesEqual(...)`.
  - `lock.ts`: return `setup: v.setup` (and `setup: false` on the early return).
  - CLI: when `r.setup && r.encrypted === 0`, print `Password set; nothing to encrypt yet.`; keep the "was not changed" line for `newPassword && !r.setup && r.encrypted === 0`. Change the `--skip-conflicts` hint to "(not after a password change, and never for stillcrypt.json)".
  - README: "it asks for it twice" becomes "typed, it asks for it twice; with `--password-stdin` the flag is the confirmation".

- [ ] **Step 4: Run everything**
  Run: `npm test && npm run lint && npm run typecheck`
  Expected: all pass.

- [ ] **Step 5: Commit** (message only): `Recovery never skips stillcrypt.json; review fixes for lock --new-password`

### Task 2: Progress by bytes

**Files:**
- Modify: `src/core/txn/engine.ts`, `src/core/txn/recover.ts`
- Create: `src/plugin/progress.ts`
- Test: `tests/core/txn/engine.test.ts`, `tests/plugin/progress.test.ts`

**Interfaces:**
- Produces in `engine.ts`:
  ```ts
  export interface ProgressEvent {
    phase: 'stage' | 'verify' | 'swap';
    /** Files finished in this phase. */
    done: number;
    total: number;
    /** The file about to be worked on; '' on the closing event of a phase. */
    path: string;
    /** That file's size as planned (the original's; 0 for a file being created). */
    bytes: number;
    /** Planned bytes of the files finished in this phase. */
    bytesDone: number;
    /** Planned bytes of every change. */
    bytesTotal: number;
  }
  // TxnOptions.onProgress becomes (e: ProgressEvent) => void, and RecoverOptions gains the same onProgress.
  ```
  Each phase emits one event before each file (`done` = files finished so far) and one closing event (`done === total`, `path: ''`, `bytes: 0`). `rollForward` takes sizes from `entry.before?.size ?? 0`.
- Produces in `progress.ts`:
  ```ts
  export const PER_FILE_COST = 256 * 1024;
  /** 0..1. Stage and verify weigh each file's bytes plus PER_FILE_COST; swap weighs PER_FILE_COST per file. */
  export function progressFraction(e: ProgressEvent): number;
  export function describeProgress(op: 'lock' | 'unlock' | 'recover', e: ProgressEvent): { phase: string; count: string; file: string };
  ```
  `phase`: stage is "Encrypting" for lock and "Decrypting" for unlock, verify is "Checking", swap is "Replacing". `count` is `file ${done + 1} of ${total}` while `path` isn't empty, else ''. `file` is the path, plus ` (95 MB)` (decimal MB, rounded) when `bytes >= 1_000_000`.
- Ruling to ledger: a rename costs no bytes, so swap is weighted by the per-file cost only.

- [ ] **Step 1: Write the failing tests**
  - Engine: two changes of 10 and 30 bytes give, for stage, exactly `[{done:0,path:'a.md',bytes:10,bytesDone:0}, {done:1,path:'b.md',bytes:30,bytesDone:10}, {done:2,path:'',bytes:0,bytesDone:40}]` (each with `phase:'stage', total:2, bytesTotal:40`), then the same shape for verify and swap.
  - Progress, "1000 files of 1 KB with a 95 MB file in the middle":
    - over the whole event sequence of the three phases, the fraction never decreases, starts at 0 and ends at exactly 1;
    - the step across the big file, in stage, is between 0.05 and 0.15 of the bar;
    - no small file's step is over 0.001.
  - `describeProgress('lock', {phase:'stage', done:500, total:1001, path:'big.pdf', bytes:95e6, ...})` gives `{ phase: 'Encrypting', count: 'file 501 of 1001', file: 'big.pdf (95 MB)' }`.

- [ ] **Step 2: Run them to see them fail**
  Run: `npx vitest run tests/core/txn/engine.test.ts tests/plugin/progress.test.ts`
  Expected: FAIL. The events have the old shape and `progress.ts` doesn't exist.

- [ ] **Step 3: Implement** both, and update the existing engine tests that assert the old `(phase, done, total)` calls.

- [ ] **Step 4: Run everything**
  Run: `npm test && npm run lint && npm run typecheck`
  Expected: all pass.

- [ ] **Step 5: Commit** (message only): `Progress events carry bytes; the panel's weighted progress`

### Task 3: What the panel shows: status, notices, a conflicted config, plugin data

**Files:**
- Create: `src/core/config/conflict.ts`, `src/plugin/status.ts`, `src/plugin/notices.ts`, `src/plugin/plugin-data.ts`
- Test: `tests/core/config/conflict.test.ts`, `tests/plugin/status.test.ts`, `tests/plugin/notices.test.ts`, `tests/plugin/plugin-data.test.ts`

**Interfaces:**
- Produces in `conflict.ts`:
  ```ts
  /** The two sides of a file with Git conflict markers (<<<<<<<, an optional ||||||| base, =======, >>>>>>>); null if it has none. */
  export function splitConflict(text: string): { ours: string; theirs: string } | null;
  export type ConfigField = 'password' | 'scope' | 'attachments' | 'links' | 'tags';
  /** 'password' when kdf or check differ. */
  export function configDifferences(a: VaultConfig, b: VaultConfig): ConfigField[];
  ```
- Produces in `status.ts`:
  ```ts
  export type PanelState = 'setup' | 'unlocked' | 'locked' | 'mixed' | 'recovering' | 'broken-config';
  export type BrokenConfig = { conflict: true; differences: ConfigField[] | null /* null: a side doesn't parse */ } | { conflict: false; reason: string };
  export interface VaultStatus {
    state: PanelState;
    plaintext: number;   // scan.toEncrypt.length
    encrypted: number;
    tooLarge: Array<{ path: string; size: number }>;
    configPresent: boolean;
    /** The config's salt (base64) when it has one. */
    salt: string | null;
    footerOff: boolean;  // links and tags both off
    brokenConfig: BrokenConfig | null;
    problems: string[];  // describeProblem() of each scan problem
  }
  /** Read-only: no op lock, writes nothing. */
  export function readStatus(store: FileStore): Promise<VaultStatus>;
  ```
  `setup` is a scan state of `unlocked` with `needsSetup(config, scan)`. `BAD_CONFIG` from `readConfig` gives `broken-config`, with `splitConflict` and `configDifferences` applied to the file's text.
- Produces in `plugin-data.ts`:
  ```ts
  export interface PluginData { version: 1; configSalt: string | null }
  /** Whatever loadData() returned; anything unexpected gives the default. */
  export function parsePluginData(raw: unknown): PluginData;
  /** The data to save after a status read, or null when nothing changed. */
  export function rememberConfig(data: PluginData, status: VaultStatus): PluginData | null;
  ```
- Produces in `notices.ts`:
  ```ts
  export type NoticeId = 'recovering' | 'conflict' | 'broken-config' | 'problems' | 'new-password' | 'no-config' | 'unlocked' | 'mixed' | 'too-large' | 'no-footer';
  export interface Notice { id: NoticeId; tone: 'info' | 'warn' | 'err'; title: string; body: string[]; list: string[]; closable: boolean }
  export interface NoticeContext {
    status: VaultStatus;
    rememberedSalt: string | null;
    recovery: null | 'running' | { conflicts: string[] };
    pendingNewPassword: boolean;
  }
  /** In display order, which is the NoticeId order above. */
  export function noticesFor(c: NoticeContext): Notice[];
  /** Closed cards stay closed until the panel state changes (or Obsidian restarts); unclosable ones always show. */
  export class Dismissals { close(id: NoticeId): void; visible(notices: Notice[], state: PanelState): Notice[] }
  ```
- Notices, when they show, and their copy (`N` and `M` are counts; mockup wording elsewhere):

| id | tone, closable | Shows when | Title |
|---|---|---|---|
| recovering | info, no | `recovery === 'running'` | Finishing an interrupted operation |
| conflict | err, no | recovery has conflicts; `list` = the paths | Recovery needs you |
| broken-config | err, no | `brokenConfig` | "stillcrypt.json has a merge conflict" or "stillcrypt.json is damaged" (design section 13 copy; the body names the differences: "the password", "the scope rules", "attachments", "links", "tags") |
| problems | err, no | `problems.length > 0`; `list` = problems | The vault has problems, so nothing will change |
| new-password | warn, no | `pendingNewPassword` | This isn't the vault's current password. (body: design section 13) |
| no-config | warn, yes | `!configPresent` and state isn't recovering or broken | "stillcrypt.json was deleted" when `rememberedSalt`, else "stillcrypt.json is missing" |
| unlocked | warn, yes | state `unlocked` and `configPresent` | The vault is unlocked |
| mixed | info, yes | state `mixed` | N files are not encrypted yet |
| too-large | warn, yes | `tooLarge.length > 0`; `list` = "path (412 MiB)" | N files can't be encrypted |

  `no-footer` is info, closable, shown when `footerOff`, titled "Links and tags are off". The `no-config` body is the mockup's while unlocked or in setup. While locked or mixed it is: "Locked files keep their password, but this lock uses the default settings (encrypt every note, links on, tags and attachments off). If it was deleted by mistake, put it back before locking." Ledger that as a ruling: the mockup's "and a new password" is untrue there, because the salt comes from the headers.

- [ ] **Step 1: Write the failing tests**
  - Conflict:
    - a config with markers around the `scope` line splits into two configs that `parseConfig` accepts;
    - a diff3-style file (`|||||||` base) drops the base;
    - text without markers gives null;
    - two configs with different salts give `['password']`; different patterns and tags give `['scope', 'tags']`.
  - Status, with the memory store:
    - an empty-config vault with notes gives `setup`;
    - after `lockVault`, `locked` with `encrypted` equal to the note count;
    - a plaintext note added while locked gives `mixed`;
    - a conflicted `stillcrypt.json` gives `broken-config` with `differences: ['scope']`;
    - `{"version": 2}` gives `broken-config` with `conflict: false`;
    - a journal gives `recovering`;
    - `readStatus` performs no mutation (`store.mutations` unchanged).
  - Plugin data:
    - `parsePluginData(undefined)` and `parsePluginData({ configSalt: 5 })` give the default;
    - `rememberConfig` returns the new salt once, then null.
  - Notices:
    - each row of the table shows in its condition and not otherwise;
    - "was deleted" versus "is missing";
    - the locked-state `no-config` body;
    - order follows `NoticeId`;
    - `Dismissals` hides a closed card, shows it again after the state changes, and never hides `new-password`.

- [ ] **Step 2: Run them to see them fail**
  Run: `npx vitest run tests/core/config/conflict.test.ts tests/plugin`
  Expected: FAIL, because the modules don't exist.

- [ ] **Step 3: Implement** the four modules.

- [ ] **Step 4: Run everything**
  Run: `npm test && npm run lint && npm run typecheck`
  Expected: all pass.

- [ ] **Step 5: Commit** (message only): `Panel status, notices, conflicted stillcrypt.json and plugin data`

### Task 4: The session: lock, unlock, first setup, a new password, recovery, cancel

**Files:**
- Create: `src/plugin/session.ts`, `src/plugin/messages.ts`
- Test: `tests/plugin/session.test.ts`, `tests/plugin/messages.test.ts`

**Interfaces:**
- Consumes: `lockVault`, `unlockVault`, `recoverVault`, `ProgressEvent` (Task 2), `readStatus` and `PanelState` (Task 3), `StillCryptError.paths` (Task 1).
- Produces:
  ```ts
  export interface FormInput { password: string; confirm: string }
  export type OpName = 'lock' | 'unlock' | 'recover';
  export type MainOutcome =
    | { kind: 'locked'; encrypted: number; newPassword: boolean; tooLarge: string[] }
    | { kind: 'unlocked'; decrypted: number; renamed: number; footerReports: string[] }
    | { kind: 'confirm-new-password' }
    | { kind: 'recovery-conflict'; paths: string[] }
    | { kind: 'error'; message: string };
  export type RecoveryOutcome =
    | { kind: 'nothing' | 'rolled-back' }
    | { kind: 'rolled-forward'; skipped: string[] }
    | { kind: 'conflict'; paths: string[] }
    | { kind: 'error'; message: string };
  export class VaultSession {
    constructor(store: FileStore, host: Host);
    readonly busy: boolean;
    readonly pendingNewPassword: boolean;
    /** The password field changed: drop a pending confirmation. */
    passwordEdited(): void;
    /** Lock when state is setup/unlocked/mixed, unlock when locked. Runs recovery (no password) first, as the CLI does. */
    main(state: PanelState, form: FormInput, onProgress: (op: OpName, e: ProgressEvent) => void): Promise<MainOutcome>;
    recoverAtStartup(onProgress?: (op: OpName, e: ProgressEvent) => void): Promise<RecoveryOutcome>;
    resolveRecovery(choice: { password: string } | 'skip'): Promise<RecoveryOutcome>;
    /** Aborts a running operation; ignored when idle. A cancel after COMMITTED has no effect (the engine finishes). */
    cancel(reason: 'user' | 'edited'): void;
  }
  // messages.ts
  export function describeError(e: unknown, cancelReason: 'user' | 'edited' | null): string;
  ```
- The new-password flow, with no promise left waiting on the UI:
  - First click: `confirmNewPassword` resolves false, so core throws `NOT_CURRENT_PASSWORD`. Set `pendingNewPassword` and return `confirm-new-password`.
  - Next click, while pending: `confirmNewPassword(p)` resolves `p === form.confirm`. If they differ it throws a local error that maps to "The two passwords differ."; nothing changes.
- First setup: `ask(true)` throws "The two passwords differ." unless `form.confirm === form.password`, and "Type the password again to confirm." when `confirm` is ''. Core then checks the length.
- `describeError` copy:

| Code | Message |
|---|---|
| WRONG_PASSWORD | Wrong password. Nothing was changed. |
| WEAK_PASSWORD | At least 12 characters. (setup), or "Not the current password, and too short for a new one (at least 12 characters)." when core's message says it isn't the current one |
| CANCELLED, user | Cancelled. Nothing was changed. |
| CANCELLED, edited | A note was edited, so this was cancelled. Nothing was changed; try again. |
| CHANGED | These files changed while StillCrypt was working, so nothing was changed; try again: + paths |
| BUSY | Another StillCrypt operation is running, perhaps from the command line. Try again when it finishes. |
| READ_ONLY | These files are read-only, so nothing was changed: + paths |
| anything else from core | its message, first letter capitalised, ending with a period |
| not a StillCryptError | "Something unexpected went wrong: " + message. Also `console.error`. |

- [ ] **Step 1: Write the failing tests** (memory store, real core; `PASSWORD` and `OTHER` from `tests/helpers/ops.ts`)
  - Setup:
    - with `confirm` equal to the password: `locked`, and `readStatus` then says `locked`;
    - with `confirm` differing: "The two passwords differ.", and the store is unchanged (snapshot);
    - with an 11-character password typed twice: "At least 12 characters.".
  - Unlock with the right password gives `unlocked`; with the wrong one, "Wrong password. Nothing was changed.".
  - New password, after a lock and an unlock:
    - `OTHER` gives `confirm-new-password` and nothing changes;
    - the next `main` with `confirm: 'typo'` gives "The two passwords differ." and nothing changes;
    - with `confirm: OTHER`, `locked` with `newPassword: true`, and unlock with `PASSWORD` then fails;
    - `passwordEdited()` between the two clicks clears `pendingNewPassword`, so the second click returns `confirm-new-password` again.
  - Cancel: `cancel('edited')` from the first stage event gives the "A note was edited" message, and the store is unchanged.
  - Review Focus 4: during a lock, a `beforeMutation` hook puts a new plaintext note after `COMMITTED`. `main` returns `locked`, and `readStatus` says `mixed`.
  - Recovery:
    - after a crashed lock (crash after `COMMITTED`, `restart()`), `recoverAtStartup()` gives `rolled-forward`;
    - with an original edited, it gives `conflict` with that path;
    - `resolveRecovery('skip')` gives `rolled-forward` with `skipped`;
    - `resolveRecovery({ password: 'wrong password!!' })` gives an `error` with the wrong-password copy.
  - A second `main` while one runs returns an `error` and doesn't start.
  - `describeError`: one test per table row.

- [ ] **Step 2: Run them to see them fail**
  Run: `npx vitest run tests/plugin/session.test.ts tests/plugin/messages.test.ts`
  Expected: FAIL, because the modules don't exist.

- [ ] **Step 3: Implement** both. The session passes `{ store, host, signal, onProgress }` to core as the `OpContext`.

- [ ] **Step 4: Run everything**
  Run: `npm test && npm run lint && npm run typecheck`
  Expected: all pass.

- [ ] **Step 5: Commit** (message only): `Plugin session: lock, unlock, setup, new password, recovery and cancel`

### Task 5: End-to-end harness in real Obsidian, boxed in

**Files:**
- Modify: `package.json`, `package-lock.json`, `.github/workflows/test.yml`, `eslint.config.mts` and `tsconfig.json` (so they cover or explicitly skip `wdio.conf.mts`)
- Create: `wdio.conf.mts`, `tests/e2e/obsidian-versions.json`, `tests/e2e/vaults/basic/` (`Alice.md`, `Project X.md` linking `[[Alice]]` and `[[Daily/2026-12-26]]` with `#project`, `Daily/2026-12-26.md`), `tests/e2e/specs/smoke.e2e.ts`
- Test: `tests/repo/e2e-boundary.test.ts`

**Interfaces:**
- Produces: `npm run test:e2e` (`wdio run ./wdio.conf.mts`). The config:
  - `services: [['obsidian', { versionsUrl: pathToFileURL('tests/e2e/obsidian-versions.json').href }]]`, `reporters: ['obsidian']`, `framework: 'mocha'`;
  - `specs: ['./tests/e2e/specs/**/*.e2e.ts']`, `cacheDir: path.resolve('.obsidian-cache')`, `injectGlobals: false`, `maxInstances: Number(process.env.WDIO_MAX_INSTANCES || 2)`, `mochaOpts: { ui: 'bdd', timeout: 60000 }`;
  - two capabilities, each `browserName: 'obsidian'` with `'wdio:obsidianOptions': { appVersion, installerVersion: 'earliest', plugins: ['.'], vault: 'tests/e2e/vaults/basic' }`: one at `manifest.json`'s `minAppVersion` (1.13.0), one at the newest release in the pinned file;
  - no `parseObsidianVersions` and no beta lookups, so it makes no live version queries.
- `obsidian-versions.json`: the author's file cut down to those two app versions and the installers they need. Keep its schema (`metadata`, `versions`) so the service reads it. If 1.13.0 isn't a desktop release, use the earliest 1.13.x and ledger it.
- Specs import `browser` from `@wdio/globals` and `obsidianPage` from `wdio-obsidian-service`. They are named `*.e2e.ts`, so vitest (`tests/**/*.test.ts`) never picks them up.

- [ ] **Step 1: Write the failing tests**
  - `e2e-boundary.test.ts` (vitest):
    - no file under `src/` imports `webdriverio`, `@wdio/`, `wdio-obsidian`, `obsidian-launcher` or `mocha`;
    - every URL in `tests/e2e/obsidian-versions.json` under `downloads` or `installers` starts with `https://github.com/obsidianmd/obsidian-releases/releases/download/`;
    - every `devDependencies` entry for those packages in `package.json` is an exact version (`/^\d+\.\d+\.\d+$/`);
    - `.npmrc` contains `ignore-scripts=true`;
    - every line of `tests/e2e/downloads.sha256` is `<64 hex>  <path under .obsidian-cache/>`.
  - `smoke.e2e.ts`: after `browser.reloadObsidian({ vault: 'tests/e2e/vaults/basic' })`, `browser.executeObsidian(({ app }) => Boolean(app.plugins.plugins['stillcrypt']))` is true.

- [ ] **Step 2: Run them to see them fail**
  Run: `npx vitest run tests/repo/e2e-boundary.test.ts`
  Expected: FAIL, because the versions file doesn't exist.

- [ ] **Step 3: Implement**
  - Before installing, confirm that none of the top-level packages has an install script (`npm view <pkg> scripts`), and that each pinned version is at least 14 days old (`npm view <pkg> time`).
  - Add `ignore-scripts=true` to `.npmrc` first, then install with `npm install --save-exact --save-dev ...`.
  - List the transitive packages that have an install script (`npm query ':attr(scripts, [install])'`, or read the lockfile), and put that list in the final report. `classic-level` (the Level project's LevelDB binding, used by `obsidian-launcher`) is known to have one. Check that it loads its prebuilt binary without its install step on macOS arm64 and Linux x64. If it doesn't, stop and tell the maintainer; never turn install scripts back on silently.
  - Add `scripts/e2e-fetch.mjs`, run as `npm run e2e:fetch`. It downloads both Obsidian versions and the matching ChromeDriver into `.obsidian-cache/` through `obsidian-launcher`'s download API or CLI (check which), then checks every downloaded file against `tests/e2e/downloads.sha256`. A file with no recorded hash fails unless `--record` is passed; `--record` appends its hash and prints it. `test:e2e` is `node scripts/e2e-fetch.mjs && wdio run ./wdio.conf.mts`, not a `pre` script, because `ignore-scripts` also skips `pre` and `post` scripts.
  - `ignore-scripts` also skips the `version` lifecycle script that `npm version` uses to run `version-bump.mjs`. Say in the README's "Dependencies" note that a version bump is `npm version <x> --ignore-scripts=false`, and ledger it.
  - Record the hashes once on a Mac (macOS arm64) and once in CI (Linux x64; the job prints them for the maintainer to commit), and commit them.
  - README: a short "Dependencies" note with the 14-day rule and `ignore-scripts`.
  - Write the config, the versions file and the fixture vault.
  - CI: add a job `e2e` that runs only when started by hand (`workflow_dispatch`; decided 2026-12-29) (`runs-on: ubuntu-latest`, `needs: test`, `permissions: contents: read`, no `env` secrets). Steps:
    - checkout, setup-node 24 with the npm cache, `npm ci`, `npm run build`;
    - the `main.js` check `! grep -qE 'wdio|obsidian-launcher' main.js`;
    - `actions/cache@v4` on `.obsidian-cache`, keyed `obsidian-${{ hashFiles('tests/e2e/obsidian-versions.json') }}`;
    - the display: `sudo apt-get install -y -q xvfb herbstluftwm`, then `Xvfb :99 -screen 0 1280x1024x24 +extension GLX -noreset &` and `herbstluftwm &`, with `DISPLAY=:99`;
    - `npm run test:e2e` with `WDIO_MAX_INSTANCES: 2`.
  - Also add the `main.js` grep after `npm run build` in the existing `test` job.
  - List every network host named in the installed e2e packages' code (`grep -rhoE 'https?://[a-zA-Z0-9.-]+' node_modules/{wdio-obsidian-service,obsidian-launcher,webdriverio,@wdio}`, deduplicated), and put the list in the final report.

- [ ] **Step 4: Run them to see them pass**
  Run: `npm test && npm run lint && npm run typecheck && npm run build && npm run test:e2e`
  Expected: all pass. The first run downloads the two Obsidian versions into `.obsidian-cache/` (already git-ignored) and checks them against the hashes.
  Then run `git status --short`.
  Expected: no change from the e2e run itself. The fixture vault in `tests/e2e/vaults/` is untouched, because the service works on a copy.

- [ ] **Step 5: Commit** (message only): `End-to-end tests in real Obsidian, with pinned versions and boundaries`

### Task 6: The panel, the open-note guard and startup recovery in Obsidian

**Files:**
- Modify: `src/plugin/main.ts`
- Create: `src/plugin/panel-view.ts`, `src/plugin/note-guard.ts`, `styles.css`, `tests/e2e/specs/lock-unlock.e2e.ts`, `tests/e2e/specs/new-password.e2e.ts`, `tests/e2e/specs/guard.e2e.ts`, `tests/e2e/specs/recovery.e2e.ts`, `tests/e2e/specs/notices.e2e.ts`, `tests/e2e/helpers.ts`

**Interfaces:**
- Consumes: `VaultSession` (Task 4); `readStatus`, `noticesFor`, `Dismissals`, `parsePluginData`, `rememberConfig` (Task 3); `progressFraction`, `describeProgress` (Task 2).
- `main.ts`, lifecycle only:
  - registers the view type `stillcrypt-panel`, a ribbon icon (`lock`, "Open StillCrypt") and a command `open-panel` ("Open panel");
  - creates the session from `nodeFileStore(adapter.getBasePath())` and `nodeHost()`;
  - registers `vault.on('modify' | 'create' | 'delete' | 'rename')`, which calls `session.cancel('edited')` while busy and otherwise asks an open panel to refresh, debounced 2000 ms;
  - in `onLayoutReady`, runs `recoverAtStartup()` while the panel shows `recovering`, and opens the panel itself if recovery needs the user.
- `note-guard.ts`:
  ```ts
  /** Saves every open TextFileView, then empties every leaf showing a file, in place. The result restores each leaf's view state; a leaf closed meanwhile is skipped. */
  export function guardOpenFiles(app: App): Promise<() => Promise<void>>;
  ```
  Ruling to ledger: design section 11 step 2 says "close note tabs". Emptying them in place (`setViewState({ type: 'empty' })`) and restoring them keeps the user's layout, and closes the files all the same.
- `panel-view.ts`:
  - Each attempt runs `guard`, then `session.main`, then restore in `finally`, then a fresh `readStatus` and render. The panel never takes its state from the outcome.
  - While busy it shows the progress block (phase, count, current file, the bar from `progressFraction`), the mockup's footnote ("...cancels the lock", or "...cancels the unlock" for an unlock), and a Cancel button that calls `cancel('user')`.
  - A finished lock or unlock is announced with an Obsidian `Notice`, for example "Locked 18 files.".
- Labels:
  - state: setup "Not set up", unlocked "Unlocked", locked "Locked", mixed "Partly locked", recovering "Recovering", broken-config "stillcrypt.json needs fixing";
  - main button: "Set password and lock" (setup), "Lock with the new password" (pending), "Lock" (unlocked, mixed), "Unlock" (locked), "Check with password" (conflict), disabled when broken or recovering;
  - password label "New password" at setup, else "Password";
  - the info line (design section 13) only in `unlocked` with nothing pending;
  - the conflict card adds the button "Leave them as they are".
- Selectors the e2e specs use: `.stillcrypt-state`, `.stillcrypt-counts`, `.stillcrypt-card[data-notice="<id>"]`, `.stillcrypt-card-close`, `input.stillcrypt-password`, `input.stillcrypt-confirm`, `button.stillcrypt-main`, `.stillcrypt-error`, `.stillcrypt-progress`, `button.stillcrypt-cancel`, `button.stillcrypt-skip`.
- `tests/e2e/helpers.ts`: `openPanel()`, `typePassword(p, confirm?)`, `clickMain()`, `waitForState(label)`, `readVaultFile(path)` (Node `fs` on `obsidianPage.getVaultPath()`).

- [ ] **Step 1: Write the failing e2e specs**
  - `lock-unlock`:
    - setup with the password typed twice: the state reads "Locked", every note on disk starts with "```stillcrypt-v1", and `stillcrypt.json` exists;
    - unlock: every note is byte-identical to the fixture;
    - while locked, the graph's links are equal to the unlocked ones (`app.metadataCache.resolvedLinks` compared before and after; LNK-3);
    - a rename while locked (`app.fileManager.renameFile` on `Alice.md`) is in `Project X.md` after unlock (LNK-5);
    - a wrong password while locked shows "Wrong password. Nothing was changed." and the files are unchanged.
  - `new-password`:
    - after setup and unlock, a different password shows the `new-password` card and the confirm field;
    - a different confirm shows "The two passwords differ." and changes nothing;
    - typing in the password field hides the card;
    - the matching confirm locks;
    - unlocking with the first password then fails, and with the new one succeeds.
  - `guard` (Review Focus 1):
    - open `Project X.md`, type "typed just now", and click Lock at once: the vault locks (not "cancelled"), and after unlock the note contains "typed just now";
    - the tab shows `Project X.md` again after each operation.
  - `recovery` (Review Focus 3):
    - the spec runs a lock in Node, on the open vault's folder, through a `FileStore` wrapper around `nodeFileStore` that throws on its first `rename` (so `COMMITTED` exists and no note is swapped yet);
    - then it restarts Obsidian on that same folder, without copying the fixture again (check how `reloadObsidian` does this, and ledger it);
    - the panel ends in "Locked" with no notice left, every note on disk is encrypted, and `.stillcrypt/` has no journal, staging folder or `COMMITTED`.
  - `notices`:
    - "The vault is unlocked" closes with its X and is back after a lock and an unlock;
    - a plaintext note created while locked gives "Partly locked" and the `mixed` card;
    - a `stillcrypt.json` with conflict markers gives the `broken-config` card, naming "the scope rules", with the main button disabled;
    - deleting `stillcrypt.json` while unlocked gives "stillcrypt.json was deleted".

- [ ] **Step 2: Run them to see them fail**
  Run: `npm run build && npm run test:e2e`
  Expected: FAIL. The smoke spec passes; the rest fail because the panel doesn't exist.

- [ ] **Step 3: Implement** `main.ts`, `note-guard.ts`, `panel-view.ts` and `styles.css`, following the mockup's layout.

- [ ] **Step 4: Run everything**
  Run: `npm test && npm run lint && npm run typecheck && npm run build && npm run test:e2e`
  Expected: all pass, on both Obsidian versions.

- [ ] **Step 5: Commit** (message only): `M4a: side panel, open-note guard and startup recovery in Obsidian`

### Task 7: The modified-time probe, and the docs

**Files:**
- Create: `tests/e2e/probes/mtime.e2e.ts` (outside the default `specs` glob)
- Modify: `README.md`, `docs/superpowers/plans/2026-12-26-stillcrypt-roadmap.md`

- [ ] **Step 1: Write the probe.** It records what Obsidian does; it asserts nothing about StillCrypt.
  - With `Project X.md` open in a tab, Node writes a changed copy to `.stillcrypt/staging/0`, sets its mtime to the original's (`utimes`), and renames it over the note.
  - After 3 s it records whether each of these reflects the change:
    - `app.vault.cachedRead`;
    - `metadataCache.getFileCache` (its links);
    - the open editor's text;
    - `TFile.stat.mtime`.
  - It runs once more without restoring the mtime, as the control.

- [ ] **Step 2: Run it**
  Run: `npx wdio run ./wdio.conf.mts --spec tests/e2e/probes/mtime.e2e.ts`
  Expected: it finishes, and prints the four results for both cases.

- [ ] **Step 3: Docs**
  - Roadmap "M4 checks to verify explicitly" #1: add the results and the date, and leave the decision to the maintainer.
  - `docs/manual-test-checklist.md` (decided 2026-12-29): the by-hand checks in Obsidian that mirror the e2e specs (setup, lock, unlock, wrong password, new password, typing then locking, quitting mid-lock, each notice, the graph while locked, a rename while locked), each with what to look for. Kept even though the e2e tests exist.
  - README: a "Using the plugin" section (open the panel from the ribbon or the command palette; first setup; lock; unlock; what the cards mean) and how to run `npm run test:e2e` locally.

- [ ] **Step 4: Run everything**
  Run: `npm test && npm run lint && npm run typecheck && npm run build`
  Expected: all pass.
  Then run the ASCII checks from memory on every changed file.
  Expected: no output.

- [ ] **Step 5: Commit** (message only): `M4a: modified-time probe results and plugin docs`

## Final check

- `npm test`, `npm run lint`, `npm run typecheck`, `npm run build`, `npm run build:tools` and `npm run test:e2e` all pass.
- Python: `reference/python/.venv/bin/python -m pytest -q reference/python` passes.
- `grep -cE 'wdio|obsidian-launcher' main.js` prints 0.
- By hand in `sample-vault/` (Obsidian 1.16.2): open the panel, lock, unlock, and check that the graph looks the same both ways.
- The report lists:
  - the transitive packages with install scripts;
  - the mtime probe's results;
  - every ruling.
