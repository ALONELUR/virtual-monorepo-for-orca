# 挂载与卸载子仓

在公共仓的开发工作树中按需挂载子仓，用独立的 Git 工作分支开发，完成后卸载或清理。

## Sub-features

- `mount-default` 使用清单的 `base`。URL 仓未配置时采用远端 HEAD。
- `mount-base` 用 `--base REF` 选择分支或提交。同名本地分支优先，`origin/REF` 明确选择远端分支。
- `mount-from` 用 `--from WORKTREE` 继承未推送的 HEAD。暂存、未暂存、未跟踪的文件留在原工作树。
- `mount-batch` 批量预检，兼容 `repo mount` 和 `repo unmount`。
- `mount-cleanup` 保护修改和未交付提交。显式卸载干净的开发子仓时保留本地分支。

## How to get to it (user POV)

- 在开发工作树根目录运行 `vmono mount api web`、`vmono mount api --base main` 或 `vmono mount api --from ../main`。添加 `--branch NAME` 可为单仓指定工作分支。
- 运行 `vmono status` 查看各子仓挂载、分支、SHA 和脏状态。运行 `vmono unmount api web` 或 `vmono cleanup` 释放检出目录。
- [Orca 面板](panel.md)中，开发工作树的 Other 页签提供 Mount，并可选择分支、提交或一棵有挂载的工作树。Mounted 页签的子仓详情提供 Unmount。

## Driving it with verify.mjs

Preconditions:

- 通过 `doctor`。脚本创建隔离的公共仓、主工作树和开发工作树，两个子仓使用本地 `file://` 远端。

- **启动。** 执行 `node .agents/skills/verify-vmono/scripts/verify.mjs mounts`。脚本在主工作树的 API 子仓提交但不推送。默认批量挂载后，核对各子仓的 `status`、Git 分支、HEAD 和 common-dir。API 的起点应是远端 `main`，工作分支应独立于主副本。
- 用 `repo mount api --base main --branch verify/base-api` 挂到本地 `main` 的未推送提交，再用 `repo unmount api` 卸载。核对目录和 Git 工作树登记已移除。
- 用相对路径执行 `--from`。检查与 `--base` 并用以及来源缺挂载时的错误和零挂载状态。来源准备另一笔未推送提交及三类文件改动后，目标应得到最新已提交的内容、独立分支和共享 common-dir，来源文件及暂存状态应保持原样。
- 在开发工作树的 Web 子仓制造脏文件。检查批量卸载和清理拒绝，两个挂载与脏文件均保留。清理还应拒绝已提交的独立开发改动，随后显式卸载 API 应保留其提交对应的分支。
- 清理干净的 Web 工作树。核对 `status` 归零、目录与 Git 工作树登记均已移除、主工作树的普通 clone 保留。运行日志 `mounts.jsonl` 记录命令、退出码、错误和 Git 证据。

## Gotchas

- `--from` 的路径按接收方工作树根目录解析，要求公共仓 Git 身份一致且指定子仓已在来源挂载。
- 已有分支重挂时保留历史。显式起点与已有分支冲突时，给单仓指定新分支。
- URL 仓在主工作树中的普通 clone 由挂载登记管理。卸载主副本时目录和 Git 数据仍在。
- 如果批量挂载执行中发生传输错误，先用 `status` 确认已完成的仓，再重试剩余仓。
- 自动路径选择默认基准、显式本地分支与工作树。直接传 SHA、`--source`、省略清单基准和桌面操作需单独验收。
