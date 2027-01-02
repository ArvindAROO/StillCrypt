# StillCrypt M4b: settings, remember, idle lock and change password, implementation plan

**Status:** Done in commit 00c9e75 (2026-12-29). Later: Task 1's "newer StillCrypt" wording and cards were removed on 2027-01-01; a newer `stillcrypt.json` is a bad config and a newer file a damaged header (design section 13, "No newer StillCrypt wording").

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** M4b finishes the side panel. It adds:
- the "This vault" settings (links, tags, attachments, scope mode and patterns), saved to `stillcrypt.json`;
- the "This device" settings: "Remember until Obsidian closes" and "Lock after idle time";
- Change password;
- the right words for a vault from a newer StillCrypt;
- opening the panel by itself the first time the plugin runs.

Modified times stay as they are (decided 2026-12-29).

**Architecture:**
- **Core** gains three small things:
  - operations can take keys already derived (`HeldKey`), and return the keys they used;
  - `saveVaultSettings`, which rewrites the settings part of `stillcrypt.json` under the op lock;
  - `NEWER_CONFIG`, plus files from a newer StillCrypt reported as such.
- **Plugin logic** (no `obsidian` import, vitest):
  - `session.ts` holds the remembered key and runs change password and settings saves;
  - `status.ts` reports the settings and newer files;
  - `notices.ts` gets two cards;
  - `plugin-data.ts` stores the device settings;
  - new `idle.ts` is the idle clock.
- **Obsidian glue** (e2e):
  - `panel-view.ts` gets the three sections from the mockup and a `lockFromIdle()` entry point;
  - `main.ts` counts input and opens the panel on first run.

**Tech Stack:** TypeScript (strict), vitest, the Obsidian API, WebdriverIO with wdio-obsidian-service (pinned, untrusted; unchanged). No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-26-stillcrypt-design.md`:
- section 6, "Keys in memory";
- section 9, "Device-only settings";
- section 11, "Password change";
- section 13: the table, "Vault settings only while unlocked", and **"M4b decisions (2026-12-29)"**, which this plan implements.

Roadmap: "M4 split", and "To fix: a vault from a newer StillCrypt". UI reference: `docs/superpowers/mockups/2026-12-28-m4-side-panel.html`, its "This vault", "This device", "Change password" and remembered-password parts.

## Global Constraints

- **Imports.** `src/core/**` has no `obsidian` and no `node:*`. `src/plugin/{status,notices,plugin-data,progress,messages,session,idle}.ts` have no `obsidian` import. Nothing under `src/` imports test tooling (the boundary test, `tests/repo/`, enforces it). Add `idle` to that test's list of logic modules.
- **Keys and passwords.**
  - Never stored, logged, put in plugin data or in a message (ENC-8).
  - The remembered key is a `HeldKey` in `VaultSession` memory only. Nothing keeps the password string after the call that used it.
  - Password fields are cleared after every attempt, as in M4a. The three Change password fields are cleared after every attempt too.
- **Memory.** Every file is its own event (design section 5). `saveVaultSettings` scans with the existing streaming `scanVault`.
- **Races** (not minor). Every new action is refused while `session.busy` or `panel.busy`, and sets `panel.busy` before its first `await`: Change password, a settings save, `lockFromIdle`.
- **Copy.** Sentence case, ASCII only. Use the exact strings in this plan, else the mockup's.
- **Styles.** In `styles.css`, with Obsidian variables and the `stillcrypt-` prefix. No inline styles.
- **e2e.**
  - Specs never write the vault's `main.js`, `manifest.json` or `styles.css`: they are hard links to the repo's files.
  - Default runs on the newest Obsidian only.
  - The final check runs `E2E_VERSION=all` once, since this milestone adds Obsidian API use: `registerDomEvent` on popout windows, and `workspace.on('window-open')`.
- **Commits.** Work on `main`. The maintainer commits; each task's commit step gives the message only. Never commit `logs/` or `logs_*.zip`.

## Review Focus

1. **A remembered key that no longer fits** (a pull brought a new salt, or `stillcrypt.json` was edited) must never lock or unlock with the wrong key, and never leave the panel stuck with no password field. Expected: the panel says the password changed elsewhere, forgets the key and shows the field. Tests: Task 2, "held key with another salt asks again"; Task 4, "stale key".
2. **Idle lock firing at a bad moment**: while an operation runs, while recovery is waiting, with the vault already locked, or with no key held. Expected: it does nothing. Tests: Task 5's `shouldIdleLock` cases.
3. **A settings save racing a lock** from the panel, the CLI or idle. Expected: the save goes through the op lock and the session's one-at-a-time rule, so it either waits (refused with BUSY) or runs alone; it never writes `stillcrypt.json` in the middle of a transaction. Tests: Task 3, "refused while op.lock is held"; Task 4, "save refused while busy".
4. **Typing in the patterns box while a refresh redraws the panel** (a vault event every 2 s). Expected: a control that has focus is never overwritten. This is not unit-testable; e2e in Task 6, "typing in patterns survives a refresh".
5. **Change password on a mixed vault**: its plaintext files stay plaintext, and the locked ones move to the new salt. A later lock must reuse the new salt, not the remembered old key. Tests: Task 2, "passwd returns the new key"; Task 4, "after change password the held key is the new one".

---

### Task 1: A vault from a newer StillCrypt

**Files:**
- Modify: `src/core/errors.ts` (add `'NEWER_CONFIG'` and `'VAULT_LOCKED'` to `StillCryptErrorCode`)
- Modify: `src/core/config/config.ts`, `src/core/state.ts`, `src/plugin/status.ts`, `src/plugin/notices.ts`
- Test: `tests/core/config/config.test.ts`, `tests/core/state.test.ts`, `tests/plugin/status.test.ts`, `tests/plugin/notices.test.ts`

**Interfaces:**
- Produces:
  - `parseConfig` throws `StillCryptError('NEWER_CONFIG', 'stillcrypt.json was written by a newer StillCrypt (version N)')` when `version` is an integer above 1. Any other wrong version stays `BAD_CONFIG`.
  - The scan's `unsupported-version` problem now also covers `UNSUPPORTED_SUITE`.
  - `describeProblem` for it returns `from a newer StillCrypt: <path>`.
  - `BrokenConfig = { conflict: true; differences: ConfigField[] | null } | { conflict: false; newer: boolean; reason: string }`.
  - `VaultStatus.newerFiles: string[]`: the paths of `unsupported-version` problems. These are no longer in `problems`, which keeps every other kind. While `newerFiles` is non-empty the vault still refuses to operate, as before, because `scanVault` still reports them.
  - New `NoticeId`s: `'newer-config'` and `'newer-files'`.

- [ ] **Step 1: Write the failing tests**
  - config: `parseConfig` of `{"version":2}` throws code `NEWER_CONFIG` with message containing `newer StillCrypt (version 2)`. `{"version":0}` and `{"version":"2"}` throw `BAD_CONFIG`.
  - state: a file whose payload suite byte is 2 is reported as kind `unsupported-version`, and `describeProblem` gives `from a newer StillCrypt: x.md`.
  - status, newer config: `readStatus` on a vault with `{"version":2}` gives state `broken-config` and `brokenConfig` `{ conflict: false, newer: true }`.
  - status, newer file: one file with format version 2 gives `newerFiles: ['x.md']` and `problems: []`.
  - notices, newer config: the card has id `newer-config`, tone `err`, is not closable, has title `stillcrypt.json is from a newer StillCrypt`, and body `['Update StillCrypt on this device to use this vault. Nothing will be locked or unlocked until then.']`. No `broken-config` card is shown.
  - notices, newer files: the card has id `newer-files`, tone `err`, is not closable, has title `Some files are from a newer StillCrypt`, body `['Update StillCrypt on this device to open them. Nothing will be locked or unlocked until then.']`, and the paths as its list. It comes first among the normal-state cards (before `problems`).
- [ ] **Step 2: Run them, expect FAIL**: `npx vitest run tests/core/config tests/core/state.test.ts tests/plugin/status.test.ts tests/plugin/notices.test.ts`
- [ ] **Step 3: Implement.**
  - `readStatus` catches `NEWER_CONFIG` next to `BAD_CONFIG`.
  - `describeBroken` returns `newer: false` for parse errors.
  - The CLI needs no change: it prints the message.
- [ ] **Step 4: Run the same command, expect PASS. Then `npm test`, expect all green.**
- [ ] **Step 5: Commit message:** `Say when a vault comes from a newer StillCrypt`

### Task 2: Operations that take and return derived keys

**Files:**
- Modify: `src/core/ops/open-vault.ts`, `src/core/ops/lock.ts`, `src/core/ops/unlock.ts`, `src/core/ops/passwd.ts`
- Test: `tests/core/ops/lock.test.ts`, `tests/core/ops/unlock.test.ts`, `tests/core/ops/passwd.test.ts`

**Interfaces:**
- Produces:
  - In `open-vault.ts`: `export interface HeldKey { readonly kdf: KdfParams; readonly keys: VaultKeys; readonly check: Uint8Array }`.
  - `openVault(store, config, scan, ask, confirmNewPassword?, held?: HeldKey | null)`:
    - When `held` is given, it isn't setup, and `held.kdf` has the same salt bytes and iterations as the kdf `openVault` picked, `held` is tried first, exactly as a password would be: probe up to `PASSWORD_PROBES` locked files, else compare `config.check`.
    - On success, `ask` is never called, and the result is `{ keys: held.keys, kdf, check: held.check, setup: false, newPassword: false }`.
    - On any mismatch (other salt or iterations, failed probes, different check), it falls through to `ask(setup)` and the normal path.
  - `LockOptions.held?: HeldKey | null`. `unlockVault(ctx, ask, options: { held?: HeldKey | null } = {})`.
  - `LockResult.key`, `UnlockResult.key`: `HeldKey | null`, the keys the operation used, or null when it returned before opening the vault (nothing to do). `PasswdResult.key: HeldKey`, the new keys.

- [ ] **Step 1: Write the failing tests** (each asserts on files on disk, not on mocks):
  - unlock "a held key unlocks without asking": lock with `PASSWORD` and keep `r.key`, then `unlockVault(ctx, askThatThrows, { held: r.key })` decrypts every note. `askThatThrows` rejects with `new Error('asked')`.
  - lock "a held key locks without asking" on a locked-then-unlocked vault, passing the key from the unlock.
  - "held key with another salt asks again": a key from another vault (lock a second memory store with the same password) is passed. `ask` is called once and the operation succeeds with the typed password.
  - "a held key never sets a new password": on an unlocked vault with `check`, a held key whose check differs (from another vault with the same salt is impossible, so build `{ ...key, check: new Uint8Array(32) }`) makes `ask` get called.
  - passwd "returns the new key": `changePassword(...)` result `key` unlocks the vault with `held` and an `ask` that throws.
  - lock with nothing to encrypt returns `key: null`.
- [ ] **Step 2: Run, expect FAIL**: `npx vitest run tests/core/ops`
- [ ] **Step 3: Implement.** Add `kdfEqual(a, b)` beside `configOutdated` in `prepare.ts` (salt bytes plus iterations). The CLI (`tools/stillcrypt.ts`) passes no `held` and ignores `key`.
- [ ] **Step 4: Run `npx vitest run tests/core/ops`, expect PASS; then `npm test`.**
- [ ] **Step 5: Commit message:** `Operations can use keys already derived`

### Task 3: Saving the vault settings

**Files:**
- Create: `src/core/ops/settings.ts`
- Modify: `src/core/config/config.ts` (export `isValidPattern`, the current `validPattern` renamed)
- Test: `tests/core/ops/settings.test.ts`

**Interfaces:**
- Produces:
  - `export type VaultSettings = Pick<VaultConfig, 'scope' | 'attachments' | 'footer'>`.
  - `export async function saveVaultSettings(ctx: OpContext, update: (current: VaultSettings) => VaultSettings): Promise<{ written: boolean }>`. In order:
    1. `assertSafeWorkDir`, take the op lock, `ensureGitignored`;
    2. `readConfig` (BAD_CONFIG and NEWER_CONFIG propagate);
    3. if the journal exists, throw `RECOVERY_NEEDED`;
    4. `scanVault`; if `scan.encrypted.length > 0`, throw `StillCryptError('VAULT_LOCKED', 'unlock the vault before changing its settings')`. Scan problems are ignored;
    5. `next = { ...config, ...update(pick(config)) }`, with `kdf` and `check` always from `config`;
    6. `bytes = serializeConfig(next)`, then `parseConfig(bytes)` to validate;
    7. if the file exists with exactly these bytes, return `{ written: false }`; else `writeAtomic(store, CONFIG_PATH, bytes)` and return `{ written: true }`;
    8. release the lock in `finally`.
  - `export function isValidPattern(p: unknown): p is string`.

- [ ] **Step 1: Write the failing tests:**
  - "writes stillcrypt.json while unlocked and keeps kdf and check": lock, unlock, save `links: false`, then `parseConfig` shows `footer.links === false` with the same `kdf.salt` and `check`.
  - "creates stillcrypt.json at setup": a new vault, save patterns `['Public/**']`. The file exists with no `kdf`, and `readStatus` state is still `setup`.
  - "refused while anything is encrypted": a locked vault gives code `VAULT_LOCKED`, and the file bytes are unchanged.
  - "refused while op.lock is held": put `.stillcrypt/op.lock` for a live pid, expect `BUSY`, file unchanged.
  - "refused while recovery is pending" (`RECOVERY_NEEDED`).
  - "an invalid pattern writes nothing": `['../x']` gives `BAD_CONFIG`, file unchanged.
  - "the same settings write nothing": `{ written: false }`, and the mtime is unchanged.
  - "scan problems don't block it": an unreadable file in the memory store, then the save succeeds.
- [ ] **Step 2: Run, expect FAIL**: `npx vitest run tests/core/ops/settings.test.ts`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS; `npm test`.**
- [ ] **Step 5: Commit message:** `Save vault settings to stillcrypt.json`

### Task 4: The session, status, notices and plugin data for M4b

**Files:**
- Modify: `src/plugin/session.ts`, `src/plugin/status.ts`, `src/plugin/plugin-data.ts`, `src/plugin/progress.ts`, `src/plugin/messages.ts`
- Test: `tests/plugin/session.test.ts`, `tests/plugin/status.test.ts`, `tests/plugin/plugin-data.test.ts`, `tests/plugin/progress.test.ts`

**Interfaces:**
- Consumes: Task 2's `HeldKey` and `key` results; Task 3's `saveVaultSettings`, `VaultSettings` and `VAULT_LOCKED`.
- Produces:
  - `VaultStatus.settings: VaultSettings | null`: null while recovering or broken-config.
  - `PluginData` gains:
    - `remember: boolean` (default false);
    - `idleLock: boolean` (default false);
    - `idleMinutes: number` (default 15; an integer from 1 to 1440, else the default);
    - `welcomed: boolean` (default false).
  - `parsePluginData` keeps `version: 1`. It reads each new field on its own, so the M4a data `{version:1, configSalt}` gives the new defaults, and a bad field resets only itself.
  - `OpName = 'lock' | 'unlock' | 'recover' | 'passwd'`. `describeProgress(op: OpName, e)`: the stage phase for `passwd` is `Re-encrypting`.
  - `VaultSession` additions:
    - `remember: boolean` (a public field, set by the plugin from settings). Setting it to false calls `forget()`; make it a setter.
    - `get keyHeld(): boolean`, `forget(): void`.
    - `noteSalt(salt: string | null): void`: drops the key when `salt` is non-null and differs from `toBase64(key.kdf.salt)`.
    - `main(state, form, onProgress)`:
      - With a key held, `state !== 'setup'` and `form.password === ''`, it passes `held` and an `ask` that forgets the key and rejects with `PanelError(STALE_KEY)`.
      - Without a key, an empty password is still `Enter a password.`
      - After a lock or unlock that returned a `key`, it is held when `remember` is on.
    - `changePassword(form: { current: string; next: string; confirm: string }, onProgress): Promise<PasswdOutcome>`, where `PasswdOutcome = { kind: 'changed'; reencrypted: number } | { kind: 'error'; message: string }`:
      - checked in this order: an empty current gives `Enter the current password.`; an empty next gives `Enter a new password.`; `next !== confirm` gives `The two new passwords differ.`;
      - `WRONG_PASSWORD` gives `The current password is wrong. Nothing was changed.`; `WEAK_PASSWORD` gives `The new password needs at least 12 characters.`;
      - runs recovery first, as `main` does: a conflict gives an error outcome, `An interrupted operation needs finishing first.`;
      - holds the new key when `remember` is on, and otherwise forgets any held key.
    - `saveSettings(update: (s: VaultSettings) => VaultSettings): Promise<{ kind: 'saved'; written: boolean } | { kind: 'error'; message: string }>`, through `exclusive`. `VAULT_LOCKED` gives `Unlock the vault to change these.`
  - `STALE_KEY = "The vault's password was changed elsewhere, so the remembered one no longer fits. Enter the password."` (exported from `messages.ts`).

- [ ] **Step 1: Write the failing tests.**
  - session, "remembers after unlock": with `remember = true`, unlock with `PASSWORD`, then `main('unlocked', form(''), quiet)` locks, and the files are encrypted.
  - session, "does not remember when off": the same with `remember = false`, then the second call gives error `Enter a password.`
  - session, "stale key": hold a key, then change the password with core directly (`changePassword` on the store). `main('locked', form(''))` gives error `STALE_KEY`, `keyHeld` is false, and no file changed.
  - session, "turning remember off forgets": `session.remember = false` makes `keyHeld` false.
  - session, "noteSalt drops a key for another salt, keeps it for the same".
  - session, "after change password the held key is the new one": then `main('locked', form(''))` unlocks.
  - session, change password copy: each message above, and on a locked vault every locked file is re-encrypted (the `kdf.salt` in a header differs from before).
  - session, "save refused while busy": start `main` without awaiting, call `saveSettings`, and it gives the error `StillCrypt is already working; wait for it to finish.`
  - session, "save while locked": error `Unlock the vault to change these.`
  - status: `settings` matches the config while unlocked, and is null while broken-config.
  - plugin-data: the M4a shape gives the defaults; `idleMinutes: 0`, `1441` or `2.5` give 15 while keeping the other fields; round-trip of all fields.
  - progress: `describeProgress('passwd', stageEvent).phase === 'Re-encrypting'`.
- [ ] **Step 2: Run, expect FAIL**: `npx vitest run tests/plugin`
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS; `npm test`.**
- [ ] **Step 5: Commit message:** `Session: remembered key, change password, settings`

### Task 5: The idle clock

**Files:**
- Create: `src/plugin/idle.ts`
- Test: `tests/plugin/idle.test.ts`
- Modify: `tests/repo/` boundary test (add `idle` to the logic modules)

**Interfaces:**
- Produces:
  - `export class IdleClock { constructor(now: number); touch(now: number): void; idleFor(now: number): number }`.
  - `export function shouldIdleLock(i: { settings: PluginData; keyHeld: boolean; busy: boolean; state: PanelState | null; recovery: unknown; idleMs: number }): boolean`. It is true only when all of these hold:
    - `settings.remember && settings.idleLock`;
    - `keyHeld`;
    - `!busy`;
    - `recovery === null`;
    - `state` is `unlocked` or `mixed`;
    - `idleMs >= settings.idleMinutes * 60_000`.

- [ ] **Step 1: Write the failing tests.** `shouldIdleLock` is true for the all-true case. It is false when each condition alone is flipped: remember off, idle off, no key, busy, recovery `'running'`, state `locked`, `setup`, `recovering` or null, and `idleMs` one millisecond short. `IdleClock`: `touch(1000)` then `idleFor(61000) === 60000`.
- [ ] **Step 2: Run `npx vitest run tests/plugin/idle.test.ts tests/repo`, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit message:** `Idle clock`

### Task 6: The panel sections, idle lock and first run in Obsidian

**Files:**
- Modify: `src/plugin/panel-view.ts`, `src/plugin/main.ts`, `styles.css`
- Create: `tests/e2e/specs/settings.e2e.ts`, `tests/e2e/specs/remember.e2e.ts`, `tests/e2e/specs/change-password.e2e.ts`
- Modify: `tests/e2e/helpers.ts` (add helpers as needed: `openSection(name)`, `pluginData()`)

**Interfaces:**
- Consumes: Tasks 1 to 5.
- Produces:
  - `PanelView.lockFromIdle(): Promise<void>`. It refreshes the status, then re-checks `shouldIdleLock` with the fresh status. If true, it shows `new Notice('StillCrypt is locking the vault after N minutes without use.')` and runs the same path as `onMain` with an empty password. On an error outcome, it shows `new Notice('StillCrypt could not lock after idle time: <message>')`.
  - `StillCryptPlugin.checkIdle(now = Date.now()): Promise<void>`: when `shouldIdleLock` holds, it opens the panel, calls `lockFromIdle`, then `idle.touch(now)`. It is public so e2e can call it with a future `now`.

Panel, following the mockup:
- **Remembered line.** While `session.keyHeld` and the state is unlocked, locked or mixed (not setup, not during a recovery conflict), the password label, field and the "Enter the vault's password..." line are hidden. In their place: `Password remembered until Obsidian closes.` with a `Forget it` button (class `stillcrypt-forget`). Enter and the main button run straight away.
- **This vault** (`details` with class `stillcrypt-vault-settings`; summary sub-text `saved in stillcrypt.json, the same on every device`, or `read-only while anything is locked`):
  - three toggles (Obsidian's `toggle` markup is not required; checkboxes with the mockup's labels and hints);
  - the mode `select`, with `Everything except these patterns` meaning exclude and `Only these patterns` meaning include;
  - the patterns `textarea`, and the hint from the mockup.
  - Editable only when the state is setup or unlocked, nothing is busy and recovery is null. Otherwise the `fieldset` is disabled, and the mockup's "Unlock to change these" card shows (except while busy or recovering).
  - Toggles and the select save on `change`; the textarea on `change` (blur).
  - Pattern lines are trimmed and empty ones dropped. The first line failing `isValidPattern` shows `Not saved: line N (<line>) must be relative to the vault, without "\" or "..", and not start with "!". Use "Only these patterns" instead of "!".` and saves nothing.
  - A save shows `Saved to stillcrypt.json.` (or the error) under the box, then refreshes.
  - `render()` never sets the value of a control that is `document.activeElement`.
- **This device:**
  - Remember toggle: saves plugin data and sets `session.remember`.
  - Idle toggle: disabled unless Remember is on; turning Remember off also turns idle off.
  - Minutes number input: saved on `change` when it is an integer from 1 to 1440; otherwise the input goes back to the saved value.
  - The hint `Idle lock starts once the password is remembered: lock or unlock with it once.` shows while idle is on and no key is held.
- **Change password** (`details` with class `stillcrypt-passwd`):
  - hidden in setup, broken-config, recovering and during a conflict;
  - the warning card `Every locked file will be re-encrypted` / `All N locked files change once, so your next commit includes all of them.` shows only when `status.encrypted > 0`;
  - three password fields; a message line, `At least 12 characters.` until an attempt; the button `Change password`;
  - runs through `guarded()`, with the busy label `Changing the password...` and op `passwd`;
  - success shows `Password changed.` and `new Notice('Password changed. Re-encrypted N files.')`, or `Password changed.` alone when N is 0.
- **main.ts:**
  - `session.remember = settings.remember` at load.
  - Input counting:
    - `registerDomEvent(window, 'keydown' | 'mousedown' | 'wheel' | 'mousemove', touch, { passive: true })`;
    - the same for every popout window, through `this.registerEvent(workspace.on('window-open', (w) => ...))`, using `w.win`;
    - `registerInterval(window.setInterval(() => void this.checkIdle(), 15_000))`.
  - On layout ready, after recovery, if `!settings.welcomed`: `openPanel()` and save `welcomed: true`.
  - On every status refresh the panel calls `session.noteSalt(status.salt)`.

- [ ] **Step 1: Write the failing e2e specs** (`tests/e2e/specs/`). Each starts from `freshVault`; set-up is through the panel as in M4a.
  - settings.e2e:
    - "turning links off saves stillcrypt.json": set up, lock and unlock, untick links, then `readVaultFile('stillcrypt.json')` has `"links": false`;
    - "an invalid pattern is named and not saved": the text contains `Not saved: line 1`, and the file is unchanged;
    - "typing in patterns survives a refresh": type without blurring, trigger `plugin.refreshPanels()` through `browser.executeObsidian`, and the textarea still holds the text;
    - "read-only while locked": the fieldset is disabled, and the card text `Unlock to change these` shows.
  - remember.e2e:
    - "remembered after unlock, then lock without typing": tick Remember, unlock with the password, the field is hidden, `Password remembered until Obsidian closes.` shows, click Lock, and `notesOnDisk()` are encrypted;
    - "Forget it brings the field back";
    - "idle lock": tick Remember and idle, unlock with the password, call `plugin.checkIdle(Date.now() + 16 * 60_000)`, then the state reads Locked;
    - "idle lock does nothing without a key": the same with Remember ticked but no operation since, and the state stays Unlocked.
  - change-password.e2e:
    - "changes a locked vault's password": set up and lock, change from `PASSWORD` to `OTHER`, then unlock with `OTHER` works and unlock with `PASSWORD` shows `Wrong password. Nothing was changed.`;
    - "a wrong current password": `The current password is wrong. Nothing was changed.`;
    - "hidden before setup".
  - first run, in smoke.e2e: on a fresh vault whose plugin data has no `welcomed`, the panel is open after startup. Check by leaf type `stillcrypt-panel` existing. Ruling allowed: if `freshVault` reloads with data that makes this awkward, test it by calling the startup routine on a reset `welcomed`.
- [ ] **Step 2: `npm run build && npm run e2e`, expect the new specs to FAIL** (the elements don't exist).
- [ ] **Step 3: Implement** the panel, `main.ts` and the styles.
- [ ] **Step 4: `npm run build && npm run e2e`, expect every spec to PASS. Then `npm test`, `npm run lint`, `npm run typecheck`.**
- [ ] **Step 5: Commit message:** `Panel: vault and device settings, remember, idle lock, change password`

### Task 7: Docs

**Files:**
- Modify: `README.md` (the status table puts M4b as done; "Using the plugin" covers settings, Remember, idle lock and Change password), `docs/manual-test-checklist.md` (add M4b items: remember across an Obsidian restart is gone after the restart; idle lock with real waiting at 1 minute; change password with a note open; a settings toggle shows in `git diff stillcrypt.json`), `docs/superpowers/plans/2026-12-26-stillcrypt-roadmap.md` (M4b done; "To fix: a vault from a newer StillCrypt" marked fixed in M4b).

- [ ] **Step 1: Edit the docs.**
- [ ] **Step 2: Run the ASCII checks from memory (`ascii-only.md`) on the repo, expect no output.**
- [ ] **Step 3: Commit message:** `Docs for M4b`

## Final check

- `npm test`: all green. `npm run lint`, `npm run typecheck`, `npm run build`, `npm run build:tools`: clean.
- `reference/python/.venv/bin/python -m pytest -q reference/python`: 17 passed.
- `grep -c 'wdio\|obsidian-launcher' main.js`: 0.
- `E2E_VERSION=all npm run e2e`: every spec passes on 1.13.4 and 1.16.2.
- The ASCII checks: no output.
- `git status sample-vault`: nothing from the tests.
