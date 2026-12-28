# StillCrypt: write-up and requirements

## Overview

StillCrypt is an Obsidian plugin that locks and unlocks a vault with a password from a side panel.

### Features

- **Unchanged notes stay still.** A note you haven't edited encrypts to exactly the same bytes every time, so Git and sync tools see no change. This is what sets StillCrypt apart.
- **Your notes lock and the graph survives.** Backlinks and tags can stay readable below the encrypted text. Each has its own checkbox; with both off, the entire file is encrypted.
- **All or nothing.** An interrupted lock or unlock is always finished or undone, never left half done.
- **Built-in check.** An fsck option finds damaged, mixed or unexpected files.

### Versions

| Version | Behaviour |
| --- | --- |
| 1 | Desktop only. Unlocking writes plaintext to disk; locking replaces it with ciphertext. |
| 2 | Vault files always stay encrypted and are decrypted in memory, in the spirit of VeraCrypt. Uses the same file format. |

### What it protects

| Situation | Protected? |
| --- | --- |
| Git remote, cloud copy or backup made while locked | Yes, note contents |
| Lost laptop, vault locked | Mostly: deleted plaintext may be recoverable from the disk, so use full-disk encryption too |
| Lost laptop, vault unlocked | No |
| Malware or another plugin running while unlocked | No |
| Filenames, folders and file sizes | No, these stay visible |
| Link targets and tags | Only when their checkboxes are off |
| Whether two files or versions are identical | No, this is the cost of repeatable ciphertext |

## How it behaves

### A locked note

The whole original note, including its properties, is inside the encrypted block. The footer below it appears only if backlinks or tags are switched on.

````text
```stillcrypt-v1
(encrypted text)
```
%%stillcrypt-links%%
[[Project X]] [[Alice#Meeting]] ![[diagram.png]] #finance
````

| Backlinks | Tags | Result while locked |
| --- | --- | --- |
| On | On | Graph shows note links and tags |
| On | Off | Graph shows note links only |
| Off | On | Graph shows tags only |
| Off | Off | Entire file is encrypted; notes appear unconnected |

### Links to headings and blocks

A link such as `[[Alice#Meeting]]` or `[[Alice#^a1b2]]` still connects the two notes in the graph, and its heading name or block ID is readable in the footer. While Alice is locked, clicking it can't jump to that spot, because the heading or block is inside the encrypted text. It works again after unlocking.

### Renaming while locked

Obsidian can update a renamed link in the footer, but not in the encrypted text. On unlock, StillCrypt carries the new name into the note, or reports the note if it can't match the links.

### Interrupted operations

Ordinary filesystems can't swap many files in one instant, so a mixed state can exist briefly. After a crash, StillCrypt finishes or undoes the operation before allowing anything else.

## Requirements

"Must" is needed for version 1. "Should" can slip to a later release.

### Encryption and keys

| ID | Requirement |
| --- | --- |
| ENC-1 | Files must be encrypted with AES-256-GCM, with an IV derived from the content using a secret key. |
| ENC-2 | Locking, unlocking and locking again without edits must produce byte-identical files. |
| ENC-3 | Unlocking must restore the original bytes exactly, including line endings, except for link targets renamed while locked. |
| ENC-4 | Passwords of any length above the minimum must work, through a salted, deliberately slow password hash. A single SHA-256 must not be used, because it allows billions of guesses a second. |
| ENC-5 | Encryption and password settings must be recorded with the vault, so they can be upgraded later. |
| ENC-6 | A wrong password must be rejected before any note is changed. |
| ENC-7 | Changing the password must not re-encrypt the notes. |
| ENC-8 | Passwords, keys and note contents must never be logged or saved in plugin settings. |
| ENC-9 | The user should be able to export a recovery key. |
| ENC-10 | The key file must be a normal, visible file in the vault root, so whatever copies the vault copies it too. Setup must tell the user to back it up. |

### Backlinks and tags

| ID | Requirement |
| --- | --- |
| LNK-1 | Backlinks and tags must each have their own checkbox in the side panel. |
| LNK-2 | With both off, the entire file must be encrypted, with no footer. |
| LNK-3 | With backlinks on, graph links between notes must be the same when locked and unlocked. |
| LNK-4 | Links inside code blocks, display aliases and external URLs must not appear in the footer. |
| LNK-5 | Renames made while locked must be applied on unlock, or reported if they can't be matched. |
| LNK-6 | Heading names and block IDs in links may be exposed. Jumping to them is not required while the target is locked. |
| LNK-7 | A note with the property `stillcrypt-links: false` must have no footer, whatever the checkboxes say. |

### Atomicity and recovery

| ID | Requirement |
| --- | --- |
| ATM-1 | An interruption at any point must end, after restart, in the full previous state or the full new state. |
| ATM-2 | No original may be replaced until every new version has been written and verified. |
| ATM-3 | Recovery must run before the panel accepts any other action, and must be safe to repeat. |
| ATM-4 | If any file can't be processed before replacement starts, the whole operation must be cancelled. |
| ATM-5 | Files changed by another program must never be overwritten silently. |
| ATM-6 | Two operations must never run at once on the same vault on one computer. |
| ATM-7 | Recovery data must not contain an unkeyed hash of any plaintext note. |
| ATM-8 | An optional Git hook should block commits while an operation is unfinished or a plaintext note exists. |

### Consistency check (fsck)

| ID | Requirement |
| --- | --- |
| FSK-1 | The check must be read-only; repairs need separate confirmation. |
| FSK-2 | Without a password, it must report the vault state, unfinished operations, damaged headers and unexpected plaintext notes. |
| FSK-3 | With the password, it must also decrypt every file in memory and report failures. |
| FSK-4 | It must report footers that don't match their note. |
| FSK-5 | Results must name each file, the problem and a suggested action. |

### Scope and performance

| ID | Requirement |
| --- | --- |
| SCP-1 | `.obsidian`, `.git`, `.stillcrypt` and folders chosen by the user must be skipped. |
| SCP-2 | Markdown must be covered by default, with attachments as an option. |
| SCP-3 | The plugin must make no network requests. |
| SCP-4 | The interface must stay responsive and show progress. |
| SCP-5 | Locking 5,000 typical notes should take under 60 seconds on an SSD. This is a target to measure, not a tested figure. |

### Not in version 1

Mobile, Obsidian Sync, hidden filenames, in-memory decryption, sharing between users, and secure erasure of old plaintext.

## Side panel

The panel shows the vault's state, one password field and one main button. The button reads Lock or Unlock depending on the state.

| Control | Type | Default | Behaviour |
| --- | --- | --- | --- |
| Status | Label | - | Locked, unlocked, mixed or recovering, with file counts |
| Password | Password field | Empty | Cleared after every use; Enter runs the main button |
| Confirm password | Password field | Hidden | Shown at first setup and password change; 12 characters minimum |
| Lock / Unlock | Button | - | Disabled while an operation or recovery runs |
| Keep backlinks working | Checkbox | On | Leaves link targets readable below the encrypted text |
| Keep tags working | Checkbox | Off | Leaves tags readable below the encrypted text |
| Encrypt attachments | Checkbox | Off | Includes images, PDFs and other files |
| Remember until Obsidian closes | Checkbox | Off | Keeps the keys in memory, so locking needs no retyping |
| Lock after idle time | Number, minutes | Off | Needs the option above |
| Excluded folders | List | Empty | These stay in plaintext |
| Check vault | Button | - | Runs fsck and lists the results |
| Change password | Button | - | Asks for the current and new password |
| Export recovery key | Button | - | Asks for the password and warns before showing it |

With both graph checkboxes off, the panel says that entire files will be encrypted and the graph will show no connections. Changing either one, or the attachments option, changes locked files at the next lock.

There is no "lock when Obsidian closes" option, because Obsidian may quit before the work finishes. The panel shows a reminder while the vault is unlocked instead.

## Suggested design

These are suggestions for the architecture stage, not requirements. Any alternative must still meet the requirements above.

- **Password:** PBKDF2-SHA256 with a random salt and 600,000 rounds, which Web Crypto provides without extra libraries.
- **Keys:** the password unlocks a random master key. Separate keys for encryption and IVs are derived from it, which is what makes password changes cheap.
- **IV:** the first 96 bits of HMAC-SHA256 over the content and any other data the cipher authenticates.
- **Key file:** `stillcrypt-keys.json` in the vault root. Losing it loses the vault, even with the right password, unless a recovery key was exported.
- **Lock and unlock:** write all new versions to a staging folder, verify them, record one commit marker, then swap them in. On restart, no marker means undo and a marker means finish.
- **Packaging:** TypeScript modules bundled into one `main.js`, with encryption logic kept separate from Obsidian so version 2 can reuse it.

## Acceptance tests

Use a disposable vault until all of these pass, then try a copy of a real one.

| Test | Passes when | Covers |
| --- | --- | --- |
| Lock, unlock, lock | Both locked copies are identical | ENC-2 |
| Edit one note, then lock | Only that note differs in Git | ENC-2 |
| Unlock and compare | Every file matches its original | ENC-3 |
| Lock with both graph checkboxes off | No link or tag text appears in any locked note | LNK-2 |
| Lock with backlinks on | The graph has the same note links as before | LNK-3 |
| Rename a linked note while locked | The link is correct after unlock | LNK-5 |
| Stop at every step of an operation | Restart gives the full old or new state | ATM-1, ATM-3 |
| Change one byte of a locked note | Unlock is cancelled and fsck names the file | ATM-4, FSK-3 |
| Edit a file during an operation | The operation is cancelled and the edit survives | ATM-5 |

### Check first

The graph feature depends on three Obsidian behaviours that should be tried by hand before building: footer links appear in the graph, text in the encrypted block adds none, and a rename updates the footer.
