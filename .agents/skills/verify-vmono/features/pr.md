# Local pull requests

[Verification map](README.md) · [Multi-repository recovery](recovery.md) · [Panel actions](panel.md)

After `doctor` passes, run `node .agents/skills/verify-vmono/scripts/verify.mjs pr`. The target commits a trusted verification command. The source mounts api and web from that target. Use the IDs in `pr.jsonl`.

The [verification command](../scripts/lib/pr.mjs) checks that `repos/api/change` reads `ready`, `repos/web/seed` reads `web`, and `source-only` is absent. Only then does it append the `VMONO_VERIFY_REPOS` path map to `$VMONO_HOME/verified`. In `pr.jsonl`, inspect `text` where `read` is `verified`. Each line maps `.`, `api` and `web` to temporary paths.

## Follow the submissions

1. **`pr-review`**. Submit the root with `--repo .`. Reject at the target with `--reason revise`. Replaying the same snapshot still returns the rejected record. After a revision, check `previousPr` points to that record. Closing from the source yields `closed`.
2. **`pr-select`**. Commit twice in api and leave different drafts in both web checkouts. Reject missing, duplicate and dirty selections. Submit `vmono pr create --target ../main --repo api` twice. Expect the same ID, one open PR on the target and a refusal to unmount. Check `pr show` and `pr diff` for api alone and the added `ready` content.
3. **`pr-preview`**. Run `vmono pr merge ID --dry-run` at the target. Expect `preview` and one path map in the first read. Compare all three repositories' refs and six HEADs. They must be unchanged, with the PR open and no checkpoint.
4. **`pr-merge`**. Merge without `--dry-run`. Expect two path maps in the second read. Target api gains one squash commit matching `results[].after` and the file reads `ready`. The other HEADs and both drafts stay unchanged. Confirm `merged` from the source. Cleanup refuses until the fixture draft is restored.

Preview runs local commands. Missing candidate evidence fails the check even when the CLI exits successfully. Preview and merge SHAs can differ. Test explicit `--source`, `--no-squash`, conflicts and desktop clicks separately.
