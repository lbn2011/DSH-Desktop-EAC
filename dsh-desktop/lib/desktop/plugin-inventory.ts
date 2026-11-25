'use strict';

// t90+t94：统一插件清单的只读数据源（跨 profile 清单方案第一步）。
//
// 设计裁决（t90 契约 + t94 返工 t92 F1–F8 逐条落实）：
//   · 只读 —— 本模块只 fs.readFileSync，绝不 spawn 插件、监听端口、写任何
//     文件、读凭据/会话/settings（removedPlugins 由调用方显式传入）；
//   · 行身份（F1）—— 每行带 kind: 'bundle'|'plugin'：bundle=仅由包级
//     dsh.profile.bundles 声明的行；plugin=patch 登记点里的插件实例行。
//     两处都声明时该行是 plugin 实例，packageName 仍保留包名；
//   · id 归一（F2）—— id 用 canonicalBundleId 归一（t92 F2：patch id 与包名
//     双行去重，Qt plugin.list 可直接 join）；packageName 保留未归一包名，
//     不含路径；
//   · 状态（F3/F4）—— state: 'enabled'|'disabled'|'unknown'|'removed'。
//     patch 不可解析时受影响行 state='unknown'（绝不谎报 disabled:true）；
//     explicit disabled 声明 → disabled；removedPlugins → removed（移除可见，
//     不消失）；removed 与 patch-disabled 用 source/state 轴区分；
//   · source 行级来源（F4）—— 'bundle'|'patch'|'bundle+patch'|'removed-only'；
//   · 运行态/capability 恒 'unknown'（t92 F4：静态读取不可观测，留 schema
//     位不猜）；
//   · 配置错误（F5）—— 坏 package.json / 坏 patch 进 configErrors[]；
//   · profileName 白名单（F6）—— /^[A-Za-z0-9._-]+$/ 且不得包含路径分隔符，
//     越界显式报错（不静默跨目录读）；profile/package.json/cordis.patch.yml
//     是符号链接时拒绝读取（符号链接可指向 profile 根之外）；
//   · name/packageName/id 脱敏（F7）—— 路径形态的 name 只暴露 basename；
//     path 形态 id 拒收；绝对路径不进返回值；
//   · profileState —— present/missing/untrusted，缺席不再伪装成正常 native
//     profile；profile 目录存在断言见 assertSafeProfileName；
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
  'state', 'enabled', 'disabled', 'source', 'capability',
] as const;

export type PluginOrigin = 'native' | 'web' | 'unknown';
export type DistributionClass = 'builtin' | 'recommended' | 'external' | 'unknown';
export type PluginKind = 'bundle' | 'plugin';
export type PluginState = 'enabled' | 'disabled' | 'unknown' | 'removed';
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
/** 插件 id / 包名共用：只允许字母数字、._- 与一个可选的 @scope/ 前缀。 */
const PACKAGE_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const DISTRIBUTION_CLASSES = new Set(['builtin', 'recommended', 'external', 'unknown']);

function assertSafeProfileName(dshHome: string, profileName: string): void {
  if (
    typeof profileName !== 'string'
    || !PROFILE_NAME_PATTERN.test(profileName)
    || profileName === '.'
    || profileName === '..'
    || profileName.includes('/')
    || profileName.includes('\\')
    || profileName.includes('\0')
  ) {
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

/** F7：路径形态的 name 只暴露 basename；绝不把绝对路径写进返回值。 */
function safeDisplayName(raw: string, fallback: string): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return fallback;
  if (isPathLike(value)) {
    const base = path.basename(value.replace(/\\/g, '/'));
    return base && base !== '.' && base !== '..' ? base : fallback;
  }
  return value;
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

function packageNameFrom(value: string): string | null {
  return isSafeIdentifier(value) ? value : null;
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
  name: string;
  disabled: boolean;
}

/** 从 patch 文本提取登记点（顶层 id 行 + insert 内层），仅记录 disabled。 */
function readPatchDeclarations(text: string, configErrors: string[]): PatchDeclaration[] {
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
        name: typeof row.name === 'string' ? safeDisplayName(row.name, '') : '',
        disabled: row.disabled === true,
      });
    }
  }
  return out;
}

/** 读 package.json 的 dsh.profile.bundles；坏文件进 configErrors（F5）。 */
function readProfileBundles(profileDir: string, configErrors: string[]): string[] {
  const read = readInsideProfile(profileDir, 'package.json', configErrors);
  if (read.missing || read.unsafe || read.text === null) return [];
  let manifest: unknown;
  try {
    manifest = JSON.parse(read.text);
  } catch (err) {
    configErrors.push(`package.json unparseable (${errorCode(err)})`);
    return [];
  }
  const root = manifest as { dsh?: { profile?: { bundles?: unknown } } } | null;
  const value = root?.dsh?.profile?.bundles;
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    configErrors.push('package.json: dsh.profile.bundles is not an array');
    return [];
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
  return bundles;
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
        declarations = readPatchDeclarations(patchRead.text, configErrors);
      } catch (err) {
        parseError = String((err as Error)?.message || err);
        configErrors.push(`cordis.patch.yml: ${parseError}`);
        patchReliable = false;
      }
    }
  }

  const bundles = readProfileBundles(profileDir, configErrors);

  // F2：patch 声明先按 canonical id 归一登记；同名包/实例行随后合并。
  interface Row {
    id: string;
    packageName: string | null;
    name: string;
    fromBundle: boolean;
    fromPatch: boolean;
    fromRemoved: boolean;
    patchDisabled: boolean | null; // null = patch 不可靠，未知
  }
  const rows = new Map<string, Row>();

  const rowFor = (rawName: string): Row => {
    const canonical = canonicalBundleId(rawName);
    let row = rows.get(canonical);
    if (!row) {
      row = {
        id: canonical,
        packageName: null,
        name: '',
        fromBundle: false,
        fromPatch: false,
        fromRemoved: false,
        patchDisabled: null,
      };
      rows.set(canonical, row);
    }
    return row;
  };

  for (const d of declarations) {
    const row = rowFor(d.id);
    row.fromPatch = true;
    if (!row.name) row.name = safeDisplayName(d.name, row.id);
    row.packageName = row.packageName || packageNameFrom(d.name);
    row.patchDisabled = d.disabled;
  }
  for (const name of bundles) {
    const row = rowFor(name);
    row.fromBundle = true;
    // 包名是更稳定的对外标识：bundle 声明出现时以它为准（F2 语义）。
    row.packageName = name;
    if (!row.name) row.name = safeDisplayName(name, row.id);
  }
  const removed = new Set<string>();
  if (o.removedPlugins) {
    for (const rawId of o.removedPlugins) {
      if (typeof rawId !== 'string' || !isSafeIdentifier(rawId)) {
        configErrors.push('removed plugin id rejected (not a valid plugin identifier)');
        continue;
      }
      if (removed.has(rawId)) continue;
      removed.add(rawId);
      const row = rowFor(rawId);
      row.fromRemoved = true;
    }
  }

  const byId = new Map<string, PluginInventoryRow>();
  for (const row of rows.values()) {
    // F3/F4b：removed 优先（移除语义盖过 bundle/patch 声明）；patch 不可靠时
    // 凡 bundle/patch 行 state=unknown —— 读不到 insert 禁用行，绝不谎报。
    let state: PluginState;
    let enabled: boolean | null;
    if (row.fromRemoved) {
      state = 'removed';
      enabled = false;
    } else if (!patchReliable) {
      state = 'unknown';
      enabled = null;
    } else if (row.patchDisabled === true) {
      state = 'disabled';
      enabled = false;
    } else {
      state = 'enabled';
      enabled = true;
    }

    let source: PluginSource;
    if (row.fromBundle && row.fromPatch) source = 'bundle+patch';
    else if (row.fromBundle) source = 'bundle';
    else if (row.fromPatch) source = 'patch';
    else source = 'removed-only';

    // 仅由包级 bundle 声明、没有对应 patch 实例行时才是 kind=bundle；
    // bundle+patch（同一插件同时由包与实例声明）是 plugin 实例行。
    const kind: PluginKind = row.fromBundle && !row.fromPatch && !row.fromRemoved
      ? 'bundle'
      : 'plugin';

    const out: PluginInventoryRow = {
      id: row.id,
      name: row.name || row.id,
      packageName: row.packageName,
      kind,
      origin,
      distributionClass: distributionClassOf(classes, row.id, row.packageName),
      state,
      enabled,
      disabled: state === 'disabled' || state === 'removed',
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
