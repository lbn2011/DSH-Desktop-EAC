'use strict';

// t106：跨 profile 插件清单的只读、版本化快照提供方。
//
// 设计裁决：
//   · 只读：仅枚举 <dshHome>/profiles 下的安全目录，读各 profile 的
//     package.json / cordis.patch.yml，lstat node_modules；不 spawn、不监听、
//     不读 settings/凭据/会话；
//   · 稳定身份必须在「归并之前」确定：kind + 可信包名 + 原始声明 id。
//     显示 name、归并后的短 id、输出端 `~n` 后缀都可能随顺序/展示变化，
//     一律不进入 key；key 用长度前缀的 SHA-256，避免分隔符歧义；
//   · 同一 profile 内，包名 + 声明 id 完全相同的多个声明无法消解时，
//     该 key 标记 unknown/conflict，绝不按顺序挑选；
//   · 文件读取有字节/行数上限；错误只落枚举码，不落原始路径或文本；
//   · 快照按 activeProfile 分文件，私有目录内原子替换，并发启动不会把
//     不同 activeProfile 混到同一个消费路径。

import fs = require('node:fs');
import path = require('node:path');
import { createHash, randomBytes } from 'node:crypto';
import { parsePatchData } from '../bundle-identity';
import { canonicalBundleId } from '../../plugin-manager-state';
import {
  isSafeProfileName,
  type DistributionClass,
  type PluginOrigin,
  type PluginState,
  type ProfileState,
} from './plugin-inventory';

export const SNAPSHOT_SCHEMA_VERSION = 1 as const;
export const DSH_QT_PLUGIN_INVENTORY_ENV = 'DSH_QT_PLUGIN_INVENTORY';
export const SNAPSHOT_MAX_JSON_BYTES = 256 * 1024;
export const SNAPSHOT_MAX_PATCH_BYTES = 512 * 1024;
export const SNAPSHOT_MAX_FILE_LINES = 20_000;
export const SNAPSHOT_MAX_PROFILES = 64;
export const SNAPSHOT_MAX_ENTRIES = 4_096;

export type SnapshotEntryKind = 'bundle' | 'plugin' | 'unknown';
export type SnapshotSource = 'bundle' | 'patch' | 'removed-only';
export type SnapshotParseError =
  | 'patch_invalid'
  | 'patch_too_large'
  | 'patch_unreadable';

export interface SnapshotProfile {
  name: string;
  origin: PluginOrigin;
  profileState: ProfileState;
  parseError: SnapshotParseError | null;
  /** 只落稳定枚举码，不含原始错误文本/路径；排序去重。 */
  configErrorCodes: string[];
  entryCount: number;
}

export interface SnapshotEntry {
  /** 不依赖顺序/显示名的内容寻址键：sha256(profile,kind,packageName,declarationId)。 */
  key: string;
  profile: string;
  kind: SnapshotEntryKind;
  origin: PluginOrigin;
  packageName: string | null;
  /** 原始声明身份：bundle 包名、patch 的原始 id、removed 的原始 id。 */
  declarationId: string;
  /**
   * 仅用于展示：可信包名 || declarationId，本身不参与 key。注意 patch 的
   * `name` 若命中可信包名，会作为 packageName 进入身份 key；这是语义身份，
   * 不是显示名，改 name 来源会改变 key。
   */
  name: string;
  distributionClass: DistributionClass;
  state: PluginState;
  enabled: boolean | null;
  disabled: boolean;
  installed: boolean | null;
  manifestPresent: boolean | null;
  source: SnapshotSource;
  capability: 'unknown';
}

export interface PluginInventorySnapshot {
  schemaVersion: typeof SNAPSHOT_SCHEMA_VERSION;
  generatedAt: string;
  activeProfile: string;
  profiles: SnapshotProfile[];
  entries: SnapshotEntry[];
}

export interface SnapshotBuildOptions {
  dshHome: string;
  activeProfile: string;
  /** 输出目录；默认 <dshHome>/desktop/qt（与 Qt 的 DSH_QT_CONFIG_DIR 对齐）。 */
  configDir?: string;
  /** 显式传入才启用 removed 语义；本模块不读全局 settings。 */
  removedPlugins?: Iterable<string>;
}

export interface SnapshotBuildResult {
  ok: boolean;
  /** 仅 ok=true 时存在。 */
  file?: string;
  snapshot?: PluginInventorySnapshot;
  /** 生成/写入失败的枚举原因；调用方不得注入旧路径。 */
  errorCode?: 'invalid_profile' | 'profiles_unreadable' | 'write_failed' | 'entry_limit' | 'snapshot_too_large';
}

const PROFILE_NAME_PATTERN = /^[A-Za-z0-9._-]+$/;
const IDENTIFIER_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const SCRIPT_BASENAME_PATTERN = /\.(?:js|mjs|cjs|node|json|ts|tsx|map|wasm)$/i;

function isSafeIdentifier(value: string): boolean {
  if (!value || value.includes('\0') || value.includes('\\') || path.isAbsolute(value)) return false;
  if (/^[A-Za-z]:/.test(value)) return false;
  const parts = value.split('/');
  if (parts.some((part) => part === '.' || part === '..')) return false;
  if (parts.length > 2) return false;
  return IDENTIFIER_PATTERN.test(value);
}

function packageNameFrom(value: string, knownPackages: ReadonlySet<string>): string | null {
  if (!isSafeIdentifier(value)) return null;
  const parts = value.split('/');
  if (parts.some((part) => part === 'node_modules')) return null;
  if (SCRIPT_BASENAME_PATTERN.test(parts[parts.length - 1] as string)) return null;
  return knownPackages.has(value) ? value : null;
}

function originFor(profileName: string): PluginOrigin {
  if (profileName === 'qt-desktop') return 'native';
  if (profileName === 'web-desktop') return 'web';
  return 'unknown';
}

function profileStateOf(profileDir: string, errorCodes: Set<string>): ProfileState {
  try {
    const stat = fs.lstatSync(profileDir);
    if (stat.isSymbolicLink()) {
      errorCodes.add('profile_symlink_refused');
      return 'untrusted';
    }
    if (!stat.isDirectory()) {
      errorCodes.add('profile_not_directory');
      return 'untrusted';
    }
    return 'present';
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    errorCodes.add('profile_unreadable');
    return 'untrusted';
  }
}

interface LimitedRead {
  text: string | null;
  missing: boolean;
  unsafe: boolean;
  code: string | null;
}

function readLimited(
  profileDir: string,
  fileName: string,
  maxBytes: number,
  errorCodes: Set<string>,
): LimitedRead {
  const file = path.join(profileDir, fileName);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { text: null, missing: true, unsafe: false, code: null };
    }
    errorCodes.add(`${fileName}_unreadable`);
    return { text: null, missing: false, unsafe: true, code: `${fileName}_unreadable` };
  }
  if (stat.isSymbolicLink()) {
    errorCodes.add(`${fileName}_symlink_refused`);
    return { text: null, missing: false, unsafe: true, code: `${fileName}_symlink_refused` };
  }
  if (!stat.isFile()) {
    errorCodes.add(`${fileName}_not_regular`);
    return { text: null, missing: false, unsafe: true, code: `${fileName}_not_regular` };
  }
  if (stat.size > maxBytes) {
    errorCodes.add(`${fileName}_too_large`);
    return { text: null, missing: false, unsafe: true, code: `${fileName}_too_large` };
  }
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    errorCodes.add(`${fileName}_unreadable`);
    return { text: null, missing: false, unsafe: true, code: `${fileName}_unreadable` };
  }
  if (text.split('\n').length > SNAPSHOT_MAX_FILE_LINES) {
    errorCodes.add(`${fileName}_too_many_lines`);
    return { text: null, missing: false, unsafe: true, code: `${fileName}_too_many_lines` };
  }
  return { text, missing: false, unsafe: false, code: null };
}

interface ManifestRead {
  bundles: string[];
  packages: Set<string>;
}

function readManifest(profileDir: string, errorCodes: Set<string>): ManifestRead {
  const empty: ManifestRead = { bundles: [], packages: new Set() };
  const read = readLimited(profileDir, 'package.json', SNAPSHOT_MAX_JSON_BYTES, errorCodes);
  if (read.missing || read.unsafe || read.text === null) return empty;
  let value: unknown;
  try {
    value = JSON.parse(read.text);
  } catch {
    errorCodes.add('package_json_invalid');
    return empty;
  }
  const root = value as {
    dependencies?: unknown;
    optionalDependencies?: unknown;
    dsh?: { profile?: { bundles?: unknown } };
  } | null;
  if (!root || typeof root !== 'object' || Array.isArray(root)) {
    errorCodes.add('package_json_invalid');
    return empty;
  }
  const packages = new Set<string>();
  for (const field of ['dependencies', 'optionalDependencies'] as const) {
    const deps = root[field];
    if (deps === undefined || deps === null) continue;
    if (typeof deps !== 'object' || Array.isArray(deps)) {
      errorCodes.add('package_json_invalid');
      continue;
    }
    for (const name of Object.keys(deps as Record<string, unknown>)) {
      if (isSafeIdentifier(name)) packages.add(name);
    }
  }
  const bundles: string[] = [];
  const rawBundles = root.dsh?.profile?.bundles;
  if (rawBundles !== undefined) {
    if (!Array.isArray(rawBundles)) {
      errorCodes.add('package_json_invalid');
    } else {
      for (const name of rawBundles) {
        if (typeof name !== 'string' || !isSafeIdentifier(name)) {
          errorCodes.add('package_json_bundle_rejected');
          continue;
        }
        bundles.push(name);
      }
    }
  }
  return { bundles, packages };
}

interface PatchDecl {
  rawId: string;
  packageName: string | null;
  disabled: boolean;
  index: number;
}

function readPatchDeclarations(
  profileDir: string,
  knownPackages: ReadonlySet<string>,
  errorCodes: Set<string>,
): { declarations: PatchDecl[]; parseError: SnapshotParseError | null } {
  const read = readLimited(profileDir, 'cordis.patch.yml', SNAPSHOT_MAX_PATCH_BYTES, errorCodes);
  if (read.missing) return { declarations: [], parseError: null };
  if (read.code === 'cordis.patch.yml_too_large') return { declarations: [], parseError: 'patch_too_large' };
  if (read.unsafe || read.text === null) return { declarations: [], parseError: 'patch_unreadable' };
  let data: unknown;
  try {
    data = parsePatchData(read.text);
  } catch {
    errorCodes.add('patch_parse_failed');
    return { declarations: [], parseError: 'patch_invalid' };
  }
  if (data === null || data === undefined) return { declarations: [], parseError: null };
  if (!Array.isArray(data)) {
    errorCodes.add('patch_parse_failed');
    return { declarations: [], parseError: 'patch_invalid' };
  }
  const declarations: PatchDecl[] = [];
  let index = 0;
  for (const entry of data) {
    if (!entry || typeof entry !== 'object') continue;
    const ent = entry as { id?: unknown; name?: unknown; disabled?: unknown; insert?: unknown };
    const rows: Array<{ id?: unknown; name?: unknown; disabled?: unknown }> = [];
    if (typeof ent.id === 'string') rows.push(ent);
    if (Array.isArray(ent.insert)) {
      for (const inner of ent.insert) {
        if (inner && typeof inner === 'object' && typeof (inner as { id?: unknown }).id === 'string') {
          rows.push(inner as { id?: unknown; name?: unknown; disabled?: unknown });
        }
      }
    }
    for (const row of rows) {
      index += 1;
      const rawId = row.id as string;
      if (!isSafeIdentifier(rawId)) {
        errorCodes.add('patch_entry_rejected');
        continue;
      }
      declarations.push({
        rawId,
        packageName: typeof row.name === 'string'
          ? packageNameFrom(row.name.trim(), knownPackages)
          : null,
        disabled: row.disabled === true,
        index,
      });
    }
  }
  return { declarations, parseError: null };
}

function installedFor(profileDir: string, packageName: string): boolean | null {
  try {
    fs.lstatSync(path.join(profileDir, 'node_modules', ...packageName.split('/')));
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? false : null;
  }
}

function manifestPresentFor(profileDir: string, packageName: string): boolean | null {
  try {
    fs.lstatSync(path.join(profileDir, 'node_modules', ...packageName.split('/'), 'package.json'));
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? false : null;
  }
}

/** 长度前缀编码：不同字段拼接不会产生同一字节流。 */
export function snapshotEntryKey(
  profile: string,
  kind: SnapshotEntryKind,
  packageName: string | null,
  declarationId: string,
): string {
  const parts = [profile, kind, packageName ?? '', declarationId];
  const encoded = parts.map((part) => `${Buffer.byteLength(part, 'utf8')}:${part}`).join('|');
  return createHash('sha256').update(encoded, 'utf8').digest('hex');
}

/**
 * 子进程应使用的快照环境。成功只给本次生成路径；失败显式给空串，覆盖父进程
 * 可能遗留的旧值（`{...process.env, ...hostEnv}` 时不会被旧值穿透）。
 */
export function pluginInventoryEnvFor(result: SnapshotBuildResult): Record<string, string> {
  return {
    [DSH_QT_PLUGIN_INVENTORY_ENV]: result.ok && result.file ? result.file : '',
  };
}

/** 目录从创建起即 0700；Windows 忽略 POSIX 模式，权限语义未验证。 */
function ensurePrivateDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') fs.chmodSync(dir, 0o700);
}

/**
 * 提供方私有的原子写：临时文件用 'wx' + 0600 创建，写完 fsync，再换入。
 * 不复用 atomic-json 的默认 0644 临时文件语义，也不改它的全局行为。
 */
function writeSnapshotAtomic(file: string, payload: Buffer): void {
  const dir = path.dirname(file);
  ensurePrivateDir(dir);
  const tmp = file + '.tmp-' + Date.now() + '-' + randomBytes(4).toString('hex');
  let fd: number | undefined;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeFileSync(fd, payload);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    try {
      fs.renameSync(tmp, file);
    } catch {
      // Windows 目标被短暂占用时，先备份旧目标再换入；失败还原。
      const old = file + '.old-' + randomBytes(4).toString('hex');
      let saved = false;
      try {
        fs.renameSync(file, old);
        saved = true;
      } catch {
        // 目标原本不存在：直接换入。
      }
      try {
        fs.renameSync(tmp, file);
      } catch (err) {
        if (saved) {
          try { fs.renameSync(old, file); } catch { /* 尽力还原 */ }
        }
        throw err;
      }
      if (saved) {
        try { fs.rmSync(old, { force: true, maxRetries: 3 }); } catch { /* 残留由下次写入清扫 */ }
      }
    }
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* 已关闭/失败 */ }
    }
    try { fs.rmSync(tmp, { force: true }); } catch { /* rename 成功后不存在 */ }
  }
}

function stateFor(
  kind: SnapshotEntryKind,
  packageName: string | null,
  disabled: boolean,
  patchReliable: boolean,
  profileDir: string,
  source: SnapshotSource,
): { state: PluginState; enabled: boolean | null; disabled: boolean; installed: boolean | null; manifestPresent: boolean | null } {
  const installed = packageName ? installedFor(profileDir, packageName) : null;
  const manifestPresent = packageName ? manifestPresentFor(profileDir, packageName) : null;
  if (source === 'removed-only') {
    return { state: 'removed', enabled: false, disabled: true, installed, manifestPresent };
  }
  if (disabled) {
    return { state: 'disabled', enabled: false, disabled: true, installed, manifestPresent };
  }
  if (kind === 'plugin' && !patchReliable) {
    return { state: 'unknown', enabled: null, disabled: false, installed, manifestPresent };
  }
  if (packageName === null) {
    return { state: 'unknown', enabled: null, disabled: false, installed: null, manifestPresent: null };
  }
  if (installed === false) {
    return { state: 'missing', enabled: null, disabled: false, installed, manifestPresent };
  }
  if (installed !== true || manifestPresent !== true) {
    return { state: 'unknown', enabled: null, disabled: false, installed, manifestPresent };
  }
  return { state: 'enabled', enabled: true, disabled: false, installed, manifestPresent };
}

interface Candidate {
  key: string;
  profile: string;
  kind: SnapshotEntryKind;
  origin: PluginOrigin;
  packageName: string | null;
  declarationId: string;
  state: PluginState;
  enabled: boolean | null;
  disabled: boolean;
  installed: boolean | null;
  manifestPresent: boolean | null;
  source: SnapshotSource;
  conflict: boolean;
}

function addCandidate(list: Candidate[], candidate: Candidate): void {
  list.push(candidate);
}

function profileCandidates(
  dshHome: string,
  profileName: string,
  removedPlugins: string[] | undefined,
  errorCodes: Set<string>,
): { profile: SnapshotProfile; entries: SnapshotEntry[] } {
  const profileDir = path.join(dshHome, 'profiles', profileName);
  const profileState = profileStateOf(profileDir, errorCodes);
  const origin = originFor(profileName);
  const entries: SnapshotEntry[] = [];
  const summary: SnapshotProfile = {
    name: profileName,
    origin,
    profileState,
    parseError: null,
    configErrorCodes: [],
    entryCount: 0,
  };
  if (profileState !== 'present') {
    summary.configErrorCodes = [...errorCodes].sort();
    return { profile: summary, entries };
  }

  const manifest = readManifest(profileDir, errorCodes);
  const knownPackages = new Set<string>([...manifest.packages, ...manifest.bundles]);
  const patch = readPatchDeclarations(profileDir, knownPackages, errorCodes);
  summary.parseError = patch.parseError;
  const patchReliable = patch.parseError === null;

  const candidates: Candidate[] = [];
  for (const name of manifest.bundles) {
    const identity = stateFor('bundle', name, false, true, profileDir, 'bundle');
    addCandidate(candidates, {
      key: snapshotEntryKey(profileName, 'bundle', name, name),
      profile: profileName,
      kind: 'bundle',
      origin,
      packageName: name,
      declarationId: name,
      source: 'bundle',
      conflict: false,
      ...identity,
    });
  }
  for (const decl of patch.declarations) {
    const identity = stateFor('plugin', decl.packageName, decl.disabled, patchReliable, profileDir, 'patch');
    addCandidate(candidates, {
      key: snapshotEntryKey(profileName, 'plugin', decl.packageName, decl.rawId),
      profile: profileName,
      kind: 'plugin',
      origin,
      packageName: decl.packageName,
      declarationId: decl.rawId,
      source: 'patch',
      conflict: false,
      ...identity,
    });
  }

  // removed 语义只在显式传入时出现；先按完整包名精确匹配，再按唯一 patch id
  // 匹配；任何多义都只记冲突码，不猜归属。
  if (removedPlugins) {
    const byPackage = new Set(manifest.packages);
    for (const name of manifest.bundles) byPackage.add(name);
    const byCanonical = new Map<string, string[]>();
    for (const pkg of byPackage) {
      const canonical = canonicalBundleId(pkg);
      byCanonical.set(canonical, [...(byCanonical.get(canonical) ?? []), pkg]);
    }
    const byPatchId = new Map<string, PatchDecl[]>();
    for (const decl of patch.declarations) {
      byPatchId.set(decl.rawId, [...(byPatchId.get(decl.rawId) ?? []), decl]);
    }
    for (const rawId of removedPlugins) {
      if (!isSafeIdentifier(rawId)) {
        errorCodes.add('removed_entry_rejected');
        continue;
      }
      let packageName: string | null = null;
      if (byPackage.has(rawId)) {
        packageName = rawId;
      } else {
        const patched = byPatchId.get(rawId) ?? [];
        const patchPackages = new Set(patched.map((d) => d.packageName).filter((n): n is string => n !== null));
        if (patchPackages.size === 1) {
          packageName = [...patchPackages][0] as string;
        } else {
          const canonicalOwners = byCanonical.get(canonicalBundleId(rawId)) ?? [];
          if (canonicalOwners.length === 1) {
            packageName = canonicalOwners[0] as string;
          } else if (canonicalOwners.length > 1 || patchPackages.size > 1) {
            errorCodes.add('removed_id_ambiguous');
            continue;
          }
        }
      }
      const identity = stateFor('unknown', packageName, false, true, profileDir, 'removed-only');
      addCandidate(candidates, {
        key: snapshotEntryKey(profileName, 'unknown', packageName, rawId),
        profile: profileName,
        kind: 'unknown',
        origin,
        packageName,
        declarationId: rawId,
        source: 'removed-only',
        conflict: false,
        ...identity,
      });
    }
  }

  // 同一 key 的多个声明：状态一致时合并；不一致或包名无法识别时标 unknown/
  // conflict。匿名同 id 无法证明属于不同包，同样不猜。
  const grouped = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const list = grouped.get(candidate.key);
    if (list) list.push(candidate);
    else grouped.set(candidate.key, [candidate]);
  }
  const emitted: SnapshotEntry[] = [];
  for (const [key, list] of grouped) {
    const first = list[0] as Candidate;
    const comparable = list.map((c) => `${c.state}|${c.enabled}|${c.disabled}|${c.installed}|${c.manifestPresent}`);
    const conflict = first.packageName === null && list.length > 1
      || new Set(comparable).size > 1;
    if (conflict) errorCodes.add('entry_identity_conflict');
    const state: PluginState = conflict ? 'unknown' : first.state;
    const enabled = conflict ? null : first.enabled;
    emitted.push({
      key,
      profile: first.profile,
      kind: first.kind,
      origin: first.origin,
      packageName: first.packageName,
      declarationId: first.declarationId,
      name: first.packageName ?? first.declarationId,
      distributionClass: 'unknown' satisfies DistributionClass,
      state,
      enabled,
      disabled: conflict ? false : first.disabled,
      installed: first.installed,
      manifestPresent: first.manifestPresent,
      source: first.source,
      capability: 'unknown',
    });
  }
  entries.push(...emitted);
  summary.entryCount = entries.length;
  summary.configErrorCodes = [...errorCodes].sort();
  return { profile: summary, entries };
}

/** 枚举安全 profile 目录；不跟随符号链接，不读目录外内容。 */
function listProfileNames(dshHome: string, activeProfile: string, errorCodes: Set<string>): string[] {
  const root = path.join(dshHome, 'profiles');
  let names: string[] = [];
  try {
    const stat = fs.lstatSync(root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      errorCodes.add('profiles_root_unsafe');
    } else {
      names = fs.readdirSync(root)
        .filter((name) => PROFILE_NAME_PATTERN.test(name) && name !== '.' && name !== '..')
        .filter((name) => isSafeProfileName(name))
        .sort();
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') errorCodes.add('profiles_root_unreadable');
  }
  if (!names.includes(activeProfile)) names.push(activeProfile);
  names.sort();
  if (names.length > SNAPSHOT_MAX_PROFILES) {
    errorCodes.add('profiles_limit');
    names = names.slice(0, SNAPSHOT_MAX_PROFILES);
    if (!names.includes(activeProfile)) names[names.length - 1] = activeProfile;
    names.sort();
  }
  return names;
}

/**
 * 生成并原子写入一个 activeProfile 专属快照。
 * 失败（含写入失败/条目超限）返回 ok:false，调用方不得注入快照路径。
 */
export function writePluginInventorySnapshot(opts: SnapshotBuildOptions): SnapshotBuildResult {
  const dshHome = path.resolve(opts.dshHome);
  if (!isSafeProfileName(opts.activeProfile)) return { ok: false, errorCode: 'invalid_profile' };
  const root = path.join(dshHome, 'profiles');
  try {
    const stat = fs.statSync(root);
    if (!stat.isDirectory()) return { ok: false, errorCode: 'profiles_unreadable' };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      return { ok: false, errorCode: 'profiles_unreadable' };
    }
  }

  const globalErrors = new Set<string>();
  const profiles: SnapshotProfile[] = [];
  const entries: SnapshotEntry[] = [];
  const removed = opts.removedPlugins ? [...opts.removedPlugins].filter((id): id is string => typeof id === 'string') : undefined;
  for (const name of listProfileNames(dshHome, opts.activeProfile, globalErrors)) {
    const errors = new Set<string>();
    const result = profileCandidates(dshHome, name, removed, errors);
    result.profile.configErrorCodes = [...new Set([...globalErrors, ...errors])].sort();
    profiles.push(result.profile);
    entries.push(...result.entries);
    if (entries.length > SNAPSHOT_MAX_ENTRIES) return { ok: false, errorCode: 'entry_limit' };
  }
  entries.sort((a, b) => a.key.localeCompare(b.key));
  const snapshot: PluginInventorySnapshot = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    activeProfile: opts.activeProfile,
    profiles,
    entries,
  };
  // 上限以最终 UTF-8 落盘字节为准（缩进 + 结尾换行），不是紧凑 JSON。
  const payload = Buffer.from(JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
  if (payload.length > SNAPSHOT_MAX_JSON_BYTES) {
    return { ok: false, errorCode: 'snapshot_too_large' };
  }
  const configDir = path.resolve(opts.configDir ?? path.join(dshHome, 'desktop', 'qt'));
  const file = path.join(configDir, `plugin-inventory.${opts.activeProfile}.v1.json`);
  try {
    writeSnapshotAtomic(file, payload);
  } catch {
    return { ok: false, errorCode: 'write_failed' };
  }
  return { ok: true, file, snapshot };
}