# Virtual Monorepo for Orca

[English](README.md) · [操作指南](docs/guide.md) · [架构设计](docs/architecture.md) · [待办事项](TODO.zh-CN.md)

把多个独立 Git 仓库的改动放到**同一份本地 PR** 里审阅。你可以在 Orca 面板或 `vmono` 命令行中选仓，验证这些改动放在一起能否正常工作，再合入目标工作树。

例如，结算功能需要同时修改 API 和接口定义，网页端还在开发。你可以挂载三个仓库，分别提交 API 和接口定义的改动，发起 PR 时只勾选这两个仓库。

| 仓库 | 加入 PR | 组合验证使用的版本 | 合入结果 |
| --- | --- | --- | --- |
| `api` | 是 | API 候选版本 | 目标分支前进 |
| `schema` | 是 | 接口定义候选版本 | 目标分支前进 |
| `web` | 否 | 目标端已挂载时取其已提交版本 | 本地草稿保持原样 |

本地 PR 保存在当前机器上。何时推送分支、何时向代码托管平台发起 PR，均由你决定。

## 开始使用

需要 Git 和 Node.js 22.13 或更高版本。面板需要 Orca 1.4.248 或更高版本。

**通过 Orca 安装**　打开 Settings → Plugins，从 [Git 仓库](https://github.com/ALONELUR/virtual-monorepo-for-orca)安装。插件的 Node.js 进程以当前用户权限运行，启用前请核对权限。

如果还要使用终端，请在插件设置中启用 **Auto-install vmono CLI**。工作区页签提供独立的 Agent Skill 安装入口，可选择全局安装或仅安装到当前仓库。

**从源码安装**　如需独立使用，在插件源码目录运行以下命令。安装器将 CLI 和 [Agent Skill](skills/vmono/SKILL.md) 链接到当前目录，请保留该目录，并将 `~/.local/bin` 加入 `PATH`。

```sh
node bin/vmono.mjs install-cli --check
node bin/vmono.mjs install-cli
export PATH="$HOME/.local/bin:$PATH"
vmono --help
```

在**工作区**中可以分别卸载 CLI 和全局 Skill。如果从源码安装，请在删除源码目录前运行 `node bin/vmono.mjs uninstall-cli`，[移除两个用户级链接](docs/guide.md#remove-user-links)。

**[试跑一份本地 PR](docs/guide.md#try-a-local-pr)**。示例会创建两个临时仓库，无需网络、账号或现有项目。

## 在 Orca 中操作

1. 在目标根仓的 `main` 或 `master` 分支，打开**工作区（Workspace）**，启用 Virtual Monorepo。添加仓库并提交配置。
2. 这两个分支的工作区显示仓库目录，没有**挂载**按钮。以开头的三个仓库为例，在目标根目录运行 `vmono mount api schema web`。只需列出尚未挂载的仓库。用 `vmono status --json` 核对结果。
3. 在**工作树（Worktree）**中找到开发树并切换过去。在 `main` 和 `master` 以外的分支，选择**工作区 → 其他仓库 → 挂载**。要交付的子仓必须在两端都已挂载。分别在各仓提交改动。
4. 在**合并请求（Pull requests）**中选择**创建合并请求**，指定目标树和要交付的仓库。切到目标树，在**待接收（Incoming）**中打开 PR，查看**差异**和**合入预演**，再点击**合入**并**确认**。

在接收方的**工作区 → 审阅指令**中保存一次禁止合入的条件。Coordinator 在目标树执行 `vmono pr show ID --json` 即可读取。点击 **Agent 审查 → 复制** 也会带上这些指令。指令用于指导审查，Git 和 VMono 不会强制拦截合入。

只有选中的仓库会前进。多个 Git 仓按顺序更新，中途可能短暂出现新旧版本并存。请等 PR 进入 `merged` 后再使用结果中的 SHA。若合入中断，先[检查恢复记录](docs/guide.md#recover-an-interrupted-merge)，再决定如何处理分支。

## 按需阅读

| 目标 | 文档 |
| --- | --- |
| 指定起始提交或复用另一棵工作树 | [挂载选项](docs/guide.md#choose-a-starting-point) |
| 在合入前执行检查 | [组合验证](docs/guide.md#verify-the-combination) |
| 让 Agent 交付改动 | [Agent 工作流程](skills/vmono/SKILL.md) |
| 了解存储和中断恢复 | [架构设计](docs/architecture.md) |
| 开发或测试插件 | [开发验证](docs/architecture.md#run-the-checks) |

[MIT 许可证](LICENSE)
