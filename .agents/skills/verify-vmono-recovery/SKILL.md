---
name: verify-vmono-recovery
description: "对 VMono 多仓 PR 的中断恢复做有限状态穷举。改动 merge、apply、rollback、recover、PR 结果、Git 快进或 SQLite 检查点时使用。另行检查合入后候选工作树的回收。"
---

# 验证多仓合入中断恢复

**性质**　在限定的两仓场景下，从任一可达中断点继续执行，成功合入必须让两个目标 HEAD 和结果一致，成功撤销必须让两个目标回到原提交。恢复期间再次中断也适用。

**损害**　如果部分合入被标记为已合入或已撤销，后续发布可能使用不匹配的代码，用户也可能失去恢复入口。

## 一条命令

在此项目根目录运行，使用可信 checkout。参考环境为 macOS、Node.js 26.4.0（自带 SQLite 3.53.2）、Git 2.54.0。无需额外 npm 包、Orca、网络、Java 或全局 vmono。

```sh
node .agents/skills/verify-vmono-recovery/scripts/check.mjs matrix
```

只查两仓均前移时省略 `matrix`。每次在独立临时目录中以固定 Git 身份和时间运行 [test/fixture.mjs](../../../test/fixture.mjs)，真实 Git 命令和 SQLite 数据库都限于该目录。脚本自行清理，证据在输出指向的 `.orca/verify-vmono-recovery/<本次目录>/report.json`。检查 `cleaned` 和源码指纹，不能复用上一次结果。

## 覆盖记录和同步基线

最后核对的 Git 基线为 `7020e00cbcec18406ceab882a6e6fbb11430b3ac`，**核对对象包含未提交文件**，其中 `lib/transaction.mjs` 当时尚未纳入 Git。仅检出该提交无法复现这份实现。[sync.json](sync.json) 记录已审阅文件的实际 SHA-256。只有审查过新的实现、反例和回归结果后，才可一起更新此处提交、同步文件和[验证地图](MAP.md)。

| 代码 | 必须复核的语义 |
| --- | --- |
| [transaction.mjs](../../../lib/transaction.mjs) `merge/publish/finish/recover` | 打开与结束事务、阶段切换、重新准备、撤销及重试方向 |
| [integrate.mjs](../../../lib/integrate.mjs) `candidate/prepare/apply/rollback/dispose` | 候选、快进前后写入、逆序回退和临时目录释放的次序 |
| [db.mjs](../../../lib/db.mjs) `tx/run/checkpoint/exclusive` | 提交边界、独立 SQL 写入、检查点读取和单协调者假设 |
| [pr.mjs](../../../lib/pr.mjs) `create/snapshot/show`、[workspace.mjs](../../../lib/workspace.mjs) `inspectWorkspace` | 固定选仓、来源快照、目标映射与提交记录 |
| [local.mjs](../../../lib/local.mjs) `runGit`、[fixture.mjs](../../../test/fixture.mjs) `fixture/worker` | 命令返回时点、两棵工作树、Git 身份和初始状态 |

## 如何判读

- `PASS`（退出 0）要求每组 `fixedPoint: true`，只适用于[地图定义的状态投影](MAP.md)。每条边的 `from`、`cuts[].to`、`end` 是本组 `states` 的下标。动作次数和观察点次数包含重复状态。
- `COUNTEREXAMPLE`（退出 1）时按 `counterexample` 依次读动作和写入。下一个动作从上一段最后一个持久化状态重启。把两个 HEAD 按公共仓、api 顺序和 `before/expected` 比对。确认该切点能真实发生，核对 Git 分支、恢复后的阶段和结果，再区分产品缺陷与快照还原错误。
- `REVIEW` 或 `ERROR`（退出 2）不能算通过。前者表示已核对文件的内容变化，后者包括 Git/SQLite 报错、快照还原失败、状态数超限或负例没有被抓住。先检查原始错误与输入，尤其不要把恢复命令意外抛错当作安全拒绝。
- 对照真实进程退出可运行 `node --test --test-name-pattern='recover from process exit' test/workflow.test.mjs`。验证真实 CLI 用户流程另见 [verify-vmono](../verify-vmono/SKILL.md)。

## 负向校验和清理回归

```sh
node .agents/skills/verify-vmono-recovery/scripts/check.mjs mutant
node .agents/skills/verify-vmono-recovery/scripts/check.mjs matrix
```

分开执行。第一条在临时源码副本删除 `apply` 的 `p.phase = 'applying'` 之后那次 `checkpoint(plans)`。预期退出 1 且报告 `Open PR left a target advanced`。应看到公共仓快进后仍标记为 prepared，重启并 abort 后 PR 已 open、公共仓仍是 after。仅有非零退出不算抓住变异。确认副本已删除，再运行第二条验证原始代码。

```sh
node .agents/skills/verify-vmono-recovery/scripts/cleanup.mjs
node --test --test-name-pattern='candidate cleanup survives' test/workflow.test.mjs
```

第一条让真实 CLI 在提交 merged 的 SQLite COMMIT 后立即退出 77。预期 PR 已合入、两个目标 HEAD 正确、检查点为空，`beforeRetry` 和 `afterRetry` 中每个仓的 `stages` 都为空。任一时点有残留即报告 `LEAK`（退出 1）。`cleaned` 只说明验证脚本已清除自建环境。

第二条还覆盖清理第一个候选工作树后中断。此时检查点必须仍在，`recovery resume` 应清掉剩余候选并完成合入。核对 Git 工作树登记、临时目录、目标 HEAD 和重试结果。不要删除用户工作树。

## 维护

1. 用 `git diff 7020e00cbcec18406ceab882a6e6fbb11430b3ac -- lib test/fixture.mjs` 和 `git status --short -uall` 核对已提交、暂存、工作区及新增文件。审阅变更提交、调用链和所有写入相同状态的新入口。指纹只能发现已登记文件的变化。
2. 对照 [explore.mjs](scripts/explore.mjs) 检查写入观察点、状态等价关系、快照重建和结果判据。新 Git 写命令、SQL 入口、恢复依赖或持久化字段都可能需要新切点。按实现更新验证，只有产品契约有明确变更证据时才修改性质并记录原因。
3. 重跑原版、故意破坏的副本、恢复后的原版和清理复现。核对证据后再把 `sync.json` 中的文件指纹同步到已复核的内容，复跑确认。若仍有未提交实现，保留说明，不能宣称该提交已包含实现。遇到真实反例先报告，未获要求不改产品代码。跨版本维护用 `/maintain-formal-verification-skill`。
