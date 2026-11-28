# Windows 原生候选构建入口（t174）

结论先行：新增的 `dsh-desktop/scripts/build-windows-candidate.mjs` 让已审查的 Windows 安装配方
（`installer/windows/`）能从**声明并可校验**的生产输入生成独立候选：一份 JSON 计划声明源码提交、
运行时树、固定输入锁、Qt 工件源与 windeployqt 目录；入口逐项校验锁定的字节，装配载荷、调用
makensis、算出 Setup 哈希，并把「计划 → 锁 → Qt 工件 → 固定输入 → Qt 运行库 → 载荷树 → Setup」
整条链条写进一份记录，`--check` 可随时复核。它不发布、不写仓库内、不覆盖既有安装包、不跨仓复制源码。

本机（Linux）能证明：校验链、拒绝矩阵、真实 makensis 交叉编译、记录与哈希复核。
本机**不能**证明：Windows 上的 `makensis.exe`、安装、快捷方式、首窗、卸载 —— 本机既无 Windows 也无 wine。

## 1. 基线与环境

| 项 | 值 |
| --- | --- |
| 工作树 | `/data/qt-phase3/eac/wt/t141-lock`（分支 `phase3/t141-lock`） |
| 基线提交 | `de8ed9b`（父 `5bf46b6`） |
| Node | v26.13.1 |
| makensis | `/usr/bin/makensis`（`v3.11-1`，Linux 交叉编译） |
| 7z | 25.01（归档成员核对） |
| 运行身份 | uid 65534（`setpriv --reuid=65534 --regid=65534 --clear-groups`） |
| 共享锁 | `flock -w 900 /data/qt-phase3/logs/verify.lock` |
| 资源上限 | `systemd-run --scope -p CPUQuota=200% -p MemoryMax=4G`；实测 `cpu.max = 200000 100000`、`memory.max = 4294967296`（cgroup `/system.slice/run-p360500-i360800.scope`） |
| 磁盘 | `/data` 可用 1.2G、`/dev/shm` 可用 1.6G（夹具均为 KB 级，未展开任何大包） |

## 2. 交付物与用法

新增两个文件，无产品代码改动、无 CI 改动：

- `dsh-desktop/scripts/build-windows-candidate.mjs` —— 候选构建入口（Node，纯标准库）。
- `dsh-desktop/tests/windows-native-candidate.test.mjs` —— 28 个用例（含真实 makensis 端到端）。

```
node dsh-desktop/scripts/build-windows-candidate.mjs --plan plan.json [--makensis PATH] [--dry-run]
node dsh-desktop/scripts/build-windows-candidate.mjs --check <out>/<file>.candidate.json
```

计划（`kind: "windows-native-candidate-plan"`，`platform: "windows-x64"`）字段：
`schemaVersion`、`kind`、`platform`、`source{commit,repository?}`、`runtimeRoot`（已装配的运行时树，
绝对路径）、`fixedInputs`（固定输入锁 JSON）、`qtSources[]`（Qt 工件源目录，按
`<artifactName>/<stagedPath>` 布局）、`qtRuntime`（windeployqt 部署目录）、`qtLock`（可选，默认取
`runtimeRoot/dsh-desktop/scripts/qt-artifacts.lock.json`）、`version`（可选，默认取载荷
`dsh-desktop/package.json`）、`outDir`、`outFile`（必须 `EAC-Qt-Windows-x64-Setup.exe` 这类 `.exe`）、
`work`（暂存目录，可选）。

记录（`<outDir>/<outFile 去扩展名>.candidate.json`）含：`plan{file,path,sha256}`、`lock{file,path,sha256,
provenance}`、`fixedInputs[]`、`qtArtifacts[]`、`qtArtifactsAbsent[]`、`stagedTree{root,files,bytes,digest,
excluded}`、`stageManifest{file,sha256,generatedAt}`、`setup{file,path,size,sha256}`、`tools{node,platform,
makensis,makensisVersion}`、`steps[]`（12 步：`plan`、`publish-guard`、`lock`、`qt-artifacts`、
`fixed-inputs`、`qt-runtime`、`makensis`、`stage`、`staged-tree`、`stage-manifest`、`installer`、
`setup-hash`）。

## 3. 验收一：按现有工作流校验锁定输入与最终哈希，缺件明确失败

- **锁定输入**：锁文件本身按 sha256 记录；`provenance` 必填 `appCommit`/`addonCommit`/`pluginAppCommit`；
  `platforms["windows-x64"].status` 必须是 `verified`（`unavailable` 直接拒，文案带上锁里给出的原因）；
  每个 Qt 工件按 `<artifactName>/<stagedPath>` 在 `qtSources` 中定位，size 与 sha256 双重比对；固定输入锁
  的每一条 `{role,source,dest,size,sha256}` 同样双重比对，`dest` 必须是相对载荷根的路径。
- **最终哈希**：装配后的整棵载荷树按「排序相对路径 + 大小 + 文件 sha256」算 `stagedTree.digest`，Setup
  再算一次 `setup.sha256`，两者与计划、锁的哈希一起写进记录。`--check` 重算并比对，输出
  `{ok, record, setup, stagedTree, lock}`。
- **缺件明确失败**：运行时树缺启动闭包模块 → `--runtime-root is missing required compiled modules: …`；
  Qt 运行库目录缺或清单不符 → `qt runtime directory is missing …`；Qt 工件缺失/大小/哈希不符 → 点名工件 id
  与期望值；固定输入被换 → `fixed input node has sha256 …`；makensis 缺失 → 明确文案。以上全部在调用
  makensis **之前**失败，且不留输出文件。
- **无发布、无跨仓复制**：`outDir`/`work` 落在仓库内即拒（`refusing to write the candidate inside the
  repository`），Qt 源落在仓库内即拒（`refusing Qt sources inside the repository`），已存在的安装包拒绝覆盖
  （`refusing to overwrite an existing installer`）；源码静态断言证明没有 `http`/`fetch(`/`shell: true`/
  `execSync`/`cpSync|copyTree|git clone`/`flock|systemd-run`，所有子进程都用 `process.execPath` 或显式
  makensis 路径（即：不联网、不复制另一个仓库、不自己加锁或改资源限制）。

载荷装配复用 `dsh-desktop/scripts/stage-windows-native.mjs`（原样调用，不改其 schema），安装器复用
`installer/windows/{installer.nsi,launcher.nsi}` 与 `build.mjs`（原样调用）。

## 4. 验收二：本地可执行验证、未运行的 Windows 步骤、复用现有完整载荷的可行性

**本地实际执行（uid 65534 + 共享 flock + CPU200%/4G）**

- 套件：`node --test dsh-desktop/tests/windows-native-candidate.test.mjs` → **tests 28 / pass 28 / fail 0 /
  skipped 0，exit 0**（日志 `/dev/shm/t174-tmp/green2.log`）。
- 端到端证据构建（KB 级夹具载荷，真实 makensis）：`Setup` **188 990 B**，`sha256
  1fdfc9f5912536a0842d2cf29668a159451ae7dd2e43da8e84ac0b25d8a64e36`；`stagedTree` 97 个文件 / 40 129 B /
  `sha256:7146ddd3fdbb8d8cea97f37909911c5c1168fe4167c9baea7ecc243d342a6f5a`（不含 `stage-manifest.json`，
  该文件带 `generatedAt` 时间戳，单独以 `stageManifest.sha256` 记录）；记录 12 步全 `ok`（日志
  `/dev/shm/t174-tmp/evi-build.log`）。
- `--check`：未改动 → `ok: true`；追加一个字节 → exit 1，`setup sha256 f3bc8997… does not match the
  recorded 1fdfc9f5…`；恢复后 → `ok: true`。

**未运行的 Windows 步骤（本机无法执行）**

1. Windows 上的 `makensis.exe`（本机是 Linux 版 makensis 交叉编译，产物未在 Windows 上安装过）。
2. 安装流程：Program Files 写入、`vc_redist.x64.exe` 返回码分支、注册表项、开始菜单与桌面快捷方式。
3. 首窗：双击 `EAC Qt.lnk` → `EAC-Qt.exe` → `node.exe` → `desktop-launch.js --node` 的实际可见窗口。
4. 卸载：两遍式记录校验、junction 跳过、用户数据哨兵（`~/.dsh`、自定义 `DSH_HOME`、
   `%APPDATA%\Deepseek Harness EAC`）前后比对。

**复用现有完整载荷的可行性：不可行（本机实测）**

- 本机没有任何已装配的载荷目录：`find /data/qt-phase3/tmp -maxdepth 4 -name stage-manifest.json` → 0；
  t139 期的载荷已不在，t140 只剩 `out/EAC-Qt-Windows-x64-test-1991826-Setup.exe`（旧安装包，合同禁止当
  候选）。
- 运行时树无法就地装配：`dsh-desktop/lib` 只有 51 个 `.ts`（仅 2 个 `.js`）、`dsh-desktop/scripts/
  desktop-launch.js` 缺失、`dsh-desktop/vendor` 不存在、`dsh-desktop/node_modules` 缺失、
  `command -v windeployqt` 无输出。
- 唯一存在的 Qt 字节是 t66 期缓存 `/data/qt-phase3/tmp/t66/cache/windows-x64/{app,addon,plugin,archive}`，
  本入口实测**拒收**它，两种情形都给了精确文案：
  - 按缓存原样当 `qtSources`：`qt artifact windows-x64-app is missing: no Qt source holds
    dsh-qt-app-Windows-X64/dsh-qt-app.exe`（缓存是 `fetch-qt` 的 `<kind>/<file>` 布局，不是工件的
    `<artifactName>/<stagedPath>` 布局）。
  - 把缓存重排成工件布局再试：`qt artifact windows-x64-app has size 363520, expected 418816
    (/dev/shm/t174-real/qt-stage/dsh-qt-app-Windows-X64/dsh-qt-app.exe)` —— 该缓存是**另一批**字节，与当前
    锁不同批，因此不可无校验复用。
- 结论：要产出真实候选，需要 Windows 构建机（或等价环境）提供 `windeployqt`、真实 `node.exe`、
  `vc_redist.x64.exe`、许可文件、以及编译后的 `dsh-desktop/lib` 与 `vendor/{npm,pnpm}`；这些缺件由入口
  在装配前逐个点名。

## 5. 红绿

| 阶段 | 命令 | 结果 |
| --- | --- | --- |
| 红（入口尚不存在） | 同下（`--test` 套件） | tests 28 / pass 0 / fail 28，exit 1；全部 `Cannot find module …/build-windows-candidate.mjs`（`/dev/shm/t174-tmp/red.log`） |
| 绿（uid 65534 + flock + CPU200%/4G） | `node --test dsh-desktop/tests/windows-native-candidate.test.mjs` | tests 28 / pass 28 / fail 0 / skipped 0，exit 0（`/dev/shm/t174-tmp/green2.log`） |
| 工作树检查 | `git diff --check` | exit 0 |

红相不是「测试崩了」：28 个用例里有 24 个在入口缺失时同样会以 `Cannot find module` 失败，而恢复入口后
它们逐个转绿，说明用例确实在考入口行为。

## 6. 资源与平台边界

- 全部重型命令都在 `flock -w 900 /data/qt-phase3/logs/verify.lock` + `systemd-run --scope -p
  CPUQuota=200% -p MemoryMax=4G` 下、以 uid 65534 运行；实测 `cpu.max = 200000 100000`、
  `memory.max = 4294967296`。
- 夹具为 KB 级 tmpfs 载荷（97 个文件 / 40 KB），未展开 t75/t140 的大包，未触碰旧输出目录。
- 未推送、未签名、未写发布目录、未改 CI、未复制另一个仓库的源码、未使用真实用户配置。
- 未证明：Windows 上的任何执行（见 §4）；Linux makensis 交叉编译产物在 Windows 上安装/首窗/卸载的
  行为；真实大载荷（数百 MB）下的耗时与磁盘占用；macOS 平台（锁内 `macos-arm64` 仍为 `unavailable`）。

## 7. 已知取舍与遗留

1. `stage-manifest.json` 带 `generatedAt`，故不纳入 `stagedTree.digest`，改为单独记录其 sha256 与时间戳。
   两次运行同一输入时 `digest` 相同（有用例守住），但 `stageManifest.sha256` 会变 —— 这是装配器的既有
   行为，本入口不改生产者。
2. 锁里 windows-x64 还钉了 `archive` 工件（zip/exe 安装包），Windows 载荷并不消费它，故按「存在则校验、
   缺失则记入 `qtArtifactsAbsent`」处理，避免为一个不随包的文件阻断构建；这一点在记录里显式可见，不做
   静默假设。
3. 入口只做构建与复核，不负责下载：Qt 工件与固定输入都必须先由既有流程（`fetch-qt.mjs`、CI 输入锁）
   准备到本地，入口只按锁校验字节。
