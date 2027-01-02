# M5b: Pull, discard and restore - Implementation Plan

**Status:** Done in commit 369e811 (2027-01-01). Later: the field-by-field `stillcrypt.json` merge (`mergeConfig`) was dropped on 2027-01-01, so a `stillcrypt.json` changed on both sides can't merge (design section 12, M5b decisions), and `GitRunner.stagePaths`, which only it used, was removed on 2027-01-02; the newer-StillCrypt card in point 7 was removed the same day (design section 13).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pull (with conflict copies and the stillcrypt.json field merge), Discard, and Restore stillcrypt.json from Git, in the panel's Git section.

**Architecture:** The `GitRunner` port grows the read and merge primitives; `src/node/git-runner.ts` implements them on the user's own `git` (simple-git, as in M5a). Core gets `pullVault` (fetch, password check, merge, resolve every vault conflict, commit, or abort), `discardVault` and `restoreConfig`, each under the op lock. Conflict resolution is git's own checkout of each side, so no blob passes through memory. The plugin layer extends `GitStatus`, the notices and the session; the panel draws the approved mockup.

**Tech Stack:** TypeScript strict, simple-git 4.3.0 (already pinned), vitest, WebdriverIO + wdio-obsidian-service (existing e2e).

**Spec:** `docs/superpowers/specs/2026-12-26-stillcrypt-design.md`, section 12 and its "M5b decisions" part (and section 9 for restore). Mockup (approved 2026-12-31, Join removed the same day): `docs/superpowers/mockups/2026-12-28-m4-side-panel.html`, the Git section, "Pull finds", "stillcrypt.json in Git history" and Discard.

## Global Constraints

- ASCII only in code, comments and Markdown (memory `ascii-only.md`); run its check before handoff.
- Never load the whole vault into memory: every file is its own event. Conflict copies are written by git (`checkout --theirs`), never read into the plugin. Only stillcrypt.json is read whole, capped at `CONFIG_MAX = 1 MiB`.
- `src/core/` has no `obsidian` or Node imports. simple-git and `node:*` only in `src/node/`.
- No new dependencies.
- Git gets `GIT_TERMINAL_PROMPT=0` and `GIT_OPTIONAL_LOCKS=0` as in M5a. Timeouts: fetch uses the push timeout (120 s, `--progress`), merge and checkout the write timeout (10 min), reads 30 s.
- **Nothing reaches a real remote**: tests and the dry run fetch and push only bare repositories in local temporary folders. Never add a URL remote; never push the StillCrypt repository.
- **Offline works; no background network**: only Pull and Push contact a remote, and only when pressed. No fetch at setup, on refresh, or on a timer.
- Commit, Pull and Push only while the panel state is `locked`. Discard in `locked`, `unlocked`, `mixed` and `broken-config`.
- Pull never needs the password. `--allow-unrelated-histories` is never passed.
- The panel never leaves Git mid-merge, except for conflicts outside the vault folder (decision 2): any failure after `git merge` starts runs `git merge --abort`.
- Messages never contain note contents, passwords or keys; they name paths at most. Git's own error text is shown as git wrote it.
- e2e specs never write the vault's `main.js`, `manifest.json` or `styles.css`, and never put files in the real system trash.
- Copy is exactly as written below (it matches the spec's M5b decisions and the mockup). Sentence case.

**Decisions** (answers of 2026-12-31 in brackets):
1. Unrelated histories are refused with git's message *(a repository set up that way is the developer's to fix)*.
2. Conflicts in files outside the vault folder (vault inside a bigger repository): StillCrypt resolves the vault's own conflicts, then leaves the merge in progress for the user to finish in a terminal, with a message naming those files. The section then greys with "Finish the merge or rebase in progress first."
3. If the system trash refuses a file, Discard stops before touching Git.
4. No Join, no remote check at setup, no plaintext-history recount *(two copies of a vault set up separately isn't a case to design for)*. The password check in Pull stops only a real merge; a fast-forward goes ahead.
5. The restore card says "Commit <sha> from <YYYY-MM-DD> still has it." (a date, not "2 days ago").
6. **One stop for what can't merge automatically**: different passwords with commits on both sides, or the same stillcrypt.json setting changed differently on both sides. The merge is undone (or never started), nothing changes, and the message says to merge it the standard Git way outside StillCrypt. No Git commands in any text. No settings card and no choice in the panel.
7. **No config-version check in Pull**: a newer stillcrypt.json pulled in shows the existing M4 newer-StillCrypt card.

## Review Focus

1. **A failure halfway through conflict resolution** (git error, a file that can't be renamed): the repository must end exactly as before the pull, with no `MERGE_HEAD`, the old HEAD and the old files. Test: Task 4 `a failed resolution aborts the merge`.
2. **Different passwords with commits on both sides**: the pull must stop before `git merge` runs, whichever device changed the password; with nothing new on this side it must fast-forward. Test: Task 4, all three cases.
3. **Double click on Pull or Discard** (races are never minor): the second click must not start a second git run. Test: Task 6, one per button.
4. **Conflict copy names**: spaces, non-ASCII, a leading dash, dot-files, a name already taken, and two copies wanting the same name. Test: Task 3 (names) and Task 4 (on disk).
5. **Vault inside a bigger repository**: paths stay vault-relative; a conflict outside the vault leaves only those files unmerged, with the vault's own conflicts resolved and staged; Discard touches only the vault folder. Tests: Task 1, Task 4, Task 5.

---

### Task 1: Runner: fetch, merge and the read primitives

**Files:**
- Modify: `src/core/ports.ts`, `src/node/git-runner.ts`, `tests/helpers/fake-git.ts`
- Create: `tests/helpers/git-sandbox.ts` (move `temp`, `emptyConfig`, `isolation` and the repo-init helper out of `tests/node/git-runner.test.ts`; add `bareRemote()` and `clone(remote)`)
- Modify: `tests/node/git-runner.test.ts`

**Interfaces:**
- Produces, in `src/core/ports.ts`:

```ts
export interface GitRepo {
	// ...M5a fields unchanged...
	/** The upstream, or origin/<branch> when the branch has none and a remote named origin exists; else null. */
	pullFrom: string | null;
	/** HEAD has a commit (false on an unborn branch). */
	hasCommits: boolean;
}
export interface UnmergedPath { /** vault-relative */ path: string; base: boolean; ours: boolean; theirs: boolean }
export interface MergeResult {
	fastForward: boolean;
	/** Conflicts under the vault folder; non-empty means the merge is left in progress for the caller. */
	unmerged: UnmergedPath[];
	/** Repo-relative paths of conflicts outside the vault folder. */
	outside: string[];
}
// GitRunner gains:
fetch(): Promise<void>;
/** Commits on `to` that `from` doesn't have (rev-list --count from..to); an unborn `from` counts all of `to`. */
countBetween(from: 'HEAD' | string, to: string): Promise<number>;
readFile(ref: string, path: string, maxBytes: number): Promise<Uint8Array | null>;
lastCommitted(path: string, maxBytes: number): Promise<{ sha: string; date: string; bytes: Uint8Array } | null>;
changesBetween(from: string | null, to: string): Promise<GitChange[]>;
head(): Promise<string | null>;
merge(ref: string, subject: string): Promise<MergeResult>;
readStage(path: string, stage: 1 | 2 | 3, maxBytes: number): Promise<Uint8Array | null>;
takeSide(path: string, side: 'ours' | 'theirs'): Promise<void>;
keepBoth(path: string, copyPath: string): Promise<void>;
stagePaths(paths: string[]): Promise<void>;
abortMerge(): Promise<void>;
discardTracked(): Promise<void>;
```

- Commands (all paths after `--` with `--literal-pathspecs`, or as `<ref>:<repo path>`; vault paths made repo paths with the `--show-prefix` prefix):
  - `repo()`: `pullFrom` = upstream, else `origin/<branch>` when `origin` is a remote and a branch is checked out; `hasCommits` = `rev-parse -q --verify HEAD`.
  - `fetch`: `git fetch --progress` on the push instance (git picks the upstream's remote, else origin); errors through `withoutProgress`.
  - `countBetween`: `rev-list --count <from>..<to>` (unborn HEAD: `rev-list --count <to>`); a `to` ref that doesn't exist throws `Error('<to> doesn't exist yet')`.
  - `readFile`: `cat-file -s <ref>:<repo path>` (fails -> null); over maxBytes -> throw `Error('<path> in <ref> is larger than <n> bytes')`; else `cat-file blob`.
  - `lastCommitted`: `log -1 --format=%H%x00%h%x00%cs -- <path>`; if that commit's tree has the path, read it there, else (the commit deleted it) at `<H>^`; none -> null. `sha` is the short hash, `date` `%cs`.
  - `changesBetween`: `diff --name-status -z --no-renames --relative <from> <to> -- .`; `from` null means git's empty tree `4b825dc642cb6eb9a060e54bf8d69288fbee4904`.
  - `head`: `rev-parse -q --verify HEAD` (null when unborn).
  - `merge`: `merge --ff --no-edit -m <subject> <ref>` on the write instance. Success: `fastForward` when HEAD now equals `<ref>`'s commit. Non-zero exit: read `ls-files -u -z` for the whole repository (`:/` pathspec, `--full-name`); empty -> rethrow git's words; else split into vault paths (stages 1/2/3 -> base/ours/theirs) and `outside`.
  - `readStage`: `cat-file -s :<n>:<repo path>` then `cat-file blob`, null when the stage is absent, throw over maxBytes.
  - `takeSide`: `checkout --<side> -- <path>` then `add -- <path>`.
  - `keepBoth`: `checkout --theirs -- <path>`, `fs.renameSync` to `copyPath` (parent folders created), `checkout --ours -- <path>`, then `add -- <path> <copyPath>`.
  - `stagePaths`: `add -- <paths>`. `abortMerge`: `merge --abort`.
  - `discardTracked`: `reset -q -- .`, then `checkout -q HEAD -- .` unless `ls-tree -r --name-only HEAD -- .` is empty.
- `fake-git.ts`: the new methods exist and log to `calls`; knobs `fetchError`, `history` (what `lastCommitted` returns); `discardTracked` restores the HEAD snapshot. Merges are not faked: pull is tested on real git (Task 4).

- [ ] **Step 1: Failing integration tests** in `tests/node/git-runner.test.ts` (real git, bare remotes in temp folders only):
  - `repo reports pullFrom and hasCommits` (unborn: `hasCommits` false; no upstream but origin: `pullFrom` `origin/main`)
  - `fetch brings the remote's commits without changing the working tree`, and `countBetween` counts them both ways
  - `readFile reads a committed file at a ref, null when absent, and refuses one over maxBytes`
  - `lastCommitted finds a file deleted in the last commit` (and one only deleted on disk; null when never committed)
  - `merge fast-forwards` / `merge makes a merge commit with the subject`
  - `a conflicting merge lists vault paths with their stages and leaves the merge in progress`
  - `modify/delete conflicts report the missing side`
  - `a conflict outside the vault folder is listed in outside` (vault in a subfolder)
  - `unrelated histories are refused with git's message`
  - `keepBoth writes theirs to the copy and leaves ours in place, both staged` (names with spaces, non-ASCII, a leading dash)
  - `abortMerge restores HEAD and the files`
  - `discardTracked restores changed and deleted files and unstages new ones, inside the vault only` (a change in `../other.md` stays)
- [ ] **Step 2:** `npx vitest run tests/node/git-runner.test.ts` -> FAIL.
- [ ] **Step 3:** Implement the port, the runner and the fake.
- [ ] **Step 4:** PASS; `npm test`, `npm run typecheck` clean.

### Task 2: .gitattributes gains stillcrypt.json -merge

**Files:** Modify `src/core/txn/gitattributes.ts`, `tests/core/txn/gitattributes.test.ts`, `src/core/ops/commit.ts` (the new return shape only)

**Interfaces:**
- Produces: `GITATTRIBUTES_LINES = ['* -text', 'stillcrypt.json -merge']`; `readGitattributes(store): Promise<{ state: GitattributesState; missing: string[] }>`; `ensureGitattributes(store)` returns the same shape.
- Rules: missing file -> write both lines (`* -text\nstillcrypt.json -merge\n`). A file whose non-blank lines (trimmed, `\r` dropped) are all among `GITATTRIBUTES_LINES` is StillCrypt's own (an M5a vault has just `* -text`): append the missing lines, keeping its line ending style, -> `ok`. Any other file is never edited: `other-rules` with `missing` listing the lines it lacks; `ok` when it already has both.

- [ ] **Step 1: Failing tests:** missing -> both lines; `* -text\n` (M5a's file) -> `* -text\nstillcrypt.json -merge\n`; `* -text\r\n` -> `* -text\r\nstillcrypt.json -merge\r\n`; both present with other rules -> `ok`, unchanged; `*.png binary\n` -> `other-rules`, missing both, unchanged bytes; `*.png binary\n* -text\n` -> `other-rules`, missing `['stillcrypt.json -merge']`.
- [ ] **Step 2:** FAIL. **Step 3:** implement; update callers. **Step 4:** PASS; `npm test`.

### Task 3: Pure helpers: config merge and copy names

**Files:** Create `src/core/git/merge-config.ts`, `src/core/git/copy-name.ts`, `tests/core/git/merge-config.test.ts`, `tests/core/git/copy-name.test.ts`

**Interfaces:**
- `export type SettingField = Exclude<ConfigField, 'password'>` (`'scope' | 'attachments' | 'links' | 'tags'`).
- `mergeConfig(base: VaultConfig | null, ours: VaultConfig, theirs: VaultConfig): { merged: VaultConfig; conflicts: SettingField[] }`: kdf and check from ours (the caller has checked they match). Per field: equal on both sides -> ours; base equal to ours -> theirs; base equal to theirs -> ours; else ours and the field is a conflict. No base: any difference is a conflict. Scope compares mode and patterns together. `conflicts` in the order scope, attachments, links, tags.
- `copyName(path: string, taken: (p: string) => Promise<boolean>): Promise<string>`: `<dir>/<stem> (remote conflict)<ext>`, then ` (remote conflict 2)`, 3, ... The extension is the part from the last dot of the file name, unless the name starts with that dot (`.gitignore` -> `.gitignore (remote conflict)`). The caller's `taken` covers files on disk and copies already chosen in this pull.

- [ ] **Step 1: Failing tests:** each mergeConfig rule per field (one-sided scope change taken; both-sided attachments differing -> ours kept, conflict `['attachments']`; same change on both sides -> no conflict; no base -> every differing field); `copyName` for `Daily/2026-12-26.md`, `a.tar.gz` -> `a.tar (remote conflict).gz`, `.gitignore`, `notes/-x.md`, a non-ASCII name, taken once -> ` 2`, taken twice -> ` 3`.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.

### Task 4: pullVault

**Files:**
- Modify: `src/core/errors.ts` (codes `NO_UPSTREAM`, `UNCOMMITTED`, `CANT_MERGE`; a `CantMergeError extends StillCryptError` carrying `reason: 'password' | SettingField[]` and `from`), `src/core/constants.ts` (`CONFIG_MAX = 1024 * 1024`)
- Create: `src/core/ops/pull.ts`, `tests/helpers/devices.ts`, `tests/node/pull.test.ts`

**Interfaces:**
- Consumes: `withVault`, Task 1 runner methods, Task 3 helpers, `parseConfig`, `serializeConfig`, `writeAtomic`, `summarize`.
- Produces:

```ts
export type PullResult =
	| { kind: 'up-to-date' }
	| { kind: 'pulled'; from: string; commits: number; fastForward: boolean; summary: string; copies: string[] }
	| { kind: 'outside-conflicts'; from: string; outside: string[]; copies: string[] };
export function pullVault(ctx: OpContext, git: GitRunner): Promise<PullResult>;
```

- Order inside `withVault` (op lock held throughout):
  1. `scan.state !== 'locked'` -> `NOT_LOCKED`.
  2. `repo = git.repo()`; `from = repo.pullFrom` or `NO_UPSTREAM`. `git.changes()` non-empty -> `UNCOMMITTED`.
  3. `git.fetch()`. `behind = countBetween('HEAD', from)`; 0 -> `{ kind: 'up-to-date' }`. `ahead = countBetween(from, 'HEAD')`.
  4. When `ahead > 0`: `theirs = git.readFile(from, CONFIG_PATH, CONFIG_MAX)`; if it parses with kdf and check that differ from this vault's (the config's kdf, else the headers' `scan.kdfGroups[0]`; check only when the config has one) -> `CANT_MERGE` reason `'password'`. A theirs that doesn't parse (a newer StillCrypt, damaged) skips this check (decision 7). Nothing has been merged at this point. With `ahead` 0 the merge is a fast-forward and needs no check.
  5. `before = git.head()`; `git.merge(from, 'StillCrypt: merge <from>')`.
  6. Conflicts (from here on, any throw runs `git.abortMerge()` before rethrowing). For each unmerged vault path: `stillcrypt.json` with both sides -> `mergeConfig(stage 1 or null, stage 2, stage 3)`; any conflict, or a stage that doesn't parse, -> abort and `CANT_MERGE` with those fields (decision 6); else `writeAtomic` the merged bytes and `stagePaths`; any other path with both sides -> `keepBoth(path, await copyName(path, taken))`; only one side -> `takeSide` of that side. If `outside` is non-empty, stop here: the vault's resolutions stay staged, the merge stays in progress, and the result is `outside-conflicts` (decision 2). Otherwise `git.commit('StillCrypt: merge <from>, <n> conflict cop(y|ies)', body)` with one `C <copy>` line per copy (and `S stillcrypt.json` when it was merged).
  7. `summary = summarize(git.changesBetween(before, 'HEAD'))` for a fast-forward, '' otherwise; `commits` = behind.
- `tests/helpers/devices.ts`: `twoDevices()` returns `{ remote, a, b }` where `a` and `b` are vault folders (git sandbox isolation, user config set), `a` locked with `PASSWORD` through `lockVault(nodeFileStore(a))`, committed with `commitVault` and pushed, `b` a clone of it. Helpers: `commitAll(dir, msg)`, `push(dir)`, `copyCipher(dir, from, to)` (copy one locked file's bytes over another: a valid locked note with different content, since the path isn't bound into the encryption).

- [ ] **Step 1: Failing tests** in `tests/node/pull.test.ts` (real git and the node store):
  - `refuses an unlocked vault`, `refuses uncommitted changes`, `refuses a branch with nothing to pull from`
  - `nothing new: up-to-date, no merge`
  - `fast-forward: the other device's files arrive, summary counts them`
  - `different files changed on both sides: a merge commit with both`
  - `the same note changed on both: this device's stays, the other's is the copy` (bytes of `Home (remote conflict).md` equal B's `Home.md`; two parents; no `MERGE_HEAD`; unlocking A decrypts the copy)
  - `a copy name already taken gets (remote conflict 2)`
  - `changed here, deleted there keeps the change` and the reverse
  - `an out-of-scope plaintext conflict becomes a copy too` (`.gitignore`)
  - `stillcrypt.json: a setting changed on one side is taken, and different settings changed on each side both arrive`
  - `stillcrypt.json: the same setting changed differently on both sides can't merge: CANT_MERGE names it, merge undone, nothing changed`
  - `the other device changed the password and this one has nothing new: fast-forward, every file under the new salt, the vault still locked`
  - `the other device changed the password and both have new commits: CANT_MERGE before merging` (A's HEAD, files and `MERGE_HEAD` unchanged)
  - `this device changed the password and the other kept committing: stops too`
  - `a failed resolution aborts the merge` (runner wrapped so `keepBoth` throws; HEAD, files unchanged, no `MERGE_HEAD`)
  - `a conflict outside the vault folder: the vault's conflicts are resolved and staged, the outside one stays unmerged, the merge stays in progress` (vault in a subfolder of the repo; result `outside-conflicts` names it)
  - `unrelated histories are refused with git's message, nothing changed`
  - `holds the op lock during the merge` (wrapped `merge` sees `.stillcrypt/op.lock`)
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS; `npm test`.

### Task 5: discardVault and restoreConfig

**Files:**
- Modify: `src/core/errors.ts` (`NO_COMMITS`, `TRASH_FAILED`, `CONFIG_PRESENT`, `NOT_IN_HISTORY`, `CONFIG_MISMATCH`)
- Create: `src/core/ops/discard.ts`, `src/core/ops/restore-config.ts`, `tests/node/discard.test.ts`, `tests/node/restore-config.test.ts`

**Interfaces:**

```ts
export type DiscardResult = { kind: 'nothing' } | { kind: 'discarded'; changes: GitChange[] };
export function discardVault(ctx: OpContext, git: GitRunner, trash: (path: string) => Promise<void>): Promise<DiscardResult>;
export function restoreConfig(ctx: OpContext, git: GitRunner): Promise<{ sha: string }>;
```

- Both take the op lock and refuse a journal (`RECOVERY_NEEDED`), like `saveVaultSettings`; scan problems don't block them (each can be the fix).
- `discardVault`: `repo.hasCommits` false -> `NO_COMMITS`; `changes()` empty -> `nothing`; every `A` path goes to `trash` first, in order (a throw -> `TRASH_FAILED` naming the path, Git untouched); then `discardTracked()`.
- `restoreConfig`: stillcrypt.json present -> `CONFIG_PRESENT`; `lastCommitted(CONFIG_PATH, CONFIG_MAX)` null -> `NOT_IN_HISTORY`; parse it (BAD_CONFIG / NEWER_CONFIG as they come); locked files whose salt or iterations differ from it (or it has no kdf) -> `CONFIG_MISMATCH`; else `writeAtomic`.

- [ ] **Step 1: Failing tests:** discard on a locked vault restores a changed file, a deleted file, unstages and trashes a new staged file and an untracked one (the fake trash records paths and removes the files), leaves ignored files; on an unlocked vault the files go back to the committed ciphertext and `readStatus` says `locked`; nothing -> `nothing`; unborn -> `NO_COMMITS`; trash failure -> `TRASH_FAILED` and the changed file is still changed; vault in a subfolder leaves `../other.md` changed. Restore: deleted and committed -> restored from the parent commit, bytes equal; never committed -> `NOT_IN_HISTORY`; present -> `CONFIG_PRESENT`; a version under another salt with locked files -> `CONFIG_MISMATCH`, nothing written.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS; `npm test`.

### Task 6: Git status, cards and the session

**Files:** Modify `src/plugin/git-status.ts`, `tests/plugin/git-status.test.ts`, `src/plugin/notices.ts`, `tests/plugin/notices.test.ts`, `src/plugin/session.ts`, `src/plugin/messages.ts`, `tests/plugin/session-git.test.ts`, `tests/plugin/messages.test.ts`

**Interfaces:**
- `GitStatus` (`repo` kind) gains `configInHistory: { sha: string; date: string } | null` (looked for only when stillcrypt.json is missing; failures -> null), and `gitattributes` becomes `{ state; missing }`.
- `hardGitReason(g, p)`: the M5a reasons up to and including "Finish the interrupted operation first." (no lock check). `gitReason` = that, else `Lock the vault first. Commit, pull and push work only on a locked vault.` when not `locked`.
- `pullReason(g)`: no remotes `This repository has no remote to pull from.`; `pullFrom` null `This branch has no upstream branch to pull from.`; changes `Commit your changes first. Pull works only when nothing in the vault is waiting to be committed.`
- `discardReason(g, p)`: `hardGitReason`, else panel state `recovering` -> `Finish the interrupted operation first.`, else `hasCommits` false -> `Nothing to go back to: this branch has no commits yet.`
- `Notice` gains `action?: { kind: 'restore-config' }` with `actionLabel: string`; new `NoticeId` `'conflict-copies'`.
- Cards (exact copy):
  - `gitNoticesFor(g, historyDismissed, copies: string[])`, order: conflict-copies, trash, history, gitattributes.
    - conflict-copies (warn, closable): title `<n> file was changed on both devices` / `<n> files were changed on both devices`, body `This device's version stays as it is. The other device's version is saved as a separate note in the same folder, named '<name> (remote conflict)'. Both stay encrypted: unlock to compare them, keep what you want, and delete the copy.`, list the copies.
    - gitattributes: title `Add a line to .gitattributes` (one missing) / `Add lines to .gitattributes`; body `This vault's .gitattributes has rules of its own, so StillCrypt didn't change it. Add these lines so Git never changes the line endings of encrypted files, and never writes conflict markers into stillcrypt.json:` (one missing: `Add this line so ...`); list = missing lines.
  - `noticesFor` context gains `configInHistory`: the no-config card gets the paragraph `Commit <sha> from <date> still has it.` and action `Restore from Git`.
- Session: `new VaultSession(store, host, git, trash?: (path: string) => Promise<void>)`; `OpName` gains `'pull' | 'discard'`.

```ts
export type PullOutcome = PullResult | { kind: 'error'; message: string };
export type DiscardOutcome = { kind: 'nothing' } | { kind: 'discarded'; summary: string | null } | { kind: 'error'; message: string };
pull(onPhase: (phase: string) => void): Promise<PullOutcome>;   // phases `Fetching from <from>`, then `Merging <from>`
discard(): Promise<DiscardOutcome>;                              // summary null when the vault wasn't locked
restoreConfig(): Promise<{ kind: 'restored'; sha: string } | { kind: 'error'; message: string }>;
```

  All exclusive (one at a time with everything else); `trash` missing -> discard errors with `StillCrypt can't reach the system trash here, so nothing was discarded.`
- `describeError` copy: `NOT_LOCKED` -> `Lock the vault first. Commit, pull and push work only on a locked vault.`; `NO_UPSTREAM` -> `This branch has no upstream branch to pull from.`; `UNCOMMITTED` -> the pullReason copy; `CANT_MERGE` -> `Pull can't merge this automatically: <reason>. Nothing was changed. Merge it yourself the standard Git way, outside StillCrypt.` where reason is `this vault and <from> use different passwords, and both have new commits` or `the <names> in stillcrypt.json <was|were> changed differently on both devices` (names: `scope rules`, `attachments setting`, `links setting`, `tags setting`, joined with `, ` and a final ` and `); `NO_COMMITS` -> the discardReason copy; `TRASH_FAILED` -> `Couldn't move <path> to the system trash, so nothing else was discarded.`; `CONFIG_PRESENT` -> `stillcrypt.json is already there.`; `NOT_IN_HISTORY` -> `No commit has stillcrypt.json.`; `CONFIG_MISMATCH` -> `That version uses a different password than the locked files, so it wasn't restored.`; any other git error in pull -> `Git said: <msg>` plus ` The pull was undone.` when an abort ran.

- [ ] **Step 1: Failing tests:** every reason in precedence order; `pullReason` and `discardReason` cases (discard usable while `unlocked` and `mixed`, greyed while `recovering` and on an unborn branch); `configInHistory` only read when the config is missing; each card's copy, singular and plural, and card order; **double click** on pull and discard (second call returns the busy message; one `fetch` / one `discardTracked` in `calls`); pull while unlocked -> the NOT_LOCKED copy; pull with changes -> the UNCOMMITTED copy; discard on an unlocked memory vault -> `summary` null; discard while locked -> the summary text; no trash -> that copy; each new `describeError` copy.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS; `npm test`.

### Task 7: The panel, wiring, e2e and docs

**Files:**
- Modify: `src/plugin/main.ts` (pass `trash = async (p) => { if (!(await adapter.trashSystem(p))) throw new Error(p) }`; check the method name in `obsidian.d.ts` first), `src/plugin/panel-view.ts`, `styles.css`
- Create: `tests/e2e/specs/git-pull.e2e.ts`; Modify: `tests/e2e/helpers.ts`, `docs/manual-test-checklist.md`, `README.md`, `docs/superpowers/plans/2026-12-26-stillcrypt-roadmap.md` (after the maintainer commits)

**Interfaces:** the mockup's Git section:
- Buttons `button.stillcrypt-commit`, `button.stillcrypt-pull`, `button.stillcrypt-push` in that order, then a full-width `button.stillcrypt-discard` (`Discard changes`, red text, outlined). Commit and Push greyed by `gitReason` (tooltip on the wrapper as in M5a); Pull by `gitReason || pullReason` on its own wrapper; Discard by `discardReason` on its own wrapper, so it stays usable while unlocked.
- Discard confirmation: an Obsidian `Modal`, title `Discard changes?`, text as the spec (locked: `Discard <summary>? Changed and deleted files go back to the last commit; added files go to the system trash. Changes can't be brought back.`; otherwise `Discard every change since the last commit? The vault goes back to the last commit and ends up locked. Notes changed or deleted since then are lost, and new notes go to the system trash as plaintext. Changes can't be brought back.`), buttons `Cancel` and `Discard` (`mod-warning`). No changes -> `Notice('Nothing to discard.')` without the modal.
- Pull and Discard run inside `guarded()` (open notes saved, closed and reopened). Progress: busy labels `Pulling...`, `Discarding...`; phase from `onPhase` (Discard: `Discarding changes`); no count; full bar; Cancel hidden; footnote `Git is running. Open notes were saved and closed, and reopen when this finishes.`, plus ` The vault stays locked.` for Pull.
- Results (Obsidian `Notice`): `Already up to date.`; fast-forward `Pulled <n> commit(s) from <from>: <summary>.` (`Pulled <n> commit(s) from <from>.` when the summary is empty); merge `Merged <n> commit(s) from <from>.` + ` <k> file(s) became conflict copies.`; discard `Discarded <summary>.` or `Discarded every change since the last commit. The vault is back at the last commit.`; restore `Restored stillcrypt.json from commit <sha>. Commit it to keep it.` Errors go to `.stillcrypt-git-msg` in red.
- Outside conflicts (decision 2): red `.stillcrypt-git-msg`, `Files outside the vault folder conflict: <paths>. StillCrypt handled the vault's own files; resolve these in a terminal, then commit the merge.`, plus the conflict-copies card for what it did resolve.
- The panel keeps the last pull's `copies` for the card until it is closed or the next pull.
- Card actions draw a `button` in the card (`Restore from Git` -> `session.restoreConfig()`).
- e2e `git-pull.e2e.ts` (the "other device" is a clone in `os.tmpdir()`, driven with `execFileSync('git', ...)`; its edits copy one locked file's bytes over another, so no password is needed outside Obsidian):
  - `Pull is greyed while there are uncommitted changes`
  - `pull fast-forwards the other device's commit` (file bytes match)
  - `a note changed on both devices becomes a conflict copy and the merge is committed` (copy exists, `git rev-parse HEAD^2` works, card lists it)
  - `discard while locked restores a changed note` (no untracked files: nothing goes to the real trash)
  - `discard while unlocked asks, then leaves the vault locked` (a changed tracked note only)
- [ ] **Step 1:** Write the e2e spec; `npm run test:e2e -- --spec tests/e2e/specs/git-pull.e2e.ts` -> FAIL.
- [ ] **Step 2:** Implement the panel, wiring and CSS from the mockup.
- [ ] **Step 3:** The new spec PASSES; `npm run test:e2e` (all specs) PASSES.
- [ ] **Step 4:** Docs: manual checklist gets Pull (nothing new, new commits, conflict copy, different settings on each side merging, the same setting on both stopping, a password change on the other device fast-forwarding, the different-password stop), Discard (locked, unlocked, nothing to discard, an untracked file goes to the system trash), Restore stillcrypt.json, and the two-line `.gitattributes` card; README's Git part describes M5b; roadmap row after the maintainer commits.

## Closing checks

- `npm test`, `npm run lint`, `npm run typecheck`, `npm run build`, `npm run build:tools` -> clean.
- `reference/python/.venv/bin/python -m pytest -q reference/python` -> pass (untouched, sanity).
- `E2E_VERSION=all npm run test:e2e` -> every spec on 1.13.4 and 1.16.2 passes.
- ASCII checks from memory `ascii-only.md` -> no output.
- One Opus whole-change review (superpowers:requesting-code-review's code-reviewer.md), with this plan's Review Focus and Decisions.
- Dry run in the kept copy a kept dry-run copy outside the repository (vault and its local bare `remote.git`, no URL): install the build, add a second clone of `remote.git` next to it as the "other device", and let the maintainer try Pull, a conflict copy, the can't-merge stop, Discard and Restore.
