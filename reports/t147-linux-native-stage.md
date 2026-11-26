# Linux x64 原生目录装配入口（t147）

在 EAC 自有代码里新增一个 Linux x64 离线装配入口，把「已构建的 EAC 运行时」和「锁定
的 Qt 产物」拼成一份可搬移目录，并让该目录里的 `dsh-desktop/scripts/desktop-launch.js`
成为默认启动入口。不引入独立仓库源码，不构建 Tauri/Rust，不联网取件。

- 基线：`4b28134`（`dsh-desktop/scripts/`、`dsh-desktop/tests/`、`reports/` 以内改动）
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
2. 校验目的地：不存在、或存在但为空目录；是符号链接一律拒绝；非空一律拒绝，不覆盖。
3. 全部写入 `<dest>/.staging`，最后逐项 `rename` 进 `<dest>`；任一步失败就删掉
   `.staging` 并清空 `<dest>`，**不留下看起来能用的半成品**。
4. 复制 Qt 取件脚本与**实际使用的**版本锁进 `dsh-desktop/scripts/`。
5. 调 `fetch-qt.mjs` 取 Qt 锁定产物到 `<dest>/dsh-desktop/vendor/qt`（离线，只读源目录）。
6. 自检（启动器、锁、取件脚本、`vendor/{node,npm,pnpm}`、Qt 缓存、`vendor/node/node` 可执行位）。
7. 写 `stage-manifest.json`（生成时间、平台、运行时根、所用锁、入口命令）。

Qt 取件复用既有 `fetch-qt.mjs`，因此大小、SHA-256、容器魔数、符号链接、路径逃逸这些
校验与 CI/开发态完全一致，装配脚本不重复实现一套。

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
| `node --test dsh-desktop/tests/linux-native-stage.test.mjs` | exit 0，22/22 pass，0 fail / 0 skipped |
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

## 5. 测试覆盖

`dsh-desktop/tests/linux-native-stage.test.mjs`，22 例：

- 用法：缺参数、未知参数、缺 `--source`、`--help`（4 例）
- 拒绝：运行时不全、无编译启动器、缺编译根模块、目的地非空、目的地是符号链接、缺锁
  （6 例）
- 红：Qt 产物损坏、Qt 产物缺失（2 例）
- 绿：完整装配（含逐字节比对 Qt 产物、manifest 字段）、启动器可执行且转发参数、含空格
  目录 + 重命名后仍可运行、`--skip-qt`、`--dry-run`、发布实际使用的锁（6 例）
- 结构：空目录可接受、fixture 的根模块清单与脚本一致（防漂移）、真实入口的前提（4 例）

测试装置用一个小替身启动器来证明「树可执行、可搬移、参数转发」三件事；真实默认入口的
验收在 §4 单列，两者在文件头注释与用例标题里明确区分，不混为一谈。

fixture 的根模块清单与脚本里的 `ROOT_FILES` 由一条用例逐项比对，避免两处漂移导致
「fixture 绿、真实装配却拒绝合格运行时」。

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
- 本任务未联网、未安装依赖、未推送、未清理任何用户数据。