'use strict';

/**
 * 原生 Qt 桌面入口的启动器（S1-A，t65）。
 *
 * 真实的启动链（与 `tauri-shell/sidecar/server.ts` 逐项对齐，只是不再需要
 * Rust 壳在场）：
 *
 *   用户命令 `node dsh-desktop/scripts/desktop-launch.js`
 *     → 本模块（Node 宿主：init proc/runtime-paths/profile/runtime-patches/boot-server）
 *     → boot-server 以**无 `--host/--port/--no-open`** 的参数拉起内核
 *     → 内核按 profile 装配 `@deepseek-ai/dsh-qt-app`
 *     → 插件自己的 HostBridgeService 拉起 Qt 二进制（stdio v1 握手）
 *
 * 这里**绝不直接 spawn Qt 二进制**：Qt 进程由插件持有，这样握手、超时、
 * 退出回收都只有一条实现（t54/t57 已实测）。
 *
 * 载荷必须来自 t53/t62 的产物锁与 `vendor/qt` 缓存（`fetch-qt` 校验过的
 * size+sha256）；缺件时只提示，不启动 Qt、也不自动开监听。
 */

import fs = require('node:fs');
import os = require('node:os');
import path = require('node:path');

import * as qt from './qt-desktop';
import { DSH_QT_PLUGIN_INVENTORY_ENV, writePluginInventorySnapshot } from './plugin-inventory-snapshot';

type Log = (tag: string, message: string) => void;

const APP_ROOT = path.resolve(__dirname, '..', '..');

/** 原生 Qt 入口使用的 profile 名（与 WebUI 回退的 web-desktop 分开）。 */
export const QT_PROFILE_NAME = 'qt-desktop';
/** Qt profile 的 bundle 清单：只要官方 base（不含会挂 Web 运行时的 web-app）。 */
export const QT_PROFILE_BUNDLES = ['@deepseek-ai/dsh-base'];

export interface DesktopLaunchOptions {
  /** 应用根（含 scripts/、node_modules/、vendor/）。默认本仓库 dsh-desktop/。 */
  root?: string;
  /** DSH home；默认 `$DSH_HOME` 或 `~/.dsh`。 */
  home?: string;
  /** 桌面用户数据目录（settings.json 所在）；默认取 platform 模块的解析值。 */
  userDataDir?: string;
  /** profile 名；默认 `web-desktop`。 */
  profileName?: string;
  /** 产物缓存根；默认 `<root>/vendor/qt`。 */
  cacheDir?: string;
  /** 覆盖内置 Node 运行时（开发态缺 `vendor/node` 时用）。 */
  nodeExe?: string;
  /** EAC 自有诊断插件（绝对路径），仅取证用。 */
  probeFile?: string;
  /** 额外 `--patch` overlay。 */
  overlays?: string[];
  /** 等内核就绪的超时（毫秒）。 */
  timeoutMs?: number;
  /** Qt 入口的就绪宽限期（毫秒）。 */
  qtGraceMs?: number;
  log?: Log;
}

export interface DesktopLaunchPlan {
  entry: 'web' | 'qt' | 'prompt';
  reason: string;
  /** 给用户看的一句话（缺件时含补救命令）。 */
  message: string;
  root: string;
  cacheDir: string;
  home: string;
  userDataDir: string;
  settingsFile: string;
  profileName: string;
  profileDir: string;
  appBinary: string;
  addonPath: string;
  pluginTarball: string;
  probeFile: string;
  diagnosis: qt.QtArtifactDiagnosis;
}

export interface DesktopLaunchProfile {
  profileDir: string;
  plugin: qt.QtPluginInstallResult;
  patch: qt.QtPatchSeedResult;
}

export interface DesktopLaunchResult {
  entry: 'web' | 'qt' | 'prompt';
  webUrl: string;
  port: number;
  plan: DesktopLaunchPlan;
  profile: DesktopLaunchProfile | null;
}

/** settings.json 读法（与 sidecar/updater 同文件同语义：读不到就是 {}）。 */
export function readDesktopSettings(file: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, unknown>;
  } catch {
    return {};
  }
}

function writeDesktopSettings(file: string, value: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

/**
 * 内置 Node 运行时的解析。打包态必须用随包 node（与 runtime-paths 一致）；
 * 开发态没有 `vendor/node`，退回当前解释器并把这件事说清楚——否则用户只会
 * 看到 boot-server 的「找不到内置 Node 运行时」。
 */
export function resolveNodeExe(root: string, log?: Log): string {
  const name = process.platform === 'win32' ? 'node.exe' : 'node';
  const bundled = path.join(root, 'vendor', 'node', name);
  if (fs.existsSync(bundled)) return bundled;
  (log ?? (() => {}))('entry', `未找到内置 Node 运行时（${bundled}），开发态回退到当前解释器 ${process.execPath}`);
  return process.execPath;
}

/** 只做判定与路径解析，不写盘、不起进程。 */
export function planDesktopLaunch(opts: DesktopLaunchOptions = {}): DesktopLaunchPlan {
  const root = opts.root ? path.resolve(opts.root) : APP_ROOT;
  const cacheDir = opts.cacheDir ? path.resolve(opts.cacheDir) : qt.qtArtifactCacheDir(root);
  const home = opts.home ? path.resolve(opts.home) : (process.env.DSH_HOME || path.join(os.homedir(), '.dsh'));
  const userDataDir = opts.userDataDir ? path.resolve(opts.userDataDir) : path.join(home, 'desktop');
  const settingsFile = path.join(userDataDir, 'settings.json');
  const settings = readDesktopSettings(settingsFile);
  const diagnosis = qt.diagnoseQtArtifacts({ root, cacheDir });
  const decision = qt.desktopEntryFor({ settings, env: process.env, diagnosis });
  // 原生 Qt 入口用独立 profile：官方 `@deepseek-ai/dsh-web-app` bundle 会挂 Web
  // 运行时（webserver / webServer 服务），那会凭空监听回环端口，违背「默认无
  // WebUI」。WebUI 回退入口仍用默认的 web-desktop profile。
  const resolvedProfileName = opts.profileName ?? (decision.entry === 'qt' ? QT_PROFILE_NAME : 'web-desktop');
  const profileDir = path.join(home, 'profiles', resolvedProfileName);

  let appBinary = '';
  let addonPath = '';
  let pluginTarball = '';
  let message: string;
  if (decision.entry === 'qt' && diagnosis.ok) {
    appBinary = diagnosis.app.path;
    addonPath = diagnosis.addon.path;
    pluginTarball = diagnosis.plugin.path;
    // t73 F-3：首次启动（没有入口偏好）走的是默认决策，文案要说清「默认」与
    // 逃生门，否则用户不知道 WebUI 还在、也不知道怎么切回去。
    message = decision.reason === 'qt-first-run'
      ? `首次启动，默认使用原生 Qt 入口（内核不监听 WebUI）：app=${appBinary} addon=${addonPath} plugin=${pluginTarball}`
        + `\n如需 WebUI：` + `${qt.QT_FALLBACK_ENV}=web 或设置 qtDesktop.fallback="web"`
      : `原生 Qt 入口（内核不监听 WebUI）：app=${appBinary} addon=${addonPath} plugin=${pluginTarball}`;
  } else if (decision.entry === 'prompt') {
    const problems = diagnosis.ok ? [] : diagnosis.problems.map((p) => `${p.id}: ${p.expectedPath}（${p.reason}）`);
    const remedy = diagnosis.ok ? '' : diagnosis.remedy;
    message = `Qt 载荷不全（${decision.reason}）：不启动 Qt，也不自动开监听。`
      + (remedy ? `\n补救：${remedy}` : '')
      + (problems.length ? `\n缺项：\n- ${problems.join('\n- ')}` : '');
  } else if (decision.reason === 'web-fallback') {
    message = '已按设置/环境显式回退到 WebUI（会监听回环端口）';
  } else {
    message = `用户显式关闭了原生 Qt 入口（${decision.reason}）：改用 WebUI（会监听回环端口）。`
      + `要回原生请设置 qtDesktop.enabled=true 或 ${qt.QT_DESKTOP_ENV}=1`;
  }

  return {
    entry: decision.entry,
    reason: decision.reason,
    message,
    root,
    cacheDir,
    home,
    userDataDir,
    settingsFile,
    profileName: resolvedProfileName,
    profileDir,
    appBinary,
    addonPath,
    pluginTarball,
    probeFile: opts.probeFile ? path.resolve(opts.probeFile) : '',
    diagnosis,
  };
}

/**
 * 把已校验的插件包装进 profile，并播种受管 patch 块。
 *
 * 只碰两样东西：`<profileDir>/node_modules/@deepseek-ai/dsh-qt-app`（摘要钉住
 * 的 tarball）与 `cordis.patch.yml` 里自有定界块（块外用户行逐字保留）。
 */
export function applyQtProfile(plan: DesktopLaunchPlan, profileDir: string = plan.profileDir): DesktopLaunchProfile {
  if (plan.entry !== 'qt' || !plan.diagnosis.ok) {
    throw new Error(`applyQtProfile 需要 qt 入口与可用载荷（当前 ${plan.entry}/${plan.diagnosis.ok ? 'ok' : plan.diagnosis.code}）`);
  }
  const diagnosis = plan.diagnosis;
  fs.mkdirSync(profileDir, { recursive: true });
  const plugin = qt.installQtPlugin({
    tarball: plan.pluginTarball,
    profileDir,
    expectedSha256: diagnosis.plugin.sha256,
  });
  const configDir = path.join(plan.userDataDir, 'qt');
  const hostEnv: Record<string, string> = {
    ...qt.qtDesktopSettings(readDesktopSettings(plan.settingsFile)).hostEnv,
    [qt.QT_APP_BINARY_ENV]: plan.appBinary,
    [qt.QT_NAPI_PATH_ENV]: plan.addonPath,
    DSH_QT_CONFIG_DIR: configDir,
  };
  // t106：只读快照先于受管 patch 写入。失败时不注入路径；下一次成功启动才
  // 让消费端看到它。Qt 0.1.0 暂不读取该变量，不影响既有启动。
  const snapshot = writePluginInventorySnapshot({
    dshHome: plan.home,
    activeProfile: plan.profileName,
    configDir,
  });
  if (snapshot.ok && snapshot.file) {
    hostEnv[DSH_QT_PLUGIN_INVENTORY_ENV] = snapshot.file;
  }
  const entry = qt.renderQtPatchEntry({
    appBinary: plan.appBinary,
    addonPath: plan.addonPath,
    hostEnv,
    autoLaunch: true,
    ...(plan.probeFile ? { probeFile: plan.probeFile } : {}),
  });
  const patch = qt.ensureQtDesktopPatch({ profileDir, entry });
  return { profileDir, plugin, patch };
}

/**
 * 真实启动：初始化宿主模块 → 播种 profile → 由 boot-server 拉起内核。
 *
 * 返回后内核（以及 Qt）仍在运行；调用方负责在退出时 `stopDesktopLaunch()`。
 */
export async function runDesktopLaunch(opts: DesktopLaunchOptions = {}): Promise<DesktopLaunchResult> {
  const log: Log = opts.log ?? ((tag, message) => { process.stdout.write(`[${tag}] ${message}\n`); });
  const platformMod = require('./platform') as typeof import('./platform');
  const userDataDir = opts.userDataDir ? path.resolve(opts.userDataDir) : platformMod.createDesktopPlatform().userDataDir();
  const plan = planDesktopLaunch({ ...opts, userDataDir });
  log('entry', `入口决策 ${plan.entry}（${plan.reason}）`);
  log('entry', plan.message);
  if (plan.entry === 'prompt') {
    // 载荷不全：不启动内核、不开监听（这是「默认无 WebUI」的另一半）。
    return { entry: 'prompt', webUrl: '', port: 0, plan, profile: null };
  }

  const procMod = require('./proc') as typeof import('./proc');
  const pathsMod = require('./runtime-paths') as typeof import('./runtime-paths');
  const profileMod = require('./profile') as typeof import('./profile');
  const runtimePatchesMod = require('./runtime-patches') as typeof import('./runtime-patches');
  const fullComposition = require('./full-composition') as typeof import('./full-composition');
  const bootMod = require('./boot-server') as typeof import('./boot-server');

  const home = plan.home;
  const nodeExe = opts.nodeExe ? path.resolve(opts.nodeExe) : resolveNodeExe(plan.root, log);
  const getDshHome = (): string => home;
  const quitting = { value: false };

  // ---- 宿主模块注入（与 tauri-shell/sidecar/server.ts 同序同面）----
  procMod.init({ log, getDshHome, getDesktopProfile: profileMod.desktopProfile });
  pathsMod.init({
    log,
    getUserDataDir: () => userDataDir,
    isPackaged: () => Boolean(process.env.DSH_RESOURCE_ROOT),
    resourcesPath: () => process.env.DSH_RESOURCE_ROOT || '',
    platform: process.platform,
  });
  if (plan.entry === 'qt') {
    profileMod.init({ log, getDshHome, profileName: () => plan.profileName, bundles: () => QT_PROFILE_BUNDLES });
  } else {
    profileMod.init({ log, getDshHome });
  }
  runtimePatchesMod.init({ log, getDshHome, getUserDataDir: () => userDataDir });

  // profile 播种：官方模板（缺 full-pack 时退化为最小模板）+ 宿主闭包 junction，
  // 保证插件从 profile 解析到的 cordis 就是宿主这一个（不留第二个 Cordis）。
  profileMod.ensureDesktopProfileInit();
  fullComposition.bindFullHostClosure(home, plan.root);
  const profileDir = profileMod.desktopProfileDir();
  if (profileDir !== plan.profileDir) log('entry', `profile 目录以模块解析为准：${profileDir}`);

  let profile: DesktopLaunchProfile | null = null;
  if (plan.entry === 'qt') {
    profile = applyQtProfile(plan, profileDir);
    log('entry', `插件 ${profile.plugin.reason} → ${profile.plugin.target}（${profile.plugin.name}@${profile.plugin.version}）`);
    log('entry', `受管 patch 块 ${profile.patch.reason}`);
  }

  const ctx: import('./boot-server').BootServerCtx = {
    log,
    getUserDataDir: () => userDataDir,
    getDesktopProfile: profileMod.desktopProfile,
    desktopProfileDir: () => profileMod.desktopProfileDir(),
    nodeExe: () => nodeExe,
    dshBin: () => pathsMod.dshBin(),
    dshCli: () => pathsMod.dshCli(),
    loadSettings: () => readDesktopSettings(plan.settingsFile) as { webPort?: number } & Record<string, unknown>,
    saveSettings: (settings: { webPort?: number } & Record<string, unknown>) => { writeDesktopSettings(plan.settingsFile, settings); },
    isQuitting: () => quitting.value,
    requiredWebPort: () => {
      const value = readDesktopSettings(plan.settingsFile).webPort;
      return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
    },
  };
  if (plan.entry === 'qt') {
    const qtCtx = ctx as import('./boot-server').BootServerCtx & { desktopEntry?: () => 'web' | 'qt'; qtEntryGraceMs?: () => number | undefined };
    qtCtx.desktopEntry = () => 'qt';
    qtCtx.qtEntryGraceMs = () => opts.qtGraceMs ?? 8000;
  }
  bootMod.init(ctx);

  const started = await bootMod.startAndWait(opts.overlays ?? [], opts.timeoutMs ?? 120000) as { webUrl: string; port: number; entry?: string };
  return {
    entry: plan.entry,
    webUrl: started.webUrl,
    port: started.port,
    plan,
    profile,
  };
}

/** 停内核并等它（以及 Qt 子进程）退出。 */
export async function stopDesktopLaunch(): Promise<void> {
  const bootMod = require('./boot-server') as typeof import('./boot-server');
  await (bootMod.stopServer as () => Promise<void>)();
}

export function desktopLaunchState(): { running: boolean; webUrl: string } {
  const bootMod = require('./boot-server') as typeof import('./boot-server');
  return bootMod.state();
}
