# Acceptance tests

The acceptance table from the requirements doc, plus the two rows the design adds (section 16), each with the automated test that proves it. `npm test` runs the unit and Node tests; `npm run test:e2e` runs the ones in a real Obsidian.

| Test | Passes when | Covers | Proved by |
| --- | --- | --- | --- |
| Lock, unlock, lock | Both locked copies are identical | ENC-2 | `tests/core/ops/lock.test.ts` "lock, unlock, lock gives byte-identical locked files, and unlock restores the originals"; `tests/tools/lock-cli.test.ts` "unlock then lock gives the in-scope locked samples back byte-identical, and lock is repeatable" |
| Edit one note, then lock | Only that note differs in Git | ENC-2 | `tests/node/acceptance.test.ts` "edit one note, then lock: only that note differs in Git" |
| Unlock and compare | Every file matches its original | ENC-3 | `tests/core/ops/lock.test.ts` (as above); `tests/e2e/specs/lock-unlock.e2e.ts` "unlock gives every note back byte for byte" |
| Lock with both graph checkboxes off | No link or tag text appears in any locked note | LNK-2 | `tests/node/acceptance.test.ts` "links and tags both off: no link or tag text in any locked note" |
| Lock with backlinks on | The graph has the same note links as before | LNK-3 | `tests/e2e/specs/lock-unlock.e2e.ts` "the graph has the same links locked and unlocked" |
| Rename a linked note while locked | The link is correct after unlock | LNK-5 | `tests/e2e/specs/lock-unlock.e2e.ts` "a rename while locked is in the notes after unlock"; `tests/core/ops/unlock.test.ts` "carries a rename made in the footer while locked back into the note" |
| Stop at every step of an operation | Restart gives the full old or new state | ATM-1, ATM-3 | `tests/core/txn/fault-injection.test.ts` "a crash at any point" > "recovers to all-old or all-new, losing nothing" |
| Change one byte of a locked note | Unlock is cancelled and names the file (there is no separate check; design section 14) | ATM-4, FSK-3 | `tests/node/acceptance.test.ts` "one changed byte in a locked note: unlock is cancelled and names the file, nothing changes" |
| Edit a file during an operation | The operation is cancelled and the edit survives | ATM-5 | `tests/core/txn/engine.test.ts` "cancels when a note is edited during the operation, and the edit survives" |
| Commit a locked vault | No plaintext note is in HEAD | Design section 16 | `tests/node/acceptance.test.ts` "a commit leaves no plaintext note in HEAD" |
| Delete `stillcrypt.json` while locked | Unlock loses nothing and brings the file back | Design section 16 | `tests/node/acceptance.test.ts` "deleting stillcrypt.json while locked loses nothing" |

Before a release, also try a copy of a real vault by hand (`docs/manual-test-checklist.md`).
