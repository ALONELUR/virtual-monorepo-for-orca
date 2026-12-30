---
name: verify-vmono
description: Verify the current Virtual Monorepo checkout with real Git repositories, the source CLI and offline Orca panel scenarios. Covers installation, uninstall, setup, mounts, local PRs, previews and interrupted merges.
---

# Verify Virtual Monorepo

Start with the [feature map](features/README.md). Choose the requested paths and read their pages. The [user skill](../../../skills/vmono/SKILL.md) describes normal use. This verifier runs `bin/vmono.mjs` from this checkout, even when an installed CLI has the same version number.

## Run from the repository root

Use Node.js 22.13+, Git, a POSIX shell and a local filesystem supporting symlinks. The CLI uses built-in SQLite. It needs no build, npm installation, network, login or server. Only `panel` and `all` require Orca. Follow the version-matched `orca-cli` guide and use a trusted checkout since Orca executes panel code locally.

```sh
node .agents/skills/verify-vmono/scripts/verify.mjs doctor
node .agents/skills/verify-vmono/scripts/verify.mjs all
```

`doctor` reads CLI help and checks for uninstall, selection, mount and recovery commands. Check the reported root, entry point, Node, Git, HEAD and `sourceSHA256`. It creates no evidence directory and leaves the regular database alone. If it fails, check versions, checkout and the first failed command.

Replace `all` with `install`, `catalog`, `mounts`, `pr`, `recovery` or `panel` to reproduce one path. Run each command in the foreground. Separate terminals can run independent checks. `all` attempts every group in sequence and exits nonzero if any fail.

## Keep verification isolated

- Each CLI group has its own `HOME`, `TMPDIR`, `VMONO_HOME` and two local `file://` upstreams. The driver initializes the catalog, commits it, mounts the primary tree and creates the development tree. Wait for `ready: true` in the log. Both worktrees must be clean and error-free, with two primary mounts, no development mounts and a separate database.
- Use fresh IDs from this run. Verify through real commands and Git. Never manufacture outcomes by editing the database. Signal only the merge child process started by this driver.
- When splitting checks, report each feature ID, HEAD, fingerprint, command, evidence path and cleanup result. Keep different fingerprints separate. Only one operator should control a shared desktop at a time.
- `panel` checks offline scenarios. For desktop or orchestration requests, also collect [live panel evidence](features/panel.md). Verify the loaded code, fixture workspace and data directory first. If unavailable, report BLOCKED and leave the user's installation untouched.

## Read the evidence

Use the exact `Evidence` directory printed on stderr under `.orca/verify-vmono/run-*/`.

| File | What to inspect |
| --- | --- |
| `report.json` | Revision, source fingerprint, status per feature, logs and cleanup. The fingerprint covers bin, lib, src, both manifests and verification scripts, including uncommitted changes. |
| `<ID>.jsonl` | Timestamps, executable, working directory, arguments, output, errors, exit codes, signals and file operations. Each CLI command starts a new process. |

For negative checks, match both exit status and expected error. For previews, compare candidate records, refs, source and target HEADs and final PR state. Report PASS, FAIL, BLOCKED or not run for each path with commands and evidence. Missing seeds, actions or readbacks cannot pass. Preserve raw failures. For live checks include screenshots or control trees, actions and Git or CLI readbacks. Redact credentials and personal identifiers before sharing.

## Cleanup and maintenance

Confirm `cleaned: true`, an absent `scratch` directory and nonempty logs. Never run product cleanup against a user repository for these tests. If the driver was killed, verify the exact temporary path and ownership in the first log record. Confirm no process still needs it before removing only that directory. Avoid bulk deletion and process-name kills. Keep the evidence.

[scripts/verify.mjs](scripts/verify.mjs) is the public entry point. Its helpers load by feature ID. Keep the map, assertions and evidence requirements in sync when adding a path.
