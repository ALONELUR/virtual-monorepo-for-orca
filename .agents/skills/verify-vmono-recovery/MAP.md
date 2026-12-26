# Recovery model

[Run the checks](SKILL.md) · [Explorer](scripts/explore.mjs) · [Reviewed hashes](sync.json) · [CLI scenarios](../verify-vmono/features/README.md)

## Choose a check

Run the scripts below with Node.js from the project root. Use the path prefix `.agents/skills/verify-vmono-recovery/scripts/`.

| Change | Check | Expected observation |
| --- | --- | --- |
| Merge or checkpoint handling | `check.mjs` | The graph closes when both targets advance. |
| Selection, no-op slices, retry or abort | `check.mjs matrix` | All three graphs close with valid merge and abort outcomes. |
| Explorer or write ordering | `check.mjs mutant` | The checker catches a partially advanced open PR. |
| Final commit and disposal | `cleanup.mjs` | No candidates remain after the merged commit or on retry. |
| Interruption during disposal | `node --test --test-name-pattern='candidate cleanup survives' test/workflow.test.mjs` from the root | Resume removes remaining candidates after the first removal. |

## State transitions

```mermaid
flowchart LR
  O[Open] -->|Merge| P[Preparing]
  P -->|Verified| A[Applying]
  P -->|Resume and rebuild| P
  A -->|Resume and reconcile| A
  P -->|Abort| R[Rolling back]
  A -->|Abort| R
  R -->|Retry abort| R
  R -->|Restored| O
  A -->|Advanced and cleaned| M[Merged]
```

The initial PR selects the root and api in a fixed order. Each source shares a baseline with its target and has either a single new-file commit or no change. Both trees are clean. A PR with no changes anywhere cannot be created. One coordinator acts without external edits, remotes or desktop interaction.

- **Open** has no results or checkpoint. Both HEADs must be original. Try merge.
- **Integrating** has a checkpoint for this PR. Try abort and resume at each reachable cut. During rollback, resume must refuse without changing state.
- **Merged** is terminal. No checkpoint remains. Both HEADs must equal the independently computed squash commits or unchanged originals. Check each result's name, target path and before and after SHAs.

## How the search closes

The checker runs the real JavaScript merge and recovery logic. Wrappers around Git and SQLite in a temporary copy observe durable changes.

1. **Record cuts.** Snapshot after SQLite COMMIT, standalone SQL writes and successful target `merge --ff-only` or `reset --keep` commands. An exit inside an uncommitted transaction maps to the previous durable state. Reads with no projected changes share that state.
2. **Reconstruct.** Store PR state, results, the full recovery record and both target HEADs. Ignore timestamps, dead process locks and random staging paths. Hold source commits, selection and configuration fixed. Restore HEADs, rows and detached candidate trees in the fixture. Preparation directories without a recorded SHA can be empty because recovery discards them. The model assumes temporary resources can be cleaned. Check actual leaks separately.
3. **Explore.** Run each applicable action from every new state. Queue every cut, including cuts during recovery. Expand equal states once. This covers arbitrary finite repetitions of modeled interruptions. Exceeding 128 states in one case is an error. Each legal uninterrupted action must terminate.
4. **Compare.** Check the PR, checkpoint and target HEADs at every cut and return. On return also check source HEADs and lock release. Compute independent expected commits with `git commit-tree` using fixed author, date, tree, parent and message. Completion requires an eventual uninterrupted recovery.

## Reference observations

| Case | Root | api | States | Actions | Observed cuts |
| --- | --- | --- | ---: | ---: | ---: |
| `11` | Advance | Advance | 29 | 55 | 177 |
| `10` | Advance | Stay | 26 | 49 | 149 |
| `01` | Stay | Advance | 24 | 45 | 142 |

Counts include repeated observations. Investigate changed counts against the actual cuts and transitions. Mixed HEADs are allowed while applying. The final-state checks establish recoverability within this model.

## Failures the checks distinguish

**Missing intent record.** The mutant skips the applying checkpoint, advances the root and stops. Abort sees a prepared row and skips the root, leaving a reopened PR with an advanced target. The original records intent and can roll it back.

**Early checkpoint deletion.** A former implementation committed the merged record before disposal. An exit immediately after COMMIT leaked both candidates. Today `publish` calls `dispose` before `finish` while recovery is still possible. A cleanup interruption can resume without recreating removed candidates. Real CLI process exits check this resource lifetime separately.

## Source map

| Code | Review boundary |
| --- | --- |
| [transaction.mjs](../../../lib/transaction.mjs) | `merge`, `publish`, `finish` and `recover` control transaction boundaries, phases, retry direction and rebuilding. |
| [integrate.mjs](../../../lib/integrate.mjs) | `candidate`, `prepare`, `apply`, `rollback` and `dispose` order Git changes and checkpoints. |
| [db.mjs](../../../lib/db.mjs) | `tx`, `run`, `checkpoint` and `exclusive` govern commits, standalone writes and ownership. |
| [pr.mjs](../../../lib/pr.mjs) and [workspace.mjs](../../../lib/workspace.mjs) | `create`, `snapshot`, `show` and `inspectWorkspace` determine selection, source commits and target identity. |
| [local.mjs](../../../lib/local.mjs) and [fixture.mjs](../../../test/fixture.mjs) | `runGit`, `fixture` and `worker` determine command return points, worktrees, identities and initial conditions. |

## Limits

The search excludes arbitrary repository counts or histories, rebase conflicts, non-squash merges, verification side effects, concurrent coordinators, PID reuse, external changes, I/O failures, power loss and interrupted Git internals. Cuts follow successful writes. Extend the model before claiming coverage of SQL or Git errors.
