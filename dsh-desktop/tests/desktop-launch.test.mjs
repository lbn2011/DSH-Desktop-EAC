'use strict';

// t65：原生 Qt 桌面入口的启动器回归（入口决策、参数化、缺件提示、profile 播种）。
//
// 运行：node --test dsh-desktop/tests/desktop-launch.test.mjs
// 说明：本文件只测 L2 启动器逻辑，不起内核、不起 Qt。真实启动证据（调用链、
// 整棵进程树监听、渲染、退出回收）在 reports/t65-desktop-launch.md。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const launch = require(path.join(ROOT, 'lib', 'desktop', 'desktop-launch.js'));

const PLATFORM = 'linux-x64';

function sha256Of(body) {
  return crypto.createHash('sha256').update(Buffer.from(body)).digest('hex');
}

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** 入口决策会读 process.env：跑默认路径的用例要先把两个开关摘掉并复原。 */
function withCleanEntryEnv(fn) {
  const savedDesktop = process.env.DSH_EAC_QT_DESKTOP;
  const savedFallback = process.env.DSH_EAC_QT_FALLBACK;
  delete process.env.DSH_EAC_QT_DESKTOP;
  delete process.env.DSH_EAC_QT_FALLBACK;
  try {
    return fn();
  } finally {
    if (savedDesktop === undefined) delete process.env.DSH_EAC_QT_DESKTOP;
    else process.env.DSH_EAC_QT_DESKTOP = savedDesktop;
    if (savedFallback === undefined) delete process.env.DSH_EAC_QT_FALLBACK;
    else process.env.DSH_EAC_QT_FALLBACK = savedFallback;
  }
}

/** 造一个真实可安装的插件 tarball（package/package.json + 入口文件）。 */
function makePluginTarball(dir) {
  const src = path.join(dir, 'plugin-src');
  fs.mkdirSync(path.join(src, 'package', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(src, 'package', 'package.json'), `${JSON.stringify({
    name: '@deepseek-ai/dsh-qt-app',
    version: '0.1.0',
    main: 'lib/index.js',
  }, null, 2)}\n`);
  fs.writeFileSync(path.join(src, 'package', 'lib', 'index.js'), 'module.exports = {};\n');
  const name = 'dsh-qt-app-0.1.0.tgz';
  // tar 用 cwd + 相对名，避免 Windows 盘符被 GNU tar 当成远端主机。
  execFileSync('tar', ['-czf', name, 'package'], { cwd: src });
  return path.join(src, name);
}

/** 造一个带锁与缓存的最小 EAC 根（三个产物真实写盘并算出 sha256）。 */
function makeRoot(opts = {}) {
  const root = tempDir('eac-qt-launch-');
  const cacheDir = path.join(root, 'vendor', 'qt');
  const artifacts = [];
  const bodies = {
    app: { kind: 'app', file: 'dsh-qt-app', body: 'ELF-ish app payload\n' },
    addon: { kind: 'addon', file: 'qt-bridge.node', body: 'ELF-ish addon payload\n' },
  };
  for (const [key, spec] of Object.entries(bodies)) {
    const target = path.join(cacheDir, PLATFORM, spec.kind, spec.file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, spec.body);
    artifacts.push({
      id: `${PLATFORM}-${key}`,
      platform: PLATFORM,
      kind: spec.kind,
      file: spec.file,
      size: Buffer.byteLength(spec.body),
      sha256: sha256Of(spec.body),
    });
  }
  if (!opts.omitPlugin) {
    const tarball = makePluginTarball(root);
    const target = path.join(cacheDir, PLATFORM, 'plugin', 'dsh-qt-app-0.1.0.tgz');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(tarball, target);
    artifacts.push({
      id: `${PLATFORM}-plugin`,
      platform: PLATFORM,
      kind: 'plugin',
      file: 'dsh-qt-app-0.1.0.tgz',
      size: fs.statSync(target).size,
      sha256: crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex'),
    });
  }
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'scripts', 'qt-artifacts.lock.json'), `${JSON.stringify({
    schemaVersion: 1,
    provenance: { appCommit: 'fixture', addonCommit: 'fixture' },
    platforms: {
      [PLATFORM]: { status: 'verified' },
      'macos-arm64': { status: 'unavailable', reason: 'macOS jobs cancelled' },
    },
    artifacts,
  }, null, 2)}\n`);
  return { root, cacheDir, tarball: path.join(cacheDir, PLATFORM, 'plugin', 'dsh-qt-app-0.1.0.tgz') };
}

function enableQt(settingsFile) {
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  fs.writeFileSync(settingsFile, `${JSON.stringify({ qtDesktop: { enabled: true }, userNote: 'keep-me' }, null, 2)}\n`);
}

test('readDesktopSettings tolerates missing, broken and non-object files', () => {
  const dir = tempDir('eac-settings-');
  const missing = path.join(dir, 'nope.json');
  assert.deepEqual(launch.readDesktopSettings(missing), {});
  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, '{not json');
  assert.deepEqual(launch.readDesktopSettings(broken), {});
  const arrayFile = path.join(dir, 'array.json');
  fs.writeFileSync(arrayFile, '[]\n');
  assert.deepEqual(launch.readDesktopSettings(arrayFile), {});
  const good = path.join(dir, 'good.json');
  fs.writeFileSync(good, `${JSON.stringify({ webPort: 41234, qtDesktop: { enabled: true } })}\n`);
  assert.deepEqual(launch.readDesktopSettings(good), { webPort: 41234, qtDesktop: { enabled: true } });
});

test('resolveNodeExe prefers the bundled runtime and falls back to the current interpreter', () => {
  const root = tempDir('eac-node-');
  const lines = [];
  const log = (tag, message) => lines.push(`${tag}: ${message}`);
  assert.equal(launch.resolveNodeExe(root, log), process.execPath);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /未找到内置 Node 运行时/);
  const bundled = path.join(root, 'vendor', 'node', process.platform === 'win32' ? 'node.exe' : 'node');
  fs.mkdirSync(path.dirname(bundled), { recursive: true });
  fs.writeFileSync(bundled, '');
  assert.equal(launch.resolveNodeExe(root, log), bundled);
});

test('planDesktopLaunch defaults a first run with a complete payload to the Qt entry', () => {
  // t73 F-1..F-3：没有任何 settings.json 的首次启动 → 原生 Qt、内核零监听。
  withCleanEntryEnv(() => {
    const fixture = makeRoot();
    const home = tempDir('eac-home-');
    const userDataDir = path.join(home, 'ud');
    const plan = launch.planDesktopLaunch({ root: fixture.root, cacheDir: fixture.cacheDir, home, userDataDir });
    assert.equal(plan.entry, 'qt');
    assert.equal(plan.reason, 'qt-first-run');
    assert.equal(plan.profileName, launch.QT_PROFILE_NAME);
    assert.equal(plan.appBinary, path.join(fixture.cacheDir, PLATFORM, 'app', 'dsh-qt-app'));
    assert.match(plan.message, /首次启动/);
    assert.match(plan.message, /DSH_EAC_QT_FALLBACK=web/);
    // 判定阶段不写盘：settings.json 不该被凭空创建。
    assert.equal(fs.existsSync(plan.settingsFile), false);
  });
});

test('planDesktopLaunch prompts on a first run whose payload is missing', () => {
  withCleanEntryEnv(() => {
    const fixture = makeRoot({ omitPlugin: true });
    const home = tempDir('eac-home-');
    const plan = launch.planDesktopLaunch({ root: fixture.root, cacheDir: fixture.cacheDir, home, userDataDir: path.join(home, 'ud') });
    assert.equal(plan.entry, 'prompt');
    assert.equal(plan.reason, 'qt-unavailable:plugin-missing');
    assert.match(plan.message, /不启动 Qt，也不自动开监听/);
    assert.match(plan.message, /缺项/);
  });
});

test('planDesktopLaunch still goes to WebUI when the entry is explicitly turned off', () => {
  withCleanEntryEnv(() => {
    const fixture = makeRoot();
    const home = tempDir('eac-home-');
    const userDataDir = path.join(home, 'ud');
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(path.join(userDataDir, 'settings.json'), `${JSON.stringify({ qtDesktop: { enabled: false } }, null, 2)}\n`);
    const plan = launch.planDesktopLaunch({ root: fixture.root, cacheDir: fixture.cacheDir, home, userDataDir });
    assert.equal(plan.entry, 'web');
    assert.equal(plan.reason, 'qt-disabled');
    assert.equal(plan.appBinary, '');
    assert.match(plan.message, /显式关闭/);
  });
});

test('planDesktopLaunch keeps a legacy config untouched and takes the Qt entry', () => {
  withCleanEntryEnv(() => {
    const fixture = makeRoot();
    const home = tempDir('eac-home-');
    const userDataDir = path.join(home, 'ud');
    fs.mkdirSync(userDataDir, { recursive: true });
    const settingsFile = path.join(userDataDir, 'settings.json');
    const legacy = `${JSON.stringify({ shareWebProfile: true, removedPlugins: ['dsh-example'], webPort: 38080 }, null, 2)}\n`;
    fs.writeFileSync(settingsFile, legacy);
    const plan = launch.planDesktopLaunch({ root: fixture.root, cacheDir: fixture.cacheDir, home, userDataDir });
    assert.equal(plan.entry, 'qt');
    assert.equal(plan.reason, 'qt-first-run');
    // 旧配置（没有入口偏好）必须逐字节保留：不能顺手写 enabled=true。
    assert.equal(fs.readFileSync(settingsFile, 'utf8'), legacy);
  });
});

test('planDesktopLaunch picks the Qt entry when the verified payload is complete', () => {
  const fixture = makeRoot();
  const home = tempDir('eac-home-');
  const userDataDir = path.join(home, 'ud');
  enableQt(path.join(userDataDir, 'settings.json'));
  const plan = launch.planDesktopLaunch({ root: fixture.root, cacheDir: fixture.cacheDir, home, userDataDir });
  assert.equal(plan.entry, 'qt');
  assert.equal(plan.reason, 'qt-enabled');
  assert.equal(plan.appBinary, path.join(fixture.cacheDir, PLATFORM, 'app', 'dsh-qt-app'));
  assert.equal(plan.addonPath, path.join(fixture.cacheDir, PLATFORM, 'addon', 'qt-bridge.node'));
  assert.equal(plan.pluginTarball, fixture.tarball);
  assert.match(plan.message, /原生 Qt 入口/);
});

test('planDesktopLaunch reports the missing plugin instead of silently starting something', () => {
  const fixture = makeRoot({ omitPlugin: true });
  const home = tempDir('eac-home-');
  const userDataDir = path.join(home, 'ud');
  enableQt(path.join(userDataDir, 'settings.json'));
  const plan = launch.planDesktopLaunch({ root: fixture.root, cacheDir: fixture.cacheDir, home, userDataDir });
  assert.equal(plan.entry, 'prompt');
  assert.equal(plan.reason, 'qt-unavailable:plugin-missing');
  assert.match(plan.message, /不启动 Qt，也不自动开监听/);
  assert.match(plan.message, /缺项/);
  assert.match(plan.message, /plugin/);
});

test('planDesktopLaunch honours an explicit Web fallback', () => {
  const fixture = makeRoot();
  const home = tempDir('eac-home-');
  const userDataDir = path.join(home, 'ud');
  enableQt(path.join(userDataDir, 'settings.json'));
  const previous = process.env.DSH_EAC_QT_FALLBACK;
  process.env.DSH_EAC_QT_FALLBACK = 'web';
  try {
    const plan = launch.planDesktopLaunch({ root: fixture.root, cacheDir: fixture.cacheDir, home, userDataDir });
    assert.equal(plan.entry, 'web');
    assert.equal(plan.reason, 'web-fallback');
    assert.match(plan.message, /显式回退/);
  } finally {
    if (previous === undefined) delete process.env.DSH_EAC_QT_FALLBACK;
    else process.env.DSH_EAC_QT_FALLBACK = previous;
  }
});

test('applyQtProfile installs the pinned tarball and seeds only its managed block', () => {
  const fixture = makeRoot();
  const home = tempDir('eac-home-');
  const userDataDir = path.join(home, 'ud');
  enableQt(path.join(userDataDir, 'settings.json'));
  const plan = launch.planDesktopLaunch({ root: fixture.root, cacheDir: fixture.cacheDir, home, userDataDir });
  assert.equal(plan.entry, 'qt');

  // 用户自有内容：块外注释行 + 用户自己的 patch 条目，必须逐字保留。
  fs.mkdirSync(plan.profileDir, { recursive: true });
  const userPatch = '# user-owned: keep this line\n- insert:\n    - id: user-marker\n      name: user-marker\n';
  fs.writeFileSync(path.join(plan.profileDir, 'cordis.patch.yml'), userPatch);

  const first = launch.applyQtProfile(plan);
  assert.equal(first.plugin.reason, 'installed');
  const target = path.join(plan.profileDir, 'node_modules', '@deepseek-ai', 'dsh-qt-app');
  assert.ok(fs.existsSync(path.join(target, 'package.json')));
  assert.ok(fs.existsSync(path.join(target, '.eac-qt-plugin.json')));
  const patchText = fs.readFileSync(path.join(plan.profileDir, 'cordis.patch.yml'), 'utf8');
  assert.ok(patchText.startsWith('# user-owned: keep this line'));
  assert.match(patchText, /user-marker/);
  assert.match(patchText, /eac-qt-desktop/);
  assert.match(patchText, /dsh-qt-app/);
  // t106：只读快照路径必须注入到受管块，且文件真实存在、字段可解析。
  const snapshotFile = path.join(userDataDir, 'qt', 'plugin-inventory.qt-desktop.v1.json');
  assert.ok(fs.existsSync(snapshotFile), 'snapshot file should exist');
  assert.ok(patchText.includes('DSH_QT_PLUGIN_INVENTORY'), 'snapshot env should be in managed patch');
  assert.ok(patchText.includes(snapshotFile), 'snapshot path should be in managed patch');
  const snapshot = JSON.parse(fs.readFileSync(snapshotFile, 'utf8'));
  assert.equal(snapshot.schemaVersion, 1);
  assert.equal(snapshot.activeProfile, 'qt-desktop');
  assert.equal(fs.statSync(snapshotFile).mode & 0o777, 0o600);

  const second = launch.applyQtProfile(plan);
  assert.equal(second.plugin.reason, 'up-to-date');
  assert.equal(second.patch.changed, false);
  assert.equal(fs.readFileSync(path.join(plan.profileDir, 'cordis.patch.yml'), 'utf8'), patchText);
});

test('the CLI exits 3 with an explicit message when the payload is incomplete', () => {
  const fixture = makeRoot({ omitPlugin: true });
  const home = tempDir('eac-home-');
  const userDataDir = path.join(home, 'ud');
  enableQt(path.join(userDataDir, 'settings.json'));
  const run = spawnSync(process.execPath, [
    path.join(ROOT, 'scripts', 'desktop-launch.js'),
    '--json',
    '--root', fixture.root,
    '--cache', fixture.cacheDir,
    '--home', home,
    '--user-data-dir', userDataDir,
  ], { encoding: 'utf8', timeout: 60000, env: { ...process.env, DSH_EAC_QT_DESKTOP: '1' } });
  assert.equal(run.status, 3, run.stderr);
  const events = run.stdout.trim().split('\n').map((line) => JSON.parse(line));
  const planEvent = events.find((event) => event.event === 'plan');
  assert.ok(planEvent, run.stdout);
  assert.equal(planEvent.entry, 'prompt');
  assert.equal(planEvent.diagnosis, 'plugin-missing');
  assert.ok(!events.some((event) => event.event === 'started'));
});

test('the CLI refuses unknown flags and prints usage on --help', () => {
  const bad = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'desktop-launch.js'), '--nope'], { encoding: 'utf8', timeout: 30000 });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /未知参数/);
  const help = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'desktop-launch.js'), '--help'], { encoding: 'utf8', timeout: 30000 });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--user-data-dir/);
});
