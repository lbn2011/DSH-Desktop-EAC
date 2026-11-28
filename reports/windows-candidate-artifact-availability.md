# Windows 候选包输入可用性：CI 工件实查与旧包摘要复用评估（t178）

工作性质：只读核查。本报告不含任何远端写入、不含 artifact 下载、不含整树复制、不含夹具测试。
所有结论都由下面列出的只读命令直接得出，未标注「推断」的条目均为实测。

## 1. 结论

| 问题 | 结论 | 依据 |
| --- | --- | --- |
| 锁内 7 个 Windows/Linux CI artifact 是否存在 | **全部存在，均未过期** | `gh api …/actions/artifacts/<id>` ×7，`expired:false` |
| 过期时间 | **2026-12-03T20:0x（约 5 天）** | 同上，`expires_at` |
| 对应 run / head | run `45888369048`（`build`）与 `45888369016`（`test`），`head_sha 1991826…`，分支 `dev/phase3-i9` | `gh api …/actions/runs/<id>` |
| run 的 conclusion | **`cancelled`**（两个 run 都是），但 artifact 已产出且可用 | 同上 |
| artifact 归属仓 | 全部在 `lbn2011/dsh-qt-app`（在 `dsh-qt-napi` 查 addon artifact 是 404） | `gh api repos/lbn2011/dsh-qt-napi/actions/artifacts/15150851018` → 404 |
| 现有 archive 或构建工作流能否供给 windeployqt 树 | **不能**。`build.yml` 全文无 `windeployqt`；`dist/bin` 只收可执行；`package` 是 CPack 归档（zip 仅 409 722 B，装不下 66.7 MB 的 Qt 运行时） | `build.yml` @ `1991826…` 全文 + 工件尺寸 |
| EAC 旧包能否提供可验证固定摘要的输入 | **能，且关键三件与当前锁逐字节一致** | 见 §5 |
| 能否用旧包整体顶替候选运行时 | **不能无代价**：旧包 `lib/**` 是 t140 期编译产物，无法在此机复现比对 | 见 §5 末 |
| 从 HEAD 构建完整候选的最短路径 | 被 **`dsh-desktop/vendor/kernel/0.2.1-rc.2/*.tgz` 缺失**单一阻塞 | 见 §6 |

一句话：**CI 工件还在（约 5 天窗口），但它们不提供 Qt 部署树；Qt 部署树与若干固定输入只能来自旧包（摘要可验证）；而真正的阻塞不是 Qt，而是内核 tarball 缓存缺失导致 `npm ci`/`tsc`/`fetch-npm|pnpm` 全链条走不通。**

## 2. 基线

| 项 | 值 |
| --- | --- |
| 工作树 | `/data/qt-phase3/eac/wt/t141-lock`（分支 `phase3/t141-lock`） |
| HEAD | `7cf3b365ad38edcbee54d27f8c7001cf10085dde`（父 `a3da66f`） |
| 工件锁 | `dsh-desktop/scripts/qt-artifacts.lock.json` sha256 `b6395029d912c4a3882b6757286168e1a84c4ed2e14d0e81ecf57d5855539dba` |
| 锁 provenance | app `lbn2011/dsh-qt-app@1991826…`（0.1.0）、addon `lbn2011/dsh-qt-napi@87084a6…`、testRun `45888369016`、buildRun `45888369048`、pluginRun `45888369048` |
| 平台状态 | `linux-x64` verified、`windows-x64` verified、`macos-arm64` unavailable（reason: macOS jobs were cancelled before any step） |
| 工具 | `gh` 2.46.0（登录 `lbn2011`）、`7z` 25.01、Node v26.13.1、npm 11.20.0、pnpm 12.16.1 |
| 网络 | api.github.com 可达（`curl -I /rate_limit` → 200）；npm registry 可达（`npm ping` → PONG） |
| 旧包 | `/data/qt-phase3/tmp/t140/out/EAC-Qt-Windows-x64-test-1991826-Setup.exe`，208 941 124 B，sha256 `4288d4102e07840e802516382f0f249718d243a9525ee6819d1905f94b5b2d6d` |

## 3. GitHub 只读实查

### 3.1 命令

```
gh api repos/lbn2011/dsh-qt-app/actions/artifacts/<id> --jq '{id,name,expired,expires_at,created_at,size_in_bytes,workflow_run}'
gh api repos/lbn2011/dsh-qt-app/actions/runs/45888369048
gh api repos/lbn2011/dsh-qt-app/actions/runs/45888369016/artifacts
gh api repos/lbn2011/dsh-qt-app/contents/.github/workflows?ref=1991826503f066ed26ab514bb6464ac24e090f0b
```

### 3.2 锁内 7 个 artifact

逐个按锁里记录的 `origin.artifactId` 查询（Windows 侧四个 + 跨平台共用的 plugin；Linux 侧三个同名 artifact 一并查过）：

| artifact | 压缩后字节 | expired | expires_at |
| --- | --- | --- | --- |
| `dsh-qt-app-package-Linux-X64` | 753 769 | false | 2026-12-03T20:05 |
| `dsh-qt-app-Linux-X64` | 205 297 | false | 2026-12-03T20:05 |
| `dsh-qt-app-package-Windows-X64` | 947 019 | false | 2026-12-03T20:05 |
| `dsh-qt-app-Windows-X64` | 202 965 | false | 2026-12-03T20:05 |
| `dsh-qt-app-plugin` | 660 012 | false | 2026-12-03T20:0x |
| `napi-prebuild-Linux-X64` | 176 098 | false | 2026-12-03T20:0x |
| `napi-prebuild-Windows-X64` | 389 305 | false | 2026-12-03T20:0x |

锁里记录的 Windows 侧 `origin.artifactId`：package `15149689579`、app `15149804308`、addon `15150851018`、plugin `15149609644`——四个 id 查询全部返回上述同名 artifact（`expired:false`）。七个 artifact 的 `workflow_run.head_sha` 均为 `1991826503f066ed26ab514bb6464ac24e090f0b`，`head_branch` 为 `dev/phase3-i9`。

### 3.3 test run 另有 9 个 artifact

`gh api repos/lbn2011/dsh-qt-app/actions/runs/45888369016/artifacts` 返回 9 个（均 `expired:false`）：
`napi-prebuild-Linux-X64` 176 098、`napi-prebuild-Windows-X64` 389 304、`gui-heartbeat-log-windows-2022` 18 933、`gui-heartbeat-log-ubuntu-22.04` 19 322、`qmltest-log` 4 054、`webengine-e2e` 1 152、`dsh-qt-app-package-Linux-X64` 413 647、`dsh-qt-app-package-Windows-X64` 569 219、`webui-real-host-log` 458。

注意两点：(a) test run 的 `dsh-qt-app-package-Windows-X64` 与 build run 的同名 artifact **不是同一份**（569 219 vs 947 019，id 也不同），锁钉的是 build run 的那一份；(b) `gui-heartbeat-log-windows-2022` 的存在说明 Windows 侧确有 GUI 启动日志产出，但那是托管 runner 上的无交互桌面（t138 已记录同类结论），不构成交互验收证据。

## 4. windeployqt 树能不能由 CI 供给

- `build.yml`（482 行，按 `?ref=1991826…` 取全文）里 `grep windeployqt` → **0 命中**。
- Windows job 的 `Stage executable` 步骤只 `cp -R` 可执行到 `dist/bin/` 后上传 `dsh-qt-app-Windows-X64`；Qt 由 `jurplel/install-qt-action@v4` 装在 runner 上，**不进任何 artifact**。
- `dsh-qt-app-package-Windows-X64` 是 CPack 归档，压缩后 947 019 B（解压后 409 722 B zip / 575 073 B exe），尺寸上不可能含 66.7 MB 的 Qt 运行时（见 §5）。
- 结论：**Qt 部署树没有任何 CI 来源**。要么在 Windows 上补一步 `windeployqt`（改另一仓的 workflow，超出本任务范围且属发布配置），要么从旧包取（§5）。

## 5. EAC 旧包（t140）可验证固定摘要清单

方法：`7z l -slt` 取成员表（50 927 个成员、解压后 926 350 264 B），再用 `7z x -so <setup> <member> | sha256sum` 按成员流式取摘要（不落盘、不展开整包）。

### 5.1 与当前锁逐字节一致的三个随包工件（决定性证据）

| 旧包内路径 | 字节 | sha256 | 与锁对比 |
| --- | --- | --- | --- |
| `dsh-desktop/vendor/qt/windows-x64/app/dsh-qt-app.exe` | 418 816 | `d4ceaf834ef5e37d31fe32f6180bdc9d324ddff09894f358e1d1a252062e4637` | **与锁 app 完全一致** |
| `dsh-desktop/vendor/qt/windows-x64/addon/qt-bridge.node` | 449 536 | `0907ffe850302e22b63f5c391d68dccb698f190e002104014412a0f27a698eca` | **与锁 addon 完全一致** |
| `dsh-desktop/vendor/qt/windows-x64/plugin/deepseek-ai-dsh-qt-app-0.1.0.tgz` | 656 945 | `0b9e78e547e9d50b18df7471ca2bd23014c66a3a0454d79131c612f697bc510a` | **与锁 plugin 完全一致** |

即：旧包里的三个 Qt 工件就是当前锁钉住的那三份字节，可直接作为 `--source` 输入（t174 入口会再按 size+sha256 复验一次）。

### 5.2 Qt 部署树（windeployqt 产物）

旧包 `dsh-desktop/vendor/qt/windows-x64/` 下 **226 个文件 / 66 684 990 B**，抽样：

| 路径 | 字节 | sha256 |
| --- | --- | --- |
| `app/qt.conf` | 63 | `f04c0fc6caa1d65a8a2a2ce54008fce951cf0c77efca29f2512898aef8f32d58` |
| `app/Qt6Core.dll` | 6 108 816 | `05982ff42ba7ae3074badaee1a09ff7f45e694de815bb06b514b28c28cfe0500` |
| `app/plugins/platforms/qwindows.dll` | 912 528 | `cefb9a0f8caa3ccb2ab91f0bb1c2fed7abfcc24fab462e33c47dc3b448a0faf5` |

其余 223 个文件本轮未逐个记摘要（可复算），但 `stage-windows-native.mjs` 会做全树校验 + `qt-runtime-manifest.json` 双向比对，因此复用时的完整性由装配脚本兜底。旧包内**没有** `dsh-desktop/vendor/qt/windows-x64/archive/`（`grep -c` → 0），与 t160 F4 的判断一致。

### 5.3 其它可复用的固定输入

| 旧包内路径 | 字节 | sha256 | 说明 |
| --- | --- | --- | --- |
| `node/node.exe` | 85 268 464 | `995a3fb3cefad590cd3f4b321532a4b9582fb9c6575320ed2e3e894caac3e362` | 可作为固定输入 node |
| `vc_redist.x64.exe` | 25 635 768 | `cc0ff0eb1dc3f5188ae6300faef32bf5beeba4bdd6e8e445a9184072096b713b` | 可作为固定输入 vc-redist |
| `licenses/安装许可说明.txt` | 1 286 | `86fac879720da3d3dfa7e4e64cb87d443c94d7e2b002b06e537d534ca39a276b` | 许可页文案 |
| `licenses/Qt-LGPL-3.0-only.txt` | 7 651 | `da7eabb7bafdf7d3ae5e9f223aa5bdc1eece45ac569dc21b3b037520b4464768` | Qt 许可 |
| `licenses/npm-inventory.json` | 37 712 | `c7180530d2c71fcafacbf5d437fa217daa972cb4d3e1864c3a24075345a1cff4` | npm 清单 |

`licenses/` 共 11 个成员（另有 `Qt-BSD-3-Clause.txt`、`Qt-GPL-3.0-only.txt`、`Qt-MIT.txt`、`Node-LICENSE.txt`、`node-SHASUMS256.txt`、`README-第三方组件与来源.md`、`app-license/LICENSE`、`app-license/THIRD-PARTY-NOTICES.md`）。**仓库里没有 `licenses/` 目录**（`find` 0 命中），旧包是它当前唯一的来源。

### 5.4 不可复用项（必须重建）

| 项 | 原因 |
| --- | --- |
| `EAC-Qt.exe`（旧包 131 084 B） | 它由本仓 `installer/windows/launcher.nsi` 产出；当前配方产出 131 170 B（`--stub-only` 实测）。旧的那份对应 t164 期的桩，不能当新候选的 stub。 |
| `dsh-desktop/vendor/node/node.exe` | **旧包里没有这个路径**（t159/t161 之后才加的「同字节第二份」）。需从 `node/node.exe` 复制同一份字节。 |
| `dsh-desktop/vendor/{npm,pnpm}/**` | 旧包里没有。只能由 `fetch-npm.ts`/`fetch-pnpm.ts` 从 `npm ci` 的 `node_modules` 生成（`fetch-pnpm.ts:9` 原文 `Expected pnpm@${PNPM_VERSION}; run npm ci before fetching runtimes.`）。 |

### 5.5 旧包里的运行时树：能取，但换了来源

旧包确实含完整运行时树：`dsh-desktop/lib/desktop/desktop-launch.js`（13 691 B，`ab03bb28…`）、`dsh-desktop/scripts/desktop-launch.js`（9 321 B，`b874a93e…`）、`dsh-desktop/node_modules/**`（含内核 `dsh-desktop/node_modules/@deepseek-ai/dsh/lib/bin.js`，11 772 B，`80112efe…`）。

- 有利点：`dsh-desktop/package.json` 旧包内字节 `f88354aa2181514f47d8daad520b1eab08b259eae4d8232ab2d45d1dead47ba1` **与当前 HEAD 完全相同**（49715 B）。
- 但 `lib/**` 是 t140 期由 `.ts` 编译出的 JS；本机无 `tsc`、无 `node_modules`，**无法重编译出同一份字节做比对**，因此无法证明它与 HEAD `7cf3b36` 的源码对应。若直接拿旧包运行时树做候选，候选记录里的 `source.commit` 就只能声明 t140 期的源码状态，而不是当前 HEAD。
- 结论：**旧包运行时树是「可哈希、可验证、但不属于 HEAD」的输入**，只能作为「先拿到一个能装的包」的过渡，不能作为「HEAD 的候选包」。

## 6. 从 HEAD 构建完整候选：最短来源与顺序

实测的本地供给状态（`test -e` 逐项）：

| 输入 | 状态 |
| --- | --- |
| `dsh-desktop/vendor/kernel/0.2.1-rc.2/*.tgz` | **缺失**（`dsh-desktop/vendor` 整个不存在；`find / -name deepseek-ai-dsh-0.2.1-rc.2.tgz` → 0） |
| `dsh-desktop/node_modules` | 缺失（仓根 `node_modules` 只有 1 个条目，且无 `typescript`/`@deepseek-ai/dsh`/`npm`/`pnpm`） |
| `typescript`（`tsc`，devDeps `^7.0.2`） | 缺失（本机 npm 11.20.0 / pnpm 12.16.1，均与 devDeps 的 `pnpm 11.28.2` 不同） |
| `dsh-desktop/lib/**` 编译产物 | 51 个 `.ts` / 2 个 `.js`（`desktop-launch.js` 缺失） |
| `vendor/{node,npm,pnpm,qt}` | 全缺（qt 可从旧包取，见 §5） |
| `licenses/` | 仓内无，旧包有 |
| npm registry | 可达（`npm ping` PONG） |

依赖结构（`dsh-desktop/package.json`）：306 个依赖是 `file:vendor/kernel/0.2.1-rc.2/*.tgz`，661 个是 registry 依赖；`scripts` 里 `postinstall` = `npm run build && patch-deps && patch-session-manage`，`build` = `tsc -p tsconfig.json`，`fetch-kernel` = 重建 `vendor/kernel/<version>/`（`fetch-kernel.js:4,107,181-187`：从 `https://github.com/<REPO>.git` 按 tag 解析 commit、`build:official` 后 pack 落位并同步 lockfile integrity）。

因此最短顺序（有网络）：

1. **`npm run fetch-kernel`**（在 `dsh-desktop/`）——唯一的硬阻塞。它需要 DSH 官方源码 + 构建工具链 + 网络，产出 `vendor/kernel/0.2.1-rc.2/*.tgz` 并回写 `package-lock.json` 的 integrity。**没有它，后面全部走不通**（306 个 `file:` 依赖无法解析）。
2. `npm ci`——消费第 1 步的 tarball + 661 个 registry 依赖（含 `typescript`、`pnpm@11.28.2`）。
3. `npm run build`（`tsc`）→ `dsh-desktop/lib/**` 与 `scripts/desktop-launch.js`。
4. `npm run fetch-node`、`npm run fetch-npm`、`npm run fetch-pnpm` → `vendor/node`、`vendor/npm`、`vendor/pnpm`。
5. Qt：`vendor/qt/windows-x64/{app,addon,plugin}` 从旧包按 §5.1 摘要复用（三件与锁一致）；`windeployqt` 的其它 223 个文件同样从旧包取（§5.2），或在 Windows 上对同一批工件跑 `windeployqt` 重建。
6. 固定输入：`node.exe`（第 4 步或旧包 §5.3）、`vc_redist.x64.exe`（旧包 §5.3）、`licenses/`（旧包 §5.3），连同第 3 步的运行时树写进固定输入锁。
7. `node dsh-desktop/scripts/build-windows-candidate.mjs --plan <plan>` → Setup + `<outFile>.candidate.json`（t174 入口，`--check` 可复核）。

若必须无网络：只能用旧包运行时树（§5.5）凑一个 t140 期状态的包，`vendor/{npm,pnpm}` 依然无解——`fetch-pnpm.ts` 明确要求先 `npm ci`。这条路径**不产出 HEAD 的候选**，只能作为「有包可装」的过渡，并且必须在记录里如实写明来源。

**时间窗**：CI artifact 的 `expires_at` 是 2026-12-03，若在过期后才走这条路，第 5 步之前还得先重新跑一次 `lbn2011/dsh-qt-app` 的 build（或补 `windeployqt` 步骤产出可下载的部署树）。

## 7. 只读命令与失败记录

- `gh api repos/lbn2011/dsh-qt-napi/actions/artifacts/15150851018` → **404 Not Found**（addon artifact 实际发布在 `dsh-qt-app`，锁里 `origin` 的 run 也指向该仓）。
- `gh api repos/lbn2011/dsh-qt-app/actions/workflows` → 只有 `build.yml`、`test.yml`，没有发布/打包 workflow。
- 首次按反斜杠路径在 `7z l -slt` 成员表里查找 → 全部 MISSING；成员表实际用 `/` 分隔（Windows 上 `7z` 仍以 `/` 输出），改用 `/` 后命中。
- `find / -maxdepth 6 -name deepseek-ai-dsh-0.2.1-rc.2.tgz` → 0 命中。
- `node -e 'require.resolve("npm/bin/npm-cli.js")'`（在仓库根）→ 不可解析，说明本机 npm 不在仓内依赖树里。
- 所有 `7z x -so … | sha256sum` 均走 `flock -w 900 /data/qt-phase3/logs/verify.lock` + `systemd-run --scope -p CPUQuota=200% -p MemoryMax=4G`（读取约 110 MB 成员字节，未展开整包、未落盘）。

## 8. 边界与未执行项

- 未下载任何 CI artifact（只读元数据）；未展开旧包到磁盘（仅按成员流式哈希）；未复制两仓源码。
- 未修改任何产品代码、发布配置、CI workflow；未推送；未触碰旧包文件（只读）。
- 未验证：`vendor/kernel` tarball 是否可由 `fetch-kernel` 在离线镜像上复现（未执行该脚本）；旧包 `lib/**` 与 HEAD 源码的字节对应关系（本机无 `tsc`）；Qt 部署树 223 个文件的全量摘要（未逐个记）；Windows 上的 makensis / 安装 / 首窗 / 卸载（本机无 Windows、无 wine）。
- 本报告的 artifact 可用性结论有 **5 天时效**，过期后 §3 需重查。
