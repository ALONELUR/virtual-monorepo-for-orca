---
name: multi-repo-swarm
description: Inspect a Git workspace, coordinate repository ownership across agents, consult local context and share test lanes with Multi-Repo Swarm.
---

# Multi-Repo Swarm

Start with `multi-repo-swarm workspace --json`. Use the focused Git root, branch, declared access, mounted checkouts and the user's goal to decide your role. A plain directory cannot be enabled. In a Git repository, `multi-repo-swarm init` creates repository-local files only when the user wants the workspace enabled.

## Repository ownership

- Use `repo list` and `context overview` to locate checkouts, skills and reference material. Keep read-only dependencies untouched. Split parallel work by modules that can merge independently. Give a shared interface one owner.
- `repo add <name> --path <path>`, `repo edit`, `repo access <name> --access read-only`, `repo toggle` and `repo rm` update the static JSON declaration. They leave checkouts in place. If `dynamicSource` is set, these edits only affect the fallback. Check `gitChanges`, `ignoredPaths` and `git status --short -uall -- multi-repo-swarm/`. Leave review, staging and publication to the user.
- Review configured commands before invoking `context docs`, `context query` or `observe`. Use `observe --module api,web --env staging-a --json` for platform observations. Keep observed status, missing evidence and your judgment distinct.

## Coordination

Use `multi-repo-swarm report --kind plan --summary "..."` to share goals or progress. For manual use of a shared environment, `submit --target staging-a --hold`, wait for `status <job> --wait` to return `held`, renew if needed, then `lease <job> --release`. For managed programs append `-- <executable> <args...>` instead of `--hold`. A managed launch records intent before execution. Respect existing authorization for remote writes.

On handoff, summarize the result, evidence, unresolved issues and next decision. Include each relevant checkout's path, branch, HEAD, local changes and integration status. Reports can arrive after release. Inferred links are display hints only.

