# Verification map

[Runner and evidence](../SKILL.md) · [Separate recovery model](../../verify-vmono-recovery/MAP.md)

Run `node .agents/skills/verify-vmono/scripts/verify.mjs doctor` at the project root, then run the same command with a feature ID or `all`. Each ID starts from a fresh fixture. Follow the steps within each page in order.

| ID | Path | Key result | Evidence |
| --- | --- | --- | --- |
| [install](install.md) | Check and remove user links | Only selected links disappear. User files, unrelated links and the repository Skill survive. | `install.jsonl` |
| [catalog](catalog.md) | Init, edit, fetch, setup | Tracking refs update, primary HEAD stays fixed, repeated setup mounts only api | `catalog.jsonl` |
| [mounts](mounts.md) | Choose a base, inherit a commit, unmount | Independent branches share a Git store. Drafts survive. | `mounts.jsonl` |
| [pr](pr.md) | Select, reject, revise, preview, merge | Two checks run. Only target api advances. | `pr.jsonl` |
| [recovery](recovery.md) | Interrupt, abort, resume | Live owner excludes other attempts. Abort reopens the PR. Resume advances root and api. | `recovery.jsonl` |
| [panel](panel.md) | Workspace, Worktree, Pull requests | Six offline scenarios cover both languages and empty states. | `panel.jsonl` |

The CLI fixture starts with `main` and `feature` worktrees of the same root Git repository. The primary tree has independent `repos/api` and `repos/web` clones containing `seed`. The development tree has no mounts. Transfers use local files. The panel uses a separate set of offline scenarios.

- For user link changes, run `install` and `panel`. For mount changes, run `mounts` and `pr`. For selection or merge changes, run `pr` and `recovery`. For UI changes, add `panel` and the relevant live path.
- `all` excludes the recovery model, network remotes, live desktop, automatic setup invocation and agent dispatch. Report those separately.
- Use this run's `report.json` to verify actions, readbacks, expected refusals and cleanup. Record blockers, skipped paths and attempted commands. For new paths, document IDs, prerequisites, commands, pass criteria and limits alongside the script.
