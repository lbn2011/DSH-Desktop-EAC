# t76 默认入口修复（t73 F-1..F-5 落地）

- 基线：`90fe9b5`（已审 EAC 入口基线）
- 分支：`phase3/t76-default-entry-fix`，工作树 `/data/qt-phase3/eac/wt/compat-probe`
- 固定提交（代码 + 测试 + 验收驱动）：**`2b7711e`**
- 本报告为其后续提交；未推送远端。

## 1. 结论

修复前：`settings.json` 里没有 `qtDesktop` 键时，`desktopEntryFor()` 先把 `!qtDesktopEnabled` 判成 `web`，于是**首次启动就走 WebUI 并真实监听回环端口**，缺件也被同一条路径静默吞掉（t73 §1.2 已实测四场景）。

修复后（本轮实测）：

| 场景 | settings.json | 载荷 | 入口 | 内核监听 | 退出码 | settings.json |
| --- | --- | --- | --- | --- | --- | --- |
| 首次启动 | 不存在 | 齐全 | `qt` / `qt-first-run` | **无（port=0，进程树零监听）** | 0 | **不创建** |
| 首次启动 | 不存在 | 缺失 | `prompt` / `qt-unavailable:artifact-missing` | 无（内核未起） | **3** | 不创建 |
| 显式 WebUI（`--web`） | 不存在 | 齐全 | `web` / `web-fallback` | `127.0.0.1:42707` | 0 | 写 `webPort`（预期） |
| 旧配置（有其它键、无入口偏好） | `{shareWebProfile,removedPlugins,webPort}` | 齐全 | `qt` / `qt-first-run` | 无（port=0） | 0 | **逐字节未变（95B）** |

用户既有**显式**入口选择仍完全生效：`qtDesktop.enabled=false` 或 `DSH_EAC_QT_DESKTOP=0` → WebUI；`=true`/`=1` → Qt；`qtDesktop.fallback="web"` 或 `DSH_EAC_QT_FALLBACK=web` → WebUI（优先级最高）。

## 2. 改动

### `dsh-desktop/lib/desktop/qt-desktop.ts`

```ts
export type QtDesktopState = 'explicit-on' | 'explicit-off' | 'unset';
export function qtDesktopState(
  settings: Record<string, unknown> | undefined | null,
  env: NodeJS.ProcessEnv = process.env,
): QtDesktopState;
```

- env `DSH_EAC_QT_DESKTOP=1` → `explicit-on`，`=0` → `explicit-off`（env 优先）。
- `settings.qtDesktop` 不是对象 → `unset`；`enabled === true` → `explicit-on`；`=== false` → `explicit-off`；其余（含 `{}`）→ `unset`。
- `qtDesktopEnabled()` 改为 `qtDesktopState(...) === 'explicit-on'`，语义与签名不变（向后兼容）。
- `desktopEntryFor()` 新判定顺序：`qtWebFallbackRequested` → `web/web-fallback`；`explicit-off` → `web/qt-disabled`；`diagnosis && !diagnosis.ok` → `prompt/qt-unavailable:<code>`；`unset` → `qt/qt-first-run`；其余 → `qt/qt-enabled`。

### `dsh-desktop/lib/desktop/desktop-launch.ts`

- `qt-first-run` 文案：说明首次启动默认原生 Qt、内核不监听 WebUI，并给出 WebUI 逃生门（`DSH_EAC_QT_FALLBACK=web` 或 `qtDesktop.fallback="web"`）。
- `explicit-off` 文案：说明是用户显式关闭，回原生需 `qtDesktop.enabled=true` / `DSH_EAC_QT_DESKTOP=1`。
- 未改 `runDesktopLaunch()`：`prompt` 仍在起内核前返回；Qt 入口不调 `saveSettings()`（只有 web 入口写 `webPort`），这是「旧配置逐字节不变」的来源。

### 测试（+6 例）

`dsh-desktop/tests/qt-desktop.test.mjs`（26 例）：首次有件 → `qt/qt-first-run`；显式关闭两路（env 与 settings）→ `web/qt-disabled`；首次缺件 → `prompt/qt-unavailable:plugin-missing`；旧配置 → `qt/qt-first-run` 且原对象不被改写；`qtDesktopState` 六种输入区分。

`dsh-desktop/tests/desktop-launch.test.mjs`（12 例）：新增 `withCleanEntryEnv()` 隔离 `DSH_EAC_QT_DESKTOP`/`DSH_EAC_QT_FALLBACK`；首次有件（含 `plan.profileName === QT_PROFILE_NAME`、不创建 settings.json）；首次缺件；显式关闭；旧配置逐字节不变。

### 验收驱动 `reports/t76-default-entry-e2e.cjs`

四轮全部走**真实用户命令** `scripts/desktop-launch.js`，参数化（`--root/--cache/--base/--node/--grace-ms/--timeout-ms/--display`），自带私有 `Xvfb`（无 Xvfb 时退 `QT_QPA_PLATFORM=offscreen`），逐轮记录 plan/started 事件、CLI→内核→Qt 进程树、`ss -ltnpH` 监听、探针渲染、退出码与 `settings.json` 前后字节。

## 3. 实测证据

环境：Node **v22.19.0**；载荷取已校验缓存 `/data/qt-phase3/tmp/t65/cache`（app 425992 / addon 470504 / plugin 603582，与 t62 锁一致，**未重新打包**）；全部经 `flock /data/qt-phase3/logs/verify.lock` + `systemd-run --scope -p CPUQuota=200% -p MemoryMax=4G`。

```
node reports/t76-default-entry-e2e.cjs \
  --root /data/qt-phase3/eac/wt/compat-probe/dsh-desktop \
  --cache /data/qt-phase3/tmp/t65/cache \
  --base /data/qt-phase3/tmp/t76 \
  --node <node 22.19.0 绝对路径>
→ 34/34 checks passed, exit=0（证据 /data/qt-phase3/tmp/t76/result.json）
```

- 首次有件：CLI pid 519455 → 内核 519468 → Qt 519484；`started{entry:qt,port:0}`；运行期进程树零监听、无新增端口；探针 `states=["connecting","connected"]`、`render.html="<h1>eac qt entry probe</h1>\n<p>via <strong>napi</strong></p>\n"`；SIGTERM 后 exit 0、无残留。
- 首次缺件：事件仅 `entry,entry,plan`；`exit 3`；零监听；`settings.json` 不存在。
- 显式 WebUI：`started{entry:web,port:42707}`，进程树内确有 `127.0.0.1:42707`（pid 519515），SIGTERM 后监听回基线。
- 旧配置：`entry:qt/qt-first-run`、`port=0`、`settings.json` 95B 逐字节未变、探针 connected（`handled:4 failed:0`）并完成渲染。

单测：`node --test dsh-desktop/tests/qt-desktop.test.mjs` → 26/26；`node --test dsh-desktop/tests/desktop-launch.test.mjs` → 12/12；`cd dsh-desktop && ./node_modules/.bin/tsc -p tsconfig.json` → exit 0。

## 4. Windows 打包交接

- 固定提交：`2b7711e`（分支 `phase3/t76-default-entry-fix`，工作树 `/data/qt-phase3/eac/wt/compat-probe`）。不要用 `90fe9b5` 打载荷——那是修复前的默认行为。
- 必需编译产物（由该提交的 TS 源经 `cd dsh-desktop && ./node_modules/.bin/tsc -p tsconfig.json` 生成；`dsh-desktop/.gitignore` 忽略 `.js`，所以必须现场编译，不能只拷仓库）：
  - `dsh-desktop/lib/desktop/qt-desktop.js`（含 `qtDesktopState`、新 `desktopEntryFor`）
  - `dsh-desktop/lib/desktop/desktop-launch.js`（含首次启动文案）
  - `dsh-desktop/scripts/desktop-launch.js`（用户入口）
  - 同批的 `lib/desktop/*.js` 全量（`boot-server`、`profile`、`proc`、`plugin-ops` 等，互相 require）
- 自检：`grep -c qtDesktopState dsh-desktop/lib/desktop/qt-desktop.js` 应 ≥ 2；`grep -c qt-first-run dsh-desktop/lib/desktop/desktop-launch.js` 应 ≥ 1。
- 行为确认：缺件时 `entry=prompt`，**不启动内核、不开监听**，CLI 退出码 **3**；首次有件默认 `entry=qt`、`port=0`。
- 额外 env 需求：**不需要**。启动器把 `DSH_QT_APP_BINARY` / `DSH_QT_NAPI_PATH` / `DSH_QT_CONFIG_DIR` 写进受管 patch 块（`hostEnv`），内核 `childEnv()` 再透传给插件与 Qt 进程。
- Qt 运行时：QML 全部内嵌进可执行文件的 qrc（`CMakeLists.txt:48/80/242`），**不需要** `QML2_IMPORT_PATH`；只需 Qt DLL 与 platform plugins，建议用 `windeployqt` 生成部署树，不要手写搜索路径。
- 验收专用开关：`--probe-file <lib/desktop/qt-entry-probe.js>` 会额外往受管块里插一行探针插件，**正式启动不要传**（本次四轮只在 Qt 轮传）。

## 5. 边界

- 仅在 Linux（Xvfb）实测；Windows 入口行为由本提交的判定逻辑与单测保证，实机验收待 windows-builder。
- `shareWebProfile` 在 Qt 入口仍被忽略（`profile.ts:72` 的 `profileName()` 覆盖优先），t73 D-A 待决策，本轮未改。
- 未触碰 `tauri-shell/**`、托盘/单实例、升级回滚链。
