# t188 — Windows「首窗不显示」的单变量 A/B 探针（已核查，未在 Windows 上运行）

日期：2026-11-29 ｜ 分支 `phase3/t188-first-window-probe` ｜ 基线 `0e0e947`（t187 校正版报告）
目标产物：`t182/t183` 候选（Setup `219 377 108 B`，sha256 `3986bb80…`）
性质：**只读诊断工具的交付**。不装插件、不启服务、不改产品代码、不重打安装包、不推送、不向用户追加任何采集要求。

---

## 0. 一句话结论

本机**没有**可用的 Windows 执行环境（见 §1），因此 t188 交付的是**一个已经核查过、可以直接在授权 Windows 机器上跑的单变量 A/B 探针**，外加一条**本机实测的静态结论**：交付的 `dsh-qt-app.exe` 是 **PE `subsystem 3`（CONSOLE）**，所以 `windowsHide` 只决定它**有没有控制台**，不决定 Qt 主窗显不显示——这一点把 t187 的候选 A 拆成了两个可以分开检验的子命题，而探针正是用来分开它们的。**探针在 Windows 上跑出任何结果之前，本报告不对「首窗为什么不见」下任何结论。**

> **t189 更正（2026-11-29）**：上面「所以 `windowsHide` 只决定它**有没有控制台**，不决定 Qt 主窗显不显示」**不成立，已撤回**。
> Node v22.19.0 依赖的 libuv 1.51.0 `src/win/process.c`：`:1023` **无条件**设 `STARTF_USESHOWWINDOW`；`:1044-1048` 在 `HIDE`/`HIDE_GUI` 时把 `startup.wShowWindow` 设成 **`SW_HIDE`**（注释原文 *"Use SW_HIDE to avoid any potential process window"*）；`:1034-1041` 才是**有条件**的 `CREATE_NO_WINDOW`（无继承 stdio 时）。Node `src/process_wrap.cc:311-320` 把 `windowsHide:true` 映射为 `UV_PROCESS_WINDOWS_HIDE`，即**两条路都走**。Node 文档 `doc/api/child_process.md:206-207` 只提 console，是实现比文档宽，不能拿文档措辞当实现。
> 因此 PE subsystem 3 只说明控制台那一半的形态，**推不出** GUI 窗口不受影响。详见 `reports/t189-windows-hide-semantics-audit.md` §1、§2。

---

## 1. 本机核查：为什么「未运行」不是省事，而是没有条件

| 检查 | 实测结果 |
| --- | --- |
| 内核 | `Linux RainYun-JMpM5x1H 6.12.38+deb13-amd64 x86_64` |
| `wine` / `wine64` | 不存在（`command -v` 无输出） |
| `pwsh` / `powershell` | 不存在 → **探针的枚举器在本机一次都没被真正执行过** |
| `x86_64-w64-mingw32-gcc` | 不存在（无法交叉编译 Windows 侧辅助程序） |
| `makensis` / `7z` | 存在（只与安装包有关，与本任务无关） |

结论：本机既跑不了 `dsh-qt-app.exe`，也跑不了探针依赖的 PowerShell 枚举器。**因此本任务不产生、也不声称任何 Windows 实机结果。**

---

## 2. 本机实测的静态结论（这些是跑过的，不是推断）

### 2.1 交付的 Qt 可执行文件是控制台子系统

在 Linux 上直接解析磁盘上已交付的 PE 头（不执行、不需要 Windows）：

| 文件 | 大小 | sha256（前 16 位） | machine | optional magic | **subsystem** | dllchars |
| --- | --- | --- | --- | --- | --- | --- |
| `/var/tmp/t183/members/dsh-desktop/vendor/qt/windows-x64/app/dsh-qt-app.exe` | 418 816 | `d4ceaf834ef5e37d` | `0x8664` x64 | `0x20b` PE32+ | **3 = IMAGE_SUBSYSTEM_WINDOWS_CUI** | `0x8160` |
| `/var/tmp/t182/qt/dsh-qt-app.exe` | 418 816 | `d4ceaf834ef5e37d` | 同上 | 同上 | **3** | `0x8160` |
| `/data/qt-phase3/out/t74-win-offline-kit/…/app/dsh-qt-app.exe`（旧构建） | 363 520 | `04b5f444a2ecc39d` | `0x8664` | `0x20b` | **3** | `0x8160` |

418 816 B / `d4ceaf83…` 与 `dsh-desktop/scripts/qt-artifacts.lock.json` 的 `windows-x64-app` 条目（`size: 418816`、`sha256: d4ceaf834ef5e37d31fe32f6180bdc9d324ddff09894f358e1d1a252062e4637`）**逐字节一致**，所以这不是「某个临时目录里的野文件」，就是候选里那一个。

**这条静态事实的推论（只到这里为止）：**

1. 一个 CONSOLE 子系统的进程被 `windowsHide: true` 创建时，Node 传的是 `CREATE_NO_WINDOW`：**它根本不会得到控制台**，而不是「得到控制台再藏起来」。
2. 不带该标志时，它**继承父进程已有的控制台**；只有当父进程自己也没有控制台时，Windows 才会**新开一个控制台窗口**（Win10+ 该窗口归 `conhost.exe`，不归子进程）。
3. 因此 `windowsHide` 改变的是「子进程有没有控制台」；**Qt 主窗是应用自己创建的**，`windowsHide` 既不会创建它也不会销毁它。t187 候选 A 里「`SW_HIDE` 覆盖首次 `ShowWindow`」若成立，机制必须是**父进程 `STARTUPINFO.wShowWindow = SW_HIDE`**，而不是 `CREATE_NO_WINDOW` 本身——这两者在现场无法从进程表区分，**必须靠探针**。

> **t189 更正**：本推论的前半句（「`windowsHide` 改变的是子进程有没有控制台」）**只覆盖了 libuv 的两处设置中的一处**，因此「`windowsHide` 既不会创建它也不会销毁它」这一否定**撤回**。libuv 1.51.0 `process.c:1044-1048` 在同一个 `UV_PROCESS_WINDOWS_HIDE` 下把 `startup.wShowWindow` 设为 `SW_HIDE`，而 Windows 会**忽略**进程首次 `ShowWindow` 的 `nCmdShow`、改用 `STARTUPINFO.wShowWindow`（`ShowWindow` 文档原文）；Qt 6.7.3 `QWindowsWindow::show_sys()`（`qwindowswindow.cpp:1867/1904`）传的是 `SW_SHOWNORMAL`。⇒ 主窗**被创建、但以隐藏状态显示**。
> 本推论后半句「机制必须是父进程 `STARTUPINFO.wShowWindow = SW_HIDE`，而不是 `CREATE_NO_WINDOW` 本身」**正确，保留**。剩余的经验问题只有一个：该进程**第一次** `ShowWindow` 是否就是主窗那一次（见 t189 §2.2）。

### 2.2 单变量的准确位置

| 侧 | 位置 | 内容 |
| --- | --- | --- |
| 源码 | `src/host/launcher.ts:154-159` | `const child = spawn(resolved.path, options.args ?? [], { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: ['pipe','pipe','pipe'], windowsHide: true })`；`windowsHide` 在 **`:158`** |
| 交付物 | 插件包 `…/plugin/deepseek-ai-dsh-qt-app-0.1.0.tgz` 内 `package/lib/host/launcher.js:104-109` | 同一调用，逐字节同形（`windowsHide: true` 在 `:108`） |
| 非变量（必须固定） | 同上 | exe 路径、`cwd`、`argv = options.args ?? []`（交付装配下为空）、三管道、`env = {...process.env, ...options.env}` |
| 另一处 `windowsHide` | `lib/desktop/boot-server.ts:214` | 那是**内核**进程的 spawn（`stdio: ['ignore','pipe','pipe']`），**不是** Qt 子进程，本探针不涉及 |

---

## 3. 探针与「单变量」的机器可查证明

交付三个文件（全部新增，不改任何产品代码）：

| 文件 | 行数 | 作用 |
| --- | --- | --- |
| `reports/t188-evidence/first-window-ab.mjs` | 700 | 编排器：复刻 `launcher.js:104-109` 的 spawn，两个臂只差 `windowsHide`；三管道全排空；轮询枚举；记录退出码与脱敏 stderr |
| `reports/t188-evidence/enum-top-level-windows.ps1` | 186 | Win32 枚举器：`EnumWindows`（**含隐藏窗口**）+ `GetWindowThreadProcessId` / `IsWindowVisible` / `GetClassName` / `GetWindowText` / `GetWindowRect` / `GetWindow(GW_OWNER)`，并用 `Win32_Process` 建 RootPid 的后代树 |
| `reports/t188-evidence/first-window-ab.selfcheck.mjs` | 189（12 例） | 可在**没有 Windows 的机器上重复跑**的核查套件 |

单变量不是口头承诺，是代码里的**硬前置**：

- `buildSpawnOptions()` 只从固定的 base 构造 options，`hide` 是唯一参数；`armSpawnOptions()` 用同一个 base 生成两臂。
- `optionsDifferOnlyInWindowsHide(a, b)` 把 `windowsHide` 摘掉后比对**其余全部内容**（含 cwd、stdio、以及**整个环境变量的键值摘要**）；不相等就不算 A/B。
- CLI 在真正 spawn 之前再验一次：不满足就 `refusing to run: the two arms differ in more than windowsHide` 并 `exit 2`。
- 自检里还有一条反向用例：只把环境改一个值，`optionsDifferOnlyInWindowsHide` 必须返回 `false`。

判读所需的分类规则（`classifyWindows`）：

- **Qt 主窗**：类名匹配 `^Qt[\w.]*QWindow`（`Qt652QWindowIcon` / `…QWindowToolSaveBits`），**或**窗口属于子进程本身而类名不在已知控制台类里（未来 Qt 改名不会被静默丢弃）。

> **t189 更正**：规则本身照旧有效，但**后果必须一起读**：由于「或窗口属于子进程本身…」这条兜底，`qtMain` 的实际语义是「**子进程拥有的、非控制台类的窗口集合**」，不是「主窗」。已实测：`Qt652QWindowToolSaveBits`、`Qt652QWindowPopupSaveBits`、`Qt652QWindowToolTip`、`Qt652QWindowDrag`、`MSCTFIME UI`、`IME`、空类名**全部**落进 `qtMain`；类名以 `Qt…QWindow` 开头但属**别的进程**的窗口也会落进 `qtMain`（正则 `:74` 无 `$` 锚）；而后代进程里**没匹配上**的窗口被记成 `console`（`:209-211`）。判读时不得把「`qtMain` 非空」当作「主窗存在」。详见 t189 §3。
- **Qt 辅助窗**：`Intermediate D3D Window`（Qt 的 D3D 合成辅助窗，不是主窗，单独归类避免误判）。
- **控制台窗**：`ConsoleWindowClass` / `PseudoConsoleWindow` / `CASCADIA_HOSTING_WINDOW_CLASS`，**或**窗口属于 conhost / OpenConsole / Windows Terminal 进程。
- **可见性从不作为过滤条件**：`visible:false` 的窗口照样记录——「窗口建了但没显示」正是候选 A 的预测。

---

## 4. 判读表（跑完之后怎么读，先写死，避免事后找解释）

| A/B 结果 | 读法 |
| --- | --- |
| 两臂都有可见 Qt 主窗 | `windowsHide` 与「首窗不显示」**无关**；现场症状另有原因（回到日志/装配路径） |
| ↑ **t189 更正：该行前置条件不足** | 本行只有在下述条件成立时才可读作「无关」：**恰好一个** 满足 `pid === childPid` ∧ `ownerPid === 0` ∧ 类名匹配 `^Qt\d*QWindowIcon$` 的窗口，且**它的** `visible === true`。原因：`classifyWindows` 的兜底分支（`first-window-ab.mjs:205-208`）会把子进程拥有的**任何**非控制台类窗口（`Qt…QWindowToolTip`/`…ToolSaveBits`/`MSCTFIME UI`/`IME`/空类名）记成 `qtMain`，一个可见的 tooltip 辅助窗就足以让本行触发。实测见 `reports/t189-evidence/classify-windows-audit.log.txt` 组 8。 |
| `true` 臂只有隐藏 Qt 窗，`false` 臂有可见 Qt 窗 | 支持**候选 A**：隐藏启动确实压掉了首次显示 |
| 两臂的 Qt 窗都**存在但 `visible:false`** | 支持**候选 A** 的更宽形式：窗口被创建、从未显示，且与 `windowsHide` 无强相关 |
| 两臂都**没有任何** Qt 类窗口（子进程却活着） | 支持**候选 B**：窗口根本没创建；此时看该臂 `stderr.lines` |
| `false` 臂出现控制台窗、`true` 臂没有 | 证实 §2.1 的子系统推论成立（说明探针确实改变了那一个变量），但**本身不解释** Qt 主窗 |
| 两臂 `stderr` 都为空且无窗口 | 证据不足；先确认枚举器可用（`enumerator.available`），不要当结论 |

---

## 5. 最小可执行命令（在授权的 Windows 机器上）

在候选安装目录下、用**仓库里的 Node**（探针只用标准库）：

```bat
set INSTDIR=C:\path\to\installed\EAC
node reports\t188-evidence\first-window-ab.mjs ^
  --exe "%INSTDIR%\dsh-desktop\vendor\qt\windows-x64\app\dsh-qt-app.exe" ^
  --cwd "%INSTDIR%" ^
  --env QT_PLUGIN_PATH="%INSTDIR%\dsh-desktop\vendor\qt\windows-x64\app\plugins" ^
  --env QML_IMPORT_PATH="%INSTDIR%\dsh-desktop\vendor\qt\windows-x64\app\qml" ^
  --env QML2_IMPORT_PATH="%INSTDIR%\dsh-desktop\vendor\qt\windows-x64\app\qml" ^
  --out "%TEMP%\t188-first-window-ab.json" ^
  --require-enumerator
```

三点必须知道：

1. **三个 Qt 环境变量要自己给**。交付路径上它们是**启动器桩**设的（`installer/windows/launcher.nsi:57-59`），探针直接 spawn exe、绕过了桩，所以必须补上，否则「没有窗口」可能只是找不到平台插件。
2. **不要用 `start` 之外的可见控制台去对比「控制台窗」**。探针自己是控制台程序，子进程会**继承**它的控制台，`false` 臂就不会新开窗（见 §2.1 推论 2）。想看到「新开控制台窗」这一情形，要从**没有控制台**的上下文启动探针（例如计划任务或 `start "" /b`）。这一条属于语义边界，不是缺陷。
3. `--require-enumerator` 让探针在枚举器不可用时**以 exit 3 失败**，而不是产出一份「什么都没看到」的假记录。

其它常用参数：`--hold-ms`（观察时长，默认 8000）、`--interval-ms`（采样周期，默认 250）、`--grace-ms`（关 stdin 后等退出的时间）、`--arg`/`--args`（普通 argv，默认空，与交付一致）、`--omit-arm`（多跑一个「不写 `windowsHide` 键」的第三臂）、`--plan`（只打印两臂的 spawn 形状、**不启动任何进程**）。

---

## 6. 本机实际跑过的核查（Linux，全部有输出）

记录文件：`reports/t188-evidence/first-window-ab.selfcheck.log.txt`

| 命令 | 结果 |
| --- | --- |
| `node --check first-window-ab.mjs` / `…selfcheck.mjs` | 均 OK |
| `node first-window-ab.mjs --self-check` | `self-check: all checks passed`，exit 0 |
| `flock -w 600 -x /data/qt-phase3/logs/verify.lock systemd-run --scope -q -p CPUQuota=200% -p MemoryMax=4G node --test reports/t188-evidence/first-window-ab.selfcheck.mjs` | **12 / 12 pass，0 fail**（约 2.0 s） |
| `node first-window-ab.mjs --plan …` | 两臂 `windowsHide: true/false`、`stdio` 均三管道、`invariant: arms differ only in windowsHide` |
| `node first-window-ab.mjs --child-mode fake --out …` | 两臂各 spawn 一次真实子进程：`exitCode: 7`、`killed: false`、`stderr` 两行均正确脱敏（`<path>` / `token=<redacted>`）、`enumerator.reason: not-windows` |

这套核查证明的是**探针本身**：spawn 形状与交付一致、单变量前置会拦住任何偏差、枚举结果按类名与归属 pid 正确分流、脱敏不吞掉诊断信息、退出码与 stdout/stderr 被完整记录、缺 exe / 缺枚举器都会明确失败。**它不证明任何 Windows 窗口行为。**

PowerShell 枚举器的核查程度必须说清楚：本机没有 `pwsh`，所以它**没有被 PowerShell 解析过，更没有执行过**。已做的是结构性检查——去掉 here-string、字符串与注释后 `()[]{}` **配平**；`param` 块 `Mandatory RootPid` 存在；输出 `ConvertTo-Json -Depth 6 -Compress`；并已修掉两个 PowerShell 5.1 不兼容写法（hashtable 字面量里写 `if` 表达式、把自动变量 `$pid` 当循环变量）。**语法仍属未验证**，第一次在 Windows 上跑若报解析错误，属于预期内的风险，不是产品缺陷。

---

## 7. 局限（写清楚，避免被当成「已排除」）

1. **没有 Windows 实机执行**：`SW_HIDE` 相关的一切仍是未验证状态；本报告只把候选 A 拆成了可检验的子命题。
2. **枚举按进程归属过滤**：控制台窗属于 `conhost.exe`，探针靠「conhost/OpenConsole/Windows Terminal 进程」把它拉进来；若某版本 Windows 用别的主机进程承载控制台，会漏记（漏记表现为「console 窗没看到」，**不会被误报成 Qt 窗**）。
3. **采样是轮询**（默认 250 ms）：比它更短命的窗口可能完全错过；首次可见时刻的精度等于采样周期。
4. **Qt 的 stderr 是否落盘取决于内核是否注入 logger**（t187 §2.2 已记）：探针自己**直接**接管道，绕开了这一层不确定性，但这意味着**探针看到的 stderr 比交付路径上更多**，两者不可直接等同。
5. **单次运行**：一次 A/B 只说明这一次。若现场是偶发（4 个残留进程提示可能重复启动），需要多跑几次并对比 `firstSeen` 的抖动。
6. **只动自己的进程**：探针只 spawn 自己的子进程，结束时 `taskkill /T /F` 只打自己的 pid 树；不会碰现场那 4 个已存在的 `dsh-qt-app.exe`。

---

## 8. 证据清单

| 对象 | 标识 |
| --- | --- |
| `first-window-ab.mjs` | 27 651 B，sha256 `ac6a707a426982c36c62d4112ba680e3e0552340bccfb7d9f6924963a0363ad1` |
| `first-window-ab.selfcheck.mjs` | 8 217 B，sha256 `296407e513fd0bd19f4b4121941958e6753a26ba5b35e738662913f460ccb13e` |
| `enum-top-level-windows.ps1` | 6 452 B，sha256 `48db773fd54996b36815303742f8e9dc00c264b85b6df67130f70554beeb093e` |
| `first-window-ab.selfcheck.log.txt` | 本机核查的完整输出 |
| 交付 `app/dsh-qt-app.exe` | 418 816 B，sha256 `d4ceaf83…4637`，PE `0x8664` / `subsystem 3` |
| 锁文件条目 | `qt-artifacts.lock.json` → `windows-x64-app`，与上一条逐字节一致 |
| 前置报告 | `reports/t186-windows-shortcut-first-window.md`（t187 校正版，候选 A/B 与现场证据） |

---

## 9. 本任务明确没有做的事

- 没有在 Windows 上执行任何一步，没有声称任何 Windows 结果。
- 没有启动、安装、卸载任何真实插件，没有启动任何服务，没有触碰用户数据目录。
- 没有修改产品代码（`src/`、`lib/`、`qml/`、`installer/` 一个字节都没动），三个交付文件全在 `reports/t188-evidence/` 下新增。
- 没有重打安装包、没有推送、没有新增对用户的采集要求。
