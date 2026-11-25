'use strict';

// t90+t94+t100：统一插件清单的只读数据源（跨 profile 清单方案第一步）。
//
// 设计裁决（t90 契约 + t94 返工 t92 F1–F8 逐条落实）：
//   · 只读 —— 本模块只 fs.readFileSync，绝不 spawn 插件、监听端口、写任何
//     文件、读凭据/会话/settings（removedPlugins 由调用方显式传入）；
//   · 行身份（F1）—— 每行带 kind: 'bundle'|'plugin'|'unknown'：bundle=仅由包级
//     dsh.profile.bundles 声明的行；plugin=patch 登记点里的插件实例行；
//     unknown=只出现在 removedPlugins 的 id，静态数据无法判断其类型。
//     两处都声明时该行是 plugin 实例，packageName 仍保留包名；
//   · id 归一（F2）—— 已知 id 用 canonicalBundleId 归一；未知 scoped 包
//     不用 scoped-<hex>，改用完整包名，避免把不同包合并成同一行。
//     packageName 参与 patch↔bundle 合并（t100 N1）；
//   · 状态（F3/F4/N3）—— state: 'enabled'|'disabled'|'unknown'|'missing'|'removed'。
//     installed 轴独立记录 node_modules 存在性：false → missing（绝不声称
//     enabled）；无法观察（无包名/lstat 失败）→ unknown。junction/符号链接存在
//     只说明 installed=true，不证明可加载，capability 仍 unknown；
//   · source 行级来源（F4）—— 'bundle'|'patch'|'bundle+patch'|'removed-only'；
//   · 运行态/capability 恒 'unknown'（t92 F4：静态读取不可观测，留 schema
//     位不猜）；
//   · 配置错误（F5）—— 坏 package.json / 坏 patch 进 configErrors[]；
//   · profileName 白名单（F6）—— /^[A-Za-z0-9._-]+$/ 且不得包含路径分隔符，
//     越界显式报错（不静默跨目录读）；profile/package.json/cordis.patch.yml
//     是符号链接时拒绝读取（符号链接可指向 profile 根之外）；
//   · name/packageName/id 脱敏（F7/N2/N5）—— name 固定为 packageName || id；
//     patch 的 name 只有在严格包名白名单（依赖/bundles）里才成为 packageName，
//     脚本 basename（*.js/*.mjs/*.cjs/*.node/*.json）永远不是包名；
//     path 形态 id 拒收；绝对路径不进返回值；
//   · profileState —— present/missing/untrusted，缺席不再伪装成正常 native
//     profile；调用方可先用 isSafeProfileName() 预检，collect 仍对越界显式报错；
//   · origin 三态 —— qt-desktop → native；web-desktop → web；其它/不可读
//     profile 一律 unknown（无可靠声明为未知，不猜）；
//   · distributionClass 只信注入的 registry 映射，未映射/非法值 → unknown。
//
// 依赖面刻意最小：node 内建 + yaml（经 bundle-identity）+ 根级
// plugin-manager-state（canonicalBundleId；该模块由 t90 报告核实为生成台账+
// 纯函数，无 updater 依赖）。

import fs = require('node:fs');
import path = require('node:path');
import { parsePatchData } from '../bundle-identity';
import { canonicalBundleId } from '../../plugin-manager-state';

/** 允许字段的权威清单 —— 与 tests/plugin-inventory.test.mjs 的白名单同步。 */
const ALLOWED_ROW_FIELDS = [
  'id', 'name', 'packageName', 'kind', 'origin', 'distributionClass',
  'state', 'enabled', 'disabled', 'installed', 'source', 'capability',
] as const;

export type PluginOrigin = 'native' | 'web' | 'unknown';
export type DistributionClass = 'builtin' | 'recommended' | 'external' | 'unknown';
export type PluginKind = 'bundle' | 'plugin' | 'unknown';
export type PluginState = 'enabled' | 'disabled' | 'unknown' | 'missing' | 'removed';
export type PluginSource = 'bundle' | 'patch' | 'bundle+patch' | 'removed-only';
export type ProfileState = 'present' | 'missing' | 'untrusted';

export interface PluginInventoryRow {
  id: string;
  name: string;
  /** 未归一的原始包名；patch 行没有可识别包名时为 null。不含路径。 */
  packageName: string | null;
  kind: PluginKind;
  origin: PluginOrigin;
  distributionClass: DistributionClass;
  state: PluginState;
  /** true=显式可用声明；null=不可观测（unknown）；false=显式禁用/移除。 */
  enabled: boolean | null;
  /** 兼容字段：仅当 state=disabled 或 state=removed 时为 true。 */
  disabled: boolean;
  /** t100 N3：node_modules/<packageName> 是否存在。true/false 是文件系统事实；
   *  null=无包名或无法观察（不把不可观察当成已安装）。 */
  installed: boolean | null;
  source: PluginSource;
  /** 静态读取不可观测运行能力 —— 恒 unknown，绝不猜。 */
  capability: 'unknown';
}

export interface PluginInventory {
  profileName: string;
  origin: PluginOrigin;
  /** present=读到了目录；missing=不存在；untrusted=符号链接/非目录，拒绝读取。 */
  profileState: ProfileState;
  plugins: PluginInventoryRow[];
  /** patch 无法解析时给出错误文本；正常为 null。 */
  parseError: string | null;
  /** profile 配置问题（坏 package.json / patch、符号链接等）；正常为空数组。 */
  configErrors: string[];
}

export interface CollectProfilePluginsOptions {
  dshHome: string;
  profileName: string;
  /** 调用方显式传入的已移除插件 id（来自 settings.removedPlugins 的读取方）；
   *  本模块绝不主动读全局 settings。 */
  removedPlugins?: Iterable<string>;
  /** 分级映射（与 plugin-sync-registry 的 PLUGIN_DISTRIBUTION_CLASSES 同形）。 */
  distributionClasses?: Record<string, string>;
}

/** F6：profile 名白名单 —— 只允许安全的单段目录名。 */
const PROFILE_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;
/** N2：脚本/清单 basename 不是 npm 包名，即使 lexically 像包名。 */
const SCRIPT_BASENAME_PATTERN = /\.(?:js|mjs|cjs|node|json|ts|tsx|map|wasm)$/i;
/** 插件 id / 包名共用：只允许字母数字、._- 与一个可选的 @scope/ 前缀。 */
const PACKAGE_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const DISTRIBUTION_CLASSES = new Set(['builtin', 'recommended', 'external', 'unknown']);

export function isSafeProfileName(profileName: unknown): boolean {
  return typeof profileName === 'string'
    && PROFILE_NAME_PATTERN.test(profileName)
    && profileName !== '.'
    && profileName !== '..'
    && !profileName.includes('/')
    && !profileName.includes('\\')
    && !profileName.includes('\0');
}

function assertSafeProfileName(dshHome: string, profileName: string): void {
  if (!isSafeProfileName(profileName)) {
    // 不回显调用方输入：它本身可能就是一条绝对路径。
    throw new Error('invalid profile name (must be a single profiles-relative segment)');
  }
  const profilesRoot = path.resolve(dshHome, 'profiles');
  const resolved = path.resolve(profilesRoot, profileName);
  const rel = path.relative(profilesRoot, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('invalid profile name (escapes the profiles root)');
  }
}

function isPathLike(value: string): boolean {
  if (
    !value
    || value.includes('\0')
    || value.includes('\\')
    || path.isAbsolute(value)
    || /^[A-Za-z]:/.test(value)
  ) return true;
  const parts = value.split('/');
  if (parts.some((part) => part === '.' || part === '..')) return true;
  if (parts.length > 2) return true;
  // scoped package names contain one slash and are not paths
  return parts.length === 2 && !PACKAGE_PATTERN.test(value);
}

function isSafeIdentifier(value: string): boolean {
  return typeof value === 'string'
    && value.length > 0
    && !isPathLike(value)
    && PACKAGE_PATTERN.test(value);
}

function packageNameFrom(value: string, knownPackages: ReadonlySet<string>): string | null {
  if (!isSafeIdentifier(value)) return null;
  // N2：`qt-entry-probe.js` 的 basename 也像合法标识符，但它是脚本/清单文件，
  // 不是可安装的 npm 包。扩展名与 node_modules 路径段一律拒绝。
  const parts = value.split('/');
  if (parts.some((part) => part === 'node_modules')) return null;
  if (SCRIPT_BASENAME_PATTERN.test(parts[parts.length - 1] as string)) return null;
  // 只相信 profile 自己的声明（dependencies/optionalDependencies/bundles）；
  // 随便编一个名字不能成为 packageName 证据。
  return knownPackages.has(value) ? value : null;
}

function errorCode(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]+$/.test(code) ? code : 'unknown error';
}

interface ReadResult {
  text: string | null;
  missing: boolean;
  unsafe: boolean;
}

/** 只读 profile 根内的普通文件；符号链接/非普通文件一律拒绝（F6c/F6d）。 */
function readInsideProfile(profileDir: string, fileName: string, configErrors: string[]): ReadResult {
  const file = path.join(profileDir, fileName);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(file);
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return { text: null, missing: true, unsafe: false };
    configErrors.push(`${fileName}: unreadable (${errorCode(err)})`);
    return { text: null, missing: false, unsafe: true };
  }
  if (stat.isSymbolicLink()) {
    configErrors.push(`${fileName}: symbolic link refused (outside-profile reads are not allowed)`);
    return { text: null, missing: false, unsafe: true };
  }
  if (!stat.isFile()) {
    configErrors.push(`${fileName}: not a regular file`);
    return { text: null, missing: false, unsafe: true };
  }
  try {
    return { text: fs.readFileSync(file, 'utf8'), missing: false, unsafe: false };
  } catch (err) {
    configErrors.push(`${fileName}: unreadable (${errorCode(err)})`);
    return { text: null, missing: false, unsafe: true };
  }
}

/** 入口 → origin。只有两个已知桌面入口有可靠声明，其余必须 unknown。 */
function originFor(profileName: string): PluginOrigin {
  if (profileName === 'qt-desktop') return 'native';
  if (profileName === 'web-desktop') return 'web';
  return 'unknown';
}

function profileStateOf(profileDir: string, configErrors: string[]): ProfileState {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(profileDir);
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return 'missing';
    configErrors.push(`profile directory: unreadable (${errorCode(err)})`);
    return 'untrusted';
  }
  if (stat.isSymbolicLink()) {
    configErrors.push('profile directory: symbolic link refused (outside-profile reads are not allowed)');
    return 'untrusted';
  }
  if (!stat.isDirectory()) {
    configErrors.push('profile directory: not a directory');
    return 'untrusted';
  }
  return 'present';
}

interface PatchDeclaration {
  id: string;
  /** 仅当 patch 的 name 同时出现在 package.json 依赖/bundles 中才可信。 */
  packageName: string | null;
  disabled: boolean;
}

/** 从 patch 文本提取登记点（顶层 id 行 + insert 内层），仅记录 disabled。 */
function readPatchDeclarations(
  text: string,
  knownPackages: ReadonlySet<string>,
  configErrors: string[],
): PatchDeclaration[] {
  const data = parsePatchData(text);
  const out: PatchDeclaration[] = [];
  if (data === null || data === undefined) return out;
  if (!Array.isArray(data)) throw new Error('用户补丁必须是列表');
  for (const entry of data) {
    if (!entry || typeof entry !== 'object') continue;
    const ent = entry as { id?: unknown; name?: unknown; disabled?: unknown; insert?: unknown };
    const rows: Array<{ id?: unknown; name?: unknown; disabled?: unknown }> = [];
    if (typeof ent.id === 'string') rows.push(ent);
    if (Array.isArray(ent.insert)) {
      for (const it of ent.insert) {
        if (it && typeof it === 'object' && typeof (it as { id?: unknown }).id === 'string') {
          rows.push(it as { id?: unknown; name?: unknown; disabled?: unknown });
        }
      }
    }
    for (const row of rows) {
      const rawId = row.id as string;
      if (!isSafeIdentifier(rawId)) {
        // 不把疑似路径/非法 id 写进返回值，也不让它成为 row key。
        configErrors.push('patch row id rejected (not a valid plugin identifier)');
        continue;
      }
      out.push({
        id: rawId,
        packageName: typeof row.name === 'string'
          ? packageNameFrom(row.name.trim(), knownPackages)
          : null,
        disabled: row.disabled === true,
      });
    }
  }
  return out;
}

interface ProfileManifest {
  bundles: string[];
  /** dependencies/optionalDependencies 的键；用于验证 patch name 的包身份。 */
  packages: Set<string>;
}

/** 读 package.json 的 dsh.profile.bundles 与包依赖；坏文件进 configErrors（F5）。 */
function readProfileManifest(profileDir: string, configErrors: string[]): ProfileManifest {
  const empty: ProfileManifest = { bundles: [], packages: new Set() };
  const read = readInsideProfile(profileDir, 'package.json', configErrors);
  if (read.missing || read.unsafe || read.text === null) return empty;
  let manifest: unknown;
  try {
    manifest = JSON.parse(read.text);
  } catch (err) {
    configErrors.push(`package.json unparseable (${errorCode(err)})`);
    return empty;
  }
  const root = manifest as {
    dependencies?: unknown;
    optionalDependencies?: unknown;
    dsh?: { profile?: { bundles?: unknown } };
  } | null;
  if (!root || typeof root !== 'object') {
    configErrors.push('package.json: root is not an object');
    return empty;
  }
  const packages = new Set<string>();
  for (const key of ['dependencies', 'optionalDependencies'] as const) {
    const deps = root[key];
    if (deps === undefined || deps === null) continue;
    if (typeof deps !== 'object' || Array.isArray(deps)) {
      configErrors.push(`package.json: ${key} is not an object`);
      continue;
    }
    for (const name of Object.keys(deps as Record<string, unknown>)) {
      if (isSafeIdentifier(name)) packages.add(name);
    }
  }
  const value = root.dsh?.profile?.bundles;
  if (value === undefined) return { bundles: [], packages };
  if (!Array.isArray(value)) {
    configErrors.push('package.json: dsh.profile.bundles is not an array');
    return { bundles: [], packages };
  }
  const bundles: string[] = [];
  for (const name of value) {
    if (typeof name !== 'string' || name.length === 0) continue;
    if (!isSafeIdentifier(name)) {
      configErrors.push('bundle name rejected (not a valid package name)');
      continue;
    }
    bundles.push(name);
  }
  return { bundles, packages };
}

/** N3：只 lstat node_modules 下的包路径，不读取链接目标内容。 */
function installedFor(profileDir: string, packageName: string): boolean | null {
  const parts = packageName.split('/');
  const target = path.join(profileDir, 'node_modules', ...parts);
  try {
    fs.lstatSync(target);
    // 存在即 installed=true。symbolic link/junction 也只证明存在，
    // 不证明可加载；capability 仍为 unknown。
    return true;
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return false;
    return null;
  }
}

/** 缺省分级来自生成的同步台账；台账缺失时安全退化为全部 unknown（F9）。 */
function defaultDistributionClasses(): Record<string, string> {
  try {
    const registry = require('./plugin-sync-registry.js') as {
      PLUGIN_DISTRIBUTION_CLASSES?: Record<string, string>;
    };
    return registry.PLUGIN_DISTRIBUTION_CLASSES || {};
  } catch {
    return {};
  }
}

function distributionClassOf(
  classes: Record<string, string>,
  id: string,
  packageName: string | null,
): DistributionClass {
  const value = (packageName && classes[packageName]) || classes[id];
  return typeof value === 'string' && DISTRIBUTION_CLASSES.has(value)
    ? value as DistributionClass
    : 'unknown';
}

/**
 * 唯一入口：收集一个 profile 的只读插件清单。
 * 全部状态来自 dshHome/profiles/<profileName> 自身文件；调用方不传
 * removedPlugins 时该语义完全缺席（不做任何全局回读）。
 */
export function collectProfilePlugins(o: CollectProfilePluginsOptions): PluginInventory {
  assertSafeProfileName(o.dshHome, o.profileName);
  const profileDir = path.join(path.resolve(o.dshHome, 'profiles'), o.profileName);
  const configErrors: string[] = [];

  const profileState = profileStateOf(profileDir, configErrors);
  if (profileState !== 'present') {
    return {
      profileName: o.profileName,
      origin: 'unknown',
      profileState,
      plugins: [],
      parseError: null,
      configErrors,
    };
  }

  const origin = originFor(o.profileName);
  const classes = o.distributionClasses || defaultDistributionClasses();

  // 先读包清单：patch 的 name 只有在 dependencies/optionalDependencies/
  // bundles 里有出处时才算 packageName（N2），不能凭 display name 认包。
  const manifest = readProfileManifest(profileDir, configErrors);
  const bundles = manifest.bundles;
  const knownPackages = new Set<string>([...manifest.packages, ...bundles]);

  let declarations: PatchDeclaration[] = [];
  let parseError: string | null = null;
  let patchReliable = true;
  const patchRead = readInsideProfile(profileDir, 'cordis.patch.yml', configErrors);
  if (!patchRead.missing) {
    if (patchRead.unsafe || patchRead.text === null) {
      parseError = 'cordis.patch.yml could not be read safely';
      patchReliable = false;
    } else {
      try {
        declarations = readPatchDeclarations(patchRead.text, knownPackages, configErrors);
      } catch (err) {
        parseError = String((err as Error)?.message || err);
        configErrors.push(`cordis.patch.yml: ${parseError}`);
        patchReliable = false;
      }
    }
  }

  // N1：行身份 = canonical id；packageName 另建索引，用来把 scoped 包声明
  // 与可可靠映射的 patch 实例合并为同一行，同时不合并不同的 scoped 包。
  interface Row {
    id: string;
    packageName: string | null;
    fromBundle: boolean;
    fromPatch: boolean;
    fromRemoved: boolean;
    patchDisabled: boolean | null;
  }
  const rows = new Map<string, Row>();
  const byPackage = new Map<string, Row>();

  const rowFor = (rawId: string, packageName: string | null, kind: 'bundle' | 'patch' | 'removed'): Row => {
    const canonical = canonicalBundleId(rawId);
    let row = rows.get(canonical);
    if (!row && packageName) {
      const candidate = byPackage.get(packageName);
      // bundle 可认领同包行；patch 只认领尚未被 patch 认领的 bundle 行。
      // 同一包下两个不同 patch 实例保持两行（“不同 plugin 实例”不被吞掉）。
      if (candidate && (kind === 'bundle' || (candidate.fromBundle && !candidate.fromPatch))) {
        row = candidate;
      }
    }
    if (!row) {
      // 未知 scoped 包的 canonical 是 scoped-<hex>；它不能当对外 id。
      // 有可信包名时用包名，否则保留原始 id（已是安全标识符）。
      row = {
        id: canonical.startsWith('scoped-') ? (packageName || rawId) : canonical,
        packageName: null,
        fromBundle: false,
        fromPatch: false,
        fromRemoved: false,
        patchDisabled: null,
      };
      rows.set(canonical, row);
    }
    if (packageName && !row.packageName) {
      row.packageName = packageName;
      if (!byPackage.has(packageName)) byPackage.set(packageName, row);
    }
    if (kind === 'patch' && !canonical.startsWith('scoped-')) {
      // 包级行（可能以完整 scoped 包名为 id）被短 patch id 认领后，
      // 对外 id 用短 canonical，与无 bundle 的 profile 保持一致（N1/N5）。
      row.id = canonical;
      // 同 canonical 的后续 patch/removed 声明必须找到这一行，不能新建重复行。
      if (!rows.has(canonical)) rows.set(canonical, row);
    }
    return row;
  };

  // bundle 先建行，patch 再认领：这样同包多 patch 实例可判断“已被认领”。
  for (const name of bundles) {
    const row = rowFor(name, name, 'bundle');
    row.fromBundle = true;
    row.packageName = name;
    if (!byPackage.has(name)) byPackage.set(name, row);
  }
  for (const d of declarations) {
    const row = rowFor(d.id, d.packageName, 'patch');
    row.fromPatch = true;
    if (d.disabled) row.patchDisabled = true;
  }
  const removed = new Set<string>();
  if (o.removedPlugins) {
    for (const rawId of o.removedPlugins) {
      if (typeof rawId !== 'string' || !isSafeIdentifier(rawId)) {
        configErrors.push('removed plugin id rejected (not a valid plugin identifier)');
        continue;
      }
      const canonical = canonicalBundleId(rawId);
      if (removed.has(canonical)) continue;
      removed.add(canonical);
      rowFor(rawId, null, 'removed').fromRemoved = true;
    }
  }

  const byId = new Map<string, PluginInventoryRow>();
  for (const row of new Set(rows.values())) {
    // N3：node_modules 存在性只证明 installed；false → missing，不能 enabled。
    const installed = row.packageName ? installedFor(profileDir, row.packageName) : null;
    let state: PluginState;
    let enabled: boolean | null;
    if (row.fromRemoved) {
      state = 'removed';
      enabled = false;
    } else if (!patchReliable && row.fromPatch) {
      // N4：坏 patch 只影响依赖 patch 状态的行；bundle-only 行不受污染。
      state = 'unknown';
      enabled = null;
    } else if (row.patchDisabled === true) {
      state = 'disabled';
      enabled = false;
    } else if (row.packageName !== null && installed === false) {
      state = 'missing';
      enabled = null;
    } else if (row.packageName !== null && installed === null) {
      state = 'unknown';
      enabled = null;
    } else if (row.packageName === null) {
      // 没有可信包名就无法观察安装；不能凭配置声明冒充 enabled。
      state = 'unknown';
      enabled = null;
    } else {
      state = 'enabled';
      enabled = true;
    }

    let source: PluginSource;
    if (row.fromBundle && row.fromPatch) source = 'bundle+patch';
    else if (row.fromBundle) source = 'bundle';
    else if (row.fromPatch) source = 'patch';
    else source = 'removed-only';

    // N7：只出现在 removedPlugins 的 id 无从判断是 bundle 还是 plugin。
    const kind: PluginKind = row.fromRemoved && !row.fromBundle && !row.fromPatch
      ? 'unknown'
      : (row.fromBundle && !row.fromPatch ? 'bundle' : 'plugin');

    const out: PluginInventoryRow = {
      id: row.id,
      // N5：对外 name 一律由 packageName 或 id 派生，保证跨 profile 一致，
      // 也不会把 patch 的 display name / 路径带出去。
      name: row.packageName || row.id,
      packageName: row.packageName,
      kind,
      origin,
      distributionClass: distributionClassOf(classes, row.id, row.packageName),
      state,
      enabled,
      disabled: state === 'disabled' || state === 'removed',
      installed,
      source,
      capability: 'unknown',
    };
    byId.set(row.id, out);
  }

  // 字段白名单最终防线：即使后续维护者往 row 里加字段，也不允许泄漏。
  const plugins = Array.from(byId.values()).map((row) => {
    const clean: Record<string, unknown> = {};
    for (const key of Object.keys(row)) {
      if ((ALLOWED_ROW_FIELDS as readonly string[]).includes(key)) {
        clean[key] = (row as unknown as Record<string, unknown>)[key];
      }
    }
    return clean as unknown as PluginInventoryRow;
  }).sort((a, b) => a.id.localeCompare(b.id));

  return { profileName: o.profileName, origin, profileState, plugins, parseError, configErrors };
}
