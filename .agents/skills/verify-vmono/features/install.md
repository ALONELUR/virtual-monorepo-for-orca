# User links

[Verification map](README.md) · [Panel checks](panel.md) · [Removal guide](../../../../docs/guide.md#remove-user-links)

After `doctor` passes, run `node .agents/skills/verify-vmono/scripts/verify.mjs install`. The driver uses a temporary home and creates a separate repository Skill. Keep the CLI checkout in place for the whole test.

Inspect `install.jsonl`. Each `links` pair records the CLI target first and the global Skill target second. A missing directory entry appears as `null`.

1. Install both links. Check that `uninstall-cli --check` leaves both targets intact.
2. Remove the Skill alone. Reinstall and remove the CLI alone. In each case the other target must stay unchanged.
3. Reinstall both. The first full uninstall reports `removed` for both links. The second reports `missing`.
4. Put a regular file at the CLI path and a foreign dangling link at the Skill path. Expect two conflicts. Verify the file contents, link target and repository Skill are unchanged.

Run `orca plugin test . --json` for the worker and panel interactions. The CLI fixture does not change Orca settings.
