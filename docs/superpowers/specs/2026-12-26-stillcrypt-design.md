# StillCrypt v1: design

26 Dec 2026 - status: approved; built through M6. Later decisions are dated where they are recorded.

This document turns `StillCrypt write-up and requirements.md` (the "requirements doc") into a buildable design. It records every decision made in the design conversation. Where it differs from the requirements doc, this document wins, and the changes are listed in [Changes to the requirements](#changes-to-the-requirements). Calls made by the designer rather than the maintainer are marked *(designer's call)*.

## 1. Intent

StillCrypt is a desktop Obsidian plugin that locks and unlocks a whole vault with a password. The vault travels between machines **only through Git**. The maintainer wants the Git remote to be safe to leak, publish by accident, lose with an account or device, or be scraped for AI training, while Git still shows only the notes that actually changed.

What sets it apart: **an unchanged note encrypts to the same bytes every time**, so Git diffs stay meaningful, and **the graph can survive locking** through an optional plaintext footer of links and tags.

It is a personal, open-source tool, not an enterprise product. Anyone holding the password must be able to decrypt the vault with **ordinary third-party code**, without StillCrypt.

## 2. Goals, non-goals, anti-goals

**Goals (v1)**
- Lock/unlock a vault in place from a side panel; byte-identical output for unchanged notes.
- Every locked file decrypts from itself plus the password. No key file, no config file needed.
- All-or-nothing lock/unlock across the vault, with crash recovery.
- Optional link/tag footer so the graph works while locked; renames made while locked carry into the note on unlock.
- Permanent include/exclude rules for what gets encrypted.
- Commit and push from the panel, always committing a locked vault.
- A published file format, test vectors, and standalone decryptors.

**Non-goals (v1)**: mobile; Obsidian Sync; hiding filenames, folders or sizes; in-memory decryption (that's v2); sharing between users; secure erasure of old plaintext; three-way merging of a note edited on two machines (it becomes a conflict copy, see section 12); tamper resistance against someone with write access to the repo (personal use, so tampering is out of scope).

**Later (after v1)**: encrypt or decrypt a single selected file, for example from the file menu. This deliberately creates a Mixed vault, so it must follow the Mixed-state rules in section 10: the Commit button locks it again before committing.

**Anti-goals (a failure even if it "works")**
- A note left half-written, or plaintext and ciphertext of the same note both lost.
- A vault that can't be decrypted because one auxiliary file was deleted.
- Files that churn in Git without the user editing them (from a plugin update, an Obsidian update, or a settings round-trip).
- Plaintext reaching a Git commit through the panel's commit button.
- A format only StillCrypt can read.

## 3. What it protects (updated)

| Situation | Protected? |
|---|---|
| Git remote, clone, backup or scrape of commits made while locked | Yes, note contents |
| Lost laptop, vault locked | Mostly; deleted plaintext may be recoverable from disk, so use full-disk encryption |
| Lost laptop, vault unlocked | No |
| Malware or another plugin while unlocked | No |
| Filenames, folders, file sizes, commit messages (paths only) | No, visible |
| Link targets and tags | Only when their footer options are off |
| Whether two files or versions are identical | No, the cost of repeatable ciphertext |
| An old password after a password change | No. Old commits still open with the old password; only new commits use the new one |
| Offline password guessing against a leaked repo | Slowed by PBKDF2 (about 15k guesses/s per GPU at 600k rounds). A strong 12+ character password is required |

## 4. Approaches considered

### 4.1 Key model (picked **A**)

- **A. Password-derived key, self-describing files (picked).** Each file's header carries the version, KDF settings and the vault salt. Password + salt -> key. Any single file + password decrypts. Cost: changing the password re-encrypts every locked file once.
- **B. Master key wrapped into every file header.** Survives key-file loss, but a password change rewrites every header anyway, so it keeps the complexity without the benefit.
- **C. An existing format (age, OpenPGP symmetric).** Stock tools could decrypt, but both assume random salts and keys. A repeatable age needs nonce reuse in its key wrapping, which breaks its security; repeatable OpenPGP means hand-building packets. Rejected; third-party decryption comes from a published format instead.
- The requirements doc's original design (random master key in `stillcrypt-keys.json`) was rejected: one deletable file is a single point of failure.

### 4.2 Cipher (picked **AES-256-GCM with a synthetic IV**)

- **AES-256-GCM, IV = HMAC of the content (picked).** Meets ENC-1. Decryption is plain AES-GCM, which every platform has (Web Crypto, Node, Python, Go, Rust, Java). The repeatable step is our own small construction (the git-crypt pattern) and must be pinned down by independent test vectors.
- **AES-256-GCM-SIV (RFC 8452) via `@noble/ciphers`.** The standard does the synthetic-IV step for us, but few platforms can decrypt it. Deferred ("not yet"). The header's suite byte leaves room to add it later.

### 4.3 Code structure (picked **1**)

- **1. Obsidian-free core with thin adapters (picked).** Format, crypto, footer, scope and transactions live in a core with no Obsidian imports. One implementation serves the plugin, the CLI tools and v2. It's testable in plain Node with fault injection, and Obsidian API churn is contained in a few adapter files. It also keeps VS Code and other file-based editors possible later.
- **2. The usual plugin layout.** A faster first week, but logic mixes with Obsidian calls: big Obsidian fakes, decryptor copies that drift, v2 as a rewrite.
- **3. Separate npm packages.** Excessive for now. Option 1 can be split this way later without a rewrite.

## 5. Architecture

```
src/core/          no 'obsidian' imports (ESLint no-restricted-imports enforces this)
  format/          container + header encode/decode, strict validation, versioned
  crypto/          KDF, HKDF subkeys, synthetic IV, AES-GCM (Web Crypto)
  footer/          note -> footer; footer diff -> rename map -> rewritten note
    obsidian-syntax.ts   the only place that knows [[ ]], ![[ ]], #tag, %% %%
  scope/           include/exclude rules (picomatch), always-excluded paths
  config/          stillcrypt.json schema, read/validate/write
  txn/             plan, journal, staging, commit marker, swap, recovery
  state.ts         vault state from a scan
  ports.ts         FileStore, GitRunner, Clock, Progress interfaces
src/node/          Node implementations: fs FileStore (fsync, rename), simple-git GitRunner
src/plugin/        Obsidian layer: main.ts (lifecycle only), side panel ItemView,
                   modals, open-note guard, idle timer, device settings
tools/             CLIs built from core with esbuild: stillcrypt-decrypt, stillcrypt
reference/python/  independent decryptor (uses `cryptography`), also generates test vectors
docs/FORMAT.md     the file-format specification
test-vectors/      fixed inputs and expected outputs, used by TS and Python tests
```

**Libraries (rule: use a maintained library wherever one exists)**

| Need | Choice |
|---|---|
| Encryption, PBKDF2, HKDF, HMAC | Web Crypto (built in); the synthetic IV's HMAC is `@noble/hashes` (pinned), which can be fed the header and the note without copying them into one buffer |
| Git | `simple-git` (calls the user's installed `git`, as Obsidian Git does) |
| Markdown structure: code blocks, inline code, HTML | `@lezer/markdown` (pinned) |
| Frontmatter / properties | `yaml` |
| Globs | `picomatch` |
| Atomic write of `stillcrypt.json` | the transaction engine below (it is staged as one more file); no library *(M3b, 2026-12-28)* |
| Property-based tests | `fast-check` (dev only) |
| End-to-end tests in real Obsidian | `wdio-obsidian-service` (as Templater does) |
| Unit tests | `vitest` |
| Build / lint | esbuild, TypeScript strict, `eslint-plugin-obsidianmd`, per the official sample plugin |

Custom code only where no library exists: the file format, the synthetic-IV construction, Obsidian link/tag recognition on top of lezer, footer rename mapping, and the multi-file transaction. Single-instance locking uses Node's exclusive file create (`wx`), not a library: `proper-lockfile` is unmaintained since 2022.

**Memory rule (a hard requirement)**: nothing ever loads the whole vault into memory. Every file is a separate event: read, processed and written on its own, so memory is bounded by the largest single file. Scans keep only paths and metadata; files that are only copied are streamed. This applies to the CLI, lock, unlock, staging, verification, footer rewrites and Git preparation.

Packaging follows the official sample plugin: `manifest.json` with `isDesktopOnly: true`, one bundled `main.js`, npm, release tags without a `v`, and `versions.json`.

The plugin checks `minAppVersion` itself at load (`requireApiVersion`). Obsidian's community store won't install a plugin on an older app, but it does load a hand-installed one there (checked 2026-12-29). On an older app the plugin touches nothing: the panel only says "StillCrypt needs Obsidian <min> or newer; this is <version>. Update Obsidian to use it. Nothing was changed."

## 6. Keys and cryptography

- **Password**: UTF-8 of the NFC-normalized password *(designer's call: the same password typed on macOS and Windows must give the same key)*. Minimum 12 characters at setup and password change.
- **Root key**: `PBKDF2-HMAC-SHA256(password, salt, iterations, 32 bytes)`. Defaults: 600,000 iterations, 16-byte random salt. **One salt per vault**, not per file: per-file salts would cost 5,000 KDF runs per lock and break repeatability.
- **Subkeys** via HKDF-SHA256 from the root key, empty salt, distinct `info` strings:
  - `"stillcrypt/v1/enc"` -> AES-256-GCM key
  - `"stillcrypt/v1/iv"` -> HMAC-SHA256 key for the synthetic IV
  - `"stillcrypt/v1/fp"` -> HMAC-SHA256 key for journal fingerprints (ATM-7)
  - `"stillcrypt/v1/check"` -> HMAC-SHA256 key for the password check value
- **Encrypt** (plaintext = exact original file bytes, never re-encoded text):
  - `aad = header bytes before the IV`
  - `iv = HMAC-SHA256(K_iv, aad || plaintext)[0..12]`
  - `ct || tag = AES-256-GCM(K_enc, iv, plaintext, aad)`
- **Decrypt**: plain AES-GCM with the stored IV. StillCrypt and the reference decryptor then recompute the IV and reject on mismatch. Third-party code may skip that check.
- **Not bound into the encryption**: the file path. Renamed or moved locked files must still decrypt. Swapping two locked files' contents goes undetected; that's accepted.
- **Password check** (ENC-6): if any encrypted file exists, try to decrypt one before changing anything. Otherwise compare against `check` in `stillcrypt.json`: `HMAC-SHA256(K_check, "stillcrypt-check")`, base64. This is no more of a guessing oracle than any ciphertext's GCM tag. If neither exists, this is first setup, and the confirm field is required.
- **Locking with a new password** (decided 2026-12-28; for M4): while the vault is **fully unlocked**, a password that doesn't match `check` is not refused. Nothing on disk is encrypted, so the old password protects nothing, and lock can start over under the new one: a new salt and key, every file encrypted under them, and a new `check`. The panel asks for the new password a second time and warns first (section 13). While **locked or mixed**, a password that fails is still refused as wrong: the locked files open only with the old password, and two passwords in one vault are refused everywhere. Changing it there is Change password's job. This replaces M3b's refusal of a mismatched `check` while unlocked. The CLI needs an explicit `--new-password` flag for it and refuses without one *(designer's call)*.
- **Keys in memory**: kept only while "Remember until Obsidian closes" is on; otherwise discarded after each operation. Never logged, never in plugin settings (ENC-8).

## 7. File format

The format is specified normatively in `docs/FORMAT.md`; this section is its outline. Container bytes written by StillCrypt always use LF line endings. The original line endings live inside the ciphertext. Readers also accept CRLF in the container *(designer's call)*, in case a Git line-ending setting rewrote it; see the `.gitattributes` rule in section 12.

**Payload** (binary, then base64):

| Offset | Size | Field |
|---|---|---|
| 0 | 1 | format version = `1` |
| 1 | 1 | suite = `1` (PBKDF2-HMAC-SHA256 / HKDF-SHA256 / HMAC-SHA256 synthetic IV / AES-256-GCM) |
| 2 | 4 | PBKDF2 iterations, uint32 big-endian (readers accept 600,000 to 10,000,000) |
| 6 | 16 | vault salt |
| 22 | 12 | IV |
| 34 | n+16 | ciphertext || GCM tag |

AAD = bytes 0-21. There are no footer or scope flags in the header *(designer's call)*: toggling footer options must not change the encrypted block. Readers reject unknown versions or suites, out-of-range iterations, and non-canonical base64 (the strictness Meld Encrypt uses).

**Locked Markdown note** (`.md`). The file is exactly:

````text
```stillcrypt-v1
<base64 payload, wrapped at 76 characters per line>
```
````

followed, only if a footer applies, by:

```text
%%stillcrypt-links%%
[[Project X]] [[Alice#Meeting]] [[diagram.png]] #finance
```

- A file is "locked" if and only if its bytes start with ```` ```stillcrypt-v1\n ```` (or `\r\n`).
- Base64 never contains `[`, `#` or `%`, and it sits inside a code fence, so the block adds no links or tags.

**Locked attachment** (any other extension, only with "Encrypt attachments" on). The file is exactly `stillcrypt-v1\n` followed by the raw payload bytes, under its original name. Obsidian shows it as broken while locked; that's expected.

## 8. Footer (graph while locked)

- **Built purely from the plaintext and the vault's footer options**, never from Obsidian's metadata cache, so an Obsidian update can't change file bytes. The lezer version is pinned. Footer fixtures in tests catch parser drift, and a change to footer output is treated as a format change.
- **Links** (with "Keep backlinks working" on): wikilinks, embeds, Markdown internal links, and links inside properties. They're listed in order of first appearance, deduplicated by (target, subpath).
  - Each is written in its original style (wikilink or Markdown link) with the display alias removed.
  - Embeds are written as plain links (`[[diagram.png]]`, not `![[...]]`) *(designer's call; the spec example showed `![[...]]`)*, so a locked note doesn't render images or transclude other locked notes. The graph is the same.
  - Excluded (LNK-4): links in code blocks, inline code and HTML (including `<!-- -->` comments), external URLs, and aliases.
  - `%%comments%%` are **not** excluded: Obsidian counts the links and tags inside them, and the footer follows Obsidian *(decided 27 Dec 2026)*. The cost is that a link or tag commented out with `%%` stays readable in a locked note's footer; use `<!-- -->` or inline code to keep it out.
- **Tags** (with "Keep tags working" on): inline tags and frontmatter `tags`, in order of first appearance, deduplicated, written as `#tag`.
- **No footer** when both options are off (LNK-2), or when the note has `stillcrypt-links: false` (LNK-7).
- **Renames while locked (LNK-5)**: on unlock, recompute the expected footer from the decrypted note and compare it entry by entry with the footer on disk.
  - **Same number of entries, and each changed entry differs only in its target**: build a map from old target to new target and rewrite every matching link in the note, keeping its alias, subpath, embed marker and link style.
  - **Anything else**: unlock the note unchanged and report it.
  - Git shows every footer and note change, and the maintainer accepts Git as the audit trail. There's no extra "new target must exist" check.
- **Footer options changed**: the next lock rewrites only the footers of already-locked notes. The encrypted block stays byte-identical.
  - **How it notices**: the header has no footer flags, so every lock decrypts each already-locked note in memory, rebuilds its expected footer and rewrites any mismatch *(designer's call)*.
  - This also repairs hand-edited footers. It's cheap: Lock already holds the key, and AES-GCM takes milliseconds per note.
- **Other editors later**: all Obsidian syntax lives in `footer/obsidian-syntax.ts`, so supporting another link syntax means replacing one module.
- **Recognition details (designer's calls, made in M2):**
  - Links are deduplicated by (kind, target, subpath): a wikilink and a Markdown link to the same name stay separate entries, so a rename rewrites each in its own syntax.
  - Markdown link targets are percent-decoded for comparison; the footer keeps the note's raw form (and angle brackets), so the graph resolves it exactly as it resolved the note's link.
  - A property counts as a link only when its whole string value is one wikilink (`owner: "[[Alice]]"`), as in Obsidian; the maintainer confirmed in Obsidian 1.16.2 that `note: "see [[X]] here"` is not a link. YAML keys and unquoted `[[x]]` (a nested list in YAML) do not count.
  - HTML comments (`<!-- -->`) and processing instructions are excluded like HTML. A link that runs into code or HTML is not a link.
  - CRLF notes are parsed as a same-length copy with each CR before LF read as a space, so they give the same footer as their LF twin.
  - Frontmatter tags come from `tags`, as a list or a comma/space-separated string.
  - Not counted: reference-style Markdown links, same-note links (`[[#Heading]]`), and anything inside an unclosed code fence.
  - Invalid frontmatter YAML gives no footer at all, so a note that meant to opt out can't leak.
- **Rename reports** (the note unlocks unchanged): `entry-count`, `entry-changed`, `conflicting-renames`, `footer-not-expected`, `not-utf8`, and `verify-failed` (after rewriting, the rebuilt footer must equal the disk footer). A note that is not valid UTF-8 is never rewritten.

## 9. Scope rules and vault config

`stillcrypt.json` lives in the vault root and is committed. It holds everything that affects file bytes, so every machine behaves the same:

```json
{
  "version": 1,
  "kdf": { "salt": "<base64>", "iterations": 600000 },
  "check": "<base64>",
  "scope": { "mode": "exclude", "patterns": ["Public/**"] },
  "attachments": false,
  "footer": { "links": true, "tags": false }
}
```

- `scope.mode` is `"exclude"` (encrypt everything except the patterns) or `"include"` (encrypt only the patterns). Patterns are picomatch globs relative to the vault root.
- **Always excluded**: `.obsidian/`, `.git/`, `.stillcrypt/`, `stillcrypt.json`, `.gitignore`, and dot-files/folders generally.
- **Files Git ignores are left alone** (decided 2027-01-01). A file Git ignores and doesn't track (matched by `.gitignore`, `.git/info/exclude` or the global excludes file) never leaves the machine through a commit, so it is never read, counted or encrypted, and the walk doesn't enter a folder Git ignores (`node_modules/`, a venv). Git lists them itself (`git ls-files --others --ignored --exclude-standard --directory`), once per scan, in the Node layer (`src/node/git-ignored.ts`), so core stays host-independent and the panel and the CLI see the same vault. A file Git tracks stays in scope even when it matches, because a commit still takes it. Without Git, or outside a repository, nothing is left out. A file locked before it became ignored stays locked until it is no longer ignored. Anyone who wants more left out adds patterns.
- **Markdown by default.** `attachments: true` encrypts **every other in-scope file** in the vault too: canvas, bases, images, PDFs and everything else. Those use the attachment container and drop out of the graph while locked (SCP-2).
- **Files over 100 MiB are never encrypted** (decided 2026-12-28). Lock leaves an in-scope plaintext file larger than 100 MiB (`MAX_ENCRYPT_BYTES`, 104,857,600 bytes) exactly as it is, and the scan lists it as too large; it is not a problem and does not block lock, and it doesn't stop the vault counting as Locked. Why: each file is encrypted whole in memory (about 5x its size at peak), Node can't read a file over 2 GiB in one piece, and GitHub rejects single files over 100 MiB anyway. Already-encrypted files of any size still decrypt. Supporting larger files would need a chunked format version.
- **Rules are permanent**. Lock encrypts every in-scope plaintext file. Unlock decrypts every encrypted file whatever the rules say. A locked file that has fallen out of scope stays locked until the next unlock *(designer's call)*.
- **Losing `stillcrypt.json` costs no data.** While locked, the salt and iterations are recovered from file headers. While fully unlocked, a new salt is created at the next lock, so every file changes once (a one-off churn). It is also in Git history.
- **But it does cost the settings** (decided 2026-12-28; for M4). Without the file, the scope rules, attachments and footer options fall back to the defaults, so a lock could encrypt notes that were excluded, or leave attachments in plaintext. So lock never falls back silently:
  - When `stillcrypt.json` is missing, the panel warns before locking that the defaults and a new password will be used, and names the defaults.
  - The plugin remembers, in its own data, that this vault had a `stillcrypt.json` and its salt. If the file later disappears, the warning says it was deleted, not that the vault is new. This memory is only for the warning and never changes file bytes (CFG-1). The salt isn't secret, so it doesn't matter if the plugin data is synced.
  - In M5, when Git history has the file, the panel offers to restore it.
- **The headers are the truth.** If encrypted files disagree on the salt with each other or with the config, operations refuse and the status (the panel and `stillcrypt status`) reports it. This catches running setup twice on a fresh clone. Setup on a vault that already has locked files reads their salt and asks for the existing password.
- **Device-only settings** (Obsidian plugin data): "Remember until Obsidian closes" and "Lock after idle time".

## 10. Vault state

State comes from a scan, not from stored flags:

| State | Condition |
|---|---|
| Recovering | `.stillcrypt/journal.json` exists |
| Locked | No in-scope plaintext files (encrypted files may exist) |
| Unlocked | No encrypted files |
| Mixed | Both in-scope plaintext and encrypted files exist. For example, a note created while locked, or a locked note pulled into an unlocked vault |

Out-of-scope plaintext never counts. **In Mixed, the main button reads Lock** *(designer's call: the safe direction)*. Lock never re-encrypts an already-encrypted file.

## 11. Operations and atomicity

All operations go through one transaction engine in `core/txn`, with working files in `.stillcrypt/` (a dot-folder, so Obsidian ignores it). Every operation (plugin and CLI) first adds `.stillcrypt/` to the vault's `.gitignore`, creating the file if needed and keeping its line endings, because staging holds plaintext during an unlock and a crash can leave it behind until recovery (decided 2026-12-28).

**Steps (lock, unlock, password change and footer rewrite all share them):**

1. **Acquire** `.stillcrypt/op.lock` with an exclusive create, holding the process ID and start time (ATM-6). A lock whose process is dead counts as stale and can be taken over.
2. **Guard open notes**: save every open Markdown view, close note tabs, and remember them to reopen afterwards *(designer's call; the maintainer didn't object)*. While the operation runs, the panel shows progress and blocks other actions. For lock and unlock the panel checks the password first, read-only ("Checking the password..."), so an empty or wrong password never closes a tab *(decided 2027-01-01)*; the keys it checked are the ones the operation uses.
3. **Plan**: scan, apply the scope rules, and list (path, action) for every file to change. Write `journal.json`: for each file, path, size, mtime, and the keyed fingerprint `HMAC(K_fp, bytes)` (ATM-7: no unkeyed hashes).
4. **Stage**: write each new version to `.stillcrypt/staging/<index>` and fsync it.
5. **Verify** (ATM-2): re-read each staged file and decrypt or round-trip it. It must reproduce the expected bytes and, for encryption, the IV must recompute. Any failure, or any file that can't be read, cancels the whole operation (ATM-4).
6. **Re-check originals** (ATM-5): the size, mtime and fingerprint of each must still match the journal. Any change cancels, and the edit survives. Vault `modify` events during the operation also cancel it.
7. **Commit**: write `.stillcrypt/COMMITTED`, then fsync the file and its directory. This is the point of no return.
8. **Swap**: rename each staged file over its original, after a final stat check of the original. This is an atomic rename on the same volume. On Windows, retry briefly on `EBUSY`/`EPERM`.
9. **Clean up**: fsync the touched directories, delete the staging folder, `COMMITTED` and the journal, release the lock, and reopen the remembered tabs.

**Recovery** runs on `onLayoutReady`, before the panel accepts anything (ATM-3). It is idempotent.

- **No `COMMITTED`** (rollback): delete the staging folder and the journal. The originals were never touched.
- **`COMMITTED` present** (roll forward): for each journal entry whose staged file still exists, check that the original still matches the journal's size and mtime, then rename. Entries already swapped are skipped.
- **An original no longer matches**: stop and report it as a conflict, and offer the password for an exact fingerprint check. Recovery doesn't need the password unless something doesn't match.

**Decisions made while building it (M3b, 2026-12-28):**
- Changes to `stillcrypt.json` (kdf and check on first lock, or when the headers have to supply them; a new salt on password change) are staged as one more file of the same transaction, so files and config can't disagree after a crash. Unlock keeps kdf and check, so the next lock reuses the salt.
- Any scan problem refuses the operation before anything changes. So does a read-only file in the plan: Windows can't replace one, and someone made it read-only on purpose. Staged files copy the original's permission bits.
- A `.stillcrypt` or `.stillcrypt/staging` that isn't a plain folder (a symlink, a file) is refused, so staging can't write plaintext outside the vault.
- The journal records the kdf and check of the key its fingerprints use, so recovery can verify a password against it. A conflict found by recovery can be skipped explicitly (`stillcrypt recover --skip-conflicts`), leaving those originals as they are.

**Password change**:
- Only once the vault has a password: there are locked files, or `check` exists. On a new vault there is nothing to change; the panel hides it and `stillcrypt passwd` says so.
- While unlocked: update only `kdf` and `check` in `stillcrypt.json`. Locking with a new password does the same in one step (section 6), without asking for the old one.
- While locked or mixed: one transaction re-encrypts every locked file under the new salt and key, so every file changes once. Each footer is kept exactly as it is on disk, so renames made while locked still carry back on unlock. Plaintext files stay plaintext.

## 12. Git integration

- **Commit** and **Push** buttons, separate (2026-12-31), enabled when the vault is a Git repository (`simple-git` `checkIsRepo`) and Locked.
- **Flow**:
  1. Only while the vault is Locked: Git never locks or unlocks (2026-12-31; see M5a decisions).
  2. Re-scan; refuse if any in-scope plaintext or a journal exists.
  3. `git add -A -- <vault path>` (`.gitignore` is respected). Only the vault is staged, even when it sits inside a bigger repository *(designer's call)*.
  4. If nothing is staged, say so in a notice and stop.
  5. Commit.
  6. The vault stays locked. Push is its own button.
- **Commit message** is built only from paths in `git status`: subject `StillCrypt: 3 changed, 1 added, 1 deleted`, body listing the paths. It never contains note contents and never uses AI.
- Push errors (authentication, non-fast-forward) are shown as they come from git.
- **Pull**: enabled only while the vault is Locked; runs `git pull --no-rebase`.
  - Repeatable encryption means a note unchanged on both machines has identical bytes on both, so it merges cleanly. Only notes edited on both machines conflict.
  - **Conflicting encrypted file** *(designer's call)*: keep the local version in place, write the remote version beside it as `<name> (remote conflict).md` (still encrypted), and commit the merge. The user compares the two after unlocking. Git can't merge ciphertext, and no library can either without the key.
- **`.gitattributes`**: each commit from the panel first makes sure it has `* -text` (M5a decisions below) *(designer's call)*, so Git never rewrites line endings. Without it, `core.autocrlf` on Windows would change stored bytes, breaking ENC-3 and corrupting small attachment containers that Git mistakes for text. If the file already has rules, the panel shows the line to add instead of editing it.
- **First use on a machine** (setup inspects the repository before creating anything):

| Situation | What setup does |
|---|---|
| No Git repository, or no remote | Normal setup: new salt, confirm password |
| The remote branch has a `stillcrypt.json` (vault already encrypted on another machine) | **Dropped** (2026-12-31; GIT-3): a second machine starts from a clone, which arrives Locked. Was: **Join**: `git fetch`, read salt and `check` from `origin/<branch>:stillcrypt.json`, ask for the existing password and verify it, write the config locally, Lock the local vault with that key, then Pull. Local notes that match the remote encrypt to identical bytes; only genuinely different notes become conflict copies |
| The local vault already has locked files | Read the salt from their headers and ask for the existing password (section 9) |
| The repository has plaintext history (commits from before StillCrypt) | Warn that **earlier commits stay readable** on the remote and in every clone; encryption protects only new commits. **Warn only**: explain the risk and point to `git filter-repo` or a new repository; never touch history |
- **No pre-commit hook and no `stillcrypt-check` CLI** (decided 2026-12-31; ATM-8 dropped): StillCrypt protects what goes through its own buttons. Commits made from a terminal, Obsidian Git or other tools are the user's to manage.
- **SCP-3 reworded**: the plugin makes no network requests itself; push is done by the user's own `git`.
- **`stillcrypt.json` merge conflicts** (proposal, 2026-12-28; settled in the M5b decisions below; the password step here is dropped):
  - `.gitattributes` marks `stillcrypt.json` `-merge`, so Git never writes conflict markers into it: this device's version stays in the folder and Git records the other side.
  - StillCrypt's own pull stops when it changed on both sides (superseded below: no field merge, 2027-01-01).
  - A different salt or `check` means the other device changed the password, or was set up separately. StillCrypt stops and leaves the local vault as it was, and offers "use the other device's password": unlock with the old password, lock again under the other device's key (the join step above), then pull. Conflict copies under the old salt get the same treatment.
  - A pull made outside StillCrypt (Obsidian Git, a terminal) can still leave markers; the M4 card in section 13 covers that.

### M5a decisions (2026-12-31)

M5 is split like M4. **M5a** is commit and push from the panel, with the warnings that go with them. **M5b** is pull, conflict copies, the `stillcrypt.json` merge above, Discard, and restoring a deleted `stillcrypt.json` from Git history (section 9). The approved mockup (`docs/superpowers/mockups/2026-12-28-m4-side-panel.html`) shows the M5a states.

- **Library: `simple-git`**, pinned to an exact version (4.3.0), with every package under it pinned through the lockfile, and `debug` pinned to 4.4.3 with npm `overrides` (4.4.2 was the malicious release of September 2025). Unlike the test tools it is bundled into `main.js`. It runs the user's installed `git` with arguments, never through a shell, and never sees keys or tokens: SSH keys and saved logins stay with `git` and the system. `isomorphic-git` was rejected because the plugin would do the network work and handle tokens itself. Git runs with `GIT_TERMINAL_PROMPT=0`, so a missing login fails with git's message instead of waiting for a terminal that isn't there, and each call has a timeout *(designer's call)*. Core talks to Git only through the `GitRunner` port (section 5).
- **The Git section is always in the panel**, as a collapsible section like the others. When Git can't be used, everything in it is greyed out and hovering says why:
  - `git` not installed or not found: "Git isn't installed on this computer, or StillCrypt can't find it."
  - The vault isn't in a Git repository: "This vault isn't in a Git repository."
  - No branch checked out, or a merge or rebase in progress: "Finish the merge or rebase in progress first." / "No branch is checked out."
  - Only Push greyed, when there is no remote ("This repository has no remote to push to.") or nothing to push ("Nothing to push: every commit is already on origin/main."). With a remote named `origin` but no upstream branch, the first push sets one (`git push -u origin <branch>`); with remotes but none named `origin` and no upstream, Push is greyed ("This branch has no upstream branch to push to.") *(designer's call)*.
  - Everything greyed unless the vault is Locked: "Lock the vault first. Commit and push work only on a locked vault.". Also while a lock, unlock or Git command runs ("Wait for the current operation to finish.") and during a recovery conflict.
  - The reason also replaces the section's first line, greyed, so it can be read without hovering *(designer's call)*.
- **Commit flow** (section 12, **Flow**), with these details:
  - **Git never locks or unlocks**: the lock and unlock part of the panel stays as it is, and the Git buttons work only on a Locked vault. After a commit or push the vault is still Locked.
  - **Commit and Push are separate buttons**: Push sends the commits not yet on the remote, whether made by Commit or earlier. Commit with nothing to commit shows a notice, "Nothing to commit.", and changes nothing.
  - Before staging, the scan must find no in-scope plaintext, no journal and no damaged or newer-format files, or nothing is staged.
  - **Files over 100 MiB** in scope are committed as they are, as plaintext. The result names them: "2 files over 100 MiB were committed as plaintext: ...".
  - Only the vault is staged: `git add -A -- <vault>`, then a plain `git commit`. Anything the user staged outside the vault folder themselves goes into that commit too; that is theirs to manage *(2026-12-31)*. (`git commit -- <vault>` isn't used: it would take the files from disk, not from what was checked.)
  - **What is staged is checked, not just the disk** *(designer's call)*: after `git add`, every staged added or changed file the scope rules cover must be a StillCrypt file in the index itself (or over 100 MiB), else it is unstaged and nothing is committed ("These files would have been committed as plaintext, so nothing was committed: ... Lock the vault and try again."). This closes the gap where a note is created between the scan and `git add`. The op lock is held from the scan to the commit, so no lock or unlock can run in between.
  - The section shows what a commit would contain: "3 changed, 1 added, 1 deleted", with "Show the commit message" for the full message (subject and the path list).
  - Git's errors (no user name set, authentication, a rejected push) are shown as git reports them. A failed push keeps the commit and says so.
- **`.gitattributes` before each commit** *(designer's call: at commit rather than at lock, since Git only reads it when files are added, and the CLI's lock then needs no Git)*: each commit from the panel first makes sure the vault's `.gitattributes` has `* -text`, creating the file if needed, as operations do for `.gitignore` (section 11). A file that exists without that line isn't edited; a card shows the line to add. `stillcrypt.json -merge` is added in M5b with the merge.
- **The `.trash/`, history and `.gitattributes` cards are inside the Git section**, at its top, and show whatever the vault's state.
- **`.trash/` warning**: when the vault is in a Git repository, `.trash/` exists and Git doesn't ignore it, a card says: "Deleted notes in .trash/ aren't encrypted. Obsidian keeps deleted notes there as plaintext, and Git will commit them. Add .trash/ to this vault's .gitignore, or empty the trash." Warning only; commit still runs.
- **Plaintext history warning**: when commits that touched the vault folder exist from before the first commit that added `stillcrypt.json` (or no commit added it at all), a card says: "Earlier commits are still readable. This repository has 42 commits from before StillCrypt was set up. The notes in them stay readable on the remote and in every clone; encryption protects new commits only. To remove them, rewrite the history or start a new repository." Closing it hides it for this vault for good (plugin data) *(designer's call)*. Plaintext committed after setup by other tools isn't looked for: that would mean reading every file of every commit.

### M5b decisions (2026-12-31)

- **Pull button** next to Commit and Push, in the order Commit, Pull, Push. It greys out for the same reasons as the others (only while Locked, etc.), plus:
  - no remote or no upstream branch: "This repository has no remote to pull from." / "This branch has no upstream branch to pull from.";
  - **uncommitted changes in the vault**: "Commit your changes first. Pull works only when nothing in the vault is waiting to be committed." Commit and Pull stay separate steps.
- **Pull never needs the password**: it only moves encrypted files. Open notes are saved and closed during a pull and reopened after, as in a lock *(designer's call)*.
- **Pull is a fetch, then a merge** *(designer's call)*, not one `git pull --no-rebase`, so StillCrypt can check the other side's `stillcrypt.json` and resolve conflicts between the two steps. The fetch uses the push timeout, the merge the commit timeout. Nothing new: a notice, "Already up to date." Unrelated histories are refused with Git's message *(a repository set up that way is the developer's to fix)*.
- **Different passwords stop a merge** *(2026-12-31; replaces the re-encrypt step proposed above)*: after the fetch, if the upstream's `stillcrypt.json` has a different `kdf` or `check` than this vault's and both sides have commits the other lacks, nothing is merged and nothing changes, whichever device changed the password: files encrypted under two salts can't live in one vault. The panel says, in red under the buttons: "Pull can't merge this automatically: this vault and <upstream> use different passwords, and both have new commits. Nothing was changed. Merge it yourself the standard Git way, outside StillCrypt." *(no Git commands in the text)* When this branch has nothing the upstream lacks, the pull is a fast-forward and goes ahead: the files and `stillcrypt.json` arrive together under the other device's password, the vault stays Locked, and a remembered key no longer fits, so the panel asks for the new password.
- **No Join and no remote check at setup** *(2026-12-31)*: two copies of a vault set up separately, each with its own password, isn't a case StillCrypt designs for (GIT-3 dropped, see the first-use table above). **Offline works**: nothing in the panel contacts a remote except Pull and Push, and only when pressed; nothing runs in the background.
- **Conflicts become conflict copies, for every file**, encrypted or not, except `stillcrypt.json`:
  - Both sides changed or added the file: this device's version stays in place, the other's is written beside it as `<name> (remote conflict)<.ext>` (then `(remote conflict 2)` and so on if that name is taken).
  - One side changed it and the other deleted it: the changed version is kept, wherever it came from *(designer's call)*.
  - The merge is then committed, so Git is never left mid-merge by the panel, with one exception: when files outside the vault folder conflict too (a vault inside a bigger repository), StillCrypt resolves the vault's own files, leaves the merge in progress, and says: "Files outside the vault folder conflict: a, b. StillCrypt handled the vault's own files; resolve these in a terminal, then commit the merge." Any other failure during the merge undoes it (`git merge --abort`). The commit message lists the conflict copies. A card after the pull lists them: "This device's version stays as it is. The other device's version is saved as a separate note in the same folder, named '<name> (remote conflict)'. Both stay encrypted: unlock to compare them, keep what you want, and delete the copy."
- **`stillcrypt.json` changed on both sides can't merge** *(2027-01-01; replaces the field-by-field merge as overengineered)*: changed on one side only, git takes it; changed on both (any settings), the merge is undone and the panel says "Pull can't merge this automatically: stillcrypt.json was changed on both devices. Nothing was changed. Merge it yourself the standard Git way, outside StillCrypt." Pull doesn't check the config `version`.
- **`.gitattributes`** gains `stillcrypt.json -merge` alongside `* -text`, ensured before each commit like the first line; the card for a file with other rules shows both lines. It matters only for pulls made outside StillCrypt, which then leave this device's version instead of conflict markers.
- **Restore `stillcrypt.json` from Git** *(spec section 9)*: when the file is missing and a commit has it, the missing-config card gets "Restore from Git", which writes the last committed version back (a change to commit). If the vault has locked files and that version's salt doesn't match their headers, it isn't restored: "That version uses a different password than the locked files, so it wasn't restored."
- **Discard**: a button under Commit, Pull and Push, "Discard changes", that throws away every staged and unstaged change in the vault folder, after a confirmation.
  - **Locked, Unlocked or Partly locked**; greyed only for Git's own reasons (not installed, not a repository, no branch, a merge in progress) and while an operation runs or a recovery needs you. The vault's state is never stored, only scanned, so a discard on an unlocked vault simply leaves it Locked at the next scan: the one place where a Git button changes the state.
  - It discards what the commit preview counts: changed and deleted files go back to the last commit (index and disk), and files Git doesn't track yet (shown as "added") go to the system trash, so they can still be recovered *(designer's call)*. Ignored files and anything outside the vault folder are left alone.
  - The confirmation, with "Discard" and "Cancel":
    - Locked, with the counts: "Discard 3 changed, 1 added, 1 deleted? Changed and deleted files go back to the last commit; added files go to the system trash. Changes can't be brought back."
    - Unlocked or Partly locked, without counts, since every plaintext note differs from its encrypted commit: "Discard every change since the last commit? The vault goes back to the last commit and ends up locked. Notes changed or deleted since then are lost, and new notes go to the system trash as plaintext. Changes can't be brought back."
  - Nothing to discard: a notice, "Nothing to discard.", like Commit. A branch with no commits yet greys it: "Nothing to go back to: this branch has no commits yet."
  - Like a pull it holds the op lock and saves and closes open notes first.
- With Pull, the "lock first" reason becomes "Lock the vault first. Commit, pull and push work only on a locked vault." *(designer's call)*. Discard stays usable then.

### M5b follow-up: dot files (2027-01-01)

"Dot files" are paths with a part that starts with a dot (`.obsidian/`, `.gitignore`, `.gitattributes`, `.trash/`): the files StillCrypt never encrypts. Not `stillcrypt.json`, which keeps its field-by-field merge. This is for people who commit `.obsidian/`, where Obsidian rewrites `workspace.json` on every layout change.

- **Pull ignores uncommitted dot files**: only changes to other vault files grey Pull with "Commit your changes first". Files outside the vault folder never counted.
- **A conflict in a dot file keeps this device's version** *(no `(remote conflict)` copy for the files StillCrypt ignores)*.
- **An uncommitted dot file the pull also changes** *(2027-01-01)*: git refuses the merge in its own words and nothing changes; the developer commits it, stashes it or ignores it. No set-aside (it was a designer's call, dropped as overengineered). Likewise a merge a hook or signing stops, or a note renamed differently on both devices, is left to git's message.
- **Conflicts outside the vault folder** stay as decided above: left in progress for the terminal.
- **Discard warns**: when dot files are among the changes, the confirmation shows a warning card, "Not only notes and attachments", "These are discarded too:", listing each with its code (`M .obsidian/workspace.json`; new ones with "(to the system trash)"). When the vault is a subfolder and files outside it changed: "<n> changed file(s) outside the vault folder stay as they are." Discard still touches only the vault folder.

## 13. Side panel

The side panel is an `ItemView` in the right sidebar. Changes from the requirements doc are in bold.

| Control | Behaviour |
|---|---|
| Status | Locked / Unlocked / Mixed / Recovering, with file counts |
| Password | Cleared after every use; Enter runs the main button. **While fully unlocked, a line above it says: "Enter the vault's password to lock, or a new password to lock with that one instead. A new password encrypts every file again."** |
| Confirm password | Shown at first setup, at password change, **and when a lock password doesn't match the vault's current one**; 12 characters minimum |
| Lock / Unlock | Main button; disabled during an operation or recovery |
| Keep backlinks working | On by default; vault setting |
| Keep tags working | Off by default; vault setting |
| Encrypt attachments | Off by default; vault setting. **On means every non-Markdown file in scope**. While it is off and the vault is unlocked, the panel says under it how many files turning it on would add: "Turning this on encrypts N more files." (decided 2027-01-01) |
| **Scope rules** | **Mode (exclude/include) plus a pattern list; vault setting (replaces "Excluded folders")** |
| Remember until Obsidian closes | Off by default; device setting |
| Lock after idle time | Off by default; minutes with no keyboard or mouse input in Obsidian; needs "Remember" |
| **Commit / Push / Pull** | **Section 12; all only while Locked** |
| Change password | **Warns that a locked vault will be fully re-encrypted once. Hidden until the vault has a password** |

**Notices** (decided 2026-12-28; for M4): warnings and reminders are cards with an icon, a title and a close button, not plain callouts. A closed card stays closed until the vault's state changes or Obsidian restarts, so "the vault is unlocked" comes back the next time it's unlocked. Cards that need action (recovery in progress, a recovery conflict, the new-password warning) can't be closed.

**Vault settings only while unlocked** (decided 2026-12-28; for M4): the "This vault" settings are editable only at first setup or while fully unlocked. While locked or mixed they're read-only, with a note to unlock first: locked files keep the settings they were locked with, so a change would only take effect at a lock after an unlock anyway. A `stillcrypt.json` edited by hand or pulled from another device still applies at the next lock.

**Progress** *(designer's call, for M4)*: the bar is weighted by bytes plus a fixed cost per file (about 256 KiB's worth, for opening, syncing and renaming it), summed over the stage, check and swap phases. By file count alone, one 95 MB file among a thousand small notes would sit at 99% for most of the run; by bytes alone, the thousand notes would race through 1% while still taking seconds. Next to the bar: the phase, "file N of M", and the current file's name, with its size when it's large. The engine's `onProgress` reports file counts only today; M4 adds the bytes.

**A new password at lock** (decided 2026-12-28; for M4): while fully unlocked, if the password typed doesn't match the vault's current one, lock doesn't start. The panel shows the confirm field and this warning, so one typo can't become the new password:

> **This isn't the vault's current password.** Locking with it sets a new password: every file is encrypted under it, so your next commit changes all of them, and other devices will need the new password. Type it again to confirm.

While locked or mixed, the same mismatch is just "Wrong password. Nothing was changed."

**Missing `stillcrypt.json`** (decided 2026-12-28; for M4): the panel warns before locking, for example: "stillcrypt.json is missing, so this lock uses the default settings (encrypt every note, links on, tags and attachments off) and a new password. If it was deleted by mistake, put it back before locking." When the plugin remembers the vault had one (section 9), the first sentence says it was deleted.

**Too-large files** (decided 2026-12-28; for M4): when the scan finds in-scope files over 100 MiB, the panel shows a warning that some files in the vault can't be encrypted and will stay as plaintext, with the list, so the maintainer can exclude or move them.

**Broken `stillcrypt.json`** (decided 2026-12-28; for M4): if the file doesn't parse, the panel shows a card that can't be closed, and lock and unlock are disabled (core refuses with `BAD_CONFIG` anyway, so nothing changes). With Git conflict markers in it: "stillcrypt.json has a merge conflict. Nothing will be locked or unlocked until it's fixed.", followed by what the two versions differ in (the password, the scope rules, attachments, links, tags). Any other parse error: "stillcrypt.json is damaged: <reason>. Nothing will be locked or unlocked until it's fixed." Merging it is M5 (section 12).

With both footer options off, the panel says that entire files will be encrypted and the graph will show no connections. While unlocked, it shows a reminder that the vault is unlocked; there is no lock-on-quit option.

### M4b decisions (2026-12-29)

The approved mockup (`docs/superpowers/mockups/2026-12-28-m4-side-panel.html`) shows these, including the remembered-password state, save messages and idle lock added for M4b.

- **Modified times are not restored.** Lock, unlock and a password change leave each swapped file with a new mtime, as today. Why: Obsidian notices a swap only by size or mtime (roadmap, M4 check 1), and a password change keeps every encrypted file the same size, so with the mtime put back Obsidian would miss it and keep stale copies. The cost: a file list sorted by modified time reshuffles after each operation.
- **This vault settings save as they change**, to `stillcrypt.json`: toggles and the scope mode at once, the patterns when the box loses focus. A save takes the op lock (so it can't overlap an operation), keeps `kdf` and `check` as they are, writes through a temporary file in `.stillcrypt/` and a rename, and is refused while anything is encrypted (section 13) or recovery is pending. Scan problems don't block a save, since changing the scope can be how someone fixes one. Each pattern line is trimmed, empty lines dropped, and a line that `stillcrypt.json` would refuse is named and nothing is saved *(designer's call)*. A save that changes nothing writes nothing.
- **Remember until Obsidian closes** holds the derived keys (never the password) for this vault after the next lock, unlock or password change that used the password. While held, the password field is replaced by "Password remembered until Obsidian closes." with "Forget it", and the main button runs straight away. Setup and recovery still ask. The keys are dropped by "Forget it", by turning the setting off, when Obsidian closes or the plugin unloads, and when the vault's salt no longer matches them (a pull, or a password change on another device): then the panel says so and asks for the password. A remembered key never sets a new password; to lock with a new one, forget it first.
- **Lock after idle time** (default 15 minutes, whole minutes from 1 to 1440; the field takes digits only, and a value out of range is put back with "Idle time is 1 to 1440 minutes. Kept N.", decided 2027-01-01) needs Remember, and only arms while the keys are held. It counts keyboard, mouse and wheel input in any Obsidian window. When it runs out with the vault unlocked or mixed and nothing running, it opens the panel and locks exactly as the button does (open notes saved and closed, an edit cancels it), and shows a notice. If the lock is refused, a notice says why; it tries again only after another full idle period.
- **Change password** has current, new and confirm fields. It is hidden until the vault has a password, and the warning that every locked file changes once shows only while something is encrypted (unlocked, only `stillcrypt.json` changes). Open notes are guarded as for lock. A wrong current password says "The current password is wrong. Nothing was changed." Remembered keys follow the new password.
- **No "newer StillCrypt" wording** *(2027-01-01; replaces the M4b cards as overengineered)*: a `stillcrypt.json` with a `version` other than 1 is damaged like any other bad config, and a file whose format version or cipher suite this StillCrypt doesn't know is a damaged header.
- **The panel opens by itself** the first time the plugin runs in a vault *(designer's call)*, so it can be found even with the ribbon hidden.
- **Device settings** (Remember, idle lock and its minutes) are kept in the plugin's data; they never reach `stillcrypt.json` (CFG-1).

## 14. Consistency check (dropped)

**Dropped** (2027-01-01). The checks that need no password are the vault status the panel and `stillcrypt status` already show (FSK-2). Unlock decrypts every file before it replaces any, so a damaged file stops it with nothing changed and the file named (FSK-3), and it reports footers it can't map back (FSK-4). `stillcrypt-decrypt` into a temporary folder does the same from a terminal. The repairs are the existing buttons: Lock for stray plaintext, recovery for an unfinished operation.

## 15. Third-party decryption

- `docs/FORMAT.md`: the normative byte-level spec, KDF and HKDF parameters, and the exact `info` strings.
- `test-vectors/`: password, salt, plaintexts (including CRLF, BOM, empty, binary and non-UTF-8) and expected files.
- `tools/stillcrypt-decrypt`: Node CLI with no runtime dependencies, built from core; decrypts a vault or a single file to stdout or a target folder.
- `reference/python/`: an **independent** implementation written from FORMAT.md. It generates and checks the test vectors, which is the main guard against a bug in our synthetic-IV code.

## 16. Testing

- **Unit (vitest, plain Node)**: format strictness; crypto against the test vectors; footer fixtures; rename mapping; scope rules; config validation.
- **Property tests (fast-check)**:
  - lock->unlock->lock is byte-identical (ENC-2);
  - unlock restores exact bytes, for any bytes including CRLF, BOM and invalid UTF-8 (ENC-3);
  - different plaintexts get different IVs.
- **Fault injection**: a FileStore wrapper that throws after operation N. For every N of a lock and of an unlock: crash, run recovery (twice), and assert the full old or the full new state (ATM-1, ATM-3). Also edit a file mid-operation and assert the operation cancels and the edit survives (ATM-5).
- **End-to-end (wdio-obsidian-service, real Obsidian)**:
  - the three "Check first" behaviours;
  - the graph's `resolvedLinks` are equal locked and unlocked (LNK-3);
  - a rename while locked is correct after unlock (LNK-5);
  - the open-note guard;
  - the panel flows.
- **The end-to-end tooling is untrusted** (decided 2026-12-28). `wdio-obsidian-service` and its companions are single-maintainer community packages, so: they are dev dependencies pinned to exact versions, never imported from `src/` and never in `main.js` (a test and a CI check enforce it); the Obsidian versions they download come from a list committed in this repo, not the author's live one, and every link in it must point at Obsidian's own releases; the CI job has read-only permissions, no secrets and no Obsidian account; `.npmrc` sets `ignore-scripts=true`; versions are taken only once they have been out for 14 days; and the Obsidian and ChromeDriver downloads are checked against committed SHA-256 hashes before any test runs. They run on the newest Obsidian by default, and on every listed version (the oldest supported one too) before a release or a change to `minAppVersion` (decided 2026-12-29). They run on a Mac, in a visible Obsidian window (with a slow mode to watch each step), and in CI on Linux only when started by hand, so normal pushes download nothing (decided 2026-12-29). A written manual checklist (`docs/manual-test-checklist.md`) is kept alongside them, and replaces them if this tooling ever looks too risky.
- **Acceptance**: the requirements doc's table, plus "commit leaves no plaintext in HEAD" and "deleting `stillcrypt.json` while locked loses nothing". The table, with the test for each row, is `docs/acceptance.md`. The row "Change one byte of a locked note" now passes when unlock is cancelled and names the file (there is no fsck).
- **Benchmark**: lock 5,000 typical notes, with a target under 60 s on an SSD (SCP-5, measured, not asserted). `npm run benchmark` (`scripts/benchmark.ts`). Measured 2027-01-01 on an Apple Silicon Mac (5,000 notes of 1 to 6 KiB, 18.6 MB): lock 28.5 s, unlock 29.8 s. That is about 5.7 ms a file, almost all of it syncing each file to disk (on macOS a full flush) and renaming it; encrypting 18.6 MB takes about 0.04 s at the 435 MB/s measured for encrypt and decrypt on the same machine (2026-12-28). So the pure-JS HMAC for the synthetic IV is fast enough, and passing Node's native HMAC into the core is not needed (the question left open by the M3a review).

## 17. First task: a throwaway spike

Before building, check by hand in a scratch vault (results go back into this document):

1. Footer links appear in the graph.
2. Text in the `stillcrypt-v1` block adds no links or tags.
3. Renaming a note updates the footer link.
4. A Markdown link with empty text, `[](Note.md)`, counts in the graph.
5. Obsidian treats a rename from `.stillcrypt/staging/...` over a note as a modification of that note, not a delete plus a create that would break links.
6. Saving and closing open note tabs, then reopening them, behaves as expected.

If 1, 3 or 5 fails, the footer or swap design changes before anything else is built.

### Results (2026-12-27, Obsidian 1.16.2, macOS, `sample-vault/M0 checks/`)

All six pass, so the footer and swap designs stand.

| # | Result | Notes |
|---|---|---|
| 1 | Pass | The local graph of `Locked note` shows the link to Other and `#m0tag`, both from the footer only. |
| 2 | Pass | The base64 block adds no links or tags. |
| 3 | Pass | Renaming `Other` to `Other 2` rewrote the footer line to `[[Other 2]] #m0tag`, with the tag kept. "Automatically update internal links" was on. |
| 4 | Pass | `[](Other.md)` became `[](Other%202.md)` on rename, which shows Obsidian tracks it as a link. |
| 5 | Pass | `mv .stillcrypt/staging/0` over `Swap target.md` with Obsidian open: the new content showed, Home's link and Swap target's backlink both survived, and nothing was reported as deleted. |
| 6 | Pass | Edit, autosave and close the tab, then replace the file from a terminal and reopen it: only the new content shows, with no conflict prompt. |

What this means for M2 and M4:

- **Markdown footer links get `%20` encoding on rename.** When M2 maps footer links back on unlock, it must URL-decode the targets of Markdown links.
- **Obsidian writes renamed links in its own "new link format".** In the sample README, `[[M0 checks/Other]]` became `[[Other 2]]` (the shortest unique path). This needs no link resolution: renames map the literal old target to the literal new target, by position in the footer, so whatever form Obsidian writes is carried into the note as written.
- **Rename updates depend on a setting.** Footers only follow renames when Obsidian's "Automatically update internal links" setting is on. M4 should check it and warn when it is off.
- **Not tested: replacing a file while its tab is open.** M4 still closes or saves open tabs before swapping, as designed.

### M2 check 7 (2026-12-27, Obsidian 1.16.2): locked footers against the unlocked graph

Pass. The locked copies of Home and Project X keep the same outgoing note links as their originals. The local graphs differ only where expected:

- **Notes that link to Home** (`Readme for the world`, `With BOM`) appear only around the original, because a locked copy has no incoming links.
- **`[[Comment Link]]` inside `%%...%%`** is a link to Obsidian, and was missing from the locked copy. The maintainer chose to follow Obsidian, so `%%` comments now count (section 8). Obsidian counting links and tags in `%%` comments is long-standing, intended behaviour: [Links that do not affect graph](https://forum.obsidian.md/t/links-that-do-not-affect-graph/28851), [Option to exclude comments from search](https://forum.obsidian.md/t/option-to-exclude-comments-from-search/27631). Links in HTML comments don't count.
- **A property with words around a link** (`note: "see [[Daily/2026-12-26]] here"`) is not a link to Obsidian, so StillCrypt counts a property only when its whole value is one wikilink. This is intended Obsidian behaviour, not a bug: [Links not recognized when substrings of text Properties](https://forum.obsidian.md/t/links-not-recognized-when-substrings-of-text-properties/72602) was closed as unsupported, and [Allow mixing text and links in string fields](https://forum.obsidian.md/t/properties-bases-parse-render-markdown-in-text-properties-allow-mixing-text-and-links-in-string-fields/66542) is an open feature request. If Obsidian adds it, the rule (`WHOLE_VALUE_LINK`) and the golden footers change with it, which is a footer format change.

## Changes to the requirements

| ID | Change |
|---|---|
| ENC-5 | Settings are recorded in every file header (KDF and suite) and in `stillcrypt.json` |
| ENC-6 | Checked against an existing encrypted file, or the `check` value. While fully unlocked, a new password is accepted after confirming it |
| ENC-7 | **Rewritten**: a password change re-encrypts every locked file once; while unlocked it only updates the config |
| ENC-9 | **Removed** (2027-01-01): the key came from the password and salt, so it was only a second copy of the password that stopped working at each password change |
| ENC-10 | **Removed** (there is no key file). Replaced by: every locked file must be decryptable from itself plus the password |
| FSK-1 to FSK-5 | **Removed** (2027-01-01): see section 14 |
| SCP-1 | "Folders chosen by the user" becomes the scope rules (include/exclude globs) in `stillcrypt.json` |
| SCP-3 | The plugin makes no network requests; push runs the user's `git` |
| ATM-8 | **Removed** (2026-12-31): no pre-commit hook; only the panel's own Commit is guarded |
| LNK footer | Embeds appear as plain links |
| New GIT-1 | Commit and push from the panel, always committing a locked vault, with path-only messages |
| New GIT-2 | Pull from the panel, only while Locked; conflicting encrypted files become conflict copies |
| New GIT-3 | ~~First use on a machine detects an already-encrypted remote and joins it with the existing salt and password~~ Dropped (2026-12-31) |
| New FMT-1 | Published FORMAT.md, test vectors, Node CLI decryptor, independent Python reference |
| New CFG-1 | Settings that affect file bytes live in the committed `stillcrypt.json`; device preferences stay local |

## Left to the builder

- Exact module and file names inside the structure in section 5.
- Panel layout and copy (sentence case, per Obsidian guidelines).
- Progress-reporting granularity.
- Exact wording of the commit message body format.
- Retry and timeout values for Windows renames and for stale-lock detection.
