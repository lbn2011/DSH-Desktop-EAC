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
//   · patch 不可解析 → 该行不假装可用，整文件按空声明处理并如实返回
//     parseError，绝不抛异常中断清单。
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
  const allowed = new Set(['id', 'name', 'origin', 'distributionClass', 'enabled', 'disabled']);
  for (const row of rows.plugins) {
    for (const key of Object.keys(row)) {
      assert.ok(allowed.has(key), 'unexpected field ' + key + ' on row ' + row.id);
    }
  }
  for (const key of Object.keys(rows)) {
    assert.ok(['origin', 'profileName', 'plugins', 'parseError'].includes(key),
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
  const market = byId.get('dsh-unified-market');
  assert.ok(market, 'bundle package surfaces as a row');
  assert.equal(market.origin, 'web');
  assert.equal(market.enabled, true, 'a bundle with no disabled override is enabled');
  const base = byId.get('@deepseek-ai/dsh-base');
  assert.ok(base, 'kernel bundle still listed (id keeps the package name)');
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
  const row = rows.plugins.find((p) => p.id === 'dsh-compact');
  assert.ok(row);
  assert.equal(row.enabled, false, 'removed id passed by caller disables the row');
  // 不传 removedPlugins 时同一 profile 不受影响（未读全局 settings 的证明）。
  const untouched = inventory.collectProfilePlugins({ dshHome: home, profileName: 'web-desktop' });
  assert.equal(untouched.plugins.find((p) => p.id === 'dsh-compact').enabled, true);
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
  assert.equal(byId.get('dsh-compact').distributionClass, 'builtin');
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
  // patch 不可解析时禁用状态不可靠 → 不输出声称 enabled 的 patch 行；
  // bundle 行仍在（bundle 声明独立于 patch），enabled 以声明缺失保守处理。
  const compact = byId.get('dsh-compact');
  assert.ok(compact);
  assert.equal(compact.enabled, false, 'with an unreliable patch, bundles report conservatively');
});

test('an absent profile directory yields an empty honest inventory, not a crash', () => {
  const home = tempHome();
  const rows = inventory.collectProfilePlugins({ dshHome: home, profileName: 'qt-desktop' });
  assert.deepEqual(rows.plugins, []);
  assert.equal(rows.origin, 'native');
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
