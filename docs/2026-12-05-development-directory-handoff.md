# EAC 开发目录与 Windows 首窗验收交接

更新时间：2026-12-05（Asia/Shanghai）。目录状态采样于 01:29，随后核对关键文件哈希。本文由用户要求写入主开发目录，是本机交接快照；后续以实际 Git、源码和运行证据为准。

## 1. 接手先看

- **主工作树**是 [EAC-Desktop](</data/EAC-Desktop>)，分支 `master`；**本次探针修复和 Windows 验收工作流的实际改动**在 [t194-probe-pid-r4](</data/qt-phase3/eac/wt/t194-probe-pid-r4>)，分支 `t194-probe-pid-r4`。在主目录检查不到这批源码改动是正常的。
- 探针修复、本地回归、Windows 手动工作流实现和限定范围独立复审均已收尾。改动仍未暂存、未提交、未推送；远端 Actions 未触发。
- 最近一轮代码验证是 Linux / Node `v26.13.1` 下 **55/55 测试、5 个语法检查和内置 self-check 通过**。Windows、Qt 编译部署、PowerShell/Win32 与 Actions 实际执行均未验证。
- [研究仓库](</data/EAC-Desktop/.research/deepseek-harness>)有 **8,993 个未暂存删除标记**，且主仓库 gitlink 缺少对应子模块映射。原因、时间和是否有意均未确认，按独立问题保留现场。
- 本次交接仅核对目录、文档及文件哈希，没有重跑测试、构建、安装、清理或调整当前 GUI 服务。本文写入后，主工作树会多出本文这个未跟踪文件。

优先阅读 [t195 最终验证报告](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-windows-native-ci-results.md>)第 7 节和[操作说明](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-windows-first-window-ab-probe.md:269>)第 12 节。前者的最终补记覆盖早期草稿中的 pending 状态；历史失败记录仍然有效。

## 2. 仓库与 worktree 目录表

### 2.1 主仓库登记的 17 个工作树

此表来自 `git worktree list --porcelain`，其中 1 项为失效登记；历史工作树没有逐一检查文件完整性、未提交改动或合并情况。用途依据任务名和已有交接信息，仅帮助定位，不表示可以删除。

| 目录 | 分支 | HEAD（前 12 位） | 用途 / 状态 |
| --- | --- | --- | --- |
| [EAC-Desktop](</data/EAC-Desktop>) | `master` | `bfc63731e2c3` | 主工作树；不是本次实现所在工作树 |
| [.agents/worktrees/t190-window-identity-r3](</data/EAC-Desktop/.agents/worktrees/t190-window-identity-r3>) | `t190-window-identity-r3` | `06dff419c671` | 历史工作树；同 HEAD 不代表含有本次未提交改动 |
| [compat-probe](</data/qt-phase3/eac/wt/compat-probe>) | `phase3/t76-default-entry-fix` | `474b72a40940` | 历史兼容性 / 默认入口任务 |
| [qt-artifact-fetch](</data/qt-phase3/eac/wt/qt-artifact-fetch>) | `phase3/qt-artifact-fetch` | `677f27acc75c` | Qt artifact 获取任务 |
| [qt-plugin-lock](</data/qt-phase3/eac/wt/qt-plugin-lock>) | `phase3/qt-plugin-lock` | `80593b40e94e` | Qt 插件锁定任务 |
| [retirement-contract](</data/qt-phase3/eac/wt/retirement-contract>) | `phase3/retirement-contract` | `7f1ecb2b988a` | 历史 retirement contract 任务 |
| [t106-snapshot](</data/qt-phase3/eac/wt/t106-snapshot>) | `phase3/t106-plugin-snapshot` | `9d22d8b7170a` | 插件快照任务 |
| [t141-lock](</data/qt-phase3/eac/wt/t141-lock>) | `phase3/t141-lock` | `0e0e9472070d` | 锁文件任务 |
| [t188-first-window](</data/qt-phase3/eac/wt/t188-first-window>) | `phase3/t188-first-window-probe` | `b2d08322d92b` | 首窗探针早期工作树 |
| [t189-hide-audit](</data/qt-phase3/eac/wt/t189-hide-audit>) | `phase3/t189-hide-audit` | `7b5d35b4e62c` | windowsHide 审计 |
| [t190-window-identity](</data/qt-phase3/eac/wt/t190-window-identity>) | `phase3/t190-window-identity` | `7b5d35b4e62c` | 窗口身份任务 |
| [t193-probe-pid-audit](</data/qt-phase3/eac/wt/t193-probe-pid-audit>) | `phase3/t193-probe-pid-audit` | `757177cbb731` | PID 审计 |
| **[t194-probe-pid-r4](</data/qt-phase3/eac/wt/t194-probe-pid-r4>)** | **`t194-probe-pid-r4`** | **`06dff419c671`** | **本次实现、测试和报告的交接工作树** |
| [t74-kit](</data/qt-phase3/eac/wt/t74-kit>) | `phase3/t74-win-offline-kit` | `9f8a1768d479` | Windows 离线 kit |
| [t75-record](</data/qt-phase3/eac/wt/t75-record>) | `phase3/t75-build-record` | `86090a817e68` | 构建记录 |
| [t94-inventory-fix](</data/qt-phase3/eac/wt/t94-inventory-fix>) | `phase3/t94-inventory-fix` | `96078b13653f` | inventory 修复 |
| `/var/tmp/t94/base-336` | detached | `336ad3e76a2f` | `prunable`，原因：`gitdir file points to non-existent location`；未清理 |

两个关键工作树的完整 HEAD：

```text
/data/EAC-Desktop
  master
  bfc63731e2c3ef0f96e78ed3d1d9b8ac83d37459

/data/qt-phase3/eac/wt/t194-probe-pid-r4
  t194-probe-pid-r4
  06dff419c671a0826f94c87106fa0973c45db8ba
```

### 2.2 其他仓库和普通源码目录

| 目录 | 类型 | 分支 / HEAD | 交接状态 |
| --- | --- | --- | --- |
| [.research/deepseek-harness](</data/EAC-Desktop/.research/deepseek-harness>) | 独立嵌套 Git 仓库，主仓库以 gitlink 记录 | `master` / `ce7073d51254c26cd63b22a60835b8f948deb447` | 8,993 项未暂存删除；映射缺项，见第 6 节 |
| [dsh-qt-napi](</data/EAC-Desktop/dsh-qt-napi>) | 独立 Git 仓库，外层主仓库显示为未跟踪目录 | `main` / `87084a6901297a4fe9af997d4b8cdf9d829b0f67` | 本地工作区干净；未 fetch，远端新鲜度未知 |
| [dsh-qt-app](</data/EAC-Desktop/dsh-qt-app>) | 主仓库内的普通源码目录 | Git 顶层仍为主工作树 | 不应当作独立仓库处理；本地源码也不等同于 CI checkout 的锁定远端提交 |

此表聚焦本会话核查过的仓库，不是整台服务器的全盘仓库扫描。

## 3. 未提交改动交接

### 3.1 主工作树的既有状态

写入本文前，普通 `git status --short` 聚合显示 1 个 gitlink 内部变化和 7 个未跟踪项；没有暂存内容。未跟踪目录展开后，`--untracked-files=all` 会显示更多文件行，不表示又新增了同等数量的开发改动。

| 项目 | 状态 / 归属 |
| --- | --- |
| [.research/deepseek-harness](</data/EAC-Desktop/.research/deepseek-harness>) | gitlink 内部工作区变化；嵌套仓库详细异常见第 6 节 |
| [.agent-teams](</data/EAC-Desktop/.agent-teams>) | 既有未跟踪协作元数据；目录存在不证明有活跃团队；本文未读取或修改其内容 |
| [dsh-qt-napi](</data/EAC-Desktop/dsh-qt-napi>) | 既有未跟踪独立仓库 |
| [PHASE-3-PLUGIN-SDK.md](</data/EAC-Desktop/dsh-qt-app/docs/PHASE-3-PLUGIN-SDK.md>) | 既有未跟踪文档 |
| [PHASE-3-SETTINGS-LLM.md](</data/EAC-Desktop/dsh-qt-app/docs/PHASE-3-SETTINGS-LLM.md>) | 既有未跟踪文档 |
| [PHASE-3-TEST-MATRIX.md](</data/EAC-Desktop/dsh-qt-app/docs/PHASE-3-TEST-MATRIX.md>) | 既有未跟踪文档 |
| [PHASE-3-TOOL-VIZ.md](</data/EAC-Desktop/dsh-qt-app/docs/PHASE-3-TOOL-VIZ.md>) | 既有未跟踪文档 |
| [PHASE-3-WEB-FALLBACK.md](</data/EAC-Desktop/dsh-qt-app/docs/PHASE-3-WEB-FALLBACK.md>) | 既有未跟踪文档 |

这些项目均保留。本文是本轮唯一计划新增的主目录文件，不把既有文档或协作元数据混入本次源码交付。

### 3.2 当前任务工作树：4 个已跟踪修改、8 个新增文件

以下路径全部属于 [t194-probe-pid-r4](</data/qt-phase3/eac/wt/t194-probe-pid-r4>)，当前均未暂存。

| 文件 | Git 状态 | 职责 |
| --- | --- | --- |
| [enum-top-level-windows.ps1](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/enum-top-level-windows.ps1>) | 修改 | 原生窗口枚举、PID 树快照和 schema 3 |
| [first-window-ab.mjs](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.mjs>) | 修改 | A/B 子进程采样、窗口身份和完整性判定 |
| [first-window-ab.selfcheck.mjs](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.selfcheck.mjs>) | 修改 | 原有回归测试；fake-child CLI 用例显式禁用枚举器以避免平台依赖 |
| [t188-windows-first-window-ab-probe.md](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-windows-first-window-ab-probe.md>) | 修改 | 判读边界、历史记录和第 12 节 CI 操作说明 |
| [windows-native-probe.yml](</data/qt-phase3/eac/wt/t194-probe-pid-r4/.github/workflows/windows-native-probe.yml>) | 新增 | 根级 GitHub Actions 手动 Windows 验收工作流 |
| [2026-12-04-windows-native-probe.md（计划）](</data/qt-phase3/eac/wt/t194-probe-pid-r4/docs/superpowers/plans/2026-12-04-windows-native-probe.md>) | 新增 | 已完成的实施清单 |
| [2026-12-04-windows-native-probe.md（规格）](</data/qt-phase3/eac/wt/t194-probe-pid-r4/docs/superpowers/specs/2026-12-04-windows-native-probe.md>) | 新增 | 用户批准的范围及固定源码重建方案 |
| [first-window-ab.review.selfcheck.mjs](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.review.selfcheck.mjs>) | 新增 | 独立审查发现的回归与明确标注的源码守卫 |
| [windows-native-acceptance.mjs](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/windows-native-acceptance.mjs>) | 新增 | pin/run CLI、严格验收、独立原始记录目录及安全投影 |
| [windows-native-acceptance.selfcheck.mjs](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/windows-native-acceptance.selfcheck.mjs>) | 新增 | helper 行为、坏输入、真实 CLI 和脱敏边界测试 |
| [t194-probe-review-results.md](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t194-probe-review-results.md>) | 新增 | 前一阶段探针修复的独立复审及 6 轮验证记录 |
| [t195-windows-native-ci-results.md](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-windows-native-ci-results.md>) | 新增 | 本阶段 CI 的独立审查、R0–R6 记录和最终哈希清单 |

**仅保存 HEAD、只看 `git diff` 或只复制已跟踪文件，都会漏掉新增文件。** 原始测试日志等还可能被 Git 忽略；交接时需随同保存第 5 节指向的本机证据。本文通过绝对路径链接跨工作树材料，搬到其他机器后需同步这些目录或调整链接。

## 4. 已完成的行为和设计决定

### 4.1 首窗探针修复

- 主窗候选要求精确 Qt 主窗类、原生 owner handle 为整数零，并绑定实际 `spawn` 返回的 `child.pid`；同名后代或辅助子进程不能晋升为主窗。未知身份保持不确定。
- owner handle 规范化并写入压缩记录；schema 3 快照校验拒绝坏行，包括缺失窗口类名。
- 成功枚举正确标记可用；任一臂不可用或中途截断时，`--require-enumerator` 失败，原始臂和汇总的最终状态一起失效。
- PowerShell PID 映射使用普通 Hashtable，避免 OrderedDictionary 的整数位置索引；`EnumWindows` 失败在返回快照前抛错。这两项已完成源码修订和守卫检查，未执行原生验证。

详细依据以 [t194 报告](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t194-probe-review-results.md>)第 8 节为准。

### 4.2 Windows 工作流采用固定源码重建

最初方案是验收原锁定 GitHub artifact。只读预检显示原构建运行已取消、对应 artifacts 为空，且本机候选 ZIP 哈希与锁不符；用户随后明确选择固定源码重建。保持[源与产物锁文件](</data/qt-phase3/eac/wt/t194-probe-pid-r4/dsh-desktop/scripts/qt-artifacts.lock.json>)不变，使用 `lbn2011/dsh-qt-app` 的完整提交 `1991826503f066ed26ab514bb6464ac24e090f0b`，checkout 后再次核对 HEAD。**新源码构建不能冒充原候选 ZIP、安装包或原锁定 exe 验收。**

当前工作流静态配置：

| 项目 | 配置 |
| --- | --- |
| 入口与权限 | 仅 `workflow_dispatch`；`contents: read` |
| runner / 工具链 | `windows-2022`；Node `22.19.0`；Qt `6.7.3` / `win64_msvc2019_64`；VS2022 x64 Release |
| 构建 | 原生 `dsh-qt-app` target；`DSH_QT_WEBENGINE=OFF`；最多 2 个编译任务 |
| 部署 | `windeployqt --qmldir`，检查 Qt DLL、Windows 平台插件和 Quick/Controls/Layouts QML 目录 |
| 运行 | `QT_QPA_PLATFORM=windows`；software Quick backend；清除 `DSH_QT_HOST_SELFTEST` |
| A/B 条件 | 相同 exe、argv、cwd、env、stdio 和观察参数；仅 `windowsHide` 不同 |
| 时限 | job 45 分钟；构建步骤 20 分钟；原生采样步骤 3 分钟；每臂观察 8 秒 / 间隔 250 ms / 退出宽限 2 秒 |
| artifact | 仅安全目录中的 `summary.json` 与 `acceptance.log`；保留 3 天；提前失败初始化固定失败摘要 |

helper 检查真实平台、schema、双臂设置、枚举完整性、子进程生命周期及可确认退出信息。每次采样创建新的原始记录子目录，避免使用上一次成功记录。安全摘要仅输出经过校验的固定字段；原始窗口标题、路径、argv、环境和 stdout/stderr 不上传为 artifact。

**工作流通过仅表示在该 runner 上完成符合契约的两臂原生采样。** `visible`、`hidden`、`absent`、`uncertain`、`multiple` 是诊断状态，可见性不是通过门禁。它不证明用户桌面上的绘制、产品完整功能、首窗根因或间歇性问题已经解决。

## 5. 验证结果与原始证据

### 5.1 已建立的结论

| 阶段 | 结果 | 主要证据 / 限制 |
| --- | --- | --- |
| t194 探针修复最终轮 | 两套 selfcheck 共 41/41；3 个语法检查和内置 self-check 通过 | [t194 报告](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t194-probe-review-results.md>)；历史快照，部分测试随后有 t195 平台调整 |
| t195 R5 最终代码轮 | 三套 selfcheck 共 55/55，零失败、零跳过；5 个语法检查和内置 self-check 退出 0 | [t195-final-2.log](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-final-2.log>)；随后文档 EOF 检查导致整个 wrapper **退出 2** |
| t195 R6 单独复查 | 文档/新增文件格式检查及锁文件不变检查退出 0 | [t195-final-diff-1.log](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-final-diff-1.log>)；没有重跑行为测试 |
| t195 独立复审 | 3 项报告问题及额外边界已关闭，限定范围无遗留重大静态发现 | [最终报告第 7 节](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-windows-native-ci-results.md:156>)；审查者未运行测试 |
| 本次交接只读核对 | 13 项源码、报告、锁文件及最终日志 SHA-256 匹配既有最终清单；两个工作树暂存区为空 | 不是新的测试轮，也没有重新证明 Windows 行为 |

本地测试环境为 Linux / Node `v26.13.1`。测试中的平台和外部进程边界模拟、PowerShell 源码守卫都不等价于 Windows 原生运行。

### 5.2 历史失败与证据缺口

- R0 因 Git dubious ownership 在测试启动前拒绝；R4 因新文件权限读取失败在测试启动前拒绝，见 [t195-final-1.log](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-final-1.log>)。这些是预检失败，不是行为回归失败。
- R1 最初 9 个失败用例的原始日志后来被复用 service 名后的 `tee` 覆盖。当前 [t195-helper-red-behavior.log](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-helper-red-behavior.log>)只证明后一次 service 启动失败；原始断言丢失，仅保留对话执行回执，不能追填旧哈希。
- R3 的 5 个行为失败有保留日志：[t195-boundary-red-1.log](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-boundary-red-1.log>)；对应回归在 R5 通过。
- R5 的 wrapper 退出 2 和 R6 的退出 0 分别保留，不能合写为“R5 全流程成功”。具体命令、各轮资源和早期 wrapper 缺口见[独立报告](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-windows-native-ci-results.md>)。

### 5.3 尚未验证

Windows / PowerShell 5.1、C# Add-Type / Win32、Qt 编译部署、runner 图形会话、GitHub Actions 解析和实际执行、YAML/actionlint、原候选二进制、产品全量测试及首窗绘制/根因验收，均不能标为已通过。

[桌面产品目录](</data/qt-phase3/eac/wt/t194-probe-pid-r4/dsh-desktop>)尚无安装的 `node_modules`；产品 `npm test` 会先执行 TypeScript 构建，本阶段没有安装依赖或执行它。旧报告的“磁盘可用空间为 0”是历史状态，当前余量见第 6 节。

### 5.4 关键文件指纹

以下 SHA-256 已在本次交接只读核对中匹配；其余源码和原始日志指纹见 [t195 报告的最终清单](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-windows-native-ci-results.md:249>)。计划清单在收尾勾选后可以变化，不把它当成可执行代码指纹。

| 文件 | SHA-256 |
| --- | --- |
| [工作流](</data/qt-phase3/eac/wt/t194-probe-pid-r4/.github/workflows/windows-native-probe.yml>) | `415ccd8a447dfa794a466b97bda4737589d00e17cd3cbbdce544ebbdf40544a4` |
| [验收 helper](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/windows-native-acceptance.mjs>) | `4faab5d35f060130fa3692c55c6e41db834af2f91716cdded5305dab565c8c72` |
| [helper 测试](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/windows-native-acceptance.selfcheck.mjs>) | `0c1cead7c6bffa6897222f8aeb389f07ac0b1be8066487c1716be0a3902c1132` |
| [锁文件](</data/qt-phase3/eac/wt/t194-probe-pid-r4/dsh-desktop/scripts/qt-artifacts.lock.json>) | `b6395029d912c4a3882b6757286168e1a84c4ed2e14d0e81ecf57d5855539dba` |
| [t195 最终报告](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-windows-native-ci-results.md>) | `dbfd3b97fbc1f55771835ece2a8b9f2119cc79689eaadf7101d29228ff8af014` |
| [R5 最终原始日志](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-final-2.log>) | `560360b39138af517b35c0f85810b2885919cba7d3dd3cf8e0004faa0810c485` |
| [R6 格式/锁复查日志](</data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t195-final-diff-1.log>) | `c88c60cd24b66995429f944d714cdab5128f85eece30e60514a5af20dae1b404` |

## 6. 目录异常、资源与操作边界

### 6.1 研究仓库保留现场

主仓库索引记录：

```text
160000 ce7073d51254c26cd63b22a60835b8f948deb447 0 .research/deepseek-harness
```

但主仓库的 [.gitmodules](</data/EAC-Desktop/.gitmodules>)只声明 `third_party/dsh-dpx`，没有研究目录映射。此前只读执行 `git submodule status` 退出 128：

```text
fatal: no submodule mapping found in .gitmodules for path '.research/deepseek-harness'
```

本次再次核对，嵌套研究仓库自身有 **8,993 个 ` D`（工作区删除，未暂存）**，其中 8,992 个位于其 `packages` 目录、1 个为其根部 `tsconfig.client.json`。这说明文件缺失与映射缺项两个现象同时存在，尚不能确定它们的原因、责任或修复方式。接手者先核对用途、历史与文件是否有意移除，再决定恢复文件或整理 gitlink 映射；不依据状态数量直接 reset、clean、重建或删除。

研究目录不是当前 GUI 的已安装实现目录。当前 GUI URL 为 `http://127.0.0.1:3080`；本机 DSH 实现位于 `/usr/local/lib/node_modules/@deepseek-ai/dsh/`，不能用研究仓库状态推断 GUI 源码丢失或服务健康。

### 6.2 资源与测试硬限制

交接采样时，[数据盘](</data>)约 20 GB、使用率约 95%，可用约 **971 MiB**；[临时目录](</tmp>)可用约 **1.75 GiB**。这是时点余量，不代表适合直接安装整套构建依赖。

历史本地有效验证轮采用串行执行、共享 `flock -w 15 /data/qt-phase3/logs/verify.lock` 和瞬态 systemd 服务，实际 cgroup 证据为：

```text
CPUQuota=50%        cpu.max=50000 100000
MemoryMax=384M     memory.max=402653184
MemorySwapMax=0    memory.swap.max=0
TasksMax=64        pids.max=64
RuntimeMaxSec=90
User=nobody        uid=65534
Group=nogroup
```

后续测试先复核内存和磁盘预算，施加并验证 CPU/内存硬限制，重任务串行；使用新的 service 名和新的日志文件，保留退出码，避免覆盖旧证据。每一轮测试由子代理将版本/哈希、命令、结果、资源限制、失败偏差和证据位置写入对应仓库，Lead 复核。资源压力先评估降载和本任务残留进程，保留生产及当前 GUI 服务。

### 6.3 授权边界

用户已批准本地工作流实现、探针修复和本交接文档；这些工作已经收尾。文档中的下一步是待安排事项，不是提交、推送、PR、发布、远端 Actions 触发或目录清理的授权。历史工作树、未跟踪内容、研究仓库和协作元数据均保留，清理前确认所有权及保存状态。

## 7. 接手步骤与完成标准

1. **定位并刷新状态。** 使用下方只读命令确认当前目录、分支、未暂存和未跟踪内容；与本文有差异时，以新证据更新快照。完成标准：主工作树与任务工作树区分清楚，12 项任务改动和本机日志都已定位。
2. **阅读最终结论。** 读取 t195 报告第 7 节和操作说明第 12 节；需要追溯探针原始修复时再读 t194 报告第 8 节。完成标准：明确 R5 代码通过但 wrapper 退出 2、R6 通过，以及首次 Windows 验收仍未完成。
3. **安排首次 Windows 运行。** 用户授权提交/推送并安排工作流进入 GitHub 默认分支后，按操作说明选择包含完整改动的分支手动运行。先看构建、部署、采样各阶段和安全摘要，再判断诊断状态。完成标准：保留真实 run URL、提交 SHA、阶段结果和安全 artifact；不能只以绿色 job 宣称原候选二进制或绘制问题解决。
4. **单独处理目录治理。** 先确认研究仓库删除是否有意、gitlink 的用途、历史工作树是否仍有未保存内容，再提出明确方案。完成标准：原因和所有权可解释，备份/保留策略落实后，获得所需授权才清理或恢复。此步骤独立于 Windows 工作流验收。

供接手者使用的只读定位命令：

```bash
pwd
git --no-optional-locks -C /data/EAC-Desktop status --short --branch
git --no-optional-locks -C /data/EAC-Desktop worktree list --porcelain
git --no-optional-locks -C /data/qt-phase3/eac/wt/t194-probe-pid-r4 status --short --branch
git --no-optional-locks -C /data/qt-phase3/eac/wt/t194-probe-pid-r4 ls-files --others --exclude-standard
git --no-optional-locks -C /data/qt-phase3/eac/wt/t194-probe-pid-r4 diff --cached --name-only
df -h /data /tmp
```

以上不是测试命令。若后续需要重跑行为测试，应在第 6.2 节的资源限制和记录流程内执行；报告中的实际三文件 Node 命令可直接作为参数来源，不在无资源隔离的普通 shell 中直接启动重型构建。

## 8. 补充材料入口

- [设计规格](</data/qt-phase3/eac/wt/t194-probe-pid-r4/docs/superpowers/specs/2026-12-04-windows-native-probe.md>)：查看经确认的目标、固定源码重建和安全输出边界。
- [实施计划](</data/qt-phase3/eac/wt/t194-probe-pid-r4/docs/superpowers/plans/2026-12-04-windows-native-probe.md>)：查看已勾选的实施清单；不将清单完成解释为 Windows 已运行。
- [执行台账](</data/qt-phase3/eac/wt/t194-probe-pid-r4/.superpowers/sdd/2026-12-04-windows-native-probe/progress.md>)：查看本地执行及收尾状态。
- [历史会话附件](</root/.dsh/attachments/v1/files/57/5782f60f22cedca582cf0ec8d746d6b0f6bb1ee3eef3b56f24117cd36208e102/6eb58c2ca04e445791b344c41f56ee0a.md>)：仅在需要追溯更早背景时读取；它是只读历史副本，不能替代当前源码和最新报告。

本交接不对 Phase 3 全部产品功能、其他历史分支的集成状态或远端最新状态作额外验收结论。
