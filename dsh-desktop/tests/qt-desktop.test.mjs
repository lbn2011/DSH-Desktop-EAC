'use strict';

// t55：EAC 原生 Qt 桌面入口的装配件回归（产物解析/校验、patch 播种幂等、
// 入口决策、插件 tarball 安装）。
//
// 运行：node --test tests/qt-desktop.test.mjs
// 说明：本文件只测 L2 装配逻辑；真实 Qt 进程的端到端证据在
// reports/t55-qt-desktop-entry.md，且正式验收要求「已校验的分发 tarball」，
// 不能用开发树顶替（见 t55 合同）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

// lib/ 下是 CJS 编译产物，这里用 createRequire 加载同一份事实源产物。
const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const qt = require(path.join(ROOT, 'lib', 'desktop', 'qt-desktop.js'));
const yaml = require(path.join(ROOT, 'node_modules', 'yaml'));

const PLATFORM = 'linux-x64';

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'eac-qt-desktop-'));
}

/** 造一个带锁和缓存的最小 EAC 根：三个产物都真实写盘并算出 sha256。 */
function makeFixture(opts = {}) {
  const root = tempRoot();
  const cacheDir = path.join(root, 'vendor', 'qt');
  const files = {
    app: { id: `${PLATFORM}-app`, kind: 'app', file: 'dsh-qt-app', body: 'ELF-ish app payload\n' },
    addon: { id: `${PLATFORM}-addon`, kind: 'addon', file: 'qt-bridge.node', body: 'ELF-ish addon payload\n' },
    plugin: { id: `${PLATFORM}-plugin`, kind: 'plugin', file: 'dsh-qt-app-0.1.0.tgz', body: 'tgz placeholder\n' },
  };
  const artifacts = [];
  for (const [key, spec] of Object.entries(files)) {
    if (opts.omit === key) continue;
    const target = path.join(cacheDir, PLATFORM, spec.kind, spec.file);
    if (opts.omitFile !== key) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, spec.body);
      if (opts.tamper === key) fs.writeFileSync(target, 'tampered\n');
    }
    artifacts.push({
      id: spec.id,
      platform: PLATFORM,
      kind: spec.kind,
      file: spec.file,
      size: Buffer.byteLength(spec.body),
      sha256: sha256OfBody(spec.body),
    });
  }
  const lock = {
    schemaVersion: 1,
    provenance: { appCommit: 'fixture' },
    platforms: { [PLATFORM]: { status: 'verified' }, 'macos-arm64': { status: 'unavailable', reason: 'macOS jobs cancelled' } },
    artifacts,
  };
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'scripts', 'qt-artifacts.lock.json'), `${JSON.stringify(lock, null, 2)}\n`);
  return { root, cacheDir, lock, files };
}

function sha256OfBody(body) {
  return crypto.createHash('sha256').update(Buffer.from(body)).digest('hex');
}

test('hostQtPlatform maps node platform/arch onto the lock keys', () => {
  assert.equal(qt.hostQtPlatform('linux', 'x64'), 'linux-x64');
  assert.equal(qt.hostQtPlatform('win32', 'x64'), 'windows-x64');
  assert.equal(qt.hostQtPlatform('darwin', 'arm64'), 'macos-arm64');
  assert.equal(qt.hostQtPlatform('linux', 'arm64'), 'linux-arm64');
});

test('diagnoseQtArtifacts accepts a complete, verified cache', () => {
  const { root, cacheDir } = makeFixture();
  const result = qt.diagnoseQtArtifacts({ root, platform: PLATFORM, cacheDir });
  assert.equal(result.ok, true);
  assert.equal(result.app.kind, 'app');
  assert.equal(result.addon.kind, 'addon');
  assert.equal(result.plugin.kind, 'plugin');
  assert.equal(result.app.path, path.join(cacheDir, PLATFORM, 'app', 'dsh-qt-app'));
});

test('diagnoseQtArtifacts reports a locked-but-unfetched plugin payload with the exact path', () => {
  const { root, cacheDir } = makeFixture({ omitFile: 'plugin' });
  const result = qt.diagnoseQtArtifacts({ root, platform: PLATFORM, cacheDir });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'plugin-missing');
  const problem = result.problems.find((p) => p.id.includes('plugin'));
  assert.ok(problem, 'plugin problem must be listed');
  assert.equal(problem.reason, 'missing');
  assert.equal(problem.expectedPath, path.join(cacheDir, PLATFORM, 'plugin', 'dsh-qt-app-0.1.0.tgz'));
  assert.match(result.remedy, /fetch-qt\.mjs/);
});

test('diagnoseQtArtifacts reports a lock without any plugin entry as plugin-missing', () => {
  const { root, cacheDir } = makeFixture({ omit: 'plugin' });
  const result = qt.diagnoseQtArtifacts({ root, platform: PLATFORM, cacheDir });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'plugin-missing');
  assert.equal(result.problems[0].reason, 'missing from lock');
  assert.match(result.remedy, /npm pack/);
});

test('diagnoseQtArtifacts rejects a tampered artifact instead of trusting the path', () => {
  const { root, cacheDir } = makeFixture({ tamper: 'addon' });
  const result = qt.diagnoseQtArtifacts({ root, platform: PLATFORM, cacheDir });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'artifact-corrupt');
  assert.match(result.problems[0].reason, /size|sha256/);
});

test('diagnoseQtArtifacts refuses a platform the lock marks unavailable', () => {
  const { root, cacheDir } = makeFixture();
  const result = qt.diagnoseQtArtifacts({ root, platform: 'macos-arm64', cacheDir });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'platform-unavailable');
  assert.match(result.reason, /macOS jobs cancelled/);
});

test('diagnoseQtArtifacts reports a missing lock without throwing', () => {
  const root = tempRoot();
  const result = qt.diagnoseQtArtifacts({ root, platform: PLATFORM });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'lock-missing');
});

test('renderQtPatchEntry emits a parseable insert row for the plugin', () => {
  const text = qt.renderQtPatchEntry({
    appBinary: '/opt/dsh/vendor/qt/linux-x64/app/dsh-qt-app',
    addonPath: "/opt/dsh/vendor/qt/linux-x64/addon/qt-bridge.node",
    hostEnv: { QT_QPA_PLATFORM: 'offscreen' },
  });
  assert.ok(text.startsWith(qt.QT_PATCH_BEGIN));
  assert.ok(text.trimEnd().endsWith(qt.QT_PATCH_END));
  const parsed = yaml.parse(text);
  assert.equal(parsed[0].insert[0].id, 'dsh-qt-app');
  assert.equal(parsed[0].insert[0].name, '@deepseek-ai/dsh-qt-app');
  assert.equal(parsed[0].insert[0].config.appBinary, '/opt/dsh/vendor/qt/linux-x64/app/dsh-qt-app');
  assert.equal(parsed[0].insert[0].config.napiPath, '/opt/dsh/vendor/qt/linux-x64/addon/qt-bridge.node');
  assert.equal(parsed[0].insert[0].config.hostEnv.QT_QPA_PLATFORM, 'offscreen');
  assert.equal(parsed[0].insert.length, 1);
});

test('ensureQtDesktopPatch replaces the empty [] scaffold instead of emitting invalid YAML', () => {
  const profileDir = tempRoot();
  fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), '# keep me\n[]\n');
  const entry = qt.renderQtPatchEntry({ appBinary: '/opt/app/dsh-qt-app', addonPath: '/opt/addon/qt-bridge.node' });
  const first = qt.ensureQtDesktopPatch({ profileDir, entry });
  assert.equal(first.changed, true);
  const text = fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8');
  assert.match(text, /# keep me/);
  assert.ok(!/^\[\]$/m.test(text), text);
  const parsed = yaml.parse(text);
  assert.equal(Array.isArray(parsed), true);
  assert.equal(parsed[0].insert[0].id, 'dsh-qt-app');
});

test('renderQtPatchEntry appends the diagnostic probe row when asked', () => {
  const text = qt.renderQtPatchEntry({
    appBinary: '/a/dsh-qt-app',
    addonPath: '/a/qt-bridge.node',
    probeFile: '/opt/dsh/lib/desktop/qt-entry-probe.js',
  });
  const parsed = yaml.parse(text);
  assert.equal(parsed[0].insert.length, 2);
  assert.equal(parsed[0].insert[1].id, 'eac-qt-entry-probe');
  assert.equal(parsed[0].insert[1].name, '/opt/dsh/lib/desktop/qt-entry-probe.js');
});

test('ensureQtDesktopPatch creates, then leaves an identical block untouched', () => {
  const profileDir = tempRoot();
  const entry = qt.renderQtPatchEntry({ appBinary: '/a/dsh-qt-app', addonPath: '/a/qt-bridge.node' });
  const first = qt.ensureQtDesktopPatch({ profileDir, entry });
  assert.deepEqual([first.changed, first.reason], [true, 'created']);
  const second = qt.ensureQtDesktopPatch({ profileDir, entry });
  assert.deepEqual([second.changed, second.reason], [false, 'unchanged']);
  assert.equal(fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8'), entry);
});

test('ensureQtDesktopPatch preserves the user rows around its own block', () => {
  const profileDir = tempRoot();
  const userRows = '- remove:\n    - id: dsh-client-file-changes\n';
  fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), userRows);
  const entry = qt.renderQtPatchEntry({ appBinary: '/a/dsh-qt-app', addonPath: '/a/qt-bridge.node' });
  const appended = qt.ensureQtDesktopPatch({ profileDir, entry });
  assert.deepEqual([appended.changed, appended.reason], [true, 'appended']);
  let text = fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8');
  assert.ok(text.startsWith(userRows), 'user rows must stay first and byte-identical');

  // 用户又加了别的设置：再次播种只替换块内，用户内容一字不动。
  const userTail = '\n# user: 我的壁纸设置\n- insert:\n    - id: user-extra\n      name: user-extra\n';
  fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), `${userRows}${entry}${userTail}`);
  const updated = qt.ensureQtDesktopPatch({
    profileDir,
    entry: qt.renderQtPatchEntry({ appBinary: '/b/dsh-qt-app', addonPath: '/b/qt-bridge.node' }),
  });
  assert.deepEqual([updated.changed, updated.reason], [true, 'updated']);
  text = fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8');
  assert.ok(text.startsWith(userRows));
  assert.ok(text.endsWith(userTail));
  assert.match(text, /\/b\/dsh-qt-app/);
  assert.doesNotMatch(text, /\/a\/dsh-qt-app/);
});

test('ensureQtDesktopPatch never clobbers a hand-written dsh-qt-app row', () => {
  const profileDir = tempRoot();
  const own = "- insert:\n    - id: dsh-qt-app\n      name: '/opt/mine/dsh-qt-app'\n";
  fs.writeFileSync(path.join(profileDir, 'cordis.patch.yml'), own);
  const result = qt.ensureQtDesktopPatch({
    profileDir,
    entry: qt.renderQtPatchEntry({ appBinary: '/a/dsh-qt-app', addonPath: '/a/qt-bridge.node' }),
  });
  assert.deepEqual([result.changed, result.reason], [false, 'foreign-entry']);
  assert.equal(fs.readFileSync(path.join(profileDir, 'cordis.patch.yml'), 'utf8'), own);
});

test('readQtPatchEntry reads the binary paths back out of the managed block', () => {
  const profileDir = tempRoot();
  qt.ensureQtDesktopPatch({
    profileDir,
    entry: qt.renderQtPatchEntry({ appBinary: "/opt/it's/dsh-qt-app", addonPath: '/opt/x/qt-bridge.node' }),
  });
  const read = qt.readQtPatchEntry(profileDir);
  assert.equal(read.appBinary, "/opt/it's/dsh-qt-app");
  assert.equal(read.addonPath, '/opt/x/qt-bridge.node');
});

test('desktopEntryFor defaults a never-configured install to the Qt entry', () => {
  // t73 F-2：从没选过入口 ≠ 选了 Web。默认走原生 Qt 入口（内核零监听）。
  const { root, cacheDir } = makeFixture();
  const diagnosis = qt.diagnoseQtArtifacts({ root, platform: PLATFORM, cacheDir });
  const decision = qt.desktopEntryFor({ settings: {}, env: {}, diagnosis });
  assert.equal(decision.entry, 'qt');
  assert.equal(decision.reason, 'qt-first-run');
});

test('desktopEntryFor keeps WebUI only when Qt is explicitly disabled', () => {
  const { root, cacheDir } = makeFixture();
  const diagnosis = qt.diagnoseQtArtifacts({ root, platform: PLATFORM, cacheDir });
  const viaEnv = qt.desktopEntryFor({ settings: {}, env: { DSH_EAC_QT_DESKTOP: '0' }, diagnosis });
  assert.equal(viaEnv.entry, 'web');
  assert.equal(viaEnv.reason, 'qt-disabled');
  const viaSettings = qt.desktopEntryFor({ settings: { qtDesktop: { enabled: false } }, env: {}, diagnosis });
  assert.equal(viaSettings.entry, 'web');
  assert.equal(viaSettings.reason, 'qt-disabled');
});

test('desktopEntryFor prompts on a first run whose payload is missing', () => {
  // 缺件时既不启动 Qt，也不因为「没配置」而凭空开一个 Web 监听。
  const { root, cacheDir } = makeFixture({ omitFile: 'plugin' });
  const diagnosis = qt.diagnoseQtArtifacts({ root, platform: PLATFORM, cacheDir });
  const decision = qt.desktopEntryFor({ settings: {}, env: {}, diagnosis });
  assert.equal(decision.entry, 'prompt');
  assert.equal(decision.reason, 'qt-unavailable:plugin-missing');
});

test('desktopEntryFor treats a legacy config without an entry preference as a first run', () => {
  const { root, cacheDir } = makeFixture();
  const diagnosis = qt.diagnoseQtArtifacts({ root, platform: PLATFORM, cacheDir });
  const settings = { shareWebProfile: true, removedPlugins: ['dsh-example'], webPort: 38080 };
  const decision = qt.desktopEntryFor({ settings, env: {}, diagnosis });
  assert.equal(decision.entry, 'qt');
  assert.equal(decision.reason, 'qt-first-run');
  // 判定是纯函数：不能顺手改写用户原有键。
  assert.deepEqual(settings, { shareWebProfile: true, removedPlugins: ['dsh-example'], webPort: 38080 });
});

test('qtDesktopState separates "never configured" from "explicitly off"', () => {
  assert.equal(qt.qtDesktopState({}, {}), 'unset');
  assert.equal(qt.qtDesktopState(undefined, {}), 'unset');
  assert.equal(qt.qtDesktopState({ qtDesktop: {} }, {}), 'unset');
  assert.equal(qt.qtDesktopState({ shareWebProfile: true, webPort: 38080 }, {}), 'unset');
  assert.equal(qt.qtDesktopState({ qtDesktop: { enabled: false } }, {}), 'explicit-off');
  assert.equal(qt.qtDesktopState({ qtDesktop: { enabled: true } }, {}), 'explicit-on');
  // env 优先于 settings（与 t65 行为一致）
  assert.equal(qt.qtDesktopState({ qtDesktop: { enabled: false } }, { DSH_EAC_QT_DESKTOP: '1' }), 'explicit-on');
  assert.equal(qt.qtDesktopState({ qtDesktop: { enabled: true } }, { DSH_EAC_QT_DESKTOP: '0' }), 'explicit-off');
  assert.equal(qt.qtDesktopEnabled({ qtDesktop: { enabled: true } }, {}), true);
  assert.equal(qt.qtDesktopEnabled({}, {}), false);
});

test('desktopEntryFor honours an explicit Web fallback even with a good cache', () => {
  const { root, cacheDir } = makeFixture();
  const diagnosis = qt.diagnoseQtArtifacts({ root, platform: PLATFORM, cacheDir });
  const decision = qt.desktopEntryFor({
    settings: { qtDesktop: { enabled: true, fallback: 'web' } },
    env: {},
    diagnosis,
  });
  assert.equal(decision.entry, 'web');
  assert.equal(decision.reason, 'web-fallback');
});

test('desktopEntryFor prompts instead of silently opening a listener when payload is missing', () => {
  const { root, cacheDir } = makeFixture({ omitFile: 'plugin' });
  const diagnosis = qt.diagnoseQtArtifacts({ root, platform: PLATFORM, cacheDir });
  const decision = qt.desktopEntryFor({ settings: { qtDesktop: { enabled: true } }, env: {}, diagnosis });
  assert.equal(decision.entry, 'prompt');
  assert.equal(decision.reason, 'qt-unavailable:plugin-missing');
});

test('desktopEntryFor selects the Qt entry only when everything verifies', () => {
  const { root, cacheDir } = makeFixture();
  const diagnosis = qt.diagnoseQtArtifacts({ root, platform: PLATFORM, cacheDir });
  const decision = qt.desktopEntryFor({ settings: { qtDesktop: { enabled: true } }, env: {}, diagnosis });
  assert.equal(decision.entry, 'qt');
  assert.equal(decision.reason, 'qt-enabled');
});

/** 造一个真 npm tarball（package/ 根，含 package.json + lib/index.js）。 */
function makePluginTarball(name = '@deepseek-ai/dsh-qt-app', version = '0.1.0') {
  const dir = tempRoot();
  const pkg = path.join(dir, 'package');
  fs.mkdirSync(path.join(pkg, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), `${JSON.stringify({ name, version, main: 'lib/index.js' }, null, 2)}\n`);
  fs.writeFileSync(path.join(pkg, 'lib', 'index.js'), 'module.exports = { name: "fixture-plugin" };\n');
  execFileSync('tar', ['-czf', 'plugin.tgz', 'package'], { cwd: dir });
  const tarball = path.join(dir, 'plugin.tgz');
  return { dir, tarball, sha256: sha256(tarball) };
}

test('installQtPlugin installs a verified tarball and is idempotent', () => {
  const { tarball, sha256: digest } = makePluginTarball();
  const profileDir = tempRoot();
  const first = qt.installQtPlugin({ tarball, profileDir, expectedSha256: digest });
  assert.equal(first.installed, true);
  assert.equal(first.reason, 'installed');
  assert.equal(first.version, '0.1.0');
  const installedManifest = path.join(first.target, 'package.json');
  assert.equal(JSON.parse(fs.readFileSync(installedManifest, 'utf8')).name, '@deepseek-ai/dsh-qt-app');
  assert.ok(fs.existsSync(path.join(first.target, 'lib', 'index.js')));
  assert.ok(fs.existsSync(path.join(first.target, '.eac-qt-plugin.json')));

  const second = qt.installQtPlugin({ tarball, profileDir, expectedSha256: digest });
  assert.deepEqual([second.installed, second.reason], [false, 'up-to-date']);
  // 解包临时目录必须清干净（失败/成功都不能在 profile 里留垃圾）。
  assert.deepEqual(
    fs.readdirSync(profileDir).filter((n) => n.startsWith('.eac-qt-plugin-')),
    [],
  );
});

test('installQtPlugin refuses an unverified tarball and leaves no half-installed tree', () => {
  const { tarball } = makePluginTarball();
  const profileDir = tempRoot();
  const wrong = 'f'.repeat(64);
  assert.throws(() => qt.installQtPlugin({ tarball, profileDir, expectedSha256: wrong }), /sha256/);
  assert.equal(fs.existsSync(qt.qtPluginTargetDir(profileDir)), false);
  assert.deepEqual(fs.readdirSync(profileDir), []);
});

test('installQtPlugin refuses a tarball whose package name does not match the lock', () => {
  const { tarball, sha256: digest } = makePluginTarball('@evil/other-plugin');
  const profileDir = tempRoot();
  assert.throws(() => qt.installQtPlugin({ tarball, profileDir, expectedSha256: digest }), /插件包名不符/);
  assert.equal(fs.existsSync(qt.qtPluginTargetDir(profileDir)), false);
  assert.deepEqual(fs.readdirSync(profileDir), []);
});

test('installQtPlugin refuses an unpinned expectation instead of trusting a directory', () => {
  const { tarball } = makePluginTarball();
  const profileDir = tempRoot();
  assert.throws(() => qt.installQtPlugin({ tarball, profileDir, expectedSha256: '' }), /64 位 sha256/);
});
