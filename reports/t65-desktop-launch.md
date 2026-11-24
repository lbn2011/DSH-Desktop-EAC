# t65 — 原生 Qt 桌面入口接线（S1-A）

基线：`eda8fba`（t64 合同的工作基线，branch `phase3/qt-desktop-entry`）。
分支：`phase3/qt-desktop-launch`（隔离工作树 `/data/qt-phase3/eac/wt/compat-probe`，未 push）。
载荷：t62 锁 + 已校验的 **CI 工件**缓存（不重新 `npm pack`、不读开发树）。

## 1. 结论

1. 真实用户启动命令已存在并可用：`node dsh-desktop/scripts/desktop-launch.js`。它启动 **Node 宿主**（`boot-server.startAndWait`），由宿主拉起内核 `dsh --profile qt-desktop`，再由 profile 里的 `@deepseek-ai/dsh-qt-app` 插件拉起 Qt。**启动器自身从不 exec Qt**。
2. 从入口到渲染的整条链在 Node 22.19.0 + 原锁依赖 + CI 工件下实测成立：宿主状态机 `connecting → connected`、真实 N-API 渲染、`handled:4 / failed:0`、**运行期间整棵进程树零监听**、SIGTERM 后进程树无残留且监听回基线。
3. 缺工件时**显式提示并退出（exit 3）**，不启动内核、不开监听；用户显式 `--web` 时才回退 WebUI（会监听回环端口），并已实测可用。

## 2. 交付物

| 文件 | 语义 |
| --- | --- |
| `dsh-desktop/lib/desktop/desktop-launch.ts` | 启动器核心：`planDesktopLaunch`（纯判定，不写盘）/ `applyQtProfile`（装插件 + 播种受管 patch 块）/ `runDesktopLaunch`（按 sidecar 同序注入 7 个 L2 模块 → `startAndWait`）/ `stopDesktopLaunch` / `desktopLaunchState`；`QT_PROFILE_NAME='qt-desktop'`、`QT_PROFILE_BUNDLES=['@deepseek-ai/dsh-base']` |
| `dsh-desktop/scripts/desktop-launch.ts` | 真实用户命令：`--root/--home/--user-data-dir/--profile/--cache/--node/--probe-file/--exit-after-ms/--grace-ms/--timeout-ms/--web/--json`；退出码 `0 正常 / 1 启动失败 / 2 参数错误 / 3 载荷不全` |
| `dsh-desktop/lib/desktop/profile.ts` | `ProfileCtx` 增加可选 `profileName?()` / `bundles?()`：入口可以指定独立 profile 与 bundle 清单（默认行为不变） |
| `dsh-desktop/lib/desktop/qt-desktop.ts` | ①`ensureQtDesktopPatch` 处理新 profile 的空脚手架 `[]`（否则 `[]` + block sequence = 非法 YAML）；②诊断分类改为「app/addon 缺 → `artifact-missing`；只有插件缺 → `plugin-missing`」 |
| `dsh-desktop/tests/desktop-launch.test.mjs` | 9 例：设置容错、Node 解析、入口三态、缺件提示、显式回退、装包+受管块幂等、CLI exit 3 / exit 2 / `--help` |
| `dsh-desktop/tests/qt-desktop.test.mjs` | +1 例回归：`[]` 脚手架被替换而不是产出非法 YAML（现 22 例） |
| `dsh-desktop/.gitignore` | 忽略 `lib/desktop/{qt-desktop,qt-entry-probe,desktop-launch}.js`、`scripts/desktop-launch.js`（编译产物不入库） |
| `reports/t65-desktop-launch-e2e.cjs` | 参数化验收驱动（无硬编码绝对路径）：调用链、进程树监听、渲染、退出回收、用户配置保留 |

## 3. 真实调用链（实测，run 记录 `/data/qt-phase3/tmp/t65/out/`）

```
CLI            pid 377546  node .../dsh-desktop/scripts/desktop-launch.js --json --root … --cache … --node <node22>
  └─ 内核宿主  pid 377559  <node22> --use-system-ca .../dsh-desktop/scripts/eac-cli.js --profile qt-desktop
       └─ Qt   pid 377575  /data/qt-phase3/tmp/t65/cache/linux-x64/app/dsh-qt-app
```

- 内核命令行**没有** `--host/--port/--no-open`（`boot-server.startServer` 的 qt 分支），故不存在 Web 监听。
- Qt 由插件 `HostBridgeService` 拉起（`appBinary` 来自受管 patch 行），不是启动器直接 exec。
- 取证插件（`lib/desktop/qt-entry-probe.js`，同内核进程）记录：`states: ["connecting","connected"]`、`host.state=connected`、`handled:4 failed:0 timeouts:0 protocolErrors:0`、`transport {framesIn:7, framesOut:5, bytesIn:812, bytesOut:11846}`、`renderer {name:"dsh-qt-app", version:"0.1.0", bridgeSource:"explicit", bridgeDegraded:false, surfaces:8}`、`render.html = "<h1>eac qt entry probe</h1>\n<p>via <strong>napi</strong></p>\n"`、`host.ping → {pending:0, state:"connected"}`。

## 4. 验收表（`node reports/t65-desktop-launch-e2e.cjs …` → **22/22 passed, exit 0**）

| # | 检查 | 结果 |
| --- | --- | --- |
| 1 | 入口计划可读（entry/profile/工件） | PASS `{entry:qt, reason:qt-enabled, profileDir:…/profiles/qt-desktop}` |
| 2 | CLI 走到 started（真实用户命令） | PASS |
| 3 | 入口是 qt 且不监听 WebUI | PASS `{entry:qt, webUrl:"", port:0}` |
| 4 | 调用链含内核 Node 宿主 | PASS |
| 5 | 调用链含 Qt 子进程（由插件拉起） | PASS |
| 6 | 内核不带 `--host/--port` | PASS |
| 7 | 运行期间进程树零监听 | PASS `[]` |
| 8 | 运行期间未新增监听端口 | PASS `[]` |
| 9 | 取证插件写出结果 | PASS `ok=true` |
| 10 | 宿主状态机 connecting → connected | PASS |
| 11 | 真实 N-API 渲染 | PASS `<h1>eac qt entry probe</h1>` |
| 12 | bridge 未降级（`bridgeSource=explicit`） | PASS |
| 13 | CLI 响应 SIGTERM 并退出 | PASS |
| 14 | CLI 退出码 0 | PASS |
| 15 | 进程树无残留 | PASS `[]` |
| 16 | 退出后监听回基线 | PASS `[]` |
| 17 | 用户配置保留（`userNote`/`shareWebProfile`） | PASS |
| 18 | 用户设置 `qtDesktop.enabled` 未被改写 | PASS |
| 19 | Qt profile 不挂 Web 运行时 bundle | PASS `["@deepseek-ai/dsh-base"]` |
| 20 | profile 内装有固定插件 | PASS |
| 21 | 受管 patch 块存在 | PASS |
| 22 | profile 内无第二个 Cordis | PASS `[]` |

## 5. 其他轮次

- **缺件轮**（空缓存 + `qtDesktop.enabled=true`）：`desktop-launch.js` 输出 `plan{entry:prompt, reason:qt-unavailable:artifact-missing}`，**exit 3**，事件流只有 `entry/entry/plan`（无 `started`）；提示原文含三件缺项路径与补救命令 `node scripts/fetch-qt.mjs --source <staged-artifacts> --cache <cache>`。
- **WebUI 回退轮**（`--web --exit-after-ms 15000`）：`plan{entry:web, reason:web-fallback}` → `started{webUrl:http://127.0.0.1:<port>/?token=***, port:<port>}` → `stopped{running:false}`，**exit 0**，`ss -ltn` 前后 diff 为空（令牌已打码，不落库）。
- **单测**：`node --test tests/qt-desktop.test.mjs tests/desktop-launch.test.mjs` → `tests 31 / pass 31 / fail 0 / skipped 0`。
- **构建**：`npx tsc -p tsconfig.json` → 0 error。
- 全部重操作经 `flock /data/qt-phase3/logs/verify.lock` + `systemd-run --scope -p CPUQuota=200% -p MemoryMax=4G` 串行执行。

## 6. 关键设计决定

1. **Qt 入口用独立 profile `qt-desktop`，bundle 只要 `@deepseek-ai/dsh-base`。** 官方 `@deepseek-ai/dsh-web-app` bundle 会挂 Web 运行时（`webserver` 提供 `webServer` 服务），那会凭空监听回环端口——本轮第一次实测就是这么失败的（`listen EADDRINUSE 127.0.0.1:3080`，且 `web-runtime`/`open-in-app`/`directory-picker`/`client-hmr` 五个插件等在 `webServer` 上）。WebUI 回退入口仍用 `web-desktop` profile，两者互不污染。
2. **受管 patch 块**：`# >>> eac-qt-desktop … >>>` 定界，只替换块内内容；块外用户行逐字保留；手写 `id: dsh-qt-app` 视为 `foreign-entry` 不覆盖。
3. **空脚手架 `[]`**：`ensureDesktopProfileInit` 给新 profile 写的 patch 是 `[]`（空 flow sequence），其后追加 block sequence 是非法 YAML；现在只在「文件只有注释 + `[]`」时丢掉脚手架（保留注释），有真实条目时仍是追加。
4. **不重新打包**：验收只读 t62 锁对应的 CI 工件缓存（app `f586cc5a…` 425992 / addon `86bdc061…` 470504 / plugin `b528dfec…` 603582），`fetch-qt --check` 语义不变。
5. **禁止裸 Qt**：启动器只 spawn Node 宿主；Qt 只能由插件拉起（本轮进程树证据即为此）。
6. **旧壳保留**：本任务没有删任何 `tauri-shell/**`；升级/回滚链与旧壳并行存在，按 t64 §4 的 G4 门槛之后再退役。

## 7. 边界与交接

- **Windows / macOS 未实测**（本机 Linux，无 Windows runner）。Windows 上待验：`vendor/node/node.exe` 解析、`taskkill /T` 树回收、Qt 子进程句柄回收、`--user-data-dir` 含空格、MSYS tar 解包（已用 cwd+相对名规避盘符问题，但未在真机跑）。
- **Qt profile 的插件集仍是 `base` 最小集**：桌面功能面（会话/工具/LLM 页等 EAC 内置插件）还没在 Qt profile 里验证过，需在 S1-B 里按需补 bundle 并逐项验收。
- **托盘 / 单实例**（t64 §2 判为「新能力」）未接，属 S1-C，归 Qt app 仓。
- **升级 / 回滚**（S3）未动；G-4 门槛（真实升级 + 回滚）未验。
- 本轮 `--web` 回退轮只证明「显式回退可用 + 退出清理干净」，未重复 t55 的 WebUI 全套用例。
