# t100/t104 — 插件清单：短 entry id 碰撞、安装证据与视图契约

- 日期：2026-11-26
- 工作树：/data/qt-phase3/eac/wt/t94-inventory-fix（branch phase3/t94-inventory-fix）
- 基线：t94 实现 336ad3e + 报告 51eace1；t99 审计 `/data/qt-phase3/out/t99-plugin-inventory-audit.md`；t101 复审 `/data/qt-phase3/out/t101-plugin-inventory-review.md`
- **代码/测试固定 SHA：609f7af**（`fix(desktop): distinguish colliding plugin entry ids (t104)`，未推送）
- 范围：`dsh-desktop/lib/desktop/plugin-inventory.ts`、`dsh-desktop/tests/plugin-inventory.test.mjs`、`reports/`；未改 Qt UI、未改安装包、未读真实用户 profile、未推送。

## 1. t99 N1–N3 与本轮返工

| 编号 | 结论 | 落点 |
|---|---|---|
| N1 scoped 双行 | 已修 | bundle 先建包级行，patch 仅在 `fromBundle && !fromPatch` 时按 `packageName` 认领；对外 id 优先短 canonical。**不同包共用同一短 entry id 时需按包名区分**：后声明包退化为完整包名，绝不把状态写到前一行；同包两个 patch 实例仍保持两行。 |
| N2 脚本名当包名 | 已修 | `packageNameFrom(value, knownPackages)` 只接受依赖/optionalDependencies/bundles 中已声明的合法 npm 名；拒绝 `node_modules` 段、`.js/.mjs/.cjs/.node/.json/.ts/.tsx/.map/.wasm` 及路径。 |
| N3 声明未安装仍 enabled | 已修 | 新增 `installed: boolean|null`：`lstat(node_modules/<包名>)` 仅证明目录项存在，不读取链接目标；false → `state:'missing', enabled:null`，无法观测 → `unknown`。 |
| N4 坏 patch 污染 bundle 行 | 已修 | patch 不可靠只把 `fromPatch` 的行降为 unknown；bundle-only 行保持配置事实。 |
| N5 跨 profile 名称不一致 | 已修 | `name = packageName || id`；web 仅 bundle 与 native bundle+无名 patch 均输出 `dsh-compact`。 |
| N6 profileName 两套错误路径 | 已修（预检） | 导出 `isSafeProfileName()` 预检；`assertSafeProfileName` 复用同一规则，再作 containment；collect 对非法名仍显式抛错（不静默返回）。 |
| N7 removed-only kind | 已修 | 仅 removed、无 bundle/patch 的行 `kind:'unknown'`，不猜 plugin。 |
| N8 无生产消费者 | 记录 | 本包仍只提供只读数据；Qt 视图接线另任务。 |

## 2. t101 R1–R5 处置

| 编号 | 结论 | 落点 |
|---|---|---|
| R1 短 id 碰撞 | 已修 | `rowFor` 命中 canonical 行且两个 `packageName` 均非空且不等时立即分行；`byPackage` 认领同包行；短 canonical 被其他包占用时输出退化为完整包名；输出阶段再保证 id 唯一（必要时 `~2` 后缀），不再用 `byId.set` 覆盖。冲突向 `configErrors` 只记一条「同一 entry id 被多个包声明」。 |
| R2 测试/报告过度声明 | 已修 | 新增 C、C2、O 三形状及反向排列、removed 隔离测试；本报告只陈述已实际运行的结果，不再声称未覆盖的碰撞形状。 |
| R3 空目录 enabled | 已修 | 新增 `manifestPresent:boolean|null`，只 `lstat node_modules/<pkg>/package.json`，不读内容。目录存在但 manifest 缺失/不可观测时 `state:'unknown'`、`enabled:null`。 |
| R4 capability 独立数据源 | 已写死 | 见第 6 节视图契约：本表不提供能力徽标；`capability` 恒 `unknown`。 |
| R5 Windows junction/遍历 | 记录 | 见第 5 节边界；仅 Linux lstat 验证，未实机验证 Windows junction/reparse。 |

## 3. 现行行模型

```ts
PLUGIN_ROW_FIELDS = id,name,packageName,kind,origin,distributionClass,
                    state,enabled,disabled,installed,manifestPresent,source,capability
kind:    'bundle' | 'plugin' | 'unknown'
state:   'enabled' | 'disabled' | 'missing' | 'unknown' | 'removed'
enabled: boolean | null    // true 仅 = 已声明 + 包目录存在 + package.json 存在
installed: boolean | null  // 仅 node_modules/<pkg> 目录项存在性
manifestPresent: boolean | null // 仅 <pkg>/package.json 存在性，不读内容
capability: 'unknown'      // 无真实运行态/能力数据源
```

`enabled=true` **不表示可加载、可运行或能力可用**，只表示配置声明和两条文件系统存在性证据同时成立；目录缺失 → `missing`，目录/清单不可观测或空目录 → `unknown`，显式 disabled → `disabled`，调用方 removed → `removed`（`disabled=true` 仅用于 disabled/removed 兼容字段）。状态优先级：removed > patch 不可靠（仅 patch 行）> disabled > installed=false > installed/manifest 不可观测或清单缺失 > 包名不可信 > enabled。

输出 id 唯一性：先按行取短 canonical；若已被另一个包占用，退化为完整 `packageName`；仍冲突时使用 `id~2` 等确定性后缀，并在 `configErrors` 记碰撞。`removedPlugins` 的短 id 同时属于多个包时拒绝猜测并记 `removed plugin id is ambiguous across packages`；完整包名仍精确命中。

## 4. 验证

| 命令 | 结果 |
|---|---|
| `./node_modules/.bin/tsc -p tsconfig.json` | exit 0 |
| `node --test dsh-desktop/tests/plugin-inventory.test.mjs` | **42 tests / 42 pass / 0 fail / 0 skipped**，日志 `/var/tmp/t94/logs/t104-green.txt` |
| `git diff --check` | exit 0 |

新增/更新的关键用例：

- `t104 R1 C`：`@a/dsh-pet` 与 `@b/dsh-pet` 共用 `id: dsh-pet` → 两行，第二行完整包名，`configErrors` 有一条冲突。
- `t104 R1 C2` 与反向排列：disabled 只落在声明它的包；交换 patch 顺序不串包。
- `t104 R1 O` 与反向排列：无 scope 的 `dsh-pet` 与 `@vendor/dsh-pet` 分行，disabled 不串包。
- removed 隔离：完整包名只移除对应包；共享短 id 的 removed 被拒绝猜测。
- `t104 R3`：空目录 `installed=true`、`manifestPresent=false`、`enabled=null`、`state=unknown`。

## 5. 边界与未验项（如实）

- 仅 Linux 静态/单测；未在 Windows、未在真实运行中的 profile 验证。Windows junction/reparse point 的 `lstat` 语义未实机确认。
- `installedFor` 只做 `node_modules/<packageName>` 目录项存在性检查；`manifestPresentFor` 只做 `<pkg>/package.json` 存在性检查。两者都不读取文件内容，也不证明可加载或可运行。
- `installedFor` / `manifestPresentFor` 会**穿过** `node_modules` 下的 junction/symlink 做存在性检查（不读内容）；这是存在性探测，不是隔离保证。
- 仍存在 `lstat`→后续读取的窄竞态（若未来读取文件）；本模块当前只做 lstat，不读 manifest 内容。
- bundle→entry 的成员展开仍未实现；本模块只列包/插件声明行。
- `removedPlugins` 的 settings 读取与按 profile 注入仍由调用方负责。
- 契约快照中列出的 `package.js` 在当前工作树不存在；没有凭空新增文件。视图契约落在本报告第 6 节和 `PluginInventoryRow` schema 注释。
- 未推送、未改安装包、未接线 Qt UI。

## 6. 后续 Qt 视图契约（写死）

1. 本表只提供：身份（`id/name/packageName/kind`）、来源（`origin/distributionClass/source`）、声明状态（`state/enabled/disabled`）、安装证据（`installed/manifestPresent`）。
2. `capability` 恒为 `unknown`。能力徽标（支持哪些工具/UI/运行能力）**必须另立数据源**，不得从本表推断。
3. `enabled=true` 只表示“已声明且包目录与 package.json 存在”，不得显示为“已加载/可用/已运行”。
4. 短 id 碰撞行用完整包名或 `~n` 后缀区分；视图不得把它当作重复行合并，也不得按短 id 反查唯一包。
5. 空目录/缺清单显示为“安装证据不足”，不得显示为已启用。

## 7. 复现

```bash
cd /data/qt-phase3/eac/wt/t94-inventory-fix/dsh-desktop
./node_modules/.bin/tsc -p tsconfig.json
cd ..
node --test dsh-desktop/tests/plugin-inventory.test.mjs
git diff --check
```
