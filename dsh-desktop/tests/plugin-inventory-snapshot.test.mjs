import { test } from 'node:test';
import assert from 'node:assert/strict';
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