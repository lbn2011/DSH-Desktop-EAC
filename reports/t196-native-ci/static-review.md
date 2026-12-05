# t196 — Windows 首窗 CI 定向静态审查

日期：2026-12-05（Asia/Shanghai）。审查类型：只读源码与工作流检查；本文件是审查结束后按主线程要求新增的记录。

**结论：在实际检查的 t196 push/job 差异中，未发现触发隔离方面的 blocker。允许开始一次受限原生采样，不代表首窗问题已经复现、定位或修复。当前作业缺少同一桌面的阳性 GUI 对照，不能仅凭窗口 absent/uncertain 将原因归为应用故障。**

## 1. 审查范围与操作边界

本次审查没有运行测试、PowerShell、Qt 构建、安装或原生 GUI；没有执行 commit、stage、push、dispatch、分支切换、Git 配置修改或服务修改。没有访问 `.agent-teams`。测试及逐轮测试记录由另一代理负责。

本文件创建前，使用 `glob` 对指定目录中的 `static-review.md` 做精确文件名查询，结果为 `No files found`；只新建本文件，不修改既有文件。本文件创建后将读回核对。

主线程于本记录创建前告知：执行分支已提交为 `bbbe29a5ff4e84c21f3be1e07f40ee72ec0be35c`，正在向个人 fork 显式 refspec 推送。本审查没有独立验证该远端操作或其运行结果；以下结论依据实际读到的准备树内容，不把主线程的操作进度当作 Windows 验收结果。

### 实际读取的主要对象

| 对象 | 实际检查范围 |
| --- | --- |
| [t196 工作流](../../.github/workflows/windows-native-probe.yml) | 1–170 行：触发器、仓库条件、权限、构建、部署、采样与上传。 |
| [t196 操作记录](../t196-native-first-window-ci.md) | 1–37 行：独立分支、授权说明、历史计划差异与证据边界。 |
| [复制来源清单](overlay-provenance.json) | 1–54 行：原 t194 的 12 个覆盖文件及其来源 SHA256；这是主线程生成的清单，本代理未独立重算其中全部哈希。 |
| [原 t194 工作流](</data/EAC-Desktop/.worktrees/eac/t194-probe-pid-r4/.github/workflows/windows-native-probe.yml>) | 1–161 行，与 t196 事件/job 差异对照。 |
| [原 t194 acceptance helper](</data/EAC-Desktop/.worktrees/eac/t194-probe-pid-r4/reports/t188-evidence/windows-native-acceptance.mjs>) | 1–176 行：来源 pin、记录完整性、固定失败原因、safe 投影及调用参数。 |
| [原 t194 A/B probe](</data/EAC-Desktop/.worktrees/eac/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.mjs>) | 定向全文搜索；读取 188–771、860–997 行：身份、分类、枚举、采样、退出和 CLI。未作整个文件的逐行审计。 |
| [原 t194 Win32 枚举器](</data/EAC-Desktop/.worktrees/eac/t194-probe-pid-r4/reports/t188-evidence/enum-top-level-windows.ps1>) | 1–231 行：P/Invoke、全桌面窗口快照、PID 树、schema 3；仅源码检查。 |
| [原 t195 设计](</data/EAC-Desktop/.worktrees/eac/t194-probe-pid-r4/docs/superpowers/specs/2026-12-04-windows-native-probe.md>) | 1–27 行：固定源码重建、历史 manual-only 与原生证据边界。 |
| [锁文件](../../dsh-desktop/scripts/qt-artifacts.lock.json) | 审查时读的是原 t194 同路径文件 1–150 行，重点为 1–13 行来源身份；未对全部 artifact 项做新审计。 |
| [发行工作流](../../.github/workflows/release-6.1.0.yml)、[安装包工作流](../../.github/workflows/staged-runtime-artifact.yml) | 审查时读的是原 t194 同路径文件，分别 1–178、1–154 行；重点为事件分支过滤。 |
| [t191 GUI 工作流](</data/EAC-Desktop/.worktrees/dsh-qt-app/t191-win-control/.github/workflows/windows-gui-control.yml>)、[t191 记录](</data/EAC-Desktop/.worktrees/dsh-qt-app/t191-win-control/docs/test-records/t191-windows-gui-control.md>) | 分别 1–168、1–132 行。仓库内存在这些文件，不等于它们已发布到远端或已执行。 |
| [t191 env-facts](</data/EAC-Desktop/.worktrees/dsh-qt-app/t191-win-control/scripts/windows-gui-control/env-facts.ps1>)、[show-window](</data/EAC-Desktop/.worktrees/dsh-qt-app/t191-win-control/scripts/windows-gui-control/show-window.ps1>)、[win-gui-control](</data/EAC-Desktop/.worktrees/dsh-qt-app/t191-win-control/scripts/windows-gui-control/win-gui-control.mjs>) | 分别读取完整 66、73、431 行。t191 的 `enum-windows.ps1` 仅由工作流/调用点/记录定位，未读取其正文，不对其实现作通过结论。 |
| [锁定源码本地对应 checkout 的 CMake](</data/EAC-Desktop/.worktrees/dsh-qt-app/t132-repair/CMakeLists.txt>)、[native/main.cpp](</data/EAC-Desktop/.worktrees/dsh-qt-app/t132-repair/native/main.cpp>)、[qml/main.qml](</data/EAC-Desktop/.worktrees/dsh-qt-app/t132-repair/qml/main.qml>) | CMake 1–170 行；C++ 定向搜索并读取 1728–1819、1844–1886、1960–2014、2800–2831 行；QML 1–105 行。只确认狭义启动前置条件，不审查产品完整功能。 |

本次没有重新读取全部测试文件，因此不新增测试正确性或 Windows 可执行性通过结论。`GLOSSARY.md` 查询无命中。

## 2. t196 触发隔离结论

[t196 工作流](../../.github/workflows/windows-native-probe.yml)第 3–12 行保留 `workflow_dispatch`，新增 `push` 同时要求：

- 精确分支 `ci/first-window-native-20261205`；
- 变更涉及工作流自身、`reports/t188-evidence/**` 或锁文件三个路径范围之一。

第 23 行另要求 `github.repository == 'lbn2011/DSH-Desktop-EAC'`；第 14–15 行仍只有 `contents: read`。没有新增 release、tag、共享分支或默认分支写入步骤；并发组限定当前 ref，构建并发仍为两个。

已读[发行工作流](../../.github/workflows/release-6.1.0.yml)第 27–36 行只匹配 `release/**`；[安装包工作流](../../.github/workflows/staged-runtime-artifact.yml)第 3–7 行的 push 只匹配 `beta`。上述条件不匹配本次测试分支。因此在已检查的三个工作流定义范围内，没有发现推送该精确测试分支会连带启动发行/安装包流水线的 blocker。

这是静态定义检查，不是 GitHub YAML/表达式解析器验证或平台实际调度结果，也不涵盖 GitHub App、组织级规则、未检查的外部自动化。原 t191 远端分支不存在及 fork 权限/Actions 状态由主线程核实，本代理没有查询这些远端事实。

## 3. 当前原生采样能够证明什么

工作流第 80–99 行从锁中取得 `lbn2011/dsh-qt-app@1991826503f066ed26ab514bb6464ac24e090f0b` 并检查实际 checkout HEAD；第 101–145 行配置 Qt 6.7.3、VS2022 x64 Release、WebEngine OFF、并发 2，构建 native target，再部署 DLL、platform/QML runtime。第一次原生执行仍必须实际检验这些步骤。

acceptance helper 第 145–163 行要求 Windows，计算本次 exe 摘要，在新的 `run-*` 目录调用探针，设置每臂观察 8000 ms、采样间隔 250 ms、退出宽限 2000 ms，且要求枚举器可用。250 ms 是调用间隔，不是已证实的实际采样分辨率；每次 PowerShell 启动、C# 编译、CIM 查询和窗口响应探测都会占用时间。

探针第 248–297 行把 Qt 主窗限定为本次直接启动的 `child.pid`、精确 `Qt<digits>QWindowIcon` 类名和 `ownerHandle == 0`；隐藏窗口仍会进入快照。第 311–374 行区分：

- 唯一合格候选 `visible`：设置了可见位；
- 唯一合格候选 `hidden`：窗口存在但可见位为 false；
- `absent`：该快照中没有符合上述谓词的窗口；并不证明任何种类的原生窗口从未创建；
- `uncertain`：空窗口站快照、身份/owner 不能确定、候选多于一个，或在无候选时进程树达到界限。

在所读本地对应源码中，CMake 直接构建 C++/内嵌 QML；native/main.cpp 第 2801–2826 行在连接桥接后加载 QML。QML 第 34–44 行声明 `ApplicationWindow` 和 `visible: true`；桥接第 1970–1983 行在先前没有成功连接时不会安排断线退出。因此未发现“此狭义窗口表面探针必须先安装 Node 后端/addon 并回复 hello.ack”这一静态前置条件。此结论不等于验证了完整宿主链路，也不预测 Windows 实际显示结果。

## 4. 必须保留的解释限制

### 4.1 基础设施通过不等于症状通过

acceptance helper 第 69–103 行校验的是来源、两臂参数、schema、采样/枚举完整性及子进程状态。`hidden`、`absent`、`uncertain` 都可以通过；即使全站 `windowCount == 0`，只要记录结构完整，也可能得到 `complete-native-sampling`。不得把绿色作业解释为首窗恢复或应用无缺陷。

探针第 386–391 行将 `painting` 恒设为 `unknown`。`IsWindowVisible`、`IsHungAppWindow` 和 `WM_NULL` 往返均不证明图像已经绘制、窗口未被遮挡、没有移出屏幕或用户实际看到了界面。

### 4.2 尚无同桌面的阳性对照

当前 EAC 原生 job 没有采集 session/window-station/desktop，也没有显示一个已知可见的对照窗口。全站空窗口快照会被标为 uncertain，但非空快照也不能证明观察到了正确、可交互的用户桌面。因此 absent/hidden/uncertain 本身尚不能区分环境不可观察与应用问题。

已有 t191 WinForms 方案能补这一前置条件：env-facts 第 43–60 行记录 session/station/desktop；show-window 第 43–62 行显式显示窗口并上报自身 HWND；win-gui-control 第 86–107 行在非 WinSta0 或无可见 false-arm 对照时返回 `environment-indeterminate`。

建议如需因果解释，复用 **WinForms 对照**到同一 Windows job/桌面，并保留来源及有界安全投影。不能用另一个 job/workflow 的对照推断当前 job 的桌面状态。不要用 t191 的 `--mode qt` 取代 t194 严格主窗识别：t191 第 74–79 行在多个无 owner 窗口中可能选择唯一可见者，其身份语义不同。

t191 同样是尚未执行的源码，不是已经验证的 Windows 基准。其返回 `hide-prevents-creation` 时仍必须结合实际 HWND 自报、枚举成功和进程状态检查，不把“没观察到”自动升级为“从未创建”。

### 4.3 远端安全摘要的诊断带宽有限

acceptance helper 第 84–98 行只投影计数、首次主窗时刻、首尾状态等；原始 stderr、每个样本的原因、全部状态变化、HWND、rect 和响应性均不上传。工作流第 161–170 行只上传 `summary.json` 和 `acceptance.log`，保留三天。

因此：

- 构建、部署或自检失败先看对应步骤日志，不能当作窗口缺失；
- 原生枚举/进程失败的 safe artifact 可能只有固定粗粒度原因，必要时先加受限、去敏的枚举原因或状态枚举投影，再执行下一轮；
- 不应为取得诊断而直接上传原始全桌面窗口/进程快照、环境、argv、路径或原生 stderr。

### 4.4 来源与复现边界

本轮是固定源码的新构建，使用 software backend 和直接启动 native exe；不是原候选 ZIP/安装包，也不是完整 EAC launcher/profile/模型/插件生命周期测试。一次 hosted runner 结果只适用于该 runner 和本次构建。

若两臂都 visible，只能说该构建在该 runner 上没有观察到本次隐藏现象。若 true 臂 hidden 而 false 臂 visible，并有同桌面的有效对照，才形成可继续最小化的 `windowsHide` 相关观察；仍不直接证明原安装包的根因。若两臂 absent/uncertain，应先验证同桌面对照和原生步骤，不先修改产品代码。

若症状只出现在原安装包/真实机器，仍需可运行的受影响 Windows 环境或该环境的安全采样反馈，并记录确切 installer/exe 摘要和触发方式。仓库没有提供足以替代该实际复现的事实。

## 5. 最小后续执行与判读

1. 由主线程按当前授权发布**精确独立测试分支**，不改默认/发行/beta 分支；本代理不执行。
2. 第一次固定源码构建与 A/B 原生采样后，实际读取各步骤结果、safe reason 和两臂状态；不能只看 run 结论。
3. 若原生构建/部署/枚举失败，先恢复这一反馈前置条件；若窗口 absent/uncertain，补同 job WinForms 阳性对照及桌面事实。
4. 只有实际复现症状后才进入根因假设、最小化及产品修复；再次用原触发路径验证，另行完成安装包/用户桌面验收。

审查没有得到 Windows 原生结果，故没有根因、修复或产品验收通过结论。

## 6. 外部文档来源、失败和流程偏差

已向主线程提供以下 GitHub 官方参考链接：

- [Workflows](https://docs.github.com/en/actions/concepts/workflows-and-actions/workflows)
- [Events that trigger workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)

**链接只是参考，不是本代理已成功获取的网页证据。** 实际调用 `functions.web_fetch` 读取第二个地址失败，返回：

```text
multiple usable web providers are registered (deepseek-fetch-api, http, tavily-extract, firecrawl); configure one explicitly
```

此前发给主线程的审查消息曾将上述平台语义描述为官方文档已检查；随后已单独更正来源归因。工作流定义的本地静态结论不依赖该失败抓取。平台关于 push/dispatch/default-branch 的当前行为由主线程自己的成功官方文档或 CLI 核实支撑，不由本文件伪造抓取证据。

另外，审查开始时的单次只读 `pwd` 调用误带 `sandbox_permissions: danger-full-access`，未遵守“不传该字段”的指示；工具返回当前目录，未作文件操作。后续本代理工具调用没有再使用该参数，也未尝试扩大权限。

## 7. R1 补充：R0 checkout 失败及公开仓库手工拉取修复

补充审查时间：2026-12-05 15:01（Asia/Shanghai）。主线程要求仅审查实际工作流差异、必要失败证据与 Git 源码片段，并追加本记录。本轮没有执行测试、PowerShell、Git 命令、网络请求或提交，也没有修改工作流。第 1–6 节保留为初次审查时的记录；其中工作流行号对应当时的 170 行版本。本节对应实际读到的 187 行 R1 准备版本，不表示修复已在 Windows 运行通过。

**结论：已检查的 R1 手工 checkout 没有重大静态阻塞。它避开 R0 已出现的根仓库 `submodule foreach` 路径；是否可在 runner 上完整执行，仍由下一次 CI 验证。R0 是原生采样之前的基础设施失败，不是首窗不显示的复现结果。**

### 7.1 实际读取的本轮证据

| 本地文件 | 已读范围与用途 |
| --- | --- |
| [当前工作流](../../.github/workflows/windows-native-probe.yml) | 1–187 行；重点为 32–70 行初始化与手工 checkout、103–116 行后续 Qt 源 checkout，以及 178–187 行始终上传。 |
| [R0 失败日志](r0-log-failed.log) | 1–89 行：Git 版本、准确失败阶段、错误码与 artifact 缺失原因。 |
| [R0 jobs 快照](r0-jobs.json) | 1–161 行：run/head 身份、各步骤成功/失败/skipped 状态。只读主线程已保存的 API 结果，未重新访问 API。 |
| [R0 日志获取 stderr](r0-log-fetch.stderr.log) | 全部，0 行；没有额外错误文本。 |
| [主线程保存的 Git-for-Windows helper 源码](git-submodule-helper-v2.56.1.c) | 226–360 行；重点为 244–253 和 344–350 行。版本来源 `v2.56.1.windows.1` 由主线程实际获取，本代理只读本地副本，没有独立重新抓取或验证上游 tag。 |
| [本审查既有末尾](static-review.md) | 99–123 行，追加前读回，保留原内容。 |

### 7.2 R0 的实际结果及 sparse 边界

jobs 快照第 5–19 行指向 run `47490928441`、job `145583243034`、head `bbbe29a5ff4e84c21f3be1e07f40ee72ec0be35c`，结论 `failure`。失败日志第 25 行显示 `git version 2.56.1.windows.1`；第 58–63 行说明 checkout 和 HEAD 打印已经完成，随后第 64–68 行在 `Removing auth` 中执行 `git submodule foreach --recursive ...` 时失败：

```text
fatal: No url found for submodule path '.research/deepseek-harness' in .gitmodules
The process 'C:\Program Files\Git\bin\git.exe' failed with exit code 128
```

日志第 14 行已经是 `submodules: false`，故该选项没有阻止本次认证清理中的遍历。jobs 第 38–124 行的安全摘要初始化、Node、自检、锁定源 checkout、Qt 安装、构建、部署和 Win32 采样全部为 `skipped`；日志第 88–89 行的上传失败是摘要文件尚未创建的后果。没有 R0 窗口、painting、PowerShell 枚举或 Qt 可启动性结论。

所读 helper 源码第 244–253 行从 index 枚举 gitlink，未在该段按工作树是否展开过滤；第 344–350 行先解析 submodule 映射，缺失即 `die`，之后才检查是否 populated。因此，单纯 sparse 不展开 `.research` 不能由这段代码证明能避开当前错误，不能作为已经成立的修复。没有必要为本轮探针修改历史 `.gitmodules` 或研究仓库。

### 7.3 R1 的 PowerShell、路径和 Git 检查

- 第 35–48 行把固定失败摘要初始化移到所有 checkout 之前，位置为 `RUNNER_TEMP/native-probe-safe`；第 178–187 行仍 `if: always()` 上传两个固定安全文件。于是 fetch/checkout 失败时也有初始失败证据，前提是初始化本身成功。
- 第 54–61 行通过环境变量接收上下文，要求仓库与 `lbn2011/DSH-Desktop-EAC` **大小写也完全一致**，SHA 满足 `^[0-9a-f]{40}$`。第 62 行从固定 `https://github.com/` 主机与已校验仓库拼接公开 URL，没有将上下文直接插入 PowerShell 源码执行。
- 第 63–70 行依次 `git init .`、`fetch --no-tags --no-recurse-submodules --depth=1` 精确 SHA、`checkout --detach FETCH_HEAD`，并在 checkout 命令上显式 `-c submodule.recurse=false`。没有 `submodule foreach/update`、删除、clean、force 或 `.gitmodules` 改写；本轮不会通过 actions/checkout 根仓库的 auth/removeAuth 路径。
- 每条外部 Git 命令之后均检查 `$LASTEXITCODE`；最后同时验证 `rev-parse HEAD` 成功且输出等于期望 SHA，不只依赖 PowerShell 的 `$ErrorActionPreference = 'Stop'`。命令参数按字面变量传递，仓库和 SHA 均受限制，未见此次输入可注入命令或额外 Git 选项的路径。
- 手工 checkout 步骤没有 token、extraheader、credential helper 写入，且 `GIT_TERMINAL_PROMPT=0`；其成立前提是此 fork 公开。公开状态由主线程告知已通过 `gh` 确认，本代理没有重新联网验证。这一结论仅针对新的根仓库手工步骤；后续 Qt 源码仍使用原 `actions/checkout@v4` 及其认证/清理实现。
- 当前 job 为 GitHub-hosted `windows-2022`，没有覆盖 `working-directory`；操作目标是 runner 默认工作区中的 `.`。初始化证据在独立的 `RUNNER_TEMP` 子目录，不会被当前 checkout 覆盖。这个判断限定于当前新建的 hosted 工作区；该片段不是面向任意已有脏目录或 self-hosted 工作区的通用清理工具。
- 第 103–116 行保留独立 `native-source` 目录中的锁定 Qt checkout 与 HEAD 核对，没有把历史 EAC gitlink 的映射改动传播到 Qt 源码。原有仓库/job/精确分支/路径条件未在本轮改动；此前触发隔离结论仍仅限已检查定义。

未发现必须在 R1 提交前额外改工作流的重大静态问题。本轮没有做新的 YAML、PowerShell 或 Git 执行验证；网络可达性、公开 SHA fetch、实际 shell 行为、后续 Qt action checkout、Qt SDK/构建/部署及原生观察仍待 CI。第 4 节的同桌面阳性对照、安全摘要诊断带宽和 painting 未知等原生解释限制不因 checkout 修复而消失。

## 8. R1 实际 Windows 反馈与 fixture URL 修复复核

日期：2026-12-05（Asia/Shanghai）。本节根据主线程已经保存的真实远端结果追加，更新第 7 节当时“待执行”的状态；不改写历史审查结论。逐轮事实集中保存在 [Windows 逐轮记录](windows-rounds.md)。本代理只读本地证据、执行只读 Git diff 和文档路径解析；没有运行测试、构建、网络请求或提交，只编辑本人两份报告。

### 8.1 已执行到哪里

[r1 jobs](r1-jobs-initial.json) 第 5–19、31–60 行确认：run `47491695621`、job `145585690819`、SHA `3b852469f1dfbb698f30df26034db2e6b6d2923b`，`completed/failure`。安全初始化、手工首 checkout、Node 设置均 `success`；失败发生在 `Check probe syntax and behavior`。锁定 Qt 来源读取、Qt checkout/安装/构建/部署和实际 Win32 采样均 `skipped`，safe 上传为 `success`。因此 R1 证明这一次 checkout 已越过 R0 阻塞，没有 Qt 窗口结果。

[r1 失败日志](r1-log-failed.log) 第 23 行确认内置 `--self-check` 通过；随后 TAP 第 466–480 行为 **55 total、47 pass、6 fail、2 skip、0 cancelled、0 todo**，步骤 exit `1` / `probe-tests-failed`。此前五个 `node --check` 在逐项退出码检查后进入了 TAP，没有语法失败。日志第 437 行显示执行 Node `v22.19.0`。

第 44–141 行五个 review fixture 测试失败在读取未产生的 `record.json`，实际暴露错误为 `ENOENT`；这些子进程的 stderr 没有在该异常处展示，不能声称日志逐项直接显示相同 ESM 错误。第 414–456 行的第六项测试 `CLI captures private raw streams, publishes safe data, and rejects stale records` 则明确显示 `ERR_UNSUPPORTED_ESM_URL_SCHEME`，包括 `On Windows, absolute paths must be valid file:// URLs. Received protocol 'c:'`，子进程实际 exit `1`、期望 `0`。两处调用原先都将裸 Windows fixture 路径交给 `--import`；这为本次最小 URL 修复提供直接错误和同类调用点依据，仍须下一轮 Windows 验证全部六项。

实际落盘的 [summary](r1-safe/summary.json) 与 [acceptance log](r1-safe/acceptance.log) 是初始化失败摘要：`acceptance=failed`、`reason=native-stage-not-completed`、`arms=[]` / `arms=0`。它们不是 absent/hidden 观察；不得把自检失败称作 Qt 首窗缺陷或已经复现原症状。

### 8.2 实际差异与断言强度

只读对比以真实 R1 SHA `3b852469f1dfbb698f30df26034db2e6b6d2923b` 为固定起点，目标仅为以下两文件；这涵盖当前准备树中的修复，不依赖修改仍未提交这一假设：

- [review 自检](../t188-evidence/first-window-ab.review.selfcheck.mjs) 第 9、92 行：增加 `pathToFileURL` 导入，`--import` 的值由 `fixture` 改为 `pathToFileURL(fixture).href`。读取 1–167 行，确认原有五个 fixture 用例、超时、退出码/owner/枚举完整性/缺字段断言仍在。
- [native acceptance 自检](../t188-evidence/windows-native-acceptance.selfcheck.mjs) 第 7、211 行：同样仅新增导入和转换 preload 参数。读取导入差异及 175–240 行；成功/缺失模式、stale 记录、退出码、safe acceptance、私有字符串不得泄露等断言未变。

**未发现重大静态问题，也未发现断言强度降低。** 该差异没有调整生产 probe、acceptance helper、枚举器、workflow、测试数量、skip 条件或预期结果。fixture 内容、真实 CLI 调用、参数和清理方式均保留；改动只让 Node 收到文件 URL。review fixture 依然替代 PowerShell 外部边界，acceptance fixture 依然替代外部 probe，它们通过也不会成为真实 Win32 或 Qt 验收。

### 8.3 两项实际跳过与链接核对

两个 `# SKIP` 不是这次修复引入；准确名称和现有条件如下：

| TAP 项 | 准确名称 | 现有源条件及原因 |
| --- | --- | --- |
| 40 | `the enumerator is called with an explicit depth and reports the walk bound` | [原自检](../t188-evidence/first-window-ab.selfcheck.mjs) 第 405–437 行，`skip: process.platform === 'win32'`；fixture 生成 `#!/bin/sh` 脚本并 `chmod`。 |
| 55 | `native CLI refuses non-Windows locally and still writes safe failure artifacts` | [native 自检](../t188-evidence/windows-native-acceptance.selfcheck.mjs) 第 225–240 行，`skip: process.platform === 'win32'`；用例验证非 Windows 拒绝边界。 |

这两项在本 Windows 轮没有通过证据，仍应计为 skip，不能写成 55/55 全通过。

本节追加前逐一解析本文件已有 28 个本地链接，均存在，缺失为 0。文件位于 `reports/t196-native-ci/`，`../../.github/...` 和 `../../dsh-desktop/...` 正确回到仓库根；盲目增加一层 `../` 会指向仓库外。因此未改动这些已经有效的链接。新记录继续使用相对文件链接，后续落盘后再次核对两份报告。

## 9. R3 启动诊断投影：独立复核与实际本地验证

日期：2026-12-05（Asia/Shanghai）。本次独立复核结论为 **pass-after-fix**，详细事实与限制见[本地 R3 正式记录](../t196-local-r3-results.md)，机器可读复核见[static-source-review](local-r3/static-source-review.json)。复核代理没有改动 helper 或 selfcheck 源，由主线程完成源实现及修复。

### 9.1 边界与已关闭 finding

只读 diff 和逐段源码复核覆盖 [helper](../t188-evidence/windows-native-acceptance.mjs) 与 [selfcheck](../t188-evidence/windows-native-acceptance.selfcheck.mjs)。固定 codes/module 表和公开 QML exact allowlist 以外不投影字符串；位置只保留公开文件名和有界数值，缺失/坏元数据变为 null 或空列表。观察耗时标为 `observationElapsedMs`，没有冒充精确原生寿命；原 acceptance/sourcePin/采样/PowerShell/锁/工作流/产品没有放宽。

锁定 Qt 源 HEAD 实际为 `1991826503f066ed26ab514bb6464ac24e090f0b`。54 个 QML 文件与 54 项 allowlist 完全一致，无 missing/extra/重复；资源 PREFIX `/qml`、BASE `qml` 的布局与匹配的 `qrc:/qml/...` 相符。这里核验了静态资源路径，并未执行真实 Windows QRC 错误输出。

复核中发现 **R3-S1（medium）**：17 个不同的短合法位置中，第 17 项被 16 项上限丢弃，而原 `projectionTruncated` 仍可能 false。已在任何测试前报主线程并由其修复。读回 helper 第 80–104 行确认位置上限命中会置 `locationsTruncated`，并合入投影截断标记；selfcheck 第 240–246 行分别覆盖 17 个不同短位置与 17 个相同位置。去重不再误报截断，超过位置上限不再漏报。本轮最终没有未关闭实质 finding；四个新测试没有删除或削弱旧断言和 skip。

### 9.2 唯一受限 R3 的实际结果

本轮唯一 unit 为 `t196-local-r3-20261205T074109Z-247ce75c.service`。服务内在任何 Node 命令前读取实际 cgroup 与 systemctl，15 项证明全部通过：`cpu.max=50000 100000`、内存 `402653184`、swap `0`、tasks `64`、runtime `90s`、`nobody:nogroup`、正确 cwd/cgroup/unit，并以非阻塞锁申请确认串行锁仍持有。见[资源证明](local-r3/run-20261205T074109Z-247ce75c/resource-proof.json)。

五条 `node --check`、内置 `--self-check` 和三文件串行 `node --test --test-concurrency=1` 共七命令全部 exit **0**；实际 **59 tests / 59 pass / 0 fail / 0 skip / 0 cancelled / 0 todo**。wrapper 与最终 exit 均 **0**；九项 HEAD/index/diff/status/原文件/源 SHA 保护全部为 true，31 个原有状态项保留原内容。见[结果 JSON](local-r3/run-20261205T074109Z-247ce75c/test-results.json)、[启动和保护结果](local-r3/run-20261205T074109Z-247ce75c/launch-result.json)及[测试源 SHA](local-r3/run-20261205T074109Z-247ce75c/tested-source-hashes.json)。

本地运行使用 Linux Node `v26.13.1`。它证明 fixture 与投影边界，不是 Windows 首窗、同桌面 GUI 阳性对照、绘制、原始安装包或 exit 3 根因验收。源 stderr 已先经 redaction/每行 400 字符保留限制；诊断投影不能补回上游丢弃的信息。没有新增 Qt/build/install/network/Git 提交活动，也没有第二次测试或服务启动。

## 10. R3-C：桌面 availability 控制的独立静态复核

日期：2026-12-05（Asia/Shanghai）。范围仅为新增 [desktop control](../t188-evidence/desktop-availability-control.ps1) 1–82 行及 [workflow](../../.github/workflows/windows-native-probe.yml) 新控制步骤、采样日志接线；最终修正只读回 workflow 第 164–249 行。结论：**R3-C1 closed；no material blocker in reviewed scope**。本节没有执行 Parser、PowerShell、WinForms、GUI 或额外本地测试；此前 Linux 59/59 不覆盖这份新增 PowerShell 或 workflow。

脚本在 PS5.1 `-STA` 内创建 Form，`Show()` 后再次 `ShowWindow(5)` 并 `DoEvents()`；在同进程直接调用原枚举器，以精确 PID、HWND 十进制字符串和 `ownerHandle='0'` 识别一个窗口。只在 schema 3、进程树未截断及 visible 真正为 bool 时形成可见性状态。与只读核对的[原枚举器](../t188-evidence/enum-top-level-windows.ps1) 第 195–231 行字段和 JSON 输出相符。finally 尝试 Close/Dispose；未见明显 PS5.1 语法阻塞。该控制只说明当前桌面能否观察到一个已知窗口，不是 windowsHide 因果对照、Qt 绘制或原症状修复证明。

首次版本发现 **R3-C1（medium）**：同步外部 PowerShell 调用没有独立 child timeout，只有会使步骤失败的 1 分钟限时；非零原生退出在 catch 后也未隔离 `$LASTEXITCODE`。控制失败因此可能使默认 success 条件的 Qt 采样被跳过，与非阻塞诊断意图不符。已先报告主线程，由主线程修复，没有由复核代理改源。

最终读回确认：workflow 第 165 行仅给控制步骤 `continue-on-error:true`，第 218 行显式 exit 0；pwsh 主 shell 的 .NET ProcessStartInfo.ArgumentList 启动 PS5.1 `-STA`，双流 ReadToEndAsync；进程最多等待 20 秒，超时 Kill(true) 后有界等待 2 秒，正常退出后的双流收尾 WaitAll 最多 2 秒，finally 有界终止残留进程并 Dispose。这些 .NET Core API 位于 pwsh 主 shell，不是 PS5.1 脚本主体。

输出保持固定 kind/schema、大小写严格的固定 state 和六个 bool/null；station/desktop 名称、PID、HWND、title、路径、原始 stderr/异常均不发布。原始对照 JSON 位于 raw 父目录，helper 仍为 Qt 记录生成新的 run 子目录，未混入原始采样；仅投影行追加到 acceptance.log，上传仍只有 summary.json 与 acceptance.log。第 220 行起 Qt A/B 步骤没有 continue-on-error；第 232 行先保存 `$probeCode`，第 238 行仍据其非零 throw，未用控制结果覆盖 Node 失败门禁。

实际 Parser、PS5.1 编译执行、窗口创建/枚举及超时清理行为仍待下一次 Windows 运行。静态关闭 R3-C1 不产生任何 native 通过结论。

## 11. R4-preflight：正常入口的环境键存在性门禁

2026-12-05，源码稳定后仅实际读回 [workflow](../../.github/workflows/windows-native-probe.yml) 第 220–257 行。结论：**no material blocker in reviewed scope**。没有补跑 Node 自检、PowerShell、Parser、GUI 或网络；本节不把正常入口准备写成实际 Windows 通过。

第 229–231 行保留旧 null 清除机制，只发布 `legacy-selftest-key-present=` 加固定 boolean，并检查该 Node 退出码；第 232 行移除 `Env:DSH_QT_HOST_SELFTEST`。即使 SilentlyContinue 掩盖删除失败，第 233–234 行仍以 Node 的 `Object.keys(process.env)`、大小写不敏感的精确键名检查存在性，空值同样算 present，仍存在即退出 1 并 throw，只有通过后才到第 238 行 A/B。输出不枚举其他键或值。

第 239 行先保存 `$probeCode`，第 240 行只追加固定 `entry-mode=normal; selftest-environment=absent`，第 246 行原非零失败门禁保留；上传仍只有 summary.json 与 acceptance.log。该固定行表示环境前置与预期入口，不证明 Qt 已成功进入 QML、显示或绘制。实际 PowerShell 删除行为及正常入口仍须后续 Windows 结果验证；此前 R3 的真实失败与桌面对照结果另见 [Windows 逐轮记录](windows-rounds.md)。
