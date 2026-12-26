---
name: verify-vmono-recovery
description: Explore interruptions of a two-repository local PR after changes to merge, apply, rollback, recovery, result storage, Git fast-forwards or SQLite checkpoints. Verify candidate cleanup separately.
---

# Verify merge recovery

After any modeled interruption, including one during recovery, a completed merge must match both expected target HEADs and its result record. A completed abort must restore both original HEADs. A mixed final result could publish incompatible code or leave the reviewer without a recovery option.

## Run the model

From a trusted repository root, run the following command. Omit `matrix` for the case where both branches advance.

```sh
node .agents/skills/verify-vmono-recovery/scripts/check.mjs matrix
```

The reference environment used macOS, Node.js 26.4.0 with SQLite 3.53.2 and Git 2.54.0. No extra packages, Orca, network, Java or global CLI are required. The [fixture](../../../test/fixture.mjs) uses fixed Git identities and timestamps in its own temporary directory. Inspect the new `.orca/verify-vmono-recovery/<run>/report.json`, source hashes and `cleaned` flag after each run.

## Read the result

| Result | Exit | Interpretation |
| --- | --- | --- |
| `PASS` | 0 | Every case reached `fixedPoint: true` under the [model assumptions](MAP.md). Edge fields `from`, `cuts[].to` and `end` index the case's states. |
| `COUNTEREXAMPLE` | 1 | Follow `counterexample` in order. Each segment restarts from the preceding durable state. Compare root and api HEADs to `before` and `expected`. Validate the cut, branches, phase and results before attributing the failure to the product or fixture reconstruction. |
| `REVIEW` | 2 | Reviewed source hashes changed. Inspect the implementation before accepting a new baseline. |
| `ERROR` | 2 | Inspect the original input and error. Possible causes include Git or SQLite failure, reconstruction error, a state limit or a missed mutant. An unexpected exception does not count as safe refusal. |

For a real process interruption run `node --test --test-name-pattern='recover from process exit' test/workflow.test.mjs`. For the full CLI workflow use [verify-vmono](../verify-vmono/SKILL.md).

## Negative control and cleanup

Run each command separately.

1. `node .agents/skills/verify-vmono-recovery/scripts/check.mjs mutant` removes the checkpoint after setting the applying phase in a temporary copy. Require exit 1 **and** `Open PR left a target advanced`. The root advanced while still recorded as prepared, so abort reopened the PR without restoring its HEAD. Confirm the copy was removed.
2. Rerun `matrix` on the original implementation.
3. `node .agents/skills/verify-vmono-recovery/scripts/cleanup.mjs` stops the CLI with exit 77 immediately after the SQLite commit marking the PR merged. Check both HEADs, the empty checkpoint and empty `stages` in every repository under `beforeRetry` and `afterRetry`. Leftovers at either point produce `LEAK` and exit 1. The driver's `cleaned` flag only describes fixture cleanup.
4. `node --test --test-name-pattern='candidate cleanup survives' test/workflow.test.mjs` also interrupts disposal after the first candidate. Require a retained checkpoint, successful resume and no leftover worktree registrations or temporary directories. Verify target HEADs and retry results. Never remove user worktrees.

## Maintain the model

[sync.json](sync.json) records the historical review base `7020e00cbcec18406ceab882a6e6fbb11430b3ac`. The review also covered uncommitted changes such as the new `lib/transaction.mjs`. Use commit `5097dffcf01721b237e77a5b7b373f969476fe5d` to reproduce the reviewed files. It matches all seven hashes.

1. Review `git diff 5097dff -- lib test/fixture.mjs` and `git status --short -uall`. Trace callers, new files and other writers of the same state. The hashes only cover listed files.
2. Match durable writes, state equivalence, reconstruction and result checks in [explore.mjs](scripts/explore.mjs) against the [source map](MAP.md#source-map). New Git commands, SQL writers, dependencies or fields may need new cuts. Change the property only for a documented contract change.
3. Run the original, the mutant, the restored original and cleanup checks. Review counterexamples and evidence before updating hashes, this reference and the map together. Rerun to confirm and note any uncommitted implementation. Report genuine failures before making product changes. For cross-version maintenance use `/maintain-formal-verification-skill` when available.
