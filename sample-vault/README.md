# StillCrypt sample vault

A throwaway vault for trying StillCrypt by hand. Open this folder in Obsidian with **Open folder as vault**. Regenerate it any time with `npm run sample-vault`; your `.obsidian/` settings are kept.

The locked samples use the password **stillcrypt sample password**. It's only for this sample; a real vault's password is yours and never written down.

## What's here

- [[Home]] links to everything, in every link style Obsidian supports.
- [[Alice]] has a heading and a block ID to link to; [[Project X]] has properties with links and tags.
- `Notes/` has a Windows line-endings note, a note with a byte-order mark, mixed scripts, and a note that opts out of the footer.
- `Public/` is the kind of folder you'd exclude from encryption; `stillcrypt.json` does exactly that.
- `Canvas/` and `Bases/` hold non-Markdown files with links inside.
- `attachments/` has PNG, PDF, SVG, WAV and CSV files.
- `M0 checks/` has files already locked by StillCrypt, for the checks below.
- `Footer check/` has locked copies of Home and Project X, for check 7.

## M0 checks

Record pass or fail for each:

1. **Footer links reach the graph.** Open the graph view. [[M0 checks/Locked note]] should link to [[M0 checks/Other]] and show the tag #m0tag. Both come only from its footer.
2. **The encrypted block adds nothing.** The graph and the tag pane show no other links or tags from the locked notes.
3. **Renames update the footer.** Rename `M0 checks/Other` to `Other 2` in Obsidian. The footer line of `Locked note` should change to `[[Other 2]]`.
4. **Markdown-style footer links count.** [[M0 checks/Markdown link footer]] has the footer `[](Other.md)`. It should link to Other in the graph, and update when Other is renamed.
5. **A file swap counts as an edit, not a delete.** With Obsidian open, run this in a terminal from this folder:

   ```sh
   mkdir -p .stillcrypt/staging
   printf '# Swap target\n\nReplaced by a rename from .stillcrypt/staging/0 (check 5).\n' > .stillcrypt/staging/0
   mv .stillcrypt/staging/0 "M0 checks/Swap target.md"
   ```

   Obsidian should show the new content of Swap target. [[M0 checks/Swap target]] keeps its backlink from Home, and nothing is reported deleted.
6. **Close, replace, reopen.** Open `M0 checks/Other` in a tab, close the tab, replace the file from a terminal with `printf 'replaced\n' > "M0 checks/Other.md"`, then reopen it. It should show "replaced", with no conflict prompt.
7. **Locked notes keep their outgoing links (M2).** Compare the **Outgoing links** pane of [[Home]] with [[Footer check/Home (locked)]], and of [[Footer check/Project X (plain)]] with [[Footer check/Project X (locked)]]. Each pair should list the same linked notes. Compare tags in the tag pane with the graph's **Tags** filter on. Both Project X copies have the property `note: "see [[Daily/2026-12-26]] here"`. Obsidian ignores a link with words around it in a property, so neither copy should list Daily.

Also note how Obsidian shows `M0 checks/locked-image.png`, an encrypted attachment (expected: a broken image).

To decrypt the locked samples without Obsidian, from the repository root:

```sh
npm run build:tools
node dist/tools/stillcrypt-decrypt.mjs "sample-vault/M0 checks/Locked note.md"
```
