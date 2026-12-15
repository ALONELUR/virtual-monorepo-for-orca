# Multi-Repo Swarm

An Orca plugin and standalone CLI for teams that develop across several Git repositories and share a test environment. The workspace panel shows what is checked out, which repositories agents can edit, who is using each lane and what evidence is still missing. Agents choose how to divide and verify the work.

## Enable a repository

Use Node.js 22.13+ and Orca 1.4.248+. The CLI has no external runtime dependencies. From this plugin's source directory, run:

```sh
orca plugin validate .
orca plugin dev load . --json
# Review the worker and permissions, then follow Orca's fingerprint prompt.
orca plugin open local.multi-repo-swarm --panel multi-repo-swarm
```

Focus a local Git checkout. Choose **Workspace → Enable Multi-Repo Swarm**. This creates `multi-repo-swarm/config.json` and `multi-repo-swarm/repos.json` at the Git root. A parent checkout is enabled exactly when it has a local `multi-repo-swarm/` directory. A plain folder cannot be enabled, even if it contains a directory with that name. The plugin never initializes Git.

## CLI and agent skill

Enabling the worker installs links at `~/.local/bin/multi-repo-swarm` and `~/.agents/skills/multi-repo-swarm`. Add `~/.local/bin` to PATH if necessary. Disable **Auto-install skill and CLI** to stop automatic installation. Disabling or reloading the plugin leaves existing links in place. The installer repairs dangling links and recognizes earlier plugin installations. A file, directory or unrelated live link is preserved and reported as a conflict.

Run `node bin/multi-repo-swarm.mjs install-cli --check` to inspect the links. Omit `--check` for a manual install. **Install skill in repo** or `multi-repo-swarm install-skill --path <checkout>` copies a regular file to `.agents/skills/multi-repo-swarm/SKILL.md` under the Git root for review. **Update repo skill** replaces an outdated local copy with the bundled version. Inspect any local edits before updating. The installer rejects linked path components.

## Manage declarations

```sh
# From anywhere inside the parent checkout
multi-repo-swarm init --name Checkout
multi-repo-swarm repo add api --path ../checkout-api
multi-repo-swarm repo add schemas --access read-only
multi-repo-swarm repo edit api --path repos/checkout-api
multi-repo-swarm repo access api --access read-only
multi-repo-swarm repo toggle api
multi-repo-swarm repo list
multi-repo-swarm repo rm schemas
multi-repo-swarm workspace --json
```

`--workspace <dir>` selects a different parent checkout. `workspace`, `init` and `repo list` also accept `--path <dir>` for the parent. For `repo add` and `repo edit`, `--path` specifies the child checkout relative to the parent Git root, or an absolute path. Prefer relative paths in shared files.

## Workspace views

- **Main and master** open the repository catalog. Search by name, source repository, path or branch across the entire list. Results show eight entries per page. Local mount availability does not affect this list.
- **Other branches** open **Mounted**, showing only checked-out repositories with their branch, commit, changes and access. **Other** combines unmounted entries from the active list with names found only in the static catalog. **Edit static fallback** opens the entire editable list when a dynamic source is active.
- Choose **中文** or **English** in the panel header, or change **Language** in Orca plugin settings. The panel and status bar follow the same setting. Repository names, tool output and agent reports keep their original text.
- For multiple skill sources, the first directory in `sources.skillsDirs` that provides a given skill name wins. Put workspace-specific skills first.

## Local worktrees

On a working branch, open **Other** and choose **Mount (write)** or **Mount (read-only)**. The parent repository needs a local source clone for each checkout. For example, add these fields to `multi-repo-swarm/config.json`:

```json
{
  "sourceRoots": ["~/code", "../sources"],
  "sourceMapFiles": ["~/code/checkouts.json"],
  "reposDir": "repos"
}
```

Use a map such as `{"team/api":"./api-checkout"}`. The CLI `--source` override is relative to the invoking directory. A declaration's `sourcePath` resolves from the Git root. Either override is authoritative. Otherwise the plugin checks map files first, then each configured source root, by repository identifier and then by name. Map values resolve relative to the map file. Root and map settings resolve from the Git root. All support `~/`. Missing sources produce a local diagnostic. There is no automatic clone or fetch.

```sh
multi-repo-swarm repo mount api --access write --branch feature/search --base main
multi-repo-swarm repo mount schemas --access read-only --source ../schemas
multi-repo-swarm repo access api --access read-only
multi-repo-swarm repo unmount schemas
```

Both interfaces reserve `main` and `master` for catalog management. Mounts go under `<reposDir>/<name>`. A writable checkout uses the requested branch, the declared development branch or a generated `swarm/<parent>/<name>` branch. Existing branches retain their commits. New branches and detached read-only checkouts prefer the local `origin/<base>` reference, then the local base, then HEAD when no explicit base was requested. If a branch is busy, the error names its checkout.

On a mounted repository, **Make read-only**, **Allow writes**, `repo access` and `repo toggle` change local collaboration metadata in `.local.json`. This leaves Git branches and filesystem permissions unchanged. A detached checkout stays detached. Mounts are local state. Review any warning about Git-visible paths before sharing changes.

**Unmount** requires a clean checkout. It removes a linked Git worktree or unlinks a legacy symlink, preserving the external checkout, Git branch and catalog entry. Ordinary clones and paths outside the mount directory are protected. CLI-only `repo unmount <name> --force` can discard uncommitted files in a linked worktree. Use it only after confirming that loss is intended.

## What changes on disk

In the static catalog, **Add repository**, **Edit**, **Make read-only**, **Allow writes** and **Remove** update the static declaration in `multi-repo-swarm/repos.json`. A name alone defaults to `repos/<name>`. Catalog edits leave the checkout intact. Access is collaboration metadata. Only a mounted writable Git checkout is counted as swarmable. Detected but undeclared checkouts under `repos/` are shown separately as local discoveries. Local mount metadata may further restrict access.

Inspect the changes before sharing:

```sh
git status --short --untracked-files=all -- multi-repo-swarm/
git diff -- multi-repo-swarm/
git diff --cached -- multi-repo-swarm/
```

New files appear as untracked until you stage them. An unstaged diff only covers files with an index baseline. The plugin never edits ignore rules, stages files, commits or pushes. Ignored paths appear as warnings. Review any exclusions yourself. To opt out, move the directory out of the Git root and review the corresponding changes.

## Configuration

Copy [the example directory](examples/multi-repo-swarm/) into a Git root for a working example. UTF-8 names, paths, goals and reports are supported. The optional `config.json` defines context sources, observers, lane aliases, `reposDir` and `reposFrom`. Both configuration files support JSON and the common block and inline forms of YAML. JSON takes precedence over `.yaml` and `.yml`. Use JSON for complex values.

- The static list accepts an array or an object with a `repos` array. Entries may be names or objects containing `name`, `path`, `access`, `repo`, `base` and `branch`. On the first edit of a YAML or inline list, the writer saves a JSON copy and leaves the original intact. Later edits use the JSON file. Existing metadata is retained.
- A `reposFrom` value such as `releases/{release}/release.json` selects a dynamic list relative to the Git root. The variables `{release}`, `{task}` and `{branch}` come from the current branch, including `release/<id>` and `task/<id>/<name>`. A resolved list replaces the static list. The panel names the active source and exposes **Edit static fallback** separately. Edits never rewrite an upstream manifest. When the template cannot resolve or its source is missing, the static list applies.
- Paths in `sources` and relative observer commands resolve from the configuration directory. Review executable commands before running them in a checkout you did not author. The panel never runs an observer automatically. `context docs`, `context query` and `observe` can run explicitly configured commands with your user permissions. Keep credentials out of shared files and reports.

```sh
multi-repo-swarm context overview
multi-repo-swarm context skills
multi-repo-swarm context maps
multi-repo-swarm context docs
multi-repo-swarm context query "checkout flow"
multi-repo-swarm observe --module api,web --env staging-a --json |
  multi-repo-swarm report --kind deploy --file -
```

Observers receive a JSON object on stdin with `modules`, `env`, `cwd` and `options`. Return JSON with `observedAt`, `modules` and `warnings`. Each observation can include `module`, `status`, `requestedEnv`, `runId`, `buildCommit`, `deployments` and `missing`. The sample returns an explicit gap without issuing any network requests. A successful process or build alone cannot establish which version handled a request.

## Shared test lanes

The **Swarm** tab shows agents and jobs. **Lanes** shows occupancy and recent module observations. **Timeline** shows recent evidence and activity. The plugin embeds a local SQLite queue, or connects to an existing instance via a Unix socket. The CLI starts it on demand. Use the same `MULTI_REPO_SWARM_HOME` (default `~/.multi-repo-swarm`) for all local participants. Runtime state is independent of the repository declarations.

```sh
multi-repo-swarm plan --target staging-a --hold
multi-repo-swarm submit --target staging-a --hold --goal "Verify checkout"
multi-repo-swarm status <job> --wait
multi-repo-swarm lease <job> --renew
multi-repo-swarm report --job <job> --summary "Checkout passed, build ID unknown"
multi-repo-swarm lease <job> --release
multi-repo-swarm submit --target staging-a -- node smoke.mjs
multi-repo-swarm list --queue
multi-repo-swarm logs <job> --follow
```

Preview is optional. Wait for `held` before manual use. An unattended hold expires. Managed commands run with a lease until their process group exits. Their launch intent is recorded before execution and the receipt follows. A wrapper cannot observe every call inside an arbitrary script. Use `cancel` and `retry` for local jobs. After checking occupancy, `unlock <lane> --reason <text>` allows manual recovery. The lock only coordinates participants using this local service. Alias rules resolve in the submitting repository and the resulting resource keys remain stable while queued.

## Development

```sh
npm ci --ignore-scripts
orca plugin types .
./node_modules/.bin/tsc --noEmit
npm test
orca plugin validate .
orca plugin test .
orca plugin check .
```

Tests use disposable Git repositories, a local service and the Orca test host. See [the agent skill](skills/multi-repo-swarm/SKILL.md) and [MIT license](LICENSE).

