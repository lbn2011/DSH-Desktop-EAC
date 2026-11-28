# 用已恢复缓存离线编译当前 EAC 启动程序（t180）

## 1. 结论

在隔离 EAC `927066a` 上，用 t179 已校验的 306 个内核 tarball 与共享 npm cacache 的**只读副本**，于非特权独立构建目录跑通**真实** `npm ci --offline --include=dev`（exit 0，780 包，16 秒）与项目标准编译 `tsc -p tsconfig.json`（typescript 7.0.2），产出当前 HEAD 的启动程序：

- `lib/desktop/desktop-launch.js` 14 270 B `bd70d462…`
- `lib/desktop/plugin-inventory-snapshot.js` 23 610 B `a2663259…`
- 启动闭包自 `lib/desktop/desktop-launch.js` 与 `scripts/desktop-launch.js` 两个入口出发共 **22 个模块，缺失 0**（与 t161 装配器日志 `startup closure: 22 modules reachable from 2 entry(ies)` 独立吻合）
- `scripts/desktop-launch.js` 9 321 B `b874a93e…`，与 t178 记录的 t140 旧包内同名文件 `b874a93e…` **逐字节相同**

因此「离线依赖 + 编译链」这条阻塞**已解除**，且**未写生产缓存**（共享 cacache 中 mtime 晚于本次运行的文件数 = 0）。剩下的阻塞是 Windows 侧输入（`windeployqt` 部署树、真实 `node.exe`/`vc_redist.x64.exe`/`licenses/`）与原生模块预编译，不是 JS 编译本身。

## 2. 基线与环境

| 项 | 值 |
| --- | --- |
| 仓库/工作树 | `/data/qt-phase3/eac/wt/t141-lock`，分支 `phase3/t141-lock` |
| 固定起点 | `927066a2b9c5a90a4143fb8d47fdba2a10a65fd3`（父 `87757bb`） |
| 源码快照方式 | `git archive 927066a dsh-desktop \| tar -x -C /var/tmp/t180-build/src`（不含 `node_modules`） |
| 构建目录（私有） | `/var/tmp/t180-build`（`/` 卷，30G，构建后剩 2.0 GiB；inode 用 38%） |
| 依赖输入 | t179 导出 `/dev/shm/t179/run/cache/vendor/kernel/0.2.1-rc.2/*.tgz` 306 个 / 23 656 255 B |
| npm 缓存 | 私有 `/var/tmp/t180-build/npm-cache/_cacache`，由生产 cacache `cp -al`（硬链接）而来；`--offline` |
| 工具链 | node `v26.13.1`、npm `11.20.0`、tsc `7.0.2`（devDeps `typescript ^7.0.2`）、makensis `3.11-1`（本轮未用） |
| 资源上限 | 共享 `flock -w 900 /data/qt-phase3/logs/verify.lock` + `systemd-run --scope -p CPUQuota=200% -p MemoryMax=4G` |
| 实测占用 | scope 内 `cpu.max = 200000 100000`、`memory.max = 4294967296`、**`memory.peak = 2 034 290 688 B`（1.94 GiB）** |

构建前实测余量：`/data` 1.2 GiB（94% 用）、`/dev/shm` 1.4 GiB、`/` 3.1 GiB、`MemAvailable` 996 MiB。据此**没有**在 `/data`（写满会挤压其他任务）也没有在 `/dev/shm`（tmpfs 吃内存，与 `MemoryMax=4G` 冲突）展开，而是选 `/` 上的 `/var/tmp`。

## 3. 实际执行的命令

```bash
# 1) 私有构建目录 + 源码快照 + 内核 tarball + 只读缓存副本
mkdir -p /var/tmp/t180-build/{src,npm-cache,home,tmp,logs}
cd /data/qt-phase3/eac/wt/t141-lock && git archive 927066a dsh-desktop | tar -x -C /var/tmp/t180-build/src
cp -a /dev/shm/t179/run/cache/vendor /var/tmp/t180-build/src/dsh-desktop/vendor
cp -al /usr/local/lib/nodejs/cache/_cacache /var/tmp/t180-build/npm-cache/_cacache   # 硬链接，不占额外空间
chown -R 65534:65534 /var/tmp/t180-build/{src,npm-cache,home,tmp,logs}

# 2) 真实离线安装 + 项目标准编译（postinstall = npm run build && patch-deps && patch-session-manage）
cd /var/tmp/t180-build/src/dsh-desktop
flock -w 900 /data/qt-phase3/logs/verify.lock systemd-run --scope -q -p CPUQuota=200% -p MemoryMax=4G \
  setpriv --reuid=65534 --regid=65534 --clear-groups \
  env HOME=/var/tmp/t180-build/home TMPDIR=/var/tmp/t180-build/tmp \
      npm_config_cache=/var/tmp/t180-build/npm-cache npm_config_offline=true \
  npm ci --offline --include=dev --no-audit --no-fund
# → added 780 packages in 16s, exit 0；日志 /var/tmp/t180-build/logs/npm-ci.log

# 3) 启动闭包核查（自写 22 行脚本，只读）
node /var/tmp/t180-build/closure.mjs /var/tmp/t180-build/src/dsh-desktop
# → {"entries":2,"reachable":22,"missing":[]}
```

第一次尝试因 `git archive` 落盘属主为 root（目录 755）而 `EACCES: mkdir node_modules`；`chown -R 65534:65534` 后原样重跑即通过——不是依赖或网络问题。

## 4. 产物与摘要

`tsc -p tsconfig.json` 把 `dsh-desktop/lib` 的 **51 个 `.ts` 全部产出 51 个 `.js`**（另有 `lib/*.js` 根级 5 个）。关键文件（sha256 前 16 位）：

| 文件 | 字节 | sha256 |
| --- | --- | --- |
| `lib/desktop/desktop-launch.js` | 14 270 | `bd70d46289bc2de6…` |
| `lib/desktop/plugin-inventory-snapshot.js` | 23 610 | `a2663259661500d4…` |
| `lib/desktop/plugin-inventory.js` | 25 505 | `a4985b5a7b58867d…` |
| `lib/desktop/runtime-paths.js` | 5 426 | `beb26a43a9ecaa0e…` |
| `lib/desktop/boot-server.js` | 7 917 | `7d51f32912d5852b…` |
| `scripts/desktop-launch.js` | 9 321 | `b874a93e12d496ae…` |

启动闭包（22 个模块，0 缺失）：
`lib/atomic-json.js`、`lib/bundle-identity.js`、`lib/desktop/{boot-server,desktop-launch,full-composition,package-manager,platform,plugin-inventory,plugin-inventory-snapshot,plugin-sync-registry,proc,profile,qt-desktop,runtime-patches,runtime-paths}.js`、`plugin-manager-state.js`、`scripts/{desktop-launch,patch-session-manage,patch-session-manage-021}.js`、`stable-port.js`、`stream-write-guard.js`、`updater.js`。

两处独立交叉验证：
1. 闭包模块数 **22** 与 t161 装配器日志 `startup closure: 22 modules reachable from 2 entry(ies)` 一致；
2. `scripts/desktop-launch.js` 的 sha256 `b874a93e…` 与 t178 记录的 t140 旧包同名成员 `b874a93e…` **逐字节相同**（该包装脚本自 t140 起未变）；而 `lib/desktop/desktop-launch.js` 从旧包 13 691 B `ab03bb28…` 变为 14 270 B `bd70d462…`，说明编译产物**不是**从旧包搬来的，是当前 HEAD 现编的。

`node_modules`：**68 929 个文件 / 987 MiB**（t179 用 t140 旧包估算的 641 MiB 偏小 1.54×，实际展开更大）。内核 tarball 306 个全部就位于 `vendor/kernel/0.2.1-rc.2/`，`file:` 依赖因此可解析。

## 5. 三类输入的区分（本轮到底证明了什么）

| 类别 | 本轮状态 | 证据 |
| --- | --- | --- |
| **Linux 构建工具** | 可用 | tsc 7.0.2 经 `node_modules/.bin/tsc` 运行，`npm run build` exit 0 |
| **平台无关 JS** | 已产出并校验 | 51 `.ts` → 51 `.js`；闭包 22/22 存在；关键文件摘要见 §4 |
| **Windows 运行依赖** | **未产出、未验证** | 无 `node.exe`、无 `vc_redist.x64.exe`、无 Qt 部署树（`windeployqt` 在 Linux 不存在）、无 `licenses/` |

另有一条必须说清的偏差：`npm ci` 报 **12 个包的 install/postinstall 脚本未执行**（npm 的 allowScripts 策略），其中 `koffi@3.1.1/3.1.5`、`node-pty@1.2.0-beta.15`、`protobufjs@7.6.6`、`@deepseek-ai/dsh-subprocess-local@0.2.1-rc.2` 是**原生/本地构建**类。实测 `node_modules/koffi/build`、`node_modules/node-pty/build` 均不存在。也就是说：本轮产出的是**纯 JS 编译结果**，原生 `.node` 预编译既未在此生成、也未验证；Windows 载荷里的原生模块仍须来自 vendor 预编译或 Windows 侧构建。这不影响 `desktop-launch.js` / `plugin-inventory-snapshot.js` 这类纯 JS 启动链的成立，但不能据此声称「Windows 运行时依赖齐备」。

## 6. 隔离与合规

- **未对含既有 `node_modules` 的原工作树运行 `npm ci`**：原工作树 `dsh-desktop/node_modules` 不存在，且本轮所有安装都在 `/var/tmp/t180-build/src` 的 `git archive` 快照里。
- **未写生产缓存**：私有 cache 由 `cp -al` 硬链接而来，`--offline` 不写内容；实测运行后共享 cacache 中 mtime 晚于 23:55 的文件数 = **0**。
- 未删除任何其他任务数据（`/dev/shm/t179/run/cache` 只读复制，未改动）；未展开 t140 旧包；未下载 artifact；未联网（`--offline` + 私有 cache 命中 780 包）；未推送、未发布、未改 CI。
- 构建目录 `/var/tmp/t180-build` 为任务私有，属主 65534；构建后 `/` 余量 2.0 GiB（未强行填盘）。

## 7. 边界与未执行项

1. **Windows 实机未执行**：本机无 Windows、无 wine；`makensis` 只能 Linux 交叉编译。安装、快捷方式首窗、卸载均未运行。
2. **未跑装配器端到端**：`stage-windows-native.mjs` 还需要固定输入（`EAC-Qt.exe`/`node.exe`/`vc_redist`/`licenses/`）与 `windeployqt` 部署目录，本轮都没有，故未执行 `build-windows-candidate.mjs --plan`。
3. **原生模块未构建**（§5）：12 个包脚本被 npm 策略跳过。
4. `npm ci` 的 174 个 optional 缺件在 `--offline` 下被跳过（未报错），但「跳过」与「npm 实际行为完全正确」只在本次单平台实例上观察，未做跨平台复核。
5. 构建目录仍在 `/var/tmp`（2.0 GiB 余量），未迁到 `/data`；若后续要保留这份 node_modules 供装配器使用，需要先腾出 ≥1 GiB。
6. 未测 `--web`、CI 接入、`verify-staged-runtime --profile=qt-native`、macOS。

## 8. 可复现入口

```bash
# 前提：持有 t179 导出的 vendor/kernel/0.2.1-rc.2/*.tgz 与含所需 780 包的 npm cacache
git archive 927066a dsh-desktop | tar -x -C <build>/src
cp -a <t179-export>/vendor <build>/src/dsh-desktop/vendor
cp -al <shared-cacache> <build>/npm-cache/_cacache
chown -R 65534:65534 <build>
cd <build>/src/dsh-desktop
flock -w 900 /data/qt-phase3/logs/verify.lock systemd-run --scope -q -p CPUQuota=200% -p MemoryMax=4G \
  setpriv --reuid=65534 --regid=65534 --clear-groups \
  env HOME=<build>/home TMPDIR=<build>/tmp npm_config_cache=<build>/npm-cache npm_config_offline=true \
  npm ci --offline --include=dev --no-audit --no-fund
```

日志留存：`/var/tmp/t180-build/logs/{npm-ci.log, npm-ci-measured.log, closure.json}`。
