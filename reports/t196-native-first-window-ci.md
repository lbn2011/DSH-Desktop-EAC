# t196 — Windows 原生首窗测试恢复

日期：2026-12-05（Asia/Shanghai）。状态：R4 正常 GUI 采样、Qt launcher 源码修复及本地定向回归已完成；Windows 完整产品与原始安装包仍未验收。R2/R3 两臂无严格主窗、child exit `3` 属于 selftest 入口结果；R4 已验证该环境键缺失，严格 Qt 主窗在 `windowsHide:true` 下最终 `hidden`、false 下最终 `visible`，证实其影响本 runner 源码重建主窗。CI `success` / acceptance `passed` 仅表示完整采样。产品实际启动器已在独立 Qt 工作树改为 `windowsHide:false`，真实 launcher 的边界回归先红后绿、最终相关测试 12/12 与类型检查通过；这不构成修改后 Windows launcher 端到端或安装包验收，详见下方 T197 记录。

## 目标与操作范围

用户要求开始首窗测试，继续排查窗口不显示，并指定先使用自己的 EAC fork。经只读 GitHub CLI 核实，账号为 `lbn2011`，对应 fork 为 `lbn2011/DSH-Desktop-EAC`，parent/source 为 `Ebony-Vinyl/EAC-Desktop`，Actions 已启用。

测试分支为 `ci/first-window-native-20261205`，工作树独立于原 t194 任务；基线为 `06dff419c671a0826f94c87106fa0973c45db8ba`。原任务的四个修改和八个未跟踪文件按字节复制，原工作树与暂存区保持原状。复制清单与 SHA256 见 [overlay-provenance.json](t196-native-ci/overlay-provenance.json)；该清单记录触发器调整前的文件内容。

Git 远端新增 `eac-fork = https://github.com/lbn2011/DSH-Desktop-EAC.git`；既有远端保留。只推送这一个新测试分支，不改默认分支、不合并、不创建 release、不发布安装包。

## 与 t195 历史计划的差异

[t195 手动工作流计划](../docs/superpowers/plans/2026-12-04-windows-native-probe.md)及[设计](../docs/superpowers/specs/2026-12-04-windows-native-probe.md)保留当时的“未授权远端执行”边界。此次用户重新要求开始测试并明确指定个人 fork，因此新增本轮执行记录，不改写历史。

GitHub 的 `workflow_dispatch` 要求默认分支存在该工作流；fork 当前仅注册发行与安装包两个工作流。为了不改默认分支，首次启用使用以下窄范围触发：

- `push` 仅匹配 `ci/first-window-native-20261205`，且变更涉及本工作流、探针或锁文件。
- 原有 `workflow_dispatch` 声明保留。
- 作业另要求 `github.repository == 'lbn2011/DSH-Desktop-EAC'`。
- 仅在本测试分支移除历史 `t194-probe-review-results.md` 末尾多余空行，以通过新增文件的 `git diff --check`；原任务文件未改。复制清单仍记录调整前原字节。
- 当前发行工作流仅匹配 `release/**`；安装包工作流仅匹配 `beta`，均不匹配本测试分支。

锁文件未修改。Windows 使用锁定的 Qt 源码 `lbn2011/dsh-qt-app@1991826503f066ed26ab514bb6464ac24e090f0b`，Node 22.19.0、Qt 6.7.3、Windows 2022、VS2022 x64 Release、最多两个编译进程，WebEngine 关闭。

## 证据边界

本轮重建源码，不验证原始候选安装包。先完成探针自身检查，再进行实际 PowerShell/Win32 枚举；两个 arm 的变量仅为 `windowsHide`。基础设施门禁允许如实报告 visible、hidden、absent、uncertain、multiple，不能把 CI 成功直接解释为首窗恢复。

只有 allowlist 生成的 `summary.json` 和 `acceptance.log` 上传，保留三天。原始 stdout/stderr、窗口标题、路径、argv、环境与进程行留在 runner 临时目录，不上传。窗口绘制、真实用户 profile、完整产品启动和原候选安装包验收仍需另行证据。

## 独立静态复核

独立子代理只读复核了实际 t196 事件与作业差异，未发现触发范围的重大阻塞。复核同时确认：

- 锁定源码的 `native/main.cpp` 在无 `hello.ack` 时也会加载随包 QML，`qml/main.qml` 声明 `visible: true`；这项窄范围窗口采样不要求启动完整 Node 后端或安装 Markdown addon。
- 当前 summary 只保留安全投影，`acceptance: passed` 可以同时伴随 hidden、absent 或 uncertain；必须查看 per-arm 状态。
- 首轮没有同 job 的已知可见窗口阳性对照，也没有 station/session/desktop 事实。因此两组均 absent/uncertain 时，先增加同一桌面的 WinForms 对照和安全环境事实，再判断是否为应用缺陷。
- 现有 Qt 项目 t191 WinForms 控制脚本可作为后续材料来源；不能复用其中较宽松的 Qt 窗口选择器来替代 t194 的严格 PID/class/owner 匹配。
- 两组均 visible 只能说明该源码重建在该 runner 未复现；不能证明原安装包问题解决。

GitHub 触发规则参考：[工作流事件](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)和[工作流机制](https://docs.github.com/en/actions/concepts/workflows-and-actions/workflows)。

## 本轮测试与结果

- 原任务本地复测：独立子代理完成资源硬限额校验，7/7 命令退出 0、55/55 测试通过；[正式记录及证据](<../../t194-probe-pid-r4/reports/t196-first-window-resume-results.md>)保留首次权限拒绝与成功重试的边界。这是 Linux/Node 26.13.1 自检，不能替代 Windows/Node 22 或原生窗口证据。
- 新分支本地 R2：fixture URL 修正后，[正式记录](<t196-local-r2-results.md>)及唯一轮次证据确认七命令退出 0、55 tests / 55 pass / 0 fail / 0 skip，实际硬资源限额先于 Node 校验，源文件和工作区保护检查通过。代理仅在成功落盘后的报告收尾中断，恢复后补录，没有重复跑同字节测试。
- [Windows 逐轮记录](<t196-native-ci/windows-rounds.md>)由独立复核代理根据真实 run/job JSON、日志和安全 artifact 维护。R0 `bbbe29a5ff4e84c21f3be1e07f40ee72ec0be35c` 在 Git 子模块映射清理时失败；R1 `3b852469f1dfbb698f30df26034db2e6b6d2923b` 修复检出后，在 fixture 的 Windows `--import` 路径上失败，两轮均未运行 Qt 首窗采样。
- Windows R2 `5c532967e7764592c21bc7c274026df0107fcb71` 仅将两个自检 fixture 的 `--import` 参数转换为 `file:` URL。[实际 run](https://github.com/lbn2011/DSH-Desktop-EAC/actions/runs/47492508755) 已完成：Windows 自检为 55 tests / 53 pass / 0 fail / 2 个既有平台 skip（[完整 job 日志](<t196-native-ci/r2-full-job.log>)）；精确锁定 Qt 源构建和部署成功。实际采样两臂完整枚举、无截断，均无严格匹配的主窗、child exit `3` 且未被强杀。probe exit `0`、acceptance `child-failed`、workflow exit `1` 分开记录；[safe 摘要](<t196-native-ci/r2-safe/summary.json>)保留原字段。
- 本地 R3 的[独立复核及受限验证](<t196-local-r3-results.md>)确认七命令 exit 0、59/59、15 项资源证明及九项工作区保护通过。新增四个边界测试覆盖诊断隐私、输入与位置上限、已有失败门禁，修复第 17 个位置的截断标志后才执行。此记录不覆盖后来新增的 PowerShell 桌面对照。
- Windows R3 `2733592fac4b2785a6b04fe5f10a5b9cf7cba9fb` 的[实际 run](https://github.com/lbn2011/DSH-Desktop-EAC/actions/runs/47497642851)已完成：59 tests / 57 pass / 0 fail / 2 个既有平台 skip，构建部署成功；[安全日志](<t196-native-ci/r3-safe/acceptance.log>)中的桌面对照 `visible`，六个事实 bool 均 true。两臂仍为 child exit `3`、无严格主窗，[安全摘要](<t196-native-ci/r3-safe/summary.json>)各捕获 91 bytes stderr、无截断、固定 code `selftest-output`、无公开 QML 位置或缺失 module；`observationElapsedMs` 为 10227/10057，仅是观察与清理总耗时。逐轮证据和退出码层次见[Windows 记录](<t196-native-ci/windows-rounds.md>)。
- R3 后核查锁定源码：[`selfTest` 的选择](<../../../dsh-qt-app/t132-repair/native/main.cpp>)基于 `qEnvironmentVariableIsSet("DSH_QT_HOST_SELFTEST")`，空值存在也会启用；该分支记录 `[selftest]`、设 10 秒 exit `3`，并在 QML engine 创建前返回 event loop。探针的 spawn 环境仅克隆父环境，没有主动注入该变量。因此 R3 不能当作正常 GUI 的首窗结果。R4 随后以 fixed boolean 实测确认本 runner 的旧清除后键仍存在、provider 移除后键缺失，结果见下文；不据此泛化其他 PowerShell/.NET 版本的行为。
- Windows R4 `185323ea83d086c146f93d2fdc2a281ad77cfd07` 的[实际 run](https://github.com/lbn2011/DSH-Desktop-EAC/actions/runs/47499277726)与 job `145609397407` 均 `completed/success`。Qt 来源仍为 `1991826503f066ed26ab514bb6464ac24e090f0b`，Qt `6.7.3`、Node `22.19.0`、Windows 2022/VS2022 x64 Release；本轮重建 exe SHA-256 为 `84ebdb094fc84b1bdb3992b9ca6d053093ca18e040fe3ade51bed6f6a502f4e6`。[完整 job 日志](<t196-native-ci/r4-full-job.log>)证实 59 tests / 57 pass / 0 fail / 2 个既有平台 skip；固定输出 `legacy-selftest-key-present=true`、provider 移除后 `normal-selftest-key-present=false`。[安全日志](<t196-native-ci/r4-safe/acceptance.log>)确认 `entry-mode=normal; selftest-environment=absent`，桌面对照 visible、六个 boolean 均 true。
- R4 [安全摘要](<t196-native-ci/r4-safe/summary.json>)记录两臂严格主窗首状态均 absent，true 最后 **hidden**、false 最后 **visible**，`firstQtMainMs=4953/1368`，samples `7/11`，枚举可用且无采样或进程树截断。两臂 child exit `1` 均为观察完成后强杀（`killedAfterObservation=true`），不能写成自然崩溃；`observationElapsedMs=10343/10544` 是观察与收尾总耗时，非精确寿命。probe exit `0`、acceptance `passed/complete-native-sampling` 仅表示完整采样，**CI 绿色不能当产品通过**。本轮证实 `windowsHide` 影响本 runner 重建 Qt 主窗；主线程另查产品启动链并在独立 Qt 工作树进行修复，本报告不提前宣布修复通过或原始安装包已修复。
- R4 资源限制为 Windows build `--parallel 2`、job `45 min`、build `20 min`、tests `5 min`、probe `3 min`，是并行度与时间限制，**不是内存硬限额**。取证偏差：主线程首次 `gh run view --log` 返回空，改直接 job logs API 后取得 **199943 bytes** 的完整日志；不能据初次空输出判为测试未执行。[Windows 逐轮记录](<t196-native-ci/windows-rounds.md#r4--正常-gui-入口下-true-最后-hiddenfalse-最后-visible>)保存实际命令、run/jobs/artifact 路径、精确输入、逐字段结果与 artifact 身份。
- [独立静态复核](<t196-native-ci/static-review.md>)记录事件隔离、精确检出、安全诊断及桌面对照的 R3-S1/R3-C1 修复边界。桌面对照证明 runner 能枚举一个已知可见窗口，不证明 Qt 绘制、`windowsHide` 因果或原始安装包恢复。

- 后续 T197 已完成独立 Qt 工作树的[launcher 源码修复与验收记录](<https://github.com/lbn2011/dsh-qt-app/blob/2229c95/reports/t197-first-window-launcher-results.md>)：真实 `launchQtHost` 改为 `windowsHide:false`，仅此生产选项和解释注释；边界回归先红后绿，最终相关 host 测试 12/12、`tsc -p tsconfig.test.json` exit 0，Lead 已读回原始日志、源码差异和哈希。各负载串行并验证 CPU 50%、MemoryMax 384 MiB、swap 0、TasksMax 64、RuntimeMax 90 s；本地 Node 26.13.1/Linux。未 commit/push，未更新分发锁；修改后的真实 launcher 尚未经 Windows 原生完整产品或安装包验收。此后续进展不改写上方 R4 的锁定输入和结果。

未在本机执行 Qt 构建或依赖安装，未修改当前 GUI 服务。
