# t106 — 跨 profile 插件清单的只读、版本化快照提供方

- 日期：2026-11-26
- 工作树：`/data/qt-phase3/eac/wt/t106-snapshot`（branch `phase3/t106-plugin-snapshot`）
- 基线：已审 EAC **96078b1**（t104 实现 609f7af + 报告 96078b1）
- **代码/测试固定 SHA：c21325b**（`feat(desktop): provide versioned read-only plugin inventory snapshot (t106)`，未推送）
- 范围：`dsh-desktop/lib/desktop/plugin-inventory-snapshot.ts`（新增）、`dsh-desktop/lib/desktop/desktop-launch.ts`、两个测试文件、`dsh-desktop/.gitignore`、本报告。未改 Qt UI、未改安装包、未读真实用户 profile、未推送。

## 1. 结论与设计裁决

1. **提供的是启动器可注入的只读文件路径，不是 Qt UI 已接通。** 锁定 Qt 插件 0.1.0 的 `lib/plugins/service.js` 只注册 `plugin.list`/`plugin.*`/`slot.*`/`ui.*`；`plugin.list` 直接返回宿主 `manager.listPlugins()`，没有 EAC inventory 或跨 profile 快照入口。公开 Qt 源码基线（96078b1 的 `dsh-qt-app`）仍是 phase1 骨架，没有 `HostBridgeService`。因此本轮不改锁定的公开 Qt 包，也不伪造“Qt 已展示”。
2. **不复用 `collectProfilePlugins()` 的归并结果来生成快照。** 该函数会按 canonical id/包名把声明合并，归并后已无法区分“同一包多 entry”和“两个包共用短 id”。新模块直接读 profile 的 `package.json`/`cordis.patch.yml`，在**归并之前**为每条声明计算身份，再做冲突归并。
3. **交付通道是受管 patch 的环境变量。** `applyQtProfile()` 生成快照后，把 `DSH_QT_PLUGIN_INVENTORY` 写入 Qt 受管 patch 的 `hostEnv`；Qt 0.1.0 会忽略未知环境变量，既有启动行为不变。未来 Qt 消费端只需读该路径，不需要新增 stdio 方法，也不依赖 EAC 模块名。
4. **失败闭合。** 生成/写入/条目上限/JSON 上限任一失败时，`writePluginInventorySnapshot()` 返回 `ok:false`，调用方不注入环境变量；不会把旧路径或半截文件交给消费端。

## 2. 快照 schema（version 1）

文件：`<configDir>/plugin-inventory.<activeProfile>.v1.json`，默认 `<dshHome>/desktop/qt/...`；原子替换，成功后尽力 `chmod 0600`。示例中的路径/键均为占位，不是真实用户数据：

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-11-26T00:00:00.000Z",
  "activeProfile": "qt-desktop",
  "profiles": [
    {
      "name": "qt-desktop",
      "origin": "native",
      "profileState": "present",
      "parseError": null,
      "configErrorCodes": [],
      "entryCount": 2
    }
  ],
  "entries": [
    {
      "key": "<64-hex sha256>",
      "profile": "qt-desktop",
      "kind": "bundle",
      "origin": "native",
      "packageName": "@deepseek-ai/dsh-base",
      "declarationId": "@deepseek-ai/dsh-base",
      "name": "@deepseek-ai/dsh-base",
      "distributionClass": "unknown",
      "state": "enabled",
      "enabled": true,
      "disabled": false,
      "installed": true,
      "manifestPresent": true,
      "source": "bundle",
      "capability": "unknown"
    },
    {
      "key": "<64-hex sha256>",
      "profile": "qt-desktop",
      "kind": "plugin",
      "origin": "native",
      "packageName": "@vendor/dsh-pet",
      "declarationId": "dsh-pet",
      "name": "@vendor/dsh-pet",
      "distributionClass": "unknown",
      "state": "disabled",
      "enabled": false,
      "disabled": true,
      "installed": true,
      "manifestPresent": true,
      "source": "patch",
      "capability": "unknown"
    }
  ]
}
```

字段约束：

- `schemaVersion` 当前恒为 `1`；消费端必须拒绝未知大版本，不能按字段存在性猜。
- `profiles[].profileState`：`present|missing|untrusted`；`parseError`：`null|patch_invalid|patch_too_large|patch_unreadable`；`configErrorCodes` 只含稳定枚举码，排序去重。
- `entries[].kind`：`bundle|plugin|unknown`；`source`：`bundle|patch|removed-only`。
- `state`：`enabled|disabled|missing|unknown|removed`；`enabled` 仅在三项声明/文件证据同时成立时为 `true`。
- `installed`/`manifestPresent` 只是 `lstat` 存在性，不读内容；`true` 不等于可加载。
- `capability` 恒为 `unknown`；能力徽标必须另立数据源。
- 白名单外字段不写入；快照正文不含 profile 绝对路径、patch 文本、package.json 内容、用户设置、凭据或会话。

## 3. 身份规则（稳定 key）

`key = sha256( lengthPrefix(profile) | lengthPrefix(kind) | lengthPrefix(packageName ?? '') | lengthPrefix(declarationId) )`。

- bundle：`kind='bundle'`，`packageName=declarationId=包名`。
- patch：`kind='plugin'`，`declarationId` 是 patch 的**原始 id**；`packageName` 只在 `name` 是 profile 已声明的依赖/optionalDependency/bundle 合法 npm 名时可信，否则为 `null`。
- removed-only：`kind='unknown'`，`declarationId` 是 removed 输入；`packageName` 先按完整包名精确匹配，再按唯一 patch id，再按唯一 canonical 包名；多义直接跳过并记 `removed_id_ambiguous`。
- **不进入 key**：输出短 id、`~n` 后缀、显示 `name`、声明顺序、归并结果、profile 枚举顺序。
- 同一 profile 内同一 key 的多个声明：状态完全一致才合并；否则 `state:'unknown'`、`enabled:null`，记 `entry_identity_conflict`，绝不按顺序取第一条。
- 同一包多个 patch entry（不同原始 id）得到不同 key；两个 scope 共用同一短 id 时，因 `packageName` 不同得到不同 key，反转顺序结果不变。

## 4. 生命周期

1. `planDesktopLaunch()` 决定 Qt 入口，解析 `home/userDataDir/profileName`。
2. `applyQtProfile()` 安装锁定的 Qt 插件，确认 `profileDir`。
3. 计算 `configDir=<userDataDir>/qt`，调用 `writePluginInventorySnapshot({dshHome, activeProfile, configDir})`。
4. 仅当 `ok && file` 时，把 `DSH_QT_PLUGIN_INVENTORY=<file>` 加入 `hostEnv`；失败则不加。
5. 用该 `hostEnv` 渲染并写入受管 `dsh-qt-app` patch；旧受管块被替换，块外用户内容逐字保留。
6. 每次都刷新同 profile 的快照文件；不同 `activeProfile` 使用不同文件名，避免并发启动互相覆盖。

注意：第 3 步发生在受管 patch 写入之前，因此**首次启动**的快照反映已安装包 + 用户既有 patch，不含本次新加的 `dsh-qt-app` 受管块；下一次启动会包含它。这是有意的失败闭合顺序，不把尚未落盘的声明写进快照。

## 5. 消费契约（给后续 Qt 接线）

1. 只读 `DSH_QT_PLUGIN_INVENTORY` 指向的常规文件；不要扫目录、不要猜测同名文件。
2. 解析失败、`schemaVersion` 不认识、`activeProfile` 不匹配时，隐藏/降级该面板；不要回退到宿主 `plugin.list` 或本地重扫 profile。
3. 行身份只用 `entries[].key`；不要从 `name`、输出顺序或 `~n` 反推身份。
4. `enabled=true` 只能显示“已声明且目录+清单存在”，不能显示“已加载/可用”。`capability` 必须单独取数。
5. 环境变量缺失时视为无快照；不要读取上一次残留文件来“补救”。

## 6. 读取与写入边界

- 只枚举 `<dshHome>/profiles` 下通过 `isSafeProfileName` 的单段目录名；`lstat` 拒绝符号链接、非目录、非普通文件。
- `package.json` ≤ 256 KiB、`cordis.patch.yml` ≤ 512 KiB、单文件 ≤ 20,000 行、profile ≤ 64、entry ≤ 4,096；最终 JSON ≤ 256 KiB。
- 错误只落枚举码：`package_json_invalid`、`package_json_bundle_rejected`、`cordis.patch.yml_too_large`、`cordis.patch.yml_symlink_refused`、`patch_entry_rejected`、`entry_identity_conflict`、`removed_id_ambiguous`、`profiles_root_unsafe`、`profiles_limit` 等；不回显原始错误文本或路径。
- `installedFor`/`manifestPresentFor` 只做 `lstat`，会穿过 `node_modules` 下的 junction/symlink 做存在性探测（不读内容），不是隔离保证。
- 失败结果：`invalid_profile|profiles_unreadable|write_failed|entry_limit|snapshot_too_large`；调用方不得注入路径。

## 7. 验证

在 `/data/qt-phase3/eac/wt/t106-snapshot/dsh-desktop` 执行：

| 命令 | 结果 |
|---|---|
| `node node_modules/typescript/bin/tsc -p tsconfig.json --noEmit` | exit 0，日志 `/var/tmp/t106/logs/tsc.txt` |
| `node --test tests/plugin-inventory.test.mjs tests/plugin-inventory-snapshot.test.mjs tests/desktop-launch.test.mjs` | **63 tests / 63 pass / 0 fail / 0 skipped**，日志 `/var/tmp/t106/logs/tests.txt` |
| `git diff --check` | exit 0，0 字节，日志 `/var/tmp/t106/logs/diff-check.txt` |

新增快照测试覆盖：版本/脱敏/枚举错误、符号链接不读取目标、乱序与两 scope 反转 key 不变、同包多 entry 不同 key、匿名重复声明 conflict/unknown、patch 超限只拒绝 patch 而保留 bundle、超 256 KiB 输出失败且不返回路径、无效 `activeProfile` 失败、按 activeProfile 分文件、profile 目录不可用时仍写 untrusted 快照。`desktop-launch` 测试额外断言：受管 patch 含 `DSH_QT_PLUGIN_INVENTORY` 且指向真实存在、可解析、0600 的快照文件；第二次 `applyQtProfile` 不重写 patch。

## 8. 边界与未验项（如实）

- 仅 Linux 静态/单测；未在 Windows 实机验证 junction/reparse point，未在真实用户 profile 上运行。
- **Qt 0.1.0 没有消费端**：本次只证明启动链会交付路径，不证明 Qt GUI 已读取/展示；真实 Qt 启动、面板渲染、断开重连均未验证。
- 未启动 Web、未写用户设置、未读凭据/会话；快照路径会作为 `hostEnv` 值写入用户自己的 Qt profile 受管 patch（这是既有 Qt 启动配置的一部分）。
- 首次启动快照不含本次新加的受管 `dsh-qt-app` 块（见第 4 节）。
- 失败时旧快照文件可能仍在磁盘；契约明确只使用 env 指向的文件，调用方不得目录扫描补救。
- 未改安装包、未接线 Qt UI、未推送；生成 `.js` 仍由 `.gitignore` 忽略，消费端需按仓库既有方式构建。