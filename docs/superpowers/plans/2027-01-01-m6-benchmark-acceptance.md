# M6: Benchmark and Acceptance Implementation Plan

**Status:** Done in commit 288868f (2027-01-01).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record the maintainer's cuts (no recovery key, no Check vault), add the missing acceptance tests with a table that maps every acceptance row to its test, and measure locking 5,000 notes.

**Architecture:** Nothing new ships in `main.js`. The cuts are doc edits. The acceptance tests are one new vitest file using the real file store and the user's `git` in temp folders. The benchmark is a dev script bundled with esbuild, like `sample-vault`.

**Tech Stack:** TypeScript, vitest, esbuild, simple-git through `nodeGitRunner`.

**Spec:** `docs/superpowers/specs/2026-12-26-stillcrypt-design.md` (sections 14, 16, "Changes to the requirements") and the acceptance table in `StillCrypt write-up and requirements.md`.

## Global Constraints

- ASCII only in code, comments and Markdown; run the three checks in memory `ascii-only.md` before handoff.
- Work on `main`, no branch; never commit or push. The maintainer commits. Commit steps below are "stop and hand over", not `git commit`.
- Tests and the benchmark write only to temp folders; no remotes except bare repos in temp folders; never the real system trash.
- No new dependencies.
- Per-file processing: nothing loads the whole vault into memory (the benchmark uses the real `lockVault`).
- User-facing text never contains Git commands.
- Release packaging is out of scope ("lets take this later"); it becomes M7.

## Review Focus

1. A tampered locked note: unlock refuses, the error names the file, and no file on disk changes.
2. Links and tags both off: a locked note's bytes contain none of its link targets or tags.
3. A commit from the panel's path (`commitVault`) leaves every in-scope file in HEAD as a container.
4. Deleting `stillcrypt.json` while locked: unlock brings back every note byte for byte, and the config.
5. The benchmark cleans up its temp folder even when the lock throws.

---

### Task 1: Record the cuts in the docs

**Files:**
- Modify: `docs/superpowers/specs/2026-12-26-stillcrypt-design.md`
- Modify: `docs/superpowers/plans/2026-12-26-stillcrypt-roadmap.md`
- Modify: `README.md`
- Modify: `src/core/file-codec.ts` (comment only, line 49)

- [ ] **Step 1: Spec edits**
  - Line 24 ("A read-only consistency check (fsck).") : remove.
  - Line 68 and the module tree at line 83: drop "fsck" / the `fsck/` line.
  - Line 112: drop "fsck" from the memory-rule list.
  - Line 228: "operations refuse and fsck reports it" becomes "operations refuse and the status (panel and `stillcrypt status`) reports it".
  - Command table: remove the rows Check vault, Export recovery key, Use recovery key.
  - Section 14: replace the body with: "**Dropped** (2027-01-01). The checks that need no password are the vault status the panel and `stillcrypt status` already show (FSK-2). Unlock decrypts every file before it replaces any, so a damaged file stops it with nothing changed and the file named (FSK-3), and it reports footers it can't map back (FSK-4). `stillcrypt-decrypt` into a temporary folder does the same from a terminal. The repairs are the existing buttons: Lock for stray plaintext, recovery for an unfinished operation."
  - Changes table: ENC-9 becomes "**Removed** (2027-01-01): the key came from the password and salt, so it was only a second copy of the password that stopped working at each password change." Add a row "FSK-1 to FSK-5 | **Removed** (2027-01-01): see section 14".
  - Section 16 Acceptance bullet: append "The table, with the test for each row, is `docs/acceptance.md`. The row 'Change one byte of a locked note' now passes when unlock is cancelled and names the file (there is no fsck)."
  - Left to the builder: remove the base32 line; "Exact wording of fsck results and of the commit message body format." becomes "Exact wording of the commit message body format."
- [ ] **Step 2: Roadmap:** the M6 row becomes `| M6 | Benchmark and acceptance | benchmark, acceptance tests and table (fsck and recovery key dropped 2027-01-01) | 14, 16, requirements doc acceptance tests |`; add `| M7 | Release | release packaging | 4 |` (copy the column layout of the existing rows).
- [ ] **Step 3: README:** line 121 becomes exactly "**There is no password recovery.** Notes are encrypted with AES-256; if you forget the password, they're gone." Roadmap table: M6 row "Benchmark and acceptance tests | Planned"; add M7 "Release | Planned".
- [ ] **Step 4: `src/core/file-codec.ts:49`** comment "(salt discovery, fsck)" becomes "(salt discovery, status)".
- [ ] **Step 5: Verify:** `grep -n -i -E "fsck|recovery key" README.md docs/superpowers/specs/2026-12-26-stillcrypt-design.md src` . Expected: only the section 14 "Dropped" text and the Changes table rows.

### Task 2: Acceptance tests and table

**Files:**
- Create: `tests/node/acceptance.test.ts`
- Create: `docs/acceptance.md`

**Interfaces (all existing):**
- `lockVault(ctx, ask)`, `unlockVault(ctx, ask)` from `src/core/ops/`; `commitVault(ctx: OpContext, git: GitRunner): Promise<CommitResult>` from `src/core/ops/commit.ts`.
- `device(vault): OpContext`, `editConfig(vault, f)` from `tests/helpers/devices.ts`; `repo()`, `git(cwd, ...args)`, `put`, `read`, `commitAll`, `runner(vault)`, `cleanTemps()` from `tests/helpers/git-sandbox.ts`; `ask`, `PASSWORD` from `tests/helpers/ops.ts`.
- `peekKdfParams(path, head)` from `src/core/file-codec.ts` throws on anything that is not a container.

Notes for every test: `const NOTES = { 'Home.md': '# Home\n\nSee [[Project X]] and #work.\n', 'Project X.md': '# Project X\n\nBack to [[Home]]. #plan\n', 'Daily/2027-01-01.md': 'Plain day, CRLF\r\nsecond line\r\n' }`, written with `put` into `repo()`; `afterEach(cleanTemps)`.

- [ ] **Step 1: Write the five tests** in `describe('acceptance (requirements doc table)')`:
  1. `'edit one note, then lock: only that note differs in Git (ENC-2)'`: lock, `commitAll`, unlock, change `Home.md`, lock; `git(root, 'status', '--porcelain')` split into lines equals `[' M Home.md']`.
  2. `'links and tags both off: no link or tag text in any locked note (LNK-2)'`: lock, unlock, `editConfig` with `links = false` and `tags = false` (use the field names `stillcrypt.json` has; read `src/core/config/config.ts`), lock; for each note, the locked bytes decoded as latin1 contain none of `Project X`, `Home`, `work`, `plan`, `[[`.
  3. `'one changed byte in a locked note: unlock is cancelled and names the file, nothing changes (ATM-4, FSK-3)'`: lock; flip the last byte of `Project X.md` on disk; snapshot every file's bytes; `unlockVault` rejects, and the error message contains `Project X.md`; every file's bytes equal the snapshot.
  4. `'a commit leaves no plaintext note in HEAD'`: lock, `commitVault(device(root), runner(root))`; for every `.md` path in `git(root, 'ls-tree', '-r', '--name-only', 'HEAD')`, `peekKdfParams(path, <git show HEAD:path as bytes>)` does not throw.
  5. `'deleting stillcrypt.json while locked loses nothing'`: keep the original bytes, lock, copy `stillcrypt.json`, delete it, unlock; every note equals its original bytes and `stillcrypt.json` equals the copy.
- [ ] **Step 2: Run:** `npx vitest run tests/node/acceptance.test.ts`. Expected: all pass, since these cover behaviour that already exists. A test that passes at once is expected here: it pins existing behaviour. To prove each can fail, break it on purpose once (for example, make test 3 flip no byte) and see it fail, then put it back. If a test fails for real (for example, the unlock error doesn't name the file), that is a bug: fix it test-first under systematic-debugging, and ledger it.
- [ ] **Step 3: Write `docs/acceptance.md`:** one line on purpose, then a table `| Test | Passes when | Covers | Proved by |` with the nine rows of the requirements doc's table (row "Change one byte" reworded as in Task 1), plus the two spec rows. "Proved by" is `file` and the test's name. Existing tests to cite (check each name with grep before writing it):
  - Lock, unlock, lock: `tests/core/ops/lock.test.ts` "lock, unlock, lock gives byte-identical locked files..." and `tests/tools/lock-cli.test.ts` "unlock then lock gives the in-scope locked samples back byte-identical...".
  - Unlock and compare: the same lock.test.ts test, and `tests/e2e/specs/lock-unlock.e2e.ts` "unlock gives every note back byte for byte".
  - Backlinks on, same graph: `tests/e2e/specs/lock-unlock.e2e.ts` "the graph has the same links locked and unlocked (LNK-3)".
  - Rename while locked: `tests/core/ops/unlock.test.ts` "carries a rename made in the footer while locked back into the note".
  - Stop at every step: `tests/core/txn/fault-injection.test.ts` "a crash at any point".
  - Edit during an operation: `tests/core/txn/engine.test.ts` "cancels when a note is edited during the operation, and the edit survives".
  - The other rows: the new tests from Step 1.
  - Close with: "Before a release, also try a copy of a real vault by hand (`docs/manual-test-checklist.md`)."
- [ ] **Step 4: Full suite:** `npm test`, `npm run typecheck`, `npm run lint`. Expected: all green, 792 tests (787 + 5).

### Task 3: Benchmark

**Files:**
- Create: `scripts/benchmark.ts`
- Modify: `package.json` (script `benchmark`, same esbuild line shape as `sample-vault`, output `dist/scripts/benchmark.mjs`)
- Modify: `docs/superpowers/specs/2026-12-26-stillcrypt-design.md` section 16 (the measured result)

No unit test (ruling, designer's call): it is a dev script that prints a measurement and never ships; running it is its check.

- [ ] **Step 1: Write `scripts/benchmark.ts`:**
  - Makes a folder with `mkdtempSync(join(tmpdir(), 'stillcrypt-bench-'))`; deletes it in a `finally` with `rmSync(dir, { recursive: true, force: true })`, only that path.
  - Writes 5,000 notes into 50 folders (`Folder 00/` to `Folder 49/`, `Note 0000.md` ...). Each note is 1 to 6 KiB of text from a seeded generator (a plain LCG with a fixed seed, so every run writes the same vault), with 3 wikilinks to other notes and 2 tags. Links and tags are on (the defaults).
  - Runs `lockVault({ store: nodeFileStore(dir), host: nodeHost() }, () => Promise.resolve(PASSWORD))` and times it with `performance.now()`, then `unlockVault` the same way.
  - Prints, ASCII only:
    ```
    StillCrypt benchmark: 5000 notes, <MB> MB, <cpu model>, <platform> <arch>
    Lock:   <s> s (target: under 60 s)
    Unlock: <s> s
    ```
  - Exits 1 if the lock throws, after the cleanup. It doesn't fail on the time.
- [ ] **Step 2: Run:** `npm run benchmark`. Expected: the three lines; the temp folder is gone afterwards (`ls $TMPDIR | grep stillcrypt-bench` prints nothing).
- [ ] **Step 3: Record** in section 16's Benchmark bullet: "Measured 2027-01-01 on an Apple Silicon Mac: lock <s> s, unlock <s> s." If the lock is well under 60 s, add: "The pure-JS HMAC for the synthetic IV is fast enough; a native one is not needed (closes the M3a question)." If it is not, stop and bring the numbers to the maintainer before changing anything.
- [ ] **Step 4: Full checks:** `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`, `npm run build:tools`, and the ASCII checks. Expected: all clean.

## Finish

One Opus reviewer over the working-tree diff (uncommitted on `main`), then one fix pass, then a commit message for the maintainer. No dry run in the sample vault: nothing in the plugin changes.
