import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const snap = require(path.join(ROOT, 'lib', 'desktop', 'plugin-inventory-snapshot.js'));

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 't106-snapshot-'));
}

function profileDir(home, name) {
  const dir = path.join(home, 'profiles', name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeProfile(home, name, { bundles = [], packages = [], patch = '' } = {}) {
  const dir = profileDir(home, name);
  const deps = {};
  for (const pkg of packages) deps[pkg] = '1.0.0';
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
    name: `fixture-${name}`,
    private: true,
    dependencies: deps,
    dsh: { profile: { bundles } },
  }, null, 2) + '\n');
  if (patch) fs.writeFileSync(path.join(dir, 'cordis.patch.yml'), patch);
  return dir;
}

function installPackage(dir, pkg) {
  const target = path.join(dir, 'node_modules', ...pkg.split('/'));
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'package.json'), JSON.stringify({ name: pkg, version: '1.0.0' }));
}

function build(home, activeProfile = 'qt-desktop') {
  return snap.writePluginInventorySnapshot({ dshHome: home, activeProfile });
}

function entriesByPackage(result) {
  assert.equal(result.ok, true, result.errorCode);
  const map = new Map();
  for (const entry of result.snapshot.entries) {
    map.set(`${entry.kind}:${entry.packageName}:${entry.declarationId}`, entry);
  }
  return map;
}

test('writes a versioned, redacted snapshot with only enum error codes', () => {
  const home = tempHome();
  const profile = writeProfile(home, 'qt-desktop', {
    bundles: ['@a/pet'],
    patch: "- id: pet-a\n  name: '@a/pet'\n",
  });
  installPackage(profile, '@a/pet');
  // 第二个 profile 用符号链接指向外部 patch：只允许出现枚举码，不允许泄露目标路径。
  const web = writeProfile(home, 'web-desktop', { bundles: ['@b/pet'] });
  const outside = path.join(home, 'outside-secret.yml');
  fs.writeFileSync(outside, '- id: secret-entry\n  name: secret-entry\n');
  fs.symlinkSync(outside, path.join(web, 'cordis.patch.yml'));

  const result = build(home);
  assert.equal(result.ok, true);
  assert.ok(result.file.endsWith(path.join('desktop', 'qt', 'plugin-inventory.qt-desktop.v1.json')));
  assert.equal(fs.statSync(result.file).mode & 0o777, 0o600);
  const parsed = JSON.parse(fs.readFileSync(result.file, 'utf8'));
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.activeProfile, 'qt-desktop');
  assert.deepEqual(parsed.profiles.map((p) => p.name).sort(), ['qt-desktop', 'web-desktop']);

  const allowed = new Set([
    'key', 'profile', 'kind', 'origin', 'packageName', 'declarationId', 'name',
    'distributionClass', 'state', 'enabled', 'disabled', 'installed',
    'manifestPresent', 'source', 'capability',
  ]);
  for (const entry of parsed.entries) {
    for (const key of Object.keys(entry)) assert.ok(allowed.has(key), key);
    assert.equal(entry.capability, 'unknown');
    assert.match(entry.key, /^[a-f0-9]{64}$/);
  }
  const raw = JSON.stringify(parsed);
  assert.ok(!raw.includes(home), 'home path must not leak');
  assert.ok(!raw.includes('outside-secret'), 'symlink target must not leak');
  assert.ok(!raw.includes('secret-entry'), 'content behind a refused symlink must not be read');
  const webProfile = parsed.profiles.find((p) => p.name === 'web-desktop');
  assert.equal(webProfile.profileState, 'present');
  assert.ok(webProfile.configErrorCodes.includes('cordis.patch.yml_symlink_refused'));
  assert.equal(webProfile.parseError, 'patch_unreadable');
  assert.ok(webProfile.configErrorCodes.every((code) => /^[a-z0-9_.-]+$/.test(code)));
});

test('declaration order and two-scope reversal keep the same keys', () => {
  const homeA = tempHome();
  const dirA = writeProfile(homeA, 'qt-desktop', {
    bundles: ['@a/pet', '@b/pet'],
    patch: "- id: pet-a\n  name: '@a/pet'\n- id: pet-b\n  name: '@b/pet'\n",
  });
  installPackage(dirA, '@a/pet');
  installPackage(dirA, '@b/pet');
  const a = build(homeA);

  const homeB = tempHome();
  const dirB = writeProfile(homeB, 'qt-desktop', {
    bundles: ['@a/pet', '@b/pet'],
    patch: "- id: pet-b\n  name: '@b/pet'\n- id: pet-a\n  name: '@a/pet'\n",
  });
  installPackage(dirB, '@a/pet');
  installPackage(dirB, '@b/pet');
  const b = build(homeB);

  assert.equal(a.ok && b.ok, true);
  const byKey = new Map(a.snapshot.entries.map((entry) => [entry.key, entry]));
  for (const entry of b.snapshot.entries) {
    const twin = byKey.get(entry.key);
    assert.ok(twin, `missing stable key for ${entry.packageName}/${entry.declarationId}`);
    assert.equal(twin.name, entry.name);
    assert.equal(twin.state, entry.state);
  }
  const pluginKeys = a.snapshot.entries.filter((e) => e.kind === 'plugin').map((e) => e.key);
  assert.equal(new Set(pluginKeys).size, 2);
});

test('same package multiple entries get distinct, stable keys', () => {
  const home = tempHome();
  const dir = writeProfile(home, 'qt-desktop', {
    bundles: ['@a/pet'],
    patch: "- id: pet-a\n  name: '@a/pet'\n- id: pet-b\n  name: '@a/pet'\n",
  });
  installPackage(dir, '@a/pet');
  const result = build(home);
  assert.equal(result.ok, true);
  const plugins = result.snapshot.entries.filter((e) => e.kind === 'plugin');
  assert.equal(plugins.length, 2);
  assert.notEqual(plugins[0].key, plugins[1].key);
  assert.deepEqual(plugins.map((e) => e.declarationId).sort(), ['pet-a', 'pet-b']);
  assert.ok(plugins.every((e) => e.packageName === '@a/pet'));
});

test('anonymous duplicate declarations become unknown/conflict, never order-picked', () => {
  const home = tempHome();
  writeProfile(home, 'qt-desktop', {
    packages: ['@a/pet'],
    patch: "- id: anonymous\n  name: not-a-known-package\n- id: anonymous\n  name: also-not-known\n",
  });
  const result = build(home);
  assert.equal(result.ok, true);
  const plugins = result.snapshot.entries.filter((e) => e.kind === 'plugin');
  assert.equal(plugins.length, 1);
  assert.equal(plugins[0].state, 'unknown');
  assert.equal(plugins[0].enabled, null);
  assert.equal(plugins[0].packageName, null);
  assert.equal(plugins[0].name, 'anonymous');
  const profile = result.snapshot.profiles.find((p) => p.name === 'qt-desktop');
  assert.ok(profile.configErrorCodes.includes('entry_identity_conflict'));
});

test('file limits fail closed with an enum parse error', () => {
  const home = tempHome();
  writeProfile(home, 'qt-desktop', {
    bundles: ['@a/pet'],
    patch: '- id: pet-a\n  name: "@a/pet"\n' + '# pad\n'.repeat(snap.SNAPSHOT_MAX_PATCH_BYTES / 5 + 10),
  });
  const result = build(home);
  assert.equal(result.ok, true);
  const profile = result.snapshot.profiles.find((p) => p.name === 'qt-desktop');
  assert.equal(profile.parseError, 'patch_too_large');
  assert.ok(profile.configErrorCodes.includes('cordis.patch.yml_too_large'));
  assert.ok(result.snapshot.entries.length > 0);
  assert.ok(result.snapshot.entries.every((entry) => entry.kind === 'bundle'));
});

test('activeProfile gets a separate file so concurrent launches do not cross', () => {
  const home = tempHome();
  writeProfile(home, 'qt-desktop', { bundles: ['@a/pet'] });
  writeProfile(home, 'web-desktop', { bundles: ['@b/pet'] });
  const qt = snap.writePluginInventorySnapshot({ dshHome: home, activeProfile: 'qt-desktop' });
  const web = snap.writePluginInventorySnapshot({ dshHome: home, activeProfile: 'web-desktop' });
  assert.equal(qt.ok, true);
  assert.equal(web.ok, true);
  assert.notEqual(qt.file, web.file);
  assert.equal(JSON.parse(fs.readFileSync(qt.file, 'utf8')).activeProfile, 'qt-desktop');
  assert.equal(JSON.parse(fs.readFileSync(web.file, 'utf8')).activeProfile, 'web-desktop');
});

test('oversize snapshot fails closed before writing or returning a path', () => {
  const home = tempHome();
  const bundles = [];
  for (let i = 0; i < 500; i += 1) {
    bundles.push('@x/' + 'a'.repeat(180) + String(i).padStart(4, '0'));
  }
  writeProfile(home, 'qt-desktop', { bundles });
  const result = build(home);
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, 'snapshot_too_large');
  assert.equal(result.file, undefined);
  assert.ok(!fs.existsSync(path.join(home, 'desktop', 'qt')));
});

test('F1: a real child gets the current path or empty, never a stale parent value', () => {
  const home = tempHome();
  const dir = writeProfile(home, 'qt-desktop', { bundles: ['@a/pet'] });
  installPackage(dir, '@a/pet');
  const stale = path.join(home, 'stale-old-launch.json');
  const previous = process.env[snap.DSH_QT_PLUGIN_INVENTORY_ENV];
  process.env[snap.DSH_QT_PLUGIN_INVENTORY_ENV] = stale;
  try {
    const success = build(home);
    assert.equal(success.ok, true, success.errorCode);
    assert.equal(success.file, path.join(home, 'desktop', 'qt', 'plugin-inventory.qt-desktop.v1.json'));

    const successEnv = { ...process.env, ...snap.pluginInventoryEnvFor(success) };
    assert.equal(successEnv[snap.DSH_QT_PLUGIN_INVENTORY_ENV], success.file);
    const successChild = spawnSync(process.execPath, [
      '-e', 'process.stdout.write(process.env.DSH_QT_PLUGIN_INVENTORY || "")',
    ], { env: successEnv, encoding: 'utf8' });
    assert.equal(successChild.status, 0);
    assert.equal(successChild.stdout, success.file);

    // 先保住一份旧快照，再用超过最终字节上限的数据让本次构建失败。
    const before = fs.readFileSync(success.file);
    const bundles = [];
    for (let i = 0; i < 254; i += 1) {
      bundles.push('@x/' + 'a'.repeat(180) + String(i).padStart(4, '0'));
    }
    writeProfile(home, 'qt-desktop', { bundles });
    const failed = build(home);
    assert.equal(failed.ok, false);
    assert.equal(failed.errorCode, 'snapshot_too_large');
    assert.ok(fs.readFileSync(success.file).equals(before), 'failed build must not delete another launch snapshot');

    const failedEnv = { ...process.env, ...snap.pluginInventoryEnvFor(failed) };
    assert.equal(failedEnv[snap.DSH_QT_PLUGIN_INVENTORY_ENV], '');
    const failedChild = spawnSync(process.execPath, [
      '-e', 'process.stdout.write(process.env.DSH_QT_PLUGIN_INVENTORY || "")',
    ], { env: failedEnv, encoding: 'utf8' });
    assert.equal(failedChild.status, 0);
    assert.equal(failedChild.stdout, '');
  } finally {
    if (previous === undefined) delete process.env[snap.DSH_QT_PLUGIN_INVENTORY_ENV];
    else process.env[snap.DSH_QT_PLUGIN_INVENTORY_ENV] = previous;
  }
});

test('F2: private directory and temp file are created with POSIX modes', { skip: process.platform === 'win32' }, () => {
  const home = tempHome();
  const dir = writeProfile(home, 'qt-desktop', { bundles: ['@a/pet'] });
  installPackage(dir, '@a/pet');
  const configDir = path.join(home, 'desktop', 'qt');
  fs.mkdirSync(configDir, { recursive: true, mode: 0o755 });

  let opened = null;
  const originalOpen = fs.openSync;
  fs.openSync = function patchedOpen(file, flags, mode) {
    const fd = originalOpen.call(fs, file, flags, mode);
    if (String(file).includes('.tmp-')) {
      opened = { flags: String(flags), mode, actualMode: fs.fstatSync(fd).mode & 0o777 };
    }
    return fd;
  };
  let result;
  try {
    result = build(home);
  } finally {
    fs.openSync = originalOpen;
  }
  assert.equal(result.ok, true, result.errorCode);
  assert.ok(opened, 'snapshot temp file must be opened explicitly');
  assert.equal(opened.flags.includes('wx'), true);
  assert.equal(opened.mode & 0o777, 0o600);
  assert.equal(opened.actualMode, 0o600);
  assert.equal(fs.statSync(configDir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(result.file).mode & 0o777, 0o600);
  const leftovers = fs.readdirSync(configDir).filter((name) => name.includes('.tmp-'));
  assert.deepEqual(leftovers, []);
});

test('F3/F5: the cap is final UTF-8 bytes on disk, not compact JSON or nominal entry count', () => {
  const home = tempHome();
  const bundles = [];
  for (let i = 0; i < 254; i += 1) {
    bundles.push('@x/' + 'a'.repeat(180) + String(i).padStart(4, '0'));
  }
  writeProfile(home, 'qt-desktop', { bundles });
  const result = build(home);
  assert.equal(snap.SNAPSHOT_MAX_ENTRIES, 4096);
  assert.equal(result.ok, false, '254 entries compact to <256KiB but pretty-print above it');
  assert.equal(result.errorCode, 'snapshot_too_large');
  assert.equal(result.file, undefined);
  assert.equal(fs.existsSync(path.join(home, 'desktop', 'qt')), false);
});

test('F4: a patch name that changes semantic identity changes the key', () => {
  const homeA = tempHome();
  const dirA = writeProfile(homeA, 'qt-desktop', {
    packages: ['@a/pet'],
    patch: "- id: pet-a\n  name: '@a/pet'\n",
  });
  installPackage(dirA, '@a/pet');
  const withName = build(homeA);

  const homeB = tempHome();
  writeProfile(homeB, 'qt-desktop', {
    packages: ['@a/pet'],
    patch: '- id: pet-a\n',
  });
  const withoutName = build(homeB);

  const a = withName.snapshot.entries.find((entry) => entry.kind === 'plugin');
  const b = withoutName.snapshot.entries.find((entry) => entry.kind === 'plugin');
  assert.ok(a && b);
  assert.notEqual(a.key, b.key);
  assert.equal(a.packageName, '@a/pet');
  assert.equal(b.packageName, null);
  assert.equal(b.state, 'unknown');
});

test('invalid activeProfile fails closed without a file path', () => {
  const home = tempHome();
  writeProfile(home, 'qt-desktop', { bundles: ['@a/pet'] });
  const result = build(home, '../outside');
  assert.equal(result.ok, false);
  assert.equal(result.errorCode, 'invalid_profile');
  assert.equal(result.file, undefined);
});

test('failed build never exposes a path for injection', () => {
  const home = tempHome();
  fs.mkdirSync(path.join(home, 'profiles'), { recursive: true });
  fs.writeFileSync(path.join(home, 'profiles', 'qt-desktop'), 'not a directory');
  const result = build(home, 'qt-desktop');
  assert.equal(result.ok, true);
  assert.ok(!('dsHome' in result));
  // 路径本身仍是确定且存在的；但该 profile 的 profileState 必须是 untrusted。
  const snapshot = JSON.parse(fs.readFileSync(result.file, 'utf8'));
  const profile = snapshot.profiles.find((p) => p.name === 'qt-desktop');
  assert.equal(profile.profileState, 'untrusted');
  assert.ok(profile.configErrorCodes.includes('profile_not_directory'));
});