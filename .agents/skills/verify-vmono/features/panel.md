# Orca 面板

在 Orca 的 Virtual Monorepo 面板中，可以查看焦点工作树的仓库目录和挂载、浏览同一个公共仓的 Git 工作树，以及按当前工作树发起或审阅本地 PR。

## Sub-features

- `panel-focus` 在未选择工作区时显示引导，在切换焦点或手动刷新后显示当前项目。
- `panel-workspace` 启用工作区，管理目录，在工作分支选择子仓起点、查看状态或卸载。
- `panel-worktree` 查看公共仓工作树的路径、分支、挂载数和主工作树、当前工作树标记。
- `panel-pr` 勾选仓库创建 PR，按焦点工作树查看收件、发件和历史，在对应工作树操作 PR。
- `panel-language` 在 English 与简体中文之间切换。

## How to get to it (user POV)

- 在 Orca 侧边栏选择本地工作树，打开 **Virtual Monorepo** 插件面板。已启用插件也可通过 `orca plugin open <plugin-key> --panel virtual-monorepo --json` 打开。用当前会话所选 Orca 可执行文件代替 `orca`，用 `plugin list --json` 返回的实际 key 代替 `<plugin-key>`。
- 选择 `Workspace`，在普通 Git 工作区点击 `Enable Virtual Monorepo`。在 `main` 或 `master` 使用目录的 `Add repository`、`Search repositories`、`Edit · <仓库名>` 和 `Repository details · <仓库名>`。在工作分支通过 `Other (N)` 中的 `Mount · <仓库名>` 挂载，或在 `Mounted (N)` 的详情中点击 `Unmount`。
- 选择 `Worktree` 查看关联工作树。切换左侧焦点，或点击面板抬头的 `Refresh` 重新读取 Git 状态。
- 选择 `Pull requests`。从 `Create PR` 展开创建表单，先选 `Target`，再勾选 `Workspace root (.)` 或已挂载的子仓。通过 `Incoming`、`Outgoing` 或 `History` 分组中的 `PR #<编号>` 进入详情。
- 从抬头的 `Language` 菜单选择 `简体中文`，再通过 `语言` 菜单切回 `English`。

## Driving it with verify.mjs

Preconditions:

- 在项目根目录运行 `node .agents/skills/verify-vmono/scripts/verify.mjs doctor`，确认 checkout 和 Node.js 版本。
- 按 orca-cli 技能解析本会话的 Orca 可执行文件并读取该版本的 `skills get orca-cli` 指南。离线组件检查会执行当前 checkout 的面板代码，使用可信源码。
- 实际桌面验证需要获授权的 Orca 实例，加载待验版本，并在隔离公共仓中准备主工作树、开发树、已挂载子仓及可操作的测试 PR。

- **离线面板检查。** 运行 `node .agents/skills/verify-vmono/scripts/verify.mjs panel`。两条命令 `plugin validate . --json` 和 `plugin check . --json` 应识别 **Virtual Monorepo**。后者应渲染 `fresh` 的选择工作区提示、`catalog` 的仓库目录及搜索、`populated` 的中文收件 PR、`worktrees` 和 `worktrees-en` 的分支、路径与挂载状态，以及 `worktrees-empty` 的空列表。每个场景的 issues 和 warnings 都应为空。
- **组件交互补充验证。** 运行 `orca plugin test . --json`，用当前会话所选 Orca 可执行文件代替 `orca`。现有 `src/panel.test.tsx` 验证目录编辑、搜索分页、切换语言时保留草稿、挂载起点二选一、选仓创建 PR、合入确认、焦点切换和手动刷新。
- **桌面验证。** 在授权的隔离实例按上一节打开面板。目录新增或编辑后回读 `.vmono/repos.json`。挂载后从 `Mounted (N)` 核对分支及 SHA，并通过子仓 Git 状态确认起点。切换焦点并刷新 `Worktree`，将主工作树和当前工作树、分支及路径对照 `git worktree list --porcelain`。在源工作树用 `Target` 和仓库复选框创建 PR，确认它出现在源端的 `Outgoing` 及目标端的 `Incoming`。打开 `PR #<编号>` 比较 `Diff`，在目标侧检查 `Preview`，需要验收真实合入时使用 `Merge` → `Confirm`，回到列表并用 CLI 的 `pr show <编号> --json` 及目标 Git HEAD 核对结果。记录入口、动作前后画面、真实 PR 编号和对应 Git 证据。
- **保留证据。** 离线检查从脚本打印的运行目录读取 `panel.jsonl` 和 `report.json`。桌面验证保存面板动作前后的画面和只读核对输出，供同一轮审阅。

## Gotchas

- 离线渲染使用预设快照。进程中的交互测试走模拟宿主。实际桌面加载、焦点订阅、用户设置持久化及 Worker 写入需要各自的桌面证据。
- `Worktree` 的浏览范围来自同一个 Git 公共仓，可能显示未注册到 Orca 的工作树。PR 创建目标要在 `Target` 下拉框核对。
- 在主分支查目录，在工作分支查挂载。使用 `Start from` 选择其他工作树前，先确认它挂载了同名仓库。
- `Preview` 会执行项目配置的验证命令。提交确认前检查当前焦点与目标路径。清理本轮自建实例和测试数据后保留验证证据。
