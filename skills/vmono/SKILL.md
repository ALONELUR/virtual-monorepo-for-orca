---
name: vmono
description: 在配置了 .vmono/ 的 Git 工作区准备跨仓挂载、审阅本地多仓 PR、合入或恢复中断。适用于手工工作树和 Orca 派工。
---

# 多仓工作区与本地 PR

使用 Virtual Monorepo 的 `vmono` 命令。未安装时用 `node /绝对路径/vmono/bin/vmono.mjs`。

## 什么时候用

多个仓的改动要作为一次交付审阅，或需要隔离、复用一组确定的源码版本时使用。任务拆分、依赖、消息和 Worker 生命周期遵循原生 /orchestration。业务验收条件由项目提供。

## 准备

1. 遵守 Orca 原生目录规定。用 Orca 创建工作树，保留主仓与关联工作树的默认位置。组目录下进入实际 Git 成员根目录。先读项目 AGENTS.md 和 `vmono status --json`，确认路径、分支和错误。每个目录项只在主工作树的 `repos/<name>`（或配置的 `reposDir`）保留一份普通 clone。开发使用关联工作树。
2. 先用 Orca 或 Git 创建工作树，按任务选择公共仓的起始提交。侧边栏父子关系不决定子仓版本。默认无需等待 setup；`vmono setup` 仅补齐目录中明确要求自动挂载的仓。
3. 按需执行 `vmono mount api web`，关联工作树中的每个子仓都有自己的工作分支。默认按每个子仓配置取基准。要继承其他工作树已挂载的子仓提交，加 `--from DIR`，只取已提交的 HEAD。要选分支或 SHA，加 `--base REF`。两者互斥。来源缺仓时先核实所需基线，禁止自行换成默认版本。中途可以补挂；批量失败时查 `vmono status --json`，只重试未完成项。核对实际分支和 SHA。
4. 按任务约定修改文件。仅要求审阅时，不写文件、不建 PR。完成时报告实际路径、分支、SHA 和验证证据。

## 交付

- 由发起 PR 的 Agent 按任务选择交付仓库，逐仓核对待交付的提交历史，包括从其他树继承的提交。只对选中子仓要求两端同源、有效挂载且工作区干净。未选的仓库不会合入。
- 从源树执行 `vmono pr create --target DIR --repo api --repo web --summary TEXT`。每个交付仓写一次 `--repo NAME`，交付公共仓时显式加入 `--repo .`。至少选一个仓。检查返回的 `slices` 是否与预期一致。也可明确指定 `--source DIR`。已知来源时可附 `--dispatch ID`。记录编号并通过原生渠道回报。Worker 回报本身不会代为创建 PR。
- 在目标树用 `vmono pr list` 找到编号，核对 `pr show ID`、`pr diff ID`、各仓 SHA 与目标验证命令。执行 `pr merge ID --dry-run`，通过评审和项目门禁后按指定次序 `pr merge ID`。需要保留提交历史时加 `--no-squash`。核对 merged 及每仓 before/after，随后再消费新基线。
- 需要返工时在目标树 `pr reject ID --reason TEXT`，把 PR 编号、冲突文件与证据返回原作者。在原源树提交修订后重新创建，核对 previousPr。放弃请求时 `pr close ID`。遇到不确定结果先查原记录。
- 中断后先在目标树 `vmono recovery status`。检查两端未被外部改写，确定继续后用 `recovery resume`。需要撤销时用 `recovery abort`。若回滚停下，保留现场并报告具体仓与 SHA。多个 Git 仓只能保证可恢复的一致性。
- 获准清理后先在源树执行 `vmono cleanup`，再通过原生流程移除工作树。保留主副本、活跃 PR 和未合入内容。远端推送、发布与部署须单独确认授权。
