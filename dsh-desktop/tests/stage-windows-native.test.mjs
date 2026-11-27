// Red/green tests for scripts/stage-windows-native.mjs.
//
// Everything here runs offline on KB-scale fixtures: a stand-in EAC runtime root, a Qt
// lock pointing at three staged artifacts, a windeployqt-shaped runtime directory with
// its own manifest, and a fixed-input lock for the launcher stub, node.exe, the VC++
// redistributable and the licence texts. Nothing is downloaded, nothing is installed and
// no real Windows binary is needed — the checks under test are about *which* files ship
// and whether the pinned bytes are the ones in hand.
//
// The one real consumer the fixture cannot fake is the compilation of dsh-desktop/lib,
// so the launcher is a stub that reports its own root and argv; that is enough to prove
// the tree is relocatable and the entry resolves inside it.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const SCRIPT = path.join(REPO, 'scripts', 'stage-windows-native.mjs');
const FETCH_QT = path.join(REPO, 'scripts', 'fetch-qt.mjs');

// Scratch space honours TMPDIR so a constrained runner keeps it on the volume with room.
const SCRATCH_ROOT = path.join(fs.mkdtempSync(path.join(ensureTmpDir(), 'windows-native-stage-')), 'cases');

function ensureTmpDir() {
  const base = process.env.TMPDIR && process.env.TMPDIR.length > 0 ? process.env.TMPDIR : os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return base;
}

function scratch(name) {
  fs.mkdirSync(SCRATCH_ROOT, { recursive: true });
  return fs.mkdtempSync(path.join(SCRATCH_ROOT, `${name}-`));
}

function run(args, options = {}) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    cwd: options.cwd ?? REPO,
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// A PE file only has to start with the DOS signature for the container check; the rest of
// the bytes are irrelevant to everything this script validates.
function peBytes(size = 128) {
  const buffer = Buffer.alloc(size, 0x00);
  buffer[0] = 0x4d;
  buffer[1] = 0x5a;
  buffer.fill(0x41, 2);
  return buffer;
}

function gzipBytes(size = 96) {
  const buffer = Buffer.alloc(size, 0x00);
  buffer[0] = 0x1f;
  buffer[1] = 0x8b;
  buffer.fill(0x42, 2);
  return buffer;
}

// The stand-in launcher: same contract shape (root derived from __dirname, argv
// forwarded) with none of the EAC runtime's dependencies.
const STUB_LAUNCHER = `#!/usr/bin/env node
'use strict';
const path = require('node:path');
const root = path.resolve(__dirname, '..', '..');
process.stdout.write(JSON.stringify({ root, argv: process.argv.slice(2), platform: process.platform }) + '\\n');
`;

// ---------------------------------------------------------------- fixture lists
//
// These mirror the constants inside the script. The "drift" tests below read the script
// source and fail if the two ever disagree, so a change to one side cannot silently
// leave the other behind.

const ROOT_FILE_NAMES = [
  'session-watcher.js',
  'client-update-defaults.json',
  'bundle-integrity.js',
  'stable-port.js',
  'stream-write-guard.js',
  'updater.js',
  'plugin-guard.js',
  'plugin-updater.js',
  'plugin-manager-state.js',
  'builtin-collision.js',
  'patch-row-heal.js',
  'profile-module-heal.js',
  'preset-sync.js',
  'compact-preset-migrate.js',
  'router-persona-preset-migrate.js',
];

const LIB_ROOT_FILE_NAMES = ['atomic-json.js', 'bundle-identity.js', 'plugin-copy.js'];

const LIB_DESKTOP_FILE_NAMES = [
  'desktop-launch.js',
  'proc.js',
  'platform.js',
  'runtime-paths.js',
  'environment.js',
  'profile.js',
  'full-composition.js',
  'runtime-patches.js',
  'boot-server.js',
  'package-manager.js',
  'plugin-remove.js',
  'qt-desktop.js',
  'qt-entry-probe.js',
  'plugin-inventory.js',
  'plugin-inventory-snapshot.js',
  'welcome-account.js',
  'guard-box.js',
  'companion-sync.js',
  'plugin-ops.js',
  'install-profile.js',
  'plugin-sync-registry.js',
  'lite-skins.js',
  'file-roots.js',
  'client-update.js',
  'update-sources.js',
  'update-signature.js',
  'update-platform.js',
  'update-backup.js',
  'update-host.js',
  'update-host-control.js',
  'update-data-binding.js',
  'update-package.js',
  'update-portable.js',
  'update-portable-lock.js',
  'update-portable-helper.js',
  'update-restart.js',
  'update-linux.js',
  'update-linux-root.js',
  'update-linux-helper.js',
  'update-appimage.js',
  'update-appimage-helper.js',
  'update-nsis.js',
  'update-nsis-helper.js',
  'update-helper-process.js',
  'update-process-owners.js',
  'update-archive.js',
  'update-portable-archive.ps1',
];

const SCRIPT_FILE_NAMES = [
  'desktop-launch.js',
  'eac-cli.js',
  'patch-session-manage.js',
  'patch-session-manage-021.js',
  'patch-deps.js',
  'onboarding.js',
  'plugin-manager-patch.js',
  'environment-diagnose.mjs',
  'fetch-qt.mjs',
];

const KERNEL_PACKAGE = 'dsh-desktop/node_modules/@deepseek-ai/dsh';
const KERNEL_BIN = path.join(KERNEL_PACKAGE, 'lib', 'bin.js');

// ---------------------------------------------------------------- fixtures

function writeKernel(root, { omitBin = false } = {}) {
  writeFile(
    path.join(root, KERNEL_PACKAGE, 'package.json'),
    `${JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.0.1', main: 'lib/bin.js' }, null, 2)}\n`,
  );
  if (!omitBin) writeFile(path.join(root, KERNEL_BIN), '// kernel\n');
}

// The compiled modules in a real runtime tree still contain the relative requires of their
// sources, and the assembler walks them to decide what the first launch needs. Writing the
// same specifiers into the fixture keeps that walk honest instead of letting it see a
// graph of inert comment lines.
function sourceSpecifiers(relativeModule) {
  // REPO is dsh-desktop itself, while the payload paths below are runtime-relative.
  const repoRelative = relativeModule.replace(/^dsh-desktop[\\/]/, '');
  const stem = repoRelative.replace(/\.(js|cjs|mjs)$/, '');
  const candidates = [path.join(REPO, `${stem}.ts`), path.join(REPO, `${stem}.js`), path.join(REPO, `${stem}.mjs`)];
  const source = candidates.find((file) => fs.existsSync(file));
  if (source === undefined) return [];
  const text = fs.readFileSync(source, 'utf8');
  const specifiers = new Set();
  const patterns = [
    /require\(\s*["'](\.{1,2}\/[^"']*)["']\s*\)/g,
    /from\s+["'](\.{1,2}\/[^"']*)["']/g,
    /import\(\s*["'](\.{1,2}\/[^"']*)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text)) !== null) specifiers.add(match[1]);
  }
  return [...specifiers].sort();
}

function fixtureModule(relativeModule) {
  const requires = sourceSpecifiers(relativeModule)
    .map((specifier) => `require(${JSON.stringify(specifier)});\n`)
    .join('');
  return `// fixture\n${requires}`;
}

function makeRuntime(root, { withLauncher = true } = {}) {
  writeFile(path.join(root, 'dsh-desktop', 'package.json'), '{"name":"eac-desktop-fixture","version":"0.0.0"}\n');
  writeFile(
    path.join(root, 'dsh-desktop', 'lib', 'desktop', 'desktop-launch.js'),
    fixtureModule('dsh-desktop/lib/desktop/desktop-launch.js'),
  );
  writeFile(
    path.join(root, 'dsh-desktop', 'lib', 'desktop', 'runtime-paths.js'),
    fixtureModule('dsh-desktop/lib/desktop/runtime-paths.js'),
  );
  for (const name of LIB_ROOT_FILE_NAMES) {
    writeFile(path.join(root, 'dsh-desktop', 'lib', name), fixtureModule(path.join('dsh-desktop', 'lib', name)));
  }
  for (const name of LIB_DESKTOP_FILE_NAMES) {
    writeFile(
      path.join(root, 'dsh-desktop', 'lib', 'desktop', name),
      fixtureModule(path.join('dsh-desktop', 'lib', 'desktop', name)),
    );
  }
  for (const name of ROOT_FILE_NAMES) {
    writeFile(path.join(root, 'dsh-desktop', name), fixtureModule(path.join('dsh-desktop', name)));
  }
  writeFile(path.join(root, 'dsh-desktop', 'assets', 'placeholder.txt'), 'assets\n');
  fs.mkdirSync(path.join(root, 'dsh-desktop', 'scripts'), { recursive: true });
  for (const name of SCRIPT_FILE_NAMES) {
    // desktop-launch.js is written below (or deliberately omitted); fetch-qt.mjs must be
    // the real script so the fixture exercises the true fetcher.
    if (name === 'desktop-launch.js') continue;
    if (name === 'fetch-qt.mjs') fs.copyFileSync(FETCH_QT, path.join(root, 'dsh-desktop', 'scripts', name));
    else writeFile(path.join(root, 'dsh-desktop', 'scripts', name), fixtureModule(path.join('dsh-desktop', 'scripts', name)));
  }
  if (withLauncher) writeFile(path.join(root, 'dsh-desktop', 'scripts', 'desktop-launch.js'), STUB_LAUNCHER);
  // A Linux build output carries a POSIX node here. It must not reach a Windows payload.
  writeFile(path.join(root, 'dsh-desktop', 'vendor', 'node', 'node'), '#!/bin/sh\nexit 0\n');
  fs.chmodSync(path.join(root, 'dsh-desktop', 'vendor', 'node', 'node'), 0o755);
  writeFile(path.join(root, 'dsh-desktop', 'vendor', 'npm', 'bin', 'npm-cli.js'), '// npm\n');
  writeFile(path.join(root, 'dsh-desktop', 'vendor', 'pnpm', 'bin', 'pnpm.cjs'), '// pnpm\n');
  writeKernel(root);
  const lock = makeQtLock();
  writeFile(path.join(root, 'dsh-desktop', 'scripts', 'qt-artifacts.lock.json'), `${JSON.stringify(lock, null, 2)}\n`);
  return { lock };
}

// The Qt lock for the fixture: one artifact per kind the assembler requires. Sizes and
// digests are real for the bytes written by makeQtSource, because fetch-qt verifies them.
function makeQtLock({ appBytes = peBytes(), addonBytes = peBytes(160), pluginBytes = gzipBytes() } = {}) {
  const app = {
    id: 'windows-x64-app',
    platform: 'windows-x64',
    kind: 'app',
    format: 'pe',
    file: 'dsh-qt-app.exe',
    stagedPath: 'dsh-qt-app.exe',
    artifactName: 'dsh-qt-app-Windows-X64',
    availability: 'ci-artifact',
    size: appBytes.length,
    sha256: sha256(appBytes),
    origin: { run: 'build', runId: 402, artifactId: 9001 },
  };
  const addon = {
    id: 'windows-x64-addon',
    platform: 'windows-x64',
    kind: 'addon',
    format: 'pe',
    file: 'qt-bridge.node',
    // Deliberately different from `file`: the fetcher writes stagedPath into the cache, so
    // a fixture that used the file name would not exercise the real layout.
    stagedPath: 'win32-x64/qt-bridge.node',
    artifactName: 'napi-prebuild-Windows-X64',
    availability: 'ci-artifact',
    size: addonBytes.length,
    sha256: sha256(addonBytes),
    origin: { run: 'build', runId: 402, artifactId: 9002 },
  };
  const plugin = {
    id: 'windows-x64-plugin',
    platform: 'windows-x64',
    kind: 'plugin',
    format: 'tar.gz',
    file: 'deepseek-ai-dsh-qt-app-0.1.0.tgz',
    stagedPath: 'deepseek-ai-dsh-qt-app-0.1.0.tgz',
    artifactName: 'dsh-qt-app-plugin',
    availability: 'ci-artifact',
    size: pluginBytes.length,
    sha256: sha256(pluginBytes),
    origin: { run: 'plugin', runId: 402, artifactId: 9003 },
  };
  return {
    schemaVersion: 1,
    provenance: {
      appRepository: 'fixture/dsh-qt-app',
      appCommit: 'a'.repeat(40),
      appVersion: '0.1.0',
      addonRepository: 'fixture/dsh-qt-napi',
      addonCommit: 'b'.repeat(40),
      testRun: 401,
      buildRun: 402,
      pluginRun: 402,
      pluginAppCommit: 'a'.repeat(40),
    },
    platforms: {
      'windows-x64': { status: 'verified', reason: null },
      'macos-arm64': { status: 'unavailable', reason: 'no macOS artifacts in this fixture' },
    },
    artifacts: [app, addon, plugin],
    bytes: { app: appBytes, addon: addonBytes, plugin: pluginBytes },
  };
}

function makeQtSource(root, lock) {
  for (const artifact of lock.artifacts) {
    if (artifact.platform !== 'windows-x64') continue;
    writeFile(path.join(root, artifact.artifactName, artifact.stagedPath), lock.bytes[artifact.kind]);
  }
  return root;
}

// A windeployqt-shaped deployment: the Qt libraries, qt.conf, the Windows platform plugin
// and one qml module, each pinned by the directory's own manifest.
function makeQtRuntime(root, overrides = {}) {
  const files = {
    'qt.conf': '[Paths]\nPlugins=plugins\nQml2Imports=qml\n',
    'Qt6Core.dll': peBytes(200).toString('binary'),
    'Qt6Gui.dll': peBytes(210).toString('binary'),
    'plugins/platforms/qwindows.dll': peBytes(220).toString('binary'),
    'qml/QtQuick/qmldir': 'module QtQuick\n',
    ...overrides,
  };
  const entries = [];
  for (const [relative, content] of Object.entries(files)) {
    const bytes = Buffer.from(content, 'binary');
    writeFile(path.join(root, relative), bytes);
    entries.push({ path: relative, size: bytes.length, sha256: sha256(bytes) });
  }
  writeFile(
    path.join(root, 'qt-runtime-manifest.json'),
    `${JSON.stringify({ schemaVersion: 1, platform: 'windows-x64', files: entries }, null, 2)}\n`,
  );
  return { root, entries };
}

// The fixed inputs: launcher stub, node.exe, VC++ redistributable, two licence texts and
// a README. Nothing here is a real Windows binary; only the pinned bytes matter.
function makeFixedInputs(root) {
  const files = {
    'EAC-Qt.exe': peBytes(320),
    'node.exe': peBytes(1024),
    'vc_redist.x64.exe': peBytes(2048),
    'licenses/Qt-LGPL-3.0-only.txt': Buffer.from('Qt LGPL fixture licence\n'),
    'licenses/Node-LICENSE.txt': Buffer.from('Node fixture licence\n'),
    'README-安装与测试.txt': Buffer.from('安装说明\n', 'utf8'),
  };
  const entries = [];
  for (const [relative, bytes] of Object.entries(files)) {
    writeFile(path.join(root, relative), bytes);
    const role = relative.startsWith('EAC-Qt')
      ? 'launcher'
      : relative === 'node.exe'
        ? 'node'
        : relative === 'vc_redist.x64.exe'
          ? 'vc-redist'
          : relative.startsWith('licenses/')
            ? 'license'
            : 'extra';
    entries.push({
      role,
      source: relative,
      // node.exe ships at the root for the installer stub; the assembler also writes the
      // copy runtime-paths.nodeExe() reads. The pin names the stub location.
      dest: role === 'node' ? 'node/node.exe' : relative,
      size: bytes.length,
      sha256: sha256(bytes),
    });
  }
  const lock = {
    schemaVersion: 1,
    platform: 'windows-x64',
    entries,
    qtRuntime: ['dsh-qt-app.exe', 'qt.conf', 'plugins/platforms/qwindows.dll'],
  };
  const file = path.join(root, 'fixed-inputs.json');
  writeFile(file, `${JSON.stringify(lock, null, 2)}\n`);
  return { file, lock, root };
}

function fullCase(name) {
  const root = scratch(name);
  const runtime = path.join(root, 'runtime');
  const { lock } = makeRuntime(runtime);
  const source = makeQtSource(path.join(root, 'source'), lock);
  const qtRuntime = makeQtRuntime(path.join(root, 'qt-runtime'));
  const inputs = makeFixedInputs(path.join(root, 'inputs'));
  return { root, runtime, source, qtRuntime, inputs, lock };
}

function stageArgs(kase, dest, extra = []) {
  return [
    '--runtime-root',
    kase.runtime,
    '--inputs',
    kase.inputs.file,
    '--source',
    kase.source,
    '--qt-runtime',
    kase.qtRuntime.root,
    '--dest',
    dest,
    ...extra,
  ];
}

function listTree(root, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(path.join(root, prefix), { withFileTypes: true })) {
    const relative = prefix ? path.join(prefix, entry.name) : entry.name;
    if (entry.isDirectory()) out.push(...listTree(root, relative));
    else out.push(relative.split(path.sep).join('/'));
  }
  return out;
}

// ---------------------------------------------------------------- usage

test('refuses to run without the required paths', () => {
  const result = run([]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--runtime-root is required/);
});

test('refuses an unknown flag', () => {
  const result = run(['--nope']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown argument --nope/);
});

test('refuses to fetch Qt without a --source', () => {
  const kase = fullCase('usage-src');
  const result = run([
    '--runtime-root',
    kase.runtime,
    '--inputs',
    kase.inputs.file,
    '--qt-runtime',
    kase.qtRuntime.root,
    '--dest',
    path.join(kase.root, 'out'),
  ]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--source is required unless --skip-qt/);
});

test('refuses to assemble Qt without a --qt-runtime', () => {
  const kase = fullCase('usage-qt');
  const result = run([
    '--runtime-root',
    kase.runtime,
    '--inputs',
    kase.inputs.file,
    '--source',
    kase.source,
    '--dest',
    path.join(kase.root, 'out'),
  ]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--qt-runtime is required unless --skip-qt/);
});

test('--help prints usage and exits 0', () => {
  const result = run(['--help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /stage-windows-native\.mjs --runtime-root DIR/);
  assert.match(result.stdout, /Fixed-input lock/);
});

// ---------------------------------------------------------------- runtime refusals

test('refuses an incomplete runtime and leaves no destination behind', () => {
  const kase = fullCase('incomplete');
  fs.rmSync(path.join(kase.runtime, 'dsh-desktop', 'vendor', 'pnpm'), { recursive: true });
  const dest = path.join(kase.root, 'out');
  const result = run(stageArgs(kase, dest));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--runtime-root is incomplete, missing: dsh-desktop\/vendor\/pnpm/);
  assert.equal(fs.existsSync(dest), false);
});

test('refuses a runtime without a compiled launcher', () => {
  const kase = fullCase('no-launcher');
  fs.rmSync(path.join(kase.runtime, 'dsh-desktop', 'scripts', 'desktop-launch.js'));
  const result = run(stageArgs(kase, path.join(kase.root, 'out')));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /has no compiled launcher at dsh-desktop\/scripts\/desktop-launch\.js/);
});

test('refuses a runtime that carries the Tauri shell payload', () => {
  const kase = fullCase('foreign');
  writeFile(path.join(kase.runtime, 'dpx', 'marker.txt'), 'tauri\n');
  const result = run(stageArgs(kase, path.join(kase.root, 'out')));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /carries payload the Qt-native tree must not ship: dpx/);
});

test('refuses a runtime without the bundled kernel', () => {
  const kase = fullCase('no-kernel');
  fs.rmSync(path.join(kase.runtime, 'dsh-desktop', 'node_modules'), { recursive: true });
  const result = run(stageArgs(kase, path.join(kase.root, 'out')));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /has no bundled kernel at dsh-desktop\/node_modules\/@deepseek-ai\/dsh\/lib\/bin\.js/);
  assert.match(result.stderr, /user overlay .* cannot replace it/);
});

test('refuses a kernel package that does not resolve bin.js', () => {
  const kase = fullCase('kernel-bin');
  // bin.js stays in place and the package.json is still there (both are required entries),
  // but it no longer parses — the shape a half-written install has, where the file exists
  // and the resolution still fails.
  writeFile(path.join(kase.runtime, 'dsh-desktop', 'package.json'), '{ this is not json');
  const result = run(stageArgs(kase, path.join(kase.root, 'out')));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /does not resolve @deepseek-ai\/dsh\/lib\/bin\.js/);
});

test('refuses to overwrite a non-empty destination and keeps its files', () => {
  const kase = fullCase('occupied');
  const dest = path.join(kase.root, 'out');
  writeFile(path.join(dest, 'keep.txt'), 'existing\n');
  const result = run(stageArgs(kase, dest));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--dest already exists and is not empty/);
  assert.equal(fs.readFileSync(path.join(dest, 'keep.txt'), 'utf8'), 'existing\n');
});

test('refuses a symlinked destination', () => {
  const kase = fullCase('symlink-dest');
  const real = path.join(kase.root, 'real');
  fs.mkdirSync(real, { recursive: true });
  const link = path.join(kase.root, 'link');
  fs.symlinkSync(real, link);
  const result = run(stageArgs(kase, link));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--dest is a symlink, refusing/);
});

test('refuses a missing Qt lock', () => {
  const kase = fullCase('no-lock');
  fs.rmSync(path.join(kase.runtime, 'dsh-desktop', 'scripts', 'qt-artifacts.lock.json'));
  const result = run(stageArgs(kase, path.join(kase.root, 'out')));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Qt artifact lock not found/);
});

// ---------------------------------------------------------------- fixed inputs

test('refuses a fixed input whose size does not match the pin', () => {
  const kase = fullCase('size-mismatch');
  fs.appendFileSync(path.join(kase.inputs.root, 'vc_redist.x64.exe'), 'x');
  const dest = path.join(kase.root, 'out');
  const result = run(stageArgs(kase, dest));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fixed input vc-redist has size \d+, expected \d+/);
  assert.equal(fs.existsSync(path.join(dest, 'dsh-desktop')), false, 'no partial tree may survive');
});

test('refuses a fixed input whose sha256 does not match the pin', () => {
  const kase = fullCase('sha-mismatch');
  const file = path.join(kase.inputs.root, 'node.exe');
  const bytes = fs.readFileSync(file);
  bytes[8] = 0x7f;
  fs.writeFileSync(file, bytes);
  const dest = path.join(kase.root, 'out');
  const result = run(stageArgs(kase, dest));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fixed input node has sha256 [0-9a-f]{64}, expected [0-9a-f]{64}/);
  assert.equal(fs.existsSync(path.join(dest, '.staging')), false);
});

test('refuses a fixed input that is missing from the inputs root', () => {
  const kase = fullCase('missing-input');
  fs.rmSync(path.join(kase.inputs.root, 'EAC-Qt.exe'));
  const result = run(stageArgs(kase, path.join(kase.root, 'out')));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fixed input launcher is missing: EAC-Qt\.exe/);
});

test('refuses a fixed input that is a symlink', () => {
  const kase = fullCase('symlink-input');
  const target = path.join(kase.inputs.root, 'EAC-Qt-real.exe');
  fs.renameSync(path.join(kase.inputs.root, 'EAC-Qt.exe'), target);
  fs.symlinkSync(target, path.join(kase.inputs.root, 'EAC-Qt.exe'));
  const result = run(stageArgs(kase, path.join(kase.root, 'out')));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fixed input launcher is a symlink, refusing: EAC-Qt\.exe/);
});

test('refuses an inputs lock written for another platform', () => {
  const kase = fullCase('platform');
  const lock = readJson(kase.inputs.file);
  lock.platform = 'linux-x64';
  writeFile(kase.inputs.file, `${JSON.stringify(lock, null, 2)}\n`);
  const result = run(stageArgs(kase, path.join(kase.root, 'out')));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--inputs is for platform "linux-x64", not windows-x64/);
});

test('refuses a launcher input that is not an .exe', () => {
  const kase = fullCase('launcher-ext');
  const lock = readJson(kase.inputs.file);
  const launcher = lock.entries.find((entry) => entry.role === 'launcher');
  launcher.dest = 'EAC-Qt.bin';
  writeFile(kase.inputs.file, `${JSON.stringify(lock, null, 2)}\n`);
  const result = run(stageArgs(kase, path.join(kase.root, 'out')));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\.dest must be an \.exe: EAC-Qt\.bin/);
});

test('refuses a node input declared outside the two paths the app reads', () => {
  const kase = fullCase('node-dest');
  const lock = readJson(kase.inputs.file);
  const node = lock.entries.find((entry) => entry.role === 'node');
  node.dest = 'vendor/node.exe';
  writeFile(kase.inputs.file, `${JSON.stringify(lock, null, 2)}\n`);
  const result = run(stageArgs(kase, path.join(kase.root, 'out')));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\.dest must be node\/node\.exe \(what the installer stub runs\)/);
});

// ---------------------------------------------------------------- Qt inputs

test('red: a Qt artifact with the wrong digest fails the assembly and leaves no tree', () => {
  const kase = fullCase('qt-digest');
  const staged = path.join(
    kase.source,
    'dsh-qt-app-Windows-X64',
    'dsh-qt-app.exe',
  );
  const bytes = fs.readFileSync(staged);
  bytes[16] = 0xff;
  fs.writeFileSync(staged, bytes);
  const dest = path.join(kase.root, 'out');
  const result = run(stageArgs(kase, dest));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fetch-qt failed with exit 1/);
  assert.equal(fs.existsSync(path.join(dest, 'dsh-desktop')), false);
  assert.equal(fs.existsSync(path.join(dest, '.staging')), false);
});

test('red: a Qt runtime file whose digest is wrong is refused by name', () => {
  const kase = fullCase('qt-runtime-digest');
  const file = path.join(kase.qtRuntime.root, 'Qt6Core.dll');
  const bytes = fs.readFileSync(file);
  bytes[10] = 0x7e;
  fs.writeFileSync(file, bytes);
  const result = run(stageArgs(kase, path.join(kase.root, 'out')));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--qt-runtime entry Qt6Core\.dll has sha256 [0-9a-f]{64}/);
});

test('red: an unlisted file in the Qt runtime is refused', () => {
  const kase = fullCase('qt-runtime-extra');
  writeFile(path.join(kase.qtRuntime.root, 'Qt6Network.dll'), peBytes(120));
  const result = run(stageArgs(kase, path.join(kase.root, 'out')));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--qt-runtime contains files the manifest does not list: Qt6Network\.dll/);
});

test('red: a Qt runtime without the Windows platform plugin is refused', () => {
  const kase = fullCase('qt-no-platform');
  fs.rmSync(path.join(kase.qtRuntime.root, 'plugins', 'platforms', 'qwindows.dll'));
  const manifest = readJson(path.join(kase.qtRuntime.root, 'qt-runtime-manifest.json'));
  manifest.files = manifest.files.filter((file) => file.path !== 'plugins/platforms/qwindows.dll');
  writeFile(path.join(kase.qtRuntime.root, 'qt-runtime-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const result = run(stageArgs(kase, path.join(kase.root, 'out')));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /staged Qt tree is not usable: .*qwindows\.dll/);
});

test('red: a Qt runtime symlink is refused before anything is copied', () => {
  const kase = fullCase('qt-symlink');
  const outside = path.join(kase.root, 'outside.dll');
  fs.writeFileSync(outside, peBytes(64));
  fs.symlinkSync(outside, path.join(kase.qtRuntime.root, 'Qt6Qml.dll'));
  const result = run(stageArgs(kase, path.join(kase.root, 'out')));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--qt-runtime contains a symlink, refusing: Qt6Qml\.dll/);
});

// ---------------------------------------------------------------- Windows path rules

test('refuses a reserved device name declared in the Qt runtime', () => {
  const kase = fullCase('reserved-qt');
  const runtime = makeQtRuntime(path.join(kase.root, 'qt-runtime-aux'), { 'aux.txt': 'CON-ish\n' });
  const result = run([
    '--runtime-root',
    kase.runtime,
    '--inputs',
    kase.inputs.file,
    '--source',
    kase.source,
    '--qt-runtime',
    runtime.root,
    '--dest',
    path.join(kase.root, 'out'),
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /is not a valid relative path: uses a reserved Windows device name \(aux\.txt\)/);
});

test('refuses a reserved device name that arrives through the copied runtime tree', () => {
  const kase = fullCase('reserved-copied');
  // assets/ is copied wholesale from the runtime root, so a bad name here is only ever
  // seen by the final path audit — this is the case that proves the audit is wired in.
  writeFile(path.join(kase.runtime, 'dsh-desktop', 'assets', 'CON.txt'), 'reserved\n');
  const dest = path.join(kase.root, 'out');
  const result = run(stageArgs(kase, dest));
  assert.equal(result.status, 1);
  assert.match(result.stderr, /is not installable on Windows: .*reserved Windows device name \(CON\.txt\)/);
  // The destination directory itself may exist (as it does for every refusal); what must
  // never survive is a usable tree.
  assert.deepEqual(fs.existsSync(dest) ? listTree(dest) : [], [], 'a tree Windows cannot install must not be published');
});

test('refuses two payload names that differ only by case', () => {
  const kase = fullCase('case-collision');
  makeQtRuntime(path.join(kase.root, 'qt-runtime-case'), { 'qt6core.dll': 'collision\n' });
  // Rebuild the fixture runtime with both spellings listed so the copy step succeeds and
  // the collision is detected on the finished tree.
  const dir = path.join(kase.root, 'qt-runtime-case');
  fs.rmSync(path.join(dir, 'Qt6Core.dll'));
  const manifest = readJson(path.join(dir, 'qt-runtime-manifest.json'));
  const core = Buffer.from(peBytes(200).toString('binary'), 'binary');
  writeFile(path.join(dir, 'Qt6Core.dll'), core);
  manifest.files = manifest.files.map((file) =>
    file.path === 'Qt6Core.dll' ? { ...file, size: core.length, sha256: sha256(core) } : file,
  );
  writeFile(path.join(dir, 'qt-runtime-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const result = run([
    '--runtime-root',
    kase.runtime,
    '--inputs',
    kase.inputs.file,
    '--source',
    kase.source,
    '--qt-runtime',
    dir,
    '--dest',
    path.join(kase.root, 'out'),
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /collides with .* on a case-insensitive file system/);
});

// ---------------------------------------------------------------- green

test('green: assembles a Windows payload from the pinned inputs', () => {
  const kase = fullCase('green');
  const dest = path.join(kase.root, 'out');
  const result = run(stageArgs(kase, dest));
  assert.equal(result.status, 0, result.stderr);

  for (const relative of [
    // launcher + entry
    'EAC-Qt.exe',
    'dsh-desktop/scripts/desktop-launch.js',
    // one verified node.exe at both paths the two consumers read
    'node/node.exe',
    'dsh-desktop/vendor/node/node.exe',
    // installer-side payload
    'vc_redist.x64.exe',
    'licenses/Qt-LGPL-3.0-only.txt',
    'licenses/Node-LICENSE.txt',
    'README-安装与测试.txt',
    // Qt: executable from the lock, deployment from the runtime directory
    'dsh-desktop/vendor/qt/windows-x64/app/dsh-qt-app.exe',
    'dsh-desktop/vendor/qt/windows-x64/app/Qt6Core.dll',
    'dsh-desktop/vendor/qt/windows-x64/app/plugins/platforms/qwindows.dll',
    'dsh-desktop/vendor/qt/windows-x64/app/qml/QtQuick/qmldir',
    'dsh-desktop/vendor/qt/windows-x64/app/qt-runtime-manifest.json',
    'dsh-desktop/vendor/qt/windows-x64/addon/qt-bridge.node',
    'dsh-desktop/vendor/qt/windows-x64/plugin/deepseek-ai-dsh-qt-app-0.1.0.tgz',
    // runtime allowlist
    'dsh-desktop/vendor/npm/bin/npm-cli.js',
    'dsh-desktop/vendor/pnpm/bin/pnpm.cjs',
    'dsh-desktop/scripts/qt-artifacts.lock.json',
    'dsh-desktop/scripts/fetch-qt.mjs',
    'stage-manifest.json',
  ]) {
    assert.ok(fs.existsSync(path.join(dest, relative)), `expected ${relative}`);
  }

  const manifest = readJson(path.join(dest, 'stage-manifest.json'));
  assert.equal(manifest.kind, 'windows-native-stage');
  assert.equal(manifest.platform, 'windows-x64');
  assert.equal(manifest.entry, 'node dsh-desktop/scripts/desktop-launch.js');
  assert.equal(manifest.installerStub, 'EAC-Qt.exe');
  assert.equal(manifest.bundledNode, 'dsh-desktop/vendor/node/node.exe');
  assert.equal(manifest.stubNode, 'node/node.exe');
  assert.equal(manifest.qt.platform, 'windows-x64');
  assert.deepEqual(
    manifest.fixedInputs.map((entry) => entry.role).sort(),
    ['extra', 'launcher', 'license', 'license', 'node', 'vc-redist'],
  );
  assert.equal(fs.existsSync(path.join(dest, '.staging')), false);

  // Both node.exe copies are the verified input, byte for byte.
  const pinned = fs.readFileSync(path.join(kase.inputs.root, 'node.exe'));
  assert.deepEqual(fs.readFileSync(path.join(dest, 'node/node.exe')), pinned);
  assert.deepEqual(fs.readFileSync(path.join(dest, 'dsh-desktop/vendor/node/node.exe')), pinned);
});

test('green: the POSIX node and the Tauri payload never reach the Windows tree', () => {
  const kase = fullCase('no-posix');
  const dest = path.join(kase.root, 'out');
  const result = run(stageArgs(kase, dest));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.existsSync(path.join(dest, 'dsh-desktop/vendor/node/node')), false);
  for (const name of ['sidecar', 'dpx', 'ui-skin-manager']) {
    assert.equal(fs.existsSync(path.join(dest, name)), false, `${name} must not be staged`);
  }
});

test('green: the assembled entry is relocatable and forwards arguments', () => {
  const kase = fullCase('relocate');
  const dest = path.join(kase.root, 'stage output dir');
  assert.equal(run(stageArgs(kase, dest)).status, 0);

  const first = spawnSync(process.execPath, [path.join(dest, 'dsh-desktop', 'scripts', 'desktop-launch.js'), '--json'], {
    encoding: 'utf8',
  });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(JSON.parse(first.stdout.trim()).root, dest);

  const moved = path.join(kase.root, 'moved stage dir');
  fs.renameSync(dest, moved);
  const second = spawnSync(process.execPath, [path.join(moved, 'dsh-desktop', 'scripts', 'desktop-launch.js'), '--json'], {
    encoding: 'utf8',
  });
  assert.equal(second.status, 0, second.stderr);
  const payload = JSON.parse(second.stdout.trim());
  assert.equal(payload.root, moved, 'the tree must be relocatable');
  assert.deepEqual(payload.argv, ['--json']);
});

test('green: the same inputs produce the same tree', () => {
  const kase = fullCase('determinism');
  const first = path.join(kase.root, 'out-a');
  const second = path.join(kase.root, 'out-b');
  assert.equal(run(stageArgs(kase, first)).status, 0);
  assert.equal(run(stageArgs(kase, second)).status, 0);
  const a = listTree(first).filter((file) => file !== 'stage-manifest.json');
  const b = listTree(second).filter((file) => file !== 'stage-manifest.json');
  assert.deepEqual(a, b);
  for (const file of a) {
    assert.deepEqual(fs.readFileSync(path.join(first, file)), fs.readFileSync(path.join(second, file)), file);
  }
});

test('a failing re-run leaves the published payload untouched', () => {
  const kase = fullCase('preserve');
  const dest = path.join(kase.root, 'out');
  assert.equal(run(stageArgs(kase, dest)).status, 0);
  const before = listTree(dest).map((file) => [file, sha256(fs.readFileSync(path.join(dest, file)))]);
  assert.ok(before.length > 0);

  // Corrupt a pinned input so the second run fails on a digest mismatch, well after the
  // point where the destination exists.
  const node = path.join(kase.inputs.root, 'node.exe');
  const bytes = fs.readFileSync(node);
  bytes[3] = 0x00;
  fs.writeFileSync(node, bytes);
  const failed = run(stageArgs(kase, dest));
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /--dest already exists and is not empty|fixed input node has sha256/);

  const after = listTree(dest).map((file) => [file, sha256(fs.readFileSync(path.join(dest, file)))]);
  assert.deepEqual(after, before, 'the previously published payload must survive a failed run');
});

test('--skip-qt assembles the runtime alone and writes no Qt cache', () => {
  const kase = fullCase('skip-qt');
  const dest = path.join(kase.root, 'out');
  const result = run([
    '--runtime-root',
    kase.runtime,
    '--inputs',
    kase.inputs.file,
    '--dest',
    dest,
    '--skip-qt',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(fs.existsSync(path.join(dest, 'dsh-desktop', 'scripts', 'fetch-qt.mjs')));
  assert.equal(fs.existsSync(path.join(dest, 'dsh-desktop', 'vendor', 'qt')), false);
  assert.equal(readJson(path.join(dest, 'stage-manifest.json')).qt, null);
});

test('--dry-run validates every input without writing anything', () => {
  const kase = fullCase('dry-run');
  const dest = path.join(kase.root, 'out');
  const result = run(stageArgs(kase, dest, ['--dry-run']));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /dry run: inputs valid, nothing written/);
  assert.equal(fs.existsSync(dest), false);
});

// A refusal may leave an empty `--dest` behind, because the destination is created before
// staging starts, but it must never leave payload files in it.
function assertNothingPublished(dest) {
  assert.deepEqual(fs.existsSync(dest) ? listTree(dest) : [], [], 'a refused run must not publish a payload');
  assert.equal(fs.existsSync(path.join(dest, '.staging')), false, 'a refusal must discard the staging tree');
}

// ------------------------------------------------- startup closure (t160 F2)

// The check that used to guard this read a hand-written list, so a payload could ship
// without `plugin-inventory-snapshot.js` — a module `lib/desktop/desktop-launch.ts` imports
// statically — and the installed app died on first start with MODULE_NOT_FOUND.
test('red: a payload missing the launcher dependency plugin-inventory-snapshot.js is refused', () => {
  const kase = fullCase('closure-snapshot');
  fs.rmSync(path.join(kase.runtime, 'dsh-desktop', 'lib', 'desktop', 'plugin-inventory-snapshot.js'));
  const dest = path.join(kase.root, 'dest');
  const result = run(stageArgs(kase, dest));
  assert.equal(result.status, 1, `expected a refusal, got ${result.status}\n${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /is missing required compiled modules/);
  assert.match(result.stderr, /dsh-desktop\/lib\/desktop\/plugin-inventory-snapshot\.js/);
  assert.match(result.stderr, /required by dsh-desktop\/lib\/desktop\/desktop-launch\.js/);
  assertNothingPublished(dest);
});

// The dependency of a dependency counts as well; a name list cannot keep up with that.
test('red: a payload missing a module two hops from the entry is refused by name', () => {
  const kase = fullCase('closure-transitive');
  fs.rmSync(path.join(kase.runtime, 'dsh-desktop', 'lib', 'bundle-identity.js'));
  const dest = path.join(kase.root, 'dest');
  const result = run(stageArgs(kase, dest));
  assert.equal(result.status, 1, `expected a refusal, got ${result.status}\n${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /dsh-desktop\/lib\/bundle-identity\.js/);
  assert.match(result.stderr, /required by dsh-desktop\/lib\//);
  assertNothingPublished(dest);
});

// Not every allowlisted module is a startup dependency: update-linux.js cannot be reached
// from the Windows launcher, so its absence is reported but not fatal.
test('green: a module outside the startup graph may be absent and is named as optional', () => {
  const kase = fullCase('closure-optional');
  fs.rmSync(path.join(kase.runtime, 'dsh-desktop', 'lib', 'desktop', 'update-linux.js'));
  const dest = path.join(kase.root, 'dest');
  const result = run(stageArgs(kase, dest));
  assert.equal(result.status, 0, result.stderr);
  const closure = result.stdout.match(/startup closure: (\d+) modules reachable/);
  assert.ok(closure, 'the assembler has to report the graph it walked');
  assert.ok(Number(closure[1]) >= 15, `expected the real startup graph, saw ${closure[1]} modules`);
  assert.match(result.stdout, /optional and absent: .*update-linux\.js/);
  assert.equal(fs.existsSync(path.join(dest, 'dsh-desktop', 'lib', 'desktop', 'update-linux.js')), false);
});

// Drift the other way: if the launcher starts requiring a module the allowlist does not
// ship, the payload would be incomplete even though every listed file was copied.
test('red: a launcher dependency the allowlist does not ship is refused', () => {
  const kase = fullCase('closure-drift');
  writeFile(path.join(kase.runtime, 'dsh-desktop', 'lib', 'not-on-the-list.js'), 'module.exports = {};\n');
  fs.appendFileSync(
    path.join(kase.runtime, 'dsh-desktop', 'lib', 'desktop', 'desktop-launch.js'),
    "require('../not-on-the-list');\n",
  );
  const dest = path.join(kase.root, 'dest');
  const result = run(stageArgs(kase, dest));
  assert.equal(result.status, 1, `expected a refusal, got ${result.status}\n${result.stdout}${result.stderr}`);
  assert.match(result.stderr, /does not ship: .*dsh-desktop\/lib\/not-on-the-list\.js/);
  assertNothingPublished(dest);
});

// ---------------------------------------------------------------- drift

// Reads a `const NAME = [ ... ];` block out of the script source, so the fixture lists
// above and the shipped lists cannot drift apart silently.
function scriptList(source, name) {
  const block = source.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`));
  assert.ok(block, `expected a ${name} block in the script`);
  return [...block[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
}

const SCRIPT_SOURCE = fs.readFileSync(SCRIPT, 'utf8');

test('the fixture runtime lists match the shipped ones', () => {
  assert.deepEqual(scriptList(SCRIPT_SOURCE, 'ROOT_FILES'), ROOT_FILE_NAMES);
  assert.deepEqual(scriptList(SCRIPT_SOURCE, 'LIB_ROOT_FILES'), LIB_ROOT_FILE_NAMES);
  assert.deepEqual(scriptList(SCRIPT_SOURCE, 'LIB_DESKTOP_FILES'), LIB_DESKTOP_FILE_NAMES);
  assert.deepEqual(scriptList(SCRIPT_SOURCE, 'SCRIPT_FILES'), SCRIPT_FILE_NAMES);
});

test('the Windows runtime entries differ from the Linux ones only by vendor/node', () => {
  const entries = scriptList(SCRIPT_SOURCE, 'RUNTIME_ENTRIES');
  assert.equal(entries.includes('dsh-desktop/vendor/node'), false, 'a POSIX node must not be copied');
  assert.ok(entries.includes('dsh-desktop/vendor/npm'));
  assert.ok(entries.includes('dsh-desktop/vendor/pnpm'));
  const linuxSource = fs.readFileSync(path.join(REPO, 'scripts', 'stage-linux-native.mjs'), 'utf8');
  const linuxEntries = scriptList(linuxSource, 'RUNTIME_ENTRIES');
  assert.deepEqual(
    entries,
    linuxEntries.filter((entry) => entry !== 'dsh-desktop/vendor/node'),
    'the only platform difference may be the POSIX node entry',
  );
});

test('the module closure is identical to the Linux entry', () => {
  const linuxSource = fs.readFileSync(path.join(REPO, 'scripts', 'stage-linux-native.mjs'), 'utf8');
  for (const name of ['ROOT_FILES', 'LIB_ROOT_FILES', 'LIB_DESKTOP_FILES', 'SCRIPT_FILES', 'REQUIRED_LIB', 'REQUIRED_SCRIPTS']) {
    assert.deepEqual(scriptList(SCRIPT_SOURCE, name), scriptList(linuxSource, name), name);
  }
});