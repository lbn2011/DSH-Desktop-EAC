'use strict';

// t90：统一插件清单只读数据源回归（跨 profile 清单方案第一步）。
//
// 运行：node --test tests/plugin-inventory.test.mjs
// 契约（t90）：
//   · 只读 —— 不启动插件、不监听端口、不写配置、不读凭据/会话；
//   · 仅输出允许字段（id/name/origin/distributionClass/enabled/disabled）；
//   · 状态按 profile 隔离：一切声明来自该 profile 目录自身
//     （cordis.patch.yml 的 disabled 行 + package.json 的 dsh.profile.bundles），
//     removedPlugins 由调用方显式传入（不主动读全局 settings）；
//   · origin 三态：qt-desktop → native；web-desktop → web；其它 → unknown
//     （无可靠声明为未知）；
//   · patch 不可解析 → 如实返回 parseError；受影响行的状态输出 unknown，
//     绝不把未知谎报成已禁用；bundle 声明独立于 patch，不因 patch 失败变禁用。
//
// t94 返工（t92 独立复核 F1–F4 + 次要项）：
//   · F1 行身份：每行带 kind: 'bundle'|'plugin'（bundle=仅由包级
//     dsh.profile.bundles 声明的行，plugin=patch 里的插件实例行；两处都声明时
//     该行是 plugin 实例，packageName 仍保留包名）；
//   · F2 id 归一：canonicalBundleId 归一后去重（wallpaper-engine 不再双行），
//     附加非敏感 packageName；
//   · F3 状态三态：state: 'enabled'|'disabled'|'unknown'|'removed'，未知不写
//     disabled:true；enabled 允许 null（未知），disabled 仅在显式声明/移除时为 true；
//   · F4 source 行级来源：'bundle'|'patch'|'bundle+patch'|'removed-only'；
//     capability 恒 'unknown'（静态不可观测，留 schema 位不猜）；
//   · F5 坏 package.json → configErrors[]（不再静默吞）；
//   · F6 profileName 白名单 + 越界报错（不静默跨目录读）；
//   · F7 name 路径形态 → 只暴露 basename（路径不进返回值）；
//   · F8 removed-only 的 id 也产出 state:'removed' 行（移除可见而非消失）。
//
// 说明：lib/ 下是 CJS 编译产物，这里用 createRequire 加载同一份事实源产物
// （先跑 npm run build 再测试，与 qt-desktop.test.mjs 同法）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const inventory = require(path.join(ROOT, 'lib', 'desktop', 'plugin-inventory.js'));

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'eac-plugin-inventory-'));
}

function writeProfile(home, name, { patch, bundles, deps }) {
  const dir = path.join(home, 'profiles', name);
  fs.mkdirSync(dir, { recursive: true });
  if (patch !== undefined) fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), patch);
  if (bundles !== undefined || deps !== undefined) {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-' + name,
      private: true,
      dependencies: deps || {},
      dsh: { profile: { bundles: bundles || [] } },
    }, null, 2) + '\n');
  }
  return dir;
}

test('qt-desktop profile rows are marked native and read disabled from the patch', () => {
  const home = tempHome();
  writeProfile(home, 'qt-desktop', {
    patch: [
      '- insert:',
      '    - id: compact',
      "      name: 'dsh-compact'",
      '      disabled: true',
      '- id: unified-market',
      "  name: 'dsh-unified-market'",
    ].join('\n') + '\n',
    bundles: ['@deepseek-ai/dsh-base'],
  });
  const rows = inventory.collectProfilePlugins({
    dshHome: home,
    profileName: 'qt-desktop',
  });
  const byId = new Map(rows.plugins.map((p) => [p.id, p]));
  const compact = byId.get('compact');
  const market = byId.get('unified-market');
  assert.ok(compact && market, 'both patch ids surface as rows');
  assert.equal(rows.origin, 'native');
  assert.equal(compact.origin, 'native');
  assert.equal(compact.enabled, false, 'insert-level disabled row is reported disabled');
  assert.equal(compact.disabled, true);
  assert.equal(market.enabled, true);
  assert.equal(market.disabled, false);
  // 允许字段白名单：不允许出现路径/config/凭据等字段。
  const allowed = new Set(['id', 'name', 'packageName', 'kind', 'origin', 'distributionClass',
    'state', 'enabled', 'disabled', 'source', 'capability']);
  for (const row of rows.plugins) {
    for (const key of Object.keys(row)) {
      assert.ok(allowed.has(key), 'unexpected field ' + key + ' on row ' + row.id);
    }
  }
  for (const key of Object.keys(rows)) {
    assert.ok(['origin', 'profileName', 'profileState', 'plugins', 'parseError', 'configErrors'].includes(key),
      'unexpected top-level field ' + key);
  }
});

test('web-desktop profile rows are marked web and bundles surface without patch rows', () => {
  const home = tempHome();
  writeProfile(home, 'web-desktop', {
    patch: '[]\n',
    bundles: ['@deepseek-ai/dsh-base', 'dsh-unified-market'],
  });
  const rows = inventory.collectProfilePlugins({
    dshHome: home,
    profileName: 'web-desktop',
  });
  assert.equal(rows.origin, 'web');
  const byId = new Map(rows.plugins.map((p) => [p.id, p]));
  const market = byId.get('unified-market');
  assert.ok(market, 'bundle package surfaces as a row under its canonical id');
  assert.equal(market.packageName, 'dsh-unified-market');
  assert.equal(market.origin, 'web');
  assert.equal(market.enabled, true, 'a bundle with no disabled override is enabled');
  const base = byId.get('dsh-base');
  assert.ok(base, 'kernel bundle surfaces under its canonical id (F2 normalization)');
});

test('unrecognized profile names report unknown origin instead of guessing', () => {
  const home = tempHome();
  writeProfile(home, 'my-custom-profile', { patch: '[]\n', bundles: ['dsh-compact'] });
  const rows = inventory.collectProfilePlugins({
    dshHome: home,
    profileName: 'my-custom-profile',
  });
  assert.equal(rows.origin, 'unknown');
  assert.equal(rows.plugins[0].origin, 'unknown');
});

test('state is isolated per profile: enabling in one does not leak into the other', () => {
  const home = tempHome();
  writeProfile(home, 'qt-desktop', {
    patch: '- id: compact\n  name: \'dsh-compact\'\n  disabled: true\n',
  });
  writeProfile(home, 'web-desktop', {
    patch: '- id: compact\n  name: \'dsh-compact\'\n',
  });
  const qt = inventory.collectProfilePlugins({ dshHome: home, profileName: 'qt-desktop' });
  const web = inventory.collectProfilePlugins({ dshHome: home, profileName: 'web-desktop' });
  const qtRow = qt.plugins.find((p) => p.id === 'compact');
  const webRow = web.plugins.find((p) => p.id === 'compact');
  assert.equal(qtRow.disabled, true);
  assert.equal(webRow.disabled, false, 'web-desktop has no disabled declaration');
});

test('explicitly removed ids disable rows without reading any settings file', () => {
  const home = tempHome();
  writeProfile(home, 'web-desktop', { patch: '[]\n', bundles: ['dsh-compact'] });
  // 故意放一个全局 settings.json，证明数据源不读它。
  fs.mkdirSync(path.join(home, 'settings'), { recursive: true });
  fs.writeFileSync(path.join(home, 'settings', 'settings.json'), JSON.stringify({ removedPlugins: ['dsh-compact'] }));
  const rows = inventory.collectProfilePlugins({
    dshHome: home,
    profileName: 'web-desktop',
    removedPlugins: ['dsh-compact'],
  });
  const row = rows.plugins.find((p) => p.id === 'dsh-compact' || p.id === 'compact');
  assert.ok(row, 'removed id passed by caller disables the row');
  assert.equal(row.enabled, false, 'removed id passed by caller disables the row');
  assert.equal(row.state, 'removed', 'removed reason distinguishable (F4b)');
  assert.equal(row.source, 'bundle', 'the declared bundle remains the source; removed is the state');
  // 不传 removedPlugins 时同一 profile 不受影响（未读全局 settings 的证明）。
  const untouched = inventory.collectProfilePlugins({ dshHome: home, profileName: 'web-desktop' });
  const untouchedRow = untouched.plugins.find((p) => p.id === 'compact');
  assert.ok(untouchedRow);
  assert.equal(untouchedRow.enabled, true);
});

test('distribution classes come from the injected registry; unmapped ids are unknown', () => {
  const home = tempHome();
  writeProfile(home, 'qt-desktop', {
    patch: '[]\n',
    bundles: ['dsh-compact', 'totally-unknown-pkg'],
  });
  const rows = inventory.collectProfilePlugins({
    dshHome: home,
    profileName: 'qt-desktop',
    distributionClasses: { 'dsh-compact': 'builtin' },
  });
  const byId = new Map(rows.plugins.map((p) => [p.id, p]));
  assert.equal(byId.get('compact').distributionClass, 'builtin',
    'lookup works by canonical id');
  assert.equal(byId.get('totally-unknown-pkg').distributionClass, 'unknown',
    'unmapped distribution is unknown, never guessed');
});

test('an unparseable patch is reported, not thrown, and yields no fake enabled rows', () => {
  const home = tempHome();
  writeProfile(home, 'qt-desktop', {
    patch: '- insert: [unclosed\n  bad yaml: : :\n',
    bundles: ['dsh-compact'],
  });
  const rows = inventory.collectProfilePlugins({ dshHome: home, profileName: 'qt-desktop' });
  assert.ok(rows.parseError, 'parse failure is surfaced honestly');
  const byId = new Map(rows.plugins.map((p) => [p.id, p]));
  // patch 不可解析时禁用状态不可靠 → 不输出声称 enabled 的行；
  // bundle 行仍在（bundle 声明独立于 patch），state=unknown 不谎报。
  const compact = byId.get('compact');
  assert.ok(compact);
  assert.equal(compact.state, 'unknown', 'with an unreliable patch, state is unknown, not a lie');
  assert.equal(compact.enabled, null, 'enabled is null (unknown)');
});

test('an absent profile directory yields an empty honest inventory, not a crash', () => {
  const home = tempHome();
  const rows = inventory.collectProfilePlugins({ dshHome: home, profileName: 'qt-desktop' });
  assert.deepEqual(rows.plugins, []);
  assert.equal(rows.profileState, 'missing');
  assert.equal(rows.origin, 'unknown', 'an absent profile is not a native profile we can vouch for');
  assert.equal(rows.parseError, null);
});

test('collect is read-only: the profile tree is byte-identical after the call', () => {
  const home = tempHome();
  writeProfile(home, 'qt-desktop', {
    patch: '- id: compact\n  name: \'dsh-compact\'\n  disabled: true\n',
    bundles: ['dsh-compact'],
  });
  const dir = path.join(home, 'profiles', 'qt-desktop');
  const before = fs.readdirSync(dir).sort().map((f) => f + ':' + fs.statSync(path.join(dir, f)).mtimeMs).join('|');
  inventory.collectProfilePlugins({ dshHome: home, profileName: 'qt-desktop' });
  const after = fs.readdirSync(dir).sort().map((f) => f + ':' + fs.statSync(path.join(dir, f)).mtimeMs).join('|');
  assert.equal(before, after, 'no file was created, modified, or touched');
});

// ---- t94 返工（t92 F1–F4 + 次要项）----

test('F1: every row carries kind bundle|plugin; kernel bundle rows are kind bundle', () => {
  const home = tempHome();
  writeProfile(home, 'qt-desktop', {
    patch: '- id: compact\n  name: \'dsh-compact\'\n',
    bundles: ['@deepseek-ai/dsh-base', 'dsh-compact'],
  });
  const rows = inventory.collectProfilePlugins({ dshHome: home, profileName: 'qt-desktop' });
  const byId = new Map(rows.plugins.map((p) => [p.id, p]));
  const base = byId.get('dsh-base');
  assert.ok(base, 'kernel bundle surfaces under its canonical id');
  assert.equal(base.kind, 'bundle', 'bundle-only row is kind bundle');
  assert.equal(base.packageName, '@deepseek-ai/dsh-base', 'packageName kept non-sensitively');
  const compact = byId.get('compact');
  assert.ok(compact, 'F2: patch id and bundle package dedupe into one row');
  assert.equal(compact.kind, 'plugin', 'declared both ways is a plugin instance row');
  assert.equal(compact.packageName, 'dsh-compact');
  assert.ok(!byId.has('dsh-compact'), 'F2: no second row keyed by the package name');
});

test('F2: patch id and bundle package for the same plugin dedupe with canonical id', () => {
  const home = tempHome();
  writeProfile(home, 'web-desktop', {
    patch: '- id: wallpaper-engine\n  name: \'dsh-plugin-wallpaper-engine\'\n',
    bundles: ['dsh-plugin-wallpaper-engine'],
  });
  const rows = inventory.collectProfilePlugins({ dshHome: home, profileName: 'web-desktop' });
  const wall = rows.plugins.filter((p) => p.id === 'wallpaper-engine' || p.id === 'dsh-plugin-wallpaper-engine');
  assert.equal(wall.length, 1, 'canonical dedupe: exactly one row for one plugin');
  assert.equal(wall[0].id, 'wallpaper-engine', 'id is the canonical plugin id (joinable with Qt plugin.list)');
  assert.equal(wall[0].packageName, 'dsh-plugin-wallpaper-engine');
  assert.equal(wall[0].kind, 'plugin');
  assert.equal(wall[0].source, 'bundle+patch');
});

test('F3: unparseable patch yields state unknown, never a fake disabled:true', () => {
  const home = tempHome();
  writeProfile(home, 'qt-desktop', {
    patch: '- insert: [unclosed\n  bad yaml: : :\n',
    bundles: ['dsh-compact'],
  });
  const rows = inventory.collectProfilePlugins({ dshHome: home, profileName: 'qt-desktop' });
  assert.ok(rows.parseError);
  const compact = rows.plugins.find((p) => p.id === 'dsh-compact' || p.id === 'compact');
  assert.ok(compact);
  assert.equal(compact.state, 'unknown', 'unreliable patch means state unknown');
  assert.equal(compact.enabled, null, 'enabled is null (unknown), not false-by-lie');
  assert.equal(compact.disabled, false, 'no fabricated disabled declaration');
});

test('F4: state and source axes exist; capability stays unknown statically', () => {
  const home = tempHome();
  writeProfile(home, 'qt-desktop', {
    patch: '- id: compact\n  name: \'dsh-compact\'\n  disabled: true\n- id: market\n  name: \'dsh-unified-market\'\n',
    bundles: ['dsh-compact'],
  });
  const rows = inventory.collectProfilePlugins({ dshHome: home, profileName: 'qt-desktop' });
  const compact = rows.plugins.find((p) => p.id === 'compact');
  assert.equal(compact.state, 'disabled', 'explicit disabled declaration → state disabled');
  assert.equal(compact.source, 'bundle+patch');
  const market = rows.plugins.find((p) => p.id === 'market');
  assert.equal(market.state, 'enabled');
  assert.equal(market.source, 'patch');
  assert.equal(market.packageName, 'dsh-unified-market', 'patch name is the package identity');
  for (const row of rows.plugins) {
    assert.equal(row.capability, 'unknown', 'capability is not statically observable');
  }
});

test('F4b: removed reason distinguishable from patch-disabled; removed-only id visible', () => {
  const home = tempHome();
  writeProfile(home, 'web-desktop', {
    patch: '- id: plugin-a\n  name: \'dsh-plugin-a\'\n  disabled: true\n',
    bundles: ['dsh-compact'],
  });
  const rows = inventory.collectProfilePlugins({
    dshHome: home, profileName: 'web-desktop', removedPlugins: ['dsh-compact', 'never-declared'],
  });
  const compact = rows.plugins.find((p) => p.id === 'compact');
  assert.ok(compact, 'F8: removed-only id still produces a row (visible, not vanished)');
  assert.equal(compact.state, 'removed');
  assert.equal(compact.disabled, true);
  assert.equal(compact.source, 'bundle', 'declared bundle keeps its source; removal is a state');
  const pluginA = rows.plugins.find((p) => p.id === 'plugin-a');
  assert.equal(pluginA.state, 'disabled');
  assert.equal(pluginA.source, 'patch');
  const never = rows.plugins.find((p) => p.id === 'never-declared');
  assert.ok(never && never.state === 'removed');
  assert.equal(never.source, 'removed-only', 'only a never-declared id has removed-only source');
});

test('F5: a broken package.json surfaces in configErrors instead of vanishing bundles', () => {
  const home = tempHome();
  const dir = path.join(home, 'profiles', 'qt-desktop');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), '[]\n');
  fs.writeFileSync(path.join(dir, 'package.json'), '{ this is not json');
  const rows = inventory.collectProfilePlugins({ dshHome: home, profileName: 'qt-desktop' });
  assert.ok(Array.isArray(rows.configErrors) && rows.configErrors.length >= 1,
    'config error is reported, not swallowed');
  assert.equal(rows.parseError, null, 'patch was fine');
});

test('F6: profileName is validated; traversal is rejected loudly', () => {
  const home = tempHome();
  writeProfile(home, 'real', { patch: '[]\n', bundles: ['dsh-compact'] });
  assert.throws(() => inventory.collectProfilePlugins({ dshHome: home, profileName: '../profiles/real' }),
    /profile name/i, 'path traversal is rejected, not silently redirected');
  assert.throws(() => inventory.collectProfilePlugins({ dshHome: home, profileName: 'a/b' }),
    /profile name/i);
  const ok = inventory.collectProfilePlugins({ dshHome: home, profileName: 'real' });
  assert.equal(ok.plugins.length, 1);
});

test('F7: path-shaped names are reduced to basename; paths never enter the output', () => {
  const home = tempHome();
  writeProfile(home, 'qt-desktop', {
    patch: '- id: probe\n  name: \'/tmp/secret/path/qt-entry-probe.js\'\n',
    bundles: [],
  });
  const rows = inventory.collectProfilePlugins({ dshHome: home, profileName: 'qt-desktop' });
  const probe = rows.plugins.find((p) => p.id === 'probe');
  assert.ok(probe);
  assert.equal(probe.name, 'qt-entry-probe.js', 'only the basename is exposed');
  assert.ok(JSON.stringify(rows).indexOf('/tmp/secret') === -1, 'no absolute path in output');
});

test('F5b: config errors do not crash the inventory; parseError and configErrors coexist', () => {
  const home = tempHome();
  const dir = path.join(home, 'profiles', 'web-desktop');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), '- insert: [oops\n');
  fs.writeFileSync(path.join(dir, 'package.json'), 'nope{');
  const rows = inventory.collectProfilePlugins({ dshHome: home, profileName: 'web-desktop' });
  assert.ok(rows.parseError);
  assert.ok(rows.configErrors.length >= 1);
  assert.ok(Array.isArray(rows.plugins));
});

test('F6b: profile path errors never echo the caller-supplied path', () => {
  const home = tempHome();
  const evil = path.join(home, '..', 'secret-profile');
  let message = '';
  try {
    inventory.collectProfilePlugins({ dshHome: home, profileName: evil });
  } catch (err) {
    message = String(err && err.message || err);
  }
  assert.match(message, /profile name|profiles root/i);
  assert.ok(!message.includes('secret-profile'), 'error text must not leak the path');
});

test('F6c: a symlinked profile directory is untrusted and is never read', (t) => {
  const home = tempHome();
  const outside = path.join(home, 'outside-profile');
  fs.mkdirSync(outside, { recursive: true });
  fs.mkdirSync(path.join(home, 'profiles'), { recursive: true });
  fs.writeFileSync(path.join(outside, 'package.json'), JSON.stringify({
    dsh: { profile: { bundles: ['dsh-secret-bundle'] } },
  }));
  try {
    fs.symlinkSync(outside, path.join(home, 'profiles', 'qt-desktop'), 'dir');
  } catch (err) {
    t.skip('symlink unavailable: ' + err.message);
    return;
  }
  const rows = inventory.collectProfilePlugins({ dshHome: home, profileName: 'qt-desktop' });
  assert.equal(rows.profileState, 'untrusted');
  assert.deepEqual(rows.plugins, []);
  assert.ok(rows.configErrors.length >= 1);
  assert.ok(!JSON.stringify(rows).includes('dsh-secret-bundle'));
});

test('F6d: a symlinked package.json is refused, not followed outside the profile', (t) => {
  const home = tempHome();
  const dir = writeProfile(home, 'qt-desktop', { patch: '[]\n', bundles: [] });
  const secret = path.join(home, 'secret-package.json');
  fs.writeFileSync(secret, JSON.stringify({ dsh: { profile: { bundles: ['dsh-secret-bundle'] } } }));
  try {
    fs.unlinkSync(path.join(dir, 'package.json'));
    fs.symlinkSync(secret, path.join(dir, 'package.json'), 'file');
  } catch (err) {
    t.skip('symlink unavailable: ' + err.message);
    return;
  }
  const rows = inventory.collectProfilePlugins({ dshHome: home, profileName: 'qt-desktop' });
  assert.equal(rows.profileState, 'present');
  assert.ok(rows.configErrors.length >= 1);
  assert.ok(!JSON.stringify(rows).includes('dsh-secret-bundle'));
});

test('F7b: path-shaped patch ids are rejected and never enter the output', () => {
  const home = tempHome();
  writeProfile(home, 'qt-desktop', {
    patch: "- id: '/tmp/secret/path/plugin-id'\n  name: 'x'\n",
    bundles: [],
  });
  const rows = inventory.collectProfilePlugins({ dshHome: home, profileName: 'qt-desktop' });
  assert.ok(rows.configErrors.length >= 1, 'the rejected id is reported');
  assert.ok(!JSON.stringify(rows).includes('/tmp/secret'), 'no absolute path in output');
});

test('F11: patch parse errors keep the YAML line and column', () => {
  const home = tempHome();
  writeProfile(home, 'qt-desktop', {
    patch: '- insert: [unclosed\n  bad yaml: : :\n',
    bundles: [],
  });
  const rows = inventory.collectProfilePlugins({ dshHome: home, profileName: 'qt-desktop' });
  assert.match(rows.parseError, /第 2 行第 3 列/);
});

test('an empty patch file is an empty declaration list, not a parse error', () => {
  const home = tempHome();
  writeProfile(home, 'qt-desktop', { patch: '# no patches yet\n', bundles: ['@deepseek-ai/dsh-base'] });
  const rows = inventory.collectProfilePlugins({ dshHome: home, profileName: 'qt-desktop' });
  assert.equal(rows.parseError, null);
  assert.deepEqual(rows.configErrors, []);
  assert.equal(rows.plugins.length, 1);
  assert.equal(rows.plugins[0].id, 'dsh-base');
});
