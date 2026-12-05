# t196 — Windows 原生首窗测试恢复

日期：2026-12-05（Asia/Shanghai）。状态：准备执行；尚无本轮 Windows 原生结论。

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

- 本地：独立子代理负责资源限额校验、现有定向检查及逐轮记录；执行记录见原任务中的 `reports/t196-first-window-resume-results.md`（完成后补齐引用和结果）。
- Windows：静态复核与发布范围检查通过后推送独立测试分支，与受限本地轮次并行。Windows 作业先执行相同探针自检，失败即停止后续构建；后续追加实际 commit、run URL、各步骤结果、失败原因及窗口状态，不预填通过。

未在本机执行 Qt 构建或依赖安装，未修改当前 GUI 服务。
