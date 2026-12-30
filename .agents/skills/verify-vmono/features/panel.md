# Orca panel verification

[Verification map](README.md) · [User guide](../../../../docs/guide.md)

Use the executable selected by the `orca-cli` guide in place of `orca`. Verify the checkout is trusted before running local code.

## Offline checks

Run `node .agents/skills/verify-vmono/scripts/verify.mjs panel`. Check `panel.jsonl` and `report.json`. Both `orca plugin validate . --json` and `orca plugin check . --json` must identify Virtual Monorepo. Require no issues or warnings in any scenario.

| Scenario | Expected view |
| --- | --- |
| `fresh` | Prompt to select a workspace |
| `catalog` | Repository catalog, search and separate uninstall buttons for the CLI and global Skill |
| `populated` | Incoming PR in Chinese |
| `worktrees` and `worktrees-en` | Branches, paths and mount counts in each language |
| `worktrees-empty` | Empty worktree list |

Run `orca plugin test . --json` for component interactions with the mock host. [Panel tests](../../../../src/panel.test.tsx) cover editing, pagination, preserving drafts across language changes, mount selection, explicit PR selection, confirmation, focus changes and refresh.

## Live desktop checks

Use an authorized instance, isolated root repository, primary and development worktrees, mounted child repositories and a test PR. Confirm the installed revision and database. Select the test workspace in Orca. Open **Virtual Monorepo** or run `orca plugin open <plugin-key> --panel virtual-monorepo --json` with the key from `orca plugin list --json`.

1. **`panel-focus`**. Check guidance without a selected workspace. Change focus and press **Refresh**. Compare the displayed root to the selected Git directory.
2. **`panel-workspace`**. Enable a regular workspace. On `main` or `master`, check that **Workspace** shows the catalog without **Mount**. Add, search and edit entries. Check `.vmono/repos.json`. For a missing target mount, run `vmono mount api` in the target root and check `vmono status --json`. Substitute the test repository name. On another branch, use **Other → Mount**. For **Start from**, verify the source already has the mount. Compare **Mounted** with Git branch and SHA. Use repository details to unmount a disposable checkout.
3. **`panel-worktree`**. Compare **Worktree** paths, branches, mount counts and primary/current indicators with `git worktree list --porcelain` and mount records. The list can include trees unknown to Orca. Check eligible PR targets in the actual dropdown.
4. **`panel-pr`**. In **Pull requests → Create PR**, choose **Target** and check only intended repositories, including **Workspace root (.)** if needed. Verify **Outgoing** and **Incoming** on the respective trees. Open the PR, inspect **Diff** and check the target verification command before **Preview**. For an authorized test merge, confirm the target path, then use **Merge → Confirm**. Compare **History**, `vmono pr show ID --json` and Git HEADs.
5. **`panel-language`**. Switch from English to Simplified Chinese using the globe menu and back. Check persistence separately.

Save before and after views, actions, IDs and CLI or Git readbacks. Offline rendering cannot prove live focus events, persisted settings or worker writes. Preserve evidence and clean only test data created for the run.
