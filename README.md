# StillCrypt

**Password-lock your Obsidian vault for Git, without wrecking your Git history or your graph.**

StillCrypt is a desktop Obsidian plugin that encrypts the notes in a vault in place with a password, so the vault can live in a Git repository that is safe to leak, publish by accident, lose with a laptop or an account, or have scraped for AI training. Unlike ordinary file encryption, it keeps Git and Obsidian working the way you expect:

- **Clean Git diffs.** A note you didn't change encrypts to exactly the same bytes every time, so a commit shows only the notes you actually edited.
- **Working links and graph.** An optional plaintext footer of links and tags keeps the graph and backlinks alive while the vault is locked, and renames made while locked carry back into your notes.
- **You choose what gets encrypted.** Include or exclude rules (for example, "everything except `Public/**`") decide which files are locked. Attachments are optional.
- **No lock-in.** Every locked file can be decrypted on its own with just the password, by StillCrypt, by the bundled command-line tool, or by a few lines of code in any language. The format is published.

> **Status: before the first release.** The file format, the encryption core, the vault engine and the command-line tools are done and tested (M1 to M3). The plugin's side panel can lock and unlock, change the password, and has its settings, Remember and idle lock (M4), and can commit, pull and push a locked vault and discard changes (M5). The benchmark and acceptance tests are done (M6). The release (M7) is next. See [Roadmap](#roadmap). Don't use it on a vault you care about yet.

---

## Why another encryption plugin?

Most encryption tools pick a fresh random value every time they encrypt. That's normally good practice, but it is hostile to Git: lock a 2,000-note vault and **every file changes**, even the 1,995 you never touched. Every commit rewrites the whole vault, diffs are useless, the repository grows with each lock, and pulling on another machine conflicts everywhere.

StillCrypt instead derives that value from the note's own content (a *synthetic IV*, the approach `git-crypt` uses). Same note, same password: same bytes.

```text
$ git status          # after unlocking, editing one note, and locking again
modified:   Projects/Q1 plan.md
```

Because unchanged notes are byte-identical on every machine, pulling a locked vault merges cleanly: only notes edited on both machines can conflict.

The price is small and stated openly: someone with the repository can tell when two files, or two versions of a file, are identical. They can't read either one.

## How it works

### A locked note

A locked Markdown note is still a `.md` file, under its original name:

````markdown
```stillcrypt-v1
AQEACSfAc3RpbGxjcnlwdC1kZW1vIVTes8Ab/lh3WuzK3g6A/qepMZ8f3er3zkFNChckfQgTl9S5
uMbLu4vXEDja0gTGyz160NjsDcFIeZ/slw7SHbERg50xUWZqdCj6YWZ8pCbyMeFy5FVXEwkcQZxX
...
```
%%stillcrypt-links%%
[[Project X]] [[Alice#Meeting]] [[diagram.png]] #finance
````

- The fenced block is the encrypted note: AES-256-GCM, with a key derived from your password.
- The line after `%%stillcrypt-links%%` is the **optional footer**, in plain text. Obsidian reads those links and tags, so the graph, backlinks and tag pane keep working while the note is locked.
- The base64 sits inside a code fence and never contains `[`, `#` or `%`, so it adds no false links or tags.

### Links survive renames while locked

If you rename `Project X` to `Project Y` while the vault is locked, Obsidian updates the footer as it would any link. When you unlock, StillCrypt notices the footer changed and rewrites the matching links inside the note, keeping their aliases, headings and style. Git shows every change, so nothing happens silently.

The footer is entirely optional, and you choose what it exposes:

| Setting | Default | The footer shows |
|---|---|---|
| Keep backlinks working | On | Link targets |
| Keep tags working | Off | Tags |
| Both off | | No footer: the whole note is opaque, and the graph shows no connections while locked |

A single note can opt out with `stillcrypt-links: false` in its properties.

### Choosing what gets encrypted

Rules live in a small `stillcrypt.json` in the vault root, which is committed, so every machine behaves the same:

```json
{
  "scope": { "mode": "exclude", "patterns": ["Public/**", "Templates/**"] },
  "attachments": false,
  "footer": { "links": true, "tags": false }
}
```

- **`exclude` mode** encrypts everything except the patterns. **`include` mode** encrypts only the patterns.
- **Patterns** are globs relative to the vault root (`*`, `**`, `?`, `[abc]`, `{a,b}`), matched case-sensitively. A folder name such as `Private` or `Private/` covers everything inside it. Characters like `( ) + @ |` are literal, so `Archive (2024)` works as written. Patterns starting with `!` are not allowed: use `include` mode instead.
- **Markdown notes** are encrypted by default. With `"attachments": true`, every other in-scope file is encrypted too: images, PDFs, canvases, bases and anything else.
- `.obsidian/`, `.git/`, dot-files and StillCrypt's own files are never encrypted.
- Files Git ignores (and doesn't track) are left alone: they never reach a commit. A vault with `node_modules/` or a venv in `.gitignore` isn't slowed down by them. A file locked before it became ignored stays locked, and keeps its old password through a password change.
- **Files over 100 MiB are never encrypted** and stay as plaintext; `stillcrypt status` lists them, and the plugin will warn about them. Exclude or move them if they shouldn't be in the vault. (GitHub rejects files that size anyway.)
- Losing `stillcrypt.json` loses no data: every locked file carries what's needed to decrypt it.

Encrypting or decrypting a single selected file from the file menu is planned for after v1.

### Git, built in

The side panel has a **Git** section with **Commit**, **Pull** and **Push** buttons and **Discard changes**, using the `git` already installed on your computer (your SSH keys and saved logins stay with Git):

- Commit, Pull and Push work only while the vault is locked; Lock and Unlock stay separate, and Git never locks or unlocks the vault. Before committing, StillCrypt checks what Git staged and refuses if a note in scope would go in as plaintext.
- Nothing contacts a remote unless you press Pull or Push, so StillCrypt works offline, with commits as checkpoints.
- **Pull** never needs the password. A note edited on two devices keeps this device's version in place and saves the other device's beside it, in the same folder, as `<name> (remote conflict).md`, still encrypted; unlock to compare them. What can't be merged automatically (different passwords with new commits on both sides, or `stillcrypt.json` changed on both) stops with nothing changed, for you to merge the standard Git way. Dot files (`.obsidian/`, `.gitignore` and the like) are this device's: uncommitted ones don't block a pull (unless the pull would overwrite one: then Git refuses, in its own words), and where both devices committed a change to one, this device's version is kept, with no conflict copy.
- **Discard changes** puts every file in the vault folder back to the last commit, after asking; new files go to the system trash. It works locked or unlocked, and an unlocked vault ends up locked. The confirmation lists any dot files it would reset too, and changes outside the vault folder are left alone.
- If `stillcrypt.json` was deleted, the panel offers to restore it from the last commit that has it.
- Only the vault's own folder is committed, even when the vault sits inside a bigger repository.
- Commit messages list file paths only (`StillCrypt: 3 changed, 1 added`), never note contents, and are never generated by AI.
- The section warns when `.trash/` would be committed in plaintext, and when the repository has commits from before StillCrypt was set up.

A second computer starts from a clone of the repository: it opens Locked, and the existing password unlocks it.

### Safe if something goes wrong

Lock and unlock are all-or-nothing across the vault. New versions are written to a staging folder, verified by decrypting them again, and only then swapped in with atomic renames. If Obsidian or your computer crashes mid-way, StillCrypt finishes or undoes the operation on the next start. A note is never left half-written, and nothing ever loads the whole vault into memory.

## What it protects, and what it doesn't

| Situation | Protected? |
|---|---|
| Git remote, clone, backup or scrape of commits made while locked | **Yes**, note contents |
| Lost laptop with the vault locked | Mostly. Deleted plaintext may be recoverable from disk; use full-disk encryption |
| Lost laptop with the vault unlocked | No |
| Malware, or another plugin, while unlocked | No |
| File names, folder names and file sizes | No, they stay visible |
| Link targets and tags | Only when the footer options are off |
| Commits made **before** you started using StillCrypt | No. Old history stays readable; StillCrypt warns you and never rewrites history |
| Old commits after a password change | They still open with the old password |
| Offline password guessing against a leaked repository | Slowed by PBKDF2 (600,000 rounds). Use a strong password of 12 or more characters |

StillCrypt is built for one person keeping a private vault in Git. It does not protect against someone who can write to your repository and tamper with files, and it does not support mobile or Obsidian Sync.

**There is no password recovery.** Notes are encrypted with AES-256; if you forget the password, they're gone. Might as well move on, unless you have a hidden backdoor.

## Using the plugin

StillCrypt works from a side panel. It opens by itself the first time the plugin runs in a vault; after that, open it with the lock icon in the left ribbon, or with **StillCrypt: Open panel** in the command palette. The panel says whether the vault is locked, unlocked or partly locked, and how many files are in each state.

- **First setup.** Type a password twice (at least 12 characters) and choose **Set password and lock**. There is no way to recover a forgotten password, so keep it somewhere safe.
- **Lock.** Type the vault's password and choose **Lock**. Open notes are saved and their tabs emptied while files are replaced, then reopened. Typing a different password while the vault is fully unlocked asks you to type it again, then locks every file with the new one.
- **Unlock.** Type the password and choose **Unlock**. Renames made while locked are carried back into the notes.
- **Change password.** Under **Change password**, type the current password and the new one twice. A locked vault has every locked file encrypted again under the new password, so your next commit changes all of them; an unlocked one only changes `stillcrypt.json`. Hidden until the vault has a password.
- **This vault** settings are saved in `stillcrypt.json`, the same on every device: keep backlinks working (on by default), keep tags working, encrypt attachments, and what gets encrypted (everything except some patterns, or only some patterns, one glob per line). Each change is saved as you make it. They can be changed only while nothing is encrypted, since locked files keep the settings they were locked with.
- **This device** settings stay on this computer. **Remember until Obsidian closes** keeps the key in memory after you next lock or unlock with the password, so you aren't asked again until Obsidian quits; **Forget it** drops it at once. **Lock after idle time** (needs Remember) locks the vault after that many minutes with no keyboard or mouse use in Obsidian.
- **If something goes wrong.** Every lock and unlock is all-or-nothing. A wrong password changes nothing. Editing a note during an operation cancels it. If Obsidian quits part-way, the operation is finished or undone the next time it starts.

Cards in the panel explain anything that needs attention: the vault is unlocked, some files aren't encrypted yet, `stillcrypt.json` is missing, damaged or has a merge conflict, a password is new, or an interrupted operation needs you. Cards that only inform can be closed, and stay closed until the vault's state changes.

## Decrypting without StillCrypt

Your notes should never depend on this plugin existing. Each locked file is self-contained: the password plus that one file is enough.

**Node CLI** (a single file; needs Node.js 22.22+ or 24.15+):

```sh
npm install && npm run build:tools

# a whole vault, into a new folder outside it
node dist/tools/stillcrypt-decrypt.mjs path/to/vault --out path/to/plain-copy

# one file, to the terminal
node dist/tools/stillcrypt-decrypt.mjs "path/to/vault/Some note.md"
```

The password is prompted for and not shown. Use `--password-stdin` to pipe it in. The CLI checks the password before writing anything, keeps going past damaged files and lists them at the end.

**Python** (an independent implementation that uses only the `cryptography` package):

```sh
python reference/python/stillcrypt_ref.py decrypt "Some note.md" --password-stdin < password.txt
```

**Your own code**: [`docs/FORMAT.md`](docs/FORMAT.md) specifies the format byte by byte. Decryption is standard PBKDF2, HKDF and AES-256-GCM, which every platform has. [`test-vectors/v1.json`](test-vectors/v1.json) gives inputs and expected outputs to check an implementation against, including files that must be rejected.

## Checking a vault from the command line

`stillcrypt status` shows a vault's state without a password: locked, unlocked, mixed or recovering, how many files a lock would encrypt, which salt the encrypted files use, and any problems. It prints paths and counts only, never file contents.

```sh
npm install && npm run build:tools
node dist/tools/stillcrypt.mjs status path/to/vault          # summary
node dist/tools/stillcrypt.mjs status path/to/vault --list   # plus one line per file
```

It exits 0 when all is well, 3 when it finds a problem (such as files locked with different salts, or a damaged header), and 1 for a bad `stillcrypt.json`.

The same tool locks and unlocks without Obsidian:

```sh
node dist/tools/stillcrypt.mjs lock    path/to/vault   # asks for the password (twice on first use)
node dist/tools/stillcrypt.mjs unlock  path/to/vault
node dist/tools/stillcrypt.mjs passwd  path/to/vault   # change the password
node dist/tools/stillcrypt.mjs recover path/to/vault   # finish or undo an operation a crash interrupted
```

Each is all-or-nothing, and each first finishes or undoes anything a crash left behind. `--password-stdin` reads the password from standard input instead (for `passwd`, the current one and then the new one, one per line). While nothing is encrypted, `lock --new-password` locks with a password that isn't the vault's current one: typed, it asks for it twice (with `--password-stdin`, the flag is the confirmation), and it encrypts every file under it with a new salt, so other devices need the new password. Without the flag, a different password is refused; on a locked vault, use `passwd`. Every operation adds `.stillcrypt/` to the vault's `.gitignore`, because its working folder briefly holds plaintext during an unlock. Exit codes: 0 done, 1 usage or bad config, 2 wrong or too-short password, 3 the vault has problems or read-only files, 4 another operation is running, a file changed mid-way, or recovery needs you.

## Try it: the sample vault

`sample-vault/` is a small demo vault with notes, links, tags, attachments, a canvas, a base, and a few pre-locked files. Run `npm run sample-vault:plugin` to build the plugin and copy it into the vault, then open the folder in Obsidian with **Open folder as vault** and turn on community plugins when asked (Settings, Community plugins). StillCrypt's lock icon appears in the left ribbon. The password for its locked files is `stillcrypt sample password`. Rebuild it at any time with `npm run sample-vault`.

## Roadmap

| | Milestone | Status |
|---|---|---|
| M0 | Check how Obsidian treats locked notes, footers and file swaps | **Done** |
| M1 | File format, encryption core, Python reference, test vectors, decrypt CLI | **Done** |
| M2 | Link and tag footer, rename mapping | **Done** |
| M3 | Vault engine: config and scope rules, vault state, all-or-nothing lock and unlock, crash recovery, password change, and the `stillcrypt` CLI | **Done** |
| M4a | Obsidian plugin: side panel, lock and unlock, open-note handling, recovery at startup, end-to-end tests | **Done** |
| M4b | Plugin settings, remembering the password, idle lock, change password | **Done** |
| M5a | Git: commit and push from the panel | **Done** |
| M5b | Git: pull, conflict copies, discard, restore stillcrypt.json | **Done** |
| M6 | Benchmark and acceptance tests | **Done** |
| M7 | Release | Planned |
| Later | Encrypt or decrypt a single file; in-memory decryption; other editors (the core has no Obsidian code) | Ideas |

The design is in [`docs/superpowers/specs/2026-12-26-stillcrypt-design.md`](docs/superpowers/specs/2026-12-26-stillcrypt-design.md).

## Development

Needs Node.js 24 or later. The Python reference needs Python 3.9 or later.

```sh
npm install
npm test            # vitest: core, CLI, sample vault
npm run lint        # includes a rule that keeps Obsidian and Node imports out of src/core
npm run typecheck
npm run build       # plugin bundle (main.js)
npm run build:tools # standalone CLIs in dist/tools

python3 -m venv reference/python/.venv
reference/python/.venv/bin/pip install -r reference/python/requirements.txt
reference/python/.venv/bin/pytest reference/python
```

### End-to-end tests in real Obsidian

```sh
npm run build
npm run test:e2e                     # the newest Obsidian in tests/e2e/versions.json
E2E_VERSION=all npm run test:e2e     # every version there, the oldest supported one too (before a release)
E2E_VERSION=1.13.4 npm run test:e2e  # one version
E2E_SLOW_MS=600 npm run test:e2e     # one window at a time, pausing after each step, to watch it
```

These open real Obsidian windows on a temporary copy of `tests/e2e/vaults/basic`, in a throwaway profile; your own Obsidian, its settings and your vaults are not touched. The first run downloads that Obsidian and its ChromeDriver from GitHub into `.obsidian-cache/` (about 600 MB per version on macOS), and every download is checked against `tests/e2e/downloads.sha256`. In CI they run only when started by hand (Actions, "Run workflow"). [docs/manual-test-checklist.md](docs/manual-test-checklist.md) is the same ground covered by hand.

### Dependencies

Every dependency, runtime and development, and those of the Python reference, is pinned to an exact version (`.npmrc` sets `save-exact=true`, and a test checks `package.json` against `package-lock.json` and that `reference/python/requirements.txt` has only exact versions). A new version is taken only once it is at least 14 days old: `.npmrc` sets `min-release-age=14`, which npm 11.10 and later enforce. `.npmrc` also sets `ignore-scripts=true`, so no package runs code at install time. That also skips this repo's own `version` script, so a version bump is `npm version <x> --ignore-scripts=false`. The end-to-end tooling (WebdriverIO, `wdio-obsidian-service`) is treated as untrusted: it is never bundled into `main.js` (CI checks), it runs with read-only CI permissions and no secrets, and the Obsidian versions it may download are listed in this repo, not fetched from its author.

Layout: `src/core/` holds the format, crypto, footer, config, scope rules, vault scan, transaction engine (`txn/`) and operations (`ops/`), with no Obsidian or Node dependencies. `src/node/` has the Node file access and process info. `src/plugin/` is the Obsidian layer. `tools/` has the CLIs. `reference/python/` is the independent implementation that also generates the test vectors.

## License

[MIT](LICENSE) Copyright (c) 2026 Arvind Krishna
