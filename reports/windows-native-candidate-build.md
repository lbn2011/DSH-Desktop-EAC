# Windows 原生候选构建入口（t174 建立 / t176 修正源码提交核实）

结论先行：`dsh-desktop/scripts/build-windows-candidate.mjs` 让已审查的 Windows 安装配方
（`installer/windows/`）能从**声明并可校验**的生产输入生成独立候选：一份 JSON 计划声明源码提交、
运行时树、固定输入锁、Qt 工件源与 windeployqt 目录；入口逐项校验锁定的字节，装配载荷、调用
makensis、算出 Setup 哈希，并把「计划 → 锁 → Qt 工件 → 固定输入 → Qt 运行库 → 载荷树 → Setup」
整条链条写进一份记录，`--check` 可随时复核。它不发布、不写仓库内、不覆盖既有安装包、不跨仓复制源码。

t176 修的是这条链上唯一没有闭环的一环（t175 C1）：计划里的 `source.commit` 过去只校验「40 位十六
进制」格式，从不与任何检出对照，因此用 `ffff…` 冒充提交也能构建出安装包并原样写进记录。现在计划可以
声明 `source.root`（源码检出的绝对路径），入口用 `git -C <root> rev-parse` 核实该检出确实在那个提交
上；不符即在写出安装包之前拒绝。没有 git 元数据的离线输入照旧可用，但记录与用法都明确写成「声明值」，
不再与已核实的值混为一谈。

本机（Linux）能证明：校验链、拒绝矩阵、真实 makensis 交叉编译、记录与哈希复核、源码检出与计划的一致性判定。
本机**不能**证明：Windows 上的 `makensis.exe`、安装、快捷方式、首窗、卸载 —— 本机既无 Windows 也无 wine。

## 1. 基线与环境

| 项 | 值 |
| --- | --- |
| 工作树 | `/data/qt-phase3/eac/wt/t141-lock`（分支 `phase3/t141-lock`） |
| 固定起点 | `a3da66f5b90ad5f820e7c09a97ec410b202fa252`（t174，父 `de8ed9b`） |
| Node | v26.13.1 |
| makensis | `/usr/bin/makensis`（`v3.11-1`，Linux 交叉编译） |
| 7z | 25.01（归档成员核对） |
| git | 2.x（`git -C <root> rev-parse`，只读） |
| 运行身份 | uid 65534（`setpriv --reuid=65534 --regid=65534 --clear-groups`） |
| 共享锁 | `flock -w 900 /data/qt-phase3/logs/verify.lock` |
| 资源上限 | `systemd-run --scope -p CPUQuota=200% -p MemoryMax=4G`；实测 `cpu.max = 200000 100000`、`memory.max = 4294967296` |
| 磁盘 | `/data` 可用 1.2G、`/dev/shm` 可用 1.6G（夹具均为 KB 级，未展开任何大包） |

## 2. 交付物与用法

- `dsh-desktop/scripts/build-windows-candidate.mjs` —— 候选构建入口（Node，纯标准库）。
- `dsh-desktop/tests/windows-native-candidate.test.mjs` —— 34 个用例（28 个 t174 用例 + 6 个源码提交核实用例）。

```
node dsh-desktop/scripts/build-windows-candidate.mjs --plan plan.json [--makensis PATH] [--dry-run]
node dsh-desktop/scripts/build-windows-candidate.mjs --check <out>/<file>.candidate.json
```

计划（`kind: "windows-native-candidate-plan"`，`platform: "windows-x64"`）字段：
`schemaVersion`、`kind`、`platform`、`source{commit, root?, repository?}`、`runtimeRoot`、`fixedInputs`、
`inputsRoot`、`qtSources[]`、`qtRuntime`、`qtLock`、`version`、`outDir`、`outFile`、`work`、`makensis`、
`expect{setupSha256,setupSize}`。所有路径必须是绝对路径且不含 `..`。

### 2.1 `source` 的语义（t176）

| 计划写法 | 入口行为 | 记录里的 `source` |
| --- | --- | --- |
| `{commit}` 只有提交 | 无法核实，照常构建 | `provenance: "declared"`、`checkout: null`、`note` 说明「计划未声明检出，提交未核实」 |
| `{commit, root}` 且检出 HEAD == commit | 通过 | `provenance: "checkout"`、`checkout{root,head,toplevel}`、`note` 明写「这只把记录绑定到输入所在的树，不是编译产物来源的证明」 |
| `{commit, root}` 且检出 HEAD != commit | **拒绝**（预检与完整构建都在写出安装包之前，exit 1） | 不产生记录 |
| `{commit, root}` 且 `root` 无 git 元数据 | 照常构建 | `provenance: "declared"`，`note` 说明「该目录没有 git 元数据」 |
| `{commit, root}` 且 `root` 被外层仓库包住 | 照常构建，**不使用外层仓库的 HEAD** | `provenance: "declared"`，`note` 点名「最近的仓库是 X，但不是声明的检出，未使用其 HEAD」 |
| `{commit, root}` 但 git 无法读取该检出 | 照常构建 | `provenance: "declared"`，`note` 说明「git 无法检视该目录（原因）」——与「没有 git 元数据」区分开 |

实现要点：

- **只问声明的目录**：一律 `spawnSync('git', ['-c','safe.directory=*','-C', root, 'rev-parse', …])`，
  源码里没有 `process.cwd()` / `process.chdir()`，也没有 `execSync`、`shell: true`、`git clone`。
  测试对这条做了静态断言（`reads git only through the declared checkout, never the working directory`）。
- **不认领外层仓库**：先取 `--show-toplevel`，只有它与 `source.root` 的真实路径相同才继续读 `HEAD`；
  否则按「声明值」处理。这条同时挡住「从无关 Git 仓运行」与「快照放在某个仓库子目录里」两种误判。
- **`safe.directory=*`** 只放宽这几个只读 `rev-parse` 的所有权检查。没有它时，构建机检视别人解包的检出会
  得到 `fatal: detected dubious ownership`——这个失败绝不能当成「没有 git 元数据」（本轮实测踩到，
  已用 `records a declared commit when git cannot inspect the declared checkout` 守住）。
- **不越权表述**：`provenance: "checkout"` 的记录里 `note` 固定写明它只把记录绑定到输入所在的树，
  不是「这些字节由该检出编译」的证明。

## 3. 验收一：先复现 C1，再让不符的检出在写安装包前被拒

### 3.1 C1 复现（t174 的 `a3da66f`，未修版本）

用 t174 证据夹具的计划，把 `source.commit` 改成 `f`×40（不声明 `source.root`），非特权执行：

```
$ node dsh-desktop/scripts/build-windows-candidate.mjs --plan /dev/shm/t176-c1.json --dry-run
EXIT=0
    "commit": "ffffffffffffffffffffffffffffffffffffffff",

$ node dsh-desktop/scripts/build-windows-candidate.mjs --plan /dev/shm/t176-c1.json
EXIT=0
  "ok": true,
    "sha256": "c914b6b89dd1c110228888f7efaf2ab23ac3570c239746a766837828fe1d9651"
-rw-r--r-- 1 nobody nogroup 188992 …/out/EAC-Qt-Windows-x64-Setup.exe
```

即：伪造的提交被原样接受，预检与完整构建都是 exit 0，并写出 188 992 B 的安装包与记录（日志
`/dev/shm/t176-tmp/c1-repro.log`、`/dev/shm/t176-tmp/c1-repro-full.log`）。

### 3.2 修后：不符即拒（预检 + 完整构建）

计划 `{commit: "f"×40, root: "/data/qt-phase3/eac/wt/t141-lock"}`（该检出实际在 `a3da66f…`）：

```
$ … build-windows-candidate.mjs --plan /dev/shm/t176-c3/plan.json
EXIT=1
build-windows-candidate: the source checkout is at a3da66f5b90ad5f820e7c09a97ec410b202fa252,
  but the plan pins ffffffffffffffffffffffffffffffffffffffff (/data/qt-phase3/eac/wt/t141-lock)

$ … --plan /dev/shm/t176-c3/plan.json --dry-run
EXIT=1   （同一句文案）
$ ls /dev/shm/t176-c3/out | wc -l
0        （无安装包、无记录、无 work 产物）
```

### 3.3 修后：相符时记录对应的检出，但不当作编译来源证明

计划 `{commit: "a3da66f…", root: "/data/qt-phase3/eac/wt/t141-lock"}`：

```
EXIT=0   Setup 189 007 B  sha256 ddef51f4e540bdfa0597f9894044777b12a1cb298e9d73fe648d07db19dedd9f
记录 source = {
  "commit": "a3da66f5b90ad5f820e7c09a97ec410b202fa252",
  "provenance": "checkout",
  "checkout": { "root": "/data/qt-phase3/eac/wt/t141-lock",
                "head": "a3da66f5b90ad5f820e7c09a97ec410b202fa252",
                "toplevel": "/data/qt-phase3/eac/wt/t141-lock" },
  "note": "the checkout named by the plan is at this commit; that ties the record to the tree the
           inputs were taken from, it is not a proof that the compiled payload came from this checkout"
}
载荷树 digest 仍为 sha256:7146ddd3…342a6f5a（97 文件 / 40 129 B，与 t174 一致）
$ … --check <record>   EXIT=0  ok:true, provenance=checkout, checkoutHead=a3da66f…
```

## 4. 验收二：三种路径都覆盖，含从无关 Git 仓运行

新增 6 个用例（`windows-native-candidate.test.mjs` 尾部）：

| 用例 | 覆盖 |
| --- | --- |
| `refuses a plan whose commit is not the one the source checkout is at` | 不符：预检 exit 1 + 完整构建 exit 1，文案点名「检出在 X、计划钉 Y」，makensis marker 未触发、无安装包、无记录 |
| `records the checkout a matching commit came from, without claiming it built the payload` | 相符：`provenance=checkout`、`checkout.head/root` 正确，`note` 含「不是编译来源证明」 |
| `records a declared commit when the input carries no git metadata` | 无元数据：`root` 指向无 `.git` 的快照 → `provenance=declared`、`checkout=null`；以及**完全不声明** `root` 的第二种写法 |
| `does not adopt a repository that merely encloses the inputs` | 外层仓库：把快照放在一个真实 Git 仓的子目录里，并**从该仓库内运行**；必须 `provenance=declared`，且外层 HEAD 不得出现在输出里 |
| `records a declared commit when git cannot inspect the declared checkout` | git 不可读（PATH 里放一个 `dubious ownership` 桩）：`declared` 且 `note` 说明原因，且**不得**说成「没有 git 元数据」 |
| `reads git only through the declared checkout, never the working directory` | 静态：无 `process.cwd()`/`process.chdir()`/`execSync`/`shell:true`/`git clone`，git 只以 `-c safe.directory=* -C <root> rev-parse` 形式被调用 |

离线输入仍然可用：`source` 只有 `commit` 的老计划（t174 的全部 28 个用例就是这么写的）照常构建，
只是记录里现在写明 `provenance: "declared"`。

## 5. 红绿

| 运行 | 结果 |
| --- | --- |
| 新测试文件跑修前入口（`git archive a3da66f dsh-desktop` 到 `/dev/shm/t176-old`，只换入本文件测试） | **tests 34 / pass 28 / fail 6**，失败集 = 上述 6 个新用例（日志 `/dev/shm/t176-tmp/red-final.log`） |
| 同一文件跑本工作树 | **tests 34 / pass 34 / fail 0 / skipped 0，exit 0**（`/dev/shm/t176-tmp/green3.log`） |

绿相期间只有一处测试侧修正：静态断言最初被自己写的注释 `process.cwd()` 命中 → 把注释改成自然语言
（断言保持严格，没有放宽）。

## 6. 命令与资源

全部命令都以 `flock -w 900 /data/qt-phase3/logs/verify.lock` +
`systemd-run --scope -q -p CPUQuota=200% -p MemoryMax=4G` +
`setpriv --reuid=65534 --regid=65534 --clear-groups` 包裹，`TMPDIR=/dev/shm/t176-tmp`：

```
node --test dsh-desktop/tests/windows-native-candidate.test.mjs
node dsh-desktop/scripts/build-windows-candidate.mjs --plan <plan.json> [--dry-run]
node dsh-desktop/scripts/build-windows-candidate.mjs --check <record>
git diff --check
```

实测 `cpu.max = 200000 100000`、`memory.max = 4294967296`。夹具全部是 `/dev/shm` 上的 KB 级树
（本轮未生成任何「完整安装包」交付物：188 992 / 189 007 B 的 Setup 只是 KB 级夹具的交叉编译产物，
留在 `/dev/shm`，不构成发布，也不覆盖任何既有交付）。未推送、未签名、未改 CI、未发布。

## 7. 覆盖边界

- **Windows 实机未执行**：`makensis` 只是 Linux 交叉编译；`makensis.exe`、安装、快捷方式、首窗、
  卸载、重解析点行为都没有在 Windows 上跑过（本机无 Windows、无 wine）。
- **`provenance: "checkout"` 的含义限于输入来源**：它证明「计划声明的检出确实在这个提交上」，
  不证明载荷或安装包由该检出的字节编译而成（例如构建机可能用另一个目录的编译产物当 `runtimeRoot`）。
  记录里的 `note` 与本文都按这个口径表述。
- **`source.root` 的内容未被核对**：入口只读 `HEAD` 与 `--show-toplevel`，不比对工作区是否干净
  （未查 `git status`）、不比对 `runtimeRoot` 与该检出的关系、不校验签名或 tag。
- **git 不可用时降级为声明值**：`source.root` 声明了但 git 读不到（未安装、权限、所有权）时不拒绝，
  只把原因写进 `note`。这是为了让离线构建机仍能出候选；如果要强制核实，需要另一条开关（未做）。
- **未覆盖**：真实数百 MB 载荷、Windows 上的 `windeployqt` 产物来源、CI 接入、
  `verify-staged-runtime --profile=qt-native`、macOS（`platforms['macos-arm64'].status` 仍为 unavailable）。

## 8. 已知取舍与遗留

- 记录里同时保留了「声明的提交」与「核实到的检出」，两者可能不同（核实失败时）；`--check` 只复核
  Setup 与载荷树，不复核当前检出——记录是快照，检出事后可能移动。
- t175 其余 low 级观察（`--dry-run` 的固定输入校验弱于装配器、`plan.source.repository` 未被使用等）
  本轮未处理，仍待后续任务。
- t174 遗留的取舍不变：`stage-manifest.json` 带 `generatedAt` 故不入载荷树摘要（单列 sha256）；
  锁里 windows-x64 的 `archive` 工件不随包，按「存在则校验、缺失记入 `qtArtifactsAbsent`」处理。
