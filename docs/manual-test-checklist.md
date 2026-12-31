# Manual test checklist

The same ground as the end-to-end tests (`tests/e2e/specs/`), checked by hand in Obsidian. Use it before a release, after an Obsidian update, or whenever the automated tests can't run. Kept alongside them by the owner's decision (2026-12-29).

**Set up.** Copy `tests/e2e/vaults/basic/` to a new folder outside the repo, and open it with **Open folder as vault**. In Settings, Community plugins, turn on StillCrypt (build it first with `npm run build`, and copy `main.js`, `manifest.json` and `styles.css` into the vault's `.obsidian/plugins/stillcrypt/`). In Settings, Files and links, turn on **Automatically update internal links**. Never use a vault you care about.

Tick each line only when you saw what it says.

## Setup, lock and unlock

- [ ] The lock icon in the ribbon opens the panel; so does **StillCrypt: Open panel** in the command palette.
- [ ] A new vault says "Not set up", with two password fields and **Set password and lock**.
- [ ] A password under 12 characters, or two that differ, is refused with a message, and no file changes.
- [ ] Setting a password locks the vault: the panel says "Locked", and each note opens as a `stillcrypt-v1` block with a footer of links. `stillcrypt.json` is at the vault's root.
- [ ] While locked, the graph shows the same links as before locking (Alice, Project X and the daily note joined).
- [ ] **Unlock** with the password gives every note back exactly as it was (compare with the fixture in the repo).
- [ ] A notice says how many files were locked or unlocked.

## Wrong and new passwords

- [ ] While locked, a wrong password says "Wrong password. Nothing was changed." and the notes stay locked.
- [ ] While unlocked, a different password shows the card "This isn't the vault's current password." and a confirm field; nothing changes yet.
- [ ] A confirmation that differs says "The two passwords differ." and changes nothing.
- [ ] Typing in the password field again takes the card away.
- [ ] The matching confirmation locks with the new password; afterwards the old password is refused and the new one unlocks.

## Open notes

- [ ] With `Project X.md` open, type a line and click **Lock** at once: the vault locks (it is not cancelled), the tab shows the note again, and after unlocking the line is there.
- [ ] Editing a note while a lock runs (try a vault with many or large notes) cancels it, says so, and leaves the files as they were.

## Renames while locked

- [ ] While locked, rename `Alice.md` to `Alice Smith.md`. After unlocking, `Project X.md` links to `[[Alice Smith]]`.

## Interrupted operations

- [ ] Quit Obsidian (Cmd+Q, or kill it) while a lock runs on a large vault. On the next start, the panel shows "Recovering" briefly, then a fully locked or fully unlocked vault, and `.stillcrypt/` has no `journal.json`, `COMMITTED` or `staging/` left.
- [ ] The CLI shows the same: `stillcrypt status <vault>` reports no unfinished operation.

## Cards

- [ ] "The vault is unlocked" closes with its X, and comes back after a lock and an unlock.
- [ ] While locked, create a new note: after a moment the panel says "Partly locked", with a card saying a file is not encrypted yet. **Lock** encrypts it.
- [ ] Put merge-conflict markers in `stillcrypt.json` (`<<<<<<<`, `=======`, `>>>>>>>` around a changed setting): the panel says "stillcrypt.json needs fixing", the card names the setting, and the main button is disabled. Removing the markers brings it back.
- [ ] Delete `stillcrypt.json` while unlocked: the card says it was deleted.
- [ ] Each card that can be closed stays closed until the vault's state changes; the cards about a new password, a merge conflict, problems or recovery can't be closed.

## Settings

- [ ] On a fresh vault the panel opens by itself the first time the plugin runs, and not on later starts.
- [ ] While unlocked, turning **Keep backlinks working** off shows "Saved to stillcrypt.json." and shows up in `git diff stillcrypt.json`; turning it back on puts the file back as it was.
- [ ] A pattern such as `../x` or `!Public` is named with its line ("Not saved: line N ...") and `stillcrypt.json` doesn't change.
- [ ] With an exclude pattern `Public/**` and a note in `Public/`, a lock leaves that note in plaintext.
- [ ] While locked, the settings are greyed out with "Unlock to change these".

## Remember and idle lock

- [ ] With **Remember until Obsidian closes** on, after one unlock with the password the field is replaced by "Password remembered until Obsidian closes."; **Lock** and **Unlock** run without asking.
- [ ] After quitting and restarting Obsidian, the password is asked for again.
- [ ] **Forget it**, or turning Remember off, brings the field back.
- [ ] With **Lock after idle time** at 1 minute and the password remembered, leave Obsidian untouched (you can use other apps) for a little over a minute: a notice says it is locking, and the vault locks. Moving the mouse over Obsidian before then keeps it unlocked.
- [ ] With idle lock on but nothing remembered yet, the hint says idle lock starts once the password is remembered, and nothing locks.

## Change password

- [ ] Hidden in a new vault. While locked, the card says every locked file will be re-encrypted.
- [ ] With a note open, change the password: open notes are saved and come back, "Password changed." shows, the old password is refused and the new one unlocks.
- [ ] A wrong current password says "The current password is wrong. Nothing was changed."

## Git

Use a vault copy outside any other repository, with `git init`, a local `user.name` and `user.email`, and a bare repository in a local folder as `origin` (`git init --bare <folder>`, then `git remote add origin <folder>`). Nothing should reach a real remote.

- [ ] Before `git init`, the Git section is greyed and hovering it says "This vault isn't in a Git repository." With `git` missing from PATH it says Git isn't installed.
- [ ] While unlocked, the section is greyed with "Lock the vault first. Commit and push work only on a locked vault."
- [ ] While locked, the line above the buttons counts the changes; **Show the commit message** lists the subject and one `M`/`A`/`D` line per path.
- [ ] **Commit** shows "Committed <sha>: StillCrypt: ..." and `git show HEAD:<a note>` is encrypted; `.gitattributes` with `* -text` is in the commit.
- [ ] **Commit** again with nothing changed shows "Nothing to commit."
- [ ] **Push** is greyed with no remote ("This repository has no remote to push to."); with `origin` set it sends the commit ("Pushed 1 commit to origin/main.") and is greyed again ("Nothing to push: ...").
- [ ] A push the remote rejects (commit something else to the bare repository from another clone first) shows "The push failed" with Git's words, and closes with its X.
- [ ] During a merge in the repository the section is greyed with "Finish the merge or rebase in progress first."
- [ ] With Settings, Files and links, Deleted files set to "Move to Obsidian trash (.trash folder)" (the default is the system trash, which leaves no `.trash/`), deleting a note shows "Deleted notes in .trash/ aren't encrypted" in the Git section; adding `.trash/` to `.gitignore` removes it.
- [ ] In a repository with commits from before setup, "Earlier commits are still readable" names the count; closed with its X, it stays closed after restarting Obsidian.
- [ ] With a `.gitattributes` that has other rules, StillCrypt leaves it alone and the card shows the `* -text` line to add.

## Obsidian versions

- [ ] On an Obsidian older than `minAppVersion` (or with `minAppVersion` raised in a test copy of the plugin's `manifest.json`), the plugin changes no file, and the panel says which Obsidian it needs.

## Afterwards

- [ ] The vault folder has nothing left over from StillCrypt beyond `stillcrypt.json` and an empty or missing `.stillcrypt/`.
- [ ] Your other vaults, and Obsidian's own settings, are as they were.
