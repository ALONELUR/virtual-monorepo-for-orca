# Catalog and automatic mounts

[Verification map](README.md) · [Panel actions](panel.md)

After `doctor` passes, run `node .agents/skills/verify-vmono/scripts/verify.mjs catalog`. The fixture requires local Git file transport and symlinks. Compare `catalog.jsonl` with these checkpoints.

| ID | Action | Expected result |
| --- | --- | --- |
| `catalog-init` | Run `init --with-orca-setup`, add api and web with `repo add --url`, inspect status. | A fresh `orca.yaml` invokes `vmono setup`. Git ignores `repos/api`. Both entries exist. |
| `catalog-edit` | In the development tree, run `repo add docs --base main` twice, then `repo edit docs --base release` and `repo remove docs`. | Reject the duplicate. Both `repo list` and the file show the edited base before removal. Afterwards only api and web remain. Setup mounts nothing. |
| `catalog-fetch` | Commit upstream and run `repo fetch api`. | The receipt and primary `origin/main` match the new commit. Primary HEAD and the empty development tree stay unchanged. |
| `catalog-setup` | Commit `autoMount: true` only for api. Run `setup` twice, then `cleanup`. | Both runs mount only api at the new commit. Cleanup leaves zero development mounts and preserves the primary HEAD. |

For a manual check, start with **Workspace → Enable Virtual Monorepo**, then use **Add repository** or edit a row on the main branch. Preserve any custom setup file. This fixture checks generated setup content and direct execution. Collect separate evidence for Orca-triggered setup, network authentication and desktop edits.
