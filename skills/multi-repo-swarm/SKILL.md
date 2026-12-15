---
name: multi-repo-swarm
description: Inspect a multi-repository Git workspace, mount independent worktrees, coordinate agents, report progress and share a test lane using the Multi-Repo Swarm CLI and Orca panel.
---

# Multi-Repo Swarm

## Understand the workspace

Start in the parent Git workspace. If the executable is outside PATH, use `~/.local/bin/multi-repo-swarm`.

```sh
multi-repo-swarm workspace --json
multi-repo-swarm context overview --json
```

Read the root, branch, mounted repositories, declared access, active source, local warnings and relevant skills. Match the user's goal to the current branch and coordinate work by non-overlapping modules. Keep one owner for shared interfaces. Use `--workspace <parent-dir>` if invoking the CLI from a child checkout.

- On `main` or `master`, manage the shared catalog. Use `init` only when requested. `repo add`, `repo edit` and `repo rm` change declarations. With `reposFrom` active, these edits affect the static fallback.
- On a working branch, inspect existing mounts first. Select only the repositories needed for the task. Read local repository instructions before editing. Never edit a read-only checkout or expand your own access beyond the assignment.
- Review configured commands before invoking docs or observers. Leave `.gitignore` untouched. Never commit, push or deploy without explicit authorization.

## Mount and coordinate

Replace the sample names and goals with the real assignment. Report the plan, meaningful changes and the outcome so the Swarm and Timeline views show progress. Keep credentials and sensitive payloads out of reports.

```sh
multi-repo-swarm report --kind plan --summary "Implement search in api. Read schemas only."
multi-repo-swarm repo mount api --access write
multi-repo-swarm repo mount schemas --access read-only
multi-repo-swarm workspace --json
multi-repo-swarm report --kind progress --summary "Search implemented. Running focused tests."
```

Use an existing local clone. Supply `--source <dir>` to disambiguate, `--branch <name>` for a specific writable branch or `--base <ref>` for a new branch or detached checkout. If a branch is occupied, coordinate with its owner. Never force a checkout. Local access changes are metadata and do not switch branches. Read-only mounts start detached.

## Shared environments

For manual verification, acquire the actual lane and wait until the state is `held`. Record the returned job ID. Check the remaining lease before each action, renew with `lease "$job" --renew` as needed, and stop using the lane if the lease is lost. Observe only the relevant modules.

```sh
multi-repo-swarm submit --target "$lane" --hold --goal "Verify search"
# Set job to the returned ID before continuing.
multi-repo-swarm status "$job" --wait
# Continue only while held.
multi-repo-swarm observe --module api,web --env "$lane" --json |
  multi-repo-swarm report --job "$job" --kind deploy --file -
multi-repo-swarm lease "$job" --release
```

Release a held lease on every exit, including failures. Separate observed versions, missing evidence and the acceptance judgment. For a managed command, use `submit --target "$lane" -- <command>` and inspect its receipt before retrying a remote action.

## Handoff and cleanup

```sh
multi-repo-swarm report --kind result --summary "Search tests passed. Browser verification pending."
multi-repo-swarm repo unmount schemas
```

Report actual results, gaps, next decision and each affected checkout's path, branch, HEAD and local changes. Unmount only clean, unneeded checkouts you own. Keep uncommitted work available to the reviewer. A legacy mount link is removed without deleting its external checkout. Never use force to discard someone else's files.
