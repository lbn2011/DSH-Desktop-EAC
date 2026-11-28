# Qt 原生 Windows 安装配方（第四轮：修正生产卸载器的记录头判定）

本文件是本轮（t171）的报告。前三轮（t164 建立配方、t166 按真实 Qt schema 与记录契约修复、t168 按父链/单句柄/路径契约修复）的结论仍然有效，本轮只改一处生产分支顺序并补足「执行生产分支」的回归覆盖。

## 1. 结论

- **阻塞已修**：`installer.nsi` 卸载段 pass 1 里，跳过注释行的分支（`StrCpy $2 $1 1` → `${If} $2 == "#"`）排在固定头检查之前，而 `build.mjs` 写的记录头本身是注释行（`# EAC Qt installer ownership record (UTF-16LE with BOM, CRLF, backslash separators).`）。注释分支直接 `Goto eac_validate_loop`，头检查永远看不到那一行，于是 `$R8` 恒为 0，**每一条正常记录都以「记录缺少固定头（不是本安装程序写出的记录）」被拒**——这正是 t170 补验发现的阻塞。
- 修法：把头识别搬进注释分支内部，并加两道约束——(a) 只有 `$R9 == 0`（尚未见到任何 F/D 条目）时才认头，所以头出现在条目之后不算数；(b) `# end` 之后还有内容仍然拒绝。写入格式、条目格式、尾标、路径契约、父链守卫、单句柄两遍、失败保留元数据全部未改。
- **回归不再靠模型**：新增的三个用例不模拟规则，而是从 `installer.nsi` 里取出 pass 1 的语句、编译成扁平指令并**执行**，因此「分支顺序」本身是被测对象。在基线 `8ce64c4` 上它红（1 条失败，正是「认不出头」），修复后 45/45 绿。

## 2. 基线与环境

| 项 | 值 |
| --- | --- |
| 起点提交（固定） | `8ce64c49f8fcb590d2c057b2e4eb5b4a5a583e29`（父 `8db1eeb`，t168 交付） |
| 工作树 | `/data/qt-phase3/eac/wt/t141-lock`，分支 `phase3/t141-lock` |
| Node | v26.13.1 |
| NSIS | `/usr/bin/makensis` 3.11（Linux 交叉编译，`/usr/share/nsis` 完整） |
| 归档检查 | `7z` 25.01（`7z l -slt` 列成员、`7z x` 抽单文件） |
| 运行身份 | uid 65534（`nobody`），非特权 |
| 共享锁 | `flock -w 900 /data/qt-phase3/logs/verify.lock`（本轮所有重型命令共用） |
| 资源实测 | `cpu.max = 200000 100000`（CPUQuota=200%）、`memory.max = 4294967296`（4G），由 `systemd-run --scope -p CPUQuota=200% -p MemoryMax=4G` 施加，实测于 `/system.slice/run-p227476-i227776.scope` |
| 夹具 | KB 级 tmpfs（`/dev/shm/t171-tmp`、`/dev/shm/t171-home`），载荷由真实 `stage-windows-native.mjs` 装配 |

## 3. 修改路径（全部实际改动）

1. `dsh-desktop/installer/windows/installer.nsi`（+20/−8，仅卸载段 pass 1 的注释分支）
2. `dsh-desktop/tests/windows-native-installer.test.mjs`（+413，追加生产分支解释器与 3 个用例）
3. `reports/windows-native-installer.md`（本文件）

未改：`build.mjs`（写入格式按验收要求保持不变）、`stage-windows-native.mjs`（生产者 schema 不动）、`launcher.nsi`、`README.md`、CI、`node_modules`、t163/t165/t167 未跟踪复审证据。

## 4. 验收一：格式不变，生产解析接受构建器的记录；只删头即拒绝

- **写入格式未变**：`build.mjs` 本轮零改动，记录仍是 UTF-16LE+BOM、CRLF、反斜杠分隔、`#` 头注释、`F `/`D ` 条目、`# end` 尾标。因此旧记录（同一构建器写出的）与新产品逐字节同构。
- **生产解析接受**：用例 `the production uninstaller accepts the record the builder writes` 用 `build.mjs --dry-run` 产出的真实记录喂给生产 pass 1 的语句，断言 `header === true`、`trailer === true`、`entries === ownedFiles + ownedDirs`、`problem === ''`。
- **只删头即拒绝**：用例 `... refuses the record once its header line is gone` 只删掉那一行头（条目与 `# end` 全在），生产 pass 1 返回 `问题 = 记录缺少固定头…`，`entries > 0`、`trailer === true`。拒绝发生在删除之前：pass 1 的失败分支（`FileClose` + MessageBox「未删除任何文件。安装记录与注册表项均已保留」+ `Goto eac_uninstall_end`）在 `eac_delete_loop` 之前，由既有用例 `uninstaller validates the whole record before it deletes anything` 继续守卫。
- **头的位置**：用例 `... does not accept a header that only shows up after the entries` 把同一行头移到条目之后（仍在 `# end` 之前），生产 pass 1 同样拒绝——`$R9 == 0` 的守卫使「事后才出现的头」不算数。

## 5. 测试方法：执行生产分支，而不是给它建模

上一轮的记录规则检查是 JS 模型，模型里没有「分支顺序」，所以 t170 的阻塞能在 42/42 绿的情况下存在。本轮补的是执行器（`dsh-desktop/tests/windows-native-installer.test.mjs` 末尾一节）：

- `nsiSource()` 读 `installer.nsi` 并剥掉整行注释（`^\s*;`），避免注释文本干扰解析；`nsiArgs` 是 tokenizer（引号字符串、`$\"`/`$\r`/`$\n`/`$\t` 转义、`;`/`#` 行尾注释、`$R?\d` 寄存器，**引号内的 `$1` 按寄存器展开**，与 NSIS 一致）。
- `nsiParseList` 递归解析 `${If}/${AndIf}/${OrIf}/${Else}/${EndIf}`、标签与语句；`nsiCompile` 把它编译成扁平指令 + 显式跳转，因此 `Goto` 可以跳到任意嵌套深度的标签（`un.eac_check_path` 的分量循环正是如此）。
- `nsiProgram()` 取两段生产代码：**从 pass 1 的寄存器初始化（`StrCpy $R1 0` … `StrCpy $R9 0`）到其后第一个 `FileClose $9`**，以及 `Function un.eac_check_path` 到 `FunctionEnd`。初始化是生产代码自己跑的（`FileOpen`/`FileSeek` 建模为 no-op），所以「忘了初始化」这类缺陷不会被夹具掩盖；另有一条断言要求初始化段里确实出现 `StrCpy $R8`。
- `nsiExec` 支持 `branch/jump/StrCpy/StrLen/IntOp/StrCmp/Goto/Call/ClearErrors/IfErrors/FileReadUTF16LE/trimnewlines/unstrloc/MessageBox/FileClose/Return`，遇到未建模的语句直接 `assert.fail`（不静默跳过），`StrCpy` 的负 maxlen 直接失败。

## 6. 红绿

同一份测试文件，两棵树的 `dsh-desktop`：

| 树 | 结果 |
| --- | --- |
| 基线 `8ce64c4`（`git archive 8ce64c4 dsh-desktop \| tar -x -C /dev/shm/t171-old`，只换入本文件测试） | `tests 45 / pass 44 / fail 1`，唯一失败 = `the production uninstaller accepts the record the builder writes` → `the production pass must recognise the record header`（`header === false`）；两个拒绝用例通过 |
| 本轮工作树 | `tests 45 / pass 45 / fail 0 / cancelled 0 / skipped 0`，exit 0 |

失败集只有一个、且正好是「正常记录被拒」，说明红相是精确复现阻塞而不是整体崩溃。

## 7. 命令（原文）

```
# 绿相（本工作树）
flock -w 900 /data/qt-phase3/logs/verify.lock \
  systemd-run --scope -q -p CPUQuota=200% -p MemoryMax=4G \
  setpriv --reuid=65534 --regid=65534 --clear-groups \
  env HOME=/dev/shm/t171-home TMPDIR=/dev/shm/t171-tmp \
  node --test dsh-desktop/tests/windows-native-installer.test.mjs
# → ℹ tests 45 / pass 45 / fail 0 / exit 0   （日志 /dev/shm/t171-tmp/green3.log）

# 红相（基线配方 + 本文件测试）
git archive 8ce64c4 dsh-desktop | tar -x -C /dev/shm/t171-old
cp dsh-desktop/tests/windows-native-installer.test.mjs /dev/shm/t171-old/dsh-desktop/tests/
flock -w 900 /data/qt-phase3/logs/verify.lock systemd-run --scope -q -p CPUQuota=200% -p MemoryMax=4G \
  setpriv --reuid=65534 --regid=65534 --clear-groups env HOME=/dev/shm/t171-home TMPDIR=/dev/shm/t171-tmp \
  node --test /dev/shm/t171-old/dsh-desktop/tests/windows-native-installer.test.mjs
# → ℹ tests 45 / pass 44 / fail 1 / exit 1   （日志 /dev/shm/t171-tmp/red-final.log）

git diff --check   # → exit 0，无输出
```

既有 42 项全部保留并继续通过，其中包含真实 makensis 交叉编译（`makensis builds the installer from the assembler output and ships the whole payload`：载荷逐文件同路径同大小、记录随包且与生成物逐字节相同、无 `Uninstall.exe`、`$PLUGINSDIR/*` 只在预期内）与 7z 归档检查、15 个 Qt 缺件子用例、真实装配脚本原样 manifest 正例。

## 8. 边界（未证明）

- **本机没有 Windows，也没有 wine**（`which wine wine64` 无输出）：安装器与卸载器**从未被执行**。本轮结论是「Linux 交叉编译 + 生产语句静态执行」级别的证据，不等于 Windows 实卸载验证；`FileReadUTF16LE` 的真实解码、`GetFileAttributes` 与 `0x400` 在真实 junction 上的行为、MessageBox 文案的实际显示都未在 Windows 上验证。
- 解释器只覆盖 pass 1 与 `un.eac_check_path` 两段；pass 2（删除段）与卸载器整体流程仍只有静态断言与归档检查，没有执行器。
- 解释器建模的是本轮用到的语句子集，遇到未建模语句会失败而不是跳过；`FileOpen`/`FileSeek` 是 no-op（记录直接喂入），`IntOp` 只支持 `+`/`-`，`StrCmp` 的目标 `0` 视为「不跳」。
- 未用真实数百 MB 载荷；未接 CI；未做 `verify-staged-runtime.mjs --profile=qt-native`；未跑全仓 `npm test`（本树无 `node_modules` 与 tsc 产物，基线同样缺）；未签名、未发布、未覆盖旧安装包；macOS 仍 unavailable。

## 9. 遗留（low，非阻塞）

- `installer.nsi` 的截断文案 `StrCpy $R3 "记录没有 "# end" 结束标记（文件被截断）"` 在 NSIS 里被行内 `#` 当成注释截断，实际只显示「记录没有 」。本轮解释器忠实复现了这一点（同一语句同一结果），故不影响判定；但文案本身应改为 `$\"# end$\"` 形态。未在本轮改动，因为既有静态断言 `assert.match(section, /没有 "# end" 结束标记/)` 依赖当前写法，改动需要同步调整该断言，属独立小改动。
- t167 的低优先观察仍在：仅含 `# end` 的记录会被当作非空且完整（本轮新增的「条目数非零」检查已经覆盖 `$R9 == 0` 的情形，但没有独立的固定头/条目计数校验）。
- 记录文件的完整性仍依赖安装目录的 ACL；拥有 `$INSTDIR` 写权限的用户可以在卸载前替换记录，本轮与上一轮的防护是「同一句柄 + 逐行重校验 + 路径约束 + 父链守卫」，而不是密码学签名。

## 10. 第五轮（t184）：许可页选中产品安装说明

**问题（t183 实测 medium）**：`build.mjs` 的 `deriveLicense()` 在 `fixedInputs[role=license]` 多于一条时，回落到 `licenses/` 目录里排序取第一个 `.txt`。真实候选有 11 条许可，排序首位是 `Node-LICENSE.txt`（145 965 B），于是安装向导第一屏展示的是 Node.js 许可证，而不是产品安装说明。

**修法（`dsh-desktop/installer/windows/build.mjs`）**

1. 新增常量 `PRODUCT_LICENSE = '安装许可说明.txt'`，把"许可页该显示哪份文件"从"排序偶然"变成声明。
2. `deriveLicense()` 改为按 **basename 精确匹配** 暂存许可：`fixedInputs[role=license]` 逐条解析后取文件名等于 `PRODUCT_LICENSE` 的那一条；命中唯一一条即用它；命中多条则拒绝（不猜）。
3. 缺失时**明确失败**，文案点名期望文件并列出实际暂存了哪些：`the installer page needs the product install notice 安装许可说明.txt, but the payload stages none: licenses/Node-LICENSE.txt, …; add it as a fixed input or pass --license`。
4. 新增 `--license <file>` 显式覆盖（必须在载荷内、必须是常规文件），给"许可页要指向别处"留出受控出口。
5. 删除"排序取第一个 `.txt`"的回落路径——它是本轮的病因；仅保留"载荷 `licenses/` 目录里恰有该文件名"的兜底（装配器也可能只落目录、不写 fixed input）。

`installer.nsi` 未改动：许可页一直是 `MUI_PAGE_LICENSE "${EAC_LICENSE_FILE}"`，本轮只修了注入的那条路径。

**小夹具（生产清单格式、多份许可）**

夹具走真实装配脚本：`fullCase('installer')` 的 `fixed-inputs.json` 里 `role/source/dest/size/sha256` 四条齐全，许可共 3 份——`licenses/Node-LICENSE.txt`（ASCII 排序在首位，正是旧代码会选中的那份）、`licenses/Qt-LGPL-3.0-only.txt`、`licenses/安装许可说明.txt`。断言：

- `plan.license` 的文件名等于 `安装许可说明.txt`，且注入的 `-DEAC_LICENSE_FILE=` 以它结尾；
- `installer.nsi` 的许可页仍绑定 `${EAC_LICENSE_FILE}`（防止"改了注入却没接线"）；
- 把该条目从 `fixedInputs` 删掉并删除文件后，`build.mjs` **exit 1**、文案点名 `安装许可说明.txt`、`--makensis` 未被调用、无输出文件；
- `--license` 指向 `Node-LICENSE.txt` 时计划随之改变（显式覆盖生效）；
- 真实 makensis 构建后，归档里三份许可**都还在**（第三方声明不因换页而丢失）。

**红绿**

| 代码 | 结果 |
| --- | --- |
| 修前（`git archive 2f2b9b3`，配本轮测试） | tests 49 / pass 46 / **fail 3**：`the licence page shows the product install notice…`、`build.mjs refuses a payload whose licences lack…`、`build.mjs lets --license point…` |
| 修后（本轮） | tests 49 / **pass 49** / fail 0 / skipped 0，exit 0 |

**命令与资源**

```
flock -w 900 /data/qt-phase3/logs/verify.lock \
  systemd-run --scope -q -p CPUQuota=200% -p MemoryMax=4G \
  setpriv --reuid=65534 --regid=65534 --clear-groups \
  env HOME=/dev/shm/t184-tmp TMPDIR=/dev/shm/t184-tmp \
  node --test dsh-desktop/tests/windows-native-installer.test.mjs
```

日志：`/dev/shm/t184-tmp/run1.log`（绿，49/49）、`/dev/shm/t184-tmp/red.log`（红，46/49）。夹具为 KB 级 tmpfs；`7z`/`makensis` 真跑（NSIS 3.11-1、7z 25.01、Node v26.13.1）。

**边界**

- 本机无 Windows、无 wine：**许可页实际显示效果未在安装向导里看过**，只有"注入路径正确 + 归档里有该文件 + 脚本绑定该 define"三层证据。
- 未用生产 11 条许可重跑完整候选（磁盘只剩约 1.8 GiB，完整载荷 1.3 GiB）；生产侧的许可清单来自 t183 记录，本轮只在小夹具上按同样格式复现。
- `--license` 只做"在载荷内 + 常规文件"校验，不校验内容或语言。
