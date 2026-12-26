# How a local PR crosses repositories

[Home](../README.md) · [User guide](guide.md) · [Recovery test model](../.agents/skills/verify-vmono-recovery/MAP.md)

**One review can cover several repositories. Each Git branch still moves separately.** Virtual Monorepo records the exact commits under review and keeps enough state to recover if a merge stops between updates.

To step through an interrupted merge, open [the interactive diagram](virtual-monorepo-architecture.html) from a local checkout in your browser. GitHub displays the HTML source.

## 1. What shares history?

A workspace is a worktree of a root Git repository. The root tracks a catalog and configuration. A mount makes a child repository available at a path inside that workspace. Each URL entry has one ordinary clone in the primary tree. Other trees link to that clone through Git worktrees.

```text
Target (primary)                 Source (development)
main/                            feature/
  .vmono/                          .vmono/          root configuration
  repos/                           repos/
    api/     ── same Git store ──    api/           independent branches
    schema/  ── same Git store ──    schema/
    web/     ── same Git store ──    web/           unfinished edits
```

Each row shares a Git common directory across the two trees. Different rows have separate Git databases. Two independent clones of the same URL can have identical commits and still fail this identity check.

**Who owns what?** Git stores commits, branches and worktree registrations. Orca creates worktrees and manages agents, task dependencies and messages. Virtual Monorepo manages mounts, local review and recovery. The CLI also works without Orca.

## 2. What enters the PR?

A developer submits `--repo api --repo schema`. The target has a committed `verifyCommand` and a mounted `web`. The check needs the whole application, but the author wants to deliver only two repositories.

| Repository | Files used by the check | Branch the merge may advance |
| --- | --- | --- |
| Root (`.`) | Target HEAD | None |
| `api` | Rebased API candidate | Target API |
| `schema` | Rebased schema candidate | Target schema |
| `web` | Target HEAD, excluding drafts | None |

Mounting and selecting are independent. To include the root, add `--repo .`. For each selected pair, the plugin checks identity, branch, worktree cleanliness and ancestry. It also checks the catalog and mount records for child repositories.

The PR stores a **slice** per selected repository. Each slice identifies the source commit, merge base, repository and branch mapping. The recorded diff remains stable. The target branch can advance between review and merge, so the plugin builds candidates again. If the submitted source or mapping changed, the merge stops.

## 3. When do branches move?

```mermaid
sequenceDiagram
    participant S as Source
    participant V as vmono and SQLite
    participant C as Temporary worktrees
    participant T as Target
    S->>V: Submit selected commits
    T->>V: Review recorded diff and request preview or merge
    V->>V: Lock both workspaces and recheck inputs
    V->>C: Build candidates against current target HEADs
    C-->>V: Return results of configured checks
    alt Preview succeeds
        V->>C: Remove temporary worktrees
        V-->>T: Report proposed changes, leave branches in place
    else Merge succeeds
        V->>V: Save verified plan
        loop Each selected repository
            V->>V: Record intent
            V->>T: Fast-forward target
            V->>V: Record completed step
        end
        V->>C: Remove temporary worktrees
        V->>V: Store results and clear checkpoint together
        V-->>T: Return merged PR
    end
```

Preview and merge each run the target's command with local user permissions. Each repository gets a separate temporary worktree. Symlinks under the temporary root point to the child worktrees. `VMONO_VERIFY_REPOS` lists their physical paths. Tools that resolve symlinks can lose the parent directory context, as in the [Go examples](guide.md#go-modules).

Candidate paths exist only for that attempt. During a real merge, an integration checkpoint exists from preparation through cleanup.

## 4. What survives an interruption?

Suppose the API branch moved from `A0` to `A1` while the schema branch is still at `S0`. A reader can see this mixture. Downstream tasks should wait for `merged` and consume the recorded `results[].after` values.

| Durable phase | What is known | Safe next step |
| --- | --- | --- |
| `preparing` | Candidate construction or verification may be incomplete. | Rebuild on resume, or abort to reopen the PR. |
| `applying` | The verified plan records target HEADs and any read-only verification inputs. Some branches may have moved. | Compare actual HEADs with the recorded plan. Continue remaining steps or roll back eligible changes. |
| `rolling-back` | The target is being restored in reverse order. | Continue abort. Resume is refused. |

A real conflict or verification failure leads to rejection after successful rollback. An unexpected external edit can prevent safe rollback. Preserve the checkout and [inspect the checkpoint](guide.md#recover-an-interrupted-merge).

**Cleanup is part of recovery.** The plugin keeps the checkpoint while removing temporary worktrees. An interruption during cleanup can be resumed. Only then does one SQLite transaction store the final PR result and remove the checkpoint. SQLite serializes cooperating callers sharing that database. Other Git clients can still change files and refs.

## 5. Where to look in the code

| Layer | Responsibility | Entry points |
| --- | --- | --- |
| Interfaces | CLI parsing, panel state and focused workspace dispatch | [CLI](../lib/cli.mjs), [panel](../src/panel.tsx), [worker](../src/worker.ts) |
| Orca integration | Set `VMONO_WORKSPACE_ROOT` and prepend `~/.local/bin` to PATH for recognized local terminal launches. Attempt cleanup on removal. Prompts remain unchanged. | [Hooks](../src/hooks.ts), [installer](../lib/install.mjs) |
| Workspace | Resolve root members, catalog, Git worktrees and mount identity | [Workspace](../lib/workspace.mjs), [worktrees](../lib/worktrees.mjs), [sources](../lib/sources.mjs), [mounts](../lib/mounts.mjs) |
| Review | Snapshot selection, reject, revise, close and replay submissions | [PR](../lib/pr.mjs) |
| Integration | Prepare, verify, advance, roll back and dispose | [Transaction](../lib/transaction.mjs), [Git operations](../lib/integrate.mjs) |
| Local state | Store mount records, PRs, locks and checkpoints in `vmono.db` | [Database](../lib/db.mjs), [setup and cleanup](../lib/runtime.mjs) |

## Run the checks

Run from a trusted checkout. The standalone CLI needs no build step. For development, install the pinned dependencies and generate Orca types before TypeScript checking.

```sh
npm ci
orca plugin types .
npx --no-install tsc --noEmit
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
```

- `npm test` runs the Node.js suite alone. The Orca test runner also loads TypeScript component and worker tests.
- [End-to-end checks](../.agents/skills/verify-vmono/SKILL.md) use local Git fixtures and offline panel scenarios. A desktop test requires its own evidence.
- [Recovery checks](../.agents/skills/verify-vmono-recovery/SKILL.md) explore a bounded two-repository model. Separate process-exit tests cover candidate cleanup.
- [Roadmap](../TODO.md) tracks worktree removal, Go module paths, branch switches and moves.
