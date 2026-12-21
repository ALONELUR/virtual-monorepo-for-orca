# VMono 合入恢复验证地图

[Skill 入口](SKILL.md) · [状态探索器](scripts/explore.mjs) · [同步记录](sync.json) · [用户路径验证](../verify-vmono/features/README.md)

## 从改动选择检查

| 改动 | 运行方式 | 观察结果 |
| --- | --- | --- |
| 两仓合入、检查点及恢复 | `node .agents/skills/verify-vmono-recovery/scripts/check.mjs` | 两仓均前移的状态图闭合 |
| 选仓、空差异、重试、撤销 | `node .agents/skills/verify-vmono-recovery/scripts/check.mjs matrix` | 三组状态图分别闭合，合入与撤销终态都符合预期 |
| 调整验证器或写入顺序 | `node .agents/skills/verify-vmono-recovery/scripts/check.mjs mutant` | 临时破坏写入顺序后能抓到半合入的 open PR |
| 最终提交与候选工作树回收 | `node .agents/skills/verify-vmono-recovery/scripts/cleanup.mjs` | merged 提交后立即中断，重试前后均无候选工作树 |
| 清理过程中断 | `node --test --test-name-pattern='candidate cleanup survives' test/workflow.test.mjs` | 清理首仓后仍能恢复，完成后登记与临时目录无残留 |

## 状态与动作

以下是按阶段归纳的用户路径。完整的逐状态边表在每次运行生成的 `report.json` 中。

```mermaid
flowchart LR
  O[open · 初始 HEAD] -->|merge| P[preparing · 准备候选]
  P -->|候选就绪| A[applying · 逐仓快进]
  P -->|resume 重新准备| P
  A -->|resume 核对并继续| A
  P -->|abort| R[rolling-back · 逆序回退]
  A -->|abort| R
  R -->|再次 abort| R
  R -->|撤销完成| O
  A -->|全部推进且候选已清理| M[merged · 结果与 HEAD 一致]
```

- `open` 运行 merge。持有检查点的状态分别尝试 abort、resume。已开始回滚时 resume 应拒绝且状态保持。无中断的合法动作必须终止在预期状态。merged 为终点。
- `integrating` 必须有本次 PR 的检查点。open 与 merged 都不能带有检查点。open 的结果为空且两个目标仍在原提交。merged 的两个目标必须等于独立计算的 squash 提交或未变动的原提交，`results` 逐仓匹配名称、目标路径和前后 SHA。
- 初始条件为一个已创建的本地 PR、固定顺序的公共仓与 api、干净分支、无外部修改。两仓均被选中。每仓从同一基线出发，源端有一个新增文件的提交或没有新提交。两仓都无变化时无法建 PR，因此不属于该图。第三方服务、远端及桌面不参与。

## 为什么能穷举

工具使用 Node.js 显式状态搜索。它能直接调用当前 JavaScript 的 `merge` 和 `recover`，也能在同一运行时观察真实 SQLite 提交和 Git 命令。这样无需另写一份恢复算法。检查器在临时副本中给数据库和 Git 模块加转发层，状态机、Git 及 SQLite 均执行实际代码。

1. **记录切点**。每次调用结束前，记录事务 COMMIT、事务外的独立 SQL 写入、成功的目标 `merge --ff-only` 与 `reset --keep` 后的持久化快照。SQLite 事务整体提交，事务内部退出归入前一个快照。Git 命令执行中被杀不在本模型内。
2. **投影与重启**。保存 PR 状态和结果、完整恢复记录及两个目标 HEAD。提交时间、死进程的锁和随机暂存目录名不区分状态。固定的源提交、选仓与配置在各轮保持一致。恢复时在本次临时仓中重建目标 HEAD、SQLite 行、已有候选的 detached 工作树。准备过程中尚未记录候选 SHA 的目录可为空，重启时只会丢弃并重建。假设这些临时资源始终可正常清理。资源残留由另一个真实进程实验检查。
3. **遍历到闭合**。从每个新状态运行全部适用动作。将执行期间的每个切点重新入队，重复状态只展开一次。恢复中的切点也进入队列，因此同一状态图覆盖任意有限次同类中断。每组超过 128 个状态立即报错，不将截断探索算作通过。动作中没有改变投影的连续读等价于上一个切点。
4. **检查判据**。每个切点和动作返回后检查 PR、检查点和目标 HEAD。动作返回后同时核对源 HEAD 和锁释放。用固定作者、日期、树、父提交和消息直接调用 Git commit-tree 得出预期结果，不使用合入回执作为唯一判据。需要一次最终不再中断的合法恢复才能保证收尾。

## 已核对基线的结果

| 组合 | 公共仓 | api | 状态数 | 动作执行数 | 写入观察次数 |
| --- | --- | --- | ---: | ---: | ---: |
| `11` | 前移 | 前移 | 29 | 55 | 177 |
| `10` | 前移 | 不变 | 26 | 49 | 149 |
| `01` | 不变 | 前移 | 24 | 45 | 142 |

统计按三组分别累加，观察次数包括重复。计数变化时复核切点和分支，不能仅据计数判定正确性。分支推进之间允许短暂出现一新一旧的 HEAD。这里验证的是中断后的可恢复性。

## 变异反例和清理回归

- **故意破坏的副本**。删除快进前的 applying 写入 → 公共仓快进后中断 → 恢复记录仍标为 prepared → abort 跳过公共仓 → PR 已 open，公共仓仍在新提交。原版的同一路径能回退。
- **候选清理回归**。原实现先提交 merged 并删除检查点，再回收候选。恰好在 COMMIT 后中断会遗留两个工作树。现在 [publish](../../../lib/transaction.mjs) 在仍有检查点时运行 [dispose](../../../lib/integrate.mjs)，成功后才调用 `finish`。清理中断时可根据已推进的 HEAD 和检查点继续，已删除的候选不会重建。该行为由真实 CLI 的两个退出时点验证，状态穷举仍只检查 PR、检查点与目标 HEAD。

## 未覆盖的情况

不声称验证任意仓数、所有 Git 历史、rebase 冲突、非 squash、验证命令副作用、并发协调者、PID 复用、外部改写、磁盘错误、掉电或 Git 子进程内部故障。切点按单协调者的成功写入返回建模，未枚举 SQL 或 Git 自身报错。改变上述前提时先扩展模型。
