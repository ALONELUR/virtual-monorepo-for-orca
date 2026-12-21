# 选仓提交、审阅与合入

开发者只交付选中的仓库。审阅者通过固定的提交快照看差异，对组合后的版本做预演，再决定打回、关闭或合入。

## Sub-features

- `pr-select` 显式选择公共仓或子仓，拒绝空选择、重复及脏仓。
- `pr-review` 检查快照重放、打回、修订关联与关闭。
- `pr-preview` 查看选仓差异，验证候选内容及预演前后引用。
- `pr-merge` 默认 squash，核对目标、源和未选仓的实际状态。

## How to get to it (user POV)

- 在源工作树运行 `vmono pr create --target ../main --repo api`。公共仓用 `--repo .`，跨仓时重复 `--repo`。也可通过 `--source` 指定来源。
- 用 `pr list`、`pr show`、`pr diff` 审阅。在目标端使用 `pr reject` 或 `pr merge`。两端均可 `pr close`。每次操作使用本次创建返回的真实 ID。
- [Orca 面板](panel.md)中从 `Pull requests` → `Create PR` 选择目标并勾选仓库。在目标端打开收件中的 PR，使用 `Diff`、`Preview`、`Reject` 或 `Merge`。

## Driving it with verify.mjs

Preconditions:

- `doctor` 通过。驱动为目标提交可信的候选验证命令，源端从目标挂载 `api`、`web`。

- **审阅。** 执行 `node .agents/skills/verify-vmono/scripts/verify.mjs pr`。在 `pr.jsonl` 中按实际 ID 跟踪各次调用。首个 `--repo .` PR 被目标以 `--reason revise` 打回。原快照再次创建仍为 `rejected`。修订后新 PR 的 `previousPr` 应指向首个 ID，源端关闭后为 `closed`。
- **选仓。** 在 `api` 连续提交两次，让两端 `web` 分别带有不同的本地修改。漏传选仓、重复选择以及选择脏的 `web` 均失败。只选 `api` 成功，重复创建返回同一 ID，活动 PR 阻止卸载。目标 `pr list` 只有一个 open，`pr diff` 只有 `api` 和新增的 `ready`。
- **预演。** `pr merge` 加 `--dry-run` 返回 `preview`。候选中的 API 内容为 `ready`，Web 为目标提交中的 `web`，公共仓不含源端专有文件。验证命令已留下第一条路径记录。三仓 Git refs 和两端六个 HEAD 保持原样，PR 仍为 `open`，检查点为空。
- **合入。** 去掉 `--dry-run` 后候选验证再次执行。仅目标 `api` 新增一个提交，HEAD 等于 `results` 的 `after`，文件为 `ready`。其余 HEAD 和两份 Web 草稿保留，源端读回 `merged`。脏文件阻止清理，恢复测试草稿后 `cleanup` 成功。

## Gotchas

- 预演也会执行验证命令并创建临时工作树。缺少候选记录时必须判失败。预演与合入的候选 SHA 不要求相同。
- 多仓选择见[恢复用例](recovery.md)。本页自动路径使用当前目录作为来源和默认 squash。显式 `--source`、`--no-squash`、冲突及桌面点击需要另报结果。
