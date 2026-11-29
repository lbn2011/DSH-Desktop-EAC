# t186 — 已交付 Windows 快捷方式「启动后无首窗」的断点定位

日期：2026-11-29 ｜ 目标产物：`t182/t183` 候选（Setup `219 377 108 B`，sha256 `3986bb80…`）
被审代码：候选记录的 source commit `19553f0`（下称「候选提交」）与工作树 HEAD 逐文件一致（下文 §2 给出核对命令与结果）
性质：只读诊断 + 本机可做的等价对照。**未重建安装包、未修改载荷、未触碰任何用户数据、未推送。**

---

## 0. 结论先行（按证据强度分三层）

| 层 | 内容 |
| --- | --- |
| **已核实（客观事实，取自交付字节）** | ①快捷方式路径上**没有任何落盘启动日志**：`nsExec::Exec` 会丢弃子进程 stdout/stderr，而 `desktop-launch` 的全部输出只走 `process.stdout.write`。②被随包插件解析 Qt 二进制时**只认 `<插件包根>/build/dsh-qt-app.exe`**；交付载荷把它放在 `dsh-desktop/vendor/qt/windows-x64/app/`，只能靠内核侧播种的 `config.appBinary` 才能找到。③Qt 应用的窗口在 QML 加载后立即显示，**不依赖宿主握手**（代码 + 本机等价对照）。④`dsh-qt-app.exe` 是 **CONSOLE 子系统**（PE subsystem 3），不是 GUI 子系统。 |
| **已排除（本机可做的等价对照推翻了这些假设）** | 「首窗要等宿主 hello/hello.ack 才显示」——在 stdio 全管道、stdin 立即 EOF、宿主一个字节都没发的条件下，窗口照样映射（`Map State: IsViewable`，详见 §4）。 |
| **未验证（本机无 Windows，不得据静态推断认定）** | `windowsHide: true` 与 nsExec 的隐藏启动是否压掉了首窗；平台插件 / VC 运行库 / 首次播种失败在本机的具体表现。这三类只能靠 §5 的只读采集在有问题的机器上判定。 |

**根因尚未认定。** 本报告的价值是把链路压到 3 条可判定的分支，并给出用户机上 5 分钟可完成的只读取证。

---

## 1. 链路与每一跳的可观测性

```
快捷方式 ──► %INSTDIR%\EAC-Qt.exe            NSIS stub（118 882 B，sha256 103420dc…，PE 0x14c）
             │  设 QT_PLUGIN_PATH / QML_IMPORT_PATH / QML2_IMPORT_PATH      launcher.nsi:57-59
             │  缺 node\node.exe 或 desktop-launch.js → MessageBox + exit 3   launcher.nsi:63-72
             └─► nsExec::Exec "node\node.exe desktop-launch.js --node node\node.exe"   launcher.nsi:74
                   │  退出码 ≠ 0 → MessageBox（提示看 %USERPROFILE%\.dsh 或装 vc_redist）+ exit 1   launcher.nsi:76-78
                   │
                   ▼
             node desktop-launch.js  ── runDesktopLaunch()
                   │  ① diagnoseQtArtifacts：按产物锁校验 vendor/qt 缓存里的 app/addon/plugin
                   │  ② installQtPlugin + ensureQtDesktopPatch：往 profile 的 cordis.patch.yml 写托管块
                   │     （含 config.appBinary / napiPath / hostEnv.DSH_QT_APP_BINARY）
                   │  ③ 以「无 WebUI」形态起内核，windowsHide:true、stdio ['ignore','pipe','pipe']
                   │     → 内核 stdout/stderr 落 <userDataDir>\logs\dsh-web.log（boot-server.ts:183）
                   │  ※ 本进程除 stdout 外不写任何日志；exit 0 / 1(启动失败) / 3(载荷不全)
                   ▼
             dsh 内核（node）── 按 profile 的 cordis.patch.yml 装配插件
                   │  日志：<userDataDir>\logs\dsh-web.log（userDataDir = %LOCALAPPDATA%\Deepseek Harness EAC）
                   ▼
             @deepseek-ai/dsh-qt-app 插件 ── HostBridgeService.launch()
                   │  launchQtHost()：spawn(appBinary, [], { stdio:['pipe','pipe','pipe'], windowsHide:true })
                   │  stderr → logger?.warn('qt: %s')  → 只有 dsh-web.log 记得到
                   │  找不到二进制 → QtLaunchError(code 'unavailable') → 内核继续跑，无窗口、无弹窗
                   ▼
             dsh-qt-app.exe（CONSOLE 子系统）
                   qml/main.qml:34-43  ApplicationWindow { visible: true }
                   native/main.cpp:965-976  QQmlApplicationEngine::load(qrc:/qml/main.qml)
```

**这条链上「成功」的判据是什么？** 只有 `desktop-launch` 的退出码：0 表示「内核已启动」（它 `emit('started')` 后一直等信号，直到 Ctrl-C 或内核退出）；它**从不等待、也不验证首窗是否出现**。也就是说：Qt 插件没把 Qt 拉起来、Qt 起来了但窗口被隐藏、Qt 崩了——三者都可能是「快捷方式看起来跑了、没有窗口、没有任何提示」。

**日志去向（这是当前最大的可诊断性缺口）**：快捷方式路径上唯一的落盘产物是 `<userDataDir>\logs\dsh-web.log`（`%LOCALAPPDATA%\Deepseek Harness EAC\logs\dsh-web.log`）。stub 的提示文案让用户去看 `%USERPROFILE%\.dsh`——那里是 **profile** 目录（`%USERPROFILE%\.dsh\profiles\web-desktop\cordis.patch.yml`），不是桌面日志目录，属误导（`lib/desktop/environment.ts:114/130`、`lib/desktop/boot-server.ts:87-88`）。

---

## 2. 已核实的事实（含核对方式）

1. **口径对齐**：候选提交 `19553f0` 与我读的代码逐文件同哈希（`launcher.nsi`、`desktop-launch.ts`、`boot-server.ts`、`environment.ts` 四份均 `SAME`）：

   ```bash
   for p in dsh-desktop/installer/windows/launcher.nsi dsh-desktop/scripts/desktop-launch.ts \
            dsh-desktop/lib/desktop/boot-server.ts dsh-desktop/lib/desktop/environment.ts; do
     git show 19553f0:$p | sha256sum; git show HEAD:$p | sha256sum; done
   ```

   因此 §1 的跳点就是**交付代码里的跳点**，不是仓库里某个更新的版本。
2. **插件字节是交付字节**：`dsh-desktop/vendor/qt/windows-x64/plugin/deepseek-ai-dsh-qt-app-0.1.0.tgz` 的 sha256 = `0b9e78e5…c510a`，与产物锁一致；`lib/host/launcher.js:104-109` 的 `spawn(..., { stdio: ['pipe','pipe','pipe'], windowsHide: true })` 就在这份字节里。
3. **stub 只有一个可执行入口**：`launcher.nsi:74` 的 `nsExec::Exec`，退出码经 `Pop $0` 交给 `:76-78` 的 MessageBox 分支。`nsExec::Exec` 不保留子进程输出（NSIS 的 `ExecToLog` 才会写日志），而 `desktop-launch` 只有 `process.stdout.write`（`scripts/desktop-launch.ts:102/106`，全文件无 `writeFile`）——**快捷方式路径上 launcher 的 plan/started/error 三行全部丢失**。
4. **插件的二进制解析只认 `<插件包根>/build/…`**：`lib/host/launcher.js:11-20` 决议顺序 = `options.binaryPath` → `DSH_QT_APP_BINARY` → `<packageRoot>/build/dsh-qt-app.exe` → `<packageRoot>/build/Release/dsh-qt-app.exe`。载荷里没有这两个目录，只有 `vendor/qt/windows-x64/app/dsh-qt-app.exe`。→ 插件能否找到 Qt，完全取决于内核侧播种的 `config.appBinary`（`qt-desktop.js` `renderQtPatchEntry` 写 `appBinary:` 与 `hostEnv.DSH_QT_APP_BINARY`）是否在、是否还指向存在的文件。
5. **首窗不依赖握手**：`qml/main.qml:34-43` 根元素为 `ApplicationWindow { visible: true }`，`native/main.cpp:965-976` 直接 `engine.load()`；插件 `bridge-service` 的 hello/hello.ack 发生在 spawn 之后。→ 「等握手才显示」在设计上不成立。
6. **`dsh-qt-app.exe` 是 CONSOLE 子系统**（PE `machine 0x8664`、`subsystem 3`、6 节、`418 816 B`、sha256 `d4ceaf83…`）。这一点与「隐藏启动」假设相关：Windows 进程首次 `ShowWindow` 的 `nCmdShow` 会被父进程 `STARTUPINFO`（`STARTF_USESHOWWINDOW`/`wShowWindow`）覆盖，而 `windowsHide: true` 正是以 `SW_HIDE` 创建子进程。**这是 Windows 专属机制，本机无法验证**，只能由 §5 的现场取证判定。
7. **载荷完整性已由 t183 复核**（本报告不重复）：`vendor/qt` 下 app/addon/plugin 三件与产物锁逐件匹配；`app/plugins/platforms/qwindows.dll` 在包内；`Qt6Core.dll` 需要系统装 `vc_redist.x64`。

---

## 3. 三条可判定分支（按「先查最省事的那条」排序）

> 判定用的现场信号全部来自 §5 的只读采集，不需要改安装。

### 分支 1：插件根本没把 Qt 拉起来（进程表里没有 `dsh-qt-app.exe`）

- 机制：`config.appBinary` 缺失/过期 → `resolveQtBinary` 返回 null → `QtLaunchError('Qt host binary not found; tried: …')` → `bridge-service` 只 `logger?.warn('failed to launch the Qt host: …')`，内核继续跑，`desktop-launch` 仍 exit 0、仍打 `[started]`（但那一行被 nsExec 丢掉）。
- 本机已复现这条路径的判定逻辑（用交付的 `launcher.js`）：`reports/t186-evidence/probe-binaries.log.txt`

  ```
  candidates: [{"path":"<pluginRoot>/build/dsh-qt-app","source":"build"},
               {"path":"<pluginRoot>/build/Release/dsh-qt-app","source":"build-release"}]
  resolveQtBinary -> null
  launchQtHost threw: QtLaunchError | Qt host binary not found; tried: … | code = unavailable
  payload app actually lives at: /INSTALL/dsh-desktop/vendor/qt/windows-x64/app/dsh-qt-app.exe
  is that path among the candidates? false
  ```

- 现场信号：进程表无 `dsh-qt-app.exe`；`dsh-web.log` 出现 `failed to launch the Qt host` / `unavailable`；或 profile 的托管块里没有 `appBinary:`，或 `appBinary` 指向的文件不存在（`qt-desktop.js` 的 `foreign-entry` 分支会拒绝改写用户自写的 `id: dsh-qt-app` 行，这是「块没被播种」的现实入口）。
- 处置方向（留给后续任务，不在本次范围）：让 `unavailable` 变成用户可见（MessageBox 或 stub 回读日志尾部），或把 `vendor/qt/<platform>/app/` 纳入解析候选。

### 分支 2：Qt 起来了但没有窗口（进程表里有 `dsh-qt-app.exe`，`MainWindowHandle = 0`）

- 机制候选：
  - 2a **隐藏启动**：`windowsHide: true`（插件 `launcher.js:108`）+ nsExec 的隐藏启动 → 首个 `ShowWindow` 被 `SW_HIDE` 覆盖。Windows 专属，**未验证**。
  - 2b **平台插件失败**：`qwindows.dll` 在包内、stub 也设了 `QT_PLUGIN_PATH`，但 Qt 6 更认 `QT_QPA_PLATFORM_PLUGIN_PATH`；失败时应用通常**直接退出**并往 stderr 打 `could not find or load the Qt platform plugin "windows"`——这类行只会出现在 `dsh-web.log`（经插件 `forwardStderr` → `logger.warn('qt: %s')`）。
- 现场信号：`dsh-qt-app.exe` 在、`MainWindowHandle = 0`；`dsh-web.log` 里 `qt:` 开头的行决定是 2a 还是 2b（有平台插件错误行 = 2b；只有正常帧/没有行 = 更接近 2a）。
- 可判定的对照：§5 的 `launch-in-console.cmd`——**同一条命令行、但保持可见控制台**。窗口出现 → 差异只剩「隐藏启动」这一项（分支 2a）；窗口仍不出现 → 分支 2b/1。

### 分支 3：根本没走到 Qt 装配（没有 node.exe，或 stub 弹了框）

- 机制候选：VC 运行库缺失（`VCRUNTIME140*.dll` 不在 `System32`）；载荷不全（`diagnoseQtArtifacts` 不 ok → `entry='prompt'` → `desktop-launch` 返回 3 → stub `:76-78` 弹 MessageBox 并 exit 1）；`settings.json` 里被设成 `qt-disabled` 或 `DSH_EAC_QT_FALLBACK=web` → 走 WebUI 回退（用户会看到浏览器而不是 Qt 窗口）。
- 现场信号：进程表只有 `EAC-Qt.exe` 或全空；`System32` 缺 VC DLL；`dsh-web.log` 不存在（说明内核没起，或日志目录没建）；`settings.json` 的 qt 键。

---

## 4. 本机可做的等价对照（已执行）

目的只有一个：**用可执行证据划掉「平台无关」的假设**，其余留给现场。

`reports/t186-evidence/window-map-xvfb.sh`（Xvfb + 与插件同构的 spawn 形态：`stdio` 三条全管道、`stdin` 立即 EOF、宿主一个字节都不发）：

```
== app alive after 5 s ==            yes
== top-level windows ==              0x20000d "dsh-qt-app"  1280x800+0+0
== map state of the app window ==    Map State: IsViewable      Override Redirect State: no
== stdout (with no host at all) ==   {"kind":"hello","role":"qt","qt":"6.8.2",…}
                                     {"kind":"evt","name":"transport.state","payload":{"state":"connecting"}}
```

结论与边界：

- **划掉**「首窗要等宿主握手」：窗口在只有 `hello`、`transport.state=connecting` 的状态下就已 `IsViewable`。
- **划掉**「管道化 stdio / 非 detached spawn 本身会压住窗口」：同一 spawn 形态下窗口正常映射。
- **不能**据此判断 Windows 的 `SW_HIDE`/`nsExec` 行为：那是 Windows 特有的启动信息语义，Linux/X11 无以对应。**因此分支 2a 仍未验证。**
- 版本边界：这里跑的是本机 Linux 构建（`dsh-qt-app/0.1.0`，Qt 6.8.2），与候选里的 Windows 构建（appCommit `1991826`）不是同一份二进制；该对照证明的是**设计层**（`visible: true` 立刻显示、与握手解耦），不是对交付二进制的行为断言。

---

## 5. 用户已有安装的只读诊断（5 分钟，三步）

素材均在 `reports/t186-evidence/`，**都不写安装目录、不改设置、不重装**：

1) **采集现场状态**（只读：哈希、进程表、窗口句柄、托管块、日志尾部）

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File describe-shortcut-state.ps1
# 装到非默认目录时：  -InstallDir "D:\EAC Qt"
# 想留档：            ... *> t186-state.txt
```

脚本末尾自带判读表；关键三行是：

- `running processes` —— 有没有 `node.exe` / `dsh-qt-app.exe`；
- `dsh-qt-app window  pid=… MainWindowHandle=0` —— 进程活着但没有顶层窗口（分支 2）；
- `appBinary resolves` + `dsh-web.log` 尾部 —— 有没有 `unavailable` / `qt: …platform plugin…`。

2) **在可见控制台复跑同一条命令行**（判定分支 2a 的唯一低成本办法）

```cmd
launch-in-console.cmd
:: 装到非默认目录时： launch-in-console.cmd "D:\EAC Qt"
```

它照抄 `launcher.nsi:57-59` 的三个环境变量和 `:74` 的命令行，只多了 `--json --probe-file %TEMP%\t186-probe.json --exit-after-ms 25000`，并把 launcher 的 `plan` / `started` / `error` 三行留在屏幕上。判读：

| 观察 | 指向 |
| --- | --- |
| 窗口出现 | Qt 与应用都没问题 ⇒ 差异只剩「隐藏启动」（分支 2a） |
| exit 0 但没窗口 | Qt 侧失败，答案在 `dsh-web.log`（分支 1/2b） |
| exit 3 | 载荷不全（stub 会弹框，分支 3） |
| exit 1 | 起来之前就失败，错误行点名原因 |

3) **把两份材料回传**：`t186-state.txt` + 同一次运行的 `dsh-web.log` 尾部（若不想整份给，取最后 120 行即可）。

---

## 6. 若现场指向分支 2a，最小的代码改动方向（供后续任务，本任务未实施）

1. **stub 侧把输出落地**：`nsExec::Exec` → `nsExec::ExecToLog`，或把 launcher 的 `--json` stdout 重定向到 `%LOCALAPPDATA%\Deepseek Harness EAC\logs\launcher.log`；同时把弹框文案里的 `%USERPROFILE%\.dsh` 改成真实日志路径。
2. **Qt 子进程别用隐藏启动**：Windows 上 `spawn(appBinary, [], { windowsHide: false })`，或显式 `SW_SHOWNORMAL`；`windowsHide: true` 对 GUI 首窗是有代价的（首个 `ShowWindow` 被 `SW_HIDE` 覆盖）。
3. **让 `unavailable` 可见**：`launchQtHost` 失败时除了 `logger.warn`，再在 stub 退出码/弹框上体现，避免「内核活着、什么都不显示」。
4. **解析候选补上载荷布局**：`discoverQtBinaries()` 增加 `<pluginRoot>/../../dsh-desktop/vendor/qt/<platform>/app/`（或让 `appBinary` 缺失时直接失败并报缺）。

---

## 7. 本报告用到的命令与资源

- 只读核对：`git cat-file -t 19553f0`、逐文件 `git show <rev>:<path> | sha256sum`、`strings`/PE 头解析（Python 读 `e_lfanew`/`Subsystem`）、`grep` 读交付 `lib/**` 与 `scripts/**`。
- 等价对照（重步骤，全部走共享锁与非特权限额）：
  `flock -w 600 -x /data/qt-phase3/logs/verify.lock systemd-run --scope -p CPUQuota=200% -p MemoryMax=4G --collect --quiet nice -n 10 bash window-map-xvfb.sh <build>/dsh-qt-app`
- 两份本机对照的原始输出已随记录保存：`reports/t186-evidence/window-map-xvfb.log.txt`、`reports/t186-evidence/probe-binaries.log.txt`
- 夹具/中间产物只落在 `/dev/shm/t186`；交付物仅为 `reports/t186-windows-shortcut-first-window.md` 与 `reports/t186-evidence/*`。
- 环境：`nproc=2`、`MemTotal 3.9 GB`（可用约 573 MB）、Node `v26.13.1`、Qt 6.8.2（Linux 构建）。
- **未在 Windows 实机执行任何一步**（无可用 Windows runner，沿用 t67/t160 已记录的阻断）；`SW_HIDE` 相关结论保持「未验证」。
