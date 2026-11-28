# t164 — Qt 原生 Windows 安装配方纳入版本管理

## 1. 结论

t140 留在构建机临时目录的 NSIS 安装/启动流程，已转成仓内可复现的四文件配方：
`dsh-desktop/installer/windows/{installer.nsi,launcher.nsi,build.mjs,README.md}`。
配方不从脚本里读任何默认路径，全部字段由**已验证 staging 的 `stage-manifest.json`** 派生；
`build.mjs` 只接受 `kind=windows-native-stage` / `platform=windows-x64` 的载荷目录，
缺件、身份不符、覆盖已有输出、输出落在载荷内一律拒绝。

验证方式：先在**没有配方文件**的小夹具树里跑同一份测试（20/20 全红，红相即「配方缺失」的证明），
再在真实工作树以 uid 65534 非特权调用真实 `makensis` 3.11 编译、用 `7z` 25.01 归档检查（20/20 全绿）。

**未证明**：真实 Windows 上的安装、卸载、快捷方式首窗（见 §8）。Linux 上只做了交叉编译与静态检查。

## 2. 基线与环境

| 项 | 值 |
| --- | --- |
| 工作树 | `/data/qt-phase3/eac/wt/t141-lock`（EAC 隔离工作树，分支 `phase3/t141-lock`） |
| 基线提交 | `b309a7231068ef57fb0ba560f6fe53986a7a6e40`（t161「拒绝启动闭包不全的 Windows 载荷」，已由 t163 独立复核 pass） |
| 本报告与实现 | 提交于上述基线之上（报告写在提交前，故不自引 SHA；`git log` 该提交父提交即 `b309a72`） |
| Node | v26.13.1 |
| makensis | `/usr/bin/makensis`，v3.11-1，`/usr/share/nsis/{Include,Stubs,Contrib}` 齐全（含 `SimpChinese.nlf/.nsh`、MUI2、LogicLib、x64、WinVer、StrFunc、FileFunc） |
| 归档检查 | `7z` 25.01（`7z l -slt` 列表 + `7z x -y -o<dir> <setup> <member>` 解出） |
| 载荷来源 | `dsh-desktop/scripts/stage-windows-native.mjs`（t161 后版本）产出的目录 |
| 非特权执行 | `setpriv --reuid=65534 --regid=65534 --clear-groups`（nobody） |
| 资源约束 | `flock -w 900 /data/qt-phase3/logs/verify.lock` + `systemd-run --scope -p CPUQuota=200% -p MemoryMax=4G` |
| 夹具 | 全部 KB 级，`/dev/shm`（tmpfs），单文件最大 2 KB；无全量载荷、无真实 200 MB Setup |

## 3. 交付内容与 staging 接口的对应关系

| 文件 | 角色 | 行数 / 字节 |
| --- | --- | --- |
| `dsh-desktop/installer/windows/installer.nsi` | 主安装器（MUI2 五页、x64/Win10 检查、vc_redist、快捷方式、所有权记录驱动卸载） | 251 / 11957 |
| `dsh-desktop/installer/windows/launcher.nsi` | `EAC-Qt.exe` 桩：设 Qt 三变量 → `nsExec` 调 `node` + `desktop-launch.js --node` | 80 / 3553 |
| `dsh-desktop/installer/windows/build.mjs` | 跨平台驱动：读/校验 manifest → 派生 defines → 生成所有权记录 → 调 makensis | 464 / 19002 |
| `dsh-desktop/installer/windows/README.md` | 配方说明（CLI、字段映射、拒绝条件、卸载策略、能力边界） | 110 / 6085 |
| `dsh-desktop/tests/windows-native-installer.test.mjs` | 20 例（静态 + 真 makensis + 归档检查 + 拒绝矩阵） | 555 / — |

`stage-manifest.json` → 安装器 define 的映射（`build.mjs` 的 `definesFor`）：

| manifest 字段 | define | 用途 |
| --- | --- | --- |
| （`--payload` 参数，校验后使用） | `EAC_PAYLOAD` | `File /r` 的根 |
| `--out` | `EAC_OUTFILE` | `OutFile` |
| `dsh-desktop/package.json` 的 `version`（或 `--version`） | `EAC_APP_VERSION` | 显示与注册表 |
| `installerStub`（`fixedInputs[role=launcher].dest`，如 `EAC-Qt.exe`） | `EAC_STUB` | **桌面/开始菜单快捷方式目标** |
| `stubNode` | `EAC_STUB_NODE` | 桩内 `node/node.exe` |
| `launcher` | `EAC_ENTRY_JS` | 桩内 `dsh-desktop/scripts/desktop-launch.js` |
| `qt.cache` | `EAC_QT_CACHE` | `QT_PLUGIN_PATH` / `QML_IMPORT_PATH` / `QML2_IMPORT_PATH` |
| `fixedInputs[role=license].dest`（回退：`licenses/` 首个 `.txt/.md/.rtf`） | `EAC_LICENSE_FILE` | 许可页 |
| `<work>/.eac-qt-owned.txt` | `EAC_FILES_MANIFEST` | 随包所有权记录 |
| 默认 `com.deepseek.dsh.desktop`（`--app-id` 可改） | `EAC_APP_ID` | 注册表身份，安装与卸载共用 |

九个必填 define 在 `installer.nsi` 里全部 `!ifndef ... !error`；脚本内**没有任何**默认载荷路径
（防止误用构建机目录），也没有旧测试身份 `EACQtTest`（测试第 251 行断言其不存在）。

## 4. 验收一：按实际 staging 接口消费载荷

- **快捷方式目标**取 manifest 的 `installerStub`（真实固定 launcher exe），不是 `desktop-launch.js`：
  `build.mjs` 在 `installerStub` 不以 `.exe` 结尾时直接拒绝，报错文案点名 launcher JS；
  测试另断言 `CreateShortCut` 的 target 恰为 `$INSTDIR\${EAC_STUB}` 且不含 `.js`。
- **工作目录**：NSIS 的快捷方式工作目录取自 `$OUTDIR`，故三处 `CreateShortCut` 前都 `SetOutPath "$INSTDIR"`
  （installer.nsi:190-194）；测试断言桌面快捷方式之前最后一次 `SetOutPath` 就是 `"$INSTDIR"`。
- **带空格路径**：默认 `InstallDir "$PROGRAMFILES64\EAC Qt"`（本身含空格），测试断言默认安装路径含空格；
  另有专门用例让**载荷根目录与输出路径同时带空格**跑真实 makensis，仍成功。
- **携带 Node 与 desktop-launch 参数**：桩的 `nsExec::Exec` 形如
  `'"$EXEDIR\${EAC_STUB_NODE}" "$EXEDIR\${EAC_ENTRY_JS}" --node "$EXEDIR\${EAC_STUB_NODE}"'`，
  与既有验证流程（`desktop-launch.ts` 的 `--node`）一致；测试逐段断言三处引号形态与 `--node`。
  本轮**不**透传 `--web`（见 §8）。
- **卸载只处理自有内容**：安装时把即将落地的每个文件/目录写进 `.eac-qt-owned.txt`（`F <rel>` / `D <rel>`，
  目录按深度倒序）。卸载时先校验注册表 `InstallDir` 与 `$INSTDIR` 一致、再按记录逐项 `Delete` / `RMDir`（非 `/r`），
  最后只 `RMDir "$INSTDIR"`（空目录才成功）。记录缺失或目录不符时走保护分支：只删自己的快捷方式并提示，
  **绝不 `RMDir /r`**；脚本里不出现 `$PROFILE` / `$APPDATA` / `$LOCALAPPDATA` / `$DOCUMENTS` 的删除操作，
  完成页与卸载提示都声明保留 `%USERPROFILE%\.dsh` 用户数据。测试对以上四点逐条断言。

## 5. 验收二：红相 → 真 makensis + 归档检查

**红相（配方缺失的证明）**：把**最终版**测试文件复制到空树 `/dev/shm/t164-red/tests/`（树内 `*.nsi`、`build.mjs` 计数 0）：

```
flock -w 900 /data/qt-phase3/logs/verify.lock systemd-run --scope -q \
  -p CPUQuota=200% -p MemoryMax=4G setpriv --reuid=65534 --regid=65534 --clear-groups \
  env HOME=/dev/shm/t164-tmp TMPDIR=/dev/shm/t164-tmp \
  node --test tests/windows-native-installer.test.mjs
→ tests 20 / pass 0 / fail 20 / skipped 0, exit 1
```

失败原因 9 处为 `installer/windows/installer.nsi is missing` 一类（四个配方文件缺失），其余为 `build.mjs` 不存在导致的 spawn 失败。日志 `/dev/shm/t164-tmp/red-final.log`。

**绿相（真实工具链）**：

```
flock -w 900 /data/qt-phase3/logs/verify.lock systemd-run --scope -q \
  -p CPUQuota=200% -p MemoryMax=4G setpriv --reuid=65534 --regid=65534 --clear-groups \
  env HOME=/dev/shm/t164-tmp TMPDIR=/dev/shm/t164-tmp \
  node --test dsh-desktop/tests/windows-native-installer.test.mjs
→ tests 20 / pass 20 / fail 0 / cancelled 0 / skipped 0, exit 0   (日志 /dev/shm/t164-tmp/green-final.log)
```

真 makensis 用例实际做的事：用 KB 级载荷（`EAC-Qt.exe` 桩、`node/node.exe` 与
`dsh-desktop/vendor/node/node.exe` 同字节两份、`vc_redist.x64.exe`、中文名许可、`desktop-launch.js`、
`package.json` 6.1.0、Qt 三工件、无扩展名文件、`dir with space/with space.txt`、`stage-manifest.json`）
编译出 Setup.exe，然后：

- `7z l -slt` 列出的成员与载荷逐文件同路径同大小（含空格名、无扩展名、中文名）；
- 抽出 4 个代表文件做 sha256，与源文件逐字节一致；
- 所有权记录 `.eac-qt-owned.txt` 确实随包且内容与载荷相符（13 个 `F` 行 = 12 个载荷文件 + `stage-manifest.json`）；
- `--stub-only` 产出单文件 `EAC-Qt.exe` 桩。

**缺件拒绝矩阵**（全部 exit 1，含点名文案）：manifest 承诺的文件缺失、目录不是 staging 树（无 `stage-manifest.json`）、
`kind`/`platform` 不符、`installerStub` 是 `.js`、输出已存在、输出落在载荷内；用法错误 exit 2，`--help` exit 0。

## 6. 实测事实（本次新确认，非推断）

1. `7z l -slt` **不列出** `Uninstall.exe`：NSIS 在安装时生成卸载器，归档成员只有载荷文件与
   `$pluginsdir/{modern-wizard.bmp,nsdialogs.dll,system.dll,nsexec.dll}`。故「卸载器存在」改为静态断言
   `WriteUninstaller "$INSTDIR\Uninstall.exe"`，测试内已注明原因。
2. `makensis` **不会**自建 `OutFile` 的父目录（`Can't open output file`），`build.mjs` 显式 `mkdir -p`。
3. `StrFunc.nsh` 的声明形态：`${Using:StrFunc} StrTrimNewLines` + `${Using:StrFunc} UnStrTrimNewLines`，
   卸载段调用为 `${UnStrTrimNewLines} $1 $1`（小写 `un.` 前缀的写法无效，实测 `Invalid command`）。
4. `CreateShortCut` 正则捕获的 target 不含引号，静态断言须按 `$INSTDIR\${EAC_STUB}` 比较。

## 7. 验收三：记录、命令、资源与修改路径

**修改路径（全部为新增文件）**：

- `dsh-desktop/installer/windows/installer.nsi`
- `dsh-desktop/installer/windows/launcher.nsi`
- `dsh-desktop/installer/windows/build.mjs`
- `dsh-desktop/installer/windows/README.md`
- `dsh-desktop/tests/windows-native-installer.test.mjs`
- `reports/windows-native-installer.md`

**命令与结果**：

| 命令 | 结果 |
| --- | --- |
| `node --test dsh-desktop/tests/windows-native-installer.test.mjs`（非特权 + flock + CPU200%/4G） | exit 0，20/20 pass |
| 同上，在无配方文件的空树里跑最终版测试 | exit 1，0/20 pass（红相） |
| `git diff --check` | exit 0 |

**纪律**：未推送、未签名、未写任何发布目录、未复制两个独立仓源码；未改动 t140/t75 已交付的 Setup.exe；
未动 `scripts/verify-staged-runtime.mjs`、CI、`tauri.conf.json`；`git status` 只多出本任务的未跟踪文件
（`node_modules/` 与 t163 复审证据保持未跟踪，未被 add）。

## 8. 边界（本轮未证明 / 有意不做）

- **未在真实 Windows 上运行**：安装、卸载、桌面快捷方式、首窗、`vc_redist` 返回码分支、超长路径策略均未实测；
  本轮只有 Linux 交叉编译 + NSIS 静态检查 + 归档检查。makensis 交叉编译能证明脚本可编译、载荷可入包，
  不能证明 Windows 行为。
- **未用真实 staging 载荷**（真实 `stage-windows-native.mjs` 输出约数百 MB）：本轮只用 KB 级等价夹具，
  接口字段取自真实脚本的 `writeManifest`/`selfCheck`。真实载荷的联调留给 t158 F3 的 CI 步骤。
- **未接 CI**：替换 Windows `tauri build` 分支的 CI 步骤（t158 F4）不在本任务 inScope；
  `verify-staged-runtime.mjs` 的 `--profile=qt-native`（t158 F3）同样未做，故现有 verify 脚本仍会把 Qt 载荷判 FAIL。
- **不透传 `--web`**：桩沿用既有验证流程的参数集（`--node`），保持与 `desktop-launch.ts` 已验证路径一致。
- **未签名**：无 Authenticode、无时间戳（与 t75/t140 一致）。
- **未跑全仓 `npm test`**：工作树无 `node_modules`（基线同样缺）与 `tsc` 产物，只跑本任务的 `.mjs` 用例。
- **macOS 缺口**：本配方只覆盖 `windows-x64`；`stage-manifest` 中 `macos-arm64` 仍为 unavailable。

## 9. 遗留发现（low，非阻塞）

1. 所有权记录是纯文本，用户可手改；卸载按记录执行，故记录被删只会导致「少删」（留下文件），不会误删——
   这是有意的失败安全方向，但值得在后续加固（例如记录文件加校验和）。
2. 卸载器自身不在归档成员中（见 §6.1），因此「Setup 里确实带卸载器」只能靠脚本断言，
   要真正验证需在 Windows 上安装后检查 `$INSTDIR\Uninstall.exe`。
3. 载荷内若含大小写仅异名的文件，Windows 上会互相覆盖；`stage-windows-native.mjs` 已在装配侧审计大小写冲突，
   安装器侧不重复检查（职责边界，记录在案）。
