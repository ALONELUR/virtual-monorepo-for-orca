# Changelog

## 0.3.1

### Review incoming pull requests

- Set **Workspace → Review instructions** in the receiving worktree. The Coordinator can read the latest instructions with `vmono pr show ID --json`, including for existing PRs. Instructions are local to that worktree and do not enforce a merge policy.
- Use **Agent review → Copy** on an open incoming PR to copy its commits, review commands and instructions. Paste the text into the agent chat of your choice. Copying does not launch an agent or merge the PR.
- On macOS, copied prompts preserve Chinese text and branch arrows even when the Orca worker starts without a UTF-8 locale.

### Remove user links

- Remove the CLI or global Skill separately from **Workspace**. Turning off **Auto-install vmono CLI** removes the managed CLI link.
- Run `vmono uninstall-cli --check` to preview removal. Use `--cli-only` or `--skill-only` to narrow the scope. Only verified links are removed. Other files, repository Skills, worktrees and local PRs stay in place. [Removal guide](docs/guide.md#remove-user-links)

### Known limitation

In a detached Orca window, the panel can still show the main window’s workspace. Use the main window and confirm the target path before reviewing, rejecting or merging a PR.
