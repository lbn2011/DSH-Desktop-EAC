# t173 — Windows 候选包、快捷方式首窗与卸载数据保留：预检结论（未执行交互验收）

日期：2026-11-28（+08:00）
任务：t173（kind=work，round 1，attempt 1，`98ab7637-f33b-427a-9527-f7f44cc2dcad`）
工作树：`/data/qt-phase3/eac/wt/t141-lock`（分支 `phase3/t141-lock`，HEAD `5bf46b6b3d0fb5e02a63b2cb3b3444b31a62a7cf`，父 `8ce64c4`）
结论：**未执行**。两条硬先决同时不满足 —— 没有已授权的 Windows 交互测试环境（P1），也没有 `5bf46b6` 对应的完整候选包、且本机无法产出（P2）。本报告交付：实际检查项与原始结果（§3–§5）、最小缺件清单（§8）、环境就绪后可直接执行的验收步骤（§6）、未执行项（§7）。

## 1 结论

| 先决 | 要求 | 实测 | 判定 |
| --- | --- | --- | --- |
| P1 环境 | 已授权的 Windows 10/11 x64 **交互**测试环境（专用测试用户 / 独立可恢复），能实际双击 `.lnk` 并观察可见窗口 | 本机为 Linux 开发机，无 Windows、无 wine、无本地虚拟机；团队既有记录里唯一的 Windows 执行面是 GitHub 托管 `windows-2022` **无交互桌面**的 CI runner | **不满足** |
| P2 制品 | `5bf46b6` 的完整候选包（真实 Qt 运行库 + 真实 node.exe，非 KB 夹具、非旧 setup） | 仓内与临时目录均无 `5bf46b6` 候选；现存唯一 Windows 安装包是 t140 旧包（合同明令禁止当新候选）；本机缺 5 类构建输入中的 4 类 | **不满足** |

因此本任务不产出任何 Windows 实机结论：**安装 0 次、快捷方式首窗 0 次、卸载 0 次、用户数据前后比对 0 次**。凡涉及「首窗是否可见」「卸载是否保留用户数据」的判断，仍停留在 t164–t172 记录的「Linux 交叉编译 + 生产语句静态执行」级别，不得据此声称实机可用。

## 2 固定候选的身份（可核对部分）

| 项 | 值 |
| --- | --- |
| 提交 | `5bf46b6b3d0fb5e02a63b2cb3b3444b31a62a7cf`（父 `8ce64c4`），本轮未改动产品代码 |
| `dsh-desktop/installer/windows/build.mjs` | `efacaffb3ecf8e0037f8eb99086297c0f02077ff264c058e220fef2c41f3b317` |
| `dsh-desktop/installer/windows/installer.nsi` | `d77c04c0a624eaddfb3433dfe29c3f6b018aeaa22f7e7bfd3621c918a782145e` |
| `dsh-desktop/installer/windows/launcher.nsi` | `aa5bc51f828e17f8715491f8f947e34183ebb4e378bdf8dca9a119c40ec11e10` |
| `dsh-desktop/scripts/qt-artifacts.lock.json` | `b6395029d912c4a3882b6757286168e1a84c4ed2e14d0e81ecf57d5855539dba` |
| 锁 provenance | `appRepository lbn2011/dsh-qt-app`、`appCommit 1991826503f066ed26ab514bb6464ac24e090f0b`、`appVersion 0.1.0`、`addonRepository lbn2011/dsh-qt-napi`、`addonCommit 87084a6901297a4fe9af997d4b8cdf9d829b0f67`、`testRun 45888369016`、`buildRun 45888369048`、`pluginRun 45888369048` |
| 载荷产品版本 | `dsh-desktop/package.json` → `6.1.0`（`build.mjs` 的 `--version` 默认来源） |

`build.mjs` 的 sha256 与 t169 / t170 / t172 独立记录中的 `efacaffb…` 一致 → 配方在本轮未漂移。注意：`5bf46b6` 只改 EAC 侧卸载器与测试，Qt 载荷（app/addon/plugin）仍由上面的锁钉住，所以「候选包」的差异只在安装器与所有权记录。

## 3 已授权 Windows 交互环境核查（实际做过什么）

| 检查 | 命令 / 位置 | 结果 |
| --- | --- | --- |
| 本机是否有 Windows 执行能力 | `command -v wine wine64` | 无输出（无 wine，也无 wine64） |
| 是否有本地 Windows 虚拟机/远程入口记录 | `grep -rilE "win(11\|10\|dows)[ _-]?(虚拟机\|测试机\|host\|box\|desktop)\|qemu\|virt-manager\|virsh\|vnc\|rdp\|winrm" reports/ /data/qt-phase3/logs /data/qt-phase3/out` | 命中 `t110-remote-verification.md`、`t119-remote-verification.md`、`out/t138-windows-linux-acceptance.md`，三者均为 **GitHub 托管 runner**（`windows-2022`）上的 CI 作业，不是可交互桌面；无任何 RDP / WinRM / VNC / 本地虚拟机记录 |
| 既有 Windows 验收口径 | `out/t138-windows-linux-acceptance.md` 首段 | 原文写明「未在真实 Windows 上安装/启动/卸载」 |
| 共享锁与预算 | `ls /data/qt-phase3/logs/verify.lock`、`df -h` | 锁存在（0 B）；`/data` 20G 已用 18G、**可用 1.2G**；`/dev/shm` 可用 1.6G |

合规边界（明确未做）：**没有**搜索任何凭据、**没有**扫描网络、**没有**尝试连接任何主机、**没有**触发 CI（需 push，已禁止）。

## 4 候选包与构建输入盘点

| 需求 | 状态 | 证据 |
| --- | --- | --- |
| `5bf46b6` 的现成候选包 | **无** | `find /dev/shm /var/tmp -maxdepth 3 -name "*Setup*.exe"` → 0 命中；仓内 `find . -name '*.exe'`（排除 node_modules）只有 1 个命中，是第三方资产 `third_party/dsh-dpx/assets/windows/DSH DeepSeek Harness Desktop.exe`（上游 dpx 资产，不是本配方的候选包） |
| 旧包（**禁止当新候选**，仅登记身份） | 存在 | `/data/qt-phase3/tmp/t140/out/EAC-Qt-Windows-x64-test-1991826-Setup.exe`，208,941,124 B，SHA-256 `4288d4102e07840e802516382f0f249718d243a9525ee6819d1905f94b5b2d6d`（t75 另有 235,810,140 B 包，其 `stage/` 下已无 `.exe`） |
| 编译后的运行时树（staging `--runtime-root`） | **缺** | `dsh-desktop/lib` 有 51 个 `.ts`、仅 2 个 `.js`；`dsh-desktop/scripts/desktop-launch.js` **不存在** → 按 t161 的启动闭包判据，装配会直接拒绝 |
| `dsh-desktop/node_modules` | **缺** | `ls -d dsh-desktop/node_modules` 无输出（仓根有 `?? node_modules`，但不是载荷要求的路径） |
| `dsh-desktop/vendor/{node,npm,pnpm}` | **缺** | `dsh-desktop/vendor` 不存在 |
| Qt windows-x64 三件 | 存在（需重新校验） | `/data/qt-phase3/tmp/t66/cache/windows-x64/app/dsh-qt-app.exe` 363,520 B、`addon/qt-bridge.node` 449,536 B、`plugin/deepseek-ai-dsh-qt-app-0.1.0.tgz` 603,582 B（t66 期缓存，与当前锁的 provenance 不同批，sha256 需按锁重新核对或重新 fetch） |
| Qt 部署运行库（windeployqt 输出 + `qt-runtime-manifest.json`） | **缺，且本机不可能产出** | `command -v windeployqt` 无输出；`find /data/qt-phase3 -name "windeployqt*"` → 0。windeployqt 是 Windows 工具，Linux 上无对应物 |
| 真实 `node.exe` / `vc_redist.x64.exe` / licenses 文本 | **缺** | `find /data/qt-phase3 -maxdepth 5 -name "node.exe" -o -name "vc_redist.x64.exe"` → 0；前序轮次只用 KB 级夹具字节（MZ 头 + 填充） |

## 5 为什么本轮不能退而求其次

| 替代方案 | 为何不行 |
| --- | --- |
| 用 t140 / t75 旧 Setup 当候选 | 合同明令禁止；且旧包不含 `5bf46b6` 的卸载器修复（记录头识别、父链守卫、单句柄两遍），装了也证明不了本轮对象 |
| 用 KB 级夹具载荷编译出的包 | 合同明令禁止「KB 夹具作为新候选」；夹具里 Qt 运行库是 MZ/gzip 占位字节，Windows 上必然起不来，首窗与卸载都无从观察 |
| 用 wine 跑安装器 | 本机无 wine；即便有，也不满足「实际点 `.lnk` 并观察可见窗口」的验收口径，属另一类证据 |
| 用 GitHub Actions `windows-2022` | 需要 push（禁止）；且 runner 无交互桌面会话，无法双击 `.lnk`、无法观察窗口，只能跑无头断言，正是 t110/t119/t138 已有的那种证据 |
| 只跑 Linux 交叉编译 + 7z 归档检查 | 那是 t164–t172 已交付的证据类别，不能替代「安装 / 首窗 / 卸载 / 用户数据保留」的实机结论 |

## 6 环境就绪后可直接执行的验收步骤（命令级，本轮未执行）

前置：一台**已授权**的 Windows 10/11 x64 交互测试机 + 专用测试用户（建议非管理员账号 `eacqa`）+ 可恢复快照（Hyper-V checkpoint 或系统还原点）+ 与 Linux 开发机的既有传输通道（由用户/队长提供入口，我不自行搜索凭据）。

| 步 | 动作 | 记录字段 | 预期 |
| --- | --- | --- | --- |
| S0 | 传输候选包；两端核对哈希：Linux `sha256sum <Setup>.exe`、Windows `certutil -hashfile <Setup>.exe SHA256` | 两侧哈希、包大小、构建提交 `5bf46b6` | 两侧一致 |
| S1 | 建立用户数据哨兵：`Get-ChildItem -Recurse $env:USERPROFILE\.dsh \| Get-FileHash`；`%APPDATA%\Deepseek Harness EAC` 同理；并在 `%USERPROFILE%\.dsh` 写入 `sentinel-user-dsh.txt`；若设自定义 `DSH_HOME`，同样快照 | 三处路径的文件清单 + 哈希 + 时间戳 | 快照基线留存 |
| S2 | 双击 Setup 安装；记录五个页面（欢迎/许可/目录/安装/完成）与默认目录 | 页面语言、默认 `C:\Program Files\EAC Qt`（含空格）、vc_redist 返回码（0/1638/3010/5100）、耗时 | 安装成功；默认路径带空格仍可写 |
| S3 | **首窗**：在测试用户桌面双击 `EAC Qt.lnk` | ① 右键属性「目标」应为 `C:\Program Files\EAC Qt\EAC-Qt.exe`、「起始位置」为安装目录；② `Get-CimInstance Win32_Process` 进程树 `EAC-Qt.exe` → `node.exe` → 命令行含 `desktop-launch.js` 与 `--node`；③ `Get-Process \| Where-Object MainWindowTitle` 与截图；④ 首个可见窗口耗时；⑤ 退出码 | 目标不是 `.js`；进程树与既有验证流程一致；**有可见窗口** |
| S4 | 退出后比对 S1 快照 | `.dsh` / `%APPDATA%\Deepseek Harness EAC` / 自定义 `DSH_HOME` 的新增与修改清单 | 允许新增；**不得删除既有文件**（哨兵必须仍在） |
| S5 | 卸载：设置 → 应用 → EAC Qt → 卸载（或 `C:\Program Files\EAC Qt\Uninstall.exe`） | 是否出现「未删除任何文件。安装记录与注册表项均已保留」类提示；删除条目数；`$R5`/`$R6` 相关提示 | 不出现校验拒绝提示（若出现即 blocker，说明记录被判不合格） |
| S6 | 卸载后比对 | 安装目录残留（应只剩空目录或不存在）；`.eac-qt-owned.txt` 是否被删；注册表 `Software\com.deepseek.dsh.desktop` 与 `…\Uninstall\com.deepseek.dsh.desktop` 是否清除；S1 三处哨兵逐字节仍在 | 自有文件清空、用户数据零丢失、注册表清理干净 |
| S7 | 反例（推荐）：安装后 `mklink /J "C:\Program Files\EAC Qt\dsh-desktop\assets" "%USERPROFILE%\.dsh"`，再卸载 | 是否跳过该子树、是否保留记录与注册表、哨兵是否被删 | 跳过并保留元数据；用户目录**一个文件都不能少** |

每步需留「预期 / 实测 / 证据路径（截图、日志、PowerShell 输出）」三列；本报告只填了「预期」，实测列留空——因为一步都没执行。

## 7 未执行项（明确清单）

1. 未在 Windows 上安装候选包（0 次）。
2. 未双击快捷方式、未观察可见窗口、未记录进程树与首窗耗时（0 次）。
3. 未执行卸载、未做用户数据前后比对、未做 junction 反例（0 次）。
4. 未构建新候选包（缺 §4 的 4 类输入）。
5. 未推送、未签名、未发布、未覆盖任何旧交付（t140 / t75 包原样未动）。
6. 未联网下载工件、未搜索凭据、未扫描网络、未触发 CI。

## 8 最小缺件清单（谁补什么）

| # | 缺件 | 归属 | 补齐后可做的验收 |
| --- | --- | --- | --- |
| 1 | 已授权的 Windows 10/11 x64 交互测试机（专用用户 + 快照 + 既有连接入口） | 用户 / 队长提供入口，我不搜索凭据 | §6 全部步骤 |
| 2 | 真实 Windows Qt 部署产物（`windeployqt` 输出目录 + `qt-runtime-manifest.json`） | 需在 Windows 上执行 `windeployqt` | staging `--qt-runtime` 输入 |
| 3 | 真实 `node.exe`（钉版本 + sha256）、`vc_redist.x64.exe`、licenses 文本 | 固定输入锁 `--inputs` | staging 固定输入 |
| 4 | 编译产物：`dsh-desktop/lib/**/*.js`（tsc 输出）、`dsh-desktop/scripts/desktop-launch.js`、`dsh-desktop/node_modules`（含内核包）、`vendor/{node,npm,pnpm}` | 在开发机上 `pnpm build` + 依赖安装 | staging `--runtime-root` |
| 5 | 磁盘空间：`/data` 仅剩 1.2G，而 t140 包 209 MB、解出约 926 MB | 运维清理或改输出到独立盘 | 构建与解包 |

## 9 边界与合规声明

- 本报告**只**记录预检：环境、制品、输入、预算的实测状态；不含任何 Windows 实机行为断言。
- 未修改产品代码、未改 CI、未改配方；`git status` 除本报告外与任务开始时一致（预存 `?? node_modules` 与 t163/t165/t167/t169/t170/t172 未跟踪复审证据原样保留）。
- 重任务约束沿用：需要重活时用 `flock /data/qt-phase3/logs/verify.lock` + `systemd-run --scope -p CPUQuota=200% -p MemoryMax=4G`；本轮无重活（全部为只读检查），因此未占锁、未起 scope。
- 结论可直接用于决策：**在缺件 §8 的第 1、2、3、4 项被补齐前，任何「Windows 安装成功 / 首窗可见 / 卸载保留用户数据」的声明都不成立**，包括本轮之后可能出现的「已验证」措辞。
