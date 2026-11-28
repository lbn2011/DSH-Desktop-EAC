# 完整 Windows x64 候选包的装配与核对（t182）

日期：2026-11-29。工作树：`/data/qt-phase3/eac/wt/t141-lock`，起点 `19553f021f4c08aa3b06005c5b68a9553a365091`（t181）。

## 1 结论

| 项目 | 结果 |
| --- | --- |
| 生产 Windows 依赖树 | 成：`npm ci --omit=dev --os=win32 --cpu=x64 --libc=glibc --force --ignore-scripts --offline` → **741 包 / 929 MiB / 0 符号链接** |
| Qt 部署树 | 成：从 t140 旧包取出 **224 文件 / 65 578 509 B**，逐文件摘要自算，并与 `qt-artifacts.lock.json` 的 app/addon/plugin 三件交叉核对 **全部相符** |
| 固定输入 | 成：14 条（launcher 现编 / node.exe / vc_redist / 11 份许可），逐条 size+sha256 进锁 |
| 载荷装配 | 成：**70 370 文件 / 1.3 GiB**，`stage-windows-native` 全树校验通过（76 783 条路径、0 条超 240 字符、0 条链接） |
| 安装器构建（直接） | 成：`EAC-Qt-Windows-x64-Setup.exe` **219 347 238 B**，sha256 `5cd6ad96…` |
| 候选入口（`build-windows-candidate.mjs --plan`） | 成：12 步全 `ok`，**219 377 108 B**，sha256 `3986bb80…`，记录 `EAC-Qt-Windows-x64-Setup.candidate.json` |
| `--check` 复核 | 成：exit 0，重算载荷树与 Setup 哈希均与记录一致 |
| 归档核对 | 成：`7z t` 通过；**70 375 文件 / 解压 1 152 137 047 B**；关键成员逐个取流验哈希，与锁/输入一致 |
| Windows 实机安装/启动/卸载 | **未执行**（本机无 Windows、无 wine），见 §9 |

两处必须先解决的打包阻塞（§4）和一个必须如实记录的观察（§7：NSIS 输出不可字节复现）。

## 2 基线、工具与环境

| 项目 | 值 |
| --- | --- |
| 起点提交 | `19553f021f4c08aa3b06005c5b68a9553a365091`（t181），工作树干净（仅预存未跟踪证据） |
| Node / npm | v26.13.1 / 11.20.0（构建工具，非载荷） |
| makensis | v3.11-1（`/usr/bin/makensis`，Linux 交叉编译） |
| 7z | 25.01 |
| 非特权 | `setpriv --reuid=65534 --regid=65534 --clear-groups` |
| 共享锁 | `flock -w 1800 /data/qt-phase3/logs/verify.lock` |
| 资源上限 | `systemd-run --scope -p CPUQuota=200% -p MemoryMax=4G`；实测 scope `run-p406297-i406597.scope`：`cpu.max=200000 100000`、`memory.max=4294967296`、`memory.peak=693 645 312 B`（makensis 压缩阶段） |
| 磁盘 | `/`（30G）构建后余 1.8 GiB；`/data`（20G）余 726 MiB；载荷与 Setup 均放在 `/var/tmp/t182` 与 `/data/qt-phase3/tmp/t182-candidate`，未写入任何发布目录 |

## 3 输入从哪来

1. **运行时树** `/var/tmp/t182/rt/dsh-desktop`：t180 已编译的 `lib/**`（51 个 `.js`）+ `scripts/**` + `vendor/kernel` 306 个 tarball + `vendor/pnpm` 11.28.2 + `vendor/npm` 11.21.0；`node_modules` 按锁重装为 Windows 目标（见 §1 第一行）。
2. **Qt 部署树**：`7z x` 从 `/data/qt-phase3/tmp/t140/out/EAC-Qt-Windows-x64-test-1991826-Setup.exe`（sha256 `4288d4102e07840e802516382f0f249718d243a9525ee6819d1905f94b5b2d6d`，与 t173/t178 记录一致）取出 `dsh-desktop/vendor/qt/windows-x64/app/**`，摊平为 `--qt-runtime` 目录并生成 `qt-runtime-manifest.json`（`schemaVersion:1`、`platform:'windows-x64'`、224 条 size+sha256）。
   - 这是**复用旧包的部署产物**，不是本机 `windeployqt` 的产物（Linux 上没有 windeployqt）。旧包内的三件工件与当前锁逐字节一致：app `d4ceaf83…`、addon `0907ffe8…`、plugin `0b9e78e5…`。
3. **固定输入** 14 条：launcher `EAC-Qt.exe`（用当前 `launcher.nsi` 现编，118 882 B，sha256 `103420dc7b0b347e1f6abb76f0dab4ad7d32804e04e03cee2492b4cc1618519c`）、`node/node.exe`（85 268 464 B，`995a3fb3…`，Node v22.19.0）、`vc_redist.x64.exe`（25 635 768 B，`cc0ff0eb…`）、11 份 `licenses/**`。
4. **package 工件（archive）**：`fetch-qt` 要求锁内四种 kind 齐备，缺 archive 直接失败（`no staged source found for windows-x64-archive-zip`）。故以只读方式取 GitHub artifact 15149689579（947 019 B 的 zip，**唯一的网络下载**），解出的两件与锁完全一致：`dsh-qt-app-0.1.0-Windows-AMD64.zip` 409 722 B `d78dd8a3…`、`.exe` 575 073 B `1f24682f…`。

## 4 两处打包阻塞：npm 产出的绝对符号链接

两次真实失败（都不是"数据不对"，而是树里有链接）：

1. `refusing to publish dsh-desktop/vendor/npm/node_modules/.bin/arborist: the link is an absolute target (/var/tmp/t180-build/…/bin/index.js)` —— `fetch-npm` 用 `cpSync` 搬运 npm 运行时，把 npm 安装时创建的 `.bin` 绝对链接一起带了过来（9 条）。
2. `build: refused: payload contains something that is not a regular file or directory: dsh-desktop/node_modules/.bin/anthropic-ai-sdk` —— `npm ci` 在 Linux 上同样用绝对符号链接建 `.bin`。

处理：两处都用 `npm_config_bin_links=false` 重建（`fetch-npm` 重跑 + `npm ci` 重装），得到 **0 符号链接**的树，装配器与安装器构建随即通过。`vendor/npm` 仍带 `npm.cmd`/`npx.cmd`/`npm.ps1` 等 Windows 入口，`bin/npm-cli.js` 在位。

**这条要在 Windows 上复核**：Windows 版 npm 建的是 `.cmd` 垫片而不是符号链接，真实 Windows 构建机可能不需要这个开关；反过来，若在 Linux 上构建，本开关是必需的。配方目前没有对 `.bin` 链接做任何说明。

## 5 载荷装配与安装器构建（直接路径）

```
node dsh-desktop/scripts/stage-windows-native.mjs \
  --runtime-root /var/tmp/t182/rt --inputs /var/tmp/t182/in/fixed-inputs.json \
  --source /var/tmp/t182/qt-src --qt-runtime /var/tmp/t182/qt --dest /var/tmp/t182/payload
```
→ exit 0，日志要点：`fixed inputs 14 verified`、`qt runtime 224 files`、`qt windows-x64: app 225 files (1 exe, 45 dll)`、`windows paths 76 783 checked, 0 longer than 240 characters`、`links 0 checked inside the tree`、`assembled /var/tmp/t182/payload`。

```
node dsh-desktop/installer/windows/build.mjs --payload /var/tmp/t182/payload \
  --out /var/tmp/t182/out/EAC-Qt-Windows-x64-Setup.exe --work /var/tmp/t182/work
```
→ exit 0，**219 347 238 B**，sha256 `5cd6ad962e6b7c6312682d8770db2246f0b75280d584e55a026cdf735387dae7`。

`7z t` 通过（exit 0）；归档 **70 375 文件 / 解压 1 152 137 047 B**；`.eac-qt-owned.txt` 有 **76 783** 条 `F`/`D` 记录，与装配器检查的路径数一致。关键成员（从归档流式取哈希，非自算载荷）：

| 成员 | size | sha256 | 对照 |
| --- | --- | --- | --- |
| `node/node.exe` | 85 268 464 | `995a3fb3…caac3e362` | 固定输入 |
| `vc_redist.x64.exe` | 25 635 768 | `cc0ff0eb…2096b713b` | 固定输入 |
| `EAC-Qt.exe` | 118 882 | `103420dc…4cc1618519c` | 本配方现编 |
| `…/app/dsh-qt-app.exe` | 418 816 | `d4ceaf83…52062e4637` | 锁 `windows-x64-app` |
| `…/addon/qt-bridge.node` | 449 536 | `0907ffe8…7a698eca` | 锁 `windows-x64-addon` |
| `…/plugin/deepseek-ai-dsh-qt-app-0.1.0.tgz` | 656 945 | `0b9e78e5…f697bc510a` | 锁 `windows-x64-plugin` |
| `…/app/qt.conf` | 63 | `f04c0fc6…ef8f32d58` | t178 旧包记录 |
| `…/app/plugins/platforms/qwindows.dll` | 912 528 | `cefb9a0f…b448a0faf5` | t178 旧包记录 |
| `licenses/安装许可说明.txt` | 1 286 | `86fac879…ca39a276b` | t178 旧包记录 |

## 6 候选入口与 `--check`

计划 `/var/tmp/t182/plan.json`（`schemaVersion:1`、`kind:'windows-native-candidate-plan'`、`platform:'windows-x64'`、`source.commit=19553f0…` 且 `source.root` 指向工作树、`runtimeRoot`/`fixedInputs`/`qtSources`/`qtRuntime`/`outDir`/`outFile`/`work`）。

```
node dsh-desktop/scripts/build-windows-candidate.mjs --plan /var/tmp/t182/plan.json
```
→ exit 0，12 步 `plan / publish-guard / lock / qt-artifacts / fixed-inputs / qt-runtime / makensis / stage / staged-tree / stage-manifest / installer / setup-hash` 全 `ok`。

记录要点：`source.provenance='checkout'`（HEAD 与计划一致）、`lock.sha256 b6395029…`、`fixedInputs 14`、`qtArtifacts` 5 条（含 archive 两件）、`qtArtifactsAbsent []`、`stagedTree {files:70 369, bytes:1 138 223 188, digest:sha256:e6b2a049…c3b7bf, excluded:['stage-manifest.json']}`、`setup {size:219 377 108, sha256:3986bb80…e4d2e94}`、`tools {node v26.13.1, makensis v3.11-1}`。

```
node dsh-desktop/scripts/build-windows-candidate.mjs --check <记录>
```
→ exit 0，重算载荷树摘要与 Setup 哈希均与记录一致，并回显 `provenance=checkout, checkoutHead=19553f0…`。

## 7 观察：NSIS 输出不可字节复现

三次构建，输入载荷**成员级完全相同**（70 375 文件、解压 1 152 137 047 B；`stage-manifest.json` 除 `generatedAt` 外哈希相同，`.eac-qt-owned.txt` 哈希相同 `09b14d82…`），但产出三个不同的安装包：

| 构建 | 大小 | sha256 |
| --- | --- | --- |
| 直接（`build.mjs`，载荷 A） | 219 347 238 | `5cd6ad96…87387dae7` |
| 候选入口（同一载荷 A 重新装配） | 219 377 108 | `3986bb80…15e4d2e94` |
| 直接用同一载荷目录重编（第三次） | 219 331 409 | `62b9834f…af33730b6` |

第三次与第二次用的是**同一个载荷目录**，仅输出文件名不同，仍得到不同字节 → 差异来自 makensis 自身而非载荷。推测是 NSIS 在安装器内嵌了生成时的时间戳/PE 头字段，LZMA solid 压缩流因此整体偏移（差 30–46 KB，0.014%–0.02%）；本轮未做进一步定位，按"观察"记录，不作断言。

**对"可复现"的影响**：`--check` 校验的是记录里那一枚 Setup，而不是"同样的输入必然得到同样的字节"。若要主张字节级可复现，需要先解决 NSIS 的非确定性（例如固定 `TimeDateStamp`/改用可复现的打包路径），或在记录里明确"构建可核验、产物非字节复现"。

## 8 命令与日志

| 用途 | 日志 |
| --- | --- |
| 依赖树安装（两次：默认 bin-links / 关闭） | `/var/tmp/t182/npmci.log`、`npmci2.log` |
| `fetch-npm` 重建 | `/var/tmp/t182/fetch-npm2.log`、`fetch-npm3.log` |
| 载荷装配（四次尝试） | `stage.log`、`stage2.log`、`stage3.log`、`stage4.log` |
| 安装器构建（直接 / 重编） | `installer2.log`、`rebuild.log` |
| 候选入口 / `--check` | `candidate.log`、`check.log` |
| 归档校验与成员表 | `verify-7z.log`、`members.txt` |
| 输入生成（scratch，未提交） | `/var/tmp/t182/make-inputs.mjs` |

## 9 边界（未证明项）

1. **没有 Windows，也没有 wine**：安装器与卸载器从未执行；安装五页、vc_redist 返回码、快捷方式、首窗、卸载与用户数据保护全部只有静态/构建期证据。
2. **makensis 是 Linux 交叉编译**：Windows 上的 `makensis.exe` 路径未验证；产物 PE 架构只对载荷里的原生文件验过（PE32+ x64），安装器外壳本身未在 Windows 上加载过。
3. **Qt 部署树来自 t140 旧包**，不是本机 windeployqt 产物；其 224 个文件只有 app/addon/plugin 三件与锁交叉核对，其余 221 个文件是自算摘要，没有独立来源可比。
4. **archive 工件是下载来的**（947 KB zip），不是本地构建；`fetch-qt` 把它一并装进载荷的 `vendor/qt/windows-x64/archive/`（**2 个文件、985 KB**，运行期不用）——与 t160 F4 的观察一致，本轮在真实候选里确认。
5. **`npm ci` 用 `--force --os=win32 --cpu=x64` 在 Linux 上装 Windows 依赖**：`node_modules` 里因此混有 node-pty 自带的 `prebuilds/{linux,darwin}-*/pty.node` 4 个非 PE 文件（运行期按平台挑选，不加载）；是否要在打包时剔除，留待决定。
6. **原生 `.node` 未在 Windows 上加载验证**：t181 只证明了 PE 架构与 N-API 标记。
7. 安装器许可页绑定的是 `licenses/Node-LICENSE.txt`（`build.mjs` 取排序后的第一个 `.txt`），而不是 `licenses/安装许可说明.txt`——本轮的固定输入里有 11 份许可，选中的不是最想要的那一份。属低危观察，未在本轮修改。
