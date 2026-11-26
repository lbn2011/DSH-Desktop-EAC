# Linux x64 原生目录装配入口（t147）

在 EAC 自有代码里新增一个 Linux x64 离线装配入口，把「已构建的 EAC 运行时」和「锁定
的 Qt 产物」拼成一份可搬移目录，并让该目录里的 `dsh-desktop/scripts/desktop-launch.js`
成为默认启动入口。不引入独立仓库源码，不构建 Tauri/Rust，不联网取件。

- 基线：`4b28134`；本文件在 `545c07d`（t148 复核后的一轮修复）之后补充了 §2.1 / §2.2 与
  新增红绿记录。改动范围仍在 `dsh-desktop/scripts/`、`dsh-desktop/tests/`、`reports/` 以内。
- 新增：`dsh-desktop/scripts/stage-linux-native.mjs`、`dsh-desktop/tests/linux-native-stage.test.mjs`
- 未改动任何既有文件、未推送

## 1. 用法

```sh
node dsh-desktop/scripts/stage-linux-native.mjs \
  --runtime-root <已构建的 EAC 运行时根> \
  --lock <qt-artifacts.lock.json>      # 可选，默认取运行时内那份
  --source <staged-artifacts 目录>     # 可重复；取件布局 <DIR>/<artifactName>/<stagedPath>
  --dest <输出目录>                    # 必须不存在或为空目录
```

选项：`--skip-qt`（只装配运行时，不取 Qt）、`--dry-run`（只校验输入，不写盘）、`--help`。

退出码：`0` 已装配、`1` 拒绝（不留下任何可用成品）、`2` 用法错误。拒绝与用法错误分开，
是为了让外层脚本能区分「调用写错了」和「输入不合格」。

装配完成后：

```sh
cd <dest>
./<runtime>/node dsh-desktop/scripts/desktop-launch.js --home <ds-home> \
  --user-data-dir <ds-home>/ud --cache <dest>/dsh-desktop/vendor/qt
```

`--runtime-root` 必须是**已编译**的运行时：`dsh-desktop/lib/**/*.js`、
`dsh-desktop/scripts/desktop-launch.js`，以及 `vendor/{node,npm,pnpm}` 三份缓存。
`vendor/node/node` 会被设为可执行，装配树用包内 Node 启动，不依赖系统 node。

## 2. 脚本做了什么

1. 校验输入：运行时目录存在且非符号链接；必需的运行时条目齐全；编译后的启动器存在；
   `dsh-desktop/` 顶层 15 个编译根模块齐全——`runtime-paths.js` 在模块加载期就
   `require('../../updater')`，缺任何一个都会在打印 `--help` 之前崩掉。
1b. 校验内置内核：`dsh-desktop/node_modules/@deepseek-ai/dsh/lib/bin.js` 必须存在，且以
   `dsh-desktop/package.json` 为基准做一次 `createRequire(...).resolve()`——这是默认入口
   实际解析内核的方式（见 §2.3）。缺则拒绝，不留成品。
2. 校验目的地：不存在、或存在但为空目录；是符号链接一律拒绝；非空一律拒绝，不覆盖。
2b. `lib/` 与 `scripts/` **不整目录复制**：只按三份显式白名单选文件（见 §2.1）。
3. 全部写入 `<dest>/.staging`，最后逐项 `rename` 进 `<dest>`；任一步失败就删掉
   `.staging` 并清空 `<dest>`，**不留下看起来能用的半成品**。
4. 复制 Qt 取件脚本与**实际使用的**版本锁进 `dsh-desktop/scripts/`。
5. 调 `fetch-qt.mjs` 取 Qt 锁定产物到 `<dest>/dsh-desktop/vendor/qt`（离线，只读源目录）。
6. 自检（启动器、锁、取件脚本、`vendor/{node,npm,pnpm}`、内置内核、Qt 缓存、
   `vendor/node/node` 可执行位）。
6b. **发布前校验整棵 staging 的符号链接**（见 §2.2）：只有整棵树都通过才 rename 进成品。
7. 写 `stage-manifest.json`（生成时间、平台、运行时根、所用锁、入口命令）。

Qt 取件复用既有 `fetch-qt.mjs`，因此大小、SHA-256、容器魔数、符号链接、路径逃逸这些
校验与 CI/开发态完全一致，装配脚本不重复实现一套。

## 2.1 装配哪些编译模块

`--runtime-root` 通常是 checkouts 或已编译树，`lib/` 与 `scripts/` 里同时躺着 `.ts` 源码、
测试与开发脚本。整目录复制会把它们带进产物，与「只装运行时」相悖，也和 Tauri 侧的装配
口径不一致。因此改成三份显式白名单：

- `LIB_ROOT_FILES`（3）：`atomic-json.js`、`bundle-identity.js`、`plugin-copy.js`。刻意不装
  `log.js`、`state.js`——它们是 `verify-staged-runtime.mjs` 里的 retired path。
- `LIB_DESKTOP_FILES`（47）：启动链（`desktop-launch`、`proc`、`platform`、`runtime-paths`、
  `environment`、`profile`、`full-composition`、`runtime-patches`、`boot-server`、
  `package-manager`、`plugin-remove`）、Qt profile 与插件清单（`qt-desktop`、
  `qt-entry-probe`、`plugin-inventory`、`plugin-inventory-snapshot`、`welcome-account`）、
  插件治理（`guard-box`、`companion-sync`、`plugin-ops`、`install-profile`、
  `plugin-sync-registry`、`lite-skins`、`file-roots`）、客户端更新闭包（`client-update` 与
  `update-*` 系列）。与 `tauri-shell/stage-resources.mjs` 的 `LIB_DESKTOP`（42 项，其中
  `./lite-skins` 是目录）相比多出恰好 6 个文件：`desktop-launch.js`、`qt-desktop.js`、
  `qt-entry-probe.js`、`plugin-inventory.js`、`plugin-inventory-snapshot.js`、
  `welcome-account.js`——都是不含 Rust 壳的原生入口路径才会用到的模块。
- `SCRIPT_FILES`（9）：`desktop-launch.js`、`eac-cli.js`、`patch-session-manage.js`、
  `patch-session-manage-021.js`、`patch-deps.js`、`onboarding.js`、`plugin-manager-patch.js`、
  `environment-diagnose.mjs`、`fetch-qt.mjs`。

`REQUIRED_LIB`（10 项）与 `REQUIRED_SCRIPTS`（`desktop-launch.js`、`fetch-qt.mjs`）是硬性
下限，缺即拒绝；白名单里其余项缺失只跳过，方便不同构建配置。启动闭包是实算的：从
`desktop-launch.js` 递归解析 `require('./…')` 共 17 个文件（含 3 个 `dsh-desktop/` 顶层
模块），全部落在上述白名单内；`lib/` 与 shipped scripts 里没有动态 `require` 表达式，
所以按显式清单装配是安全闭合的。

### 2.2 符号链接

产物必须可搬移，所以链接只允许指向装配树内部、且必须用相对目标。校验分两处协作：

- **复制时（源树侧）**：绝对目标或解析后越出运行时根 → 立即拒绝，什么都没写。
- **发布前（成品侧）**：`validateStagingLinks()` 遍历整棵 staging 的每一个链接，沿链在
  **装配树内**逐跳解析。目标不在成品里、绝对目标、越界、**成环**、非普通文件 → 拒绝。

两处都不能省：源树侧的检查在写之前就拦住明显敌意的输入；成品侧才是唯一能回答「这个
目标到底装没装进去」的地方——一个链接在运行时里解析正常，但它指向的兄弟文件不在白名单
里，装进产物就是悬挂链接。

细则：

- 相对目标且链尾落在装配树内的普通文件 → 原样保留链接文本（`symlinkSync(target, to)`）。
- 绝对目标 → 拒绝（`is an absolute target`）。
- 相对但解析后落到树外 → 拒绝（`points outside the assembled tree`）。
- 目标不在装配树内（未选中或本来就不存在）→ 拒绝（`targets a path that is not in the
  assembled tree`）。
- 链接成环 → 拒绝（`is a link cycle`）。
- 整体复制的条目（`vendor/*`、`assets`、`node_modules`）内部的链接由成品侧统一检查，且
  `cpSync` 带 `verbatimSymlinks: true`——否则 Node 会把相对链接改写成构建机绝对路径，
  产物既不可搬移又被钉死在一台机器的目录布局上（已实测：不加该选项时
  `sub/real.txt` 变成 `<绝对路径>/src/sub/real.txt`）。

拒绝一律走 `stage-linux: refused:` + exit 1，且 `<dest>` 不留可用成品（staging 被删、
目的地被清空）。被拒绝的链接**不会**被解引用后复制，源目录也不改动。

### 2.3 内置内核（默认入口的硬依赖）

默认入口启动的 dsh 内核是从**应用根**解析的：
`lib/desktop/runtime-paths.js` 的 `dshBin()` 在没有可用 overlay 时执行
`require.resolve('@deepseek-ai/dsh/lib/bin.js')`，`boot-server` 的 `startServer()` 拿它的
返回值去 spawn。因此装配必须保证 `dsh-desktop/node_modules/@deepseek-ai/dsh/lib/bin.js`
在成品里，且能从 `dsh-desktop/package.json` 解析到。

overlay **不是替代方案**：它的路径是 `<userDataDir>/agent/node_modules/...`
（`updater.js` 的 `overlayBinPath`），由升级器在**已经能启动**的安装上写入；一个从没装过
内核的树永远不会产生 overlay。

所以 `node_modules` 从「可选条目」提升为**必需**：缺失时装配直接拒绝（exit 1），文案说明
overlay 不能替代、并指向 `npm ci`。这与 Tauri 侧既有口径一致——`tauri-shell/stage-resources.mjs`
本来就在 `node_modules` 不存在时直接报错。自检清单也把内核列为必需项，等价地在成品侧再
把关一次。

## 3. 系统 Qt 依赖边界

被选中的 `linux-x64-app` ELF（sha256 `f3cd73381ddd462c…1857b`，479136 B）的 RUNPATH 是
构建机绝对路径 `/home/runner/work/dsh-qt-app/Qt/6.7.3/gcc_64/lib:`，本机不存在；运行时
解析到发行版自带的 Qt 6：

```
/usr/lib/x86_64-linux-gnu/libQt6Core.so.6.8.2
/usr/lib/x86_64-linux-gnu/libQt6Gui.so.6.8.2
/usr/lib/x86_64-linux-gnu/libQt6Qml.so.6.8.2
/usr/lib/x86_64-linux-gnu/libQt6Quick.so.6.8.2
/usr/lib/x86_64-linux-gnu/libQt6QuickControls2.so.6.8.2
/usr/lib/x86_64-linux-gnu/libQt6QuickTemplates2.so.6.8.2
```

即：**装配产物不在自身内自带 Qt 运行库，依赖目标机安装 Qt 6**（本机为
`libqt6core6t64 6.8.2+dfsg-9+deb13u2`）。上行版本（构建 6.7.3 / 实跑 6.8.2）未被钉死，
这是 Linux 侧既有事实，本次装配不改变它。归档包内另有一份 `bin/dsh-qt-app`
（`c09f092c…ce74`，RUNPATH `$ORIGIN:$ORIGIN/../lib`），但它不参与默认入口判定。

## 4. 命令与结果

全部在共享验证锁下串行执行，并受 `CPUQuota=200%` / `MemoryMax=4G` 的 cgroup 限制，
Node `v22.19.0`。

| 命令 | 结果 |
| --- | --- |
| `node --test dsh-desktop/tests/linux-native-stage.test.mjs` | exit 0，40/40 pass，0 fail / 0 skipped |
| `git diff --check` | exit 0 |
| 真实装配（`--runtime-root` = 已编译运行时，`--lock` = t141 锁，`--source` = 取件源） | exit 0，Qt 缓存 5 件（app/addon/archive×2/plugin） |
| 装配树内 `desktop-launch.js --help` | exit 0，打印用法 |
| 真实默认入口（隔离 home/user-data，`--exit-after-ms 3000`） | exit 0，`entry=qt reason=qt-first-run`、`diagnosis=ok`，插件 installed、受管 patch appended，内核 `code=0` 退出 |
| 重命名目录 + 含空格路径下再跑真实入口 | exit 0，Qt 子进程 `/proc/<pid>/exe` sha256 `f3cd7338…1857b`（与锁 `linux-x64-app` 一致），映射系统 Qt 6.8.2，退出后无残留 `dsh-qt-app` 进程 |

红绿（同一份 fixture，只切换脚本行为）：

- 撤掉「发布实际使用的锁」这一条后，`the Qt lock travels with the tree even when the
  runtime lock differs` 失败（21 pass / 1 fail）；恢复后 22/22。
- 损坏的 Qt 产物（改一字节，大小不变）→ 装配 exit 1，`<dest>` 内无 `dsh-desktop`、无
  `.staging`；缺失产物同理。
- 回退成整目录复制 `lib/`+`scripts/` → `selection: only the compiled modules the launcher
  needs are shipped` 报 `must not ship dsh-desktop/lib/desktop/desktop-launch.ts`，连带 4 例
  链接用例失败（26 pass / 5 fail）；恢复后 31/31。
- 去掉链接包含性检查 → 逃逸与悬空两例失败（29 pass / 2 fail）；再去掉绝对目标检查 →
  绝对链接一例失败（30 pass / 1 fail）；恢复后 31/31。
- 把空启动器改回 `fail()` → `an empty launcher is a refusal (exit 1), not a usage error
  (exit 2)` 失败（30 pass / 1 fail）；改回 `refuse()` 后 31/31。
- 去掉 `cpSync` 的 `verbatimSymlinks: true` → `links inside a wholesale entry keep their text
  and resolve in the tree` 失败（39 pass / 1 fail）：链接文本被改写成构建机绝对路径。恢复后
  40/40。
- 去掉 `validateStagingLinks(staging, log)` 调用 → 四例失败（36 pass / 4 fail）：未选中目标、
  环、悬空、`vendor/` 内绝对链接。恢复后 40/40。
- 把 `requireKernel(runtimeRoot)` 换成直接拼路径（不做解析校验）→ 两例失败（38 pass / 2
  fail）：缺内置内核、内核缺 `bin.js` 都被放行到成品。恢复后 40/40。
- 去掉 `resolveInsideTree` 的成环检测 → `links: a cycle between selected files is refused`
  **挂死**（测试进程 30 s 后被 SIGKILL，退出码 137），不是干净的断言失败：没有该守卫时
  链接遍历本身不终止。恢复后 40/40。这条例外说明该守卫同时是防挂死措施，不只是分类器。

## 5. 测试覆盖

`dsh-desktop/tests/linux-native-stage.test.mjs`，40 例：

- 用法：缺参数、未知参数、缺 `--source`、`--help`、退出码 2（5 例）
- 拒绝：运行时不全、无编译启动器、缺编译根模块、目的地非空、目的地是符号链接、缺锁、
  空启动器（7 例）
- 红：Qt 产物损坏、Qt 产物缺失（2 例）
- 绿：完整装配（含逐字节比对 Qt 产物、manifest 字段）、启动器可执行且转发参数、含空格
  目录 + 重命名后仍可运行、`--skip-qt`、`--dry-run`、发布实际使用的锁（6 例）
- 选择：只装白名单文件、产物里不得出现 `.ts`/retired/开发脚本、`lib` 与 `scripts` 下不得
  出现清单外文件、manifest 记录所选清单（4 例）
- 链接（选中文件）：可搬移相对链接保留、绝对链接拒绝、逃逸拒绝、悬空拒绝、合法链接链、
  目标未选中 → 拒绝、成环 → 拒绝（7 例）
- 链接（整目录条目）：`vendor/` 内相对链接保留文本、绝对链接发布前拒绝（2 例）
- 内核：缺内置内核 → 拒绝并给出可执行文案、内核缺 `bin.js` → 拒绝、有效布局下内核进产物
  且出现在日志（3 例）
- 可搬移入口：移走 fixture 源目录 + 改名输出树 + 从其他工作目录启动默认启动器，断言
  `root` 指向新位置且内核随树走（1 例）
- 结构：空目录可接受、fixture 两份清单与脚本逐项一致（防漂移 ×2）、白名单不含源码、真实
  入口的前提（6 例）

测试装置用一个小替身启动器来证明「树可执行、可搬移、参数转发」三件事；真实默认入口的
验收在 §4 单列，两者在文件头注释与用例标题里明确区分，不混为一谈。

fixture 的清单与脚本里的 `ROOT_FILES`、`LIB_ROOT_FILES`、`LIB_DESKTOP_FILES`、
`SCRIPT_FILES` 由三条用例逐项比对，避免两处漂移导致「fixture 绿、真实装配却拒绝合格
运行时」。fixture 还会在运行时里放一批噪声文件（`.ts` 源码、`log.js`、`state.js`、
`e2e-full.js`、`test-runner.js`、`.ps1`、`qt-artifact-verification/`、`npm-runtime/`），
断言它们**不**出现在产物里——这是选择逻辑的唯一硬证据。

## 6. 已知边界

- **Qt 版本未钉死**：见 §3。装配不带来 Qt 运行库。
- **`vendor/node` 来源**：装配脚本只复制运行时里已有的 `vendor/node/node`；它从哪来由
  `fetch-node`（`copyFileSync(process.execPath)`）决定，本任务未改变该环节。
- **只测小输入**：本次真实装配用的是本机已有的已编译运行时，产出约 1.3 GB。磁盘一度被
  写满（`/data` 100%），因此**没有**做「从零构建全部依赖后的完整装配」验证；装配脚本的
  输入校验正是为这种情况设计的——缺件时 exit 1 且不留成品。
- **未在纯净目标机验证**：真实入口只在开发机（已装 Qt 6.8.2 与 Node 工具链）跑通，
  未在只装了 Qt 运行库的最小发行版上验证缺件表现。
- **未验证 Windows/macOS**：装配入口按 Linux x64 实现，跨平台未做。
- **符号链接已覆盖整棵树**：白名单文件由复制时校验，整目录条目（`vendor/*`、`assets`、
  `node_modules`）由发布前对成品树的遍历统一校验，且 `cpSync` 带 `verbatimSymlinks: true`
  保留相对链接文本。两层都由 fixture 证明（合法相对链接保留、`vendor/` 内绝对链接被拒）。
  未覆盖的是**硬链接**（`lstatSync` 只判 `isSymbolicLink()`，硬链接按普通文件复制成独立
  inode）和链接指向的目录。
- **只做了 fixture 红绿**：本轮的 F1–F4 修复没有重跑 1.3 GB 的真实装配（磁盘只剩 1.1 GB），
  真实入口的结论来自修复前的同一份装配树。
- **`node_modules` 需求来自静态阅读 + 真实树解析**：判定它必需的依据是
  `runtime-paths.js` 的 `dshBin()` 走 `require.resolve('@deepseek-ai/dsh/lib/bin.js')`、
  `boot-server` 拿它 spawn，以及在真实运行时上 `createRequire(...)` 确实解析成功；
  **没有**实际删掉 `node_modules` 再启动一次来观察首启失败——那需要一份可写的真实装配树，
  磁盘不允许。fixture 覆盖的是「装配脚本在当前布局下拒绝/放行」这一半。
- **fixture 与真实启动证据严格分开**：40 例里只有 2 例触及真实入口（既有的「真实入口的
  前提」与本节说明的那例），其余用替身启动器；替身启动器只验证「树可执行、可搬移、参数
  转发」，不验证 dsh 内核能跑起来。真实入口的运行证据在 §4 单列。
- 本任务未联网、未安装依赖、未推送、未清理任何用户数据。