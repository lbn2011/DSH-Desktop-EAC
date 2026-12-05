# t196 — 真实 Windows 首窗流水线逐轮记录

记录日期：2026-12-05（Asia/Shanghai）。范围：个人 fork `lbn2011/DSH-Desktop-EAC`、分支 `ci/first-window-native-20261205`、工作流 `Windows native first-window probe` 的真实 Windows 反馈。这里保存逐轮执行事实；[静态复核](static-review.md) 保存代码和解释边界。后续只在取得相应实际结果后追加新轮，不把准备中的修复当成执行结果。

本记录读取主线程已经保存的 API 快照、失败步骤日志及下载后的 safe 文件；本代理没有再次联网查询、运行测试或构建、提交、推送或 dispatch。时间转换以日志 UTC 为源，以下本地时间明确为 Asia/Shanghai。job 均为 `native-probe`、`windows-2022`、attempt `1`；状态是对应保存快照时的事实。

## 轮次索引

| 轮次 | Run / job | EAC 完整 SHA | 已保存的 job 状态 | 实际停止位置 |
| --- | --- | --- | --- | --- |
| R0 | `47490928441` / `145583243034` | `bbbe29a5ff4e84c21f3be1e07f40ee72ec0be35c` | `completed` / `failure` | 首 checkout 的认证清理，Git exit `128`；safe 初始化未执行。 |
| R1 | `47491695621` / `145585690819` | `3b852469f1dfbb698f30df26034db2e6b6d2923b` | `completed` / `failure`；run 快照也为相同状态 | 首 checkout 已成功，自检 TAP 6 fail，步骤 exit `1`；safe 上传成功。 |
| R2 | `47492508755` / `145588217739` | `5c532967e7764592c21bc7c274026df0107fcb71` | run 与 job 均 `completed` / `failure` | 自检、Qt 构建与部署通过；真实 Win32 A/B 执行后为 `child-failed`，两臂 child exit `3`。 |
| R3 | `47497642851` / `145604258708` | `2733592fac4b2785a6b04fe5f10a5b9cf7cba9fb` | run 与 job 均 `completed` / `failure` | 构建、部署及已知窗口对照成功；两臂仍 child exit `3`、严格主窗 `absent`，启动诊断码为 `selftest-output`。 |
| R4 | `47499277726` / `145609397407` | `185323ea83d086c146f93d2fdc2a281ad77cfd07` | run 与 job 均 `completed` / `success` | 正常 GUI 入口校验通过；严格 Qt 主窗 true 臂最终 `hidden`、false 臂最终 `visible`；CI 绿色仅表示完整采样。 |

R0 与 R1 均未到实际 Win32 A/B 采样；R2 首次留下真实两臂采样。R2 的严格主窗首末状态均为 `absent`，同时两臂 child exit `3`；这不是 `windowsHide` 导致窗口被隐藏的因果证明，也不是原始安装包已被修复的验收。R3 增加了实际可见的桌面对照和固定启动诊断，但 Qt 两臂结果仍为失败。R4 排除 selftest 入口后首次取得严格主窗 A/B 差异，证实本 runner 源码重建的 Qt 主窗可见性受 `windowsHide` 影响；产品启动链由主线程另查，原始安装包仍未验收。

## R0 — 首 checkout 的 unmapped gitlink 失败

来源：[jobs 快照](r0-jobs.json)、[失败步骤日志](r0-log-failed.log)。job 时间为 **2026-12-05 14:49:41–14:49:58 Asia/Shanghai**（快照 `06:49:41Z–06:49:58Z`）。本地这组证据没有单独的 run metadata 文件；run/job 归属与完整 SHA 直接见 jobs 第 5–19 行。

### 实际步骤与错误

- `Set up job` 成功。
- `Checkout probe and source lock` 失败。日志第 58–63 行显示目标 ref 已 checkout 并打印正确 SHA；失败发生在随后 `Removing auth` 的 `git submodule foreach --recursive ...`，并非目标源码从未取到。
- 日志第 67–68 行：

```text
fatal: No url found for submodule path '.research/deepseek-harness' in .gitmodules
The process 'C:\Program Files\Git\bin\git.exe' failed with exit code 128
```

- `Initialize safe failure evidence`、`Set up Node`、`Check probe syntax and behavior` 全部 `skipped`。
- 锁定 Qt 来源读取/checkout/核对、Qt SDK、MSVC、构建、部署和 `Run actual PowerShell and Win32 A/B sampling` 全部 `skipped`。
- `Upload safe evidence only` 失败；日志第 88–89 行明确 `No files were found` 和 `No artifacts will be uploaded`。此时初始化尚未执行，`summary.json` / `acceptance.log` 不存在，**该上传步骤没有产出 safe artifact**。不把文件缺失补写为一个虚构的 `arms=0` 原生结果。

### 本轮能证明的范围与下一步

R0 只定位到 CI checkout 基础设施失败，没有 Node 自检、Qt 可构建/可启动、PowerShell 枚举器或窗口行为结果。主线程随后把 safe 初始化提前，并将首 checkout 改为公开仓库精确 SHA 的手工非递归 fetch/checkout；[R1 准备静态审查](static-review.md#7-r1-补充r0-checkout-失败及公开仓库手工拉取修复)保存该改动的限定结论。下一轮实际是否越过此错误，由下面 R1 结果回答。

## R1 — 首 checkout 通过，Windows fixture preload 失败

来源：[run 快照](r1-run-initial.json)、[jobs 快照](r1-jobs-initial.json)、[失败步骤日志](r1-log-failed.log)、[safe summary](r1-safe/summary.json)、[safe acceptance log](r1-safe/acceptance.log)。job 时间为 **2026-12-05 14:59:11–14:59:39 Asia/Shanghai**（`06:59:11Z–06:59:39Z`）；run 创建于 `14:59:08 Asia/Shanghai`，事件为 `push`。Node 日志实际为 `v22.19.0`。

### 已成功、失败和未执行的边界

| 阶段 | 实际状态 | 证据与含义 |
| --- | --- | --- |
| safe 初始化、首 checkout、Node 设置 | 全部 `success` | jobs 第 31–52 行；本次已越过 R0 checkout 阻塞。 |
| 五个 `node --check` 和内置 `--self-check` | 通过后进入 TAP | 日志第 3–23 行含逐项退出码检查及 `self-check: all checks passed`；没有语法失败。 |
| 三文件自检 TAP | **55 total / 47 pass / 6 fail / 2 skip / 0 cancelled / 0 todo** | 日志第 466–480 行；耗时 `2589.4992 ms`，`probe-tests-failed`，步骤 exit `1`。这是自检失败，不是 Qt 窗口 bug。 |
| 锁定 Qt 来源、Qt SDK/MSVC、构建、部署、实际 Win32 A/B 采样 | 全部 `skipped` | jobs 第 63–124 行；本轮没有 native exe、源码构建结果或真实窗口观察。 |
| safe 上传 | `success` | jobs 第 127–132 行；主线程保存了上方两个 safe 文件，本代理读回其内容。未另行查询 artifact listing/ID 或重算下载归档摘要。 |

### 六项失败的直接证据

| TAP 项 | 实际失败 | 定位与解释 |
| --- | --- | --- |
| 4–8：五个 review fixture 用例 | 读取未产生的 `record.json` 报 `ENOENT` | 日志第 44–141 行；共同经过 [review 自检](../t188-evidence/first-window-ab.review.selfcheck.mjs) 的 `runWithEnumerator`。日志在读文件处抛出，未逐项展示对应子进程 stderr。 |
| 54：`CLI captures private raw streams, publishes safe data, and rejects stale records` | `ERR_UNSUPPORTED_ESM_URL_SCHEME`；实际 exit `1`、期望 `0` | 日志第 414–456 行明确显示 Windows `--import` 裸路径被识别为 `c:` scheme。 |

第 54 项原始关键错误为：

```text
Error [ERR_UNSUPPORTED_ESM_URL_SCHEME]: Only URLs with a scheme in: file, data, and node are supported by the default ESM loader. On Windows, absolute paths must be valid file:// URLs. Received protocol 'c:'
```

两个 fixture 调用点原先均把裸路径交给 `--import`，因此该错误和相同调用方式支持最小文件 URL 修复。对前五项，“同一 preload 问题导致没写 record”仍是根据共同源码路径的定位，不能改写成每项日志都直接报了相同 ESM 错误；完整恢复情况必须由下一轮 Windows 结果确认。

### 两项实际 skip

| TAP 项 | 准确名称 | 现有条件 |
| --- | --- | --- |
| 40 | `the enumerator is called with an explicit depth and reports the walk bound` | [原自检](../t188-evidence/first-window-ab.selfcheck.mjs) 第 405–437 行为 `skip: process.platform === 'win32'`；使用 `#!/bin/sh` / `chmod` 的假枚举器。日志第 329–334 行为 `# SKIP`。 |
| 55 | `native CLI refuses non-Windows locally and still writes safe failure artifacts` | [native 自检](../t188-evidence/windows-native-acceptance.selfcheck.mjs) 第 225–240 行同为 `skip: process.platform === 'win32'`，验证非 Windows 拒绝。日志第 460–465 行为 `# SKIP`。 |

它们是已有平台条件，不是本次 URL 修复新增；本轮应保留 skip 计数，不宣称全部 55 项通过，也不视为真实 Win32 测试已经覆盖。

### safe artifact 的实际内容

[summary](r1-safe/summary.json) 为 `schemaVersion=1`、`evidenceKind=source-rebuild`、`acceptance=failed`、`reason=native-stage-not-completed`、`arms=[]`；[acceptance log](r1-safe/acceptance.log) 也为 `acceptance=failed`、相同 reason、`arms=0`。

这是工作流前置初始化留下的失败证据，表示原生阶段没有完成，**不是观察到两个 absent 窗口，也不是原生 helper 已对 Qt 作出了失败判定**。没有 exe SHA、每臂样本、绘制或用户桌面结果。

### 本轮后的最小修复及未完成事项

主线程只在 [review 自检](../t188-evidence/first-window-ab.review.selfcheck.mjs) 和 [native 自检](../t188-evidence/windows-native-acceptance.selfcheck.mjs) 中各增加 `pathToFileURL` 导入，并将唯一对应 `--import` 参数改为 `pathToFileURL(fixture).href`。本代理以真实 R1 SHA 为基准读取实际 diff，确认没有改变断言、预期退出码、skip、fixture 数据或生产 probe/helper；[复核细节](static-review.md#8-r1-实际-windows-反馈与-fixture-url-修复复核)已经追加。

该修复在本记录创建时只有本代理的静态复核结论，不在这里虚构下一轮的提交 SHA、run/job 或测试通过。Qt 锁定来源 `lbn2011/dsh-qt-app@1991826503f066ed26ab514bb6464ac24e090f0b` 仍是计划输入，两轮都未执行其 checkout/构建，不能写成已验证的 Windows payload。

## R2 — 构建与部署成功，真实原生两臂均 child exit 3

本节于 2026-12-05 追加，更新此前没有 native 执行结果的状态。来源：[run 最终快照](r2-run-final.json)、[jobs 最终快照](r2-jobs-final.json)、[artifact 列表](r2-artifacts.json)、[失败步骤日志](r2-log-failed.log)、[safe summary](r2-safe/summary.json)、[safe acceptance log](r2-safe/acceptance.log)。本代理逐一读回这些本地文件；没有重复联网、执行测试/构建或改代码。

run `47492508755`、job `145588217739`、EAC SHA `5c532967e7764592c21bc7c274026df0107fcb71`、attempt `1`，run/job 均 `completed/failure`。job 实际时间为 **2026-12-05 15:08:32–15:10:56 Asia/Shanghai**（`07:08:32Z–07:10:56Z`），run 由 push 于 `15:08:29 Asia/Shanghai` 创建。失败的原生采样步骤为 `15:10:31–15:10:52 Asia/Shanghai`。

### 实际越过的阶段

[jobs](r2-jobs-final.json) 第 31–132 行明确给出：

| 阶段 | 实际状态 | 结论范围 |
| --- | --- | --- |
| safe 初始化、EAC checkout、Node 设置 | `success` | 前置基础设施已通过。 |
| `Check probe syntax and behavior` | `success` | 初次记录时只有失败步骤日志，该日志不含本步骤的 TAP 汇总，故当时未录入计数。现补读同轮[完整 job 日志](r2-full-job.log)第 457–465 行，确认 **55 total / 53 pass / 0 fail / 2 skip / 0 cancelled / 0 todo**，耗时 `6446.3764 ms`。两项 skip 仍保留，不写成 55/55。 |
| 锁定 Qt 来源读取、精确源码 checkout、SHA 核对 | `success` | 已执行锁定来源，不再只是 R0/R1 的计划输入。 |
| 固定 Qt SDK、MSVC x64、native Qt host 构建 | `success` | 本 runner 的源码构建阶段通过。 |
| `Deploy Qt and QML runtime for this runner` | `success` | 部署步骤成功，不代表进程随后成功启动或 QML 加载成功。 |
| `Run actual PowerShell and Win32 A/B sampling` | `failure` | 已实际执行，日志为 `native-acceptance=failed; reason=child-failed`；工作流包装步骤 exit `1`。 |
| `Upload safe evidence only` | `success` | 已产出下述真实 safe artifact。 |

[safe summary](r2-safe/summary.json) 第 2–11 行记录 `evidenceKind=source-rebuild`、Qt `6.7.3`、Node `22.19.0`、源 SHA `1991826503f066ed26ab514bb6464ac24e090f0b`、EAC SHA 与本轮一致。本次 runner 重建的 exe SHA-256 为：

```text
4b0d5bab1fcf854712f5645b61d01d50f2003680db1cc14ba36ec1955d4b63a0
```

[失败步骤日志](r2-log-failed.log) 第 11–12 行记录 `QT_QPA_PLATFORM=windows`、`QT_QUICK_BACKEND=software`；第 68–69 行给出同一对 source/EAC SHA。该证据属于这一 runner、这一源码重建 exe，不等同于此前锁定或用户受影响的原始安装包。

### 真实两臂观测及三层退出状态

[safe summary](r2-safe/summary.json) 第 12–52 行的值如下；保留字段含义，不从精简摘要补造逐样本轨迹：

| 字段 | `windowsHide:true` | `windowsHide:false` |
| --- | --- | --- |
| child `exitCode` | `3` | `3` |
| `killedAfterObservation` | `false` | `false` |
| `enumeratorAvailable` | `true` | `true` |
| `samplesTaken` | `10` | `13` |
| `samplesTruncated` / `treeTruncated` | `false` / `false` | `false` / `false` |
| `enumeratorDepth` | `6` | `6` |
| `windowCount`（摘要值） | `85` | `85` |
| `maxClassCounts.qtMain` / `.qtAux` | `0` / `1` | `0` / `1` |
| `maxClassCounts.console` / `.unclassified` | `1` / `83` | `1` / `83` |
| `firstQtMainMs` | `null` | `null` |
| `mainWindowFirstState` / `mainWindowLastState` | `absent` / `absent` | `absent` / `absent` |

三层结果需要分别保留：

1. probe 进程的 `probeExitCode=0`，见 summary 第 11 行及 [acceptance log](r2-safe/acceptance.log) 第 4 行；这不代表 Qt 子进程或整个 acceptance 成功。
2. 两个 Qt child 的记录均为 exit `3`，且 `killedAfterObservation=false`。不能把它写成由 probe 观察超时后强杀，也没有证据将该 exit 直接归因为特定 QML、插件或 DLL 错误。
3. acceptance 最终为 `failed` / `child-failed`、`arms=2`，随后工作流抛出 `native-acceptance-failed` 并 exit `1`，见 [日志](r2-log-failed.log) 第 71–77 行。

这轮可以确认：实际枚举器可用，记录未声明采样或进程树截断，在两臂采样记录里没有严格匹配的 Qt 主窗，child 均以 `3` 退出。它与“只因 `windowsHide:true` 而隐藏，false 可显示”这一简单假设不一致，不能据此证明 `windowsHide` 的因果。`qtAux` 最大计数 `1` 只是一项分类计数，不能替代 HWND、class/owner 原始身份或主窗成功创建的证明。绘制、响应性、同桌面阳性对照和原始用户桌面症状仍无本轮验收结论。

### artifact 身份及缺少的诊断

[artifact 列表](r2-artifacts.json) 确认总数 `1`，artifact ID `15921157552`、名称 `windows-native-probe-47492508755-1`、`835` bytes、`expired=false`，归属本轮 run/SHA。API 声明的 digest 为：

```text
sha256:f766d9a5d6033dd5b0f19656d66d1f478ff56a5e5788761287b42f22f75db30c
```

该 digest 是保存的 API 字段，本代理未重算 ZIP 校验值。API 创建时间为 `2026-12-05T07:10:53Z`，到期时间为 `2026-12-08T07:10:53Z`（Asia/Shanghai 分别 `2026-12-05 15:10:53`、`2026-12-08 15:10:53`）。下载后的两份 safe 文件已经读回，均为本节实际采样失败结果，区别于 R1 的初始化 `arms=0` 摘要。

当前 safe 摘要没有 Qt child 启动 stderr、QML 错误原因或 exit `3` 的具体触发位置；失败步骤日志也只暴露 acceptance 的安全状态，没有上传 child 原始流。下一步由主线程读取锁定源码的 exit `3` 路径，并准备仅输出固定 allowlist 诊断的最小补充；在实际新轮结果到达前，这仍是诊断计划，不是已证实根因或已完成修复。本轮记录不要求上传原始 stdout/stderr，也不将 windowCount 或 Qt 辅助窗计数当作可见主窗、绘制或完整产品验收。

## R3 — 桌面对照可见，两臂仍 exit 3，新增固定诊断码

本节于 2026-12-05 追加。实际读回：[run 最终快照](r3-run-final.json)、[jobs 最终快照](r3-jobs-final.json)、[artifact 列表](r3-artifacts.json)、[完整 job 日志](r3-full-job.log)第 465–509 行、[safe summary](r3-safe/summary.json)、[safe acceptance log](r3-safe/acceptance.log)。run/jobs 为单行 JSON，read 输出在长行处截断，随后以只读 JSON 投影取得步骤状态与时间；没有重新联网或执行测试、构建。

run `47497642851`、job `145604258708`、EAC SHA `2733592fac4b2785a6b04fe5f10a5b9cf7cba9fb`、attempt `1`，run/job 均为 `completed/failure`。run 由 push 于 **2026-12-05 16:09:31 Asia/Shanghai** 创建；job 为 `16:09:34–16:12:24 Asia/Shanghai`（`08:09:34Z–08:12:24Z`）。桌面对照步骤为 `16:11:54–16:11:58`，实际 A/B 步骤为 `16:11:58–16:12:19`，均为当天 Asia/Shanghai 时间。

### 实际阶段与 Windows 自检计数

| 阶段 | 实际状态 | 证据范围 |
| --- | --- | --- |
| safe 初始化、EAC checkout、Node 设置 | `success` | jobs 对应步骤均成功。 |
| `Check probe syntax and behavior` | `success` | 完整日志第 481–489 行为 **59 total / 57 pass / 0 fail / 2 skip / 0 cancelled / 0 todo**，耗时 `7063.057 ms`。这不是此前 Linux 本地 59/59；第 476 行明确保留非 Windows 拒绝用例的 SKIP。 |
| 锁定来源读取、精确 checkout 和 SHA 核对 | `success` | 源 SHA 仍为 `1991826503f066ed26ab514bb6464ac24e090f0b`。 |
| Qt SDK、MSVC x64、Qt host 构建、Qt/QML 部署 | `success` | 本 runner 的源码构建与部署通过，未据此宣布 Qt 主窗成功。 |
| `Observe a known window on this desktop` | `success` | acceptance.log 第 6 行留下下述真实固定投影。 |
| `Run actual PowerShell and Win32 A/B sampling` | `failure` | 实际两臂记录已生成，acceptance 为 `failed/child-failed`。 |
| `Upload safe evidence only` | `success` | API 快照列出一个真实 artifact，身份见下文。 |

summary 记录 `evidenceKind=source-rebuild`、Qt `6.7.3`、Node `22.19.0`、上述 source/EAC SHA。本轮 exe SHA-256 为：

```text
d1e0c8329ca74d9ee5975de01a603adebca32357c66173074d198618e13baf81
```

### 两臂窗口观测与启动诊断投影

| safe summary 字段 | `windowsHide:true` | `windowsHide:false` |
| --- | --- | --- |
| child `exitCode` / `killedAfterObservation` | `3` / `false` | `3` / `false` |
| `observationElapsedMs` | `10227` | `10057` |
| `enumeratorAvailable` / `enumeratorDepth` | `true` / `6` | `true` / `6` |
| `samplesTaken` | `12` | `12` |
| `samplesTruncated` / `treeTruncated` | `false` / `false` | `false` / `false` |
| `windowCount`（摘要值） | `81` | `81` |
| `maxClassCounts.qtMain` / `.qtAux` | `0` / `1` | `0` / `1` |
| `maxClassCounts.console` / `.unclassified` | `1` / `79` | `1` / `79` |
| `firstQtMainMs` | `null` | `null` |
| `mainWindowFirstState` / `mainWindowLastState` | `absent` / `absent` | `absent` / `absent` |
| `startupDiagnostics.captured` / `.bytes` | `true` / `91` | `true` / `91` |
| `startupDiagnostics.truncated` / `.projectionTruncated` | `false` / `false` | `false` / `false` |
| `startupDiagnostics.codes` | `["selftest-output"]` | `["selftest-output"]` |
| `startupDiagnostics.qmlLocations` / `.missingQtModules` | `[]` / `[]` | `[]` / `[]` |

`observationElapsedMs` 包含观测与收尾，不是精确 child 寿命。`bytes` 和两个 truncation 字段是 safe 启动诊断所保存的值，不补造原始 stderr 文本或更早阶段未保留的内容。`selftest-output` 是本轮固定分类码；它给出进一步核查线索，**不在这里升级为 selftest 分支为何触发、exit 3 或原始窗口不显示的已证实根因**。空 QML 位置和缺失模块数组也不证明完整产品没有这些问题。

三层状态分别为：probe `probeExitCode=0`；两个 child 均 exit `3` 且未被观察结束后强杀；acceptance `failed`、reason `child-failed`、`arms=2`，实际 A/B 步骤和整个 workflow 仍为 `failure`。probe 正常完成不等于 Qt 启动成功。

### 已知窗口对照、artifact 与源码重建边界

acceptance.log 第 6 行为 `kind=desktop-availability-control`、`state=visible`，六个字段 `userInteractive`、`interactiveWindowStation`、`defaultDesktop`、`windowCreated`、`exactWindowEnumerated`、`windowVisible` 全部为 `true`。它说明本轮同 job 桌面的已知窗口能被 API 观察为可见；**不能替代 Qt 严格主窗、绘制、响应性、真实用户屏幕或安装包验收**，也不是 windowsHide 的因果对照。

artifact API 保存快照为：ID `15923740403`、名称 `windows-native-probe-47497642851-1`、`1076` bytes、`expired=false`，关联本轮 run/SHA；创建于 `2026-12-05T08:12:20Z`、到期 `2026-12-08T08:12:19Z`（Asia/Shanghai 分别为 `2026-12-05 16:12:20`、`2026-12-08 16:12:19`）。API 声明的 digest 为：

```text
sha256:f8f6ac81db7106d30817051f5ba5ae403c30ceba221337fed27d1d835d62a7a6
```

该 digest 未由本代理重算 ZIP。下载后的 summary.json 与 acceptance.log 已实际读回；没有读取或发布 child 原始流。本轮仍只验证这一 runner 的源码重建 exe，不能移作原始候选 ZIP、安装后的产品或受影响用户 Windows 桌面的结果。两臂均缺少严格主窗且 exit 3，没有显示 windowsHide:false 恢复主窗；桌面对照可见和新增诊断码都不改变这一失败事实，也不构成已修复结论。

## R4 — 正常 GUI 入口下 true 最后 hidden、false 最后 visible

本节于 2026-12-05 追加。实际读回：[run 最终快照](r4-run-final.json)、[jobs 最终快照](r4-jobs-final.json)、[artifact 列表](r4-artifacts.json)、[完整 job 日志](r4-full-job.log)、[safe summary](r4-safe/summary.json)、[safe acceptance log](r4-safe/acceptance.log)。长行 JSON 的时间与步骤另以只读解析核对；本代理未新增本机测试、构建、联网请求、commit 或 push，仅更新指定两份报告。

run `47499277726`、job `145609397407`、attempt `1`，EAC 完整 SHA 为 `185323ea83d086c146f93d2fdc2a281ad77cfd07`。run 由 push 于 **2026-12-05 16:28:28 Asia/Shanghai** 创建；job 为 `16:28:31–16:31:10`（`08:28:31Z–08:31:10Z`）。run/job 均为 `completed/success`，所有保存的 job 步骤均 `success`。这表示基础设施与完整采样门禁通过，**不等于产品首窗通过**。

### 精确输入、命令与资源限制

本轮仍为 `evidenceKind=source-rebuild`：锁定 Qt 仓库 `lbn2011/dsh-qt-app`、源码 SHA `1991826503f066ed26ab514bb6464ac24e090f0b`，Qt `6.7.3`、Node `22.19.0`、`windows-2022` runner，VS2022 x64 Release、WebEngine 关闭；环境为 `QT_QPA_PLATFORM=windows`、`QT_QUICK_BACKEND=software`。本轮 exe SHA-256 为：

```text
84ebdb094fc84b1bdb3992b9ca6d053093ca18e040fe3ade51bed6f6a502f4e6
```

[工作流](../../.github/workflows/windows-native-probe.yml)第 25、78、134、142、221 行设置 job `45 min`、tests `5 min`、build `20 min`、probe `3 min`，编译 `--parallel 2`；桌面对照另有 `1 min` 步骤上限。这些是时间与编译并行度限制，**不是内存硬限额**，不能沿用 Linux 本地资源硬限额的结论。完整日志第 103–125、901–909、1773–1794 行记录实际执行的核心命令（以下 `$source/$build/$exe/$raw/$safe` 均为工作流 runner 路径变量）：

```powershell
# 五个 --check 输入见日志第 105–110 行：probe、两份 probe selfcheck、native helper 及其 selfcheck。
foreach ($file in $files) { node --check $file }
node reports/t188-evidence/first-window-ab.mjs --self-check
node --test --test-concurrency=1 reports/t188-evidence/first-window-ab.selfcheck.mjs reports/t188-evidence/first-window-ab.review.selfcheck.mjs reports/t188-evidence/windows-native-acceptance.selfcheck.mjs
node reports/t188-evidence/windows-native-acceptance.mjs pin --lock dsh-desktop/scripts/qt-artifacts.lock.json
cmake -S $source -B $build -G 'Visual Studio 17 2022' -A x64 "-DCMAKE_PREFIX_PATH=$env:QT_ROOT_DIR" -DDSH_QT_WEBENGINE=OFF
cmake --build $build --config Release --target dsh-qt-app --parallel 2
[Environment]::SetEnvironmentVariable('DSH_QT_HOST_SELFTEST', $null, 'Process')
node -e "console.log('legacy-selftest-key-present=' + Object.keys(process.env).some(key => key.toUpperCase() === 'DSH_QT_HOST_SELFTEST'))"
Remove-Item -LiteralPath Env:DSH_QT_HOST_SELFTEST -ErrorAction SilentlyContinue
node -e "const present = Object.keys(process.env).some(key => key.toUpperCase() === 'DSH_QT_HOST_SELFTEST'); console.log('normal-selftest-key-present=' + present); if (present) process.exitCode = 1"
node reports/t188-evidence/windows-native-acceptance.mjs run --exe $exe --raw-dir $raw --safe-dir $safe --source-commit $env:SOURCE_COMMIT --eac-commit $env:EAC_COMMIT
```

### 已执行的检查、入口与桌面对照

- 五个语法检查、probe 内置 self-check 与 TAP 步骤成功。完整日志第 481–489 行明确为 **59 total / 57 pass / 0 fail / 2 skip / 0 cancelled / 0 todo**，耗时 `6930.1189 ms`；不能写成 59/59。两项 skip 为已有平台用例。
- 锁定来源读取、精确 checkout/SHA 校验、Qt SDK/MSVC、构建与 Qt/QML 部署均成功。构建为 `16:29:59–16:30:36`，部署 `16:30:36–16:30:38`，均为当天 Asia/Shanghai 时间。
- 完整日志第 1857–1858 行实际输出 `legacy-selftest-key-present=true`、`normal-selftest-key-present=false`。本 runner 上旧清除后 Node 仍见键，provider 移除后大小写不敏感检查确认缺失；不从此扩展推断所有 PowerShell/.NET 版本的行为。safe log 第 6 行为 `entry-mode=normal; selftest-environment=absent`。本轮正常 GUI 入口校验已通过，不再沿用 R3 的 selftest 结果。
- 桌面对照步骤 `16:30:38–16:30:42` 成功；safe log 第 7 行为 `kind=desktop-availability-control`、`state=visible`，`userInteractive`、`interactiveWindowStation`、`defaultDesktop`、`windowCreated`、`exactWindowEnumerated`、`windowVisible` 六个 boolean 全部 `true`。这证明本 job 的已知窗口可被观察为可见，不替代 Qt 绘制、响应性或用户桌面验收。

### 真实两臂结果与退出码解释

实际 A/B 步骤为 `16:30:42–16:31:04 Asia/Shanghai`。以下逐字段来自 safe summary，未补造逐样本轨迹：

| safe summary 字段 | `windowsHide:true` | `windowsHide:false` |
| --- | --- | --- |
| child `exitCode` / `killedAfterObservation` | `1` / `true` | `1` / `true` |
| `observationElapsedMs` | `10343` | `10544` |
| `enumeratorAvailable` / `enumeratorDepth` | `true` / `6` | `true` / `6` |
| `samplesTaken` | `7` | `11` |
| `samplesTruncated` / `treeTruncated` | `false` / `false` | `false` / `false` |
| `windowCount`（摘要值） | `82` | `83` |
| `maxClassCounts.qtMain` / `.qtAux` | `1` / `1` | `1` / `2` |
| `maxClassCounts.console` / `.unclassified` | `1` / `79` | `1` / `79` |
| `firstQtMainMs` | `4953` | `1368` |
| `mainWindowFirstState` / `mainWindowLastState` | `absent` / `hidden` | `absent` / `visible` |
| `startupDiagnostics.captured` / `.bytes` | `true` / `0` | `true` / `0` |
| `startupDiagnostics.truncated` / `.projectionTruncated` | `false` / `false` | `false` / `false` |
| `startupDiagnostics.codes` / `.qmlLocations` / `.missingQtModules` | `[]` / `[]` / `[]` | `[]` / `[]` / `[]` |

两臂 child exit `1` 均伴随 `killedAfterObservation=true`，是观察结束后强杀的收尾结果，**不是自然崩溃**。`observationElapsedMs` 包含观察与收尾，不是精确 child 寿命；`firstQtMainMs` 是首个严格匹配样本的时间，也不等于精确创建时间。诊断捕获 0 bytes 不证明完整产品不存在启动问题。

probe `probeExitCode=0`；acceptance 为 `passed/complete-native-sampling`、`arms=2`，日志第 1859 行一致，工作流成功。其门禁只要求可用、完整且身份明确的原生采样，允许最终状态 hidden。因此本轮的产品解释必须保留：**true 最后 hidden、false 最后 visible，证实 `windowsHide` 影响本 runner 重建 Qt 主窗的可见性；CI 绿色不能当产品通过。** R4 没有产品代码修复或原始安装包验收。主线程随后报告已核实实际产品启动链也使用 `windowsHide:true`，源码最小修复在独立 Qt 工作树进行；该后续定位不改写本轮锁定输入，也不提前宣称修复验证通过。

### artifact 身份、失败与偏差

artifact API 快照列出一个 artifact：ID `15924361149`、名称 `windows-native-probe-47499277726-1`、`1130` bytes、`expired=false`，关联本 run/SHA；创建 `2026-12-05T08:31:05Z`、到期 `2026-12-08T08:31:04Z`（Asia/Shanghai 分别 `2026-12-05 16:31:05`、`2026-12-08 16:31:04`）。API 声明 digest：

```text
sha256:68b532399a1e9f2e271a9a2778210407062f20783fbf740d5fe91724290ee74a
```

本代理未重算 ZIP 摘要；safe 两文件已读回并重算本地文件 SHA-256（区别于上方 artifact ZIP digest）：

| 已下载的 safe 文件 | 本地 SHA-256 |
| --- | --- |
| [summary](r4-safe/summary.json) | `e454a85c4f5640246d0c5ce65a4c0f4d9d5fac501863d56e08cc2349c13e4710` |
| [acceptance log](r4-safe/acceptance.log) | `f8f0cc6a7c480e6c384c29d1ac54786e07bbc174b07b3a4929e19aa221ac48e2` |

主线程报告首次 `gh run view --log` 返回空，随后改用直接 job API `GET /repos/lbn2011/DSH-Desktop-EAC/actions/jobs/145609397407/logs` 获取完整日志；本地保存的完整日志实际为 **199943 bytes**，本代理只读核对大小并从中确认 TAP、入口 boolean 与实际 acceptance。首次空日志属于取证偏差，不能写成未执行、自检无结果或 job 失败。

本轮没有失败的 job 步骤；仍未满足“true 臂可见”的产品期望。证据仅覆盖这一 runner、这一源码重建 exe 的 Win32 可见性，未验证原始候选 ZIP、安装后的完整产品、绘制、交互与受影响用户桌面，不能写成原始安装包已修复。
