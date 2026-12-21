# Virtual Monorepo

让 virtual monorepo 像单仓库一样好用。

把同一公共 Git 仓的两棵工作树作为本地 PR 的起点和终点。审阅者可以一次看完提交者选中的仓库差异，先在临时工作树验证组合，再按 PR 编号选择合入。可以使用 Orca，也可以只用 Git 和 Node.js。

[项目结构和合入时序](docs/virtual-monorepo-architecture.html) · [Agent Skill](skills/vmono/SKILL.md) · [配置示例](examples/.vmono/)

## 安装与数据目录

需要 Git 和 Node.js 22.13+。源码仓库、npm 包、CLI 和 Agent Skill 均使用 `vmono`。Orca 中显示 **Virtual Monorepo**，插件 ID 为 `virtual-monorepo`。

运行 `node /绝对路径/vmono/bin/vmono.mjs install-cli --check` 检查安装位置，去掉 `--check` 即可安装 `vmono` 命令和 Skill。确保 Orca 的 setup shell 也能在 PATH 中找到 `vmono`。

运行数据存放在 Orca 的 `plugins-data/virtual-monorepo/vmono.db`。可用 `VMONO_HOME` 指定数据目录，并让插件、CLI 和 setup shell 使用同一个绝对路径。

## 准备工作区

在公共仓主工作树执行下列示例，替换为实际 URL。`vmono init --with-orca-setup` 会在新建的 `orca.yaml` 中写入 `vmono setup`。已有自定义脚本时，在 `scripts.setup` 中手动串接 `vmono setup`。从源码试用时，也可在脚本中使用绝对路径指向 `bin/vmono.mjs`。审阅并保存公共仓配置后再从同一提交建工作树。

```sh
vmono init --with-orca-setup
vmono repo add api --url git@code.example:team/api.git --base main
vmono repo add schema --url https://code.example/team/schema.git --base master
vmono repo list
vmono repo fetch api
```

- `.vmono/repos.json` 声明仓库名、`repo` 和 `base`。用 `repo edit` 修改，`repo remove` 移除目录项。URL 不含凭据。`.vmono/config.json` 可设置 `name`、`reposDir` 和 `verifyCommand`。
- 每个 URL 目录项在公共仓主工作树的 `repos/<name>` 保留一份普通 clone。其他工作树用 `git worktree add` 创建独立目录，同名子仓共享 Git 对象和引用。各仓之间仍相互独立。自定义 `reposDir` 时各树保持一致，并在公共仓忽略该目录。
- `repo fetch` 刷新远端引用，不会 pull、重置或切换已有主副本。挂载 URL 仓库时也会核对主副本和 origin。仅有本地仓时可以用 `--source /path/to/repo` 选择 Git 来源。
- 在 Orca 或 Git 里直接建树后即可开始。旧版的分配命令已经移除，旧数据库中的分配记录不会生效。
- 关联工作树中的子仓统一使用普通 Git 工作分支。旧目录项中的 `access` 不再生效，编辑该目录项时会移除这个字段。升级前先处理旧版未完成的 PR 和恢复记录。已有的 detached HEAD 挂载不会自动切换分支。先保存本地改动和提交，再卸载并按原 SHA 重新挂载。

### 先建工作树，再按需挂载

Orca 决定工作树在侧边栏的位置。创建根仓工作树时选择的起始提交只作用于根仓。每个子仓单独选起点，目录名、分支名和父节点都不触发自动继承。

下例中 `DST` 和 `SRC` 分别是已创建的目标与开发工作树的 Git 根绝对路径。两者属于同一公共 Git 仓。目标树只需挂载本次准备交付的子仓。即使开发树已经挂载子仓，也可以单独提交公共仓。

```sh
vmono --workspace "$DST" mount api schema
vmono --workspace "$SRC" mount api schema --from "$DST"
vmono --workspace "$SRC" status --json
```

每次挂载可选择以下一种方式。示例中的仓库需先登记，替换为实际仓库名和分支。

| 命令 | 子仓起点 |
|---|---|
| `vmono mount api web` | 新分支分别采用各自的 `base`。URL 仓未指定时以远端 HEAD 为准。 |
| `vmono mount api --base feature-a` | 优先使用同名本地分支，再查远端。指定 `origin/feature-a` 可明确选远端。也可传提交 SHA。 |
| `vmono mount api web --from ../version` | 同一公共仓另一棵工作树中已挂载子仓的当前 HEAD，包含未推送提交。不会复制暂存、未提交和未跟踪文件。 |

- `--from` 与 `--base` 互斥，前者的相对路径按当前工作树根解析。来源缺挂载或 Git 身份不匹配时会拒绝，不回退到默认基准。源树可在挂载完成后独立开发或卸载。
- `--base` 决定起点，`--branch` 指定单仓工作分支的名字。重挂已有工作分支时保留历史，若显式起点不同则拒绝。主工作树挂载 URL 仓直接登记唯一普通 clone 的当前 HEAD，不在原位置切分支。卸载主副本只移除登记。
- `vmono setup` 只处理配置为 `autoMount: true` 的未挂载仓，可以重复执行。不需要默认挂载时可省略 setup。用 `vmono unmount api web` 卸载。批量操作先检查名称、路径和卸载安全性，再逐仓执行。传输等错误可能留下成功项，按报错及 `status` 确认后重试剩余仓。
- 已有 `repo mount` 和 `repo unmount` 入口仍可用。不会为 PR 自动补齐目标仓，提交前在目标树显式挂载选中的子仓。

### 在 Orca 中查看

- **Workspace** 显示焦点工作树的配置、挂载、分支和状态，可以登记仓库。工作分支上可选默认基准、分支或提交、其他工作树的已挂载版本。
- **Worktree** 按 Git 列出同一个公共仓的工作树，包括尚未注册到 Orca 和没有挂载的关联树。挂载数来自本地登记，如需确认各仓状态请查看 Workspace。源和目标可以是同一个 Git 公共仓的两棵工作树，包括平级工作树。独立克隆即使有相同提交也有不同的 Git common-dir。
- **Pull requests** 创建时逐个勾选公共仓或已挂载的子仓。按焦点工作树显示收件、发件和历史，用于审阅差异、预演、打回及合入本地 PR。

Orca 多仓组中只有一个已配置的成员时，命令可以直接在组目录执行。多个候选成员时，请用 `--workspace` 指定成员的 Git 根目录。

插件在读取状态、执行挂载和审阅等操作时按需调用本地 Git。远端基线通过 `repo fetch` 或按默认基准挂载刷新。Shell 中切换分支、提交或编辑后，可以用面板的刷新按钮重新读取当前 Git 状态。

## 审阅、打回与合入

由发起 PR 的人或 Agent 决定交付范围。每个仓库写一个 `--repo NAME`，公共仓用 `--repo .`。至少选择一个仓库。按仓库提交其相对目标的全部待合入提交，包括通过 `--from` 继承的提交。创建前请核对各分支的提交历史。

| 交付内容 | 选仓参数 |
|---|---|
| 只提交 api | `--repo api` |
| 只提交公共仓 | `--repo .` |
| 公共仓和两个子仓 | `--repo . --repo api --repo schema` |

下面只提交 api 和 schema。用返回的真实 PR 号替换示例中的 12。

```sh
vmono --workspace "$SRC" pr create --target "$DST" --repo api --repo schema --summary "同步接口与契约"
vmono --workspace "$DST" pr list
vmono --workspace "$DST" pr show 12
vmono --workspace "$DST" pr diff 12
vmono --workspace "$DST" pr merge 12 --dry-run
vmono --workspace "$DST" pr merge 12
```

- 源和目标必须属于同一公共 Git 仓。所选子仓需在两端声明并有效挂载，Git common-dir 一致。各选中仓的两端工作树必须干净、分支不同且有共同祖先，不能有未完成的 Git 操作。若所有选中仓都没有待交付提交，拒绝创建空 PR。
- 创建后固定选仓范围与源提交。未选仓无需在两端对齐，开发中的改动不会进入差异或合入结果。未选子仓可以单独挂载或卸载。不同范围需要分别创建 PR，同一对源和目标工作树一次只能有一个活动 PR。
- 可选 `--dispatch ID` 为 PR 留下来源，附加 `--run ID --task-id ID` 仅作展示。Orca 负责派工和通信。插件无需原生身份或完成回执。
- 目标端可 `pr reject 12 --reason "缺少接口测试"`。源端修订并提交后再创建，`previousPr` 指回打回记录。两端都可 `pr close 12`。相同来源快照重放返回原记录，已关闭或打回的旧快照不会复活。
- 按 ID 合入，无全局排队。默认逐仓 squash，`--no-squash` 保留变基后的提交。源分支保持不动。后续工作建议从合入后的新基线切出。审阅差异按提交时的 base 到 head 计算，预演按目标当前 HEAD 重算候选。
- 在可信任的目标仓配置 `verifyCommand`。它在临时公共仓中运行。选中的仓用合入候选版本，未选的公共仓和目标端其他有效挂载用目标当前 HEAD，不带入本地未提交的文件，也不推进这些分支。请先提交目标端的验证配置。`VMONO_VERIFY_REPOS` 提供候选仓路径的 JSON 映射。命令有本地用户权限，需自行审查副作用。预演也执行验证。真实合入遇冲突或验证失败会打回，提供原因及冲突文件。
- 合入后按需在源树运行 `cleanup` 或执行 `vmono unmount NAME`。变更、未跟踪文件、忽略文件、活跃请求及未完成的合入可能阻止回收。主工作树的普通 clone 和工作分支保留。

## 中断与边界

```sh
vmono --workspace "$DST" recovery status
vmono --workspace "$DST" recovery resume
# 若决定撤销本次推进，改用下面的命令
vmono --workspace "$DST" recovery abort
```

Virtual Monorepo 在同一个 SQLite 库中互斥两端。先构建全部候选，再逐仓 fast-forward，记录每仓 before/after。多个独立 Git 目录之间存在短暂的部分可见窗口。异常时按逆序回滚，遇到外部改动保留现场。正在回滚时只能继续 abort。请先保护现场并核对分支和 HEAD，避免强制重置。发布或测试系统应在 PR 已 merged 后使用 results 中的 SHA。

Orca 启动终端 Agent 时，插件为已识别的本地工作树设置 `VMONO_WORKSPACE_ROOT`，并把 `~/.local/bin` 加到 `PATH` 开头。插件保留提示词原文。Agent 可用 `vmono status --json` 查询当前挂载和分支，操作步骤见 [vmono Skill](skills/vmono/SKILL.md)。插件不拦截工具编辑或文件保存。远端推送、远端 PR 和任务 DAG 由使用方处理。

### TODO

- 在 Orca 原生删除前拦截工作树移除并检查未提交内容、PR 和下游依赖。现有处理在收到 `workspace.removed` 后尝试回收，建议在源工作树移除前先执行 `cleanup`。
- 接入分支切换的专用通知并刷新面板。当前可用手动刷新查看新分支。
- 接入工作树路径移动的专用通知并核对挂载和 PR 记录的位置。当前移动目录后需额外检查这些记录仍指向的路径。

## 开发与验证

修改多仓合入或恢复逻辑时，按[恢复验证地图](.agents/skills/verify-vmono-recovery/MAP.md) 运行 `node .agents/skills/verify-vmono-recovery/scripts/check.mjs matrix`，穷举两仓中断与重试状态。候选工作树回收有单独的故障复现命令。

按[验证 Skill](.agents/skills/verify-vmono/SKILL.md) 和[功能地图](.agents/skills/verify-vmono/features/README.md) 验收当前源码。运行 `node .agents/skills/verify-vmono/scripts/verify.mjs all` 可在独立临时仓验证 CLI 并检查 Orca 面板离线渲染。证据保存在 `.orca/verify-vmono/`，不会替换已安装的插件。

```sh
npm ci
npm test
npx --no-install tsc --noEmit
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
```

`test/workflow.test.mjs` 使用独立临时仓、进程和 SQLite 库，在 Git 已前移且 SQLite 尚未记录完成时中断 CLI，验证续跑、撤销和本地编辑保护。
