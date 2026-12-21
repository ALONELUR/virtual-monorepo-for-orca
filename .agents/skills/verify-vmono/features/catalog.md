# 初始化、仓库目录与自动挂载

从空的 Git 公共仓起步，登记两个子仓。让开发树按配置自动挂载，并确认刷新远端引用不会改动主副本的工作分支。

## Sub-features

- `catalog-init` 创建配置、忽略规则及 Orca setup 脚本。
- `catalog-edit` 新增、查重、修改、列出和移除目录项。
- `catalog-fetch` 更新跟踪引用，保留已有 HEAD。
- `catalog-setup` 按 `autoMount` 选择仓库，重复执行并清理。

## How to get to it (user POV)

- 在 Git 根目录运行 `vmono init --with-orca-setup`，通过 `vmono repo add`、`repo edit`、`repo remove`、`repo list` 管理目录。
- 运行 `vmono repo fetch api` 刷新引用。在新工作树运行 `vmono setup`，也可通过 Orca 的 setup 脚本触发。
- [Orca 面板](panel.md)中从 `Workspace` → `Enable Virtual Monorepo` 进入，在主分支选择 `Add repository` 或目录行的编辑按钮。

## Driving it with verify.mjs

Preconditions:

- 在项目根目录通过 `doctor`。需要 Git 支持本地文件协议及目录符号链接。

- **启动。** 运行 `node .agents/skills/verify-vmono/scripts/verify.mjs catalog`。下列操作由脚本完成。查看 `catalog.jsonl` 中的 `init --with-orca-setup`、两次带 `--url` 的登记和 `status`。应读到 `orca.yaml` 含 `vmono setup`，两个目录项为 `api`、`web`，Git 忽略 `repos/api`。
- **改目录。** 在开发树执行 `repo add docs --base main`，重复新增应报错。`repo edit docs --base release` 后，`repo list` 与磁盘清单都显示 `release`。执行 `repo remove docs` 后只剩原两仓。此时 `setup` 没有挂载。
- **刷新。** 在隔离上游提交新版本，执行 `repo fetch api`。回执和主副本的 `origin/main` 指向新提交，主副本 HEAD 仍在旧提交，开发树仍为零挂载。
- **自动挂载。** 仅给 `api` 设置并提交 `autoMount: true`。两次 `setup` 都只挂载 `api`，其 HEAD 等于新提交。`cleanup` 后开发树挂载归零，主副本 HEAD 保持原值。

## Gotchas

- 已有自定义 `orca.yaml` 时不得覆盖。此用例从新建工作区开始，缺少生成文件即失败。
- 仅验证了生成的 setup 内容和直接调用。Orca 自动执行脚本、网络鉴权及桌面目录编辑需要单独证据。
