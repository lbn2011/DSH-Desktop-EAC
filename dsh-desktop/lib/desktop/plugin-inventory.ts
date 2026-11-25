'use strict';

// t90：统一插件清单的只读数据源（跨 profile 清单方案第一步）。
//
// 设计裁决（t90 契约逐条落实）：
//   · 只读 —— 本模块只 fs.readFileSync，绝不 spawn 插件、监听端口、写任何
//     文件、读凭据/会话/settings（removedPlugins 由调用方显式传入）；
//   · 仅输出允许字段：id / name / origin / distributionClass / enabled /
//     disabled —— 路径、config、凭据一律不进返回值；
//   · 状态按 profile 隔离 —— 禁用声明只来自 <profileDir>/cordis.patch.yml
//     （顶层 id 行或 insert 内层的 disabled: true），bundle 清单只来自
//     <profileDir>/package.json 的 dsh.profile.bundles；不同 profile 互不影响；
//   · origin 三态 —— qt-desktop → native；web-desktop → web；其它一律
//     unknown（无可靠声明为未知，不猜）；
//   · distributionClass 只信注入的 registry 映射（PLUGIN_DISTRIBUTION_CLASSES
//     同形），未映射 → unknown；
//   · patch 不可解析 → parseError 如实上报，禁用状态视为不可靠：bundle 行
//     enabled 保守置 false，不伪造"已启用"。
//
// 依赖面刻意最小：只 import node 内建 + yaml（dsh 传递依赖，bundle-identity
// 同款方言）。不再 require companion-sync/plugin-ops——那两棵树带着
// updater/updCtx 运行时依赖，只读清单不需要它们。

import fs = require('node:fs');
import path = require('node:path');
import { parsePatchData } from '../bundle-identity';

/** 允许字段的权威清单 —— 与 tests/plugin-inventory.test.mjs 的白名单同步。 */
const ALLOWED_ROW_FIELDS = ['id', 'name', 'origin', 'distributionClass', 'enabled', 'disabled'] as const;

export type PluginOrigin = 'native' | 'web' | 'unknown';
export type DistributionClass = 'builtin' | 'recommended' | 'external' | 'unknown';

export interface PluginInventoryRow {
  id: string;
  name: string;
  origin: PluginOrigin;
  distributionClass: DistributionClass;
  enabled: boolean;
  disabled: boolean;
}

export interface PluginInventory {
  profileName: string;
  origin: PluginOrigin;
  plugins: PluginInventoryRow[];
  /** patch 无法解析时给出错误文本；正常为 null。 */
  parseError: string | null;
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

/** 入口 → origin。只有两个已知桌面入口有可靠声明，其余必须 unknown。 */
function originFor(profileName: string): PluginOrigin {
  if (profileName === 'qt-desktop') return 'native';
  if (profileName === 'web-desktop') return 'web';
  return 'unknown';
}

interface PatchDeclaration {
  id: string;
  name: string;
  disabled: boolean;
}

/** 从 patch 文本提取登记点（顶层 id 行 + insert 内层），仅记录 disabled。 */
function readPatchDeclarations(text: string): PatchDeclaration[] {
  const data = parsePatchData(text);
  const out: PatchDeclaration[] = [];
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
      out.push({
        id: row.id as string,
        name: typeof row.name === 'string' ? row.name : '',
        disabled: row.disabled === true,
      });
    }
  }
  return out;
}

function readProfileBundles(profileDir: string): string[] {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(profileDir, 'package.json'), 'utf8'));
    const bundles = manifest?.dsh?.profile?.bundles;
    if (!Array.isArray(bundles)) return [];
    return bundles.filter((name): name is string => typeof name === 'string' && name.length > 0);
  } catch {
    return [];
  }
}

/**
 * 唯一入口：收集一个 profile 的只读插件清单。
 * 全部状态来自 dshHome/profiles/<profileName> 自身文件；调用方不传
 * removedPlugins 时该语义完全缺席（不做任何全局回读）。
 */
export function collectProfilePlugins(o: CollectProfilePluginsOptions): PluginInventory {
  const origin = originFor(o.profileName);
  const profileDir = path.join(o.dshHome, 'profiles', o.profileName);
  const removed = new Set(o.removedPlugins || []);
  const classes = o.distributionClasses || {};

  let declarations: PatchDeclaration[] = [];
  let parseError: string | null = null;
  let patchReliable = true;
  try {
    declarations = readPatchDeclarations(fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8'));
  } catch (err) {
    // 区分「文件不存在（全新 profile，正常）」与「存在但解析失败（不可靠）」。
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'ENOENT') {
      parseError = String((err as Error).message || err);
      patchReliable = false;
    }
  }

  const byId = new Map<string, PluginInventoryRow>();
  const declare = (id: string, name: string, disabled: boolean): void => {
    if (!id || byId.has(id)) return;
    byId.set(id, {
      id,
      name: name || id,
      origin,
      distributionClass: (classes[id] as DistributionClass) || 'unknown',
      enabled: !disabled && !removed.has(id) && patchReliable,
      // patch 不可靠时 enabled 保守置 false（下方统一循环再兜底一次）。
      disabled: disabled || removed.has(id) || !patchReliable,
    });
  };

  for (const d of declarations) declare(d.id, d.name, d.disabled);
  for (const name of readProfileBundles(profileDir)) {
    if (!byId.has(name)) declare(name, name, false);
  }

  // patch 不可靠时 bundle 行保守置 disabled/enabled=false（不伪造可用）。
  if (!patchReliable) {
    for (const row of byId.values()) {
      row.enabled = false;
      row.disabled = true;
    }
  }

  // 字段白名单最终防线：即使后续维护者往 row 里加字段，也不允许泄漏。
  const plugins = Array.from(byId.values()).map((row) => {
    const clean: PluginInventoryRow = {
      id: row.id,
      name: row.name,
      origin: row.origin,
      distributionClass: row.distributionClass,
      enabled: row.enabled,
      disabled: row.disabled,
    };
    for (const key of Object.keys(row)) {
      if (!(ALLOWED_ROW_FIELDS as readonly string[]).includes(key)) {
        delete (row as unknown as Record<string, unknown>)[key];
      }
    }
    return clean;
  }).sort((a, b) => a.id.localeCompare(b.id));

  return { profileName: o.profileName, origin, plugins, parseError };
}
