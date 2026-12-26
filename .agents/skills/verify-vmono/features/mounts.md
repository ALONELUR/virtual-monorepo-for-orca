# Mounts and cleanup

[Verification map](README.md) · [Panel actions](panel.md)

After `doctor` passes, run `node .agents/skills/verify-vmono/scripts/verify.mjs mounts`. Check `mounts.jsonl` for command results, errors, HEADs, paths, branches and Git common directories. The two repositories use local file URLs.

## Starting commits

1. **`mount-default`** — commit in primary api without pushing. Run `vmono mount api web` in the development tree. Verify api starts from remote main on its own branch and shares the primary Git store.
2. **`mount-base`** — use `repo mount api --base main --branch verify/base-api` to select the unpushed local main. A matching local branch wins. Use `origin/main` for an explicit remote. Run `repo unmount api` and check both the directory and Git registration disappear.
3. **`mount-from`** — resolve a relative sibling path from the receiving tree. Reject a missing source mount or combining `--from` with `--base`, leaving zero mounts. Add another unpushed commit plus staged, unstaged and untracked source files. Only the latest committed HEAD crosses to the independent branch. Check the source files and index still match.

## Removal

- **`mount-batch`** — dirty web and attempt batch unmount and cleanup. Both must refuse and preserve both mounts and the draft. Batch preflight covers names, paths and removal safety. After a transfer failure, check `vmono status` and retry only missing mounts.
- **`mount-cleanup`** — cleanup also refuses independently committed work. Explicitly unmount clean api and confirm the local branch retains its commit. Clean up web after restoring the fixture draft. Confirm zero mounts, no development checkout or Git registration, and intact primary clones.

A sibling must share the root Git identity. An explicit base conflicting with an existing branch requires a new branch. Unmounting a primary clone only unregisters it. Test direct SHA selection, `--source`, remote HEAD fallback and desktop actions separately.

On branches other than `main` and `master`, use **Other → Mount** and **Mounted → Repository details → Unmount**. On `main` or `master`, follow the [target CLI steps](panel.md#live-desktop-checks).
