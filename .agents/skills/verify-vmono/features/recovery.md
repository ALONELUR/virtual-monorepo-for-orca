# 恢复中断的合入

多仓 PR 合入中断后，用户可查看对应的 PR 和检查点，并在目标工作树继续合入或撤销此次尝试。

## Sub-features

- `recovery-status` 查看检查点、关联 PR 和当前阶段。
- `recovery-busy` 在合入进程仍运行时拒绝并发合入和撤销。
- `recovery-abort` 撤销 `preparing` 阶段的尝试，使同一 PR 回到 `open`。
- `recovery-resume` 继续 `preparing` 阶段中断的合入，重新验证候选并推进所选仓库。

## How to get to it (user POV)

- 在两端可用 `vmono --workspace "$WS" recovery status --json` 查看检查点。将 `$WS` 设为源或目标 Git 根目录。
- 在目标端用 `vmono --workspace "$DST" recovery resume --json` 继续，或用 `vmono --workspace "$DST" recovery abort --json` 撤销。将 `$DST` 设为目标 Git 根目录。
- 在 Orca 的 Pull requests 面板查看 Recovery 卡片。在目标工作树选择 Resume 或 Abort，然后选择 Confirm。

## Driving it with verify.mjs

Preconditions:

- 在仓库根运行 `node .agents/skills/verify-vmono/scripts/verify.mjs doctor`，确认本地 CLI 和 Git 可用。驱动创建隔离数据目录、公共仓工作树和 `api`、`web` 子仓。

- **运行恢复验收。** 执行 `node .agents/skills/verify-vmono/scripts/verify.mjs recovery`。驱动创建选中公共仓和 `api` 的 PR，在提交到目标树的验证命令开始检查候选后中断自己启动的合入进程。
- **观察中断。** `recovery status --json` 返回同一 PR 的 `preparing` 检查点。进程仍运行时，重复合入和 `recovery abort --json` 返回 `Busy`。进程退出后，普通合入返回 `Interrupted`，目标 Git HEAD 保持原样。
- **撤销。** `recovery abort --json` 返回本次 PR 号。`pr show ID --json` 返回 `open`，检查点清空，三个目标仓的 HEAD 和 Git worktree 列表与基线一致。
- **继续。** 再次中断同一个 PR 后执行 `recovery resume --json`，返回 `merged` 和公共仓、`api` 的结果 SHA。读回两个目标 HEAD 和文件内容，核对源 HEAD 和未选中的 `web` HEAD 保持原样，检查点再次清空。
- **证据。** 查看输出目录中的 `recovery.jsonl`，核对两次中断的命令和退出信号、恢复回执、候选 worktree 清理和最终 Git 状态。`report.json` 记录隔离目录清理结果。

## Gotchas

- 只中断本次驱动启动的 CLI 子进程。候选验证使用隔离目录中的可释放标记和等待上限。
- 当前驱动覆盖 CLI 的 `preparing` 阶段。逐仓推进后中断、外部改动阻止回滚、Orca 实际面板操作需另行验收。
- 多个独立 Git 仓之间存在短暂的部分可见窗口。对外使用结果前，确认 PR 状态为 `merged` 并读取 `results` 中的 SHA。
