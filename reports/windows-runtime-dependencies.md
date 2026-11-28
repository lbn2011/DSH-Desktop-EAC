# Windows x64 runtime dependencies for the Qt-native payload (t181)

起点 `458a8b5`（父 `927066a`）。本轮只做只读核对与任务私有目录内的实测，不改产品代码、
不推送、不发布、不运行未知安装脚本，全部重命令走共享 `flock` + `CPUQuota=200%` /
`MemoryMax=4G`。

## 1. 结论

| 类别 | 结论 | 依据 |
| --- | --- | --- |
| Qt 三件（app exe / addon / plugin tgz） | **可复用**，与当前锁逐字节一致，PE x64 | §3.1 |
| node.exe | **可复用**（t140 载荷内），Node **v22.19.0** | §3.2 |
| 7 个 win32-x64 可选原生包 | **可从共享 npm 缓存离线取得**，全部 PE x64，12 个原生工件 11/12 与 t140 逐字节相同 | §3.3、§5 |
| `vendor/npm`、`vendor/pnpm` | **可在本机生成**：npm 11.21.0 / pnpm 11.28.2，离线 exit 0 | §4 |
| Node ABI | **不构成风险**：全部原生模块是 N-API（`napi_register_module_v1`），不是 NAN | §3.4 |
| `install`/`postinstall` 脚本 | **Windows 载荷不需要执行**：koffi 走平台包、node-pty 走 prebuilds | §3.5 |
| `vendor/qt/windows-x64/app` 的 windeployqt 部署树 | **仍缺**：CI 工作流里没有 windeployqt 步骤 | §6 |
| `vc_redist.x64.exe`、`licenses/` | t140 载荷内有，摘要已记，可作为固定输入候选 | §6 |
| Windows 实机加载 / 首窗 | **未验证**（本机无 Windows、无 wine） | §8 |

一句话：**JS 与原生依赖这一侧已经齐了，缺的是 Qt 部署树（windeployqt 产物）和 Windows 实机验证。**

## 2. 基线与环境

| 项 | 值 |
| --- | --- |
| 工作树 | `/data/qt-phase3/eac/wt/t141-lock`，分支 `phase3/t141-lock` |
| HEAD | `458a8b5`（父 `927066a`） |
| 锁文件 | `dsh-desktop/scripts/qt-artifacts.lock.json` `b6395029d912c4a3882b6757286168e1a84c4ed2e14d0e81ecf57d5855539dba` |
| `package-lock.json` | `1d93770a…`；771 个不同包，201 条带 os/cpu/libc，18 个 win32 包 |
| 共享 npm 缓存 | `/usr/local/lib/nodejs/cache/_cacache`（773 M，`index-v5` 18 M + `content-v2` 755 M） |
| 本机 | Debian 13 (trixie)、glibc 2.41、node v26.13.1、npm 11.20.0 |
| 私有目录 | `/var/tmp/t181`（`/` 卷；`/data` 只剩 1.2 G，`/dev/shm` 1.4 G，均未用于展开） |
| 磁盘 | 开工 2.0 G 可用（`/`），收尾 1.4 G 可用（含 232 M 探针目录） |

## 3. 已验证可复用的 Windows 原生输入

### 3.1 Qt 三件（`qt-artifacts.lock.json` 的 `windows-x64` 条目）

从 t140 旧包取同名成员，PE 头与 sha256 与锁一致：

| 成员 | 大小 | sha256 | PE |
| --- | --- | --- | --- |
| `dsh-desktop/vendor/qt/windows-x64/app/dsh-qt-app.exe` | 418 816 | `d4ceaf83…62e4637` | 0x8664 x64 |
| `dsh-desktop/vendor/qt/windows-x64/addon/qt-bridge.node` | 449 536 | `0907ffe8…698eca` | 0x8664 x64，含 `napi_register_module_v1` |
| `dsh-desktop/vendor/qt/windows-x64/plugin/deepseek-ai-dsh-qt-app-0.1.0.tgz` | 656 945 | `0b9e78e5…bc510a` | tar.gz |

三者与锁 `artifacts[].sha256` 逐字节一致，即旧包与当前锁同批。

### 3.2 node.exe

`node/node.exe` 85 268 464 B，sha256 `995a3fb3cefad590cd3f4b321532a4b9582fb9c6575320ed2e3e894caac3e362`，
PE x64，二进制内版本串 **v22.19.0**。它是 `stage-windows-native.mjs` 的固定输入
（`NODE_STUB` 与 `NODE_BUNDLED` 两处落同一份字节）。

### 3.3 win32-x64 可选原生包

| 包 | tgz | 缓存 | 原生工件 | 大小 | PE | 与 t140 同字节 |
| --- | --- | --- | --- | --- | --- | --- |
| `@deepseek-ai/libreoffice-kit-win32-x64@0.1.5` | 71 367 942 | ✓ | `bin/libreoffice-kit.exe` | 178 548 224 | x64 | ✓ |
| `@img/sharp-win32-x64@0.35.5` | 8 575 353 | ✓ | `lib/sharp-win32-x64-0.35.5.node` | 443 904 | x64 | ✓ |
| 同上 | | | `lib/libvips-42.dll` | 19 018 240 | x64 | ✓ |
| 同上 | | | `lib/libvips-cpp-8.18.7.dll` | 333 312 | x64 | ✓ |
| `@koromix/koffi-win32-x64@3.1.5` | 399 201 | ✓ | `win32_x64/koffi.node` | 1 044 480 | x64 | ✓ |
| `@koromix/koffi-win32-x64@3.1.1` | 399 006 | ✓ | `win32_x64/koffi.node` | 1 042 944 | x64 | ✗（旧包该路径放的是 3.1.5 的字节） |
| `@vscode/ripgrep-win32-x64@1.18.0` | 2 111 160 | ✓ | `bin/rg.exe` | 5 429 760 | x64 | ✓ |
| `node-addon-require-builtin-win32-x64-msvc@0.1.9` | 172 834 | ✓ | `prebuilt/win32-x64-msvc-napi-v9.node` | 343 552 | x64 | ✓ |
| `sherpa-onnx-win-x64@1.13.8` | 8 894 875 | ✓ | `sherpa-onnx.node` | 681 984 | x64 | ✓ |
| 同上 | | | `onnxruntime.dll` | 17 799 168 | x64 | ✓ |
| 同上 | | | `sherpa-onnx-c-api.dll` | 4 605 952 | x64 | ✓ |
| 同上 | | | `sherpa-onnx-cxx-api.dll` | 259 584 | x64 | ✓ |
| 同上 | | | `onnxruntime_providers_shared.dll` | 104 960 | x64 | ✓ |
| `@typescript/typescript-win32-x64@7.0.2` | — | **缺** | 构建期 devDep，不进载荷 | — | — | — |

`node-pty@1.2.0-beta.15`（tgz 7 150 506）不自带平台包，但 tgz 内自带
`prebuilds/win32-x64/{conpty.node 291 328, conpty_console_list.node 134 656,
conpty/conpty.dll 110 152, conpty/OpenConsole.exe 1 062 472}`，四项 PE x64 且与 t140
**逐字节相同**（另有 6 311 936 / 4 321 280 的 `.pdb`，载荷不需要）。

### 3.4 Node ABI

`strings` 实测：`conpty.node`、`koffi.node`（3.1.1 与 3.1.5）、`sharp-win32-x64-0.35.5.node`、
`sherpa-onnx.node`、`node-addon-require-builtin-win32-x64-msvc` 均含
`napi_register_module_v1` / `node_api_module_get_api_version_v1`，**NAN 标记为 0**；
`qt-bridge.node` 亦为 N-API。也就是说这批模块走 N-API，不绑定某个 `NODE_MODULE_VERSION`，
载荷内 node.exe 的 v22.19.0 满足 `napi-v9` 的最低要求（Node ≥ 18.20/20/22 线）。
`fetch-node.ts` 注释里担心的「prebuilt native modules keep the exact Node ABI」在
N-API 下没有实际约束，但仍建议保持 node.exe 与预编译产物的来源一致。

### 3.5 `install` / `postinstall` 脚本：Windows 载荷不需要执行

锁里 `hasInstallScript` 共 12 条：`koffi`×8（嵌套副本）、`node-pty`、`protobufjs`、
`@deepseek-ai/dsh-subprocess-local`、`@google/genai`。逐个核对：

- **koffi**：包内没有预编译二进制，`install` 是 `node ./cnoke.cjs -P . -D src/koffi --prebuild --release`
  （源码构建或拷贝平台包）。但运行期解析走可选平台包——
  `@koromix/koffi-win32-x64/index.js` 就是 `module.exports = require('./win32_x64/koffi.node')`，
  t140 载荷里 `koffi` 只出现 `doc/`、`package.json` 与嵌套的 `@koromix/koffi-win32-x64/**`，
  **没有 `koffi/build/`** → 只要平台包在，`--ignore-scripts` 不影响 koffi。
- **node-pty**：`post-install.js` 在 Windows 上把 `third_party/conpty/<ver>/win10-<arch>/{conpty.dll,OpenConsole.exe}`
  拷进 `build/Release/conpty/`。但 t140 载荷里 node-pty **只有 `prebuilds/`，没有 `build/`**，
  说明该版本运行期直接读 `prebuilds/<platform>-<arch>`；`--ignore-scripts` 不影响。
- **`@deepseek-ai/dsh-subprocess-local`**：`ensure-spawn-helper.mjs` 只对 POSIX
  `spawn-helper` 做 `chmod 0755`，Windows 上是空操作。
- **`protobufjs`**：`scripts/postinstall.js` 只读 `versionScheme` 后打印提示。
- **`@google/genai`**：只有 `preinstall: echo` 与 `prepare`，没有 install/postinstall。

结论：在「平台包 + prebuilds 都在」的前提下，`npm ci --ignore-scripts` 产出的树在
Windows 上可用；**不需要在 Linux 上跑任何原生构建**。

## 4. `vendor/npm` 与 `vendor/pnpm` 的可取得性（实测）

在 t180 的构建树 `/var/tmp/t180-build/src/dsh-desktop` 内（uid 65534 + 共享 flock +
CPU 200%/4G）：

| 命令 | 结果 |
| --- | --- |
| `node scripts/fetch-pnpm.js` | exit 0，`Bundled pnpm@11.28.2`，`vendor/pnpm` 23 M，`bin/pnpm.cjs`、`bin/pnpm.mjs`、`dist/pnpm.mjs` 齐全 |
| `node scripts/fetch-npm.js`（默认走网络） | exit 1，`npm warn cleanup Failed to remove some directories … ENOTEMPTY`（`fetch-npm.js:120`） |
| 同上 + `npm_config_offline=true` + 私有硬链接缓存 | **exit 0**，`added 9 packages in 1s`，`Bundled npm@11.21.0`，`vendor/npm` 20 M |

`scripts/npm-runtime/package-lock.json` 共 152 条：`npm@11.21.0` 自身 bundle 的依赖没有
`integrity`（随 npm tarball 一起分发），其余带 `integrity` 的条目**全部命中共享缓存**（缺 0）。

## 5. 离线物化 win32 依赖的探针（`/var/tmp/t181/win32-probe`）

```
npm install --os=win32 --cpu=x64 --libc=glibc --force --ignore-scripts --offline \
  --no-audit --no-fund        # npm 11.20.0，缓存指向共享 cacache 的硬链接副本
→ exit 0，added 7 packages in 2s，node_modules 232 MiB，12 个 .node/.exe/.dll
```

物化后逐个验 PE：`koffi.node`、`sharp-win32-x64-0.35.5.node`、`rg.exe`、
`win32-x64-msvc-napi-v9.node`、`sherpa-onnx.node`、`libreoffice-kit.exe` 全部 0x8664。

两条实测要点：

1. **必须加 `--force`**：只给 `--os=win32` 时，显式依赖会撞上 `notsup`
   （`Unsupported platform for …: wanted {"os":"win32"} (current: {"os":"linux"})`）。
   `--os/--cpu/--libc` 影响的是可选依赖的选择，不改变 npm 对「当前平台」的判定。
2. 这个探针**不是**完整 `npm ci`：它只证明「这 7 个平台包可以从共享缓存离线物化且是 x64 PE」。
   真实载荷仍要在 Windows 构建机上（或按 §5.1 的做法）重解析整棵依赖树。

### 5.1 为什么不能直接用 Linux 上装好的 `node_modules`

`stage-windows-native.mjs` 的 `OPTIONAL_RUNTIME_ENTRIES = ['dsh-desktop/node_modules']`
会把整棵 `node_modules` 原样打进载荷（t140 载荷里 `dsh-desktop/node_modules` 有 49 999
个文件 / 641.2 MiB，可佐证）。t180 在 Linux 上 `npm ci` 出来的树里，可选原生包是
**linux 变体**（`@img/sharp-linux-x64`、`@koromix/koffi-linux-x64` …），打进 Windows 载荷
等于发了错的二进制。最短可行路径（供后续任务）：

1. 在 Linux 上以 `npm ci --os=win32 --cpu=x64 --libc=glibc --force --ignore-scripts --offline`
   重装一份「Windows 形态」的 `node_modules`（探针已证明这条路的依赖都在缓存里）；
2. 或直接在 Windows 构建机上 `npm ci`；
3. 无论哪条，`vendor/npm`、`vendor/pnpm` 都由 `fetch-npm`/`fetch-pnpm` 生成，不要跨平台搬。

## 6. 仍然缺的输入

| 输入 | 现状 | 最短来源 |
| --- | --- | --- |
| `vendor/qt/windows-x64/app/**` 的 windeployqt 部署树 | **缺**。`lbn2011/dsh-qt-app` 的 `build.yml`（482 行）里 `grep windeployqt` = 0，CI 只 `cp -R` 可执行到 `dist/bin/`；旧包 t140 有 226 文件 / 66 684 990 B 的完整部署树，但本轮只核对了其中 3 件（app exe、`qt.conf`、`plugins/platforms/qwindows.dll` 的尺寸/摘要部分） | 在 Windows 上跑 `windeployqt --release --qmldir … dsh-qt-app.exe`；或对 t140 的 226 个文件逐个取 sha256 建立清单后作为固定输入复用（未做） |
| `vc_redist.x64.exe` | t140 有，25 635 768 B，sha256 `cc0ff0eb1dc3f5188ae6300faef32bf5beeba4bdd6e8e445a9184072096b713b` | 作为固定输入锁条目，按摘要复用 |
| `licenses/` | t140 有 11 个成员（含 `安装许可说明.txt` 1 286 B、`Qt-LGPL-3.0-only.txt` 7 651 B、`npm-inventory.json` 37 712 B 等），仓内没有 | 从旧包提取并逐个记摘要后进固定输入锁 |
| `EAC-Qt.exe`（启动器桩） | t140 有，131 084 B | 由 `installer/windows/launcher.nsi` 用 makensis 现编译（`build-windows-candidate.mjs --stub-only` 已验证可行） |
| 编译产物 `dsh-desktop/lib/**/*.js` | 已有（t180，51 个 `.js`，闭包 22/22） | 直接用 |

## 7. 命令与资源

| 用途 | 命令（要点） | 结果 |
| --- | --- | --- |
| 校验 7 个 win32 包 | `/var/tmp/t181/verify-win32.mjs`（按 integrity 定位 → tar 取原生成员 → PE 头 → 与 t140 同路径流式 sha256 比对） | `verify-win32.json`，14 行结论，全部 x64 |
| node-pty 预编译 | `tar -xzOf <tgz> package/prebuilds/win32-x64/...` + PE + 与 t140 比对 | 4/4 相同 |
| node.exe 版本 | `7z x -so <t140 setup> node/node.exe` + `strings` | v22.19.0 |
| npm/pnpm 运行时 | `node scripts/fetch-pnpm.js` / `fetch-npm.js`（后者加 `npm_config_offline=true`） | 11.28.2 / 11.21.0 |
| win32 物化探针 | `npm install --os=win32 --cpu=x64 --libc=glibc --force --ignore-scripts --offline` | exit 0，232 MiB |

资源：所有重命令都在 `flock -w 900 /data/qt-phase3/logs/verify.lock` +
`systemd-run --scope -q -p CPUQuota=200% -p MemoryMax=4G` 内以 uid 65534 执行；
`npm ci`（t180 基线）实测 `memory.peak` 1.94 GiB。生产缓存只读（`cp -al` 硬链接副本，
运行后 mtime 晚于开工时间的文件数 0）。

## 8. 边界（未证明）

- 本机无 Windows、无 wine：**任何 Windows 侧的加载、Qt 首窗、卸载都未执行**。PE 架构与
  sha256 只能证明「文件是 x64 的、和锁一致」，不能证明它们能在目标机上被加载。
- windeployqt 部署树仍缺，t140 的 226 个文件只核对了 3 件，其余 223 件的摘要未建清单。
- §5 的探针只覆盖 7 个平台包，不是完整依赖树；`--force` 掩盖了 npm 的平台判定，
  真实 Windows `npm ci` 的行为未对照。
- `@typescript/typescript-win32-x64@7.0.2` 不在缓存里；它只是构建期 devDependency，
  但若将来 Windows 构建机要用它，需要联网或补缓存。
- `koffi` 的两版（3.1.1 嵌套 / 3.1.5 根）在锁里并存；本轮只验证了二进制，未验证
  运行期到底加载哪一版（t140 载荷里每个消费者各自嵌套一份）。
