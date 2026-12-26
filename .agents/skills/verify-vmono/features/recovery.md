# Interrupted local merges

[Verification map](README.md) · [Recovery model](../../verify-vmono-recovery/MAP.md)

After `doctor` passes, run `node .agents/skills/verify-vmono/scripts/verify.mjs recovery`. The fixture submits the root and api together. Its target verification command waits on a releasable marker with a timeout. Interrupt only the CLI child process started for this test.

| ID | What to check in `recovery.jsonl` |
| --- | --- |
| `recovery-status` | The runner queries `vmono recovery status --json` only in the target. Check the submitted PR ID and `preparing` during verification and again after interruption. |
| `recovery-busy` | While the owner lives, merge and abort return `Busy`. After interruption, ordinary merge returns `Interrupted`. Target HEADs stay at baseline. |
| `recovery-abort` | From the target, `vmono recovery abort --json` returns the PR ID. The same PR is open, the checkpoint is clear and all three target HEADs and worktree lists match baseline. |
| `recovery-resume` | Interrupt the same PR again. Run `vmono recovery resume --json` from the target. Expect `merged`. Compare root and api files and HEADs to the result. Source HEADs and unselected web stay unchanged. The checkpoint clears. |

For a separate manual check, pause verification in your own fixture. Run `vmono recovery status --json` from both trees. Compare the PR ID, target path and phase. After an interruption, run `resume` or `abort` only in the target.

Check both exit signals, recovery receipts, temporary worktree removal, final Git state and `report.json` cleanup. This scenario covers preparation. Check interruptions after a branch update, external edits blocking rollback and desktop recovery separately. In Orca use **Pull requests → Recovery → Resume** or **Abort**, then **Confirm** on the target.

Independent branches may briefly show mixed versions. Use recorded result SHAs only after the PR is merged.
