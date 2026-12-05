# t196 — 本地 R3：启动诊断安全投影的独立复核与受限验证

日期：2026-12-05（Asia/Shanghai）。结论：**静态复核在修复 R3-S1 后通过；本地七条命令全部 exit 0，59 tests / 59 pass / 0 fail / 0 skip / 0 cancelled / 0 todo。此为 Linux fixture 验证，不是 Windows 首窗或原始安装包验收。**

## 代码身份与独立复核

工作树为 `/data/EAC-Desktop/.worktrees/eac/t196-native-first-window`，分支 `ci/first-window-native-20261205`。测试前后 HEAD 均为 `5c532967e7764592c21bc7c274026df0107fcb71`。本轮验证的是主线程在此 HEAD 上尚未提交的两个源文件改动：安全诊断 helper 与其 selfcheck；本验证代理没有编辑这两份源。

[静态复核原始记录](t196-native-ci/local-r3/static-source-review.json)覆盖以下边界：

- [helper](t188-evidence/windows-native-acceptance.mjs) 第 28–108 行仅输出固定诊断 codes、固定 Qt module 名、公开 QML 文件名及数值/布尔/null 元数据；原始消息、机器路径、stdout、异常文本没有加入投影。保留最多 80 行、每行 4096 字符和 16 个不同位置，源 `truncated` 与 `projectionTruncated` 分开。
- 对锁定 Qt checkout 的 HEAD 进行只读核对，实际为 `1991826503f066ed26ab514bb6464ac24e090f0b`。仓库内 54 个 QML 文件与 `PUBLIC_QML` 的 54 项完全一致，无遗漏、额外项或重复；直接导入的 QtQuick、QtQuick.Controls、QtQuick.Layouts 均在固定 module 表内。清单和比较结果保存在上述 JSON。
- 锁定源码 [CMakeLists](../../../dsh-qt-app/t132-repair/CMakeLists.txt) 第 88–123 行使用 `PREFIX "/qml"`、`BASE .../qml` 嵌入资源；[native main](../../../dsh-qt-app/t132-repair/native/main.cpp) 第 2820–2822 行经 `QUrl(qmlEntry)` 加载。投影接受的 `qrc:/qml/<公开文件>:行[:列]` 与这个资源布局相符；这里没有执行真实 Windows 错误输出。
- 原 acceptance、sourcePin、probe、PowerShell 枚举器、workflow、锁文件和产品代码没有因诊断投影放宽。新增 `observationElapsedMs` 来自原有 observation/cleanup 总耗时，不能当作精确原生进程寿命。

独立复核曾发现 **R3-S1（medium）**：第 17 个不同合法位置会被 16 项上限丢弃，但短输入可能仍标 `projectionTruncated=false`。在启动任何测试前已报告主线程，由主线程修复。本代理读回确认 [helper](t188-evidence/windows-native-acceptance.mjs) 第 80–104 行增加 `locationsTruncated`；[selfcheck](t188-evidence/windows-native-acceptance.selfcheck.mjs) 第 240–246 行分别断言 17 个不同短位置报告截断、17 个重复位置不报告截断。本轮最终未发现未关闭的实质静态问题；四个新测试未减弱原有断言、skip 或失败门禁。

## 证据目录与资源证明

启动前确认新 [local-r3 目录](t196-native-ci/local-r3/) 和本报告不存在，没有覆盖 R0/R1/R2。先保存 [preparation receipt](t196-native-ci/local-r3/preparation-receipt.json)，再保存 [preflight](t196-native-ci/local-r3/preflight.json)、[初始保护快照](t196-native-ci/local-r3/initial-protection-snapshot.json)、[原 tracked diff](t196-native-ci/local-r3/git-diff.patch)、[暂存 diff](t196-native-ci/local-r3/git-staged-diff.patch) 和 [Git 状态](t196-native-ci/local-r3/git-status.txt)。receipt 中未修复的 finding 状态描述准备当时；关闭状态以最终静态记录和本报告为准。

复用 [R2 runner](t196-native-ci/local-r2/run-local-round.py)，在新 [R3 runner](t196-native-ci/local-r3/run-local-round.py) 中只更换轮次路径/名称，并为本轮要求加强三项验证：精确核对 CPU 周期值、在服务内尝试非阻塞同文件锁以证明外层锁仍持有、严格要求 HEAD/index/status/内容全部保持，不接受同字节并行提交作为例外。七条测试命令不变。R2 runner SHA 为 `823405ba5ccb3e008f7f96268f74030646be01eda5bfe049e4af84fb122cc881`；实际 R3 runner SHA 为 `615798cd09301ca07db6f9862b48e7cd512a9384af5d55c3aa57bea30abfde93`。

仅启动一个 transient service：`t196-local-r3-20261205T074109Z-247ce75c.service`。外层开始 `2026-12-05T07:41:09.441132Z`，结束 `07:41:21.198747Z`，即 Asia/Shanghai 15:41:09–15:41:21。资源证明在任何 Node 命令之前完成，15 项检查全部为 true，见 [resource-proof](t196-native-ci/local-r3/run-20261205T074109Z-247ce75c/resource-proof.json)：

| 项目 | 实际证明 |
| --- | --- |
| CPU 50% | `cpu.max=50000 100000`，`CPUQuotaPerSecUSec=500ms` |
| 内存 384 MiB | `memory.max=402653184` |
| 禁用 swap | `memory.swap.max=0` |
| 进程上限 | `pids.max=64` |
| 运行时限 | `RuntimeMaxUSec=1min 30s` |
| 用户和组 | `nobody:nogroup`，UID/GID `65534` |
| 目录、cgroup、服务身份 | 与本工作树及唯一 unit 一致 |
| 串行锁 | `flock -w 15 -E 75 /data/qt-phase3/logs/verify.lock`；服务内非阻塞独占申请被已持有锁阻止，`held=true`；解析路径为 `/data/EAC-Desktop/.archive/qt-phase3/logs/verify.lock` |

运行环境见 [runtime versions](t196-native-ci/local-r3/run-20261205T074109Z-247ce75c/runtime-versions.json)：Linux `6.12.38+deb13-amd64` x86_64 / glibc `2.41`，Python `3.13.5`，Node `v26.13.1`，不是 Windows CI 的 Node 22.19.0。

## 七条命令和实际结果

```text
node --check reports/t188-evidence/first-window-ab.mjs
node --check reports/t188-evidence/first-window-ab.selfcheck.mjs
node --check reports/t188-evidence/first-window-ab.review.selfcheck.mjs
node --check reports/t188-evidence/windows-native-acceptance.mjs
node --check reports/t188-evidence/windows-native-acceptance.selfcheck.mjs
node reports/t188-evidence/first-window-ab.mjs --self-check
node --test --test-concurrency=1 reports/t188-evidence/first-window-ab.selfcheck.mjs reports/t188-evidence/first-window-ab.review.selfcheck.mjs reports/t188-evidence/windows-native-acceptance.selfcheck.mjs
```

七条命令 exit 均为 **0**；suite 为 **59 total / 59 pass / 0 fail / 0 skip / 0 cancelled / 0 todo**，suite 命令耗时 `10.603291` 秒，服务内整轮 `11.281609` 秒。systemd/串行锁外层 wrapper exit **0**，最终 exit **0**；没有拒绝、失败、重试或 not-run 命令。见 [test-results](t196-native-ci/local-r3/run-20261205T074109Z-247ce75c/test-results.json)、[launch-result](t196-native-ci/local-r3/run-20261205T074109Z-247ce75c/launch-result.json)、[wrapper 原始输出](t196-native-ci/local-r3/run-20261205T074109Z-247ce75c/wrapper.log)、[内置 self-check 输出](t196-native-ci/local-r3/run-20261205T074109Z-247ce75c/06-command.log) 和 [suite 原始输出](t196-native-ci/local-r3/run-20261205T074109Z-247ce75c/07-command.log)。同一目录保留五条语法命令的独立日志。

峰值内存 `341798912` 字节，`memory.events` 的 `max`、`oom`、`oom_kill`、`oom_group_kill` 均为 0；`nr_throttled=61`。启动使用后台 job `bash-dc4294177bd047ea`，完成事件后已通过 `job_output` 收取 exit 0；没有待收取 job，也没有启动第二个服务。

## SHA 与保护比对

八个执行源在预检、服务内 Node 前、每条测试命令前及测试后均一致；完整字段见 [preflight](t196-native-ci/local-r3/preflight.json) 和 [tested-source-hashes](t196-native-ci/local-r3/run-20261205T074109Z-247ce75c/tested-source-hashes.json)。

| 文件 | 本轮 SHA-256 |
| --- | --- |
| [first-window-ab.mjs](t188-evidence/first-window-ab.mjs) | `4b843d38b3d41161abfb237b9192ec703d1108e62ea7671f2571490aef622ff7` |
| [first-window-ab.selfcheck.mjs](t188-evidence/first-window-ab.selfcheck.mjs) | `4b792f5380a74d7042cb7de64a7883c4d4ad85b1f670b2040c1e7a050dff6507` |
| [first-window-ab.review.selfcheck.mjs](t188-evidence/first-window-ab.review.selfcheck.mjs) | `6267e9d9ff27fd7b3beb882d4b071527f1485e7af4851837f5fc514be81d18a6` |
| [windows-native-acceptance.mjs](t188-evidence/windows-native-acceptance.mjs) | `7bc3e97997ab6da32dacc38f43d641491f0b1f19dff7793502312bc276ee17dd` |
| [windows-native-acceptance.selfcheck.mjs](t188-evidence/windows-native-acceptance.selfcheck.mjs) | `47760d72be2698b362570a5d730af4d89a127ae779163ec9c3a798f3a8aeac60` |
| [enum-top-level-windows.ps1](t188-evidence/enum-top-level-windows.ps1) | `bc60dbd877a8418bef73c47ed2dc776943610d82281b9c4977645f3f6e86c3e8` |
| [workflow](../.github/workflows/windows-native-probe.yml) | `d26d69803edfc57bad7549ae8d610f358baa410bc86013c658e5ab45300344cc` |
| [artifact lock](../dsh-desktop/scripts/qt-artifacts.lock.json) | `b6395029d912c4a3882b6757286168e1a84c4ed2e14d0e81ecf57d5855539dba` |

[before-tests](t196-native-ci/local-r3/run-20261205T074109Z-247ce75c/before-tests.json) 与 [after-tests](t196-native-ci/local-r3/run-20261205T074109Z-247ce75c/after-tests.json) 的 HEAD、分支、index SHA、tracked diff SHA、staged diff SHA、排除本轮路径后的 Git 状态、原有文件、源 SHA 和初始 preflight 比对共九项保护全部为 true。31 个原有改动/未跟踪状态项保留原内容或 symlink 目标。验证期间没有 commit/stage/push、网络、安装、Qt 构建、产品代码或系统服务重启。本验证代理只新增本报告、local-r3 证据并追加自己原有静态复核；原有主线程总入口报告也在保护快照中保持不变。

## 尚未验证

本轮只验证 Linux fixture、脱敏投影和非 Windows 拒绝边界。上游 probe 保存的 stderr 已先经过 redaction，并将保留行截至 400 字符；本 helper 不能恢复此前丢弃的信息。固定诊断 codes 只是分类，不能单独证明根因。真实 PowerShell 5.1、Win32 枚举、同桌面 GUI 阳性对照、Qt 绘制、Windows 首窗和原始候选安装包均未在本地 R3 运行；Windows R2 的两臂 exit 3 也未因本轮 59/59 而得到解决。实际远端轮次继续由 [Windows 执行记录](t196-native-ci/windows-rounds.md) 单独记录。
