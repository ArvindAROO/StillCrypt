# M5a: Commit and push from the panel - Implementation Plan

**Status:** Done in commit ef39373 (2026-12-31).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Git section in the side panel with separate Commit and Push buttons that work only on a Locked vault, plus the `.trash/`, plaintext-history and `.gitattributes` cards inside it.

**Architecture:** Core gets a `GitRunner` port and a `commitVault` operation that holds the op lock from the scan to the commit and checks what is staged in the index, not the disk. `src/node/git-runner.ts` implements the port with `simple-git`, which runs the user's own `git`. The plugin layer reads a `GitStatus` (no obsidian import, unit-tested with the memory store and a fake runner), the session runs commit and push one at a time with everything else, and the panel draws the section from the approved mockup. Git never locks or unlocks.

**Tech Stack:** TypeScript strict, `simple-git` 4.3.0 (new, bundled into `main.js`), vitest, WebdriverIO + wdio-obsidian-service (existing e2e).

**Spec:** `docs/superpowers/specs/2026-12-26-stillcrypt-design.md`, section 12 and its "M5a decisions" part. Mockup (approved 2026-12-31): `docs/superpowers/mockups/2026-12-28-m4-side-panel.html`, the Git section.

## Global Constraints

- ASCII only in code, comments and Markdown (memory `ascii-only.md`); run its check before handoff.
- Never load the whole vault into memory: every file is its own event. Staged blobs are read one at a time.
- `src/core/` has no `obsidian` or Node imports (the lint boundary enforces it). `simple-git` is imported only in `src/node/`.
- `simple-git` pinned exactly to `4.3.0`; `debug` pinned to `4.4.3` through npm `overrides`; no `^` or `~` on either. `.npmrc` keeps `ignore-scripts=true`.
- Git runs with `GIT_TERMINAL_PROMPT=0` and `GIT_OPTIONAL_LOCKS=0` added to the inherited environment, arguments only (no shell), and a timeout on every call (120 s for push, 30 s for the rest).
- The plugin makes no network requests itself; push is the user's `git`.
- **Nothing reaches a real remote** (2026-12-31): tests and the dry run push only to bare repositories in local temporary folders. Never add a URL remote, never push the StillCrypt repository.
- Git never locks or unlocks. Commit and Push are enabled only while the panel state is `locked`.
- Messages never contain note contents, passwords or keys (ENC-8); they name paths at most. Git's own error text is shown as git wrote it.
- e2e specs never write the vault's `main.js`, `manifest.json` or `styles.css` (hard links to the repo's files).
- Copy is exactly as written below (it matches the design doc and the mockup). Sentence case.

## Review Focus

1. **A note created between the scan and `git add`** (a race the maintainer treats as never minor): the index check in `commitVault` must refuse it and unstage it. Test: the fake runner's `addAll` stages a plaintext in-scope blob that the scan never saw.
2. **Vault inside a bigger repository**: paths from git are repo-relative and must become vault-relative, and only the vault folder is staged. Files the user staged outside it are their business and are not checked. Test: real-git integration test with the vault in a subfolder.
3. **File names with spaces, non-ASCII and leading dashes**: every git call uses `-z` output and passes paths after `--` or as `:path`. Test: integration test with `Daily/2026 12 31.md` and a non-ASCII name (allowed in test files by the ASCII rule).
4. **Git missing, or a fresh `git init` with no commits** (unborn branch): status must not throw; Commit works; Push is greyed with nothing to push. Tests: integration tests with `PATH` emptied, and with an unborn branch.
5. **A double click on Commit or Push**: the second click must not start a second git run. Test: session test calling `commit()` twice without awaiting; the second returns the busy message.

---

### Task 1: Add simple-git, pinned

**Files:**
- Modify: `package.json`, `package-lock.json`
- Create: `tests/lint/deps.test.ts`

**Interfaces:**
- Produces: `simple-git` importable from `src/node/`.

- [ ] **Step 1: Write the failing test** `tests/lint/deps.test.ts`

```ts
it('pins simple-git and debug exactly', () => {
	const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
	expect(pkg.dependencies['simple-git']).toBe('4.3.0');
	expect(pkg.overrides.debug).toBe('4.4.3');
	const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
	expect(lock.packages['node_modules/simple-git'].version).toBe('4.3.0');
	expect(lock.packages['node_modules/debug'].version).toBe('4.4.3');
});
```

- [ ] **Step 2: Run it.** `npx vitest run tests/lint/deps.test.ts` -> FAIL (no simple-git).
- [ ] **Step 3: Install.** Add `"overrides": { "debug": "4.4.3" }` to `package.json`, then `npm install --save-exact simple-git@4.3.0`. Read `npm ls simple-git debug --all` and confirm the tree is simple-git 4.3.0, `@kwsites/file-exists` 1.1.1, `@kwsites/promise-deferred` 1.1.1, `@simple-git/argv-parser` 3.1.3, `@simple-git/args-pathspec` 1.0.4, debug 4.4.3, and nothing else new. Confirm none has an `install`/`postinstall` script (`npm view <pkg>@<ver> scripts`).
- [ ] **Step 4: Run it.** Expected: PASS. Then `npm test` -> all pass.
- [ ] **Step 5: Commit** (the maintainer commits; leave staged changes for the end-of-milestone message).

### Task 2: Core Git port, change summary and commit message

**Files:**
- Modify: `src/core/ports.ts`
- Create: `src/core/git/changes.ts`, `tests/core/git/changes.test.ts`, `tests/helpers/fake-git.ts`

**Interfaces:**
- Produces, in `src/core/ports.ts`:

```ts
export interface GitChange { code: 'M' | 'A' | 'D'; /** vault-relative POSIX */ path: string }
export interface GitRepo {
	/** null when no branch is checked out (detached HEAD) */
	branch: string | null;
	/** a merge, rebase, cherry-pick or revert is in progress */
	operation: boolean;
	remotes: string[];
	/** e.g. 'origin/main'; null when the branch has none */
	upstream: string | null;
	/** commits on HEAD not on the upstream (or, with no upstream, not on any remote); 0 when HEAD is unborn */
	ahead: number;
}
export interface GitRunner {
	/** False when git can't be run (not installed, not on PATH). Never throws. */
	installed(): Promise<boolean>;
	/** Null when the vault folder isn't inside a Git repository. */
	repo(): Promise<GitRepo | null>;
	/** Working-tree changes under the vault folder against HEAD; untracked files count as 'A'; renames off. */
	changes(): Promise<GitChange[]>;
	/** What `git commit` would record under the vault folder, renames off. */
	staged(): Promise<GitChange[]>;
	isIgnored(path: string): Promise<boolean>;
	/** Commits that touched the vault folder before the first commit that added stillcrypt.json (all of them if none did). */
	commitsBeforeSetup(): Promise<number>;
	/** git add -A for the vault folder only. */
	addAll(): Promise<void>;
	/** Up to maxBytes of a staged file's content, and its full staged size. */
	stagedHead(path: string, maxBytes: number): Promise<{ head: Uint8Array; size: number }>;
	unstage(paths: string[]): Promise<void>;
	/** Commits the index; returns the short hash. */
	commit(subject: string, body: string): Promise<string>;
	/** Pushes to the upstream, or with none sets origin/<branch> as upstream. Resolves to the target, e.g. 'origin/main'. */
	push(): Promise<string>;
}
```

- Produces, in `src/core/git/changes.ts`:
  - `summarize(changes: GitChange[]): string`: `"3 changed, 1 added, 1 deleted"`, parts with 0 left out, order changed/added/deleted; `''` for none.
  - `commitMessage(changes: GitChange[]): { subject: string; body: string }`: subject `StillCrypt: <summarize>`; body one line per change, `<code> <path>`, in the given order, joined with `\n`.
- Produces, in `tests/helpers/fake-git.ts`: `fakeGit(store: MemoryStore, opts?): FakeGit`, a `GitRunner` over the memory store whose `addAll` snapshots the store's files into an index map, `stagedHead` reads from that index, `commit` records `{subject, body}` and returns `'abc1234'`, with knobs: `installed`, `repo` (a `GitRepo` or null), `ignored: string[]`, `beforeSetup: number`, `onAdd?: () => void` (runs inside `addAll` before the snapshot), `pushResult` / `pushError`, and call logs `calls: string[]`.

- [ ] **Step 1: Failing tests** in `tests/core/git/changes.test.ts`:
  - `summarize([M a, M b, M c, A d, D e])` -> `'3 changed, 1 added, 1 deleted'`; `summarize([A x])` -> `'1 added'`; `summarize([])` -> `''`.
  - `commitMessage([M 'Home.md', A 'Daily/2026 12 31.md'])` -> `{ subject: 'StillCrypt: 1 changed, 1 added', body: 'M Home.md\nA Daily/2026 12 31.md' }`.
- [ ] **Step 2:** `npx vitest run tests/core/git` -> FAIL (module missing).
- [ ] **Step 3:** Implement the port types, `changes.ts` and `fake-git.ts`.
- [ ] **Step 4:** Tests PASS; `npm run typecheck` clean.

### Task 3: .gitattributes

**Files:**
- Create: `src/core/txn/gitattributes.ts`, `tests/core/txn/gitattributes.test.ts`

**Interfaces:**
- Produces:
  - `export type GitattributesState = 'ok' | 'missing' | 'other-rules'`
  - `readGitattributes(store: FileStore): Promise<GitattributesState>`: `ok` when a line, trimmed and without a trailing `\r`, equals `* -text`; `missing` when there is no `.gitattributes`; `other-rules` when it exists without that line.
  - `ensureGitattributes(store: FileStore): Promise<GitattributesState>`: writes `* -text\n` through `writeAtomic` when missing and returns `'ok'`; never edits an existing file; returns its state.

- [ ] **Step 1: Failing tests:** missing -> file becomes exactly `* -text\n`, returns `ok`; `"* -text\r\n"` -> `ok`, unchanged; `"*.png binary\n"` -> `other-rules`, unchanged bytes; `"  * -text  \n"` -> `ok`; read-only check of `readGitattributes` never writes (memory store `mutations` stays 0).
- [ ] **Step 2:** FAIL. **Step 3:** implement (pattern of `src/core/txn/gitignore.ts`). **Step 4:** PASS.

### Task 4: commitVault

**Files:**
- Modify: `src/core/errors.ts` (codes `NOT_LOCKED`, `STAGED_PLAINTEXT`)
- Create: `src/core/ops/commit.ts`, `tests/core/ops/commit.test.ts`

**Interfaces:**
- Consumes: `withVault` (prepare.ts), `GitRunner`, `ensureGitattributes`, `commitMessage`, `compileScope`, `isAlwaysExcluded`, `isLocked`, `peekKdfParams`, `KDF_PROBE_BYTES`, `MAX_ENCRYPT_BYTES`.
- Produces:

```ts
export type CommitResult =
	| { kind: 'nothing' }
	| { kind: 'committed'; sha: string; subject: string; /** in-scope plaintext over 100 MiB that was committed as it is */ tooLarge: string[] };
export function commitVault(ctx: OpContext, git: GitRunner): Promise<CommitResult>;
```

Order inside `withVault` (op lock held throughout; `withVault` already refuses a journal or scan problems):
1. `scan.state !== 'locked'` -> `StillCryptError('NOT_LOCKED', 'lock the vault first')`.
2. `ensureGitattributes(store)`.
3. `git.addAll()`, then `staged = git.staged()`; empty -> `{ kind: 'nothing' }`.
4. For each staged `A`/`M` entry whose path is not always-excluded and is in scope (`compileScope(config).kindOf(path)`): `stagedHead(path, KDF_PROBE_BYTES)`. Passes if `isLocked(path, head)` and `peekKdfParams(path, head)` doesn't throw. Otherwise passes only when `size > MAX_ENCRYPT_BYTES` (collected as `tooLarge`). Failures -> `git.unstage(failures)`, then `STAGED_PLAINTEXT` with those paths.
5. `commitMessage(staged)` -> `git.commit(subject, body)` -> `{ kind: 'committed', sha, subject, tooLarge }`.

- [ ] **Step 1: Failing tests** (memory store locked with the existing helpers in `tests/helpers/ops.ts`, plus `fakeGit`):
  - `refuses an unlocked vault with NOT_LOCKED and never calls git add`
  - `refuses a mixed vault` (one plaintext note added after lock)
  - `refuses while a journal exists` (RECOVERY_NEEDED, from withVault)
  - `writes .gitattributes before git add` (`calls` order: `.gitattributes` exists when `addAll` runs)
  - `nothing staged gives nothing and no commit`
  - `commits with the path-only message` (subject `StillCrypt: 2 changed`, body lists both paths)
  - `a plaintext note created between the scan and git add is unstaged and refused` (`onAdd` puts `New.md` plaintext into the store; result `STAGED_PLAINTEXT` with `paths` `['New.md']`; `unstage` called with `['New.md']`; no commit)
  - `a note whose header only looks locked is refused` (container marker with a cut-short header staged)
  - `out-of-scope plaintext is committed` (`Public/About.md` with scope exclude `Public/**`)
  - `in-scope plaintext over 100 MiB is committed and reported` (memory store `sizes` option makes it large; fake `stagedHead` reports that size)
  - `deleted files are not read` (`D` entry; `stagedHead` never called for it)
  - `holds the op lock while git runs` (inside `onAdd`, `store.exists('.stillcrypt/op.lock')` is true)
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS; `npm test` all pass.

### Task 5: The simple-git runner

**Files:**
- Create: `src/node/git-runner.ts`, `tests/node/git-runner.test.ts`

**Interfaces:**
- Produces: `nodeGitRunner(vaultPath: string, opts?: { env?: Record<string, string> }): GitRunner`.
- Built on `simpleGit({ baseDir: vaultPath, timeout: { block: 30_000 } })` with `.env({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...opts.env })`; push uses its own instance with `block: 120_000`. `raw([...])` with fixed arguments; every path after `--` or as `:<repo-path>`.
- Commands (repo paths become vault-relative by stripping `git rev-parse --show-prefix`):
  - `installed`: `version()`'s `installed`; any throw -> false.
  - `repo`: `rev-parse --is-inside-work-tree` (throw -> null); branch `symbolic-ref -q --short HEAD` (fails -> null); operation: any of `MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `rebase-merge/`, `rebase-apply/` exists in `rev-parse --absolute-git-dir`; remotes `remote`; upstream `rev-parse --abbrev-ref --symbolic-full-name @{u}` (fails -> null); ahead `rev-list --count @{u}..HEAD`, or with no upstream `rev-list --count HEAD --not --remotes`, 0 when `rev-parse -q --verify HEAD` fails.
  - `changes`: `status --porcelain=v1 -z -uall --no-renames -- .`: `??`/`A` -> A, `D` in either column -> D, else M.
  - `staged`: `diff --cached --name-status -z --no-renames -- .` (unborn HEAD works with `--cached`).
  - `isIgnored`: `check-ignore -q -- <path>` exit 0 -> true, 1 -> false.
  - `commitsBeforeSetup`: oldest of `log --format=%H --diff-filter=A -- stillcrypt.json`; none -> `rev-list --count HEAD -- .`; else `rev-list --count <oldest>~1 -- .` (root commit -> 0); unborn HEAD -> 0.
  - `addAll`: `add -A -- .`. `unstage`: `reset -q -- <paths>`, or with an unborn HEAD `rm --cached -q -- <paths>`.
  - `stagedHead`: `cat-file -s :<repo-path>` and `cat-file blob :<repo-path>` via `showBuffer`/`raw` buffer, sliced to maxBytes.
  - `commit`: `commit -q -m <subject> -m <body>` then `rev-parse --short HEAD`.
  - `push`: upstream set -> `push`; else `push -u origin <branch>`; resolves to the target name.
- Git errors are rethrown as `Error(stderr.trim())` so the panel shows git's words.

- [ ] **Step 1: Failing integration tests** (real git in `mkdtemp` folders; each test repo sets `user.name`, `user.email`, `commit.gpgsign false`; `opts.env` sets `GIT_CONFIG_GLOBAL` to an empty temp file and `GIT_CONFIG_NOSYSTEM=1`):
  - `installed is false when git can't be found` (`env: { PATH: '' }`)
  - `repo is null outside a repository`
  - `a fresh repository: branch, no remotes, nothing ahead` (unborn: `ahead` 0, `commitsBeforeSetup` 0, commit works)
  - `changes and staged use vault paths, with spaces and non-ASCII names` (vault = repo root)
  - `vault in a subfolder: paths are vault-relative and addAll stages only the vault` (a changed `../other.md` stays unstaged)
  - `stagedHead reads the index, not the disk` (stage, then change the file on disk)
  - `isIgnored follows .gitignore` (`.trash/` ignored and not)
  - `commitsBeforeSetup counts commits before stillcrypt.json was added` (2 commits, then one adding it -> 2; none added -> all)
  - `operation is true during a merge conflict`
  - `push sets the upstream the first time, then ahead is 0` (bare remote in a temp folder as `origin`)
  - `a rejected push throws git's message` (remote ahead)
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS on macOS; `npm run build` then check `main.js` size and that it still contains no tooling references (existing test).

### Task 6: Git status, reasons and cards for the panel

**Files:**
- Create: `src/plugin/git-status.ts`, `tests/plugin/git-status.test.ts`
- Modify: `src/plugin/plugin-data.ts` (+`historyDismissed: boolean`, default false), `tests/plugin/plugin-data.test.ts`, `src/plugin/notices.ts` (+`gitNoticesFor`), `tests/plugin/notices.test.ts`

**Interfaces:**
- Produces:

```ts
export type GitStatus =
	| { kind: 'no-git' }
	| { kind: 'no-repo' }
	| { kind: 'repo'; repo: GitRepo; changes: GitChange[]; trashExposed: boolean; gitattributes: GitattributesState; plaintextHistory: number };
export function readGitStatus(store: FileStore, git: GitRunner, opts: { skipHistory: boolean; history: number | null }): Promise<GitStatus>;
export function gitReason(g: GitStatus, panel: { state: PanelState | null; busy: boolean; conflict: boolean }): string; // '' when usable
export function pushReason(g: GitStatus): string; // '' when Push can run (gitReason checked separately)
export function gitHeadline(g: GitStatus): string; // the summary's sub text
export function gitFirstLine(g: GitStatus): string; // the line above the buttons when usable
```

- `trashExposed`: `.trash` is a folder (`store.stat`) and `!git.isIgnored('.trash/')`. `plaintextHistory`: `opts.history` when given (cached by the session), 0 when `skipHistory`, else `git.commitsBeforeSetup()`.
- Exact copy:
  - `gitReason`, in this order: no-git `Git isn't installed on this computer, or StillCrypt can't find it.`; no-repo `This vault isn't in a Git repository.`; operation `Finish the merge or rebase in progress first.`; branch null `No branch is checked out.`; busy `Wait for the current operation to finish.`; conflict `Finish the interrupted operation first.`; state not `locked` `Lock the vault first. Commit and push work only on a locked vault.`
  - `pushReason`: no remotes `This repository has no remote to push to.`; no upstream and no `origin` `This branch has no upstream branch to push to.`; ahead 0 with upstream `Nothing to push: every commit is already on <upstream>.`; ahead 0 without upstream `Nothing to push.`
  - `gitHeadline`: no-git/no-repo `not available`; operation `<branch>, merge in progress`; branch null `no branch checked out`; no remotes `<branch>, no remote`; upstream and ahead n>0 `<branch>, n commit(s) ahead of <upstream>`; upstream and 0 `<branch>, up to date with <upstream>`; no upstream `<branch>, not pushed yet`.
  - `gitFirstLine`: changes -> `<summarize>. Only this vault's folder is committed.`, none -> `Nothing to commit.`; then, when ahead n>0 and there is a remote, ` n commit(s) to push.`
  - `gitNoticesFor(g: GitStatus, historyDismissed: boolean): Notice[]` with new `NoticeId`s `'trash' | 'history' | 'gitattributes'`, all closable, in that order:
    - trash (warn): title `Deleted notes in .trash/ aren't encrypted`, body `Obsidian keeps deleted notes there as plaintext, and Git will commit them. Add .trash/ to this vault's .gitignore, or empty the trash.`
    - history (warn), when `plaintextHistory > 0` and not dismissed: title `Earlier commits are still readable`, body `This repository has <n> commit(s) from before StillCrypt was set up. The notes in them stay readable on the remote and in every clone; encryption protects new commits only. To remove them, rewrite the history or start a new repository.`
    - gitattributes (info), when `other-rules`: title `Add a line to .gitattributes`, body `This vault's .gitattributes has rules of its own, so StillCrypt didn't change it. Add this line so Git never changes the line endings of encrypted files:` with list `['* -text']`.

- [ ] **Step 1: Failing tests:** one test per reason in order of precedence (a no-git status with state unlocked gives the no-git text); each `pushReason` case; each headline case including singular `1 commit ahead`; first line with and without changes and pushes; `readGitStatus` with `.trash/` present-and-ignored, present-and-not, absent; `skipHistory` never calls `commitsBeforeSetup`; each card's copy and that history hides when dismissed; plugin-data parses `historyDismissed` and defaults it.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.

### Task 7: Session: git status, commit, push

**Files:**
- Modify: `src/plugin/session.ts`, `tests/plugin/session.test.ts`, `src/plugin/messages.ts`, `tests/plugin/messages.test.ts`

**Interfaces:**
- Consumes: `commitVault`, `readGitStatus`, `GitRunner`.
- Produces: `new VaultSession(store, host, git: GitRunner | null)`; `OpName` gains `'commit' | 'push'`;

```ts
export type CommitOutcome = { kind: 'nothing' } | { kind: 'committed'; sha: string; subject: string; tooLarge: string[] } | { kind: 'error'; message: string };
export type PushOutcome = { kind: 'pushed'; commits: number; target: string } | { kind: 'push-failed'; gitSays: string } | { kind: 'error'; message: string };
gitStatus(opts: { skipHistory: boolean }): Promise<GitStatus>;   // no-git when git is null; caches `installed` once true and the history count until a commit
commit(): Promise<CommitOutcome>;                                 // exclusive; clears the history cache
push(): Promise<PushOutcome>;                                     // exclusive; re-reads repo(), refuses ahead 0 with 'Nothing to push.'
```

- `describeError` additions: `NOT_LOCKED` -> `Lock the vault first. Commit and push work only on a locked vault.`; `STAGED_PLAINTEXT` -> `These files would have been committed as plaintext, so nothing was committed: <paths>. Lock the vault and try again.`; any other non-StillCrypt error from a git call in `commit()` -> `Git said: <message>`.

- [ ] **Step 1: Failing tests:** commit on a locked memory vault with `fakeGit` -> committed with subject; commit while unlocked -> the NOT_LOCKED copy; nothing -> `nothing`; a git error in commit -> `Git said: ...`; push success -> `pushed` with commits = ahead before; push error -> `push-failed` with git's text; **double click**: `const a = s.commit(); const b = await s.commit();` -> `b` is the busy message, then `await a` commits once (`fake.calls` has one `commit`); commit while a lock runs -> busy; `gitStatus` with `git` null -> `no-git`; history cached across two `gitStatus` calls (`commitsBeforeSetup` called once) and recomputed after a commit; each new `describeError` copy.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS; `npm test` all pass.

### Task 8: The panel's Git section, wiring and e2e

**Files:**
- Modify: `src/plugin/main.ts` (create `nodeGitRunner(adapter.getBasePath())`, pass to `VaultSession`), `src/plugin/panel-view.ts`, `styles.css`
- Create: `tests/e2e/specs/git.e2e.ts`; Modify: `tests/e2e/helpers.ts` (`openSection` accepts `'git'`), `docs/manual-test-checklist.md`, `README.md`

**Interfaces:**
- Consumes: Task 6 functions, Task 7 session methods.
- Panel (mockup's Git section, between the progress block and "This vault", `details.stillcrypt-git`, open by default):
  - summary `Git` with sub `gitHeadline`;
  - `.stillcrypt-git-cards` from `gitNoticesFor`, drawn like the other cards (shared `drawCard` taking a container), closed through the same `Dismissals` (history also saves `historyDismissed: true`);
  - a wrapper `.stillcrypt-git-controls` holding a fieldset with `.stillcrypt-git-line` (the reason when greyed, else `gitFirstLine`), a "Show the commit message" link toggling a list of `commitMessage(changes)` (subject, blank, body lines), and buttons `button.stillcrypt-commit` (`Commit`) and `button.stillcrypt-push` (`Push`), outlined (not `mod-cta`), side by side;
  - greyed: fieldset disabled when `gitReason` is non-empty, `setTooltip(wrapper, reason)`; Push also disabled with `setTooltip(pushWrapper, pushReason)`;
  - while a git command runs: busy label `Committing...` / `Pushing...`, progress phase `Committing` / `Pushing to <upstream or origin/branch>`, no count, full bar, footnote `Git is running. The vault stays locked until it finishes.`, Cancel hidden; no open-note guard (nothing is swapped);
  - results: `nothing` -> Obsidian `Notice('Nothing to commit.')`; committed -> `Notice('Committed <sha>: <subject>.' + tooLarge part)` where the part is ` <n> file(s) over 100 MiB were committed as plaintext: a, b.`; pushed -> `Notice('Pushed <n> commit(s) to <target>.')`; push-failed -> an err card `.stillcrypt-card[data-notice="push-failed"]` in the section, title `The push failed`, `Git said:` and git's text in a `pre`, closable, cleared on the next commit or push; errors -> `.stillcrypt-git-msg` in red.
  - `refresh()` also reads `session.gitStatus({ skipHistory: settings.historyDismissed })`; a throw there shows the message in `.stillcrypt-git-msg` and greys the section.
- e2e `git.e2e.ts` (runner side uses `execFileSync('git', [...], { cwd: vaultPath() })`; the vault copy gets `.gitignore` with `.obsidian/`, local `user.name`/`user.email`/`commit.gpgsign false`; a bare repo in `os.tmpdir()` as `origin`):
  - `not a repository: the section is greyed with the reason` (before `git init`; tooltip text via the wrapper's `aria-label`)
  - `unlocked: greyed with "Lock the vault first..."`
  - `locked: commit records encrypted notes with a path-only message` (`git log -1 --format=%s` starts `StillCrypt: `; `git show HEAD:'Project X.md'` starts with the container marker; `.gitattributes` committed with `* -text`)
  - `commit again with nothing changed shows "Nothing to commit."` (Obsidian notice text)
  - `push sends the commit and then greys Push` (`git rev-parse origin/main` equals HEAD in the bare repo; Push disabled with `Nothing to push...`)
  - `.trash/ not ignored shows the card in the Git section`
- [ ] **Step 1:** Write `git.e2e.ts`; run `npm run test:e2e -- --spec tests/e2e/specs/git.e2e.ts` -> FAIL (no Git section).
- [ ] **Step 2:** Implement the panel, wiring and CSS from the mockup.
- [ ] **Step 3:** `npm run test:e2e -- --spec tests/e2e/specs/git.e2e.ts` -> PASS; then `npm run test:e2e` (all specs, newest Obsidian) -> PASS.
- [ ] **Step 4:** Docs: manual checklist gets a Git section (commit, nothing to commit, push, push greyed, greyed reasons, `.trash/` card, history card, `.gitattributes` card); README's Git part says what M5a does now and that Pull arrives in M5b; roadmap M5a marked done only after the maintainer commits.

## Closing checks

- `npm test`, `npm run lint`, `npm run typecheck`, `npm run build`, `npm run build:tools` -> clean.
- `reference/python/.venv/bin/python -m pytest -q reference/python` -> pass (untouched, sanity).
- `E2E_VERSION=all npm run test:e2e` -> every spec on 1.13.4 and 1.16.2 passes.
- ASCII checks from memory `ascii-only.md` -> no output.
- One Opus whole-change review (superpowers:requesting-code-review's code-reviewer.md), with this plan's Review Focus.
- Dry run: `sample-vault/` sits inside the StillCrypt repository, so a Commit there would commit to StillCrypt itself. Instead copy it to a folder outside the repository, `git init` it with its own "remote" that is just another local folder (a bare repository on this Mac, no URL, no network), install the build into the copy (`node scripts/install-plugin.mjs <copy>` after `npm run build`), and let the maintainer open that copy in Obsidian. Delete the copy afterwards if the maintainer agrees; `sample-vault/` stays untouched.
