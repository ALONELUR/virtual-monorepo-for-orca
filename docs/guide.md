# Working with Virtual Monorepo

[Home](../README.md) · [Architecture](architecture.md) · [Agent workflow](../skills/vmono/SKILL.md)

[Local example](#try-a-local-pr) · [Project setup](#configure-a-project) · [Mounts](#choose-a-starting-point) · [Review](#review-a-local-pr) · [Verification](#verify-the-combination) · [Recovery](#recover-an-interrupted-merge) · [Cleanup](#clean-up) · [Uninstall](#remove-user-links)

## Try a local PR

This example creates a **root repository** for workspace configuration and an **API repository** for code. The root has two Git worktrees. Each gets its own checkout of the API. The API branches share Git objects, so you can review a commit without pushing it.

Run the following blocks in order in a fresh POSIX shell with `vmono` on your `PATH`. The temporary directory and local Git identity are for this example only. Close the shell when finished to restore your usual environment.

### 1. Create the target

```sh
LAB=$(mktemp -d "${TMPDIR:-/tmp}/vmono.XXXXXXXX")
LAB=$(cd "$LAB" && pwd -P)
export VMONO_HOME="$LAB/state"
export GIT_AUTHOR_NAME="Demo" GIT_COMMITTER_NAME="Demo"
export GIT_AUTHOR_EMAIL="demo@example.invalid" GIT_COMMITTER_EMAIL="demo@example.invalid"
DST="$LAB/main"
SRC="$LAB/feature"

git init -q -b main "$LAB/api"
echo original > "$LAB/api/message.txt"
git -C "$LAB/api" add message.txt
git -C "$LAB/api" commit -qm "Add message"

git init -q -b main "$DST"
cd "$DST"
vmono init
vmono repo add api --url "file://$LAB/api" --base main
git add .vmono .gitignore
git commit -qm "Register the API"
vmono mount api
```

The original API clone lives at `$DST/repos/api`. The root repository tracks the catalog and ignores the checkout.

### 2. Make a change in a second worktree

```sh
git worktree add -b feature "$SRC"
cd "$SRC"
vmono mount api --from "$DST"
vmono status --json
echo revised > repos/api/message.txt
git -C repos/api add message.txt
git -C repos/api commit -qm "Revise the message"
vmono pr create --target "$DST" --repo api --summary "Revise the API message"
```

The first PR in this empty database is `1`. Its `slices` array has one entry, `api`. In your own project, use the returned ID.

### 3. Review and merge from the target

```sh
cd "$DST"
vmono pr diff 1
vmono pr merge 1 --dry-run
cat repos/api/message.txt
vmono pr merge 1
cat repos/api/message.txt
vmono pr show 1 --json
echo "$LAB"
```

The first `cat` prints `original`. The second prints `revised`. The PR now says `merged` and records the API's `before` and `after` SHAs. The root branch has not moved.

Follow the [cleanup steps](#clean-up) before removing `$SRC`. The lab directory printed above still contains the primary repositories and local database. Remove that directory only when you are done inspecting it.

## Configure a project

Start in the primary worktree of the root repository. Substitute your repository URLs and base branches. Keep credentials out of tracked files.

If you already have a custom `orca.yaml`, replace the first command with `vmono init`. Add `vmono setup` to the existing `scripts.setup` yourself. The `--with-orca-setup` option rejects chained commands such as `echo hello && vmono setup`.

```sh
vmono init --with-orca-setup
vmono repo add api --url git@code.example:team/api.git --base main
vmono repo add schema --url https://code.example/team/schema.git --base master
vmono repo list
vmono mount api schema
```

| File | What to review before committing |
| --- | --- |
| [`.vmono/repos.json`](../examples/.vmono/repos.json) | Each entry has a unique `name`. A URL entry uses `repo` and optionally `base`. Set `autoMount: true` only for repositories every new tree needs. |
| [`.vmono/config.json`](../examples/.vmono/config.json) | Set `name`, optionally `reposDir` and a trusted `verifyCommand`. Keep the checkout directory consistent and ignored across trees. |
| `.gitignore` | Exclude the mount directory, normally `/repos/`. |
| `orca.yaml` | Check that `scripts.setup` runs `vmono setup` and that the setup shell can find `vmono` on its `PATH`. |

Commit the reviewed configuration before creating development worktrees. Create them with Git or Orca. In an Orca group, run commands at the configured Git member. If more than one member qualifies, pass `--workspace /absolute/member/path`.

- **Catalog changes.** Use `vmono repo edit api --base release` or `vmono repo remove api` to change the list. In the panel, use **Workspace** on `main` or `master`.
- **Refresh.** `vmono repo fetch api` updates remote tracking refs without pulling, resetting or switching the primary clone. Verify the origin URL when changing sources.
- **Setup.** `vmono setup` fills missing automatic mounts. Running it twice leaves existing mounts alone. Other repositories can be mounted at any time.
- **Shared state.** The CLI, setup process and Orca worker must see the same database. The default is `plugins-data/virtual-monorepo/vmono.db` under Orca's data directory. If you set `VMONO_HOME`, use the same absolute directory everywhere.

## Choose a starting point

On `main` or `master`, **Workspace** shows the catalog without mount controls. Run `vmono mount api schema` in the target root for missing mounts. A clone on disk alone does not register a mount. On other branches, use **Workspace → Other → Mount**.

Check `vmono status --json` on both sides for the actual path, branch, SHA and dirty state. The root branch and Orca sidebar hierarchy do not choose the child commits.

| Command | Starting commit for a new child branch |
| --- | --- |
| `vmono mount api web` | Each repository's configured base. A URL without a base uses the remote HEAD. |
| `vmono mount api --base release` | A local branch wins over a remote branch of the same name. Use `origin/release` for the remote or pass a commit SHA. |
| `vmono mount api web --from ../main` | Each mounted HEAD in that sibling, including unpushed commits. Staged, unstaged and untracked files stay behind. |
| `vmono mount api --source /path/to/api` | Use a local Git source for a catalog entry without a URL. |

`--from` resolves relative to the receiving worktree root and excludes `--base` and `--source`. A missing or mismatched source mount stops the operation. For one repository, `--branch NAME` names the working branch. Remounting an existing branch preserves its history. Use a fresh branch if the explicit starting point differs.

The primary tree registers the current HEAD of its ordinary URL clone. It does not switch that clone in place. Batch operations check names and paths up front, but a later transfer can fail. Check status and retry only the missing mounts. The aliases `repo mount` and `repo unmount` also work.

## Review a local PR

Set `SRC` and `DST` to the absolute paths of the development and target worktrees of the same root repository. The author chooses at least one repository. Repeat `--repo` for each one. Include `--repo .` to deliver commits from the root.

```sh
vmono --workspace "$SRC" pr create --target "$DST" --repo api --repo schema
vmono --workspace "$DST" pr list
```

**Before submitting**, inspect all commits since the shared base, including inherited commits. Selected child repositories must be cataloged and mounted on both sides. Each pair must share its Git common directory, have distinct branches, a unique merge base and clean working trees with no Git operation in progress. At least one selected repository must have a committed change. Unselected drafts stay local.

**For agent workflows**, `pr create --source DIR` can specify a different source explicitly. Add `--dispatch ID` to record the originating task. Optional `--run ID` and `--task-id ID` require `--dispatch` and provide context for reviewers. A local PR also works without any Orca task identifiers.

**For the Coordinator**, open **Workspace → Review instructions** in the receiving worktree and save the conditions that should block a merge. For example, “If an API change breaks compatibility, leave the PR open and report the affected clients.” Clearing the field and saving removes the instructions. VMono stores them locally by worktree path, outside Git.

Read `reviewInstructions` with `vmono --workspace "$DST" pr show 12 --json` at review time and again before merging. The field is absent on the source side or when unset. Updates apply to existing PRs. **Agent review → Copy** on an open incoming PR copies the current instructions and PR details for pasting into a chat. Copying never starts an agent or runs verification. The instructions guide the reviewer and do not change merge permissions.

**Before merging**, read the target's verification command. Use the actual PR number in place of `12`.

```sh
vmono --workspace "$DST" pr show 12
vmono --workspace "$DST" pr diff 12
vmono --workspace "$DST" pr merge 12 --dry-run
```

The diff uses the recorded base and source HEAD. Preview builds candidates against current target HEADs. A successful preview leaves an open PR and moves no target branch.

| Decision | Action |
| --- | --- |
| Accept | Run `vmono pr merge 12` in the target. The default squashes per repository. Use `--no-squash` on both preview and merge to keep rebased commits. |
| Request changes | Run `vmono pr reject 12 --reason "Add a test"` in the target. Commit revisions in the source and create a new PR. Check `previousPr`. |
| Withdraw | Run `vmono pr close 12` from either side. |

Only one PR can be active for a given source and target pair. Replaying the same submission returns the original record, even after rejection or closure. Choose the merge order by ID. Source branches stay in place. Start subsequent work from the updated target.

## Verify the combination

Commit a command in the **target** root's `.vmono/config.json`. For example, if the root already contains a test runner, add the following property.

```json
{
  "verifyCommand": "node scripts/check-api-schema.mjs"
}
```

Both preview and merge execute it with your local permissions. Review the command and candidate code before running them. Temporary Git worktrees isolate files but do not sandbox side effects.

The command runs in a temporary root. Selected repositories supply candidate versions. The unselected root and other valid target mounts supply their committed versions. A conflict or failed check during a real merge can reject the PR. Inspect `pr show` for details.

Child paths such as `repos/service` are symlinks to separate temporary worktrees. `VMONO_VERIFY_REPOS` maps repository names to their physical paths in JSON, with `.` for the root. Never persist those paths.

### Go modules

In both layouts below, `go test -C repos/service ./...` passed in the ordinary worktree but failed during preview. Like `cd -P`, `-C` used the physical directory. Go lost the parent `go.work` or the sibling `../contracts`.

These commands passed preview and merge from the temporary root on macOS with Go 1.26.4.

| Layout | `verifyCommand` |
| --- | --- |
| Root `go.work` lists both modules | `go test ./repos/contracts/... ./repos/service/...` |
| No `go.work`. The service's `go.mod` replaces a dependency with `../contracts` | `(cd repos/service && go test ./...)` |

In the `go.work` example, the root has no module. A bare `go test ./...` fails there even in the ordinary worktree. For the relative `replace` example, keep the logical path with plain `cd`. Passing the physical service path from `VMONO_VERIFY_REPOS` to `go test -C` bypasses the temporary root.

Test your command in a normal worktree, then run `vmono pr merge 12 --dry-run` with your PR number.

## Recover an interrupted merge

Run `vmono recovery status --json` from either side. Confirm the PR, target path, branches and current HEADs. Preserve unexpected edits. Run `resume` and `abort` from the **target** only.

| Checkpoint | Next action |
| --- | --- |
| `null` | Look up the PR with `pr show`. A completed merge may already have cleared its checkpoint. |
| `preparing` | `vmono recovery resume` rebuilds candidates and runs checks again. `vmono recovery abort` cancels this attempt. |
| `applying` | Resume checks target HEADs before completing the remaining work. With `verifyCommand` configured, it also checks the paths and HEADs of unselected verification inputs. Abort rolls back eligible advances in reverse order. |
| `rolling-back` | Only `vmono recovery abort` can continue the rollback. |

A successful abort reopens the PR. If an external edit or unknown HEAD blocks recovery, keep the worktrees and checkpoint intact. Record the repository, branch and SHA before intervening. Never force-reset a tree to silence a recovery error.

## Clean up

Use `vmono unmount api web` to release specific clean mounts. The local branches remain. Unmounting the primary clone removes its registration and preserves the clone.

**Git can delete ignored files when it removes a worktree, even without `--force`.** `vmono cleanup` checks files and commits in linked child worktrees. It does not check root files or root commits. It leaves primary clones in place.

1. In the source root, run `vmono cleanup` to unmount linked child worktrees. Stop if it refuses. Active PRs, unfinished integrations, unexpected child HEADs, and modified, untracked or ignored child files can block cleanup.
2. In the same root, review `git log --oneline main..HEAD`. Replace `main` with the target branch. After a squash, this list can include delivered commits. Compare it with the PR results. Keep any undelivered commits on a branch you will retain.
3. Run `git status --porcelain --ignored --untracked-files=all`. Back up needed files outside the worktree, including ignored files marked `!!`.
4. Only after these checks, remove the source worktree through Orca or run `git worktree remove "$SRC"` from the target.

### Moving from older workspaces

Finish outstanding PRs and recover interrupted merges before changing versions. Assignment records and the legacy `access` field no longer control worktrees. Editing a catalog entry removes that field. Save any work on a detached HEAD, record its SHA and remount on a branch at that commit. Recreate legacy PRs with detached inputs after reviewing their snapshots.

## Remove user links

Remove the links before you delete the source checkout or uninstall the plugin in Orca. VMono needs the plugin manifest to verify ownership. Removing links leaves the plugin, repository Skill copies, worktrees and local PRs in place.

**In Orca**, open **Workspace** and choose **Uninstall vmono CLI** or **Uninstall Global Skill**. You can also use these buttons with no workspace selected. Removing the CLI turns off **Auto-install vmono CLI**. Turning that setting off yourself removes only the CLI link. Starting Orca with it already off leaves a manually installed CLI alone.

**From the source checkout**, preview both paths, then remove both links. The command works outside a Git workspace. If Orca manages the CLI, turn off auto-install first so the next activation won't recreate the link.

```sh
node bin/vmono.mjs uninstall-cli --check
node bin/vmono.mjs uninstall-cli
```

| To remove only | Use | Default path |
| --- | --- | --- |
| CLI | `--cli-only` | `~/.local/bin/vmono` |
| Global Skill | `--skill-only` | `~/.agents/skills/vmono` |

If you installed to custom directories, pass the same `--bin-dir` and `--skills-dir` values. The output reports each path separately. A second removal reports `missing`. VMono leaves regular files, directories and links it cannot verify in place and reports `conflict`. For `error`, check the reported path and error code before retrying.
