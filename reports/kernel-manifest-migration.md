# t154 — 将内核清单工具迁入 `dsh-desktop/scripts`

- 基线：EAC 隔离工作树（分支 `phase3/t141-lock`），**HEAD `76f6caf`**
- 交付：**本地提交**（未推送；该分支无 upstream）
- 动机：来源见 t153 §4 —— 这是唯一一条「运行 `npm run ci:install` 就必须存在 `tauri-shell/` 目录」的产品级耦合，是「先删 `tauri-shell/src/**`、后删 `tauri-shell/*.mjs`」这条路线的第一块砖。

## 1. 迁移内容

`tauri-shell/stage-kernel-manifest.mjs` → `dsh-desktop/scripts/stage-kernel-manifest.mjs`，用 `git mv` 搬移，**文件内容逐字节不变**（21 行）。

搬移前后用 `git show HEAD:tauri-shell/stage-kernel-manifest.mjs | cmp - <新路径>` 验证：`identical: yes`。模块的两个导出 `absolutizeKernelFileReferences` / `withAbsolutizedKernelManifests` 签名与语义都没动，`finally` 还原逻辑原样。

### 引用点核对（`git grep` 全仓，排除 `assets/plugins` 与 `node_modules`）

| 文件 | 类型 | 处理 |
|---|---|---|
| `dsh-desktop/scripts/npm-ci-with-kernel.mjs:8` | **真实 import（生产 caller）** | 改为 `from './stage-kernel-manifest.mjs'` |
| `dsh-desktop/test/stage-kernel-manifest.test.ts:10` | **真实 import（测试）** | 改为 `from '../scripts/stage-kernel-manifest.mjs'` |
| `docs/EAC-ISOLATION-FILE-INDEX.md:89` | 文档表格 | 不需改（说的是「适配新契约」这一历史事实，不含路径） |
| `docs/adr/0004-eac-install-environment-isolation.md:141` | 历史 ADR | 未改（ADR 记录的是当时的决策语境；改历史记录反而是伪造） |

迁移后 `git grep -n "tauri-shell/stage-kernel-manifest"` 返回空（`grep_exit=1`），旧路径无任何残留引用。

### 前置核查（确认不会连带破坏其他机制）

| 检查项 | 结果 | 为什么重要 |
|---|---|---|
| `dsh-desktop/tsconfig.json` 的 `include` | `["lib/**/*.ts", "shared/**/*.ts", "../tauri-shell/sidecar/**/*.ts", "scripts/**/*.ts", "*.ts"]`，`allowJs` 关闭 | 只有 `.ts` 进编译，`.mjs` 不受影响；无需改 tsconfig |
| `dsh-desktop/package.json` 的 `files` / `main` / `bin` | 三者均 `undefined` | 无打包清单可破坏 |
| `tauri-shell/stage-resources.mjs` 是否引用该模块 | `grep -n "KernelManifest\|kernel-manifest"` 命中 0 | 装配脚本从未调用它（ADR 0004 已记录「改为离线复制后不再被 stage 调用」） |
| 是否有测试 `readdirSync` 真实 `scripts/` 或 `tauri-shell/` 做清单断言 | `readdirSync` 对真实目录的命中 0（`ci-runtime-scripts.test.ts` 只在自建 fixture 里 `mkdirSync(join(desktop,'scripts'))`） | 加文件不会让边界测试失败 |
| `.gitignore` 是否会吞掉新路径 | 无匹配 `scripts/*.mjs` 的规则 | 文件可正常入库 |

## 2. 保持原行为的证据

### 2.1 单元测试（3 → 5 例）

`node --test dsh-desktop/test/stage-kernel-manifest.test.ts`：

- 迁移前基线：`tests 3 / pass 3 / fail 0`
- 迁移后：`tests 5 / pass 5 / fail 0`

原有 3 例保留（绝对内核根替换、成功与失败两种路径都还原清单、装配期禁止 npm 生命周期脚本）；
其中「装配期禁止 npm 生命周期脚本」在 t156 中整体迁到 `stage-resources-offline.test.ts`（见 §6），
该用例集此后为 4 例。

新增 2 例把迁移本身固化为回归：

1. **`the kernel manifest helper lives beside its only product caller`** —— 断言 `npm-ci-with-kernel.mjs` 用的是 `from './stage-kernel-manifest.mjs'`，且 installer 与本模块**都不含** `tauri-shell` 字样。
2. **`the helper exports exactly the two names the installer contract needs`** —— 断言导出集合恰好是 `['absolutizeKernelFileReferences', 'withAbsolutizedKernelManifests']`（导出面收窄，多出来意味着有人开始把壳的职责搬进来）。

### 2.2 红绿

| 破坏方式 | 结果 |
|---|---|
| 把 installer 的 import 改回 `'../../tauri-shell/stage-kernel-manifest.mjs'` | `pass 4 / fail 1` → `✖ the kernel manifest helper lives beside its only product caller` |
| 给模块追加 `export const extra = 1` | `pass 4 / fail 1` → `✖ the helper exports exactly the two names the installer contract needs` |
| 每次都恢复 | 5/5 |

## 3. 离线隔离夹具：不提供 `tauri-shell` 的 CI 脚本双分支

验收要求「离线小型隔离夹具中不提供 `tauri-shell`，用替身 npm 检验 CI 脚本的正常与失败分支，**不在工作树运行 npm ci**」。夹具建在 tmpfs 上的临时目录（KB 级），树内**没有任何 `tauri-shell` 目录**（`find … -name tauri-shell | wc -l` → `0`）。

夹具组成：真实搬移后的 `npm-ci-with-kernel.mjs` + `stage-kernel-manifest.mjs` 两份拷贝、合成的 `package.json`/`package-lock.json`（含 `file:vendor/kernel/9.9.9/*.tgz` 与一条不应被改写的 `file:vendor/npm`）、以及通过 `npm_execpath` 注入的替身 npm（先记录它拿到的清单快照，再按 `FAKE_NPM_MODE` 决定退出码）。

| 分支 | 观察项 | 实测 |
|---|---|---|
| 正常（`FAKE_NPM_MODE=success`） | 进程退出码 | `EXIT=0` |
| | 替身收到的 argv | `["ci"]` |
| | 替身看到的清单是否已绝对化 | `relLeft=0 absUsed=4 untouchedKept=2` —— 两条 `file:vendor/kernel/` 全部改写成 `file:<夹具根>/dsh-desktop/vendor/kernel/`，而 `file:vendor/npm` **原样保留** |
| | 退出后清单是否还原 | `package.json` 与 `package-lock.json` 均与原始文件 `cmp` 一致（`yes`/`yes`），`relKernelLines=2 absLines=0` |
| 失败（`FAKE_NPM_MODE=failure`，替身 exit 3） | 进程退出码 | `EXIT=1`（脚本把非 0 转成错误并 `process.exitCode = 1`） |
| | 错误文案 | `npm-ci-with-kernel: npm ci 失败，退出码 3` |
| | 失败后清单是否还原 | 仍然 `cmp` 一致（`yes`/`yes`）—— `finally` 还原在失败路径生效 |

反证（说明该夹具真的在检验「不依赖 `tauri-shell`」这件事）：把夹具里 installer 的 import 改回旧路径后重跑 →

```
Error [ERR_MODULE_NOT_FOUND]: Cannot find module '<夹具根>/tauri-shell/stage-kernel-manifest.mjs'
EXIT=1
```

恢复成迁移后的写法 → `EXIT=0`。

另从 `/tmp` 直接 import 迁移后的模块（cwd 在仓库外，进一步排除对 `tauri-shell` 的任何相对查找）：导出为 `absolutizeKernelFileReferences,withAbsolutizedKernelManifests`，`absolutizeKernelFileReferences("a file:vendor/kernel/x.tgz b file:vendor/npm", "/tmp/kc")` → `a file:/tmp/kc/x.tgz b file:vendor/npm`。

**全程未在工作树里执行 `npm ci`**，未联网，未安装任何依赖。

## 4. 环境、命令与结果

- Node：`v22.19.0`（本机预置的 22.19 发行版）；宿主默认 `v26.13.1`
- 资源约束：共享验证锁 `flock -w 900` + `systemd-run --scope -p CPUQuota=200% -p MemoryMax=4G --collect`
- 临时目录：`TMPDIR` 指向 tmpfs（KB 级），夹具与用例目录都在其中
- 执行前余量：工作盘剩约 1.1 G（95% 已用）、tmpfs 剩约 566 M

| 命令 | 结果 |
|---|---|
| `node --check dsh-desktop/scripts/stage-kernel-manifest.mjs` | exit 0 |
| `node --check dsh-desktop/scripts/npm-ci-with-kernel.mjs` | exit 0 |
| `git diff --check` | exit 0 |
| `node --test dsh-desktop/test/stage-kernel-manifest.test.ts` | `tests 5 / pass 5 / fail 0`，exit 0（t156 拆分后为 4 例，见 §6） |
| `git grep -n "tauri-shell/stage-kernel-manifest"` | 无命中（exit 1） |
| 隔离夹具双分支（见 §3） | 正常 exit 0、失败 exit 1，两次清单均还原；`tauri-shell` 目录数 0 |

## 5. 已知边界与未验证

- **未运行 `npm ci`**（按要求），所以 `ci:install` 的端到端行为只在「替身 npm」层面验证；真实 npm 的解析、网络、integrity 行为本轮未覆盖。
- **未跑全量 `npm test`**：本工作树 `dsh-desktop/node_modules` 不存在（`existsSync` → `false`），大量既有测试因缺编译产物（`.js` 未由 tsc 产出）或缺第三方包（如 `yaml`）无法启动。已实测两例证明这些失败**与本轮迁移无关**：
  - `dsh-desktop/test/minimal-core-boundary.test.ts` 在 **stash 掉本轮全部改动后的基线 `76f6caf`** 上同样 `pass 9 / fail 1`，失败项为 `runtime companion registry …`，根因是 `lib/desktop/companion-sync.js` 不存在（`.js` 是 gitignore 的编译产物，该目录 46 个 `.ts` 里只有 2 个已编译）。
  - `dsh-desktop/test/eac-ci-fail-fast.test.ts` 因缺 `yaml` 包整体 `ERR_MODULE_NOT_FOUND`。该文件第 59 行读 `npm-ci-with-kernel.mjs` 原文做断言（`withAbsolutizedKernelManifests`、`'ci', ...extraArgs`、`result.status !== 0`、`throw new Error`），这四条字符串在迁移后全部仍匹配（import 行未改动这些内容）。
- **两处文档提及未改**：`docs/EAC-ISOLATION-FILE-INDEX.md:89` 与 `docs/adr/0004-eac-install-environment-isolation.md:141` 都只是叙述性提及、不含路径，且 ADR 属历史记录，改它等于篡改决策留痕。
- **Windows 未验证**：`npm-ci-with-kernel.mjs` 的 `shell: !npmCli && process.platform === 'win32'` 分支、以及 Windows 下 `path.resolve` 的反斜杠归一（模块内已有 `.replaceAll('\\','/')`）本轮未在真实 Windows 上跑。
- `tauri-shell/` 目录仍存在（另有 12 个测试与若干脚本引用其其他 `.mjs`，见 t153 §2.2），本轮只拆掉其中 1 个引用，**不是**壳目录可以删除的证明。
## 6. t156 — 把旧壳打包断言拆成独立用例集

### 6.1 为什么要拆

t154 把内核清单工具迁出 `tauri-shell/` 之后，`dsh-desktop/test/stage-kernel-manifest.test.ts` 里仍留着一处
`readFileSync(new URL('../../tauri-shell/stage-resources.mjs', import.meta.url), 'utf8')`（模块顶层，第 13–16 行），
以及依赖它的「装配期不得执行 npm ci / 必须重放补丁」四条断言。后果是**整个内核清单用例集**在没有旧壳目录的环境里
顶层就 ENOENT，一秒内 `cases 1 / pass 0 / fail 1` —— 守卫本次迁移的用例，恰恰最先在缺失旧壳时倒下（t155 F1）。

这两件事本来就属于不同契约：内核清单工具只管「把 `file:vendor/kernel/` 改写成绝对路径并在结束后逐字节还原」；
那四条断言读的是**打包脚本**的离线安装契约。混在一个文件里，等于让工具的回归测试依赖旧壳目录的存在。

### 6.2 拆法

| 文件 | 内容 |
|---|---|
| `dsh-desktop/test/stage-kernel-manifest.test.ts` | 只留内核清单本身的 4 例：绝对内核根替换、成功/失败双路径还原、导出面收窄、与唯一生产调用方同目录。**不再触碰旧壳目录**（`grep tauri-shell` 只余注释里的历史说明）。 |
| `dsh-desktop/test/stage-resources-offline.test.ts`（新增） | 原有的四条打包断言**原样搬来**，仍读**真实的** `tauri-shell/stage-resources.mjs`（不是副本、不是夹具）；另加 2 例：断言读到的是真脚本（以 `'use strict';` 开头、import 同目录 `stage-node-modules.mjs`、带「生产依赖源树不存在」的前置检查文案）、断言内核清单用例集不再按相对路径读取旧壳目录。 |

搬迁**未删减任何断言**：`execSync(... npm ci|install)` 禁止、`--ignore-scripts` 禁止、`stageProductionNodeModules`、
`patch-deps.js` 四条原样保留在同名用例里。

### 6.3 默认测试发现

- `dsh-desktop/package.json` 的 `test` 为 `node scripts/test-runner.js test/*.test.ts`，`test-runner.ts` 的 `buildTestArguments`
  在无参时把 `test/*.test.ts` 交给 `fs.globSync({ cwd: dsh-desktop })`。
- 实测该 glob 发现文件数 **110 → 111**，命中列表含 `test/stage-kernel-manifest.test.ts` 与
  `test/stage-resources-offline.test.ts` —— 新文件不需要改任何配置就会被 `npm test` 与 CI 跑到。
- 两条 `--test` 命令均为 `tests 7 / pass 7 / fail 0`（4 + 3）。

### 6.4 红绿

| 场景 | 命令 | 结果 |
|---|---|---|
| 拆分后正常 | 两文件一起 | `tests 7 / pass 7 / fail 0`，exit 0 |
| **红**：把旧壳读取放回内核清单用例集（还原 t154 拆分前状态） | 在**无 `tauri-shell/`** 的 KB 级 fixture 里跑内核用例集 | `ENOENT: no such file or directory, open '<fixture>/tauri-shell/stage-resources.mjs'`，`cases 1 / pass 0 / fail 1` |
| **绿**：恢复拆分后的文件 | 同一 fixture | `tests 4 / pass 4 / fail 0` |
| **红**：把 `assert.doesNotMatch(stageResources, /--ignore-scripts/)` 改成 `assert.match` | 离线打包用例集 | `pass 2 / fail 1` |
| **绿**：恢复 | 同上 | `pass 3 / fail 0` |

隔离 fixture 只有 3 个文件（内核用例集 + 被它 import 的两个 `.mjs`），`find … -name tauri-shell | wc -l` → `0`，
这正是验收要求里「无旧壳小型 fixture 运行实际内核清单测试」的形态：跑的是**真实**测试文件与**真实**模块，不是替身。

### 6.5 边界

- 仍未运行真实 `npm ci`、未跑全量 `npm test`（原因同 §5：本工作树缺 `node_modules` 与 tsc 产物）。
- 新文件里「读到的是真脚本」用三条内容特征断言，属**弱**证明：若有人把脚本内容整段复制进测试文件，这些特征同样能匹配。
  真正防止漂移的是四条原断言本身仍对着真实路径读取；特征断言只覆盖「文件被替换成夹具」这一种退化。
- Windows 未验证（本组用例全为纯文本读取，无平台分支）。
- `tauri-shell/` 目录仍在，本轮只是把最后一个「内核清单相关」的读取依赖从工具用例集里剥掉，**不构成壳目录可删的证明**。

- 本轮提交：subject `test(desktop): keep the shell packaging assertions out of the kernel manifest suite`，
  父提交 `298ca21`，3 文件 +113/−19；分支 `phase3/t141-lock` 无 upstream，未推送。
  （不在此处写自身 SHA：把 SHA 写进被提交的文件会改变该 SHA，只能用父提交 + subject 定位。）
