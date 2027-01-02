# StillCrypt v1 roadmap

Spec: `docs/superpowers/specs/2026-12-26-stillcrypt-design.md`

v1 is built in milestones. Each one ends in working, tested software, and each gets its own detailed plan, written when the previous milestone lands so it can use what was learned (especially the M0 results).

| # | Milestone | Delivers | Spec sections |
|---|---|---|---|
| M0 | Obsidian behaviour spike (throwaway, by hand) (**done** 2026-12-27) | Answers to the six checks; design updated if 1, 3 or 5 fail | 17 |
| M1 | Format and crypto core (**done** 2026-12-27) | Scaffold, FORMAT.md, Python reference and test vectors, TS keys, payload, containers, decrypt CLI | 5, 6, 7, 15 |
| M2 | Footer (**done** 2026-12-27) | Link and tag recognition on @lezer/markdown, footer builder, rename mapping | 8 |
| M3 | Vault engine (**done** 2026-12-28, as M3a and M3b) | stillcrypt.json, scope rules, vault state, transaction engine with recovery, Node FileStore, fault-injection tests, lock/unlock/password-change operations | 9, 10, 11 |
| M4 | Obsidian plugin (**done** 2026-12-29, as M4a and M4b) | Side panel, open-note guard, device settings, idle lock, startup recovery, warning for files over 100 MiB that stay plaintext, wdio end-to-end tests | 9, 13, 16 e2e |
| M5a | Git: commit and push (**done** 2026-12-31) | Git section in the panel, separate Commit and Push buttons, .gitattributes, .trash/ and history warnings | 12 (M5a decisions) |
| M5b | Git: pull and discard (**done** 2027-01-01) | Pull, conflict copies, dot files kept per device, Discard, restoring stillcrypt.json from history (first-use join and the stillcrypt.json field merge dropped) | 12 |
| M6 | Benchmark and acceptance (**done** 2027-01-01) | benchmark, acceptance tests and table (fsck and recovery key dropped, 2027-01-01) | 14, 16, requirements doc acceptance tests |
| Fixes | Pre-release fixes (**done** 2027-01-01) | Git-ignored files left alone, password checked before open notes close, one panel activity state, attachments count, digits-only idle field, personal details scrubbed | 9, 11, 13 |
| M7 | Release | release packaging | 5 |

M0 is independent of M1 (M1 touches neither the footer nor the file swap), so the two can run in parallel. M0 must finish before M2 and M3 are planned.

## M0 checklist (scratch vault, Obsidian 1.16)

Copy these by hand into a throwaway vault and record pass or fail with a note:

1. A note whose body is a `stillcrypt-v1` fenced block followed by `%%stillcrypt-links%%` and `[[Other]] #tag`: the graph shows a link to Other and the tag.
2. The fenced block containing base64 (which can include `/`, `+` and `=`) adds no links or tags.
3. Renaming `Other` to `Other 2` rewrites the footer to `[[Other 2]]`.
4. A footer entry `[](Other.md)` (Markdown link, empty text) counts as a link in the graph and is updated on rename.
5. With Obsidian open, rename a file from `.stillcrypt/staging/0` over `Note.md` from a terminal (`mv`): Obsidian treats it as a modification of Note.md (backlinks to Note.md survive and nothing is reported deleted).
6. With Note.md open in a tab: save it, close the tab, replace the file from a terminal, reopen it: the new content shows with no "file changed externally" conflict.

## M4 split (decided 2026-12-28)

- **M4a** (plan: `2026-12-28-m4a-panel-lock-unlock.md`): the fixes from the review of `lock --new-password`, progress by bytes, the side panel with lock, unlock, first setup and a new password at lock, the notices (including a missing or broken `stillcrypt.json`), recovery at startup, the open-note guard, and the end-to-end tests in real Obsidian. It ends with the modified-time probe below, whose result goes to the maintainer.
- **M4b** (plan: `2026-12-29-m4b-settings-remember-passwd.md`, done): the "This vault" and "This device" settings, "Remember until Obsidian closes", idle lock, Change password, the newer-StillCrypt messages below, and the maintainer's decision not to restore modified times.
- **How the plugin reaches the files**: it uses the M3 Node file store directly on the vault folder (the plugin is desktop-only), not Obsidian's adapter, so it runs the code the crash tests already cover. Obsidian picks the swapped files up through its file watcher (M0 check 5).
- **End-to-end tests** run on a Mac in a visible window, and in CI on Linux only when started by hand (2026-12-29), under the safeguards in design section 16. A manual checklist is kept as well.

## M4 checks to verify explicitly (in real Obsidian)

1. **Modified times after lock and unlock** (raised in the M3b review, 2026-12-28; decided 2026-12-29: not restored, see the end of this item). Each swap renames a newly written file over the note, so every locked or unlocked note gets a new modified time (and on macOS a new created time). As a result, Obsidian's "sort by modified" and Dataview's `file.mtime` and `file.ctime` change on every cycle.
   - Verify how Obsidian reacts if StillCrypt restores the original modified time on the staged file before the rename. Does it still notice the swap and re-read the note, re-index links and refresh an open tab, or does an unchanged mtime make it skip the change?
   - Only then decide whether to restore modified times. Created time can't be restored from Node on macOS either way.
   - **Probe results (2026-12-29, `tests/e2e/probes/mtime.e2e.ts`, macOS arm64, Obsidian 1.13.4 and 1.16.2, the same on both).** The note was open in a tab; a changed copy was written to `.stillcrypt/staging/0` and renamed over it, and Obsidian was checked 3 s later:

     | Case | `cachedRead` | open editor | links (`metadataCache`) | `TFile.stat.mtime` |
     |---|---|---|---|---|
     | mtime put back, size changed | new | new | new | old |
     | mtime put back, same size | **old** | **old** | (no link added) | old |
     | control: new mtime | new | new | new | new |

     So Obsidian notices a swap by size or modified time, not by contents: with both unchanged, it keeps showing the old text, in the cache and in the open editor. Lock and unlock always change a note's size (an encrypted note is always longer than its plaintext), so putting the mtime back would still be noticed for StillCrypt's own swaps; but it would rest on that, and an edit made by another tool with the mtime held would be missed the same way. Linux (inotify) and Windows are not probed yet. **Decided (2026-12-29): mtimes are not restored** (design section 13, M4b decisions): a password change keeps every encrypted file the same size, so a restored mtime would make Obsidian miss it.

## A vault from a newer StillCrypt (noted 2026-12-29; fixed in M4b, then removed 2027-01-01)

Two machines share a vault through Git, and one has a newer StillCrypt. Both cases are safe today (nothing changes), but the panel's words are wrong or unhelpful:

1. **Encrypted files from a newer StillCrypt** are refused, and the panel only says "unsupported format version: Alice.md".
2. **A newer `stillcrypt.json`** shows as "stillcrypt.json is damaged". That's wrong, and it could push someone to "fix" a good file.

In M4b (design section 13, M4b decisions): a newer `stillcrypt.json` showed "stillcrypt.json is from a newer StillCrypt", and such files get the card "Some files are from a newer StillCrypt" with their list, both saying to update StillCrypt on this device, and the CLI said "from a newer StillCrypt: <path>". **Removed (2027-01-01)** as overengineered: a newer `stillcrypt.json` is now a bad config like any other, and a newer file a damaged header (design section 13, "No newer StillCrypt wording").

## M4 changes to M3 behaviour (decided 2026-12-28)

1. **Lock with a new password while fully unlocked** (design sections 6 and 13). M3b's `openVault` refuses a password that doesn't match `check`; M4 lets lock go ahead with it after the panel's confirm-and-warn step, with a new salt and `check`. Locked or mixed vaults still refuse it as wrong. The CLI needs `--new-password`.
2. **Missing `stillcrypt.json`** (design sections 9 and 13): warn before locking with the defaults, and remember per vault in plugin data that the file existed, with its salt.
3. **Change password only once the vault has a password**: hidden in the panel otherwise. The CLI already does this: `stillcrypt passwd` says "this vault has no password yet; lock it to set one".
4. **Progress by bytes** (design section 13): the engine's `onProgress` also reports bytes done and total, so the panel can weight its bar by size plus a per-file cost.
