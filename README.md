# Virtual Monorepo Orchestration

VMO uses Orca's native Runs, Tasks and Dispatches. A worker gets a team Git worktree with its own business checkouts under `repos/`. The coordinator reviews local pull requests and integrates them in order. VMO does not push branches, open remote pull requests or send messages.

[项目结构与流程图](docs/virtual-monorepo-orchestration-architecture.html) · [Coordinator and worker skill](skills/virtual-monorepo-orchestration/SKILL.md)

## Install locally

Use Node.js 22.13 or newer with `node:sqlite` and a local Orca desktop with host API 1.10. Run these commands in the plugin checkout.

```sh
node bin/virtual-monorepo-orchestration.mjs install-cli
vmo install-cli --check
orca plugin validate .
orca plugin dev load . --json
```

Review Orca's access request before approving the development folder. Changes in that folder can restart the trusted worker. Keep the checkout in place. The plugin can install the same links automatically. Put `~/.local/bin` on the setup shell's PATH or use the absolute CLI path. Both `vmo` and `virtual-monorepo-orchestration` run the same program.

## Set up the team repo

In a local Git repo, run `vmo init --with-orca-setup`. This creates [the catalog and configuration](examples/virtual-monorepo/), adds a root ignore rule for the default mount directory, and creates `orca.yaml`. Existing setup commands are preserved. If one already exists, add `vmo setup` to it. Select **wait-for-setup** for the Orca project. With start-immediately, an agent can launch before setup finishes.

Edit `virtual-monorepo/repos.json` on the default branch. Give each repository a unique name, an access mode and a Git URL. Use SSH or HTTPS with credentials managed by Git. Local bare remotes can use absolute `file://` URLs.

Only entries with `autoMount: true` mount by default on unassigned working branches. Explicit assignments replace these defaults. Share the setup, catalog, ignore rules and team context through Git before creating child worktrees.

## Source synchronization

In a linked Run worktree, mounting a URL entry clones it on demand into the primary team checkout's ignored `repos/<name>/` (or configured `reposDir`). Other Runs reuse this checkout. VMO checks the origin and fetches before mounting. It leaves local source branches, edits and existing mounts alone. The panel and CLI share this behavior.

The new mount starts at `--base`, then the catalog's `base`, then the remote default branch, in that order. A missing requested branch or failed fetch stops the mount. To keep a divergent work branch, choose another with `--branch`. A Task uses the exact Run commit captured by `assign` and needs no remote access. Unmounting leaves the persistent clone in place.

For local-only operation, pass `--source <checkout>` or configure `sourcePath`. Short catalog keys still use `sourceMapFiles` and `sourceRoots`. A standalone checkout has no separate primary source directory and uses local lookup only.

## Run one task

In the coordinator's clean working branch, use `vmo context overview`. Mount a baseline for every requested repo. Check the branch and SHA in `vmo workspace`.

```sh
vmo repo mount checkout-api
vmo repo mount schemas --access read-only
orca orchestration run-create --objective "Update checkout validation" --json
orca orchestration task-create --spec "Check schema compatibility and update checkout-api" --json
```

Use the returned IDs as RUN and TASK. Keep the assignment name unique across worktrees of this team Git repo.

```sh
vmo assign validation --write checkout-api --read schemas --run "$RUN" --task-id "$TASK"
orca orchestration worker-start --task "$TASK" --agent codex --worktree new-child --name validation --setup run --json
vmo assign list
```

Setup matches the child name or branch in the same Git repository. If Orca chose a different path, run `vmo setup validation` in the child. Use `--base` on assign only for an ancestor shared by the selected parent baselines. Each writable child gets a branch. Read-only checkouts use a detached HEAD.

A terminal orchestration prompt with Task ID and Dispatch ID can bind the worker automatically. For chats or missing metadata, use the actual receipt and run `vmo bind --task "$TASK" --dispatch "$DISPATCH" --run "$RUN"` in the child. VMO stores this association locally. The coordinator must compare it with the native dispatch before accepting a PR.

Once the worker has tested and committed the changes in the relevant repos, it runs `vmo pr submit --summary "Validate checkout schema"` at the child root and sends its native completion report. The review and merge commands run at the parent root.

```sh
vmo pr list --json
vmo integrate validation --dry-run
vmo integrate validation --cleanup
```

## Review, reject and recover

- The first queued PR for this parent goes first. Each PR pins the team checkout and every writable branch and SHA. Uncommitted changes, changed read-only inputs or stale submissions block integration.
- `vmo pr reject validation --reason "Add the missing test"` records a review decision. A failed integration also records a rejection after successful rollback. Review the returned `send` command before relaying it. The worker keeps its checkout and submits a new PR at the end of the queue.
- Rebase runs on private worktrees. An optional trusted `verifyCommand` in the parent's config runs there before publication, including during dry runs. It can read candidates and pinned read-only inputs via `VMO_VERIFY_REPOS`. Avoid commands with external side effects. `--skip-checks` skips that command. Each changed repo gets a squash commit by default. `--no-squash` keeps rebased commits.
- Git cannot update multiple repositories in one transaction. VMO journals progress in SQLite before each update. If the process dies, inspect `vmo integrate --status`, then use `vmo integrate --abort` to restore unchanged candidates and requeue. Divergent or dirty parents require manual reconciliation.
- `--cleanup` removes safe child mounts after a successful merge. The Orca workspace and Git branches remain. `vmo assign rm validation` retires a pending or safely removable assignment. Check for local changes before removing worktrees in Orca. A removal event cannot restore files deleted by another process.
- Tool denial depends on the host. Claude Code supports blocking recognized edit tools. Other agents can report calls without enforcing the response. Editor checks apply to explicit saves. Shell commands are outside this guard. The PR checks provide another check on the final Git state.

## Storage and migration

The macOS default is `~/Library/Application Support/orca/plugins-data/virtual-monorepo-orchestration/vmo.db`. Set the same absolute `VMO_HOME` directory in the plugin, CLI and setup shell to override it. Use local disk. SQLite owns mounts, assignments, PRs, checkpoints and locks. WAL sidecars are normal. Orca manages its own orchestration database.

For M1 workspaces, finish old jobs and preserve local work before switching. Copy the static catalog and source settings to `virtual-monorepo/`. Existing worktrees and legacy queue data are not imported automatically. VMO refuses to take over unknown checkouts. Use a clean Run worktree.

## Verify

Run `npm ci`, `orca plugin types .`, `npx tsc --noEmit`, `npm test`, `orca plugin check .` and `orca plugin test .`. Tests use disposable Git repos and SQLite databases. Host tests use Orca's test kit. For the loaded development plugin, request `orca plugin dev request . vmo.snapshot --json`.
