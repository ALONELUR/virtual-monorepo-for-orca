# Virtual Monorepo for Orca

[简体中文](README.zh-CN.md) · [Walkthrough](docs/guide.md) · [Architecture](docs/architecture.md) · [Roadmap](TODO.md)

Review changes across separate Git repositories in **one local pull request**. Use the Orca panel or the `vmono` CLI to choose repositories, test the combined result and merge into a target worktree.

Suppose a checkout change spans an API and its schema. You also have an unfinished web client in the same workspace. Mount all three, commit the API and schema changes, then select just those two for review.

| Repository | In the PR | During verification | After merge |
| --- | --- | --- | --- |
| `api` | Yes | Proposed API | Target advances |
| `schema` | Yes | Proposed schema | Target advances |
| `web` | No | Target's committed version, if mounted | Draft stays local |

A local PR lives on your machine. You decide when to push branches or open a pull request on a hosting service.

## Get started

You need Git and Node.js 22.13 or newer. The panel requires Orca 1.4.248 or newer.

**In Orca** — open Settings → Plugins and install from the [Git repository](https://github.com/ALONELUR/virtual-monorepo-for-orca). Review the requested access before enabling the plugin. Its Node.js worker runs with your local user permissions.

For terminal use, enable **Auto-install vmono CLI** in the plugin settings. The **Workspace** tab offers a separate agent skill installation for your account or the current repository.

**From source** — for a standalone setup, run these commands in the plugin checkout. The installer links the CLI and [agent skill](skills/vmono/SKILL.md) to this directory. Keep the checkout in place and put `~/.local/bin` on your `PATH`.

```sh
node bin/vmono.mjs install-cli --check
node bin/vmono.mjs install-cli
export PATH="$HOME/.local/bin:$PATH"
vmono --help
```

Use **Workspace** to uninstall the CLI or global skill separately. To [remove both user links](docs/guide.md#remove-user-links) from a source checkout, run `node bin/vmono.mjs uninstall-cli` before deleting it.

**[Try a complete local PR](docs/guide.md#try-a-local-pr)** with two disposable repositories. The example needs no network, accounts or existing project.

## Work in Orca

1. In the target root on `main` or `master`, enable Virtual Monorepo in **Workspace**. Add repositories and commit the configuration.
2. On these branches, **Workspace** has no **Mount** button. In the target root, run `vmono mount api schema web` for the example above. Use only the names of missing mounts. Check `vmono status --json`.
3. Find the development tree in **Worktree** and switch to it. On a branch other than `main` or `master`, use **Workspace → Other → Mount**. Each child repository you submit needs a mount on both sides. Commit your changes in each repository.
4. In **Pull requests**, choose **Create PR**, a target and the repositories to submit. In the target tree, open **Incoming** and review **Diff** → **Preview** → **Merge** → **Confirm**.

For Coordinator reviews, save any merge restrictions once under **Workspace → Review instructions** in the receiving worktree. The Coordinator can read them with `vmono pr show ID --json`. **Agent review → Copy** includes them in the PR prompt. These instructions guide review. Git and VMono do not enforce them.

Only selected repositories advance. Each has its own Git history, so a reader can see a partial update during a merge. Wait for `merged` and use the recorded result SHAs. If a merge stops, [inspect the checkpoint](docs/guide.md#recover-an-interrupted-merge) before changing any branches.

## Where to go next

| I want to… | Read |
| --- | --- |
| Choose a starting commit or reuse another worktree | [Mount options](docs/guide.md#choose-a-starting-point) |
| Run checks before merging | [Candidate verification](docs/guide.md#verify-the-combination) |
| Delegate a change to an agent | [Agent workflow](skills/vmono/SKILL.md) |
| Understand storage and recovery | [Architecture](docs/architecture.md) |
| Develop or test the plugin | [Contributor checks](docs/architecture.md#run-the-checks) |

[MIT license](LICENSE)
