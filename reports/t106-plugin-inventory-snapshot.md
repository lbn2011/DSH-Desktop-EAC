# t106 — 跨 profile 插件清单的只读、版本化快照提供方

- 日期：2026-11-26
- 工作树：`/data/qt-phase3/eac/wt/t106-snapshot`（branch `phase3/t106-plugin-snapshot`）
- 基线：已审 EAC **96078b1**（t104 实现 609f7af + 报告 96078b1）
- **t111 修复基线：75a374f**（t106 代码 c21325b + 报告 75a374f）
- 本轮修复 t107 F1–F5；代码/测试提交 **cde5465**（未推送）
- 范围：`dsh-desktop/lib/desktop/plugin-inventory-snapshot.ts`（新增）、`dsh-desktop/lib/desktop/desktop-launch.ts`、两个测试文件、`dsh-desktop/.gitignore`、本报告。未改 Qt UI、未改安装包、未读真实用户 profile、未推送。

## 1. 结论与设计裁决

1. **提供的是启动器可注入的只读文件路径，不是 Qt UI 已接通。** 锁定 Qt 插件 0.1.0 的 `lib/plugins/service.js` 只注册 `plugin.list`/`plugin.*`/`slot.*`/`ui.*`；`plugin.list` 直接返回宿主 `manager.listPlugins()`，没有 EAC inventory 或跨 profile 快照入口。公开 Qt 源码基线（96078b1 的 `dsh-qt-app`）仍是 phase1 骨架，没有 `HostBridgeService`。因此本轮不改锁定的公开 Qt 包，也不伪造“Qt 已展示”。
2. **不复用 `collectProfilePlugins()` 的归并结果来生成快照。** 该函数会按 canonical id/包名把声明合并，归并后已无法区分“同一包多 entry”和“两个包共用短 id”。新模块直接读 profile 的 `package.json`/`cordis.patch.yml`，在**归并之前**为每条声明计算身份，再做冲突归并。
3. **交付通道是受管 patch 的环境变量。** `applyQtProfile()` 生成快照后，把 `DSH_QT_PLUGIN_INVENTORY` 写入 Qt 受管 patch 的 `hostEnv`；Qt 0.1.0 会忽略未知环境变量，既有启动行为不变。未来 Qt 消费端只需读该路径，不需要新增 stdio 方法，也不依赖 EAC 模块名。
4. **失败闭合且清空父环境残留。** 生成/写入/条目上限/JSON 上限任一失败时，`writePluginInventorySnapshot()` 返回 `ok:false`；`applyQtProfile()` 仍写入 `DSH_QT_PLUGIN_INVENTORY=''`，显式覆盖父进程可能遗留的旧路径。成功时只写本次生成的 `snapshot.file`。`{...process.env, ...hostEnv}` 的子进程不会拿到旧值，也不会误删其他启动已经写好的有效快照。

## 2. 快照 schema（version 1）

文件：`<configDir>/plugin-inventory.<activeProfile>.v1.json`，默认 `<dshHome>/desktop/qt/...`。提供方私有写入：目录从创建起 `0700`，临时文件以 `open(..., 'wx', 0600)` 创建，写完 `fsync` 后原子换入；最终文件 `0600`。Windows 不保证 POSIX 模式语义，见第 8 节。示例中的路径/键均为占位，不是真实用户数据：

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
- **不进入 key**：输出短 id、`~n` 后缀、作为展示的 `name` 字符串本身、声明顺序、归并结果、profile 枚举顺序。
- **但 patch 的 `name` 可能改变 key**：当 `name` 命中 profile 已声明的可信包名时，它成为该行的语义 `packageName` 并进入 key。也就是说“名称来源”从匿名变成可识别包名会改变 key，这是身份来源变化，不是显示抖动；消费端不能把同一个 `declarationId` 跨这两种来源硬拼成一行。
- 同一 profile 内同一 key 的多个声明：状态完全一致才合并；否则 `state:'unknown'`、`enabled:null`，记 `entry_identity_conflict`，绝不按顺序取第一条。
- 同一包多个 patch entry（不同原始 id）得到不同 key；两个 scope 共用同一短 id 时，因 `packageName` 不同得到不同 key，反转顺序结果不变。

## 4. 生命周期

1. `planDesktopLaunch()` 决定 Qt 入口，解析 `home/userDataDir/profileName`。
2. `applyQtProfile()` 安装锁定的 Qt 插件，确认 `profileDir`。
3. 计算 `configDir=<userDataDir>/qt`，调用 `writePluginInventorySnapshot({dshHome, activeProfile, configDir})`。
4. 成功时把 `DSH_QT_PLUGIN_INVENTORY=<本次 file>` 加入 `hostEnv`；失败时加入空串 `DSH_QT_PLUGIN_INVENTORY=''`，覆盖父环境旧值。生成失败不会删除磁盘上既有快照。
5. 用该 `hostEnv` 渲染并写入受管 `dsh-qt-app` patch；旧受管块被替换，块外用户内容逐字保留。
6. 每次都刷新同 profile 的快照文件；不同 `activeProfile` 使用不同文件名，避免并发启动互相覆盖。

注意：

- 第 3 步发生在受管 patch 写入之前，因此**首次启动**的快照反映已安装包 + 用户既有 patch，不含本次新加的 `dsh-qt-app` 受管块；下一次启动会包含它。这是有意的失败闭合顺序，不把尚未落盘的声明写进快照。
- **首次启动缺项 ≠ 卸载**：消费端看到某插件首次未出现，只能表示“本次启动前尚未播种该受管块”，不能推断用户卸载、删除或包损坏。
- 快照按 `activeProfile` 分文件，多个 profile 可在同目录并存、各自可读；但一次启动只有一个 `activeProfile` 是“当前运行”，其他 profile 的行不能当作正在加载的实例。
- 正常情况下快照在子进程启动前刚刚生成，**不是陈旧文件**；只有 env 缺失时才表示“本次无快照”，此时不得读取上一次残留文件补救。

## 5. 消费契约（给后续 Qt 接线）

1. 只读 `DSH_QT_PLUGIN_INVENTORY` 指向的常规文件；不要扫目录、不要猜测同名文件。
2. 解析失败、`schemaVersion` 不认识、`activeProfile` 不匹配时，隐藏/降级该面板；不要回退到宿主 `plugin.list` 或本地重扫 profile。
3. 行身份只用 `entries[].key`；不要从 `name`、输出顺序或 `~n` 反推身份。
4. `enabled=true` 只能显示“已声明且目录+清单存在”，不能显示“已加载/可用”。`capability` 必须单独取数。
5. 环境变量缺失或为空串都视为“本次无快照”；不要读取上一次残留文件来“补救”。空串是生成失败时的显式覆盖，不是有效路径。

## 6. 读取与写入边界

- 只枚举 `<dshHome>/profiles` 下通过 `isSafeProfileName` 的单段目录名；`lstat` 拒绝符号链接、非目录、非普通文件。
- 输入上限：`package.json` ≤ 256 KiB、`cordis.patch.yml` ≤ 512 KiB、单文件 ≤ 20,000 行、profile ≤ 64、entry ≤ 4,096。**4,096 是序列化前的安全上限，不是可达容量**；最终 JSON ≤ 256 KiB 才是硬约束，按实际缩进后的 UTF-8 落盘字节计算，因此有效容量随字段长度变化。
- 实测边界：每条 bundle 名约 187 字符时，254 条紧凑 JSON 为 229,344 B（低于 256 KiB）、缩进落盘为 262,450 B（高于 262,144 B），必须失败；同形状有效容量约 253 条，远低于名义 4,096。条目很多但字段很长时，以最终字节失败为准，不能承诺“4096 条都能出”。
- 目录以 `0700` 创建；临时文件用 `open(..., 'wx', 0600)`，写完 `fsync` 后换入；最终文件 `0600`。POSIX 权限从创建时生效，不存在先 0755/0644 再 chmod 的窗口。
- 错误只落枚举码：`package_json_invalid`、`package_json_bundle_rejected`、`cordis.patch.yml_too_large`、`cordis.patch.yml_symlink_refused`、`patch_entry_rejected`、`entry_identity_conflict`、`removed_id_ambiguous`、`profiles_root_unsafe`、`profiles_limit` 等；不回显原始错误文本或路径。
- `installedFor`/`manifestPresentFor` 只做 `lstat`，会穿过 `node_modules` 下的 junction/symlink 做存在性探测（不读内容），不是隔离保证。
- 失败结果：`invalid_profile|profiles_unreadable|write_failed|entry_limit|snapshot_too_large`；调用方不得注入旧路径。失败不会删除其他启动已写好的有效快照，也不会留下半截目标文件。

## 7. 验证

在 `/data/qt-phase3/eac/wt/t106-snapshot` 执行（t111 最终态）：

| 命令 | 结果 |
|---|---|
| `node --test dsh-desktop/tests/plugin-inventory-snapshot.test.mjs` | **13 tests / 13 pass / 0 fail / 0 skipped**；日志 `/var/tmp/t111/logs/exact-snapshot-test.txt` |
| 代码/测试提交 | **cde5465** `fix(desktop): clear stale snapshot env and enforce final byte cap (t111)`，4 files / +220 / −12 |
| `git diff --check` | exit 0，0 字节；日志 `/var/tmp/t111/logs/diff-check.txt` |
| `node dsh-desktop/node_modules/typescript/bin/tsc -p dsh-desktop/tsconfig.json --noEmit` | exit 0（无输出），构建日志 `/var/tmp/t111/logs/tsc-build.txt` |
| `node --test dsh-desktop/tests/plugin-inventory.test.mjs dsh-desktop/tests/plugin-inventory-snapshot.test.mjs dsh-desktop/tests/desktop-launch.test.mjs` | **68 tests / 68 pass / 0 fail / 0 skipped**；日志 `/var/tmp/t111/logs/full-tests.txt` |

新增/加固快照测试覆盖：版本/脱敏/枚举错误、符号链接不读取目标、乱序与两 scope 反转 key 不变、同包多 entry 不同 key、匿名重复声明 conflict/unknown、patch 超限只拒绝 patch 而保留 bundle、最终 256 KiB 字节边界（254 条长名）、超限不返回路径、无效 `activeProfile`、按 activeProfile 分文件、profile 目录不可用时仍写 untrusted 快照。t111 新增：真实子进程在父环境带旧 `DSH_QT_PLUGIN_INVENTORY` 时，成功只拿本次路径、失败拿空串（`spawnSync`，走同样的 `{...process.env, ...hostEnv}`）；失败不删除既有有效快照；F2 用 `fs.openSync` 钩子断言临时文件以 `wx`/0600 打开、目录 0700、最终文件 0600；F4 断言 patch `name` 变成可信包名会改变 key。`desktop-launch` 测试额外断言：受管 patch 含 `DSH_QT_PLUGIN_INVENTORY` 且指向真实存在、可解析、0600 的快照文件；第二次 `applyQtProfile` 不重写 patch；快照写入失败（`<userDataDir>/qt` 为普通文件）时受管 patch 写入空串，覆盖父进程旧值。

## 8. 边界与未验项（如实）

- 仅 Linux 静态/单测；未在 Windows 实机验证 junction/reparse point，未在真实用户 profile 上运行。
- **Windows 权限未验证**：代码在 `win32` 跳过 `chmod 0700`，依赖 Node/Windows 对目录/文件 ACL 的默认行为；`open(..., 'wx', 0600)` 的模式位在 Windows 上不保证等价于 POSIX 0600。F2 的权限断言只在 Linux 执行。
- **有效容量是数据相关值**：名义 4,096 条不可承诺；如 180+ 字符 bundle 名下约 253 条即触达 256 KiB。消费端/测试不应把 4,096 当保证容量。
- **父环境清理只覆盖 `applyQtProfile` 路径**：启动器统一用 `{...process.env, ...hostEnv}` 拉起 Qt，成功/失败分别注入当前路径/空串；真实 Qt 0.1.0 子进程不读取该变量，故不是端到端消费验证。
- **Qt 0.1.0 没有消费端**：本次只证明启动链会交付路径，不证明 Qt GUI 已读取/展示；真实 Qt 启动、面板渲染、断开重连均未验证。
- 未启动 Web、未写用户设置、未读凭据/会话；快照路径会作为 `hostEnv` 值写入用户自己的 Qt profile 受管 patch（这是既有 Qt 启动配置的一部分）。
- 首次启动快照不含本次新加的受管 `dsh-qt-app` 块（见第 4 节）；**首次缺项不能当作卸载证据**。
- 同一 patch 的 `name` 从匿名变为命中可信包名时，语义 `packageName` 改变，key 随之改变；这是身份来源变化，不是显示名抖动，消费端不能把两个 key 合并。
- 失败时旧快照文件可能仍在磁盘；契约明确只使用 env 指向的文件，调用方不得目录扫描补救。
- 未改安装包、未接线 Qt UI、未推送；生成 `.js` 仍由 `.gitignore` 忽略，消费端需按仓库既有方式构建。