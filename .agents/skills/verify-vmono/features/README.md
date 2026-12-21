# VMono 验证地图

多仓合入的中断重试、逐仓回退和候选回收另见 [恢复形式化验证地图](../../verify-vmono-recovery/MAP.md)。该检查独立运行，未包含在下方的 `all` 中。

这是 [verify-vmono](../SKILL.md) 的功能索引。先按入口确定范围，再读对应页面。表中的 ID 可直接作为 `verify.mjs` 的参数。

| ID | 用户路径 | 自动验证的关键结果 | 证据文件 |
| --- | --- | --- | --- |
| [catalog](catalog.md) | 初始化 → 登记与编辑 → 刷新 → 自动挂载 | 配置落盘，跟踪引用更新，主副本 HEAD 保持，重复 setup 只挂载 api | `catalog.jsonl` |
| [mounts](mounts.md) | 默认基准、指定分支、继承工作树 → 卸载与回收 | 独立分支，共享 Git common-dir，继承未推送提交，保护草稿 | `mounts.jsonl` |
| [pr](pr.md) | 选仓 → 打回与修订 → 预演 → 合入 | 选仓快照固定，候选验证执行两次，预演不推进引用，合入仅推进 api | `pr.jsonl` |
| [recovery](recovery.md) | 多仓合入 → 中断 → 撤销或继续 | 存活时互斥，preparing 阶段撤销回到 open，续跑合入公共仓与 api | `recovery.jsonl` |
| [panel](panel.md) | Orca 工作区、工作树、合并请求 | 离线渲染六种场景，核对中英文控件、选项卡、列表与空态 | `panel.jsonl` |

## Baseline preconditions

在项目根目录执行 `node .agents/skills/verify-vmono/scripts/verify.mjs doctor`。CLI 种子为同一 Git 公共仓的 `main` 和 `feature` 两棵工作树。主树的 `repos/api`、`repos/web` 是两个独立 clone，各含文件 `seed`。开发树起始没有挂载。面板使用 Orca 离线场景，单独核对注册信息和控件树。

## Driving conventions

- 一次执行 `node .agents/skills/verify-vmono/scripts/verify.mjs all`，或把 `all` 换成一个 ID。每组从新目录启动，组间无先后依赖。组内按页面步骤串行执行。
- 调整挂载逻辑时至少检查 `mounts` 和 `pr`。调整选仓或合入时连跑 `pr` 和 `recovery`。涉及用户界面时另查 `panel` 及对应的实际用户入口。
- 表中 CLI 均由当前源码启动，Git 传输只经过本地文件协议。网络远端、真实桌面、自动触发 setup 和 Agent 派工均需单独取证。

## Proof and skip reporting

以本轮 `report.json` 为索引，逐项核对操作、读回、预期拒绝与清理。未运行或前提不足的入口单列原因和尝试的命令。实际桌面结果不能由离线场景推断。新增入口时在对应页记录子项 ID、前提、命令、判定标准和限制，并同步维护脚本。
