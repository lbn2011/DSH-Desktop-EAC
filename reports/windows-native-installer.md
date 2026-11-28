# Qt 原生 Windows 安装配方（第二轮：按 t165 五项发现修复）

本轮对象：t165 对 `a6ed458` 的独立复审（verdict `needs_revision`，5 项发现）所指向的安装配方。
目标仍是把 t140 的临时 NSIS 安装/启动流程变成可从已验证 staging 离线构建的小型可复现配方，
区别是本轮按**生产者真实 schema** 消费载荷，并把卸载路径的信任边界收紧。

## 1. 结论

| t165 发现 | 本轮修法 | 证据 |
| --- | --- | --- |
| T165-F1 blocker：`build.mjs` 把 `qt.app`（数组）当非空字符串，真实 staging 输出直接被拒 | `deriveQt()` 按真实 schema 读取：`qt.app` 必须是非空数组并逐项解析，`qt.addon`/`qt.plugin` 是单个包名；测试夹具不再手写 manifest，而是**跑真实 `stage-windows-native.mjs` 产出载荷**再交给 builder | 真实装配输出 dry-run exit 0；旧版同输入 exit 1 `qt.app is missing`（红相 21 条失败之一） |
| T165-F2 high：只查字段非空与目录存在，不逐项解析 | 每个 `qt.app[i]`、`qt.addon`、`qt.plugin` 都要求解析到**常规文件**（`lstat` + `isFile()`）；app 列表须含 `.exe`、`.dll`、`qt.conf`；addon 必须是 `.node`、plugin 必须是 `.tgz`；全部在 `makensis` 之前拒绝 | 缺件矩阵 15 例，每例断言 exit 1 + 点名文案 + makensis 未被调用 + 无输出文件 |
| T165-F3 high：`StrCpy $3 $1 -1 2` 连最后一个字符一起吃（`EAC-Qt.exe` → `EAC-Qt.ex`） | 改为显式长度：`StrLen $4 $1` + `IntOp $4 $4 - 2` + `StrCpy $3 $1 $4 2`；全文不得出现负 maxlen | 静态断言 + 记录侧回归（`a.txt`/`ab.txt`/`noext`/中文空格名逐字完整，`a.tx`/`noex` 不得出现） |
| T165-F4 high：记录里的相对路径直接进 `Delete`/`RMDir`，无逐项校验、无 reparse 防护 | 卸载改成两遍：**pass 1 只校验不删**（行格式、`# end` 结束标记、非空、路径约束在安装根内、拒绝绝对路径/`..`/通配符/盘符冒号/POSIX 分隔符/非法字符/尾空格尾点/超 240 字符），任何一条不合格即整体拒绝并保留记录与注册表；**pass 2 才删**，删目录前用 `GetFileAttributes` 判 `FILE_ATTRIBUTE_REPARSE_POINT (0x400)` 跳过，删除失败计数并保留元数据 | 静态断言两遍顺序、六类拒绝原因、`# end`、`0x400`、`未删除任何文件`/`安装记录与注册表项均已保留`、无 `RMDir /r` |
| T165-F5 medium：记录 UTF-8 写、`FileRead` 按 ANSI 页读 | 记录统一为 **UTF-16LE + BOM + CRLF + 反斜杠分隔 + `# end` 结尾**，卸载侧用 `FileReadUTF16LE` 且 `FileSeek $9 2 SET` 跳 BOM | 记录字节级断言（BOM、CRLF、末行 `# end`）；归档内 `.eac-qt-owned.txt` 与生成物逐字节相同；中文空格路径在记录里逐字完整 |

另修正上一版报告与 README 中的两处**不实表述**（见 §9）。

未证明：本机无 Windows、无 wine，安装器与卸载器**从未被执行**；所有关于卸载行为的结论都是
`installer.nsi` 与写记录那部分 JS 的静态读法，不是运行结果。

## 2. 基线与环境

| 项 | 值 |
| --- | --- |
| 工作树 | `/data/qt-phase3/eac/wt/t141-lock`（分支 `phase3/t141-lock`） |
| 基线提交 | `a6ed458`（t164 配方首版，父 `b309a72`） |
| 本轮提交 | 见 `git log -1`；提交信息 `fix(installer): read the assembler's Qt schema and make the uninstaller verify its record`（报告不写自身 SHA：写进去会改变该 SHA） |
| Node | v26.13.1 |
| makensis | `/usr/bin/makensis` NSIS 3.11（`/usr/share/nsis/{Include,Stubs,Contrib}` 齐全） |
| 归档工具 | `7z` 25.01（对 NSIS 安装包可 `l -slt` 列表、可 `x` 解出成员） |
| 资源约束 | `flock -w 900 /data/qt-phase3/logs/verify.lock` + `systemd-run --scope -p CPUQuota=200% -p MemoryMax=4G`，全部命令以 uid 65534（nobody）非特权执行 |
| 夹具 | KB 级：载荷 102 文件 / 432 KB，`TMPDIR=/dev/shm/t166-tmp` |

## 3. 修改路径

```
dsh-desktop/installer/windows/build.mjs
dsh-desktop/installer/windows/installer.nsi
dsh-desktop/installer/windows/README.md
dsh-desktop/tests/windows-native-installer.test.mjs
reports/windows-native-installer.md
```

未新增/删除文件；未改 `stage-windows-native.mjs`（生产者 schema 不动）、未改 CI、未推送。

## 4. 与生产者的接口（按真实 schema，不迁就夹具）

`dsh-desktop/scripts/stage-windows-native.mjs` 的 `checkQtTree()`/`writeManifest()` 写出：

```json
"qt": { "platform": "windows-x64",
        "cache": "dsh-desktop/vendor/qt/windows-x64",
        "app":    ["Qt6Core.dll", "dsh-qt-app.exe", "qt.conf", "plugins/platforms/qwindows.dll", "qml/…"],
        "addon":  "qt-bridge.node",
        "plugin": "deepseek-ai-dsh-qt-app-0.1.0.tgz" }
```

- `app` 是**数组**（相对 `qt.cache/app` 的已部署文件），`addon`/`plugin` 是**单个包名**（相对
  `qt.cache/addon`、`qt.cache/plugin`）。三个形状各按各的读，不做统一化。
- 测试的 `stagedPayload()` 直接跑真实装配脚本得到这份 manifest，`build.mjs` 拿到的是原样文件：
  没有一份手写的 manifest 参与通过路径。
- 拒绝条件（全部 exit 1，且都在 `makensis` 之前）：manifest 不是 `windows-native-stage` /
  不是 `windows-x64`；`qt` 缺失；`qt.app` 不是非空数组；任一 app 文件、addon、plugin 缺失或
  不是常规文件；app 列表无 `.exe`、无 `.dll`、无 `qt.conf`；`qt.addon` 不是 `.node`；
  `qt.plugin` 不是 `.tgz`；`installerStub` 不是 `.exe`（错误文案点名 launcher JS）；
  `stubNode`/`bundledNode`/`launcher`/`vcRedist` 缺失；`--out` 已存在或落在载荷内；
  载荷里有非普通文件；用法错误 exit 2。

## 5. 验收一：载荷消费、快捷方式、工作目录、空格路径、参数、卸载边界

- **载荷消费**：见 §4；真实装配输出的 102 个文件全部按原路径入包（§6 归档检查）。
- **快捷方式目标**：`CreateShortCut "$DESKTOP\${EAC_APP_NAME}.lnk" "$INSTDIR\${EAC_STUB}" "" "$INSTDIR\${EAC_STUB}" 0`。
  `${EAC_STUB}` 来自 manifest 的 `installerStub`（真实固定 launcher stub，必须是 `.exe`），
  不是 launcher 的 JS 路径——若 manifest 把 `installerStub` 指向 JS，builder 直接拒绝。
- **工作目录**：`SetOutPath "$INSTDIR"` 在 `CreateShortCut` 之前生效（NSIS 用 `$OUTDIR` 作快捷方式
  工作目录），测试断言了这个先后顺序与第四个参数。
- **带空格路径**：默认 `InstallDir "$PROGRAMFILES64\EAC Qt"` 自带空格；载荷根与输出路径全引号。
  实测把输出写成 `/dev/shm/t166-evi/out/EAC-Qt Setup.exe`（含空格）编译通过。
- **携带 Node 与 desktop-launch 参数**：桩执行
  `"$EXEDIR\node\node.exe" "$EXEDIR\dsh-desktop\scripts\desktop-launch.js" --node "$EXEDIR\node\node.exe"`，
  与既有验证流程（`scripts/desktop-launch.ts`，exit 3 = 载荷不全）一致；缺 node 或 entry 时先
  `SetErrorLevel 3` 退出，不启动任何东西。
- **卸载只处理安装程序拥有的内容**：
  - 记录由 builder 遍历**即将打包的载荷**生成（`F ` 文件 / `D ` 目录，深度倒序），随包发布。
  - pass 1 全量校验（格式、`# end`、路径约束在安装根内、拒绝越界/通配符/非法/截断），失败即不删。
  - pass 2 只按已校验记录删；目录先判 `0x400` 重解析点，命中跳过。
  - 收尾 `RMDir "$INSTDIR"`（无 `/r`），并提示保留 `%USERPROFILE%\.dsh`（或自定义 `DSH_HOME`）与
    `%APPDATA%\Deepseek Harness EAC`；全文无对 `$PROFILE`/`$APPDATA`/`$LOCALAPPDATA`/`$DOCUMENTS`
    的删除指令。
  - 两条保护分支：注册表 `InstallDir` 与 `$INSTDIR` 不符（`eac_foreign_dir`）、记录缺失
    （`eac_no_record`，只删自己的快捷方式）。

## 6. 验收二：先红后绿，真实 makensis + 归档检查

### 6.1 红相（新测试跑在旧配方上）

`git archive a6ed458 dsh-desktop | tar -x -C /dev/shm/t166-old`（不建 worktree、不动 `.git`），
把本轮测试文件拷进去执行：

```
tests 34 / pass 13 / fail 21
```

失败的 21 条正是五项发现的守卫：`accepts the manifest the assembler writes`（F1）、
`refuses the string-shaped qt.app`（F1）、15 个缺件子用例（F2）、
`ownership record keeps every path intact`（F5）、
`strips the record prefix without losing the last character`（F3）、
`uninstaller validates the whole record before it deletes anything` / `never follows a reparse point`
/ `removes only what the installer owns`（F4），以及依赖真实载荷的三条 makensis 用例（被 F1 挡住）。
通过的 13 条是旧版本来就对的静态守卫（define 守卫、无机器路径、快捷方式目标/工作目录、stub 参数、
非装配树拒绝、用法退出码等），说明红相是精确定位而非整体崩溃。

### 6.2 绿相（本轮）

```
flock -w 900 /data/qt-phase3/logs/verify.lock \
  systemd-run --scope -q -p CPUQuota=200% -p MemoryMax=4G \
  setpriv --reuid=65534 --regid=65534 --clear-groups \
  env HOME=/dev/shm/t166-home TMPDIR=/dev/shm/t166-tmp \
  node --test dsh-desktop/tests/windows-native-installer.test.mjs
→ tests 34 / pass 34 / fail 0 / cancelled 0 / skipped 0, exit 0
```

34 项 = 19 个顶层用例 + 15 个缺件子用例。

### 6.3 真实 makensis + 归档检查（用真实装配载荷）

```
node dsh-desktop/installer/windows/build.mjs \
  --payload <stage-windows-native 的 dest> \
  --out "/dev/shm/t166-evi/out/EAC-Qt Setup.exe" --work /dev/shm/t166-evi/work
→ exit 0, installer 188 669 bytes（载荷 102 文件 / 432 KB）
```

`7z l -slt` 实测：`$PLUGINSDIR/{modern-wizard.bmp,nsDialogs.dll,System.dll,nsExec.dll}` + 全部载荷文件
（含 `dsh-desktop/assets/目录 带空格/文件 名.txt`、`licenses/…`、`stage-manifest.json`）+ `.eac-qt-owned.txt`，
**没有意外成员**；每项大小与源文件相同；抽样四件（stub、`node/node.exe`、中文空格路径、addon）`7z x`
取出后与源文件逐字节相同；归档内 `.eac-qt-owned.txt` 与 `<work>` 里的生成物逐字节相同。
`--stub-only` 产出 131 170 bytes，除 `$PLUGINSDIR/*` 外无成员。

所有权记录实测（`iconv -f UTF-16LE`）：BOM 后接 5 行 `#` 注释与 `F EAC-Qt.exe`、
`F dsh-desktop\assets\目录 带空格\文件 名.txt` 等 CRLF 行，反斜杠分隔，末行 `# end`。

## 7. 验收三：命令、资源、边界

- 命令：`node --test dsh-desktop/tests/windows-native-installer.test.mjs`（exit 0，34/34）；
  `git diff --check`（exit 0）。
- 资源：全部重型命令走共享 `flock` + `CPUQuota=200%` + `MemoryMax=4G`，uid 65534；夹具 KB 级，
  `TMPDIR=/dev/shm`。
- 未做：推送、签名、写发布目录、覆盖 t75/t140 已交付 Setup、全量载荷复制、改 CI；
  未改动未跟踪的 `?? node_modules` 与 `reports/t163-*`、`reports/t165-*` 复审证据。

## 8. 本轮新实测事实（此前只是推断）

1. `7z l -slt` **看不到** `Uninstall.exe`：卸载器由 NSIS 在安装时生成。因此「Setup 里带卸载器」
   只能用 `WriteUninstaller` 静态断言，归档检查证明不了。
2. `makensis` 不会自建 `--out` 的父目录（`Can't open output file`），builder 需自己 `mkdir -p`。
3. `StrFunc.nsh` 的 `${StrLoc}` 有 5 个参数（`ResultVar|String|StrToSearchFor|CounterDirection`），
   少给方向参数直接编译失败；`${Using:StrFunc} Name` 一条声明同时提供 `Name` 与 `UnName` 两份宏。
4. `Unicode true` 不影响 `FileRead`：它仍按系统 ANSI 代码页解码，所以记录必须是 `FileReadUTF16LE`
   + UTF-16LE BOM 的配对，UTF-8 记录无法还原中文路径。
5. 本机**无 wine**（`which wine wine64` 无输出），卸载器无法在 Linux 上运行——这是 §1 末尾
   「未证明」的技术原因，不是遗漏。

## 9. 修正上一版报告中的不实表述

- 旧 §9 第 1 条称「记录被手改只会导致少删，不会误删」。**不成立**：记录里的相对路径原先直接
  进 `Delete`/`RMDir`，一条 `..\..\Users\…` 或 `*` 就足以越过安装根；且 `StrCpy -1 2` 的截断会把
  `EAC-Qt.exe` 变成 `EAC-Qt.ex`，既不删自有文件，又可能命中同短名的用户文件。本轮已改为
  删除前全量校验 + 路径约束 + reparse 跳过，这条断言才有依据。
- 旧 §3 表称 app id「默认 `com.deepseek.dsh.desktop`（`--app-id` 可改）」。**不成立**：`build.mjs`
  没有 `--app-id` 选项，`EAC_APP_ID` 由 builder 固定注入，安装器、卸载器与两个注册表键共用这一份
  定义；改身份必须改 `build.mjs`。README 已同步改正。

## 10. 边界（未证明项）

- **未在真实 Windows 上运行**：安装、卸载、快捷方式、首窗、`vc_redist` 返回码分支、超长路径策略、
  重解析点跳过、两遍式卸载的实际行为均未实测；本轮只有 Linux 交叉编译 + NSIS 静态断言 + 归档检查。
- **卸载器读取记录**未在 Windows 上验证：`FileReadUTF16LE` 的正确性由静态读法与字节级记录断言支撑，
  归档解包通过不能替代它。
- **未用真实大载荷**（真实 staging 输出约数百 MB）：接口字段取自真实装配脚本，载荷是 KB 级等价夹具。
- **未接 CI**：替换 Windows `tauri build` 分支的 CI 步骤（t158 F4）与
  `verify-staged-runtime.mjs --profile=qt-native`（t158 F3）不在本任务 inScope，故现有 verify 脚本
  仍会把 Qt 载荷判 FAIL。
- **不透传 `--web`**：桩沿用既有验证流程的参数集（`--node`），与 `desktop-launch.ts` 已验证路径一致。
- **未签名**：无 Authenticode、无时间戳（与 t75/t140 一致）。
- **未跑全仓 `npm test`**：工作树无 `node_modules`（基线同样缺）与 `tsc` 产物，只跑本任务的 `.mjs` 用例。
- **macOS 缺口**：配方只覆盖 `windows-x64`；`stage-manifest` 中 `macos-arm64` 仍为 unavailable。

## 11. 遗留（low，非阻塞）

1. 记录文件没有校验和：截断由 `# end` 兜住，但「内容被整体替换成另一份自洽记录」无法发现；
   可考虑加一行总长度或哈希。
2. 240 字符上限是保守估计，未在 Windows 实机上按 `MAX_PATH` 与长路径策略校准。
3. 载荷内大小写仅异名的冲突由装配侧（`stage-windows-native.mjs`）审计，安装器侧不重复检查（职责边界）。
