---
name: verify-vmono
description: "验证 Virtual Monorepo（VMono）当前工作树的真实 vmono CLI 和 Orca 面板离线渲染。用于验收初始化、按需挂载、选仓 PR、合入预演和中断恢复，或生成可复查的 Git 与命令证据。"
---

# 验证 Virtual Monorepo

先读[功能地图](features/README.md)，按用户要求的入口选择用例。项目中的 `skills/vmono` 面向使用者。本 Skill 在源码仓中验收当前 checkout，直接调用 `bin/vmono.mjs`。即使系统已安装同版本号的 `vmono`，也不要替换入口。

## Launch

在项目根目录的独立终端运行。需要 Node.js ≥ 22.13、Git、POSIX shell 和可创建链接的本地文件系统。CLI 使用 Node 内置 SQLite，无须构建、安装 npm 依赖、登录或启动服务器。只有 `panel` 和 `all` 需要 Orca CLI。先按 `orca-cli` 读取当前版本指南，确认信任此 checkout，插件检查会在本机执行面板代码。

```sh
node .agents/skills/verify-vmono/scripts/verify.mjs doctor
node .agents/skills/verify-vmono/scripts/verify.mjs all
```

每条命令都在前台运行。多个验证任务可开独立终端并行执行。每个 CLI 用例从空数据目录启动，创建独立的 `HOME`、`TMPDIR`、`VMONO_HOME` 和两个本地 `file://` 上游。执行 `init`、登记、提交配置、主树挂载和 Git 建树。仅当两端 `status` 都干净且无错误、主树已挂载 api 和 web、开发树零挂载、独立数据库存在时，日志才会出现 `"ready":true`。每次命令开新进程，用管道保留原始 JSON 和错误。结束自动清理。

## Doctor

运行上面的 `doctor` 做只读诊断。它加载实际 CLI 的 `--help`，检查当前选仓、挂载和恢复命令，输出源码根、入口、Node、Git、HEAD 和 `sourceSHA256`。核对路径和本轮指纹。它不创建证据目录，也不访问日常数据库。若启动失败，先检查版本和 checkout，再看首条失败命令。运行中的数据就绪状态以对应日志的 `ready` 为准。

## Drive

单项复现按地图选择以下一条命令。每次从头准备独立数据，不能从其他运行复制 PR 编号。使用 `all` 会依次运行五组，即使一组失败也会继续其余组，最终以非零退出报告失败。

```sh
node .agents/skills/verify-vmono/scripts/verify.mjs catalog
node .agents/skills/verify-vmono/scripts/verify.mjs mounts
node .agents/skills/verify-vmono/scripts/verify.mjs pr
node .agents/skills/verify-vmono/scripts/verify.mjs recovery
node .agents/skills/verify-vmono/scripts/verify.mjs panel
```

- CLI 路径只在自建仓执行。通过真实命令和 Git 读回验证，禁止直接修改数据库来制造结果。恢复场景只向自己启动的合入子进程发送信号。
- 并行分工按地图 ID 拆分。每位执行者报告 HEAD、源码指纹、命令、证据目录及清理结果。指纹不同的结果分列。共享 Orca 桌面同一时刻只允许一人操作。
- `panel` 使用 Orca 提供的组件检查和场景数据。要求桌面或编排端到端验收时，按[面板页](features/panel.md)另取实际入口证据。先核对加载的代码、隔离工作区和数据目录。缺少这些条件时标为 BLOCKED，不替换用户安装。

## Evidence

读取 stderr 中的 `Evidence` 路径。证据保存在项目已忽略的 `.orca/verify-vmono/run-*/` 下，每次唯一。使用该次输出的精确目录。

- `report.json` 记录源码版本、指纹、分项状态、日志和清理结果。指纹覆盖 bin、lib、src、两个 manifest 及验证脚本，能区分同一 HEAD 的未提交实现。
- 各组 `<ID>.jsonl` 保存时间、入口、cwd、argv、stdout、stderr、exit、signal 和文件读写。负例同时核对退出码和预期错误。查验预演时对照候选验证记录、Git refs、两端 HEAD 和 PR 终态。
- 逐入口报告 PASS、FAIL、BLOCKED 或未运行，附命令和证据路径。实际执行失败保留原始错误。缺种子、缺入口或缺动作后读回都不能算通过。桌面证明需截图或控件树、操作记录及 Git/CLI 回读，分享前去除凭据和个人标识。

## Cleanup

脚本在成功及异常路径均只删除本次创建的临时目录。核对 `cleaned: true`、`scratch` 不存在、日志非空。不要用产品的 `cleanup` 清理用户仓。若验证脚本本身被强制终止，先从对应日志首行核对临时目录及归属，确认没有本次进程在使用后仅回收该目录。不得按进程名终止程序或批量删除临时目录。保留证据。

## Helpers

唯一执行入口为 [scripts/verify.mjs](scripts/verify.mjs)，可直接运行 `.agents/skills/verify-vmono/scripts/verify.mjs doctor`。其余文件是按地图 ID 加载的内部模块。新增用户路径时同步更新地图、断言和证据要求。
