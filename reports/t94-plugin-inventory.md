# t94 — 跨 profile 插件清单：行身份、状态与安全字段修正

- 日期：2026-11-25
- 工作树：/data/qt-phase3/eac/wt/t94-inventory-fix（branch phase3/t94-inventory-fix）
- 基线：474b72a（t90 报告）之上；t90 实现 595cbc1
- **固定 SHA：336ad3e**（branch phase3/t94-inventory-fix，未推送）
- 范围：仅 EAC 自身源码与测试；不接线 Qt UI、不改安装包/生产 profile、未推送。

> **t100 勘误（2026-11-26）**：t99 审计证明本报告 t94 固定 SHA 336ad3e 的以下说法不成立，已在 t100 修正，详见 `reports/t100-plugin-inventory.md`：
> 1. F2 的 canonical 去重不覆盖 `@scope/name` bundle + 短 patch id，仍会出现 `scoped-<hex>` 双行；
> 2. `packageName` 未校验 npm 包身份，脚本 basename/路径名可被当成包名；
> 3. “坏 patch → 相关行 unknown”实际还把 bundle-only 行降级；声明但未安装的包仍报 enabled=true。
> 本文件保留 t94 当时证据，不回改其历史数字；以下现行语义以 t100 报告为准。

## 1. t92 评审逐条处置

| 编号 | 结论 | 落点 |
|---|---|---|
| F1 行身份 | 已修 | 每行 `kind:'bundle'|'plugin'`；仅由 `dsh.profile.bundles` 声明且无 patch 实例时为 bundle，bundle+patch 合并行为 plugin 实例 |
| F2 命名空间 | 已修 | 先 `canonicalBundleId` 归一，再按 canonical id 去重；`packageName` 保留原始包名（patch 的 `name` 仅在匹配包名正则时采用）。**t100 补正**：scoped 同包未合并，脚本 basename 未拒绝 |
| F3 假 disabled | 已修 | patch 不可解析 → 相关行 `state:'unknown', enabled:null, disabled:false`；不再伪造 disabled。**t100 补正**：当时 bundle-only 行也被降级，且未区分“声明未安装” |
| F4 状态/能力轴 | 已修 | 行级 `source`（bundle/patch/bundle+patch/removed-only）与 `state`（enabled/disabled/unknown/removed）；`capability` 恒 `unknown`，不猜运行态 |
| F5 静默坏 package.json | 已修 | 坏 JSON/非数组/非法包名进 `configErrors[]`，bundle 行不静默消失 |
| F6/F6b profileName | 已修 | 单段白名单 + 路径 containment；错误信息不回显调用方输入 |
| F6c/F6d 符号链接 | 已修 | profile 目录、package.json、cordis.patch.yml 为符号链接时拒绝读取；新增负例测试 |
| F7/F7b 路径泄漏 | 已修 | 路径形态 `name` 只暴露 basename；路径形态 patch id / bundle 名 / removed id 拒收，不进返回值 |
| F8 removed 的 profile 归属 | 已修（API 语义） | `removedPlugins` 由调用方按 profile 显式传入；本模块不读全局 settings；只被 removed 的 id 以 `state:'removed', source:'removed-only'` 显式成行 |
| F9 依赖说明 | 已修 | 报告不再称“仅 node 内建 + yaml”；缺省分级从生成台账懒加载，台账缺失安全退化为 unknown |
| F10 编译产物忽略 | 已修 | `.gitignore` 增加 `/lib/desktop/plugin-inventory.js` |
| F11 YAML 行列 | 已修 | `bundle-identity.parsePatchData` 抛出 `插件补丁 YAML 无法解析（第 X 行第 Y 列）` |

## 2. 最小接口（t94 当时；t100 已扩展 `installed`/`missing`/`unknown`）

```ts
collectProfilePlugins(o: {
  dshHome: string;
  profileName: string;
  removedPlugins?: Iterable<string>;          // 调用方按 profile 传入
  distributionClasses?: Record<string, string>; // 缺省读生成台账，失败退化 {}
}): {
  profileName: string;
  origin: 'native' | 'web' | 'unknown';
  profileState: 'present' | 'missing' | 'untrusted';
  plugins: {
    id: string;
    name: string;
    packageName: string | null;               // 未归一包名；无可靠包名时 null
    kind: 'bundle' | 'plugin';
    origin: 'native' | 'web' | 'unknown';
    distributionClass: 'builtin' | 'recommended' | 'external' | 'unknown';
    state: 'enabled' | 'disabled' | 'unknown' | 'removed';
    enabled: boolean | null;                  // null = 不可观测
    disabled: boolean;                        // 仅 disabled/removed 为 true
    source: 'bundle' | 'patch' | 'bundle+patch' | 'removed-only';
    capability: 'unknown';
  }[];
  parseError: string | null;
  configErrors: string[];
}
```

`profileState` 为 missing/untrusted 时 `plugins=[]、origin='unknown'`，不把缺席 profile 伪装成正常 native profile。

## 3. 验证（flock /data/qt-phase3/logs/verify.lock + systemd-run CPUQuota=200% MemoryMax=4G）

| 命令 | 结果 |
|---|---|
| `git diff --check` | exit 0 |
| `./node_modules/.bin/tsc -p tsconfig.json` | exit 0 |
| 红跑旧编译产物：`node --test tests/plugin-inventory.test.mjs` | 9 fail / 14 pass（F1/F2/F4/F6b/F6c/F6d/F7b/F11 + absent profile），日志 `/var/tmp/t94/logs/red.txt` |
| 绿跑：`node --test tests/plugin-inventory.test.mjs` | **24/24 pass, 0 fail**（`/var/tmp/t94/logs/green5.txt`） |
| 全量（Node 24.22.3）：`npm test` | **832 tests / 751 pass / 0 fail / 81 skipped, exit 0**（`/var/tmp/t94/logs/full-suite-node24b.txt`） |

全量测试需要 Node >= 24（仓库 test-runner 的 type-stripping 要求），构建机默认 Node 26 的 `stripTypeScriptTypes(...,{mode:'transform'})` 已不兼容，导致 20 个与本次无关的既有测试失败；因此另下载并校验 Node 24.22.3（官方 SHASUMS256）在隔离目录运行全量，结果如上。Node 26 的失败日志保留在 `/var/tmp/t94/logs/full-suite.txt`，不当作本次验收。

## 4. 负例覆盖（新增/更新）

1. bundle 包行 kind=bundle；bundle+patch 合并行 kind=plugin；
2. patch id 与包名双行按 canonical id 去重（t94 未覆盖 scoped 同包；t100 修正），`packageName` 仍为 `dsh-unified-market`；
3. 坏 patch → state unknown、disabled=false，绝不 enabled=false 冒充；
4. absent profile → profileState missing、origin unknown、空清单；
5. 坏 package.json → configErrors，bundle 不消失；
6. profileName 穿越 → 抛错且错误文本不含输入路径；
7. profile 目录为符号链接 → untrusted、空清单、不读外部标记；
8. package.json 为符号链接 → 拒绝读取、configErrors；
9. 路径形态 patch id → 拒收且输出不含绝对路径；
10. YAML 解析错误带行列；
11. 空/注释-only patch 是空声明列表，不是 parseError；
12. 只读证明：调用前后 profile 树字节不变。

## 5. 边界与未验项（如实）

- 仅 Linux 静态/单测/全量 TS 测试；未在 Windows、未在真实运行中的 profile 上验证。
- 符号链接防护采用 `lstat` 拒绝 + 读取普通文件；存在极窄的 lstat→read 竞态窗口（同进程外的攻击者可换链）。本任务按静态只读边界处理，未实现 `O_NOFOLLOW`/目录 fd 级防竞态。
- bundle→entry 的身份展开仍未实现；bundle 行以 canonical 包 id 直出。
- `capability` 尚无真实运行态来源，恒 unknown；Qt 视图接线不在本任务范围。
- t100 已补 `installed` 与 `state:'missing'`；Windows junction/reparse point 语义仍未实机验证。
- `removedPlugins` 的 settings 读取与按 profile 注入由调用方负责；本模块不主动读全局 settings。
- distributionClass 缺省来自生成台账；台账缺失时静默退化为 unknown（不伪造分类）。

## 6. 复现

```bash
cd /data/qt-phase3/eac/wt/t94-inventory-fix/dsh-desktop
./node_modules/.bin/tsc -p tsconfig.json
node --test tests/plugin-inventory.test.mjs
# t100：31 个回归断言 + N1b，红/绿证据见 reports/t100-plugin-inventory.md
# 全量需 Node >= 24
npm test
```
