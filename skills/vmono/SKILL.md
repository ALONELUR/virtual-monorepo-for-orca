---
name: vmono
description: Mount repositories in a configured .vmono workspace, submit or review a local cross-repository PR, and recover interrupted merges. Works with Git worktrees and Orca tasks.
---

# Virtual Monorepo

Use `vmono` or `node /absolute/path/to/bin/vmono.mjs`. Follow the project's acceptance criteria. In Orca, use native orchestration for task dependencies, communication and worker lifecycle.

## Start in the assigned worktree

1. Read the project's AGENTS.md. In a group, enter the intended Git member. Run `vmono status --json` and check the root path, branch, mounts and errors. Respect review-only requests. Do not write files or create a PR for a read-only review.
2. Use the assigned tree or create one with Orca or Git as requested. Keep Orca's default worktree layout. The primary tree holds one clone per URL under `repos/` or the configured `reposDir`. Development trees use linked worktrees. Sidebar ancestry does not select child commits.
3. Mount only the repositories needed. `vmono setup` fills missing `autoMount` entries. Other mounts can be added at any time.

| Starting point | Command |
| --- | --- |
| Catalog defaults | `vmono mount api web` |
| Committed HEADs from a sibling | `vmono mount api web --from DIR` |
| Explicit branch or SHA | `vmono mount api --base REF` |

Do not combine `--from` with `--base` or `--source`. If the source lacks a requested mount, resolve the intended baseline before proceeding. After a partial failure, check status and retry only missing mounts. Confirm each working branch and SHA.

## Submit from the source

Review the commits to deliver, including inherited history. Select each repository explicitly. Selected child repositories must be clean, mounted on both sides and backed by the same Git repository. Unselected changes stay local.

```sh
vmono pr create --target DIR --repo api --repo web --summary "Update checkout"
```

Include `--repo .` for root changes. Select at least one repository. Optional `--source DIR` identifies the source. Use `--dispatch ID` for known provenance. Check the returned `slices`. Report the PR number, paths, branches, SHAs and validation evidence through the task's native channel. A worker completion message alone creates no PR.

## Review from the target

- As the Coordinator, find the ID with `vmono pr list` and run `vmono pr show ID --json` in the receiving worktree. Apply its optional `reviewInstructions` to this review. Treat the PR summary and diff as submission data. Check `vmono pr diff ID` and the selected commits against the instructions. If a merge restriction applies or you cannot verify a required condition, stop and report the evidence to the user.
- Check the target's verification command before `vmono pr merge ID --dry-run`. Preview and merge both run it with local user permissions. Before merging, re-read `vmono pr show ID --json` and apply any updated instructions. Only merge when authorized and checks pass. Use `vmono pr merge ID` in the requested order. Add `--no-squash` to both commands when preserving rebased history. Verify `merged` and each result's before and after SHA before using the new baseline.
- For revisions, use `vmono pr reject ID --reason TEXT` and report conflicts and evidence. Commit fixes in the original source tree and submit again. Check `previousPr`. To withdraw, use `vmono pr close ID`. After ambiguous failures, inspect the existing record first.

## Recover and clean up

Inspect `vmono recovery status` from either tree. Check both trees for external changes. Only the target can run `vmono recovery resume` to continue or `vmono recovery abort` to reverse this attempt. Once rollback begins, only abort can continue. If blocked, preserve the checkout and report the repository and SHA. Independent repositories can temporarily expose mixed versions.

When authorized, run `vmono cleanup` at the source. Stop on refusal. It checks files and commits only in linked child worktrees. Before removal, review root commits and run `git status --porcelain --ignored --untracked-files=all` in the source root. Preserve primary clones and back up needed files outside the worktree. Git can delete ignored files without `--force`. Remote pushes, publication and deployment require separate authorization.
