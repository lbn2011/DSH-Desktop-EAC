# Qt 原生 Windows 安装配方（第三轮：按 t167 四项发现修复）

本轮修 t167 的四条发现（F1 父链重解析点、F2 验证后重开可变记录、F3 五个必要文件可为目录、
F4 构建与卸载的路径契约不一致）。基线 `8db1eeb`，本提交的改动全部落在
`dsh-desktop/installer/windows/`、该配方的测试与本文档。

## 1. 结论

| 发现 | 修法 | 证据 |
| --- | --- | --- |
| F1 文件删除不查父链、跳过仍清元数据 | 新增 `Function un.eac_guard_chain`，每条记录（文件与目录同一调用点）删除前从 `$INSTDIR` 起逐级探父链，命中 `0x400` 即拒绝；跳过或失败一律中止本轮并保留记录与注册表 | §5，静态断言 + 模型回归 |
| F2 校验后重新打开记录 | 记录只打开一次，删除遍用 `FileSeek` 回到同一句柄，逐行重新校验，记录变化即中止 | §6 |
| F3 五个必要文件可为目录 | `installerStub`/`stubNode`/`bundledNode`/`launcher`/`vcRedist` 改走 `requirePayloadFile`（`lstat().isFile()`），目录字段仍走 `requirePayloadDirectory` | §7，五项矩阵 |
| F4 路径契约不一致 | 构建期与卸载期共用同一契约：≤240 字符、分量级拒 `.`/`..`、Windows 非法字符、尾空格尾点；`release..notes.txt` 这类合法名照常处理 | §8 |

作者套件 **42/42 通过**（exit 0），同一套件在基线 `8db1eeb` 上 **6 条失败**（§9）。

## 2. 基线与环境

- 工作树 `/data/qt-phase3/eac/wt/t141-lock`，分支 `phase3/t141-lock`，基线提交
  `8db1eebcc53d761d5377a121d6cda38386ac03a1`（父 `a6ed458`）。
- 工具链：`makensis` 3.11（`/usr/bin/makensis`，NSIS 3.11）、`7z` 25.01、Node v26.13.1。
- **本机没有 Windows，也没有 wine**（`which wine wine64` 无输出）：安装器与卸载器从未执行。
- 资源：全部命令在 `flock -w 900 /data/qt-phase3/logs/verify.lock` +
  `systemd-run --scope -p CPUQuota=200% -p MemoryMax=4G` 下串行执行，测试与装配夹具均为
  uid 65534 非特权、KB 级（`/dev/shm`）。

## 3. 修改路径

1. `dsh-desktop/installer/windows/installer.nsi`（447 → 580 行）：新增 `un.eac_guard_chain`，
   重写 `un.eac_check_path`（分量级判定），卸载段改为单句柄两遍。
2. `dsh-desktop/installer/windows/build.mjs`：新增 `requirePayloadDirectory`，五个文件字段改走
   `requirePayloadFile`，`auditOwnedName` 补 240 字符与分量级契约。
3. `dsh-desktop/tests/windows-native-installer.test.mjs`（34 → 42 例）：新增 8 例覆盖本轮四项。
4. `dsh-desktop/installer/windows/README.md`：重写「卸载器可删什么」一节（单句柄两遍、父链守卫、
   跳过即中止、构建/卸载共用契约）。
5. `reports/windows-native-installer.md`：本文档。

## 4. 与生产者的接口（未改生产者）

`stage-windows-native.mjs` 一字未改。`build.mjs` 继续按它真实写出的 schema 消费载荷：
`installerStub`（launcher 角色的 dest，如 `EAC-Qt.exe`）、`stubNode`（`node/node.exe`）、
`bundledNode`（`dsh-desktop/vendor/node/node.exe`）、`launcher`（`dsh-desktop/scripts/desktop-launch.js`）、
`vcRedist`（`vc_redist.x64.exe`）、`qt.cache`（目录）、`qt.app`（**数组**，逐项）、`qt.addon`（单个 `.node`）、
`qt.plugin`（单个 `.tgz`）。测试仍然把真实装配脚本跑出来的 manifest 原样交给 `build.mjs`。

本轮只收紧「这些字段必须是常规文件还是必须是目录」的类型判定：目录字段（`qt.cache`）要求
`isDirectory()`，文件字段要求 `isFile()`。

## 5. 验收一：父链守卫、元数据保留、用户数据哨兵

**父链，文件与目录同一条路径。** `un.eac_guard_chain` 接收记录里的相对路径，先探
`GetFileAttributes("$INSTDIR")` 本身，再用 `StrCpy $R0 "$R0\$6"` 逐级累加祖先，任一级
`IntOp $7 $7 & 0x400` 非零即返回原因。删除遍里 `Call un.eac_guard_chain` 只有**一个调用点**，
位于 `RMDir "$INSTDIR\$3"` 与 `Delete "$INSTDIR\$3"` 之前——`F ` 与 `D ` 两种记录都过同一处守卫，
不存在「文件条目先执行所以绕过」的分支（这正是 t167-F1 的构造）。守卫之后还会探条目自身，
所以指向用户的 junction 即使作为条目本身出现也会被跳过。

**跳过即中止。** 计数 `$R5`（被守卫跳过）与 `$R6`（删不掉）任一非零都 `MessageBox` 说明并
`Goto eac_uninstall_end`；记录、`Uninstall.exe`、快捷方式、开始菜单目录与两个注册表键**全部保留**，
用户可修好后重跑。测试断言 `$R5 != 0` 分支自身（到 `$R6 != 0` 之前的那一段）就含
`Goto eac_uninstall_end` 与 `MessageBox`，避免「后面的失败分支也有 Goto」造成的假通过。

**用户数据哨兵。** 卸载器全文没有 `RMDir /r`，不出现对 `$PROFILE`/`$APPDATA`/`$LOCALAPPDATA`/
`$DOCUMENTS` 的删除，结束提示明确列出保留 `%USERPROFILE%\.dsh`（或自定义 `DSH_HOME`）与
`%APPDATA%\Deepseek Harness EAC`。更根本的一层在记录本身：`F`/`D` 行只能是安装根内的相对路径，
`..` 按**分量**拒绝（§8），所以一条记录无法表达「用户目录里的某个文件」。

**语义回归 vs Windows 实执行。** 测试里有一个按同一契约写的 reader 模型
（`readOwnedRecordModel` + `checkOwnedPath`）：它解析构建器写出的真实记录（UTF-16LE BOM、CRLF、
`F `/`D `、`# end`、固定头），并断言**构建器写出的每一条记录都被它接受**、每条路径解析后仍在
安装根内；同时用一组恶意记录（`..\..\Users\Fixture\.dsh\secret.txt`、自定义 DSH_HOME、`%APPDATA%`
下的 profile、`C:\…`、UNC、POSIX 绝对路径、通配符、冒号、截断、缺头、`# end` 之后还有内容、
空记录）断言**全部被拒**。为了不让模型与脚本各说各话，另有一条断言要求脚本源码里出现模型用到的
每一条规则文案。这是**语义回归**：它证明契约两侧一致，**不证明卸载器在 Windows 上的行为**——
后者仍未执行（§10）。

## 6. 验收二：删除只使用已验证的那份字节

记录只 `FileOpen` 一次。pass 1 校验（固定头 `# EAC Qt installer ownership record` 必须出现在首个
非注释行、条目数非零、每行格式、`# end`、每条路径规则），通过后**不关闭**；pass 2 用
`FileSeek $9 2 SET` 回到同一句柄、逐行重读，并**重新**做格式与路径校验，一旦不一致走
`eac_delete_abort`（文案含「发生了变化」），不删任何东西。

测试断言：卸载段内 `FileOpen` 恰好 1 次；`eac_validate_done` 之后不再出现 `FileOpen`；
`eac_delete_loop` 到 `eac_delete_done` 之间没有 `FileClose`；`FileSeek $9 2 SET` 恰好 2 次；
删除循环里 `Call un.eac_check_path` 出现在首个 `Delete` 之前。也就是说，「验证过的内容」与
「被删的内容」是同一句柄上的同一份字节，中途替换文件不会让删除遍读到未经校验的路径。

## 7. 验收三：五个必要文件必须是常规文件

`installerStub`、`stubNode`、`bundledNode`、`launcher`、`vcRedist` 现在都走
`requirePayloadFile()`（`lstatSync().isFile()`，拒绝符号链接与非普通文件，文案
`… is not a regular file: <绝对路径>`）；`qt.cache` 仍走 `requirePayloadDirectory()`
（`isDirectory()`），文件字段与目录字段的判定不再混用。

矩阵（新增 1 例、5 个子场景）：把真实装配载荷复制一份，把上述每个字段指向的文件换成同名目录，
再跑 `build.mjs`（`--makensis` 指向记录调用的替身）→ 每例断言 **exit 1**、stderr 含
`not a regular file` 与字段名、**输出文件不存在**、**makensis 未被调用**。t167 的复现里
`node/node.exe` 变成目录时旧版仍能真实编译出 188 524 B 安装包，本轮该场景在 makensis 之前即被拒。

## 8. 验收四：构建与卸载共用一个路径契约

`auditOwnedName()` 现在按**反斜杠形态**计长（`MAX_OWNED_PATH = 240`），并逐分量检查：
空分量、`.`、`..`、尾空格尾点、首空格、Windows 非法字符 `* ? : | < >`、控制字符与 `"`。
卸载侧 `un.eac_check_path` 用同样的判据（`$6 == ".."` 比较整个分量，而不是在整串里找 `..` 子串），
因此 `release..notes.txt` 这种合法名不会被误拒，而 `..\..\x` 一定被拒。

回归：①超长路径——在载荷里造 > 260 字符的深路径，`build.mjs` exit 1 且文案含 `240`；
②非法字符——`dsh-desktop/assets/a:b.txt`（在 Linux 上能存在、在 Windows 上非法）exit 1，
文案含 `character Windows forbids`；③合法双点名——`release..notes.txt` 打包成功，记录里保留完整
`dsh-desktop\assets\release..notes.txt`，且被 reader 模型接受。三例都走「构建器 → 记录 → 消费者
规则」的完整链路，而不是只断言 writer 的字节完整。

## 9. 红绿与命令

**红相**（同一套件跑在基线代码上）：`git archive 8db1eeb dsh-desktop | tar -x -C /dev/shm/t168-old`
（不建 worktree、不动 `.git`），把本轮的测试文件拷进去运行 →
`tests 42 / pass 36 / fail 6`，失败的正是本轮四项的守卫：

- `the uninstaller rules refuse a record that names a user location`（F4 reader 侧）
- `every delete is guarded by the whole parent chain, files included`（F1）
- `a skipped or failed entry keeps the recovery metadata`（F1）
- `the deleting pass reads the validated record from the same handle`（F2）
- `build.mjs requires every staged executable to be a regular file`（F3）
- `build.mjs refuses a payload path the uninstaller would have to reject`（F4 writer 侧）

**绿相**（本工作树，非特权、共享锁、CPU 200%/4G）：

```
flock -w 900 /data/qt-phase3/logs/verify.lock \
  systemd-run --scope -q -p CPUQuota=200% -p MemoryMax=4G \
  setpriv --reuid=65534 --regid=65534 --clear-groups \
  env HOME=/dev/shm/t168-home TMPDIR=/dev/shm/t168-tmp \
  node --test dsh-desktop/tests/windows-native-installer.test.mjs
```

→ `tests 42 / pass 42 / fail 0 / cancelled 0 / skipped 0`，exit 0（日志
`/dev/shm/t168-tmp/verify-final.log`）。`git diff --check` exit 0。

**真实 makensis 与归档检查**（同一真实装配载荷，uid 65534）：

```
node dsh-desktop/installer/windows/build.mjs \
  --payload <stage-windows-native 的 dest> \
  --out "/dev/shm/t168-evi/out/EAC-Qt Setup.exe" --work /dev/shm/t168-evi/work
```

→ exit 0，`189 112 B`；`7z l -slt` 列出 **109** 个成员，`Uninstall.exe` 计数 **0**（NSIS 在安装时
生成）；`--stub-only` → `131 170 B` 单文件。所有权记录实测：`EF BB BF` BOM + CRLF + 反斜杠分隔，
`F dsh-desktop\assets\release..notes.txt`、`F dsh-desktop\assets\目录 带空格\文件 名.txt` 完整保留
（末字未截断）。makensis 仅两条无害 `6010: … not referenced - zeroing code` 警告（安装段用不到
`StrTrimNewLines`/`StrLoc`，卸载段用的是 `Un*` 变体）。

## 10. 边界（未证明）

- **卸载器从未执行**。本机无 Windows、无 wine。§5/§6/§8 关于卸载器的结论全部是
  `installer.nsi` 的静态读法 + 按同一契约写的 reader 模型；模型与脚本的一致性由「脚本必须包含
  模型的每条规则文案」保证，但这仍是**两条各自实现的契约**，不是同一次执行。
- 因此以下事实仍未被观测：`FileReadUTF16LE` 对中文路径的实际还原、`FileSeek` 回到 BOM 后的
  行为、`GetFileAttributes` 对真实 junction 的返回、`Delete`/`RMDir` 在真实用户目录上的效果、
  安装器页面与快捷方式首窗。
- 未跑：真实数百 MB 载荷的整包编译（本轮载荷为 KB 级，109 个成员）、CI 接线、
  `verify-staged-runtime.mjs --profile=qt-native`（仍会把 Qt 载荷判 FAIL，属另一任务）、
  全仓 `npm test`、macOS（锁内如实标为 unavailable）。
- 未签名、未写发布目录、未推送。

## 11. 遗留（low，非阻塞）

- `6010` 警告来自安装段未使用 `StrTrimNewLines`/`StrLoc`（只在卸载段用 `Un*` 变体），无害但会
  出现在构建日志里。
- 记录里只有「固定头 + F/D 行 + `# end`」，没有条目总数与校验和；若有人手工删掉若干行并保留
  `# end`，记录仍会被接受（后果是少删，不是误删——路径约束在 §8 已保证）。
- `build.mjs` 的 240 字符上限按反斜杠形态计长，与 Windows 的 260 字符 `MAX_PATH` 之间留了余量，
  但没有按安装根的实际长度动态计算。
