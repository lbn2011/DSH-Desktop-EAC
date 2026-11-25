# t100 — 插件清单：scoped 身份、脚本来源与安装状态修正

- 日期：2026-11-26
- 工作树：/data/qt-phase3/eac/wt/t94-inventory-fix（branch phase3/t94-inventory-fix）
- 基线：t94 实现 336ad3e + 报告 51eace1；t99 审计 `/data/qt-phase3/out/t99-plugin-inventory-audit.md`
- **固定 SHA：9c18bcb**（code+tests，branch phase3/t94-inventory-fix，未推送）
- 范围：`dsh-desktop/lib/desktop/plugin-inventory.ts`、`dsh-desktop/tests/plugin-inventory.test.mjs`、`reports/`；未改 Qt UI、未改安装包、未读真实用户 profile、未推送。

## 1. t99 审计逐条处置

| 编号 | 结论 | 落点 |
|---|---|---|
| N1 scoped 双行 | 已修 | bundle 先建包级行，patch 仅在 `fromBundle && !fromPatch` 时按 `packageName` 认领；对外 id 用短 canonical，未知 scoped 不再输出 `scoped-<hex>`。同包两个 patch 实例保持两行。 |
| N2 脚本名当包名 | 已修 | `packageNameFrom(value, knownPackages)` 只接受依赖/optionalDependencies/bundles 中已声明的合法 npm 名；拒绝 `node_modules` 段、`.js/.mjs/.cjs/.node/.json/.ts/.tsx/.map/.wasm` 及路径。 |
| N3 声明未安装仍 enabled | 已修 | 新增 `installed: boolean|null`：`lstat(node_modules/<包名>)` 仅证明存在，不读取链接目标；false → `state:'missing', enabled:null`，无法观测 → `unknown`；capability 仍 unknown。 |
| N4 坏 patch 污染 bundle 行 | 已修 | patch 不可靠只把 `fromPatch` 的行降为 unknown；bundle-only 行保持配置事实。 |
| N5 跨 profile 名称不一致 | 已修 | `name = packageName || id`；web 仅 bundle 与 native bundle+无名 patch 均输出 `dsh-compact`。 |
| N6 profileName 两套错误路径 | 已修（预检） | 导出 `isSafeProfileName()` 预检；`assertSafeProfileName` 复用同一规则，再作 containment；collect 对非法名仍显式抛错（不静默返回）。 |
| N7 removed-only kind | 已修 | 仅 removed、无 bundle/patch 的行 `kind:'unknown'`，不猜 plugin。 |
| N8 无生产消费者 | 记录 | 本包仍只提供只读数据；Qt 视图接线另任务。 |

## 2. 现行行模型

```ts
PLUGIN_ROW_FIELDS = id,name,packageName,kind,origin,distributionClass,state,enabled,disabled,installed,source,capability
kind:    'bundle' | 'plugin' | 'unknown'
state:   'enabled' | 'disabled' | 'missing' | 'unknown' | 'removed'
enabled: boolean | null        // null = 配置/安装/运行态不可观测
installed: boolean | null      // 仅 node_modules 路径存在性，不证明可加载
capability: 'unknown'          // 无真实运行态来源
```

状态优先级：removed > installed=false(missing) > installed=null(unknown) > patch 不可靠（仅 patch 行）unknown > patch 显式 disabled > 有可信包名且存在 enabled > 包名不可信 unknown。`disabled=true` 仅 disabled/removed。

## 3. 验证

| 命令 | 结果 |
|---|---|
| `./node_modules/.bin/tsc -p tsconfig.json` | exit 0 |
| `git diff --check` | exit 0 |
| 红跑基线 336ad3e（复制新测试 + 旧代码编译）：`node --test tests/plugin-inventory.test.mjs` | **31 tests / 21 pass / 10 fail**，日志 `/var/tmp/t94/logs/red-t100b.txt`；失败含 N1/N2/N3×2/N5/N6/N7 与两处 N4 断言 |
| 绿跑：`node --test tests/plugin-inventory.test.mjs` | **33 tests / 33 pass / 0 fail**，日志 `/var/tmp/t94/logs/green-t100-7.txt` |
| 全量（Node 24.22.3，cgroup 200%/4G）：`npm test` | **832 tests / 751 pass / 0 fail / 81 skipped**，日志 `/var/tmp/t94/logs/full-suite-t100-final.txt`（全量脚本只跑 `test/*.test.ts`，不含本目录单测） |

红跑基线目录 `/var/tmp/t94/base-336` 由 336ad3e 临时 worktree 建立，只用于证据，不提交。

新增 N1b（同包两个 patch 实例保持两行）与 N1c（同 id 重复 patch 声明只出一行）也纳入绿跑；N1c 同时验证短 canonical 的别名查找不会制造重复输出。

## 4. 边界与未验项（如实）

- 仅 Linux 静态/单测；未在 Windows、未在真实运行中的 profile 验证。Windows junction/reparse point 的 `lstat` 语义未实机确认。
- 安装探测只做路径存在性：存在符号链接/junction 记为 installed=true，不读取目标、不证明可加载；capability 恒 unknown。
- 仍存在 `lstat`→后续读取的窄竞态（若未来读取文件）；本模块当前只做一次 lstat 与普通文件读取。
- bundle→entry 的成员展开仍未实现；本模块只列包/插件声明行。
- `removedPlugins` 的 settings 读取与按 profile 注入仍由调用方负责。
- 未推送、未改安装包、未接线 Qt UI。

## 5. 复现

```bash
cd /data/qt-phase3/eac/wt/t94-inventory-fix/dsh-desktop
./node_modules/.bin/tsc -p tsconfig.json
node --test tests/plugin-inventory.test.mjs
# 全量需 Node >= 24（本机 24.22.3）
```
