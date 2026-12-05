# t194 Windows 首窗口探针：独立复审与测试记录

记录日期：2026-11-30（Asia/Shanghai）。本报告由独立审查者读取当前 diff、实现、行为测试和三份原始日志后编写；本轮没有重跑测试、构建、安装、清理磁盘或操作 GUI 服务，没有提交或推送。仅新增本报告；实现和测试中的并发修订由 lead 完成。

最新状态以第 8 节最终补记为准：四项发现均已看到 lead 的对应源码修订；本次限定范围内未再发现未关闭的重大静态问题。完整最终日志已读取：三份语法检查退出 0、内置 self-check 通过、该 probe 目录两套全部 selfcheck 共 41/41、零跳过、命令退出 0。Windows / PowerShell 原生链路仍未执行，产品 npm test 未运行。第 2、4、6、7 节保留首次发现及各快照当时状态，待补事项以第 8 节更新为准；历史未捕获哈希不追填。

## 1. 范围、基线与证据边界

- 工作树：[t194-probe-pid-r4](/data/qt-phase3/eac/wt/t194-probe-pid-r4)。本轮两次实际执行 `git rev-parse HEAD` 均得到 `06dff419c671a0826f94c87106fa0973c45db8ba`，分支为 `t194-probe-pid-r4`。
- 审查对象：[enum-top-level-windows.ps1](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/enum-top-level-windows.ps1)、[first-window-ab.mjs](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.mjs)、[first-window-ab.selfcheck.mjs](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.selfcheck.mjs)、[first-window-ab.review.selfcheck.mjs](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.review.selfcheck.mjs)。前三份在任务前已有未提交修改，第四份由 lead 新增并继续修改。
- [判读说明文档](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-windows-first-window-ab-probe.md)处于 lead 编辑中，按授权排除于本轮中途文档审查。
- 本机 `command -v pwsh` 无输出；本轮没有执行 PowerShell、C# Add-Type、Win32 P/Invoke 或真实 Windows 枚举。下文“源码修订已复核”不能解释为“Windows 已验证”。
- 本次只读检查确认 `/data` 对普通用户的 available bytes 为 0；文件系统 free bytes 为 793460736，不能把保留块当成普通用户可用空间。没有安装、构建、清理或触碰现有 GUI。

## 2. 独立静态发现（按严重性）

### P1 / F1：OrderedDictionary 整数 PID 被解释为位置索引（lead 已修源码，原生未验证）

首次快照在 PS1 原第 154、156、162、186 行使用 `$selected = [ordered]@{}`，随后以 `[int]PID` 下标读写。PowerShell 的 OrderedDictionary 整数下标选择 `Item(int index)` 而非 `Item(object key)`；空集合第一次写入正常正 PID 即越界，且 `$ErrorActionPreference = 'Stop'` 导致生成快照前中断。

静态复现输入（未在本机执行）：`$s = [ordered]@{}; $s[[int]12345] = 0`。这不是本轮新增缺陷，但会使真实 Windows 探针不可用；替换外部枚举器的 Node 行为测试无法覆盖。

随后回读最新 PS1，[第 159 行](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/enum-top-level-windows.ps1:159)已改为 `$selected = @{}`，整数 PID 走 Hashtable 键语义。源码层关闭；Windows PowerShell 5.1 / PowerShell 7 原生执行仍未验证。

### P1 / F2：忽略 EnumWindows 失败可把不完整枚举标成可用（lead 已修源码，原生未验证）

首次快照在 PS1 原第 105–143 行丢弃 `EnumWindows(...)` 返回值并无条件 `return found`。当 API 返回 false 时，空列表可被写成 schema 3 的 `windows: []` / `windowCount: 0`，JS 接受为 `available: true`，使 `--require-enumerator` 对失败枚举放行；若失败前已收集部分窗口，还可能据不完整集合产生确定结论。

复现条件（未原生执行）：`EnumWindows` 返回 false，不调用回调或只收集部分窗口。官方接口约定 false 为失败，应读取 `GetLastError`；当前回调始终返回 true，不存在主动正常中止的分支。

随后回读最新 PS1，[第 105 行](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/enum-top-level-windows.ps1:105)保存 `bool enumerated`，[第 143 行](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/enum-top-level-windows.ps1:143)检查 false，并在返回集合前抛 `Win32Exception`。源码层关闭；原生失败注入未执行。

### P2 / F3：schema 3 校验遗漏 className，近似有效坏快照仍可导出 absent（初版尚未关闭）

位置：[JS 第 465 行](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.mjs:465)开始的快照校验，窗口项只检查正整数 `pid` 与布尔 `visible`；未要求 `className` 有效。静态输入：

```json
{"schemaVersion":3,"rootPid":100,"depthLimit":6,"treeTruncated":false,"processes":[{"pid":100,"depth":0}],"windowCount":1,"windows":[{"pid":100,"visible":true,"ownerHandle":"0"}]}
```

在 `rootPid=100`、默认 depth 6 的调用中，此输入通过当前校验并得到 `available: true`。随后 [JS 第 260 行](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.mjs:260)将缺失类名默认成空字符串，归入 `unknown-class`，最终 [第 351 行](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.mjs:351)返回 `absent`，违反“schema 3 无效快照不得被当成 absent”。以上为控制流推导，按要求未新运行测试。

现有 malformed fixture 仅把整个 payload 改成 `{}`，不足以覆盖这一近似有效快照。建议对必需窗口身份字段校验，或对不可读取类名保守输出不确定；本审查者未改实现或测试。

### P2 / F4：中断后原始 arms 记录仍保留旧 lastState（初版尚未关闭）

位置：[JS 第 624 行](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.mjs:624)枚举中断分支只设置 `record.enumerator` 和 `samplesTruncated`；未清空此前在第 648 行设置的 `record.mainWindow.lastState`。[第 951 行](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.mjs:951)把 records 原样保存为 `payload.arms`，只有第 960 行对 `payload.verdicts[].mainWindowLastState` 置 null。

复现输入：现有 review 测试 `mode='partial'`，第一臂第一个样本 visible，第二次枚举 `status: 1`，另一个臂正常。按当前控制流，汇总最终态为 null、退出 3，但 `payload.arms[0].mainWindow.lastState` 仍是旧 `visible`。现有 [review 第 125 行](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.review.selfcheck.mjs:125)只断言汇总值，未验证原始臂记录。建议使原始最终态同步失效，历史证据保留在 samples；本轮未重复执行此用例。

## 3. 已核对的行为边界和覆盖限制

- JS 当前身份解析仅保留真实 `child.pid`；同名后代、直接子进程不能晋升主窗。精确 Qt 主类、`ownerHandle == 0`、绑定 child PID 三项合取才进入主窗候选。
- 缺失/无效 `ownerHandle` 返回 null，不默认 0；压缩窗口保存规范化后的 ownerHandle。非零 owner 不因 ownerPid 为 0 被提升。
- 成功采样会写 `record.enumerator.available: true`；最终 `--require-enumerator` 采用 `some` 检查任一臂失败/采样中断，而非只有所有臂失败才拒绝。
- 进程树深度与整站 0 窗标记保留；`responsiveness().painting` 恒为 `unknown`。这些不是截图或绘制验证。
- 初版 7 项新增行为测试执行真实 CLI、子进程、采样和 JSON 写入，但 fixture 修改 `process.platform` 并替换 `powershell.exe` 的 spawnSync 返回；没有运行 PS1 和 user32。部分旧检查仅是源码正则。
- lead 后续新增的两项原生边界检查明确标为 source guards，只能检查源码形状，不能提供 PowerShell/C# 原生语义或 Win32 失败注入的执行证据。

## 4. 原始日志逐轮核读

以下三个文件均由本轮 `read` 完整读取。它们没有嵌入完整执行 argv、systemd unit、实际进程退出码、逐轮 HEAD 或源码 SHA-256；不能以当前文件哈希追认历史输入。lead 交接称三轮均位于上述 HEAD；本轮实际 HEAD 与之相同，但日志本身不足以独立证明历史工作树内容。

| 轮次 | 原始日志 | 日志实际结果 | 判定与证据缺口 |
| --- | --- | --- | --- |
| R0 环境失败 | [t194-review-red.log](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t194-review-red.log) | tests 1 / pass 0 / fail 1 / skipped 0，33.602477 ms；Node v26.13.1；`EACCES: permission denied, open` 新增 review 测试 | 测试文件装载失败，不计行为红灯。lead 说明创建时 0600；日志证明 EACCES，不含当时 mode。完整包装命令、退出码、当轮源码 hash 待补。 |
| R1 真实红灯 | [t194-review-red-behavior.log](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t194-review-red-behavior.log) | tests 7 / pass 0 / fail 7 / skipped 0，5671.335442 ms | 7 项均为 AssertionError，覆盖身份、helper 误授权、owner 规范化、成功 available、保存 owner、中断证据、坏 JSON 快照。属于真实行为红灯。完整命令、进程退出码、当轮源码 hash 待补。 |
| R2 修复后绿灯 | [t194-review-green.log](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t194-review-green.log) | tests 38 / pass 38 / fail 0 / skipped 0，8295.832636 ms | 两套共 38 项的日志绿灯；仅报告已读取的既有输出，本审查者没有重跑。不能覆盖其后新增的 2 个 source guards、原生边界修订或上述两项 P2。完整命令、进程退出码、当轮源码 hash 待补。 |

测试命令的预期主体分别为 `node --test reports/t188-evidence/first-window-ab.review.selfcheck.mjs` 与两套 selfcheck 的组合；这只是待核对主体，不是日志保存的精确执行命令，不冒充已取得完整命令证据。

### 资源硬限制及执行隔离

三份日志首行均实际记录：`cpu.max='50000 100000'`、`memory.max='402653184'`、`memory.swap.max='0'`、`pids.max='64'`。对应 CPU 50%、内存 384 MiB、禁用 swap、最多 64 tasks，与 lead 描述一致。

lead 交接还说明各轮使用 systemd 瞬态服务、`CPUQuota=50%`、`MemoryMax=384MiB`、`MemorySwapMax=0`、`TasksMax=64`、`RuntimeMaxSec=60/90`，uid 65534，并共享 [verify.lock](/data/qt-phase3/logs/verify.lock) 的 flock。本轮未启动服务或测试。三个日志只证明上述四个实际 cgroup 值；逐轮 unit 名、精确 RuntimeMaxSec 映射、flock/uid 与实际退出码需由 lead 补原始命令/元数据。

### 失败与流程偏差

1. R0 新文件权限造成 EACCES，行为测试未装载；必须与 R1 真实红灯分开。
2. 交接称修复权限为 0644，但本轮 `stat` 实测 review 测试及三份日志均为 0654；本轮未 chmod。当前能读文件不证明 R0 当时权限。
3. 三份日志缺逐轮命令、HEAD、源码 hash 和显式退出码，是追溯缺口；下节当前/备份哈希不能代替这些缺失事实。
4. 官方资料工具先因多 provider 未选定、再因结果不能 JSON 序列化失败；后改用只读 Python urllib HTTP 获取两页正文成功，未写额外文件。过程中的首次官方引文没有有效工具引用，应以本文列出的官方 URL 和后续成功获取的正文为准。
5. 原生风险在 38/38 日志后被发现并修订，旧绿灯不可延伸背书后续修订。lead 最终语法、内置 self-check、全 probe 目录套件结果待追加。

## 5. 文件指纹与时间对应关系

### S0：本轮初次实际读取/指纹（原始 P1 仍在）

HEAD：`06dff419c671a0826f94c87106fa0973c45db8ba`。

| 文件 | SHA-256 |
| --- | --- |
| [PS1](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/enum-top-level-windows.ps1) | `b3a28dd1e376e1f47ee073613a265d2e00813df17045ad6f8bb81043a4720946` |
| [JS 探针](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.mjs) | `deb3e636ebd9b89c14d8fa8e84fea0cde603e708349fc3a298ebe1ac7a7f0ce5` |
| [原 selfcheck](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.selfcheck.mjs) | `a4c7671ff67a95cd7018653931b949211de471ead7433ad5fb8a1540cc33f95e` |
| [review selfcheck（7 项）](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.review.selfcheck.mjs) | `9eb717c1f141c9f4cdf962f41fa5825ccbb31eb98eb2e32b66e2c3abfa884fb4` |

### S1：lead 修订原生边界后，本轮再次实际读取/指纹

HEAD 未变。PS1 为 `bc60dbd877a8418bef73c47ed2dc776943610d82281b9c4977645f3f6e86c3e8`；review selfcheck（新增 2 项 source guards）为 `f95e3276b37d3f5235c92d36ff80b2a3737347fc008f93a75f787503bf95661e`。JS 探针与原 selfcheck 仍为 S0 哈希。本文 P2 是对该 JS 快照的结论；并发后续修订必须单独复核和记录。

### 只读核对的原始备份（不等于完整测试轮快照）

[备份目录](/tmp/t194-before-9xy4yurj)存在，三个直接文件的 SHA-256：

- [enum-top-level-windows.ps1](/tmp/t194-before-9xy4yurj/enum-top-level-windows.ps1)：`b3a28dd1e376e1f47ee073613a265d2e00813df17045ad6f8bb81043a4720946`。
- [first-window-ab.mjs](/tmp/t194-before-9xy4yurj/first-window-ab.mjs)：`cae7a5ba87f1f1c1fff7d90233e9e0632f91590caadd0281769d93c2c891704a`。
- [first-window-ab.selfcheck.mjs](/tmp/t194-before-9xy4yurj/first-window-ab.selfcheck.mjs)：`f8dc0d47c350e3206ae0d3805691291cfdca1c0bb27fe46f6b4ab6a50e3de746`。

原始日志 SHA-256：

- [R0](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t194-review-red.log)：`93cc060ded63627f8e460c433ac2bc2777a28343a45dfa49959741761697a36f`。
- [R1](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t194-review-red-behavior.log)：`58e82ee1be2b6dea44f9fd0cc6e950f800768f734fda9c0045721e8af7883236`。
- [R2](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t194-review-green.log)：`2f14c289cfb0d5aa1890e5e9377669c09861de43b2b934c813098d3aabb2ec90`。

日志文件系统 mtime：R0 `2026-11-30 22:27:57.035714352 +0800`；R1 `22:29:22.426395825 +0800`；R2 `22:37:05.008617980 +0800`。mtime 只用于定位，不作为运行起止时间证明。

## 6. 本轮实际命令与待补记录

本轮只读命令主体：`pwd`、`git rev-parse HEAD`、`git status --short --branch`、限定三文件的 `git diff` / `git diff --stat`、`df -h /data`、三个仓库标志文件的 `test -f`、限定四源码及三日志的 `sha256sum`、限定文件的 `stat`、`command -v pwsh`，以及 Python 对已给定备份路径计算 SHA-256 / `os.statvfs('/data')`。各 bash 工具返回均为 exit 0；`command -v pwsh` 的无匹配按预期处理，并非证明存在 PowerShell。另用 Python urllib 只读获取两页官方说明，exit 0。没有把这些轻量取证命令当测试轮执行。

官方语义依据（本轮成功获取正文；未执行对应原生代码）：

- [PowerShell about_Hash_Tables：整数索引与 object 键重载](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_hash_tables?view=powershell-7.6)。
- [Win32 EnumWindows：返回值与 GetLastError](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-enumwindows)。

S1 初版时待 lead 后续追加：各轮精确 systemd/锁/降权命令、逐轮 HEAD/源码快照指纹和退出码；最终语法、内置 self-check、全部 probe 套件日志；P2 修订后的独立回读和对应哈希。S1 当时结论为：两项 P1 源码修订已静态复核，两项 P2 尚待处理；已有日志证明修复前 7 项行为红灯、随后 38 项日志绿灯，不能声称 Windows 或 PowerShell 原生链路已验证。

## 7. S2 补记：交付前并发修订回读

本轮交付前再次取指纹发现 lead 修改 JS 与 review selfcheck，故只读回读对应行，没有重复测试。

- F3：最新 [JS 第 473 行](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.mjs:473)要求 `typeof window.className === 'string'` 且 trim 后非空；此前缺失类名输入会走 `invalid-snapshot`，不进入 absent 判读。最新 [review 第 147 行](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.review.selfcheck.mjs:147)添加 `missing-class` fixture，并断言退出 3、无样本、原始最终态为空。源码层关闭；新增用例本审查者未执行。
- F4：最新 [JS 第 631 行](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.mjs:631)在枚举失败分支设置 `record.mainWindow.lastState = null`；最新 [review 第 131 行](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t188-evidence/first-window-ab.review.selfcheck.mjs:131)新增对 `payload.arms[0].mainWindow.lastState` 的 null 断言。源码层关闭；该加强断言本审查者未执行。
- S2 实际 HEAD：`06dff419c671a0826f94c87106fa0973c45db8ba`。PS1 SHA-256：`bc60dbd877a8418bef73c47ed2dc776943610d82281b9c4977645f3f6e86c3e8`；JS：`4b843d38b3d41161abfb237b9192ec703d1108e62ea7671f2571490aef622ff7`；原 selfcheck：`a4c7671ff67a95cd7018653931b949211de471ead7433ad5fb8a1540cc33f95e`；review selfcheck：`7b1df1355a7bc0657c190f77106ff4d5f434386e80108788c35ee59ccb5c4e64`。
- 与 S0 相比，review 测试由 7 项扩为 10 项：新增 missing-class 行为用例及 2 项原生源码守卫，另强化中断原始状态断言。旧 38 项日志不能代替最新 41 项执行证据；是否最新合计 41/41、最终语法和全目录套件结果均等待 lead 原始日志，不预填通过。

S2 当时结论：四项发现均已看到对应源码修订，本轮限定审查范围内未再发现未关闭的重大静态问题；不作全面无缺陷保证。当时尚待补的执行日志现已取得，见下一节；历史追溯和原生验证限制仍保留。

## 8. 最终补记：六轮记录闭合与完整最终验证

### 8.1 六轮索引

以下读取原始日志后记录。前三轮已在第 4 节完整记录；native-source 日志读取摘要、首项断言及末项失败栈，中间大段是重复源码回显，未将其误作原生执行。追加行为红灯与最终日志均完整读取。历史时间顺序为 R0 → R1 → R2 → R3 → R4 → R5。

| 轮次 | 原始日志 | 测试结果 | 分类 / 时限（lead 补述） |
| --- | --- | --- | --- |
| R0 | [review-red](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t194-review-red.log) | 0/1；EACCES 装载失败，不能计行为红灯 | 环境失败；60 s |
| R1 | [review-red-behavior](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t194-review-red-behavior.log) | pass 0 / fail 7 / skipped 0 | 7 项真实行为断言红灯；60 s |
| R2 | [review-green](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t194-review-green.log) | pass 38 / fail 0 / skipped 0 | 首次两套绿灯；90 s |
| R3 | [native-source-red](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t194-native-source-red.log) | pass 0 / fail 2 / skipped 0；127.458498 ms | F1/F2 的源码正则守卫红灯，仅静态；60 s |
| R4 | [review-additional-red](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t194-review-additional-red.log) | pass 0 / fail 2 / skipped 0；3181.243584 ms | F4 的 `visible !== null`、F3 的 `0 !== 3` 真实行为红灯；60 s |
| R5 | [review-final](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t194-review-final.log) | pass 41 / fail 0 / skipped 0；9807.994053 ms；`command-exit 0` | 三份语法、内置检查、两套完整 selfcheck；90 s |

R5 日志共 66 行，lead 已收齐后台任务并确认整体 exit 0；不存在待收的尾部。lead 已核对目录仅主探针及两份 selfcheck，因此这 41 项就是本次 probe 目录全部 selfcheck，并无另一个待运行的“全目录套件”。

### 8.2 实际命令与资源包装

R4 日志保存的精确 argv：

```sh
node --test --test-concurrency=1 '--test-name-pattern=mid-run|missing a class' reports/t188-evidence/first-window-ab.review.selfcheck.mjs
```

R5 日志保存的五条精确命令及结果：

```sh
node --check reports/t188-evidence/first-window-ab.mjs
node --check reports/t188-evidence/first-window-ab.review.selfcheck.mjs
node --check reports/t188-evidence/first-window-ab.selfcheck.mjs
node reports/t188-evidence/first-window-ab.mjs --self-check
node --test --test-concurrency=1 reports/t188-evidence/first-window-ab.review.selfcheck.mjs reports/t188-evidence/first-window-ab.selfcheck.mjs
```

五条命令各自 `command-exit 0`；内置检查输出 `self-check: all checks passed`；最后一条为 41/41。R5 同时实际打印 uid `65534`、Node `v26.13.1`、HEAD `06dff419c671a0826f94c87106fa0973c45db8ba`。这些为 lead 执行、本审查者逐行核读的日志证据，本审查者没有重跑。

R0/R1 运行 review 单文件，R2 运行两套文件，R3 运行两项 native source guards；对应完整历史 argv 未被这些旧日志保存，不虚构未捕获的筛选/并发 flags。lead 补述六轮共用的包装如下；`<unit>`、`<60/90>`、`<python-payload>`、`<log>` 为说明占位，不声称逐字恢复历史 Python 文本：

```sh
set -o pipefail
flock -w15 /data/qt-phase3/logs/verify.lock systemd-run --quiet --wait --pipe --unit=<unit> -p CPUQuota=50% -p MemoryMax=384M -p MemorySwapMax=0 -p TasksMax=64 -p RuntimeMaxSec=<60/90> -p User=nobody -p Group=nogroup -p WorkingDirectory=/data/qt-phase3/eac/wt/t194-probe-pid-r4 python3 -c <python-payload> 2>&1 | tee <log>
```

Python payload 先读当前 `/proc/self/cgroup` 下的实际限制并打印，再 `os.execvp` 对应 node argv。lead 已澄清下表的真实 unit 名不带时限数字；这些字段来自 lead 补述，不是旧日志内捕获的 unit 字段。

| 轮次 | systemd unit | RuntimeMaxSec |
| --- | --- | --- |
| R0 | `t194-review-red` | 60 |
| R1 | `t194-review-red-behavior` | 60 |
| R2 | `t194-review-green` | 90 |
| R3 | `t194-native-source-red` | 60 |
| R4 | `t194-review-additional-red` | 60 |
| R5 | `t194-review-final` | 90 |

六份日志均实际打印相同 cgroup 证据：CPU `50000 100000`，内存 `402653184`，swap `0`，pids `64`。只有最终日志另直接打印 uid；历史 uid/锁和 unit 配置来自 lead 交接，不把它们写成每份旧日志均已自证。

### 8.3 逐轮源码指纹的证据等级

- R0/R1：lead 确认修改前主 JS 为 `cae7a5ba87f1f1c1fff7d90233e9e0632f91590caadd0281769d93c2c891704a`，原 selfcheck 为 `f8dc0d47c350e3206ae0d3805691291cfdca1c0bb27fe46f6b4ab6a50e3de746`，PS1 为 `b3a28dd1e376e1f47ee073613a265d2e00813df17045ad6f8bb81043a4720946`。本轮实际计算的备份哈希与之对应；不能由备份证明当时新增 review 测试字节。
- R2：lead 确认主 JS 为 `deb3e636ebd9b89c14d8fa8e84fea0cde603e708349fc3a298ebe1ac7a7f0ce5`、原 selfcheck 为 `a4c7671ff67a95cd7018653931b949211de471ead7433ad5fb8a1540cc33f95e`、PS1 仍为 `b3a28dd1e376e1f47ee073613a265d2e00813df17045ad6f8bb81043a4720946`；本审查 S0 实测与之对应。R0/R1/R2 当轮 review 测试哈希未即时捕获，明确保留缺口；S0 的 review 哈希不追认为历史当轮哈希。
- R3：日志回显 PS1 中旧 `[ordered]` 写法和忽略 EnumWindows 返回值；没有 source-manifest，不倒填全套当轮源码哈希。
- R4：原始日志内 source-manifest 实际记录主 JS `deb3e636ebd9b89c14d8fa8e84fea0cde603e708349fc3a298ebe1ac7a7f0ce5`、review `7b1df1355a7bc0657c190f77106ff4d5f434386e80108788c35ee59ccb5c4e64`、原 selfcheck `a4c7671ff67a95cd7018653931b949211de471ead7433ad5fb8a1540cc33f95e`、PS1 `bc60dbd877a8418bef73c47ed2dc776943610d82281b9c4977645f3f6e86c3e8`。
- R5：原始日志内 source-manifest 与 S2 四个源码哈希完全一致，并额外记录判读说明文档 `3ed4f303b038aae35aa02c1ce0060bb5c08cc48dfa4e5101a70102d12a7a5669`。本轮最终 `sha256sum` 再次得到相同五个值；未审中途文档内容。R5 的实际 HEAD 为上述 `06dff419...`；其余历史轮 HEAD 由 lead 确认为同一值，旧日志未嵌入该字段，不伪装同等级证据。

### 8.4 追加日志 SHA-256

- [native-source-red](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t194-native-source-red.log)：`de52734f3e6e4dd09cf2f3ec603250885891ecf6b0acda84491cde832fced2de`。
- [review-additional-red](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t194-review-additional-red.log)：`6d5f3b552ad8391f650aa2fbefd95e59d5971217c19ee5a0148f4b75a5a55bf5`。
- [review-final](/data/qt-phase3/eac/wt/t194-probe-pid-r4/reports/t194-review-final.log)：`c540a95b7d559b226665abf585df819a883774247bc94d2d44056b34980195db`。

### 8.5 未执行项与最终结论

产品 `npm test` 未运行：最终日志明确记录 pretest 必须构建、`/data` available bytes 0、`node_modules_present: false`；没有为此安装或构建。lead 补充本机无 pwsh / powershell / dotnet / mono / csc，PowerShell 原生语法解析、C# 编译及 Win32 枚举均未执行。源码守卫通过和 Node fixture 通过都不能替代 Windows 验证。

权限历史按实记录：R0 0600/EACCES 为 lead 说明及日志共同界定；中途源码/日志 stat 为 0654，本报告写入后已仅将报告本身归 0644。最终 lead 补充：五份源码/说明文件已执行 chmod 0644 并以 stat 确认，内容哈希不变，set -e 下 `git diff --check` 通过；本报告权限将在完稿后由 lead 最后检查。lead 同时确认未改产品源码。这些为 lead 检查，本审查者未重复执行。

最终独立结论：原 2 项 P1 和 2 项 P2 均已完成源码修订回读，限定范围内没有未关闭的重大静态问题；完整最终日志支持该目录两套 selfcheck 41/41、零失败、零跳过，三语法检查与内置检查退出 0。保留原生验证未执行及历史部分哈希/命令未捕获的限制。无提交、推送、磁盘清理或 GUI 服务变更。报告最终文件哈希由交付消息给出，避免自引用。
