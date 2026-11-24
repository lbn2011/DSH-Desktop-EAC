'use strict';
// t55 正式验收 e2e：载荷全部来自**已校验的 CI 工件缓存**（vendor/qt/linux-x64/{app,addon,plugin}），
// 不使用任何开发树现打材料。入口走 EAC 正式入口 boot-server.startAndWait()。

const fs = require('node:fs');
const path = require('node:path');

const WT = '/data/qt-phase3/eac/wt/compat-probe/dsh-desktop';
const HOME = '/data/qt-phase3/tmp/t55/accept/home';
const DSH_HOME = path.join(HOME, '.dsh');
const PROFILE = 'qt-desktop';
const PROFILE_DIR = path.join(DSH_HOME, 'profiles', PROFILE);
const ROOT = '/data/qt-phase3/tmp/t55/dist-root';
const PROBE_FILE = '/data/qt-phase3/tmp/t55/accept/probe-result.json';
const N22 = fs.readFileSync('/data/qt-phase3/tmp/t54/node22.path', 'utf8').trim();
const KERNEL = path.join(WT, 'node_modules/@deepseek-ai/dsh/lib/bin.js');

const log = (tag, msg) => console.log(`[${tag}] ${msg}`);
const ctx = {
  log,
  getUserDataDir: () => HOME,
  getDshHome: () => DSH_HOME,
  getDesktopProfile: () => PROFILE,
  desktopProfileDir: () => PROFILE_DIR,
  nodeExe: () => N22,
  dshBin: () => KERNEL,
  dshCli: () => path.join(WT, 'scripts', 'eac-cli.js'),
  loadSettings: () => ({}),
  saveSettings: () => {},
  isQuitting: () => false,
  onServerDied: (info) => log('died', JSON.stringify(info)),
  desktopEntry: () => 'qt',
  qtEntryGraceMs: () => 12000,
};

for (const mod of ['runtime-paths', 'profile', 'companion-sync', 'guard-box', 'plugin-ops', 'proc', 'runtime-patches']) {
  try {
    require(path.join(WT, 'lib/desktop', `${mod}.js`)).init(ctx);
  } catch (err) {
    log('warn', `init(${mod}) failed: ${String(err && err.message)}`);
  }
}

const qt = require(path.join(WT, 'lib/desktop/qt-desktop.js'));
const full = require(path.join(WT, 'lib/desktop/full-composition.js'));
const boot = require(path.join(WT, 'lib/desktop/boot-server.js'));
boot.init(ctx);

(async () => {
  // 1. 全新临时 profile（模拟首次引导）
  fs.rmSync(path.join(HOME, '.dsh', 'profiles', PROFILE), { recursive: true, force: true });
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(PROFILE_DIR, 'package.json'),
    JSON.stringify(
      { name: `dsh-profile-${PROFILE}`, private: true, dependencies: {}, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } } },
      null,
      2,
    ) + '\n',
  );
  const closure = full.bindFullHostClosure(DSH_HOME, WT);
  log('closure', JSON.stringify({ bound: typeof closure === 'object' ? Object.keys(closure).length : closure }));

  // 2. 只认已校验缓存
  const diagnosis = qt.diagnoseQtArtifacts({ root: WT, cacheDir: path.join(ROOT, 'vendor', 'qt') });
  log('diagnosis', JSON.stringify({
    ok: diagnosis.ok,
    code: diagnosis.code,
    platform: diagnosis.platform,
    app: diagnosis.app && { path: diagnosis.app.path, sha256: diagnosis.app.sha256, size: diagnosis.app.size },
    addon: diagnosis.addon && { path: diagnosis.addon.path, sha256: diagnosis.addon.sha256, size: diagnosis.addon.size },
    plugin: diagnosis.plugin && { path: diagnosis.plugin.path, sha256: diagnosis.plugin.sha256, size: diagnosis.plugin.size },
  }));
  if (!diagnosis.ok) throw new Error(`诊断失败: ${diagnosis.code} ${diagnosis.reason}`);

  // 3. 从校验过的 tarball 安装插件包
  const installed = qt.installQtPlugin({
    tarball: diagnosis.plugin.path,
    profileDir: PROFILE_DIR,
    expectedSha256: diagnosis.plugin.sha256,
    expectedName: '@deepseek-ai/dsh-qt-app',
    expectedVersion: '0.1.0',
  });
  log('plugin', JSON.stringify(installed));

  // 4. 播种受管 patch 块
  const entry = qt.renderQtPatchEntry({
    appBinary: diagnosis.app.path,
    addonPath: diagnosis.addon.path,
    probeFile: path.join(WT, 'lib/desktop/qt-entry-probe.js'),
    hostEnv: { QT_QPA_PLATFORM: 'offscreen' },
  });
  log('patch', JSON.stringify(qt.ensureQtDesktopPatch({ profileDir: PROFILE_DIR, entry })));
  log('patchRead', JSON.stringify(qt.readQtPatchEntry(PROFILE_DIR)));

  // 5. 单一 cordis 检查
  const cordisDirs = [];
  const walk = (dir, depth) => {
    if (depth > 6) return;
    let items = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const it of items) {
      if (!it.isDirectory()) continue;
      const p = path.join(dir, it.name);
      if (it.name === 'cordis' || it.name === 'cordis-plugin-loader' || it.name === 'cordis-plugin-include') {
        if (fs.existsSync(path.join(p, 'package.json'))) cordisDirs.push(p);
      }
      if (it.name === '.bin' || it.name === '.cache') continue;
      walk(p, depth + 1);
    }
  };
  walk(PROFILE_DIR, 0);
  log('cordis', JSON.stringify({ count: cordisDirs.length, paths: cordisDirs }));

  // 6. 启动正式入口
  fs.rmSync(PROBE_FILE, { force: true });
  process.env.HOME = HOME;
  process.env.DSH_HOME = DSH_HOME;
  process.env.DSH_EAC_QT_PROBE_FILE = PROBE_FILE;
  process.env.DSH_QT_APP_BINARY = diagnosis.app.path;
  process.env.DSH_QT_NAPI_PATH = diagnosis.addon.path;
  process.env.QT_QPA_PLATFORM = 'offscreen';
  process.env.DSH_EAC_QT_DESKTOP = '1';

  const started = await boot.startAndWait([], 180000);
  log('started', JSON.stringify(started));
  log('state', JSON.stringify(boot.state()));

  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (fs.existsSync(PROBE_FILE)) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  const probe = fs.existsSync(PROBE_FILE) ? JSON.parse(fs.readFileSync(PROBE_FILE, 'utf8')) : null;
  log('probe', JSON.stringify(probe && {
    states: probe.states,
    hostState: probe.host && probe.host.state,
    epoch: probe.host && probe.host.epoch,
    handled: probe.host && probe.host.handled,
    failed: probe.host && probe.host.failed,
    bridgeSource: probe.renderer && probe.renderer.bridgeSource,
    bridgeDegraded: probe.renderer && probe.renderer.bridgeDegraded,
    html: probe.render && probe.render.html,
    error: probe.error,
  }));

  await boot.stopServer();
  log('stopped', JSON.stringify(boot.state()));
})().catch((err) => {
  log('fatal', String((err && err.stack) || err));
  process.exitCode = 1;
});
