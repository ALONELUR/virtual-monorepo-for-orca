# Roadmap

[README](README.md) · [简体中文](TODO.zh-CN.md) · [Current behavior](docs/guide.md)

## Protect work before removal

- [ ] **Check a worktree before Orca removes it.** Today the plugin receives `workspace.removed` after removal and attempts cleanup.

  **For now** follow the [cleanup steps](docs/guide.md#clean-up). Stop if `vmono cleanup` refuses. Its file and commit checks cover only linked child worktrees. Check root commits separately and back up local files, including ignored files, before removal.

  **Done when** removal warns about undelivered commits, local files (including ignored files), active PRs, unfinished integrations and dependent worktrees before deleting anything. The checks cover the root and its mounts. A clean, independent tree can still be removed.

## Preserve relative paths during verification

- [ ] **Keep Go modules in the same directory layout as the target.** Resolving a child symlink can hide a parent `go.work` or a sibling module referenced by `replace`.

  **For now** use the [tested Go commands](docs/guide.md#go-modules) for your layout.

  **Done when** `go test -C repos/service ./...` resolves the intended candidate modules during preview and merge for both layouts. Cleanup leaves no temporary worktrees, even after recovery from an interruption.

## Keep the panel in sync with Git

- [ ] **Refresh after a branch switch.** Shell checkouts can leave the old branch on screen.

  **For now** use **Refresh** and compare the branch with `git branch --show-current`.

  **Done when** switching branches outside Orca updates the branch, repository list and available actions without a manual refresh. A late response from the previous branch cannot overwrite the new view.

- [ ] **Reconcile paths after a worktree move.** Mounts and PRs record absolute paths.

  **For now** finish active PRs before moving a tree. After a move, compare `git worktree list --porcelain` with `vmono status --json` and check PR paths before merging.

  **Done when** a move preserves the link to the same Git worktree or reports an ambiguous match. A different clone at the old path cannot inherit the previous records.
