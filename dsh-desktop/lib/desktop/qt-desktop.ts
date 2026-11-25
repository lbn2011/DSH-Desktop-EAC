'use strict';

// 原生 Qt 桌面入口的装配件（Phase 3；ADR 0002 L2 业务服务层）。
//
// 职责边界（t54 实测结论，勿越界重写）：
//   - Qt 子进程的拉起、stdio 帧泵、握手（hello/hello.ack）、请求超时与退出
//     回收，全部由 Qt 插件自带的 HostBridgeService 负责（src/host/*）。EAC
//     不再实现第二套 bridge。
//   - EAC 只做三件事：①按 t53 的固定产物锁解析/校验 app+addon ②把插件行播种
//     进桌面 profile（含宿主闭包，保证只有一份 Cordis）③以「无 WebUI」方式
//     启动内核（不传 --host/--port/--no-open）。
//
// 为什么必须有播种：t52/t54 实测内核按 profile 的 cordis.patch.yml 装配插件，
// 而 Qt 包没有 `dsh.bundle` 字段，写进 `dsh.profile.bundles` 会被内核跳过
// （`declares no dsh.bundle in its package.json`）；只能用 patch 的 insert 行。
//
// 为什么必须走宿主闭包：patch 行里的包名由内核按 profile 的模块解析查找，若
// 插件自带一份 @deepseek-ai/cordis 就会得到第二个 Context/Service 身份，
// `ctx.get('qtRenderer')` 与宿主互不可见（t52 首错逐字：Cannot find package
// '@deepseek-ai/cordis' imported from .../qtpkg/lib/index.js）。播种只写 patch
// 行，包物化与闭包 junction 仍由 t53 的 fetch-qt 与既有 bindFullHostClosure
// 负责。

import fs = require('node:fs');
import path = require('node:path');
import crypto = require('node:crypto');
import cp = require('node:child_process');
import { APP_ROOT } from './runtime-paths';

/** t53 的产物锁与缓存布局（脚本与锁由 t53 交付，本模块只读）。 */
export const QT_LOCK_RELATIVE = path.join('scripts', 'qt-artifacts.lock.json');
export const QT_CACHE_RELATIVE = path.join('vendor', 'qt');

/** 受管 patch 块的定界标记：块内由本模块整段替换，块外一字不动。 */
export const QT_PATCH_BEGIN = '# >>> eac-qt-desktop (managed by dsh-desktop; edits inside this block are overwritten) >>>';
export const QT_PATCH_END = '# <<< eac-qt-desktop <<<';
/** 插件在 patch 里的 id（与 Qt 包名区分：id 是装配单元名）。 */
export const QT_PLUGIN_ID = 'dsh-qt-app';
export const QT_PLUGIN_NAME = '@deepseek-ai/dsh-qt-app';

export const QT_DESKTOP_ENV = 'DSH_EAC_QT_DESKTOP';
export const QT_FALLBACK_ENV = 'DSH_EAC_QT_FALLBACK';
export const QT_APP_BINARY_ENV = 'DSH_QT_APP_BINARY';
export const QT_NAPI_PATH_ENV = 'DSH_QT_NAPI_PATH';

export interface QtArtifact {
  id: string;
  platform: string;
  kind: string;
  file: string;
  size: number;
  sha256: string;
  stagedPath?: string;
  artifactName?: string;
}

export interface QtArtifactLock {
  schemaVersion: number;
  provenance?: Record<string, unknown>;
  platforms?: Record<string, {status?: string; reason?: string}>;
  artifacts: QtArtifact[];
}

export interface QtArtifactRef {
  id: string;
  kind: string;
  path: string;
  size: number;
  sha256: string;
}

export interface QtArtifactProblem {
  id: string;
  expectedPath: string;
  reason: string;
  size?: number;
  sha256?: string;
}

export type QtArtifactDiagnosis =
  | {
      ok: true;
      platform: string;
      cacheDir: string;
      app: QtArtifactRef;
      addon: QtArtifactRef;
      /** 可安装的 JS 插件包（npm tarball）——入口装配的另一半载荷。 */
      plugin: QtArtifactRef;
      lock: QtArtifactLock;
    }
  | {
      ok: false;
      platform: string;
      cacheDir: string;
      code:
        | 'lock-missing'
        | 'lock-invalid'
        | 'platform-unavailable'
        | 'artifact-missing'
        | 'artifact-corrupt'
        | 'plugin-missing';
      reason: string;
      remedy: string;
      problems: QtArtifactProblem[];
    };

export interface QtDesktopSettings {
  enabled: boolean;
  fallback: 'web' | 'qt';
  probeFile: string;
  hostEnv: Record<string, string>;
}

/** 锁里的平台键：linux-x64 / windows-x64 / macos-arm64（与 t53 一致）。 */
export function hostQtPlatform(platform: string = process.platform, arch: string = process.arch): string {
  const os = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'macos' : platform;
  const cpu = arch === 'arm64' ? 'arm64' : 'x64';
  return `${os}-${cpu}`;
}

export function qtLockPath(root: string = APP_ROOT): string {
  return path.join(root, QT_LOCK_RELATIVE);
}

export function qtArtifactCacheDir(root: string = APP_ROOT): string {
  return path.join(root, QT_CACHE_RELATIVE);
}

/** t53 的缓存路径布局：<cache>/<platform>/<kind>/<file>。 */
export function qtArtifactCachePath(cacheDir: string, artifact: QtArtifact): string {
  return path.join(cacheDir, artifact.platform, artifact.kind, artifact.file);
}

export function readQtArtifactLock(root: string = APP_ROOT): QtArtifactLock {
  const file = qtLockPath(root);
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`找不到 Qt 产物锁 ${file}（t53 的 fetch-qt 应已随仓交付）: ${String((err as Error).message || err)}`);
  }
  const parsed = JSON.parse(raw) as QtArtifactLock;
  if (!parsed || !Array.isArray(parsed.artifacts)) {
    throw new Error(`Qt 产物锁格式无效（缺 artifacts 数组）: ${file}`);
  }
  return parsed;
}

export function sha256File(file: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(file));
  return hash.digest('hex');
}

interface InspectResult {
  ref?: QtArtifactRef;
  problem?: QtArtifactProblem;
  corrupt?: boolean;
}

function inspectArtifact(cacheDir: string, artifact: QtArtifact, verify: boolean): InspectResult {
  const expectedPath = qtArtifactCachePath(cacheDir, artifact);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(expectedPath);
  } catch {
    return { problem: { id: artifact.id, expectedPath, reason: 'missing', size: artifact.size, sha256: artifact.sha256 } };
  }
  // 缓存是运行期可写目录：符号链接一律不认（与 t53 prepareCache 的拒绝策略一致）。
  if (stat.isSymbolicLink()) {
    return { problem: { id: artifact.id, expectedPath, reason: 'symlink', size: artifact.size, sha256: artifact.sha256 }, corrupt: true };
  }
  if (!stat.isFile()) {
    return { problem: { id: artifact.id, expectedPath, reason: 'not-a-file', size: artifact.size, sha256: artifact.sha256 }, corrupt: true };
  }
  if (stat.size !== artifact.size) {
    return {
      problem: { id: artifact.id, expectedPath, reason: `size ${stat.size} != ${artifact.size}`, size: artifact.size, sha256: artifact.sha256 },
      corrupt: true,
    };
  }
  if (verify) {
    const digest = sha256File(expectedPath);
    if (digest !== artifact.sha256) {
      return {
        problem: { id: artifact.id, expectedPath, reason: `sha256 ${digest} != ${artifact.sha256}`, size: artifact.size, sha256: artifact.sha256 },
        corrupt: true,
      };
    }
  }
  return { ref: { id: artifact.id, kind: artifact.kind, path: expectedPath, size: artifact.size, sha256: artifact.sha256 } };
}

export interface QtDiagnoseOptions {
  root?: string;
  platform?: string;
  arch?: string;
  cacheDir?: string;
  /** 关掉 sha256 全量校验（大文件场景），默认开启。 */
  verify?: boolean;
}

/**
 * 解析并校验「跑得起来的入口」所需的两件产物：app（Qt 可执行）与 addon
 * （qt-bridge.node）。归档包（tar.gz/zip/nsis）不参与入口判定——它们只用于
 * 分发与更新，缺了不影响启动，但会在 problems 里如实列出。
 */
export function diagnoseQtArtifacts(opts: QtDiagnoseOptions = {}): QtArtifactDiagnosis {
  const root = opts.root ?? APP_ROOT;
  const platform = opts.platform ?? hostQtPlatform(opts.platform, opts.arch);
  const cacheDir = opts.cacheDir ?? qtArtifactCacheDir(root);
  const verify = opts.verify !== false;
  const remedy = `node scripts/fetch-qt.mjs --source <staged-artifacts> --cache ${cacheDir}`;

  let lock: QtArtifactLock;
  try {
    lock = readQtArtifactLock(root);
  } catch (err) {
    return {
      ok: false,
      platform,
      cacheDir,
      code: 'lock-missing',
      reason: String((err as Error).message || err),
      remedy,
      problems: [],
    };
  }

  const status = lock.platforms?.[platform];
  if (status && status.status && status.status !== 'verified') {
    return {
      ok: false,
      platform,
      cacheDir,
      code: 'platform-unavailable',
      reason: `${platform} 在产物锁里标记为 ${status.status}${status.reason ? `（${status.reason}）` : ''}`,
      remedy: `在 ${platform} 上跑完 CI 并更新 ${QT_LOCK_RELATIVE}，或改用 WebUI 回退`,
      problems: [],
    };
  }

  const wanted = lock.artifacts.filter((a) => a.platform === platform && (a.kind === 'app' || a.kind === 'addon'));
  if (wanted.length !== 2) {
    return {
      ok: false,
      platform,
      cacheDir,
      code: 'lock-invalid',
      reason: `${platform} 的 app/addon 条目数应为 2，实际 ${wanted.length}`,
      remedy,
      problems: [],
    };
  }

  // 可安装的 JS 插件包是入口的另一半载荷：锁里没有它就没有可装配的插件，
  // 这不是「缓存坏了」，而是「发布载荷还没产出」，故单独编码并给出补法。
  const pluginEntry = lock.artifacts.find((a) => a.platform === platform && a.kind === 'plugin');
  if (!pluginEntry) {
    return {
      ok: false,
      platform,
      cacheDir,
      code: 'plugin-missing',
      reason: `${platform} 的产物锁里没有 kind: plugin 的可安装插件包（内核 profile 需要它才能装配 Qt 入口）`,
      remedy: `由独立 app 仓 CI 的 npm pack 工件补齐，并把条目写进 ${QT_LOCK_RELATIVE}；${remedy}`,
      problems: [
        {
          id: `${platform}-plugin`,
          expectedPath: path.join(cacheDir, platform, 'plugin'),
          reason: 'missing from lock',
        },
      ],
    };
  }

  const problems: QtArtifactProblem[] = [];
  const refs: QtArtifactRef[] = [];
  let corrupt = false;
  for (const artifact of [...wanted, pluginEntry]) {
    const result = inspectArtifact(cacheDir, artifact, verify);
    if (result.problem) problems.push(result.problem);
    if (result.corrupt) corrupt = true;
    if (result.ref) refs.push(result.ref);
  }
  if (problems.length > 0) {
    // 插件包缺失单独编码：它决定「能不能装配入口」，与「缓存里有没有二进制」
    // 是两件事，前端提示与补救动作也不同。
    // 分类以「缺的是哪一类」为准：app/addon 缺 → artifact-missing（连宿主二进制
    // 都没有）；只有插件包缺 → plugin-missing（二进制在、可装配的插件包没产出）。
    const binaryMissing = problems.some((p) => !p.id.includes('plugin'));
    return {
      ok: false,
      platform,
      cacheDir,
      code: corrupt ? 'artifact-corrupt' : binaryMissing ? 'artifact-missing' : 'plugin-missing',
      reason: `${problems.length} 件 Qt 产物不可用：${problems.map((p) => `${p.id}(${p.reason})`).join(', ')}`,
      remedy,
      problems,
    };
  }
  const app = refs.find((r) => r.kind === 'app')!;
  const addon = refs.find((r) => r.kind === 'addon')!;
  const plugin = refs.find((r) => r.kind === 'plugin')!;
  return { ok: true, platform, cacheDir, app, addon, plugin, lock };
}

/** settings.qtDesktop 归一化（未知值一律按默认：启用判定交给调用方）。 */
export function qtDesktopSettings(settings: Record<string, unknown> | undefined | null): QtDesktopSettings {
  const raw = settings && typeof settings === 'object' ? (settings as Record<string, unknown>).qtDesktop : undefined;
  const bag = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const hostEnvRaw = bag.hostEnv && typeof bag.hostEnv === 'object' ? (bag.hostEnv as Record<string, unknown>) : {};
  const hostEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(hostEnvRaw)) {
    if (typeof value === 'string') hostEnv[key] = value;
  }
  return {
    enabled: bag.enabled === true,
    fallback: bag.fallback === 'web' ? 'web' : 'qt',
    probeFile: typeof bag.probeFile === 'string' ? bag.probeFile : '',
    hostEnv,
  };
}

/**
 * 用户的入口偏好状态（t73 F-1）。
 *
 *   - `explicit-on`  —— 环境变量 =1，或 settings 里 `qtDesktop.enabled === true`
 *   - `explicit-off` —— 环境变量 =0，或 settings 里 `qtDesktop.enabled === false`
 *   - `unset`        —— 没有任何 `qtDesktop` 配置（首次启动 / 旧安装升级）
 *
 * 关键区别：`unset` 不等于 `explicit-off`。旧实现把两者压成同一个 false，
 * 于是「从没选过」被当成「选了 Web」，默认就开监听端口。
 */
export type QtDesktopState = 'explicit-on' | 'explicit-off' | 'unset';

export function qtDesktopState(settings: Record<string, unknown> | undefined | null, env: NodeJS.ProcessEnv = process.env): QtDesktopState {
  if (env[QT_DESKTOP_ENV] === '1') return 'explicit-on';
  if (env[QT_DESKTOP_ENV] === '0') return 'explicit-off';
  const raw = settings && typeof settings === 'object' ? (settings as Record<string, unknown>).qtDesktop : undefined;
  if (!raw || typeof raw !== 'object') return 'unset';
  const enabled = (raw as Record<string, unknown>).enabled;
  if (enabled === true) return 'explicit-on';
  if (enabled === false) return 'explicit-off';
  return 'unset';
}

export function qtDesktopEnabled(settings: Record<string, unknown> | undefined | null, env: NodeJS.ProcessEnv = process.env): boolean {
  return qtDesktopState(settings, env) === 'explicit-on';
}

export function qtWebFallbackRequested(settings: Record<string, unknown> | undefined | null, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env[QT_FALLBACK_ENV] === 'web') return true;
  return qtDesktopSettings(settings).fallback === 'web';
}

export interface DesktopEntryDecision {
  /** `prompt` = 载荷不全（默认入口或显式启用都算）：只提示、不起 Qt、也不自动开监听。 */
  entry: 'web' | 'qt' | 'prompt';
  reason: string;
  diagnosis?: QtArtifactDiagnosis | undefined;
}

/**
 * 入口决策（t73 F-2）。
 *
 * 优先级：
 *   1. 显式要求 Web 回退（env `DSH_EAC_QT_FALLBACK=web` 或 settings.fallback）
 *      → `web`（会监听回环端口，这是用户自己选的）
 *   2. 用户**显式**关掉（`explicit-off`）→ `web`（`qt-disabled`）
 *   3. 载荷不全 → `prompt`：只提示、不起 Qt、也不自动开监听
 *   4. 其余（`unset` 首次启动 / `explicit-on`）→ `qt`
 *
 * 也就是说默认（从没配过）走原生 Qt 入口、内核零监听；只有用户显式选 Web
 * 才会有监听端口。
 */
export function desktopEntryFor(opts: {
  settings?: Record<string, unknown> | null;
  env?: NodeJS.ProcessEnv;
  diagnosis?: QtArtifactDiagnosis;
} = {}): DesktopEntryDecision {
  const env = opts.env ?? process.env;
  const settings = opts.settings ?? {};
  const diagnosis = opts.diagnosis;
  if (qtWebFallbackRequested(settings, env)) return { entry: 'web', reason: 'web-fallback', diagnosis };
  const state = qtDesktopState(settings, env);
  if (state === 'explicit-off') return { entry: 'web', reason: 'qt-disabled', diagnosis };
  if (diagnosis && !diagnosis.ok) {
    // 载荷不全：不自动退回 WebUI（那会凭空多一个监听端口，违背「默认无
    // WebUI」）。调用方据 prompt 提示用户，用户显式选 Web 才走 fallback。
    return { entry: 'prompt', reason: `qt-unavailable:${diagnosis.code}`, diagnosis };
  }
  if (state === 'unset') return { entry: 'qt', reason: 'qt-first-run', diagnosis };
  return { entry: 'qt', reason: 'qt-enabled', diagnosis };
}

function yamlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export interface QtPatchEntryOptions {
  appBinary: string;
  addonPath: string;
  hostEnv?: Record<string, string>;
  /** 诊断插件（EAC 自有，绝对路径）；只给测试/取证用。 */
  probeFile?: string;
  /** 关掉自动拉起（宿主自行 launch）时设 false。 */
  autoLaunch?: boolean;
}

/** 生成受管 patch 块文本（含定界标记，行尾统一 \n）。 */
export function renderQtPatchEntry(opts: QtPatchEntryOptions): string {
  const lines: string[] = [];
  lines.push(QT_PATCH_BEGIN);
  lines.push('- insert:');
  lines.push(`    - id: ${QT_PLUGIN_ID}`);
  lines.push(`      name: ${yamlString(QT_PLUGIN_NAME)}`);
  lines.push('      config:');
  lines.push(`        autoLaunch: ${opts.autoLaunch === false ? 'false' : 'true'}`);
  lines.push('        autoStartEventLoop: true');
  lines.push(`        appBinary: ${yamlString(opts.appBinary)}`);
  lines.push(`        napiPath: ${yamlString(opts.addonPath)}`);
  const hostEnv = opts.hostEnv ?? {};
  const keys = Object.keys(hostEnv).sort();
  if (keys.length > 0) {
    lines.push('        hostEnv:');
    for (const key of keys) lines.push(`          ${key}: ${yamlString(hostEnv[key]!)}`);
  }
  if (opts.probeFile) {
    lines.push('    - id: eac-qt-entry-probe');
    lines.push(`      name: ${yamlString(opts.probeFile)}`);
  }
  lines.push(QT_PATCH_END);
  return lines.join('\n') + '\n';
}

export interface QtPatchSeedResult {
  changed: boolean;
  reason: 'created' | 'appended' | 'updated' | 'unchanged' | 'foreign-entry';
  file: string;
}

/**
 * 幂等播种：只认自己那一段定界块。
 *   - 文件不存在 → 新建（created）
 *   - 已有同名块且内容一致 → 不动（unchanged，用户的其余设置全部保留）
 *   - 已有同名块但内容不同 → 只替换块内（updated）
 *   - 没有本模块的块、但用户自己写了 `id: dsh-qt-app` → 不碰（foreign-entry）
 *   - 其余情况 → 追加到文件末尾（appended）
 */
export function ensureQtDesktopPatch(opts: { profileDir: string; entry: string }): QtPatchSeedResult {
  const file = path.join(opts.profileDir, 'cordis.patch.yml');
  const entry = opts.entry.endsWith('\n') ? opts.entry : `${opts.entry}\n`;
  let current = '';
  let exists = true;
  try {
    current = fs.readFileSync(file, 'utf8');
  } catch {
    exists = false;
  }
  if (!exists) {
    fs.mkdirSync(opts.profileDir, { recursive: true });
    writeAtomic(file, entry);
    return { changed: true, reason: 'created', file };
  }
  const beginAt = current.indexOf(QT_PATCH_BEGIN);
  const endAt = current.indexOf(QT_PATCH_END);
  if (beginAt !== -1 && endAt !== -1 && endAt > beginAt) {
    const blockEnd = endAt + QT_PATCH_END.length + (current.slice(endAt + QT_PATCH_END.length).startsWith('\n') ? 1 : 0);
    const existing = current.slice(beginAt, blockEnd);
    if (existing === entry) return { changed: false, reason: 'unchanged', file };
    writeAtomic(file, current.slice(0, beginAt) + entry + current.slice(blockEnd));
    return { changed: true, reason: 'updated', file };
  }
  if (/(^|\n)\s*-?\s*id:\s*['"]?dsh-qt-app['"]?\s*(\n|$)/.test(current)) {
    return { changed: false, reason: 'foreign-entry', file };
  }
  // 空脚手架：ensureDesktopProfileInit 会把新 profile 的 patch 写成 `[]`（空 flow
  // sequence）。直接在其后追加 block sequence 会得到非法 YAML（"[]" 之后不能再
  // 出现 "- insert:"），所以只有注释 + `[]` 时先把脚手架丢掉，保留用户注释。
  const lines = current.split('\n');
  const meaningful = lines.filter((line) => {
    const trimmed = line.trim();
    return trimmed !== '' && !trimmed.startsWith('#') && trimmed !== '[]';
  });
  let base = current;
  if (meaningful.length === 0) {
    const kept = lines.filter((line) => line.trim() !== '[]' && line.trim() !== '');
    base = kept.length === 0 ? '' : `${kept.join('\n')}\n`;
  }
  const separator = base.length === 0 || base.endsWith('\n') ? '' : '\n';
  writeAtomic(file, `${base}${separator}${entry}`);
  return { changed: true, reason: 'appended', file };
}

/** 同目录临时文件 + rename，避免半截 patch 让内核解析失败。 */
function writeAtomic(file: string, content: string): void {
  const temp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temp, content, 'utf8');
  fs.renameSync(temp, file);
}

export interface QtPluginInstallResult {
  installed: boolean;
  reason: 'installed' | 'replaced' | 'up-to-date';
  target: string;
  name: string;
  version: string;
}

/** 插件在 profile 里的落位目录（内核按包名从这里解析）。 */
export function qtPluginTargetDir(profileDir: string, packageName: string = QT_PLUGIN_NAME): string {
  return path.join(profileDir, 'node_modules', ...packageName.split('/'));
}

/**
 * 把**已校验的分发 tarball**（npm pack 产物）装进 profile 的 node_modules。
 *
 * 为什么要校验 sha256：t55 验收要求「正式成功验收必须使用已校验的分发
 * tarball，不能信任任意目录或以开发树代替」。所以本函数只接受带
 * expectedSha256 的 tarball，逐字节比对后才解包；解包后还要核对
 * package.json 的 name/version 与锁一致，任何一步不符即整体放弃、不留半装
 * 状态（先解到 profile 内临时目录，成功后 rename 换入）。
 *
 * 幂等：目标目录已有同版本 marker（.eac-qt-plugin.json）时直接返回
 * up-to-date，不重写用户 profile。
 */
export function installQtPlugin(opts: {
  tarball: string;
  profileDir: string;
  expectedSha256: string;
  expectedName?: string;
  expectedVersion?: string;
}): QtPluginInstallResult {
  const expectedName = opts.expectedName ?? QT_PLUGIN_NAME;
  const expectedSha256 = String(opts.expectedSha256 || '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(expectedSha256)) {
    throw new Error(`installQtPlugin 需要 64 位 sha256（收到 ${JSON.stringify(opts.expectedSha256)}）`);
  }
  const target = qtPluginTargetDir(opts.profileDir, expectedName);
  const markerFile = path.join(target, '.eac-qt-plugin.json');
  let previous: { sha256?: string; version?: string } = {};
  try {
    previous = JSON.parse(fs.readFileSync(markerFile, 'utf8')) as { sha256?: string; version?: string };
  } catch { /* 无 marker：按未安装处理 */ }
  const actual = sha256File(opts.tarball);
  if (actual !== expectedSha256) {
    throw new Error(`插件 tarball 校验失败：sha256 ${actual} != ${expectedSha256}（${opts.tarball}）`);
  }
  if (previous.sha256 === expectedSha256 && fs.existsSync(path.join(target, 'package.json'))) {
    return { installed: false, reason: 'up-to-date', target, name: expectedName, version: String(previous.version || '') };
  }
  // 解包：npm tarball 固定以 package/ 为根。tar 用「cwd + 相对文件名」调用，
  // 避免 Windows 盘符被 GNU tar 当成远端主机（t45 的同类首错）。
  const staging = path.join(opts.profileDir, `.eac-qt-plugin-${process.pid}`);
  fs.rmSync(staging, { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true });
  try {
    const local = path.join(staging, 'plugin.tgz');
    fs.copyFileSync(opts.tarball, local);
    const tar = cp.spawnSync('tar', ['-xzf', 'plugin.tgz'], { cwd: staging, encoding: 'utf8' });
    if (tar.status !== 0) {
      throw new Error(`插件 tarball 解包失败（tar 退出码 ${tar.status}）: ${(tar.stderr || '').trim()}`);
    }
    const staged = path.join(staging, 'package');
    let manifest: { name?: string; version?: string };
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(staged, 'package.json'), 'utf8')) as { name?: string; version?: string };
    } catch (err) {
      throw new Error(`插件 tarball 里没有可读的 package.json: ${String((err as Error).message || err)}`);
    }
    if (manifest.name !== expectedName) {
      throw new Error(`插件包名不符：${String(manifest.name)} != ${expectedName}`);
    }
    if (opts.expectedVersion && manifest.version !== opts.expectedVersion) {
      throw new Error(`插件版本不符：${String(manifest.version)} != ${opts.expectedVersion}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const replaced = fs.existsSync(target);
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(staged, target);
    fs.writeFileSync(
      markerFile,
      `${JSON.stringify({ schemaVersion: 1, sha256: expectedSha256, name: expectedName, version: manifest.version, installedAt: new Date().toISOString() }, null, 2)}\n`,
      'utf8',
    );
    return {
      installed: true,
      reason: replaced ? 'replaced' : 'installed',
      target,
      name: expectedName,
      version: String(manifest.version || ''),
    };
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

/** 从受管块里读回 appBinary/addonPath（供启动前二次校验与诊断日志）。 */
export function readQtPatchEntry(profileDir: string): { appBinary: string; addonPath: string } | null {
  const file = path.join(profileDir, 'cordis.patch.yml');
  let current: string;
  try {
    current = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const beginAt = current.indexOf(QT_PATCH_BEGIN);
  const endAt = current.indexOf(QT_PATCH_END);
  if (beginAt === -1 || endAt === -1 || endAt <= beginAt) return null;
  const block = current.slice(beginAt, endAt);
  const appBinary = /appBinary:\s*'((?:[^']|'')*)'/.exec(block);
  const addonPath = /napiPath:\s*'((?:[^']|'')*)'/.exec(block);
  if (!appBinary || !addonPath) return null;
  return {
    appBinary: appBinary[1]!.replace(/''/g, "'"),
    addonPath: addonPath[1]!.replace(/''/g, "'"),
  };
}
