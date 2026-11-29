# t186（t187 校正版）— 已交付 Windows 快捷方式「启动后无首窗」的断点定位

日期：2026-11-29 ｜ 目标产物：`t182/t183` 候选（Setup `219 377 108 B`，sha256 `3986bb80…`）
代码口径：候选记录的 source commit `19553f0`（下称「候选提交」），与工作树 HEAD 的四个相关文件逐字节一致
性质：只读诊断 + 本机可做的等价对照。**未重建安装包、未修改载荷、未触碰用户数据、未推送。**

> 本文件是 `t186` 报告的**校正版**（`t187`）。校正依据是用户机器上的现场证据，以及对外层 Node 与 Qt 子进程两条 spawn 的字节级区分。§0 逐条列出被推翻/收窄的结论。

---

## 0. 校正摘要

| # | t186 的原说法 | 校正 | 依据 |
| --- | --- | --- | --- |
| 1 | 分支 1「插件没把 Qt 拉起来（找不到可执行文件）」列为**首要候选**，并给出 `resolveQtBinary → null` 的复现 | **已被现场证据排除**：机器上有 **4 个 `dsh-qt-app.exe` 进程**，同属**桌面会话 1**。二进制被成功解析并 spawn，插件装配路径是通的。代码里「找不到就 `unavailable`、内核继续跑」这条分支只作为**历史机制**保留，不再作为本次候选。 | 现场进程证据 |
| 2 | 「快捷方式路径上**没有落盘启动日志**」「日志在 `%LOCALAPPDATA%\…`」 | **错，两处都要改**：①`ctx.getUserDataDir()` 走 `createDesktopPlatform().userDataDir()`，Windows 默认是 **`%APPDATA%\Deepseek Harness EAC`**（`lib/desktop/platform.ts:89-93`），不是 `LOCALAPPDATA`；`%LOCALAPPDATA%` 是 **dpx 产品数据根**（`lib/desktop/environment.ts:114/130`），另一个根。②快捷方式路径**确实有落盘日志**，只是落的是**内核流**：`lib/desktop/boot-server.ts:183` 以 append 打开 `<userDataDir>\logs\dsh-web.log`，`:321-322` 把内核 `stdout`/`stderr` 全部 `output.write()` 进去。被丢弃的只有 **stub 自身**抓不到的东西：`launcher.nsi:74` 的 `nsExec::Exec` 不保留 `desktop-launch` 的 stdout。 | 代码 + 现场日志文件存在 |
| 3 | 用「默认日志 0 B / 11-25 未更新」暗示「没有日志」 | **不能这么读**：日志文件存在但是 **0 字节且 mtime 停在 11/25**，只能说明**该次运行没有向这个文件写入任何字节**；无法区分「内核没起」「内核起了但 stdout/stderr 全静默」「该次运行的 `--user-data-dir` 不是默认值」。**不据此判定原因。** | 现场文件状态 |
| 4 | 「已排除：管道化 stdio 压住窗口」「首窗不等握手」用 Xvfb 对照作证 | **降级**：Xvfb/X11 的映射语义**不能外推 Windows**，因此「管道化 stdio 不会压住窗口」在 Windows 上**未被排除**。只有**平台无关**的那部分仍成立：`qml/main.qml` 根元素 `visible: true` + `native/main.cpp` 直接 `engine.load()` ⇒ 首窗在设计上不等宿主握手。 | 本机对照的适用边界 |

范围声明：本任务**不追加任何用户采集要求**；`reports/t186-evidence/` 里的脚本按下面 §3 的口径校正后留作参考，是否需要再跑由后续任务决定。

---

## 1. 现场证据（用户提供，本次未再采集）

- 进程表中有 **4 个 `dsh-qt-app.exe`**，全部位于**桌面会话 1**（交互式会话），**`MainWindowHandle` 全为 0**。
- 默认用户数据目录下的**内核日志 0 字节、mtime 停在 11/25**（即最近那几次「无首窗」的运行没有往它写字节）。

三条推论（只做这些）：

1. **Qt 被成功拉起过 4 次**，且进程**存活**（否则不会出现在进程表里）。→ 排除「二进制解析失败 / VC 运行库缺失导致秒退 / 平台插件加载失败导致秒退」这类**立即失败**的分支：这些都会让进程消失或根本不存在。
2. `MainWindowHandle = 0` 的语义是「**没有可见的、带标题的顶层窗口**」，它**同时兼容**两种情形：窗口已创建但被隐藏；窗口根本没创建。所以它**不能**单独区分「隐藏启动」与「窗口创建失败」。
3. **4 个进程本身是个信号**：同一次启动不该有 4 个宿主。要么用户重复点了 4 次快捷方式，要么自动启动被重试/反复触发。这一条**本次不作结论**，只登记为待解释现象（能区分它的证据是各进程的启动时间与父进程 PID，属后续任务范畴）。

---

## 2. 校正后的链路：两条 spawn，命运不同

```
快捷方式 ─► %INSTDIR%\EAC-Qt.exe           NSIS stub（PE 0x14c，118 882 B，sha256 103420dc…）
            │ 设 QT_PLUGIN_PATH / QML_IMPORT_PATH / QML2_IMPORT_PATH                 launcher.nsi:57-59
            │ 缺 node\node.exe 或 desktop-launch.js → MessageBox + exit 3             launcher.nsi:63-72
            └─► nsExec::Exec "node\node.exe desktop-launch.js --node node\node.exe"   launcher.nsi:74
                  │  ※ 这里的 stdout/stderr 不落盘（Exec 不保留输出）
                  ▼
            node desktop-launch.js
                  │ 校验 Qt 产物锁 → 安装插件 → 在 profile 的 cordis.patch.yml 写托管块
                  │   托管块只写 autoLaunch / autoStartEventLoop / appBinary / napiPath / hostEnv
                  │   （qt-desktop.ts:419-427，**不含 launchArgs**）
                  ▼
            dsh 内核（node）  ← ① 外层 spawn：boot-server.ts:205-217
                  │ windowsHide: true, stdio: ['ignore','pipe','pipe']
                  │ stdout+stderr → output.write → <userDataDir>\logs\dsh-web.log   boot-server.ts:183/321-322
                  ▼
            @deepseek-ai/dsh-qt-app 插件 → HostBridgeService.launch()  bridge-service.js:185
                  ▼
            dsh-qt-app.exe   ← ② Qt 子进程 spawn：交付插件 launcher.js:104-109
                  │ windowsHide: true, stdio: ['pipe','pipe','pipe'], argv = options.args ?? []
                  │ stderr 逐行 → onStderr?.() / logger?.warn('qt: %s')            launcher.js:131-150
                  ▼
            Qt 6 显示：qml/main.qml 根 ApplicationWindow { visible: true }
```

### 2.1 外层 Node（内核）— 落盘

- `lib/desktop/boot-server.ts:183`：`const out = fs.createWriteStream(dshWebLogPath(), { flags: 'a' });`，`dshWebLogPath()` = `<logsDir>/dsh-web.log`（`:87-88`），`logsDir()` = `<ctx.getUserDataDir()>/logs`。
- `:205-217` 内核 spawn 参数：`entry === 'qt'` 时 argv 为 `['--use-system-ca', carrier, '--profile', <desktop profile>, ...patchArgs]`（**不带** `--host/--port/--no-open`），options 为 `{ ...childProcessSpawnOptions(), cwd: getUserDataDir(), env, windowsHide: true, stdio: ['ignore','pipe','pipe'] }`。
- `:321-322`：`proc.stdout.on('data', onData)` / `proc.stderr.on('data', onStderrData)`，`onStderrData` 内 `output.write(chunk)`（并在 qt 入口额外保留 800 字节尾巴）。→ **内核这条流确实落盘。**

### 2.2 Qt 子进程 — 交付插件的精确字节

证据来源：候选载荷里的插件包 `dsh-desktop/vendor/qt/windows-x64/plugin/deepseek-ai-dsh-qt-app-0.1.0.tgz`

- 包 sha256 = `0b9e78e5…c510a`；`qt-artifacts.lock.json` 的 `artifacts[]` 条目 `{id: windows-x64-plugin, kind: plugin, file: deepseek-ai-dsh-qt-app-0.1.0.tgz, size: 656945, sha256: 0b9e78e5…c510a}` 与之一致
- 包内 `package/lib/host/launcher.js`：**6 440 B**，sha256 `e280237dda8c116f660440f1227cf14dc61475c5da798a0ca54c86174fde81c6`；`package/lib/host/bridge-service.js`：**24 161 B**，sha256 `f4275f8323f9865f8d3283651664918bdd8f061113d06bb189535e83d166192d`
- 上述哈希、行号与原文摘录已落盘为 `reports/t186-evidence/qt-child-spawn-bytes.txt`（可直接对照，不需重跑）

```js
// launcher.js:104-109
const child = spawn(resolved.path, options.args ?? [], {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
});
```

- **`windowsHide: true`**：Qt 子进程自己是**隐藏创建**的。这是与外层 Node 分开的第二处隐藏启动（stub 的 `nsExec::Exec` 是第一处）。
- **argv 是普通 argv**：`options.args ?? []`，而播种的托管块里**没有 `launchArgs`**（`qt-desktop.ts:419-427` 只写四个 config 键；`bridge-service.js:604-615` 只有在 `config.launchArgs` 存在时才带 `args`）→ 交付装配下 Qt 被以**空参数**启动，没有任何启动修饰参数可以解释「无首窗」。
- **stderr 处置**：`launcher.js:131-150` 的 `forwardStderr` 按行切分，逐行 `onStderr?.(line)` **和** `logger?.warn('qt: %s', line)`（`:144`）。两者都是**可选**：若内核没有把 logger 传给插件，`logger` 为 `undefined`，该行既不落盘也不显示；`bridge-service.js:197` 的失败告警同样是 `this.logger_?.warn('failed to launch the Qt host: %s', message)`。→ **Qt 的 stderr 落在哪里，取决于内核是否注入 logger；这一点在本环境无法确认，故不作断言。**
- 与 `dsh-qt-app.exe` 是 CONSOLE 子系统（PE `machine 0x8664`、`subsystem 3`）合起来看：一个控制台子系统的进程被以 `windowsHide` 创建，其**首次 `ShowWindow` 的 `nCmdShow` 会被父进程 `STARTUPINFO`（`SW_HIDE`）覆盖**——这是 Windows 特有语义，与现场「进程活着、句柄全 0」完全相容。

---

## 3. 日志与输出：谁落盘、谁被丢

### 3.1 stub 自身输出（丢）

`launcher.nsi:74` 用 `nsExec::Exec`，不保留子进程输出；`scripts/desktop-launch.ts` 的全部日志只走 `process.stdout.write`（`:102-108` 的 `emit()`，全文件无 `writeFile`）。→ **`plan` / `started` / `error` 三行在快捷方式路径上被丢弃**，这是「失败时拿不到现场」的真正原因，也是可修的点（`ExecToLog` 或把 launcher 的 `--json` 输出重定向到文件）。

### 3.2 内核流（落盘）

见 §2.1：内核 stdout/stderr → `<userDataDir>\logs\dsh-web.log`。**「没有落盘日志」这个说法不成立**；成立的是「**launcher 自己的输出没有落盘**」。

### 3.3 `userDataDir` 到底是哪个根

| 根 | 推导 | 用途 |
| --- | --- | --- |
| 桌面 `userDataDir` | `--user-data-dir` → 否则 `createDesktopPlatform().userDataDir()`（`lib/desktop/desktop-launch.ts:239`）；Windows = `%APPDATA%\Deepseek Harness EAC`（`platform.ts:89-93`，回退 `%USERPROFILE%\AppData\Roaming`） | `settings.json`、**`logs\dsh-web.log`** |
| dpx 产品数据根 | `DSH_EAC_DATA_ROOT` → 否则 `%LOCALAPPDATA%\Deepseek Harness EAC`（`environment.ts:130`） | dpx 环境/存储/注册表 |

所以：**日志路径默认是 `%APPDATA%\Deepseek Harness EAC\logs\dsh-web.log`**，可被 `--user-data-dir` 覆盖（`launcher.nsi:74` 只传 `--node`，故快捷方式路径用默认值）；`%LOCALAPPDATA%` 是另一棵树，拿它找日志会找不到。

### 3.4 现场「0 B / 11-25」的读法

- `boot-server.ts:183` 是 append 流：**只有真的写字节才会更新 mtime/大小**。
- 因此「0 B + mtime 11/25」只能得到一条结论：**最近那几次运行没有往这个文件写任何字节**。
- 它**不能**区分：(a) 内核没起；(b) 内核起了但这一段时间内 stdout/stderr 无输出；(c) 那几次运行的 `userDataDir` 不是默认值（`--user-data-dir` 覆盖、便携启动器、环境差异）。**本报告不据此判定原因。**

---

## 4. 被现场数据排除或收窄的分支

| 分支 | 状态 | 理由 |
| --- | --- | --- |
| 插件找不到 Qt 二进制（`QtLaunchError … unavailable`） | **排除**（本次现场） | 4 个 `dsh-qt-app.exe` 在跑；该分支下不会有 Qt 进程 |
| VC 运行库缺失 / 平台插件加载失败导致**秒退** | **排除** | 同上：进程存活，不是「起来即退」 |
| 窗口落在了别的会话/桌面 | **排除** | 4 个进程都在**桌面会话 1**（交互式会话） |
| 首窗要等宿主握手 | **代码层排除**（平台无关） | `qml/main.qml` 根 `visible: true`；`native/main.cpp:965-976` 直接 `engine.load()` |
| 管道化 stdio 本身压住窗口 | **未排除**（Windows 未验证） | Xvfb 对照只证明 X11 语义；Windows 的 `STARTUPINFO` 覆盖机制不同 |
| `settings.json` 走了 WebUI 回退（`qt-disabled`）/ `DSH_EAC_QT_FALLBACK=web` | 未排除，但与现场矛盾 | 回退时不会有 Qt 进程；4 个 Qt 进程说明 Qt 入口被选中。可留作旁证 |

---

## 5. 仍成立的两个候选（数据尚不足以二选一）

### 候选 A：窗口被创建但**从未显示**（隐藏启动覆盖首个 `ShowWindow`）——与现场最相容

- 机制：stub 的 `nsExec::Exec` 以隐藏方式启动（第一层），插件 `launcher.js:104-109` 再以 `windowsHide: true` 创建 Qt 子进程（第二层）。Windows 上进程**首次** `ShowWindow` 的 `nCmdShow` 会被父进程 `STARTUPINFO.wShowWindow = SW_HIDE` 覆盖，而 `qml/main.qml` 只设 `visible: true`（由 Qt 在首次显示时调 `ShowWindow`）。
- 与现场一致：进程活着、`MainWindowHandle = 0`（隐藏窗口不计入「可见顶层窗口」）、无需任何错误日志。
- **本机无法验证**（无 Windows 宿主）；Xvfb 对照对此**没有效力**。

### 候选 B：窗口**没有被创建**（QML/图形初始化卡住或失败），进程僵在事件循环前

- 机制：若 QML 加载阻塞（例如 `WebFallbackPanel` 的既有 binding loop 之外的新问题）或图形后端初始化失败但未退出进程，也会表现成「进程活着、句柄 0」。
- 区分证据：Qt 子进程的 **stderr**。但按 §2.2，这份 stderr 只有在**内核注入了 logger** 时才可落盘（`logger?.warn('qt: %s')`），是否注入在本环境无法确认——**这正是需要记录的一条未知**。

**二者共用的判据**：`<userDataDir>\logs\dsh-web.log` 里是否有 `qt:` 开头的行。有 = 候选 B 方向（Qt 自己在报错）；完全没有 = 更接近候选 A（无错误、只是不显示）。但前提是该次运行确实往默认路径写日志（见 §3.4），所以这份日志**必须先确认是同一次运行的**。

---

## 6. 诊断脚本的校正（不追加采集要求）

`reports/t186-evidence/` 已按上面口径修正：

- `describe-shortcut-state.ps1`：用户数据目录改为 **`%APPDATA%\Deepseek Harness EAC`**（并在输出里注明 `--user-data-dir` 覆盖时需改路径、`%LOCALAPPDATA%` 是 dpx 根、不是日志根）；日志段报告**大小/mtime/尾部**并明确写出它只能证明「有没有写过字节」；`MainWindowHandle` 一行补上「0 = 没有可见的带标题顶层窗口」的语义；判读表按 §4/§5 的分支重写。
- `qt-child-spawn-bytes.txt`（t187 新增）：把交付插件包里 `launcher.js`/`bridge-service.js` 的哈希、行号与原文摘录固化下来，便于复核「Qt 子进程 windowsHide / stderr 处置 / 空 argv」三条结论，无需重新解包。
- `launch-in-console.cmd`：保留为**可选**复现手段（它能在可见控制台里看到 `desktop-launch` 的 `plan/started/error`，即补上 §3.1 丢掉的那三行），**不作为本次要求**。

---

## 7. 字节证据清单

| 对象 | 标识 |
| --- | --- |
| 候选 Setup | `219 377 108 B`，sha256 `3986bb80…` |
| `EAC-Qt.exe`（NSIS stub） | `118 882 B`，sha256 `103420dc7b0b347e1f6abb76f0dab4ad7d32804e04e03cee2492b4cc1618519c`，PE `0x14c` |
| `node/node.exe` | `85 268 464 B`，sha256 `995a3fb3cefad590cd3f4b321532a4b9582fb9c6575320ed2e3e894caac3e362` |
| `app/dsh-qt-app.exe` | `418 816 B`，sha256 `d4ceaf834ef5e37d31fe32f6180bdc9d324ddff09894f358e1d1a252062e4637`，PE `0x8664`、**subsystem 3（CONSOLE）** |
| 插件包 `deepseek-ai-dsh-qt-app-0.1.0.tgz` | `656 945 B`，sha256 `0b9e78e547e9d50b18df7471ca2bd23014c66a3a0454d79131c612f697bc510a` |
| └ `package/lib/host/launcher.js` | `6 440 B`，sha256 `e280237dda8c116f660440f1227cf14dc61475c5da798a0ca54c86174fde81c6`（spawn `:104-109`，`forwardStderr` `:131-150`） |
| └ `package/lib/host/bridge-service.js` | `24 161 B`，sha256 `f4275f8323f9865f8d3283651664918bdd8f061113d06bb189535e83d166192d`（`launch()` `:185`，失败告警 `:197`，`launchOptions_()` `:604-615`） |

代码引用（仓库 HEAD = 候选提交，逐文件哈希一致）：`installer/windows/launcher.nsi:57-59/63-72/74/76-78`、`scripts/desktop-launch.ts:102-108/239`、`lib/desktop/platform.ts:89-93`、`lib/desktop/environment.ts:114/130`、`lib/desktop/boot-server.ts:87-88/183/205-217/321-322`、`lib/desktop/qt-desktop.ts:419-427`、`qml/main.qml`（根 `ApplicationWindow { visible: true }`）、`native/main.cpp:965-976`。

---

## 8. 本机对照与资源记录

- `reports/t186-evidence/window-map-xvfb.sh` + `.log.txt`：Xvfb 下用与插件同构的 spawn（stdio 全管道、stdin 立即 EOF、宿主零字节）→ 窗口 `IsViewable`。**效力限于 X11 语义**：证明「设计上不等握手」，**不能**用于排除 Windows 的 `SW_HIDE` 行为。
- `reports/t186-evidence/probe-binaries.mjs` + `.log.txt`：用交付 `launcher.js` 实跑二进制解析，记录候选路径与 `QtLaunchError('… unavailable')` 文案。该分支已被本次现场排除，日志仅作**机制留档**。
- 重步骤均走 `flock -w 600 -x /data/qt-phase3/logs/verify.lock` + `systemd-run --scope -p CPUQuota=200% -p MemoryMax=4G` + `nice -n 10`；中间产物只在 `/dev/shm`。
- 环境：`nproc=2`、MemTotal 3.9 GB、Node `v26.13.1`、Qt 6.8.2（Linux 构建）。
- **未在 Windows 实机执行任何一步**；`SW_HIDE` 相关结论保持「未验证」，不据静态推断认定根因。
