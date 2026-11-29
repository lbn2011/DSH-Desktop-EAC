# t189 — 随包 Node 的 `windowsHide` 语义与 t188 探针窗口判读的独立审计

日期：2026-11-29 ｜ 分支 `phase3/t189-hide-audit` ｜ 基线 `b2d0832`（t188 探针交付）
审计对象：`reports/t188-windows-first-window-ab-probe.md`（14160 B）、`reports/t188-evidence/{first-window-ab.mjs, enum-top-level-windows.ps1, first-window-ab.selfcheck.mjs}`
性质：**只读审计 + 纯本机可执行证据**。未在 Windows 上运行任何东西，未重打安装包，未触碰用户数据，未推送。

> 本文件**不推翻** t188 探针的价值：单变量 A/B 的构造（§6 组 6 的 6 条断言）是干净的，探针该跑。
> 它推翻的是 t188 报告里**两句超出证据的结论**，以及**判读表第 1 行的成立条件**。改正已同步写进 t188 报告（见 §4，带 `t189 更正` 标记）。

---

## 0. 结论摘要

| # | 结论 | 依据 |
| --- | --- | --- |
| **A1** | **t188 §0「`windowsHide` 只决定它有没有控制台，不决定 Qt 主窗显不显示」不成立。** Node 22.19.0 所依赖的 libuv 1.51.0 里，`UV_PROCESS_WINDOWS_HIDE` 这一个标志**同时**触发两件事：①`CREATE_NO_WINDOW`（控制台，**有条件**）；②`startup.wShowWindow = SW_HIDE`（GUI 窗口，**无条件**，且 `STARTF_USESHOWWINDOW` 本来就无条件设置）。所以 `windowsHide: true` 对 GUI 窗口**有**直接影响。 | §1.1 / §1.2 源码原文 |
| **A2** | **t186 候选 A 的机制在源码层得到确认**：Windows 会**忽略**进程首次 `ShowWindow` 传入的 `nCmdShow`，改用父进程 `STARTUPINFO.wShowWindow`；Qt 6.7.3 的 `QWindowsWindow::show_sys()` 传的是 `SW_SHOWNORMAL`，因此会被 `SW_HIDE` 覆盖 → 主窗被创建、但以隐藏状态显示。**限制条件**：只对该进程**第一次** `ShowWindow` 生效，所以「第一次 ShowWindow 是不是主窗那一次」仍需实测（§2.2）。 | §1.3 / §1.4 |
| **A3** | **窗口识别确实会把辅助窗当成主窗**，而且不止一种方式：任何**子进程拥有**、类名不在已知控制台类里的窗口都落进 `qtMain`（`MSCTFIME UI`、`IME`、`Qt…QWindowToolSaveBits`、`Qt…QWindowToolTip`、`Qt…QWindowDrag`、甚至空类名）；类名以 `Qt…QWindow` 开头但**属于别的进程**的窗口也会被记成 `qtMain`（正则无 `$` 锚）；反过来，后代进程里**没匹配上**的窗口被记成 `console`。⇒ **t188 §4 判读表第 1 行（「两臂都有可见 Qt 主窗」）当前不成立**：一个可见的 tooltip 辅助窗就足以让它触发。 | §3，证据脚本 23 项断言全 PASS |
| **A4** | 探针还有两个盲区：**控制台臂在同一控制台里跑时恒为「看不到控制台窗」**（继承不新开 + 既有 console 窗的 conhost 不是子进程后代被过滤）；**没有「窗口无响应 / 未重绘」信号**——而 t93 记录的 Windows GUI 线程阻塞式读 stdin（`::_read`）恰好会产生「窗口在、但不绘制」的第三种状态，探针无法把它与候选 A 区分。 | §3.4 / §3.6 |
| **A5** | **Windows 执行路线**：公开仓现有 CI **没有任何 Windows GUI 作业**，`actions/runner-images` 的 Windows2022 文档**也没有**声明交互式桌面，因此**不能据文档断言 runner 有可枚举桌面**。可行路线是三步递进，且**第一步必须是与 Qt 无关的合成阳性对照**（否则「没看到窗口」与「枚举器不工作」不可区分）；区分 runner 会话与用户桌面要靠 **window station / desktop / session 实测值**，不能靠假设。 | §5 |

---

## 1. 源码核对：`windowsHide` 到底设了什么

引用口径：**Node v22.19.0 精确依赖的 libuv 1.51.0**（路径 `deps/uv`，非 `deps/libuv`；`deps/uv/include/uv/version.h` = `1.51.0`）。
本机 node 是 v26.13.1 / libuv 1.52.1，**与 CI 不同，故本文所有引用都取自 22.19.0 的源码树，不用本机运行结果代替**。

### 1.1 libuv 侧：一个标志，两处设置，其中一个有条件

`deps/uv/src/win/process.c`（v1.51.0）：

| 行 | 原文 | 含义 |
| --- | --- | --- |
| `:1023` | `startup.dwFlags = STARTF_USESTDHANDLES \| STARTF_USESHOWWINDOW;` | `STARTF_USESHOWWINDOW` **无条件**设置：子进程的首次 `ShowWindow` 一定受 `STARTUPINFO` 支配，与本进程是否设了 hide 标志无关。 |
| `:1034-1041` | `if ((options->flags & UV_PROCESS_WINDOWS_HIDE_CONSOLE) \|\| (options->flags & UV_PROCESS_WINDOWS_HIDE)) { /* Avoid creating console window if stdio is not inherited. */ for (i…) if (options->stdio[i].flags & UV_INHERIT_FD) break; if (i == options->stdio_count - 1) process_flags \|= CREATE_NO_WINDOW; }` | **控制台**：`HIDE` 或 `HIDE_CONSOLE` 且**没有任何 stdio 是继承的**才加 `CREATE_NO_WINDOW`。这是**唯一有条件**的那一处。 |
| `:1044-1048` | `if ((options->flags & UV_PROCESS_WINDOWS_HIDE_GUI) \|\| (options->flags & UV_PROCESS_WINDOWS_HIDE)) { /* Use SW_HIDE to avoid any potential process window. */ startup.wShowWindow = SW_HIDE; }` | **GUI 窗口**：`HIDE` 或 `HIDE_GUI` 就设 `SW_HIDE`，注释原文写的是 *any potential process window*，**没有区分控制台窗口还是 GUI 窗口**。 |
| `:1049` | `else { startup.wShowWindow = SW_SHOWDEFAULT; }` | 不设 hide 时也不是「不设置」，而是 `SW_SHOWDEFAULT`。 |

### 1.2 Node 侧与文档侧

- `src/process_wrap.cc`（v22.19.0）`:311-320`：`// options.windowsHide` → `if (hide_v->IsTrue()) { options.flags |= UV_PROCESS_WINDOWS_HIDE; }`；`:322-324`：`if (env->hide_console_windows()) options.flags |= UV_PROCESS_WINDOWS_HIDE_CONSOLE;`。
  ⇒ `spawn(..., { windowsHide: true })` 传下去的正是 `UV_PROCESS_WINDOWS_HIDE`（不是 `HIDE_CONSOLE`），因此**两条路都走**。
- libuv `docs/src/process.rst`（v1.51.0）`:74-88` 三个标志的措辞：`HIDE` = *"Hide the subprocess window that would normally be created"*；`HIDE_CONSOLE` = *"…console window…"*；`HIDE_GUI` = *"…GUI window that would normally be created"*。
- Node `doc/api/child_process.md`（v22.19.0）`:206-207`：*"`windowsHide` {boolean} Hide the subprocess **console** window that would normally be created on Windows systems. Default: `false`."*（`spawn` 段 `:385-386` 同文）。

**这三段放在一起就是 t188 出错的根因**：Node 的**文档措辞只提 console**，而 libuv 的**实现比文档宽**——`windowsHide` 同时管 console 与 GUI。t188 §2.1 推论 1（「一个 CONSOLE 子系统的进程被 `windowsHide: true` 创建时，Node 传的是 `CREATE_NO_WINDOW`」）**只对了一半**：`CREATE_NO_WINDOW` 确实会传（本例 `stdio` 是三管道、无继承，满足 `:1034-1041` 的条件），但同一标志**还**把 `wShowWindow` 设成了 `SW_HIDE`。t188 只看了前一半，就把结论写成了「不影响主窗」。

### 1.3 Windows 侧：首次 `ShowWindow` 被 `STARTUPINFO` 接管

Microsoft `ShowWindow` 文档（本次实抓原文）：

> *"This parameter is **ignored the first time an application calls ShowWindow**, if the program that launched the application provides a STARTUPINFO structure."*
> 备注：*"the nCmdShow value is ignored in the first call to ShowWindow if the program that launched the application specifies startup information in the structure. In this case, **ShowWindow uses the information specified in the STARTUPINFO structure** to show the window."*

（`ns-winuser-startupinfow` 页当前返回 404，故 STARTUPINFO 结构页不可引用；上述 ShowWindow 备注是同一机制的权威表述，且它是「谁赢」的那一方文档。）

### 1.4 Qt 侧：首次 `ShowWindow` 传的是 `SW_SHOWNORMAL`

Qt **6.7.3** `src/plugins/platforms/windows/qwindowswindow.cpp`：

- `QWindowsWindow::show_sys()` `:1867` `int sm = SW_SHOWNORMAL;` → `:1904` `ShowWindow(m_data.hwnd, sm);`
- 对照：`:1759` `ShowWindow(m_data.hwnd, SW_HIDE)`（`setVisible(false)` 路径）、`:1391` / `:2654` `SW_SHOWNOACTIVATE`、`:2962` `SW_SHOW`。

把 §1.1 与 §1.4 接起来就是完整机制：

```
launcher.js  spawn(exe, [], {stdio:['pipe','pipe','pipe'], windowsHide:true})
   └─ Node 22.19.0 process_wrap.cc:318        flags |= UV_PROCESS_WINDOWS_HIDE
        └─ libuv 1.51.0 process.c:1023        dwFlags |= STARTF_USESHOWWINDOW   （无条件）
        └─ libuv 1.51.0 process.c:1044-1048   wShowWindow = SW_HIDE             （HIDE 命中）
        └─ libuv 1.51.0 process.c:1034-1041   CREATE_NO_WINDOW                 （无继承 stdio）
             └─ Qt 6.7.3 qwindowswindow.cpp:1867/1904  ShowWindow(hwnd, SW_SHOWNORMAL)
                  └─ Windows 忽略该值，按 STARTUPINFO.wShowWindow = SW_HIDE 执行
                       ⇒ 主窗被创建、被显示为隐藏
```

**这条链与 `CREATE_NO_WINDOW` 无关**：控制台那一半只是副作用。所以「交付物是 PE subsystem 3（CONSOLE）」这个**静态事实成立**（t188 §2.1 的 PE 头解析没问题），但由它推出的「所以 `windowsHide` 不决定主窗显不显示」**不成立**——两者不是同一个机制。

### 1.5 关于第一层（NSIS stub）的边界

t186 报告说 stub 的 `nsExec::Exec` 也是隐藏启动（第一层）。**本任务未核实这一点**：本机没有 NSIS 插件源码（只有 `makensis` 与 `Include/*.nsh`，`nsExec` 的实现是编译好的插件 DLL），无法给出 `CreateProcess` 参数原文。

但这**不影响候选 A**：即使第一层完全不隐藏，**第二层**（`launcher.js:104-109` 的 `windowsHide: true`）也会独立地把 `SW_HIDE` 写进 Qt 进程自己的 `STARTUPINFO`。候选 A 只依赖第二层。

---

## 2. 条件矩阵（把「有条件/无条件」讲清楚）

| 传下去的 flags | stdio 有继承 fd？ | `STARTF_USESHOWWINDOW` | `wShowWindow` | `CREATE_NO_WINDOW` | 控制台结果 | 子进程首次 `ShowWindow` |
| --- | --- | --- | --- | --- | --- | --- |
| `HIDE`（= `windowsHide:true`） | 否（三管道，**本仓 launcher 的形状**） | 设置 | **`SW_HIDE`** | **设置** | 无控制台 | **被 `SW_HIDE` 覆盖** |
| `HIDE` | 是（`stdio:'inherit'`） | 设置 | `SW_HIDE` | 不设置 | 继承父控制台 | 被 `SW_HIDE` 覆盖 |
| `HIDE_GUI` | — | 设置 | `SW_HIDE` | 不设置 | 可能新开 | 被 `SW_HIDE` 覆盖 |
| `HIDE_CONSOLE` | 否 | 设置 | `SW_SHOWDEFAULT` | 设置 | 无控制台 | 按 `SW_SHOWDEFAULT` |
| 无（`windowsHide:false` / 省略） | — | **仍然设置** | `SW_SHOWDEFAULT` | 不设置 | 继承或新开 | 按 `SW_SHOWDEFAULT` |

**这张表就是探针真正的自变量**：`windowsHide:true` vs `false` 的两臂，**同时**改变了控制台与 GUI 两件事。t188 把它当成「只改控制台」的变量来解释，所以判读表第 1 行的否定结论没有依据。

**2.2 唯一剩下的经验问题**：`ShowWindow` 文档说的是「**应用第一次**调用 `ShowWindow`」。如果 Qt 在该进程里先显示了别的窗口（tooltip/popup/splash），`SW_HIDE` 会被那一次消耗掉，主窗反而正常显示。这**必须实测**，不能静态断言。探针的 `firstSeen` 已经带 `tMs`，只要把「第一个被 `ShowWindow` 的窗口是谁」记录下来就能回答（见 §3.5 建议 2）。

---

## 3. 探针窗口判读的审计（含可重复证据）

证据脚本：`reports/t189-evidence/classify-windows-audit.mjs`（206 行）——**直接 import t188 交付的 `classifyWindows` / `relevantPids` / `buildSpawnOptions` / `armSpawnOptions` / `optionsDifferOnlyInWindowsHide`**，不复制代码，所以它测的就是交付物本身。日志：`reports/t189-evidence/classify-windows-audit.log.txt`（45 行，**23 项断言全 PASS**，exit 0）。构造的窗口记录与 `enum-top-level-windows.ps1` 的输出形状逐字段一致（`pid/className/title/visible/ownerPid/rect`）。

### 3.1 子进程拥有的任何非控制台类窗口 → `qtMain`

`first-window-ab.mjs:205-208` 的兜底分支把「属于子进程、类名不在控制台类里」的窗口**全部**记成 Qt 主窗。实测（日志组 1、2）：

| 类名（均属子进程） | 落到哪个桶 | 真实身份 |
| --- | --- | --- |
| `Qt652QWindowIcon` | `qtMain` | 主窗（正确） |
| `Qt652QWindowToolSaveBits` | **`qtMain`** | tooltip 的 save-bits 辅助窗 |
| `Qt652QWindowPopupSaveBits` | **`qtMain`** | popup 辅助窗 |
| `Qt652QWindowToolTip` | **`qtMain`** | tooltip |
| `Qt652QWindowDrag` | **`qtMain`** | 拖拽位图窗 |
| `MSCTFIME UI` | **`qtMain`** | TSF/IME 辅助窗（Win32 上随时可能出现） |
| `IME` | **`qtMain`** | 传统 IME 窗 |
| `''`（空类名） | **`qtMain`** | 任何未命名窗 |

⇒ 对**子进程**来说，类名白名单实际上**没有约束力**：`qtMain` 的真实语义是「子进程拥有的、非控制台类的窗口集合」，不是「主窗」。

### 3.2 正则无 `$` 锚：别的进程也能当 `qtMain`

`QT_MAIN_WINDOW_CLASS = /^Qt[\w.]*QWindow/i`（`:74`，未导出）。`Qt652QWindowIconExtra`（属**非子进程** pid）实测进 `qtMain`。虽然前缀限定为 `Qt`，但类名尾部任意扩展都命中。

### 3.3 兜底 `else` 把未知后代窗口记成 `console`

`:209-211` 的最后一个分支：后代进程里既不是控制台类、又没匹配 `Qt…QWindow`、也不属子进程的窗口 → `console`。实测一个 `NotAQtQWindowFoo`（非子进程）被记成 **console 窗**。⇒ `console` 桶同样不是「控制台窗口」的可靠标签。

### 3.4 控制台臂的两个结构性盲区

1. **继承不新开**：探针自己是控制台程序，`false` 臂的子进程继承同一个控制台，不会新开窗口（t188 §5.2 已自认）。
2. **既有 console 窗被 `keep` 过滤**：`classifyWindows:196-197` 只保留 `childPid + pids` 的窗口。`relevantPids`（`:174-179`）按**进程名**（`/conhost|openconsole|windowsterminal/i`）把 conhost 加进来——它**不看父子关系**（后代过滤在 PowerShell 的 BFS 里做）。实测：快照里另一个无关 `ConsoleWindowClass` 窗（属 pid 1001）被丢弃，`console` 桶为 0。

⇒ **「控制台臂」要在没有控制台的环境里跑才有意义**（例如从 Explorer 的 `start` 启动、或计划任务），否则这一臂恒为阴性，`true`/`false` 两臂在控制台维度上不可比。

### 3.5 判读表第 1 行不成立（最关键的一条）

t188 §4 判读表首行是：「两臂都有可见 Qt 主窗 → `windowsHide` 与首窗不显示无关」。实测（日志组 8）：**主窗隐藏 + tooltip 辅助窗可见**的两臂，都会让这一行触发（`qtMain.some(w => w.visible === true)` 为真）。

⇒ 这一行的**前置条件**必须补上：不是「`qtMain` 非空」，而是

> **恰好一个** 满足 `pid === childPid` ∧ `ownerPid === 0`（无 owner，即顶层）∧ 类名匹配 `^Qt\d*QWindowIcon$` 的窗口，且**它的 `visible` 为 true。

否则两臂「都有可见 Qt 主窗」这句话在证据上不成立。

### 3.6 探针缺失的第三种状态：窗口在、但不绘制

t93 的 T93-1 已经查明：Windows 上 `native/main.cpp` 用 25 ms `QTimer` 在 **GUI 线程**上做阻塞式 `::_read(0, …)`（`main.cpp:386-391` 调用 `drainStdin_()`，`main.cpp:525-530` 是 `::_read` 本体），Windows 下阻塞 stdin 读会冻结 GUI 线程。它产生的现场是：**窗口已创建、`IsWindowVisible` 为真、但不重绘、不响应**。

探针只记录 `visible` 与矩形，**没有**任何「无响应 / 未绘制」信号，所以「窗口存在但冻结」与「窗口被隐藏」在探针输出里可能被读成同一类。建议补两个零依赖信号（PowerShell 侧即可）：

- `IsHungAppWindow(hwnd)`（WinUser）——GUI 线程 5 s 无消息即为真；
- `SendMessageTimeout(hwnd, WM_NULL, 0, 0, SMTO_ABORTIFHUNG, 1000, out)` 的返回值 + `PrintWindow` 位图哈希（判断是否真的画过）。

这样探针才能把候选 A（隐藏）、候选 B（未创建）、T93-1（创建但冻结）三者分开。

### 3.7 单变量构造本身是干净的（这几条实测通过）

日志组 6/7：`buildSpawnOptions` 的 `hide` 是唯一变量；`optionsDifferOnlyInWindowsHide` 摘掉 `windowsHide` 后连同**整个环境变量键值摘要**一起比对，改一个 env 值即返回 `false`；三臂 `stdio` 恒为三管道；`omit` 臂确实没有 `windowsHide` 键；`armSpawnOptions` 返回 `{hide, show, omit}`。`QT_AUX_WINDOW_CLASSES` 只有 `Intermediate D3D Window` 一条精确匹配（Qt 的 tool 窗**不在**此列，故落进 `qtMain`，见 §3.1）。

---

## 4. 对 t188 报告的更正（已同步写入原报告，带 `t189 更正` 标记）

| 位置 | 原文 | 更正 |
| --- | --- | --- |
| §0 一句话结论 | 「交付的 `dsh-qt-app.exe` 是 PE `subsystem 3`（CONSOLE），所以 `windowsHide` 只决定它**有没有控制台**，不决定 Qt 主窗显不显示」 | **删掉因果。** PE subsystem 只说明「它会不会要控制台」，与 `STARTUPINFO.wShowWindow` 无关。`windowsHide: true` 经 libuv 1.51.0 `process.c:1044-1048` 设置 `SW_HIDE`，**会**影响 Qt 主窗的首次 `ShowWindow`（§1）。正确表述：「PE subsystem 3 说明控制台那一半的形态；`windowsHide` 对 GUI 窗口的影响由 `wShowWindow = SW_HIDE` 独立承担，两者不可互相推断。」 |
| §2.1 推论 3 | 「因此 `windowsHide` 改变的是「子进程有没有控制台」；Qt 主窗是应用自己创建的，`windowsHide` 既不会创建它也不会销毁它」 | **改为**：「`windowsHide` 同时改变两件事：控制台（`CREATE_NO_WINDOW`，有继承 stdio 时不加）与 GUI 首窗（`wShowWindow = SW_HIDE`，无条件）。Qt 主窗确实是应用自己创建的，但**它第一次被显示时用的是 `STARTUPINFO` 里的 `SW_HIDE`**，所以会『创建了但不显示』。」该段后半句「机制必须是父进程 `STARTUPINFO.wShowWindow = SW_HIDE`」**是对的**，保留。 |
| §3 分类规则说明 | 「Qt 主窗：类名匹配 `^Qt[\w.]*QWindow`，**或**窗口属于子进程本身而类名不在已知控制台类里」 | **保留描述，但必须同时声明后果**：这条规则会让 `qtMain` 包含 tooltip/savebits/IME 等辅助窗（§3.1 实测 8 例）。判读时不得把「`qtMain` 非空」当作「主窗存在」。 |
| §4 判读表第 1 行 | 「两臂都有可见 Qt 主窗 → 无关」 | **加前置条件**：必须先满足 §3.5 的「唯一顶层 `Qt…QWindowIcon` 且 `visible === true`」。否则该行**不成立**，不能作为「与 `windowsHide` 无关」的证据。 |

t188 §2.1 的 PE 头解析、§2.2 的单变量位置表、§3 的自检套件、§5.2 的自我披露——**均未发现问题**，不改。

---

## 5. 真实 Windows 上的可行执行路线

### 5.1 现状（先说不能做什么）

| 事实 | 证据 |
| --- | --- |
| 公开仓**没有任何 Windows GUI 作业**。 | 候选分支 `c5a22cb` 的 `test.yml` 作业表：`napi`/`typescript`/`packaging` 是 matrix（含 windows），其余 `webui-real-host`/`napi-integration`/`qml-lint`/`qml-tests`/`qt-webengine` 全为 `ubuntu-22.04`；两处 `QT_QPA_PLATFORM: offscreen`（`:397`、`:477`）。`build.yml` 只有 `napi`/`qt-build`（matrix）。 |
| 归档的 Windows 日志**不含**任何 GUI 证据。 | `/data/qt-phase3/logs/windows-unit-45881020222-hPmrrP`（228 816 B）是 `typescript (windows-2022)` 作业日志（runner 2.338.2 / Image `windows-2022 20261123.376.1` / Server 2022 10.0.20348），内容为 NAPI/CMake 用例；`t44-typescript-windows.log`、`t61-ts-windows.log` 同类。 |
| `actions/runner-images` 的 Windows2022 说明**没有**交互式桌面/会话的表述。 | `images/windows/Windows2022-Readme.md`（39 251 B，main 分支）只有 VS workload 与 WindowsDesktop runtime 清单。 |

⇒ **不能**据官方文档断言「GitHub 托管 Windows runner 有可枚举桌面」。这一点必须**实测**，而不是假设。

### 5.2 三步递进（第一步与 Qt 无关，且可以放在公开仓）

**第 0 步 — 合成阳性对照（唯一可以进公开仓的东西）**
在公开仓加一个 `windows-gui-control`（`windows-2022`）作业，内容自包含、**不含任何 EAC 私有路径/报告/关联**：

1. 打印 `[System.Diagnostics.Process]::GetCurrentProcess().SessionId`、`GetProcessWindowStation()` / `GetUserObjectInformation` 得到的 **window station 名**、`GetThreadDesktop` 得到的 **desktop 名**；
2. 用 `pwsh -STA` 起一个**只有 WinForms 空窗**的合成子进程，分别以 `windowsHide: true` / `false` 各 spawn 一次（Node 侧或 PowerShell `Start-Process -WindowStyle` 均可，但**必须**用 Node 的 `spawn({windowsHide})` 才能测到 libuv 那条路）；
3. 用 t188 那个 `enum-top-level-windows.ps1` 的**同一套枚举**断言：`false` 臂能看到一个可见顶层窗；`true` 臂看不到（或看到但 `visible=false`）。

判读：

- 若 `false` 臂看不到任何窗口 ⇒ **runner 没有可枚举的交互式桌面**（或窗口站不是 `WinSta0`）⇒ 托管 runner 走不通，路线必须落到**真机**（用户桌面，或自建 runner）。这是**如实的结论**，不是失败。
- 若 `false` 臂看得到、`true` 臂看不到 ⇒ **`SW_HIDE` 语义在 runner 上可复现**，探针的阴性结果从此**有意义**；接着跑第 1 步。

**第 1 步 — 在授权的独立 app Windows CI 上跑 t188 探针（探针本身留在 EAC 仓，不上传）**
把 `first-window-ab.mjs` + `enum-top-level-windows.ps1` 作为**作业内联脚本或私有 runner 上的本地文件**执行，只把**脱敏后的结论摘要**（两臂窗口分类计数、`firstSeen` 时间、退出码）带回。**不得**把 EAC 私有报告、路径、任务号写进公开仓的 workflow 或提交信息。
必须先跑 §5.2 第 0 步，否则「两臂都没窗口」无法解释。

**第 2 步 — 用同一份合成对照在用户桌面跑一遍，作为可比性基线**
只有在**同一份第 0 步脚本**在用户桌面上也给出「`false` 可见 / `true` 不可见」时，runner 的结果才能与用户桌面现象合并解释。若两者不一致（例如用户桌面是 `WinSta0\Default`、runner 是别的窗口站），则 runner 结果**只能**用于回答「`SW_HIDE` 语义是否成立」这一层，**不能**用于复现用户现象。

### 5.3 区分「runner 会话」与「用户桌面」的判据（不要靠假设）

| 维度 | 采集方式 | 为什么关键 |
| --- | --- | --- |
| session id | `Process.SessionId` | 用户桌面是交互式 session（现场为 **会话 1**）；服务/会话 0 的窗口不可枚举 |
| window station | `GetProcessWindowStation` + `GetUserObjectInformation(UOI_NAME)` | 只有 `WinSta0` 才有可见桌面；服务窗口站是 `Service-0x0-…` |
| desktop | `GetThreadDesktop` + `GetUserObjectInformation` | `Default` 才是用户看到的那个桌面 |
| 合成对照结果 | 第 0 步的 `false` 臂能否看到窗口 | **最终判据**：前三个值相同但对照失败，说明还有别的原因（如 DPI/虚拟桌面） |

`enum-top-level-windows.ps1` 当前**不采集**这三项（只输出 `processes`/`windows`），这是探针要补的第一处（建议 1）。

### 5.4 建议的最小探针改动（按优先级）

1. **补 session / window station / desktop** 三项到枚举输出（§5.3）。
2. **收紧主窗判据**：`pid === childPid ∧ ownerPid === 0 ∧ /^Qt\d*QWindowIcon$/`，并把其余候选窗**单列**到 `qtOther`，不再并入 `qtMain`（§3.1/§3.5）。
3. **补阳性对照臂**：`windowsHide:false` 之外再加一个「已知会显示窗口的合成 GUI 子进程」臂，证明枚举器本身工作（§5.2 第 0 步复用）。
4. **补无响应信号**：`IsHungAppWindow` + `SendMessageTimeout(WM_NULL, SMTO_ABORTIFHUNG)`（§3.6），把 T93-1 的「创建但冻结」单列。
5. **控制台臂换环境**：在没有控制台的上下文（Explorer `start` / 计划任务）跑，或显式加一个 `stdio:'inherit'` vs 三管道的对照（§3.4）。

---

## 6. 未验证项与边界（如实）

| 项 | 状态 |
| --- | --- |
| Windows 实机运行 | **未运行**。本机无 Windows、无 `wine`、无 `pwsh`（t188 §1 已核）。本文所有 Windows 语义结论来自**源码与官方文档原文**，不是运行观测。 |
| 托管 runner 是否有可枚举桌面 | **未知**，必须靠 §5.2 第 0 步实测。本任务**不**声称 runner 能或不能显示窗口。 |
| NSIS `nsExec::Exec` 的 `CreateProcess` 参数 | **未核实**（本机无插件源码）。但候选 A 不依赖它（§1.5）。 |
| 「第一次 `ShowWindow` 是不是主窗那一次」 | **未验证**，需 §2.2 的实测顺序证据。 |
| 随包 `node.exe` 的 libuv 版本 | 按 **Node 22.19.0 ⇒ libuv 1.51.0** 引用（CI 与安装包同版本）。本机 node v26.13.1 / libuv 1.52.1 **未用于**任何结论。 |
| t188 探针的 Windows 侧行为 | 本任务只审**判读逻辑**（纯函数，本机可跑，23 项 PASS）。PowerShell 枚举器在 Windows 上的实际输出**未验证**。 |
| 是否推送 | **未推送**。报告落隔离 EAC 仓分支 `phase3/t189-hide-audit`。 |

---

## 7. 证据清单

| 文件 | 大小 / 行数 | sha256 |
| --- | --- | --- |
| `reports/t189-evidence/classify-windows-audit.mjs` | 206 行 | `4349b6c86833a5c4bee9d8c0355f9e732fba97414cc1d2b6b6802a953af37dc4` |
| `reports/t189-evidence/classify-windows-audit.log.txt` | 45 行（23 PASS / 0 FAIL） | `861001985dc9749137a35c26bda14797e753b40f7b7076c057462be587a2f0b4` |

复跑命令（任意平台，无需 Windows）：

```bash
cd <repo>            # 分支 phase3/t189-hide-audit
node reports/t189-evidence/classify-windows-audit.mjs   # exit 0 = 23 项全 PASS
```

被审计的 t188 交付物（基线 `b2d0832`，未改动）：`first-window-ab.mjs` 27 651 B `ac6a707a…`、`enum-top-level-windows.ps1` 6 452 B `48db773f…`、`first-window-ab.selfcheck.mjs` 8 217 B `296407e5…`。

源码引用（外部，未随仓分发）：

| 引用 | 版本 / 位置 |
| --- | --- |
| Node | v22.19.0 — `src/process_wrap.cc:311-324`；`doc/api/child_process.md:206-207`、`:385-386` |
| libuv | 1.51.0（Node v22.19.0 的 `deps/uv`）— `src/win/process.c:1023/1034-1041/1044-1049`；`docs/src/process.rst:74-88`；`include/uv/version.h` |
| Windows | `ShowWindow` 文档（learn.microsoft.com，本次实抓）「ignored the first time an application calls ShowWindow …」 |
| Qt | 6.7.3 — `src/plugins/platforms/windows/qwindowswindow.cpp:1867`、`:1904`（对照 `:1759`、`:1391`、`:2654`、`:2962`） |
| 本仓 | `src/host/launcher.ts:154-159`（`windowsHide` 在 `:158`）；`native/main.cpp:386-391`、`:525-530`（T93-1 阻塞读） |
