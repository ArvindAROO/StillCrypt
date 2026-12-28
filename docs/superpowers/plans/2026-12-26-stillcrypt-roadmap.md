# StillCrypt v1 roadmap

Spec: `docs/superpowers/specs/2026-12-26-stillcrypt-design.md`

v1 is built in milestones. Each one ends in working, tested software, and each gets its own detailed plan, written when the previous milestone lands so it can use what was learned (especially the M0 results).

| # | Milestone | Delivers | Spec sections |
|---|---|---|---|
| M0 | Obsidian behaviour spike (throwaway, by hand) | Answers to the six checks; design updated if 1, 3 or 5 fail | 17 |
| M1 | Format and crypto core | Scaffold, FORMAT.md, Python reference and test vectors, TS keys, payload, containers, decrypt CLI | 5, 6, 7, 15 |
| M2 | Footer | Link and tag recognition on @lezer/markdown, footer builder, rename mapping | 8 |
| M3 | Vault engine (**done** 2026-12-28, as M3a and M3b) | stillcrypt.json, scope rules, vault state, transaction engine with recovery, Node FileStore, fault-injection tests, lock/unlock/password-change operations | 9, 10, 11 |
| M4 | Obsidian plugin | Side panel, open-note guard, device settings, idle lock, startup recovery, warning for files over 100 MiB that stay plaintext, wdio end-to-end tests | 9, 13, 16 e2e |
| M5 | Git | Commit, push, pull, first-use join, .gitattributes, conflict copies, history warning, pre-commit hook and stillcrypt-check CLI | 12 |
| M6 | Check and release | fsck, recovery key, benchmark, acceptance suite, release packaging | 14, 16, requirements doc acceptance tests |

M0 is independent of M1 (M1 touches neither the footer nor the file swap), so the two can run in parallel. M0 must finish before M2 and M3 are planned.

## M0 checklist (scratch vault, Obsidian 1.16)

Copy these by hand into a throwaway vault and record pass or fail with a note:

1. A note whose body is a `stillcrypt-v1` fenced block followed by `%%stillcrypt-links%%` and `[[Other]] #tag`: the graph shows a link to Other and the tag.
2. The fenced block containing base64 (which can include `/`, `+` and `=`) adds no links or tags.
3. Renaming `Other` to `Other 2` rewrites the footer to `[[Other 2]]`.
4. A footer entry `[](Other.md)` (Markdown link, empty text) counts as a link in the graph and is updated on rename.
5. With Obsidian open, rename a file from `.stillcrypt/staging/0` over `Note.md` from a terminal (`mv`): Obsidian treats it as a modification of Note.md (backlinks to Note.md survive and nothing is reported deleted).
6. With Note.md open in a tab: save it, close the tab, replace the file from a terminal, reopen it: the new content shows with no "file changed externally" conflict.

## M4 checks to verify explicitly (in real Obsidian)

1. **Modified times after lock and unlock** (raised in the M3b review, 2026-12-28; the owner's decision is pending). Each swap renames a newly written file over the note, so every locked or unlocked note gets a new modified time (and on macOS a new created time). As a result, Obsidian's "sort by modified" and Dataview's `file.mtime` and `file.ctime` change on every cycle.
   - Verify how Obsidian reacts if StillCrypt restores the original modified time on the staged file before the rename. Does it still notice the swap and re-read the note, re-index links and refresh an open tab, or does an unchanged mtime make it skip the change?
   - Only then decide whether to restore modified times. Created time can't be restored from Node on macOS either way.

## M4 changes to M3 behaviour (owner's decisions, 2026-12-28)

1. **Lock with a new password while fully unlocked** (design sections 6 and 13). M3b's `openVault` refuses a password that doesn't match `check`; M4 lets lock go ahead with it after the panel's confirm-and-warn step, with a new salt and `check`. Locked or mixed vaults still refuse it as wrong. The CLI needs `--new-password`.
2. **Missing `stillcrypt.json`** (design sections 9 and 13): warn before locking with the defaults, and remember per vault in plugin data that the file existed, with its salt.
3. **Change password only once the vault has a password**: hidden in the panel otherwise. The CLI already does this: `stillcrypt passwd` says "this vault has no password yet; lock it to set one".
4. **Progress by bytes** (design section 13): the engine's `onProgress` also reports bytes done and total, so the panel can weight its bar by size plus a per-file cost.
