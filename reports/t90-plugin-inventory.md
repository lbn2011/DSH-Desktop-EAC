# t90 — 统一插件清单的 EAC 只读数据源（第一步）

- 日期：2026-11-25
- 工作树：/data/qt-phase3/eac/wt/compat-probe（branch phase3/t76-default-entry-fix）
- 基线：c5d2982（已审桌面入口链 90fe9b5→2b7711e→c5d2982 之上）
- **固定 SHA：595cbc1**（branch phase3/t76-default-entry-fix，未推送）
- 范围：仅 EAC 自身源码与测试；不引入独立仓源码；不改安装包/生产 profile；未推送。

## 1. 状态来源定位（勘察结论）

| 声明 | 来源文件 | 证据 |
|---|---|---|
| 禁用/启用 | `<profileDir>/cordis.patch.yml`：顶层 `id:` 行或 `insert:` 内层的 `disabled: true` | lib/desktop/plugin-ops.ts:223/:344、lib/bundle-identity.ts:15 parsePatchData |
| 已装清单（bundle） | `<profileDir>/package.json` 的 `dsh.profile.bundles` | lib/desktop/plugin-ops.ts:89 profileBundles() |
| 移除记忆 | 全局 settings 的 `removedPlugins`（本次改为**调用方注入**，模块不读 settings） | lib/desktop/companion-sync.ts:430 |
| 分级（builtin/recommended/external） | 生成注册表 `plugin-sync-registry.ts` 的 pluginClasses；本次同样注入 | lib/desktop/plugin-sync-registry.ts |

origin 三态映射：`qt-desktop` → native、`web-desktop` → web、其它 → unknown（不猜）。

## 2. 交付

- `dsh-desktop/lib/desktop/plugin-inventory.ts`（新增，188 行 TS → lib CJS 编译产物）：
  唯一入口 `collectProfilePlugins({dshHome, profileName, removedPlugins?, distributionClasses?})`。
  - 只读：仅 readFileSync；无 spawn/监听/写盘/凭据读取；测试含字节级只读证明（mtime 前后一致）。
  - 字段白名单硬防线：id/name/origin/distributionClass/enabled/disabled，多余字段删除。
  - patch 解析失败 → `parseError` 如实上报，所有行保守 `enabled=false`（不伪造可用）；
    文件不存在（全新 profile）≠ 解析失败（ENOENT 正常空清单）。
  - 依赖面最小：node 内建 + yaml（bundle-identity 同款 `!!js` 方言），不 require
    companion-sync/plugin-ops（避免 updater/updCtx 运行时依赖）。
- `dsh-desktop/tests/plugin-inventory.test.mjs`（新增，204 行，9 例）：
  字段白名单、native/web/unknown 三态、按 profile 隔离（互不泄漏）、
  removedPlugins 注入且证明不读全局 settings、分级未映射→unknown、
  不可解析 patch 保守处理、空 profile 不崩溃、只读字节级证明。

## 3. 最小接口（供 Qt 视图接入与独立复核）

```ts
collectProfilePlugins(o: {
  dshHome: string; profileName: string;
  removedPlugins?: Iterable<string>;        // 调用方从 settings 读后显式传入
  distributionClasses?: Record<string, string>; // 同 plugin-sync-registry 形状
}): {
  profileName: string;
  origin: 'native' | 'web' | 'unknown';
  plugins: { id: string; name: string; origin: string;
             distributionClass: 'builtin'|'recommended'|'external'|'unknown';
             enabled: boolean; disabled: boolean }[];
  parseError: string | null;
}
```

## 4. 验证（flock /data/qt-phase3/logs/verify.lock + systemd-run CPUQuota=200% MemoryMax=4G）

| 命令 | 结果 |
|---|---|
| `npx tsc -p tsconfig.json`（dsh-desktop） | exit 0 |
| `node --test tests/plugin-inventory.test.mjs` | 9/9 pass, 0 fail（先红后绿：模块缺失 1 fail → 实现 9 pass） |
| `node scripts/test-runner.js tests/*.test.mjs` 全量 | 56 tests / 55 pass / 0 fail / 1 skipped（既有 opt-in） |
| 既有 skip 复跑（不完整缓存源） | `DSH_QT_ARTIFACT_SOURCE=/tmp/t50-art node --test tests/fetch-qt.test.mjs` → 8 pass/1 fail：失败为锁内 `linux-x64-app (dsh-qt-app-Linux-X64/dsh-qt-app)` 裸二进制在 t50 staging 缺失（staging 只有归档不含解包裸件）——**与本任务无关的既有缓存完整性问题**，如实记录不掩盖。 |

日志：/data/qt-phase3/logs/t90-plugin-inventory-verify.log

## 5. 边界与未验项（如实）

- origin 映射基于 t65 已审的两个入口名（qt-desktop/web-desktop）；其余 profile
  一律 unknown，未来新入口需显式登记。
- 本数据源不解析 bundle→entry 的身份展开（bundle-identity resolveBundleIdentities
  需要 node_modules 实体），bundle 行以包名为 id 直出；entry 级展开留给下一步
  （若 Qt 视图需要 entry 粒度）。
- 未在真实 Windows / 真实运行中的 profile 上验证（只读设计使该验证无副作用）。
- removedPlugins/distributionClasses 的接线（谁读 settings、谁传注册表）留给
  视图层，本模块不做全局回读。

## 6. 负例清单（测试即负例）

1. insert 内层 disabled 行 → enabled=false；
2. 另一 profile 同 id 无 disabled → enabled=true（隔离）；
3. 全局 settings 存在 removedPlugins 但未注入 → 不生效（证明不读全局）；
4. 未映射分级 → unknown；
5. 不可解析 patch → parseError 非空、全部保守 disabled；
6. profile 目录不存在 → 空清单不崩溃；
7. 调用前后 profile 树 mtime 不变（只读证明）；
8. 白名单外字段不存在（顶层与行级）。
