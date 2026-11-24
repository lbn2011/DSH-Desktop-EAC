# t55 — EAC 默认原生 Qt 桌面入口（接线 + 证据）

日期：2026-11-25。执行：host-architect（t55, attempt 079344b0）。
工作树：`/data/qt-phase3/eac/wt/compat-probe`，分支 `phase3/qt-desktop-entry`，基线 `677f27a`（t53 已审提交，父 `bfc6373`）。
范围：`dsh-desktop/lib/desktop/`、`dsh-desktop/tests/`、`reports/`。未改 `tauri-shell/`、未改 `.github/`、未推送、未动主脏树。

## 1. 结论摘要

- 入口接线已落地：EAC 侧新增 `qt-desktop`（产物诊断 / patch 播种 / 插件 tarball 安装 / 入口决策）与 `qt-entry-probe`（诊断探针），`boot-server` 增加「原生 Qt 入口」分支——不监听 WebUI，就绪由宽限期判定。
- 机制链路已在**真实入口**跑通：`boot-server.startAndWait()` → 内核 `--profile qt-headless`（无 `--host/--port/--no-open`）→ 插件 `HostBridgeService` 自行拉起 Qt 子进程 → `hello/hello.ack` → `connected` → N-API 渲染 → `host.ping` → 退出回收。全程 `ss -ltn` 前后一致（**零新增监听**），退出后无残留 Qt 进程。
- **正式验收已在 Linux 上完成**（§4.2）：t62 的插件锁落地后（提交 `80593b4`，新增 `linux-x64-plugin` / `windows-x64-plugin`），本分支 rebase 到该锁之上，用**全部来自 CI 工件的已校验载荷**（app `f586cc5a…`、addon `86bdc061…`、plugin `b528dfec…`，`fetch-qt --check` 5/5 ok）从正式入口启动 Qt：握手、渲染、零新增监听、退出无残留全部成立，载荷无一是开发树现打。
- 仍待托管/跨平台验证：`80593b4` 尚待 t63 复审；Windows 未跑（t62 的 Windows 缓存仅在 Linux 文件系统上校验过）；macOS 锁标记 unavailable。

## 2. 载荷来源与对 t55 早期结论的更正

### 2.1 更正：产物锁 8/8 正确，此前「Linux ZIP 无工件可满足」的结论是错的

t59（`reports/t59-qt-artifact-provenance.md`）按 run + artifact ID 从 GitHub 逐项重取，结论：锁文件 8 项成员哈希全部一致，其中 `linux-x64-archive-zip` 的成员哈希是 `c07663a7…286f4`，与锁一致。

我此前的判断（「lock 的 `linux-x64-archive-zip` 无任何 CI 工件可满足，test-run 包不含 zip、build-run zip 大小/哈希不符」）来自两处取样错误，特此更正：

1. 我把 **build run 的 package 工件**（`14938334192`，714324B zip，内部成员 360108B）当成了 `linux-x64-archive-zip` 的来源；锁里该条目指向的是 **test run 的 package 工件**（`14940270793`）。
2. 我下载 test-run 包后只看到 tar.gz 与 sidecar，未按成员逐个比对就下了「不含 zip」的判断。

正确的读法：锁的 `*-archive-*` 项对应 test run 的 package 工件成员；`*-app` 项对应 build run 的裸二进制；`*-addon` 项对应 napi-prebuild 工件的 `linux-x64/qt-bridge.node` 成员。三项各自独立校验，均真实。

### 2.2 t59 的隐含关系：同提交两次编译，`*-app` ≠ 归档内 app

package job 与 build job 各自编译，产物不同（Linux：test-run 归档内 `46c3c024…`、build-run 归档内 `8aec6850…`、build-run 裸 app `f586cc5a…`）。因此**不能**把裸 app 的摘要套到归档成员上，也不能混装两组。

本入口的实现遵循该结论：入口只消费 **build-run 裸 app**（锁 `*-app`）+ **单独锁定的 addon**（锁 `*-addon`），逐个按自己的 `size`/`sha256` 校验；`*-archive-*` 项只作为分发包外壳的完整性证据，**不参与入口装配**。`diagnoseQtArtifacts` 的判定天然满足这一点：每个 artifact 用自己的锁项校验，跨 artifact 的二进制同一性不做假设。

### 2.3 入口还需要的第三件载荷：可安装的 JS 插件包

t54 已证明：内核从 profile 装配 Qt 能力时，需要 `@deepseek-ai/dsh-qt-app` 作为 npm 包（`package.json` + `lib/**/*.js`，QML 已编进二进制）。当前所有 CI 工件都不含它（归档只有 `bin/dsh-qt-app` + LICENSE + notices；build-run zip 另含 addon，同样无 `lib/`、无 `package.json`）。因此本实现把插件包建模为锁里的第三个 kind：`plugin`（npm tarball），缺失时诊断给出 `plugin-missing`，入口决策返回 `prompt`。

## 3. 代码改动

### 3.1 `dsh-desktop/lib/desktop/qt-desktop.ts`（新增）

- 常量：`QT_LOCK_RELATIVE`、`QT_CACHE_RELATIVE`、`QT_PATCH_BEGIN/END`（受管块定界）、`QT_PLUGIN_ID`、`QT_PLUGIN_NAME`、env 名（`DSH_EAC_QT_DESKTOP`、`DSH_EAC_QT_FALLBACK`、`DSH_QT_APP_BINARY`、`DSH_QT_NAPI_PATH`）。
- `hostQtPlatform(platform, arch)`：`win32→windows-*`、`darwin→macos-*`。
- `diagnoseQtArtifacts()`：读锁 → 平台可用性 → app/addon 结构 → 逐件 `lstat`/`size`/`sha256`（拒绝符号链接）→ 返回 `{app, addon, plugin}` 三个 ref。失败码：`lock-missing | lock-invalid | platform-unavailable | artifact-missing | artifact-corrupt | plugin-missing`，附 `problems[]`（含 `expectedPath`）与 `remedy`（指向 `fetch-qt.mjs`）。
- `desktopEntryFor()`：三态 `qt | web | prompt`。`web-fallback` → web；未启用 → web（保持今天的默认行为）；启用但载荷不全 → **prompt（不自动开监听）**；全部校验通过 → qt。
- `renderQtPatchEntry()` / `ensureQtDesktopPatch()` / `readQtPatchEntry()`：只在自有定界块内写 `- insert:` 行；用户块外内容逐字保留；手写的 `id: dsh-qt-app` 不覆盖（`foreign-entry`）。
- `installQtPlugin()`：只接受带 64 位 `sha256` 的 tarball，逐字节校验 → 解包到 profile 内临时目录 → 核对 `package.json` 的 `name`/`version` → 原子换入 → 写 `.eac-qt-plugin.json` marker。幂等（同摘要返回 `up-to-date`），失败不留半装。

### 3.2 `dsh-desktop/lib/desktop/qt-entry-probe.ts`（新增）

EAC 自有诊断插件（绝对路径可被内核加载，t54 已验证）：仅当 `DSH_EAC_QT_PROBE_FILE` 设置时动作，`ctx.inject(['qtRenderer','hostBridge'])` → 等 `connected` → `await renderer.renderMarkdown(...)` → `host.invoke('host.ping')` → 可选 `host.quit`，结果 JSON 原子落盘。

### 3.3 `dsh-desktop/lib/desktop/boot-server.ts`（改）

- `BootServerCtx` 新增 `desktopEntry?()`、`qtEntryGraceMs?()`；`WatchOpts` 新增 `entry`/`qtGraceMs`。
- `startServer`：qt 入口不选 Web 端口（`webPort = 0`）、spawn 参数去掉 `--host/--port/--no-open`、日志写明「不监听 WebUI」。
- `watchServerProc`：qt 入口用宽限期判定就绪（子进程存活即成功，提前退出走 exit 分支），stderr 尾部进错误消息；HTTP 探活与 60/180s 引导计时**仅 web 生效**。
- `startAndWait`：qt 入口跳过 `waitUntilUp`（无 URL 可探），返回 `{webUrl:'', port:0, entry:'qt'}`；`state()` 同样带 `entry`。

### 3.4 `dsh-desktop/tests/qt-desktop.test.mjs`（新增，21 例）

覆盖：平台映射；诊断 ok / `plugin-missing`（锁无条目 / 条目在但文件缺失两种）/ `artifact-corrupt` / `platform-unavailable` / `lock-missing`；patch 渲染与 yaml 可解析；播种 `created|unchanged|appended|updated|foreign-entry`（含用户行逐字保留）；读回（含引号转义）；入口三态决策；插件安装（成功、幂等、sha 拒绝、包名拒绝、空摘要拒绝，且都不留残留目录）。

## 4. 验证证据

所有重操作均在 `flock /data/qt-phase3/verify.lock` + `systemd-run --scope -p CPUQuota=200% -p MemoryMax=4G` 内串行执行。

| 命令 | 结果 | 日志 |
| --- | --- | --- |
| `npx tsc -p tsconfig.json` | exit 0（无输出） | — |
| `node --test tests/qt-desktop.test.mjs` | `tests 21 / pass 21 / fail 0 / skipped 0`，exit 0 | `/data/qt-phase3/logs/t55-qt-desktop-tests.log` |
| `node run-entry-e2e.cjs`（Node 22.19.0，真实入口） | exit 0 | `/data/qt-phase3/logs/t55-entry-e2e.log` |
| `diff ss-before.txt ss-after.txt` | 无差异（`listeners identical`） | 同上目录 |
| `node scripts/fetch-qt.mjs --source <staging-ci> --platform linux-x64 --cache <dist-root>/vendor/qt` | 5 项全部 `cached`，exit 0 | `/data/qt-phase3/logs/t55-acceptance-e2e.log` |
| `node scripts/fetch-qt.mjs --check --platform linux-x64 --cache …` | `check ok` × 5（archive-tar-gz/archive-zip/app/addon/plugin），exit 0 | 同上 |
| `node run-acceptance.cjs`（§4.2，全 CI 工件载荷） | exit 0 | 同上 |

真实入口关键输出（逐字）：

```
[dsh] 启动（原生 Qt 入口，不监听 WebUI）: "<node22>" "<kernel>/lib/bin.js" --profile qt-headless
[started] {"webUrl":"","port":0,"entry":"qt"}
[state] {"running":true,"webUrl":"","entry":"qt"}
[probe] {"states":["connecting","connected"],"hostState":"connected","handled":4,"failed":0,
         "bridgeSource":"explicit","bridgeDegraded":false,
         "html":"<h1>eac qt entry probe</h1>\n<p>via <strong>napi</strong></p>\n"}
[dsh] 进程退出 code=0 signal=null
[stopped] {"running":false,"webUrl":"","entry":"qt"}
```

- `handled:4 / failed:0`：Qt 启动即发的 `llm.providers.list`×2、`llm.default.get`×2 全部由 Node 侧应答。
- `bridgeSource:"explicit"`：addon 由 `DSH_QT_NAPI_PATH` 显式加载，`bridgeDegraded:false`。
- `html` 是真实 N-API 渲染结果（`<strong>` 来自 cmark-gfm）。
- 退出后 `pgrep` 无 `dsh-qt-app` 残留。

负例（保留，未删除）：入口决策在载荷缺失时返回 `prompt` 而非 `web`——即「不自动开启监听」；`installQtPlugin` 对未校验 tarball / 包名不符 / 空摘要三种情况均抛错且不留半装。

## 4.2 正式验收（全 CI 工件载荷，Linux）

`reports/t55-acceptance-e2e.cjs`（同 §4 的机制驱动，改为全新临时 HOME/profile，且载荷全部取自 `vendor/qt` 已校验缓存）：

- 载荷来源：`gh api .../artifacts/<id>/zip` 取三件真实工件 → 按 `<source>/<artifactName>/<stagedPath>` 布局 → `fetch-qt.mjs` 落缓存 → `--check` 5/5 ok。逐件摘要与锁一致：
  - app `f586cc5a2ee71a9481f5f2382ca03f07bb0e766191c2ba122cc129337d6b904f`（425992 B，build run 裸 app）
  - addon `86bdc061d786dcefbb992f54dcef974ee7dc50862575e46fbb626eef6731a60f`（470504 B，napi-prebuild）
  - plugin `b528dfec79c07ee54009133fc0d3f456b4d98be899e5831106817a25b9055c80`（603582 B，CI npm pack 工件 14945083262 / run 45444359152）
- 全新 profile（`qt-desktop`，`dsh.profile.bundles: ["@deepseek-ai/dsh-base"]`）→ `installQtPlugin` 从**校验过的 tarball** 装包（`{"installed":true,"reason":"installed"}`）→ `ensureQtDesktopPatch` 播种（`created`）→ 启动。

关键输出（逐字）：

```
[diagnosis] {"ok":true,"platform":"linux-x64", … 三件 sha256 与锁一致 …}
[plugin] {"installed":true,"reason":"installed","target":"…/profiles/qt-desktop/node_modules/@deepseek-ai/dsh-qt-app","name":"@deepseek-ai/dsh-qt-app","version":"0.1.0"}
[patch] {"changed":true,"reason":"created","file":"…/profiles/qt-desktop/cordis.patch.yml"}
[cordis] {"count":0,"paths":[]}
[dsh] 启动（原生 Qt 入口，不监听 WebUI）: … --profile qt-desktop
[started] {"webUrl":"","port":0,"entry":"qt"}
[probe] {"states":["connecting","connected"],"hostState":"connected","epoch":"0ad809b8-…","handled":0,"failed":0,"bridgeSource":"explicit","bridgeDegraded":false,"html":"<h1>eac qt entry probe</h1>\n<p>via <strong>napi</strong></p>\n"}
[dsh] 进程退出 code=0 signal=null
[stopped] {"running":false,"webUrl":"","entry":"qt"}
```

- `ss -ltn` 前后零差异；退出后无 Qt 残留；`[cordis] count:0` 表示 profile 内无第二份 cordis（插件包只从宿主闭包解析）。
- `handled:0`（而非机制轮的 4）：全新 profile 没有 settings/models 页，Qt 启动时不发 `llm.*` 请求；`renderer` 调用与 `host.ping` 仍由探针驱动并全部成功。
- 判据达成情况：真实握手 ✅、一次渲染 ✅（真实 N-API HTML）、无新增监听 ✅、退出无残留 ✅、载荷全部为已校验 CI 工件 ✅。

## 5. 尚缺项与后续

1. **锁的复审**：`80593b4`（t62）尚待 t63 复审；本节的验收以该锁为前提，复审若有改动需按新摘要重跑（`fetch-qt --check` + §4.2 驱动）。
2. **平台**：Windows 入口未跑（本机仅 Linux；t62 的 Windows 缓存只在 Linux 文件系统上校验过）；macOS 锁标记 unavailable，无产物。
3. **分发件与入口的对应关系**：入口只消费 `*-app`（build-run 裸 app）与 `*-addon`（napi-prebuild），逐件按各自锁项校验；`*-archive-*` 只作分发包外壳证据、不参与装配（同构建两次编译，摘要不同，见 §2.2）。
4. **机制轮 vs 验收轮**：§4 的机制 e2e 用开发树现打材料（43d15d5，tarball sha256 `043865b7…0d8f`），只证明接线；§4.2 才是分发件验收。两者日志分别保留。

## 6. 边界

- 未改 `tauri-shell/`、`.github/workflows/`、`package.json`；未推送；未动 `/data/EAC-Desktop` 主脏树。
- 探针使用临时 HOME `/data/qt-phase3/tmp/t54/home` 与临时产物根 `/data/qt-phase3/tmp/t55/e2e-root`，全部在任务根内；未触碰系统路径（本轮无 `/dev/null` 类操作）。
- profile 由探针播种：`dsh.profile.bundles: ["@deepseek-ai/dsh-base"]`（headless bundle 会要求一次性任务参数，不适合常驻桌面入口）。
