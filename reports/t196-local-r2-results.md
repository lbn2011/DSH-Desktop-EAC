# t196 — 本地 R2：Windows import URL 修复后的定向验证

日期：2026-12-05（Asia/Shanghai）。结论：**Linux 本地 fixture 验证通过；不是 Windows 原生验收，也不证明首窗问题已解决。**

## 轮次与代码身份

目标工作树为 `/data/EAC-Desktop/.worktrees/eac/t196-native-first-window`，分支 `ci/first-window-native-20261205`。预检、测试前及测试后的 HEAD 均为 `5c532967e7764592c21bc7c274026df0107fcb71`；没有发生同字节并行提交。

本轮针对父代理已完成的两处测试修复验证：在 [review selfcheck](<t188-evidence/first-window-ab.review.selfcheck.mjs>) 与 [acceptance selfcheck](<t188-evidence/windows-native-acceptance.selfcheck.mjs>) 中导入 `pathToFileURL`，并把 Node `--import` 的 fixture 参数改成 `pathToFileURL(fixture).href`。相对 Windows R1 提交 `3b852469f1dfbb698f30df26034db2e6b6d2923b`，这两个文件各只有上述导入及参数变更。R2 未编辑测试源、探针、helper、PowerShell 枚举器、工作流、锁文件或产品代码。

预检见 [preflight.json](<t196-native-ci/local-r2/preflight.json>)，当时完整工作区差异见 [git-diff.patch](<t196-native-ci/local-r2/git-diff.patch>)、暂存差异见 [git-staged-diff.patch](<t196-native-ci/local-r2/git-staged-diff.patch>)，状态见 [git-status.txt](<t196-native-ci/local-r2/git-status.txt>)。预检保存的是当时状态；同文件夹后续新增 R2 证据不会重写这些快照。

八个执行源文件的 SHA-256 在预检、服务内 Node 执行前、每条测试命令前和全部命令后均一致：

| 文件 | SHA-256 |
| --- | --- |
| [first-window-ab.mjs](<t188-evidence/first-window-ab.mjs>) | `4b843d38b3d41161abfb237b9192ec703d1108e62ea7671f2571490aef622ff7` |
| [first-window-ab.selfcheck.mjs](<t188-evidence/first-window-ab.selfcheck.mjs>) | `4b792f5380a74d7042cb7de64a7883c4d4ad85b1f670b2040c1e7a050dff6507` |
| [first-window-ab.review.selfcheck.mjs](<t188-evidence/first-window-ab.review.selfcheck.mjs>) | `6267e9d9ff27fd7b3beb882d4b071527f1485e7af4851837f5fc514be81d18a6` |
| [windows-native-acceptance.mjs](<t188-evidence/windows-native-acceptance.mjs>) | `4faab5d35f060130fa3692c55c6e41db834af2f91716cdded5305dab565c8c72` |
| [windows-native-acceptance.selfcheck.mjs](<t188-evidence/windows-native-acceptance.selfcheck.mjs>) | `1419143f81bb8070b25fbd6b86521c6a8ff1a1dd93ec793d74975145e3481396` |
| [enum-top-level-windows.ps1](<t188-evidence/enum-top-level-windows.ps1>) | `bc60dbd877a8418bef73c47ed2dc776943610d82281b9c4977645f3f6e86c3e8` |
| [windows-native-probe.yml](<../.github/workflows/windows-native-probe.yml>) | `d26d69803edfc57bad7549ae8d610f358baa410bc86013c658e5ab45300344cc` |
| [qt-artifacts.lock.json](<../dsh-desktop/scripts/qt-artifacts.lock.json>) | `b6395029d912c4a3882b6757286168e1a84c4ed2e14d0e81ecf57d5855539dba` |

## 资源封装与实际运行环境

仅启动一个唯一 transient service：`t196-local-r2-20261205T071825Z-9dc119dd.service`。启动时间为 `2026-12-05T07:18:26.003611Z`，外层结束时间为 `2026-12-05T07:18:37.222880Z`（Asia/Shanghai 为 15:18:26 至 15:18:37）。串行锁使用 `flock -w 15 -E 75 /data/qt-phase3/logs/verify.lock`，实际解析到 `/data/EAC-Desktop/.archive/qt-phase3/logs/verify.lock`。

在服务内部、任何 Node 命令之前，读取 `/proc/self/cgroup`、实际 cgroup 文件与该服务的 `systemctl show`。14 项校验全部为 true：

| 限制 / 身份 | 实际值 |
| --- | --- |
| CPUQuota 50% | `cpu.max = 50000 100000`，`CPUQuotaPerSecUSec = 500ms` |
| MemoryMax 384 MiB | `memory.max = 402653184` |
| MemorySwapMax 0 | `memory.swap.max = 0` |
| TasksMax 64 | `pids.max = 64` |
| RuntimeMaxSec 90 | `RuntimeMaxUSec = 1min 30s` |
| 执行用户和组 | `nobody:nogroup`，UID/GID 均为 `65534` |
| 执行目录与 cgroup | 与唯一服务名和目标工作树匹配 |

原始证明见 [resource-proof.json](<t196-native-ci/local-r2/run-20261205T071825Z-9dc119dd/resource-proof.json>)。完整启动 argv、限制与退出码见 [launch-result.json](<t196-native-ci/local-r2/run-20261205T071825Z-9dc119dd/launch-result.json>)，封装输出见 [wrapper.log](<t196-native-ci/local-r2/run-20261205T071825Z-9dc119dd/wrapper.log>)。

运行环境为 Linux `6.12.38+deb13-amd64` x86_64 / glibc `2.41`，Node `v26.13.1`（`/usr/local/bin/node`），Python `3.13.5`，systemd `257 (257.13-1~deb13u1)`。运行时版本见 [runtime-versions.json](<t196-native-ci/local-r2/run-20261205T071825Z-9dc119dd/runtime-versions.json>)。本地不是 Windows CI 的 Node 22.19.0 环境。

## 命令与结果

命令与当前 [Windows 工作流](<../.github/workflows/windows-native-probe.yml>) 的 `Check probe syntax and behavior` 步骤相同，未增加其他产品测试：

```text
node --check reports/t188-evidence/first-window-ab.mjs
node --check reports/t188-evidence/first-window-ab.selfcheck.mjs
node --check reports/t188-evidence/first-window-ab.review.selfcheck.mjs
node --check reports/t188-evidence/windows-native-acceptance.mjs
node --check reports/t188-evidence/windows-native-acceptance.selfcheck.mjs
node reports/t188-evidence/first-window-ab.mjs --self-check
node --test --test-concurrency=1 reports/t188-evidence/first-window-ab.selfcheck.mjs reports/t188-evidence/first-window-ab.review.selfcheck.mjs reports/t188-evidence/windows-native-acceptance.selfcheck.mjs
```

七条命令退出码全部为 0。三文件 suite 为 **55 tests / 55 pass / 0 fail / 0 skipped / 0 cancelled / 0 todo**，suite 命令耗时 `10.650152` 秒，服务内整轮耗时 `10.930558` 秒。systemd-run 外层及最终封装退出码均为 **0**，没有 not-run 命令，没有本轮失败、预检拒绝或重试。

逐条 argv、耗时、退出码与资源结束值见 [test-results.json](<t196-native-ci/local-r2/run-20261205T071825Z-9dc119dd/test-results.json>)；内置 self-check 原始输出见 [06-command.log](<t196-native-ci/local-r2/run-20261205T071825Z-9dc119dd/06-command.log>)，55 项完整输出见 [07-command.log](<t196-native-ci/local-r2/run-20261205T071825Z-9dc119dd/07-command.log>)。语法日志按同一唯一目录内 `01-command.log` 至 `05-command.log` 分别保留。

峰值内存为 `316329984` 字节（约 301.68 MiB）。`memory.events` 的 `max`、`oom`、`oom_kill`、`oom_group_kill` 均为 0；CPU 配额产生 `nr_throttled = 66`，符合受限运行。

## 留证与范围核对

本轮只新增本报告与 [local-r2 证据目录](<t196-native-ci/local-r2/>)。复用的 [runner](<t196-native-ci/local-r2/run-local-round.py>) 已调整为新工作树根路径；实际执行版本 SHA-256 为 `823405ba5ccb3e008f7f96268f74030646be01eda5bfe049e4af84fb122cc881`，权限预先设为 `755`。预检中记录的早期 runner SHA 仅对应刚复制时版本，实际执行身份以 [runner-prepared.json](<t196-native-ci/local-r2/runner-prepared.json>) 和上述启动结果为准。

每次启动均建立新的 `run-<UTC>-<随机值>` 子目录，启动、快照、逐条日志与结果都在该目录内。R2 只有这一次启动，没有覆盖历史 R0/R1 的日志。该次为前台执行，未启动后台 job，也没有待收取的后台结果。

测试前后 [before-tests.json](<t196-native-ci/local-r2/run-20261205T071825Z-9dc119dd/before-tests.json>) 与 [after-tests.json](<t196-native-ci/local-r2/run-20261205T071825Z-9dc119dd/after-tests.json>) 的 HEAD、分支、index SHA、tracked diff SHA、staged diff SHA、排除本轮路径后的状态、原有文件内容及八个源文件 SHA 均一致；加上初始预检 SHA 比对共 **9 项保护校验为 true**。14 个原有状态文件均保留原字节。R2 没有执行 Git stage/commit/push、网络、Qt 构建、依赖安装或服务重启。

代理在测试成功落盘后、完成报告前发生收尾中断。恢复后仅依据上述原始 JSON 和日志补录本报告，没有重跑同字节测试；该中断不计为测试失败。

## 未验证事项

此轮覆盖 Linux fixture 与非 Windows 拒绝分支。PowerShell 5.1、Windows Win32 枚举、Qt 运行时及窗口可见性未在此本地轮次执行。远端 Windows 轮次另由 [Windows 执行记录](<t196-native-ci/windows-rounds.md>) 汇总；不能把本地 55/55 解释为 Windows 首窗显示修复，也不能据此推断原始安装包问题的根因。
