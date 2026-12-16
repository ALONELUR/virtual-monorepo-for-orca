---
name: virtual-monorepo-orchestration
description: Use with Orca /orchestration in a team Git workspace containing virtual-monorepo/. Assign repo worktrees, submit local PRs, integrate in order and return conflicts to the originating worker.
---

# Virtual Monorepo Orchestration

Use Orca's orchestration skill for Run, Task, Dispatch, review and messaging. VMO manages local Git mounts and local pull requests on one host. Start at the team worktree root. Check `vmo workspace --json`, `vmo context overview` and the team's AGENTS.md. Inspect each mounted repo's guidance before changing it. Honor approval requirements for commits, messages, pushes and deployments.

## Follow Orca's native directory layout

- For a new team clone, use Orca's suggested parent folder and the repository name. With the default local layout, the primary checkout is `~/orca/<repo>/`. Keep it outside the worktree directory. Avoid `~/orca/workspaces/<repo>/main/` because Orca would group new worktrees under `main`.
- Let Orca create Run and Task worktrees. By default they are siblings at `~/orca/workspaces/<repo>/<worktree-name>/`. Set the parent through Orca and verify `parentWorktreeId` in `orca worktree list --repo id:<repo-id> --json`. Directory nesting does not determine the parent.
- Respect existing clones and custom host settings. Use the paths Orca returns and check `git worktree list --porcelain` for the primary checkout. Never hard-code the example paths or move an existing checkout just to match them.
- Keep persistent source clones in the primary checkout's ignored `repos/`. When mounting a catalog Git URL in a linked Run, VMO clones on first use and fetches on subsequent mounts. Reserve `--source` or `sourcePath` for deliberate local-only operation. Never pull, reset or remove source clones during cleanup.

## Coordinator

1. Use a linked working branch for the Run. Keep the default branch for catalog edits. Confirm the Run contains the shared URLs and mount each required baseline with `vmo repo mount api`. Use the per-repo `base` or remote default unless overriding it with `--base`. Check each branch, HEAD and clean status. Resolve fetch failures before assigning. Task setup uses the pinned Run commits without fetching again.
2. Give one worker an end-to-end task when its repositories change together. Split independent work by file ownership. Put dependencies in native Tasks with `--deps`. Create or use the native Run. Record the real Task ID.
3. Run `vmo assign auth-fix --run "$RUN" --task-id "$TASK" --write api,web --read docs`. Use a unique name across worktrees of the team repo. Specify only required repos. For review use only `--read`.
4. Dispatch with `orca orchestration worker-start --task "$TASK" --agent "$AGENT" --worktree new-child --name auth-fix --setup run --json`. Use the project's wait-for-setup mode. Check the receipt and `vmo assign list`. If hooks cannot identify a chat or terminal, use the receipt's real IDs with `vmo --workspace "$CHILD" bind --task "$TASK" --dispatch "$DISPATCH" --run "$RUN"`. Do not invent IDs or bind another worker's checkout.
5. Review `vmo pr list --json` against the native completion message and inspect every submitted SHA. Check the next PR with `vmo integrate auth-fix --dry-run`. Use `vmo pr reject auth-fix --reason "reason"` for review changes. For an approved PR run `vmo integrate auth-fix --cleanup` in the parent. Each action targets the queue head. Do not skip checks without authorization.
6. A rejected PR retains the child's files. Check the returned dispatch, files and reason before using the suggested Orca send command. Share only relevant diagnostics. The original worker repairs and submits a new PR at the tail. If the dispatch is gone, use Orca recovery and a new assignment.
7. After interruption inspect `vmo integrate --status`. Preserve local edits. Use `vmo integrate --abort` to undo confirmed partial advances and requeue, then retry. If the parent diverged, stop and report both SHAs. After merge check the final SHAs and any cleanup warning. Remove the child in Orca only when its work is safe.

## Dispatched worker

1. Verify the assignment name, paths and access with `vmo workspace --json`. If setup was skipped or is incomplete, run `vmo setup auth-fix` using the assigned name. Stop on missing or unexpected mounts. Ask the coordinator for the receipt if dispatch binding is missing.
2. Edit only assigned write repos and agreed team metadata. Never edit a read-only mount, the source checkout or the parent's copy. Test the change. A reviewer reports findings to the coordinator and does not submit a PR.
3. Once authorized, commit in each changed repo. From the child team root run `vmo pr submit --summary "Describe the change" --json`. Report the PR ID, each repo's branch and HEAD, test evidence and gaps via native worker_done. Keep the submitted commits unchanged.
4. On rejection, fetch the coordinator's latest local baseline SHA from the named parent repo. Resolve conflicts in the child, rerun tests, resubmit and report the new PR ID. Leave parent updates and cleanup to the coordinator.
