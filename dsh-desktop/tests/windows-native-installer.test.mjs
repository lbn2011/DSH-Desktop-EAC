// Red/green tests for the Windows Qt installer recipe in installer/windows/.
//
// The payload these tests install comes from the *real* assembler
// (scripts/stage-windows-native.mjs) run on a KB-scale fixture, and the manifest it writes
// is handed to build.mjs untouched. The recipe is therefore checked against the interface
// the producer actually has — qt.app as the array of deployed files the assembler emits,
// qt.addon and qt.plugin as the package names it picked — instead of against a hand-written
// manifest that is easier to satisfy.
//
// What runs for real here: makensis 3.11 cross-compiles the installer on Linux, and 7z
// lists and extracts the result, so the archive members, the shipped ownership record and
// the payload paths are observed facts.
//
// What cannot run here: there is no Windows and no wine, so neither the installer nor the
// uninstaller is ever executed. Every statement about how the uninstaller treats the record
// is a static reading of installer.nsi plus the JavaScript that writes the record; the
// report keeps that distinction explicit rather than letting an archive check stand in for
// an uninstall that was never run.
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
    'licenses/安装许可说明.txt': Buffer.from('EAC Qt 安装许可说明（夹具）\n', 'utf8'),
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

// ---------------------------------------------------------------- recipe under test

const INSTALLER_DIR = path.join(REPO, 'installer', 'windows');
const BUILD = path.join(INSTALLER_DIR, 'build.mjs');
const INSTALLER_NSI = path.join(INSTALLER_DIR, 'installer.nsi');
const LAUNCHER_NSI = path.join(INSTALLER_DIR, 'launcher.nsi');
const README = path.join(INSTALLER_DIR, 'README.md');

const MAKENSIS = process.env.MAKENSIS ?? 'makensis';
const SEVENZ = process.env.SEVENZ ?? '7z';
const HAVE_MAKENSIS = spawnSync(MAKENSIS, ['-VERSION'], { encoding: 'utf8' }).status === 0;
const HAVE_7Z = spawnSync(SEVENZ, ['i'], { encoding: 'utf8' }).status === 0;
const NEEDS_TOOLS = HAVE_MAKENSIS && HAVE_7Z ? false : 'makensis and 7z are needed to inspect the archive';

const APP_ID = 'com.deepseek.dsh.desktop';
const STUB = 'EAC-Qt.exe';
const STUB_NODE = 'node/node.exe';
const BUNDLED_NODE = 'dsh-desktop/vendor/node/node.exe';
const ENTRY = 'dsh-desktop/scripts/desktop-launch.js';
const QT_CACHE = 'dsh-desktop/vendor/qt/windows-x64';
const OWNED = '.eac-qt-owned.txt';
const PRODUCT_LICENSE = '安装许可说明.txt';

function buildRun(args) {
  const result = spawnSync(process.execPath, [BUILD, ...args], { encoding: 'utf8', cwd: REPO });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function dryRun(payload, extra = []) {
  const work = scratch('work');
  const out = path.join(scratch('out'), `${STUB.replace(/\.exe$/, '')}-Setup.exe`);
  const result = buildRun(['--payload', payload, '--out', out, '--work', work, '--dry-run', ...extra]);
  assert.equal(result.status, 0, `the dry run refused a payload the assembler produced: ${result.stderr}`);
  const plan = JSON.parse(result.stdout.slice(result.stdout.indexOf('{')));
  return { plan, work, out, result };
}

// A makensis stand-in that records every call. Refusal cases point --makensis at it, so a
// compile that should never have started is visible as a marker file rather than inferred
// from a message.
function markerMakensis(name) {
  const dir = scratch(name);
  const marker = path.join(dir, 'calls.txt');
  const script = path.join(dir, 'makensis-stub.sh');
  fs.writeFileSync(script, `#!/bin/sh\nprintf 'called %s\\n' "$*" >> '${marker}'\nexit 0\n`);
  fs.chmodSync(script, 0o755);
  return { script, marker, called: () => fs.existsSync(marker) };
}

// The assembler's own output, produced once. Files whose names a Windows path can silently
// damage go into the runtime tree first: an extension whose last character matters, a name
// that is a prefix of another (a truncated record would collide with it), no extension at
// all, spaces, and non-ASCII names.
let stagedCase;
function stagedPayload() {
  if (stagedCase === undefined) {
    const kase = fullCase('installer');
    const assets = path.join(kase.runtime, 'dsh-desktop', 'assets');
    writeFile(path.join(assets, 'a.txt'), 'a\n');
    writeFile(path.join(assets, 'ab.txt'), 'ab\n');
    writeFile(path.join(assets, 'noext'), 'no extension\n');
    writeFile(path.join(assets, '目录 带空格', '文件 名.txt'), 'unicode\n');
    const dest = path.join(kase.root, 'dest');
    const result = run(stageArgs(kase, dest));
    assert.equal(result.status, 0, `the assembler refused its own fixture: ${result.stderr}`);
    stagedCase = { kase, dest };
  }
  return stagedCase;
}

function copyPayload(name) {
  const { dest } = stagedPayload();
  const dir = path.join(scratch(name), 'payload');
  fs.cpSync(dest, dir, { recursive: true });
  return dir;
}

function manifestOf(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'stage-manifest.json'), 'utf8'));
}

function writeManifest(dir, manifest) {
  fs.writeFileSync(path.join(dir, 'stage-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

function nsiSource(file = INSTALLER_NSI) {
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((line) => !/^\s*;/.test(line))
    .join('\n');
}

function uninstallSection() {
  const source = nsiSource();
  const start = source.indexOf('Section "Uninstall"');
  assert.notEqual(start, -1, 'installer.nsi has no uninstall section');
  return source.slice(start);
}

function listArchive(archive) {
  const result = spawnSync(SEVENZ, ['l', '-slt', archive], { encoding: 'utf8' });
  assert.equal(result.status, 0, `7z could not list the installer: ${result.stderr}`);
  const entries = [];
  let current;
  for (const line of result.stdout.split(/\r?\n/)) {
    if (line.startsWith('Path = ')) {
      if (current !== undefined) entries.push(current);
      current = { path: line.slice('Path = '.length), size: undefined, folder: false };
    } else if (current !== undefined && line.startsWith('Size = ')) {
      current.size = Number(line.slice('Size = '.length));
    } else if (current !== undefined && line.startsWith('Folder = ')) {
      current.folder = line.slice('Folder = '.length) === '+';
    }
  }
  if (current !== undefined) entries.push(current);
  const members = new Map();
  for (const entry of entries) {
    const normalized = entry.path.split('\\').join('/');
    if (normalized === archive || normalized === path.resolve(archive)) continue;
    if (entry.folder) continue;
    members.set(normalized, entry.size);
  }
  return members;
}

function extractMember(archive, member, name) {
  const dir = scratch(name);
  const result = spawnSync(SEVENZ, ['x', '-y', `-o${dir}`, archive, member], { encoding: 'utf8' });
  assert.equal(result.status, 0, `7z could not extract ${member}: ${result.stderr}`);
  return path.join(dir, member.split('/').join(path.sep));
}

// The record as it is written: UTF-16LE with a BOM, CRLF line ends, backslash separators.
function readRecord(file) {
  const bytes = fs.readFileSync(file);
  const hasBom = bytes.length > 1 && bytes[0] === 0xff && bytes[1] === 0xfe;
  const text = bytes.subarray(hasBom ? 2 : 0).toString('utf16le');
  return { bytes, hasBom, text, lines: text.split('\r\n') };
}

// ---------------------------------------------------------------- the recipe exists

test('the Windows installer recipe is under version control', () => {
  for (const file of [INSTALLER_NSI, LAUNCHER_NSI, BUILD, README]) {
    assert.ok(fs.existsSync(file), `${path.relative(REPO, file)} is missing`);
  }
});

test('installer.nsi refuses to compile without every injected define', () => {
  const source = nsiSource();
  for (const name of [
    'EAC_PAYLOAD',
    'EAC_OUTFILE',
    'EAC_APP_VERSION',
    'EAC_STUB',
    'EAC_STUB_NODE',
    'EAC_ENTRY_JS',
    'EAC_QT_CACHE',
    'EAC_LICENSE_FILE',
    'EAC_FILES_MANIFEST',
  ]) {
    assert.match(
      source,
      new RegExp(`!ifndef\\s+${name}\\s*\\r?\\n\\s*!error`),
      `${name} is not guarded by an !error, so a default could ship unverified`,
    );
    assert.doesNotMatch(source, new RegExp(`!define\\s+${name}\\s`), `${name} has a default value`);
  }
});

test('installer.nsi carries no build-machine path and no test-only identity', () => {
  const source = nsiSource();
  assert.doesNotMatch(source, /\/data\/qt-phase3|\/dev\/shm|C:\\\\Users|\/var\/tmp/);
  assert.doesNotMatch(source, /EACQtTest/);
  assert.match(source, new RegExp(`!define\\s+EAC_APP_ID\\s+"${APP_ID.replace(/\./g, '\\.')}"`));
});

test('the desktop shortcut targets the staged launcher stub, with the install root as the working directory', () => {
  const source = nsiSource();
  const shortcut = source.match(/CreateShortCut\s+"\$DESKTOP\\\$\{EAC_APP_NAME\}\.lnk"\s+"([^"]+)"/);
  assert.ok(shortcut !== null, 'installer.nsi does not create a desktop shortcut');
  assert.equal(shortcut[1], '$INSTDIR\\${EAC_STUB}');
  assert.doesNotMatch(shortcut[1], /\.js$/);
  const outPath = source.indexOf('SetOutPath "$INSTDIR"');
  const create = source.indexOf('CreateShortCut "$DESKTOP');
  assert.ok(outPath !== -1 && outPath < create, 'SetOutPath "$INSTDIR" must precede CreateShortCut');
  // A shortcut whose working directory is unset inherits whatever the shell had.
  assert.match(source, /CreateShortCut\s+"\$DESKTOP[^\n]*"\s+"\$INSTDIR\\\$\{EAC_STUB\}"\s+""\s+"\$INSTDIR\\\$\{EAC_STUB\}"/);
  const installDir = source.match(/InstallDir\s+"([^"]+)"/);
  assert.ok(installDir !== null);
  assert.match(installDir[1], /\s/, 'the default install directory should exercise a path with a space');
});

test('the launcher stub forwards node and the desktop entry, quoted, with --node', () => {
  const source = nsiSource(LAUNCHER_NSI);
  assert.match(
    source,
    /nsExec::Exec\s+'"\$EXEDIR\\\$\{EAC_STUB_NODE\}"\s+"\$EXEDIR\\\$\{EAC_ENTRY_JS\}"\s+--node\s+"\$EXEDIR\\\$\{EAC_STUB_NODE\}"'/,
  );
  assert.match(source, /SetEnvironmentVariable/);
  assert.match(source, /SetErrorLevel 3/, 'a missing payload must be reported, not silently turned into a web run');
});

// ---------------------------------------------------------------- producer interface

test('build.mjs accepts the manifest the assembler writes, untouched', () => {
  const { dest } = stagedPayload();
  const manifest = manifestOf(dest);
  assert.ok(Array.isArray(manifest.qt.app) && manifest.qt.app.length > 0, 'the assembler should emit qt.app as a list');
  const { plan } = dryRun(dest);
  assert.equal(plan.qtAppFiles, manifest.qt.app.length);
  assert.equal(plan.qtAddon, manifest.qt.addon);
  assert.equal(plan.qtPlugin, manifest.qt.plugin);
  assert.equal(plan.installerStub, STUB);
  assert.equal(plan.stubNode, STUB_NODE);
  assert.equal(plan.bundledNode, BUNDLED_NODE);
  assert.equal(plan.entry, ENTRY);
  assert.equal(plan.qtCache, QT_CACHE);
  assert.equal(plan.appId, APP_ID);
});

test('the licence page shows the product install notice, not the first licence file', () => {
  const { dest } = stagedPayload();
  const { plan } = dryRun(dest);
  assert.equal(plan.license.split(path.sep).pop(), PRODUCT_LICENSE);
  const define = plan.defines.find((entry) => entry.startsWith('-DEAC_LICENSE_FILE='));
  assert.ok(define, 'the plan must inject the licence page path');
  assert.ok(define.endsWith(PRODUCT_LICENSE), `the page must be the product notice, not ${define}`);
  assert.match(nsiSource(INSTALLER_NSI), /MUI_PAGE_LICENSE "\$\{EAC_LICENSE_FILE\}"/);
});

test('build.mjs refuses a payload whose licences lack the product install notice', () => {
  const dir = copyPayload('no-product-licence');
  const manifest = manifestOf(dir);
  const staged = manifest.fixedInputs.filter((entry) => entry.role === 'license');
  assert.ok(staged.length > 1, 'the fixture must stage several licence files to prove the pick');
  manifest.fixedInputs = manifest.fixedInputs.filter((entry) => !entry.dest.endsWith(PRODUCT_LICENSE));
  fs.rmSync(path.join(dir, 'licenses', PRODUCT_LICENSE));
  writeManifest(dir, manifest);
  const { script, called } = markerMakensis('no-product-licence-makensis');
  const out = path.join(scratch('no-product-licence-out'), `${STUB.replace(/\.exe$/, '')}-Setup.exe`);
  const result = buildRun([
    '--payload',
    dir,
    '--out',
    out,
    '--work',
    scratch('no-product-licence-work'),
    '--makensis',
    script,
  ]);
  assert.equal(result.status, 1, 'a payload without the product notice must not compile');
  assert.ok(result.stderr.includes(PRODUCT_LICENSE), `the refusal must name the notice: ${result.stderr}`);
  assert.match(result.stderr, /fixed input/i);
  assert.equal(called(), false, 'the builder must refuse before it calls makensis');
  assert.equal(fs.existsSync(out), false);
});

test('build.mjs lets --license point the page at another staged file', () => {
  const { dest } = stagedPayload();
  const other = path.join(dest, 'licenses', 'Node-LICENSE.txt');
  const { plan } = dryRun(dest, ['--license', other]);
  assert.equal(plan.license, other);
});

test('the third-party licences still ship with the installer', { skip: NEEDS_TOOLS }, () => {
  const { dest } = stagedPayload();
  const out = path.join(scratch('licence-out'), `${STUB.replace(/\.exe$/, '')}-Setup.exe`);
  const result = buildRun(['--payload', dest, '--out', out, '--work', scratch('licence-work')]);
  assert.equal(result.status, 0, result.stderr);
  const members = listArchive(out);
  for (const name of [
    'licenses/安装许可说明.txt',
    'licenses/Node-LICENSE.txt',
    'licenses/Qt-LGPL-3.0-only.txt',
  ]) {
    assert.ok(members.has(name), `the payload should still ship ${name}`);
  }
});

test('build.mjs refuses the string-shaped qt.app that the old recipe expected', () => {
  const dir = copyPayload('string-qt');
  const manifest = manifestOf(dir);
  manifest.qt.app = manifest.qt.app[0];
  writeManifest(dir, manifest);
  const { script, called } = markerMakensis('string-qt-makensis');
  const out = path.join(scratch('string-qt-out'), `${STUB.replace(/\.exe$/, '')}-Setup.exe`);
  const result = buildRun(['--payload', dir, '--out', out, '--work', scratch('string-qt-work'), '--makensis', script]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /qt\.app/);
  assert.match(result.stderr, /array/i);
  assert.equal(called(), false, 'the builder must refuse before it calls makensis');
  assert.equal(fs.existsSync(out), false);
});

test('build.mjs refuses every incomplete piece before it calls makensis', async (t) => {
  const cases = [
    {
      name: 'the Qt application executable',
      mutate: (dir, manifest) => fs.rmSync(path.join(dir, QT_CACHE, 'app', manifest.qt.app.find((f) => f.endsWith('.exe')))),
      expect: /dsh-qt-app\.exe/,
    },
    {
      name: 'a deployed Qt DLL',
      mutate: (dir, manifest) =>
        fs.rmSync(path.join(dir, QT_CACHE, 'app', manifest.qt.app.find((f) => f.endsWith('.dll')))),
      expect: /\.dll/,
    },
    {
      name: 'the addon package',
      mutate: (dir, manifest) => fs.rmSync(path.join(dir, QT_CACHE, 'addon', manifest.qt.addon)),
      expect: /qt-bridge\.node/,
    },
    {
      name: 'the plugin package',
      mutate: (dir, manifest) => fs.rmSync(path.join(dir, QT_CACHE, 'plugin', manifest.qt.plugin)),
      expect: /\.tgz/,
    },
    {
      name: 'an entry of the app list that is not a regular file',
      mutate: (dir, manifest) => {
        const app = path.join(dir, QT_CACHE, 'app');
        fs.mkdirSync(path.join(app, 'not-a-file'));
        manifest.qt.app.push('not-a-file');
      },
      expect: /regular file/,
    },
    {
      name: 'an app list without any executable',
      mutate: (dir, manifest) => {
        manifest.qt.app = manifest.qt.app.filter((f) => !f.endsWith('.exe'));
      },
      expect: /executable/i,
    },
    {
      name: 'an app list without any DLL',
      mutate: (dir, manifest) => {
        manifest.qt.app = manifest.qt.app.filter((f) => !f.endsWith('.dll'));
      },
      expect: /dll/i,
    },
    {
      name: 'an addon that is not a .node package',
      mutate: (dir, manifest) => {
        manifest.qt.addon = 'qt-bridge.dll';
      },
      expect: /\.node/,
    },
    {
      name: 'a plugin that is not a .tgz package',
      mutate: (dir, manifest) => {
        manifest.qt.plugin = 'dsh-qt-app.zip';
      },
      expect: /\.tgz/,
    },
    {
      name: 'a Qt cache directory that is not there',
      mutate: (dir) => fs.rmSync(path.join(dir, QT_CACHE), { recursive: true }),
      expect: /vendor\/qt/,
    },
    {
      name: 'the stub node',
      mutate: (dir) => fs.rmSync(path.join(dir, STUB_NODE)),
      expect: /node\.exe/,
    },
    {
      name: 'the bundled node',
      mutate: (dir) => fs.rmSync(path.join(dir, BUNDLED_NODE)),
      expect: /node\.exe/,
    },
    {
      name: 'the desktop entry',
      mutate: (dir) => fs.rmSync(path.join(dir, ENTRY)),
      expect: /desktop-launch\.js/,
    },
    {
      name: 'the VC++ redistributable',
      mutate: (dir) => fs.rmSync(path.join(dir, 'vc_redist.x64.exe')),
      expect: /vc_redist/,
    },
    {
      name: 'an installer stub that is the launcher script',
      mutate: (dir, manifest) => {
        manifest.installerStub = ENTRY;
      },
      expect: /\.exe/,
    },
  ];

  for (const item of cases) {
    await t.test(item.name, () => {
      const dir = copyPayload('missing');
      const manifest = manifestOf(dir);
      item.mutate(dir, manifest);
      writeManifest(dir, manifest);
      const { script, called } = markerMakensis('missing-makensis');
      const out = path.join(scratch('missing-out'), `${STUB.replace(/\.exe$/, '')}-Setup.exe`);
      const result = buildRun([
        '--payload',
        dir,
        '--out',
        out,
        '--work',
        scratch('missing-work'),
        '--makensis',
        script,
      ]);
      assert.equal(result.status, 1, `expected a refusal, got ${result.status}: ${result.stderr}`);
      assert.match(result.stderr, item.expect);
      assert.equal(called(), false, 'the builder must refuse before it calls makensis');
      assert.equal(fs.existsSync(out), false, 'a refused run must not leave an installer behind');
    });
  }
});

test('build.mjs refuses a directory that is not a staged tree', () => {
  const dir = copyPayload('no-manifest');
  fs.rmSync(path.join(dir, 'stage-manifest.json'));
  const { script, called } = markerMakensis('no-manifest-makensis');
  const result = buildRun([
    '--payload',
    dir,
    '--out',
    path.join(scratch('no-manifest-out'), `${STUB.replace(/\.exe$/, '')}-Setup.exe`),
    '--work',
    scratch('no-manifest-work'),
    '--makensis',
    script,
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /stage-manifest\.json/);
  assert.equal(called(), false);
});

test('build.mjs will not overwrite an existing installer or write inside the payload', () => {
  const { dest } = stagedPayload();
  const work = scratch('out-guard-work');
  const out = path.join(scratch('out-guard'), `${STUB.replace(/\.exe$/, '')}-Setup.exe`);
  fs.writeFileSync(out, 'previous');
  const existing = buildRun(['--payload', dest, '--out', out, '--work', work, '--dry-run']);
  assert.equal(existing.status, 1);
  assert.match(existing.stderr, /exists/);
  assert.equal(fs.readFileSync(out, 'utf8'), 'previous');
  const inside = buildRun([
    '--payload',
    dest,
    '--out',
    path.join(dest, 'EAC-Qt-Setup.exe'),
    '--work',
    work,
    '--dry-run',
  ]);
  assert.equal(inside.status, 1);
  assert.match(inside.stderr, /inside the payload/);
});

test('build.mjs reports usage errors with exit code 2', () => {
  const help = buildRun(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--payload/);
  const missing = buildRun(['--payload']);
  assert.equal(missing.status, 2);
});

// ---------------------------------------------------------------- ownership record

test('the ownership record keeps every path intact, in one declared encoding', () => {
  const { dest } = stagedPayload();
  const { plan, work } = dryRun(dest);
  const record = readRecord(plan.ownedRecord);
  assert.equal(plan.ownedRecord, path.join(work, OWNED));
  assert.ok(record.hasBom, 'the record must start with a UTF-16LE BOM');
  assert.match(record.text, /UTF-16LE/);
  // One encoding on both sides: a lone LF would mean the writer used the platform default.
  for (const line of record.text.split('\n')) {
    if (line === '') continue;
    assert.ok(line.endsWith('\r'), 'every record line must end with CRLF');
  }
  const files = record.lines.filter((line) => line.startsWith('F '));
  const dirs = record.lines.filter((line) => line.startsWith('D '));
  assert.equal(files.length, plan.ownedFiles);
  assert.equal(dirs.length, plan.ownedDirs);
  assert.equal(record.lines.filter((line) => line !== '').at(-1), '# end', 'the record must end with a trailer');

  const listed = new Set(files.map((line) => line.slice(2).split('\\').join('/')));
  const expected = listTree(dest);
  assert.deepEqual([...listed].sort(), expected.slice().sort());
  for (const line of files) assert.doesNotMatch(line, /\//, 'the record uses backslash separators');

  // The truncation the old recipe performed ate the last character of every path.
  for (const name of ['EAC-Qt.exe', 'dsh-desktop/assets/a.txt', 'dsh-desktop/assets/ab.txt']) {
    assert.ok(listed.has(name), `${name} is missing from the record`);
  }
  assert.ok(listed.has('dsh-desktop/assets/noext'), 'a name without an extension must survive intact');
  assert.ok(listed.has('dsh-desktop/assets/目录 带空格/文件 名.txt'), 'a non-ASCII name with spaces must survive intact');
  assert.equal(listed.has('dsh-desktop/assets/a.tx'), false, 'a truncated path must not appear');
  assert.equal(listed.has('dsh-desktop/assets/noex'), false, 'a truncated path must not appear');
  // Directories are removed deepest first, so RMDir never runs on a non-empty parent.
  const depth = (line) => line.slice(2).split('\\').length;
  for (let index = 1; index < dirs.length; index += 1) {
    assert.ok(depth(dirs[index - 1]) >= depth(dirs[index]), 'directories must be listed deepest first');
  }
});

test('installer.nsi strips the record prefix without losing the last character', () => {
  const source = nsiSource();
  // A negative maxlen counts back from the end of the string, which is what removed the
  // final character of every path and made the uninstaller miss files it owned.
  assert.doesNotMatch(source, /StrCpy\s+\$[A-Za-z0-9]+\s+\$[A-Za-z0-9]+\s+-\d+/);
  assert.match(source, /StrLen \$4 \$1/);
  assert.match(source, /IntOp \$4 \$4 - 2/);
  assert.match(source, /StrCpy \$3 \$1 \$4 2/);
});

test('the uninstaller validates the whole record before it deletes anything', () => {
  const section = uninstallSection();
  const source = nsiSource();
  // The record is a file inside the install root: treat it as untrusted input.
  assert.match(source, /Function un\.eac_check_path/);
  assert.match(source, /FileReadUTF16LE/);
  assert.match(source, /FileSeek \$9 2 SET/, 'the BOM has to be skipped for FileReadUTF16LE');
  assert.match(section, /# end/);
  assert.match(section, /没有 "# end" 结束标记/);
  // Every rejection reason the validator can produce.
  for (const reason of ['绝对路径', '父目录引用', '通配符 \\*', '通配符 \\?', '盘符或数据流冒号', 'POSIX 分隔符', '以空格或点结尾']) {
    assert.match(source, new RegExp(reason));
  }
  // The validating pass comes first and deletes nothing; the deleting pass comes after it.
  const validateDone = section.indexOf('eac_validate_done');
  const deleteLoop = section.indexOf('eac_delete_loop');
  const firstDelete = section.indexOf('Delete "$INSTDIR\\$3"');
  assert.ok(validateDone !== -1 && deleteLoop !== -1 && firstDelete !== -1);
  assert.ok(validateDone < deleteLoop, 'the record is validated before the deleting pass');
  assert.ok(deleteLoop < firstDelete);
  assert.ok(section.indexOf('eac_validate_loop') < validateDone);
  // A rejected record keeps the metadata that would let the user retry.
  assert.match(section, /未删除任何文件/);
  assert.match(section, /安装记录与注册表项均已保留/);
});

test('the uninstaller never follows a reparse point out of the install root', () => {
  const section = uninstallSection();
  assert.match(section, /GetFileAttributes/);
  assert.match(section, /IntOp \$7 \$7 & 0x400/, 'a reparse point must be detected before RMDir');
  assert.match(section, /跳过 \$R5 个重解析点/);
});

test('the uninstaller removes only what the installer owns', () => {
  const section = uninstallSection();
  assert.doesNotMatch(section, /RMDir\s+\/r/i, 'a recursive delete cannot be limited to the record');
  assert.match(section, /RMDir "\$INSTDIR"/);
  assert.match(section, /ReadRegStr \$0 HKLM "Software\\\$\{EAC_APP_ID\}" "InstallDir"/);
  assert.match(section, /eac_foreign_dir/);
  assert.match(section, /eac_no_record/);
  // The user's data is named as preserved and never addressed by a delete instruction.
  assert.match(section, /%USERPROFILE%\\\.dsh/);
  assert.match(section, /DSH_HOME/);
  assert.match(section, /%APPDATA%\\Deepseek Harness EAC/);
  assert.doesNotMatch(section, /(Delete|RMDir)[^\n]*\$(PROFILE|APPDATA|LOCALAPPDATA|DOCUMENTS)/);
});

// ---------------------------------------------------------------- real compilation

test('makensis builds the installer from the assembler output and ships the whole payload', { skip: NEEDS_TOOLS }, () => {
  const { dest } = stagedPayload();
  const work = scratch('build-work');
  const out = path.join(scratch('build-out'), 'EAC-Qt Setup.exe');
  const result = buildRun(['--payload', dest, '--out', out, '--work', work]);
  assert.equal(result.status, 0, `makensis failed: ${result.stderr}`);
  assert.ok(fs.existsSync(out));
  assert.ok(fs.statSync(out).size > 0);

  const members = listArchive(out);
  const payloadFiles = listTree(dest);
  for (const relative of payloadFiles) {
    assert.ok(members.has(relative), `${relative} is not in the archive`);
    assert.equal(members.get(relative), fs.statSync(path.join(dest, relative)).size, `${relative} has the wrong size`);
  }
  // The record travels with the payload so the uninstaller can read it without the builder.
  assert.ok(members.has(OWNED), 'the ownership record is not shipped');
  assert.deepEqual(
    fs.readFileSync(path.join(work, OWNED)),
    fs.readFileSync(extractMember(out, OWNED, 'record')),
    'the shipped record differs from the generated one',
  );
  // Uninstall.exe is generated at install time; 7z therefore cannot see it.
  assert.equal(members.has('Uninstall.exe'), false);
  const plugins = [...members.keys()].filter((name) => name.startsWith('$PLUGINSDIR/'));
  assert.ok(plugins.length > 0, 'an NSIS installer carries its plugin dlls in $PLUGINSDIR');
  const unexpected = [...members.keys()].filter(
    (name) => !name.startsWith('$PLUGINSDIR/') && name !== OWNED && !payloadFiles.includes(name),
  );
  assert.deepEqual(unexpected, []);
});

test('the archived bytes are the staged bytes', { skip: NEEDS_TOOLS }, () => {
  const { dest } = stagedPayload();
  const out = path.join(scratch('bytes-out'), 'EAC-Qt Setup.exe');
  const result = buildRun(['--payload', dest, '--out', out, '--work', scratch('bytes-work')]);
  assert.equal(result.status, 0, `makensis failed: ${result.stderr}`);
  const manifest = manifestOf(dest);
  const samples = [
    STUB,
    STUB_NODE,
    'dsh-desktop/assets/目录 带空格/文件 名.txt',
    path.posix.join(QT_CACHE, 'addon', manifest.qt.addon),
  ];
  for (const relative of samples) {
    const extracted = extractMember(out, relative, 'bytes');
    assert.deepEqual(
      fs.readFileSync(extracted),
      fs.readFileSync(path.join(dest, relative)),
      `${relative} was not archived byte for byte`,
    );
  }
});

test('the launcher stub can be built on its own', { skip: NEEDS_TOOLS }, () => {
  const { dest } = stagedPayload();
  const out = path.join(scratch('stub-out'), STUB);
  const result = buildRun(['--payload', dest, '--out', out, '--work', scratch('stub-work'), '--stub-only']);
  assert.equal(result.status, 0, `makensis failed: ${result.stderr}`);
  const members = listArchive(out);
  assert.deepEqual([...members.keys()].filter((name) => !name.startsWith('$PLUGINSDIR/')), []);
});

// ---------------------------------------------------------------- the uninstaller's contract
//
// A reference model of the reader half of the ownership record: the component rules that
// installer.nsi's `un.eac_check_path` applies, plus the record framing (fixed header, F/D
// lines, `# end` trailer). It is a model, not the uninstaller: NSIS cannot run here (this
// host has no Windows and no wine), so the uninstaller's behaviour on Windows stays
// unproven. The model is written from the same contract, and the tests below assert that
// every rule in it also appears in the script, so the two cannot drift apart silently.
const MAX_OWNED_PATH = 240;
const RECORD_HEADER = '# EAC Qt installer ownership record';

const READER_RULES = [
  '路径为空',
  '路径超过 240 个字符',
  '路径是绝对路径',
  '路径含通配符 *',
  '路径含通配符 ?',
  '路径含盘符或数据流冒号',
  '路径含 POSIX 分隔符 /',
  '路径含非法字符 |',
  '路径含非法字符 <',
  '路径含非法字符 >',
  // NSIS writes a double quote inside a string as $\" , so the script's copy of this rule
  // is escaped. The model keeps the plain character; the fragments below are what the
  // script must contain.
  '路径含非法字符 $\\"',
  '路径含空分量（重复的分隔符）',
  '路径含 .. 父目录引用',
  '路径含 . 当前目录分量',
  '路径以空格或点结尾',
  '路径中有以空格结尾的目录名',
];

function checkOwnedPath(relative) {
  if (relative === '') return '路径为空';
  if (relative.length > MAX_OWNED_PATH) return '路径超过 240 个字符';
  if (/^[\\/]/.test(relative)) return '路径是绝对路径';
  if (relative.includes('*')) return '路径含通配符 *';
  if (relative.includes('?')) return '路径含通配符 ?';
  if (relative.includes(':')) return '路径含盘符或数据流冒号';
  if (relative.includes('/')) return '路径含 POSIX 分隔符 /';
  for (const char of ['|', '<', '>', '"']) {
    if (relative.includes(char)) return `路径含非法字符 ${char}`;
  }
  for (const part of relative.split('\\')) {
    if (part === '') return '路径含空分量（重复的分隔符）';
    if (part === '..') return '路径含 .. 父目录引用';
    if (part === '.') return '路径含 . 当前目录分量';
    if (/[. ]$/.test(part)) return '路径以空格或点结尾';
    if (/^ /.test(part)) return '路径中有以空格结尾的目录名';
  }
  return null;
}

function readOwnedRecordModel(text) {
  const entries = [];
  let header = false;
  let trailer = false;
  let reason = null;
  for (const line of text.split('\r\n')) {
    if (line === '') continue;
    if (line.startsWith('#')) {
      if (line === '# end') trailer = true;
      else if (!header && line.startsWith(RECORD_HEADER)) header = true;
      continue;
    }
    if (trailer) {
      reason ??= '记录在结束标记之后还有内容';
      continue;
    }
    if (!line.startsWith('F ') && !line.startsWith('D ')) {
      reason ??= '既不是 F 也不是 D 开头';
      continue;
    }
    entries.push({ kind: line[0], relative: line.slice(2) });
    reason ??= checkOwnedPath(line.slice(2));
  }
  if (!trailer) reason ??= '没有 "# end" 结束标记';
  if (!header) reason ??= '缺少固定头';
  if (entries.length === 0) reason ??= '没有 F/D 条目';
  return { entries, reason, header, trailer };
}

test('the record the builder writes is one the uninstaller rules accept', () => {
  const { dest } = stagedPayload();
  const { plan } = dryRun(dest);
  const record = readRecord(plan.ownedRecord);
  const model = readOwnedRecordModel(record.text);
  assert.equal(model.reason, null, `the uninstaller's rules would refuse this record: ${model.reason}`);
  assert.equal(model.entries.length, plan.ownedFiles + plan.ownedDirs);
  // Nothing in the record can address a location outside the install root, which is what
  // keeps %USERPROFILE%\.dsh, a custom DSH_HOME and %APPDATA%\Deepseek Harness EAC out of
  // reach even before the reparse-point guard runs.
  for (const entry of model.entries) {
    assert.doesNotMatch(entry.relative, /^[\\/]/, `${entry.relative} is absolute`);
    assert.ok(!entry.relative.split('\\').includes('..'), `${entry.relative} has a parent reference`);
    const absolute = path.resolve('/install/root', ...entry.relative.split('\\'));
    assert.ok(absolute.startsWith(`/install/root${path.sep}`), `${entry.relative} resolves outside the root`);
  }
});

test('the uninstaller rules refuse a record that names a user location', () => {
  // Every one of these points at data the installer does not own: the DSH home, a custom
  // DSH_HOME, the app data directory, or a path outside the install root entirely.
  const sentinels = [
    '..\\..\\Users\\Fixture\\.dsh\\secret.txt',
    '..\\..\\Users\\Fixture\\AppData\\Roaming\\Deepseek Harness EAC\\profile.json',
    '..\\..\\Users\\Fixture\\custom-dsh-home\\config.json',
    'dsh-desktop\\..\\..\\Users\\Fixture\\.dsh\\secret.txt',
    'C:\\Users\\Fixture\\.dsh\\secret.txt',
    '\\\\server\\share\\secret.txt',
    '/Users/Fixture/.dsh/secret.txt',
    'dsh-desktop\\assets\\*',
    'dsh-desktop\\assets\\a?.txt',
    'dsh-desktop\\assets\\a:b.txt',
  ];
  for (const sentinel of sentinels) {
    const text = `${RECORD_HEADER} (UTF-16LE with BOM, CRLF, backslash separators).\r\nF ${sentinel}\r\n# end\r\n`;
    assert.notEqual(readOwnedRecordModel(text).reason, null, `the rules must refuse ${sentinel}`);
  }
  // Truncation, a missing header and trailing content are refused too: a record that is not
  // exactly what the builder writes is not a record to delete from.
  const header = `${RECORD_HEADER} (UTF-16LE with BOM, CRLF, backslash separators).\r\n`;
  assert.notEqual(readOwnedRecordModel(`${header}F EAC-Qt.exe\r\n`).reason, null, 'a truncated record');
  assert.notEqual(readOwnedRecordModel(`F EAC-Qt.exe\r\n# end\r\n`).reason, null, 'a record without the header');
  assert.notEqual(readOwnedRecordModel(`${header}F EAC-Qt.exe\r\n# end\r\nF dsh-desktop\\x\r\n`).reason, null, 'content after the trailer');
  assert.notEqual(readOwnedRecordModel(`${header}# end\r\n`).reason, null, 'a record with no entries');
  // And the script carries the same rules, so the model above is not inventing a contract.
  const source = nsiSource();
  for (const rule of READER_RULES) {
    assert.ok(source.includes(rule), `installer.nsi no longer applies the rule ${JSON.stringify(rule)}`);
  }
  // A `..` component is refused as a component, never as a substring: a legal Windows name
  // that merely contains two dots must survive, and the script must not test the raw string.
  assert.doesNotMatch(source, /\$6 "\$3" "\.\."/, 'the script still looks for ".." anywhere in the path');
  assert.match(source, /\$6 == "\.\."/, 'the script must compare a whole component with ".."');
});

test('every delete is guarded by the whole parent chain, files included', () => {
  const section = uninstallSection();
  const source = nsiSource();
  assert.match(source, /Function un\.eac_guard_chain/);
  assert.match(source, /GetFileAttributes\(t "\$INSTDIR"\)/, 'the install root itself is probed');
  assert.match(source, /StrCpy \$R0 "\$R0\\\$6"/, 'the chain is walked one component at a time');
  const guard = section.indexOf('Call un.eac_guard_chain');
  const firstRmdir = section.indexOf('RMDir "$INSTDIR\\$3"');
  const firstDelete = section.indexOf('Delete "$INSTDIR\\$3"');
  assert.ok(guard !== -1 && firstRmdir !== -1 && firstDelete !== -1);
  assert.ok(guard < firstRmdir, 'a directory is guarded before it is removed');
  assert.ok(guard < firstDelete, 'a file is guarded before it is removed');
  // One call site covers both branches, so no branch can skip the guard.
  assert.equal(section.match(/Call un\.eac_guard_chain/g).length, 1);
});

test('a skipped or failed entry keeps the recovery metadata', () => {
  const section = uninstallSection();
  const skipped = section.indexOf('$R5 != 0');
  const failed = section.indexOf('$R6 != 0');
  const deleteRecord = section.indexOf('Delete "$INSTDIR\\${EAC_OWNED}"');
  const deleteKey = section.indexOf('DeleteRegKey HKLM "Software\\${EAC_APP_ID}"');
  assert.ok(skipped !== -1 && failed !== -1 && deleteRecord !== -1 && deleteKey !== -1);
  assert.ok(skipped < deleteRecord && skipped < deleteKey, 'a skipped entry must stop the metadata cleanup');
  assert.ok(failed < deleteRecord && failed < deleteKey, 'a failed delete must stop the metadata cleanup');
  // Skipping is not a note in the log: it aborts the run before the record and the registry
  // entries are removed, so a second run can still finish the job.
  // The skip check must itself abort: the failure check that follows it aborts too, so a
  // Goto anywhere before the cleanup would pass for the wrong reason.
  const skipBlock = section.slice(skipped, failed);
  assert.match(skipBlock, /Goto eac_uninstall_end/, 'the skip check itself must abort the run');
  assert.match(skipBlock, /MessageBox/, 'a skipped entry is reported, not only logged');
  assert.match(section, /安装记录与注册表项均已保留/);
});

test('the deleting pass reads the validated record from the same handle', () => {
  const section = uninstallSection();
  assert.equal(section.match(/FileOpen/g).length, 1, 'the record is opened once, not once per pass');
  const validateDone = section.indexOf('eac_validate_done');
  const deleteLoop = section.indexOf('eac_delete_loop');
  const deleteDone = section.indexOf('eac_delete_done');
  assert.ok(validateDone !== -1 && deleteLoop !== -1 && deleteDone !== -1 && validateDone < deleteLoop);
  assert.doesNotMatch(
    section.slice(validateDone),
    /FileOpen/,
    'once validated, the record is never opened again: the deleted bytes are the validated bytes',
  );
  assert.doesNotMatch(
    section.slice(deleteLoop, deleteDone),
    /FileClose/,
    'the deleting pass must not close and reopen the record',
  );
  assert.equal(section.match(/FileSeek \$9 2 SET/g).length, 2, 'the deleting pass rewinds the same handle');
  const revalidate = section.indexOf('Call un.eac_check_path', deleteLoop);
  const firstDelete = section.indexOf('Delete "$INSTDIR\\$3"');
  assert.ok(revalidate !== -1 && revalidate < firstDelete, 'every line is re-validated in the deleting pass');
  assert.match(section, /发生了变化/, 'a record that changed after validation aborts the delete');
});

test('build.mjs requires every staged executable to be a regular file', () => {
  const marker = markerMakensis('five-files');
  const cases = [
    ['installerStub', STUB],
    ['stubNode', STUB_NODE],
    ['bundledNode', BUNDLED_NODE],
    ['launcher', ENTRY],
    ['vcRedist', 'vc_redist.x64.exe'],
  ];
  for (const [field, relative] of cases) {
    const payload = copyPayload(`five-${field}`);
    const target = path.join(payload, ...relative.split('/'));
    fs.rmSync(target);
    fs.mkdirSync(target, { recursive: true });
    writeFile(path.join(target, 'decoy.txt'), 'a directory where a file was promised\n');
    const out = path.join(scratch(`five-out-${field}`), 'Setup.exe');
    const result = buildRun([
      '--payload',
      payload,
      '--out',
      out,
      '--work',
      scratch(`five-work-${field}`),
      '--makensis',
      marker.script,
    ]);
    assert.equal(result.status, 1, `${field} as a directory must be refused: ${result.stdout}${result.stderr}`);
    assert.match(result.stderr, /not a regular file/, `the refusal must say what is wrong (${field})`);
    assert.match(result.stderr, new RegExp(field), `the refusal must name the field (${field})`);
    assert.equal(fs.existsSync(out), false, `no installer may be written for ${field}`);
    assert.equal(marker.called(), false, `makensis must not be called for ${field}`);
  }
});

test('build.mjs refuses a payload path the uninstaller would have to reject', () => {
  const long = copyPayload('long-path');
  const segments = [];
  while (segments.join('/').length < 260) segments.push(`segment-${segments.length}-abcdefghij`);
  writeFile(path.join(long, ...segments, 'deep.txt'), 'deep\n');
  const longRun = buildRun(['--payload', long, '--out', path.join(scratch('long-out'), 'Setup.exe'), '--work', scratch('long-work'), '--dry-run']);
  assert.equal(longRun.status, 1, 'a path longer than the uninstaller accepts must be refused');
  assert.match(longRun.stderr, /240/);

  const forbidden = copyPayload('forbidden-name');
  writeFile(path.join(forbidden, 'dsh-desktop', 'assets', 'a:b.txt'), 'a name Windows forbids\n');
  const forbiddenRun = buildRun([
    '--payload',
    forbidden,
    '--out',
    path.join(scratch('forbidden-out'), 'Setup.exe'),
    '--work',
    scratch('forbidden-work'),
    '--dry-run',
  ]);
  assert.equal(forbiddenRun.status, 1, 'a name Windows forbids must be refused at packaging time');
  assert.match(forbiddenRun.stderr, /character Windows forbids/);
});

test('build.mjs keeps a legal name that merely contains two dots', () => {
  const payload = copyPayload('double-dot');
  writeFile(path.join(payload, 'dsh-desktop', 'assets', 'release..notes.txt'), 'legal\n');
  const { plan } = dryRun(payload);
  const record = readRecord(plan.ownedRecord);
  assert.ok(record.text.includes('dsh-desktop\\assets\\release..notes.txt'), 'the name must reach the record intact');
  const model = readOwnedRecordModel(record.text);
  assert.equal(model.reason, null, `a legal double-dot name must not be refused: ${model.reason}`);
});

// ------------------------------------------------- the production branches, executed
//
// The checks above model the record rules in JavaScript. That is not enough: the blocker a
// supplement found lived in the *order of the production branches* — the record header is a
// comment line, and the branch that skips comments ran before the header check, so a record
// written by build.mjs could never be accepted however correct the individual rules were.
// The checks below do not model the rules: they read the pass-1 statements out of
// installer.nsi, compile them to jumps and execute them, so the order the branches run in is
// the production order and a wrong order fails here.

function nsiArgs(text) {
  const tokens = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t') {
      i += 1;
      continue;
    }
    if (ch === ';' || ch === '#') break;
    if (ch === '"') {
      let value = '';
      i += 1;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '$' && text[i + 1] === '\\') {
          const code = text[i + 2];
          value += code === '"' ? '"' : code === 'r' ? '\r' : code === 'n' ? '\n' : code === 't' ? '\t' : code;
          i += 3;
          continue;
        }
        value += text[i];
        i += 1;
      }
      i += 1;
      tokens.push({ kind: 'string', value });
      continue;
    }
    let word = '';
    while (i < text.length && !' \t'.includes(text[i]) && text[i] !== ';' && text[i] !== '#') {
      word += text[i];
      i += 1;
    }
    if (word === '') break;
    tokens.push(/^\$R?\d$/.test(word) ? { kind: 'register', name: word } : { kind: 'bare', value: word });
  }
  return tokens;
}

function nsiCond(text) {
  const tokens = nsiArgs(text);
  assert.equal(tokens.length >= 3, true, `cannot read the condition: ${text}`);
  return { left: tokens[0], op: tokens[1].value, right: tokens[2] };
}

function nsiParseList(lines, start) {
  const list = [];
  let i = start;
  while (i < lines.length) {
    const raw = lines[i].trim();
    i += 1;
    if (raw === '') continue;
    if (/^\$\{(EndIf|Else|AndIf|OrIf)\}/.test(raw)) return { list, i, stop: raw };
    if (raw.startsWith('${If}')) {
      const conds = [{ mode: 'first', cond: nsiCond(raw.slice('${If}'.length)) }];
      const bodies = [];
      let elseList = [];
      for (;;) {
        const part = nsiParseList(lines, i);
        i = part.i;
        const stop = part.stop ?? '';
        if (stop === '') {
          bodies.push(part.list);
          break;
        }
        if (stop.startsWith('${AndIf}') || stop.startsWith('${OrIf}')) {
          bodies.push(part.list);
          conds.push({
            mode: stop.startsWith('${AndIf}') ? 'and' : 'or',
            cond: nsiCond(stop.slice('${AndIf}'.length)),
          });
          continue;
        }
        bodies.push(part.list);
        if (stop.startsWith('${Else}')) {
          const tail = nsiParseList(lines, i);
          i = tail.i;
          elseList = tail.list;
        }
        break;
      }
      list.push({ type: 'if', conds, bodies, elseList });
      continue;
    }
    if (raw.startsWith('${UnStrTrimNewLines}')) {
      list.push({ type: 'trimnewlines', args: nsiArgs(raw.slice('${UnStrTrimNewLines}'.length)) });
      continue;
    }
    if (raw.startsWith('${UnStrLoc}')) {
      list.push({ type: 'unstrloc', args: nsiArgs(raw.slice('${UnStrLoc}'.length)) });
      continue;
    }
    if (/^[\w.]+:$/.test(raw)) {
      list.push({ type: 'label', name: raw.slice(0, -1) });
      continue;
    }
    const statement = raw.match(/^([A-Za-z_][\w:]*)\s*(.*)$/);
    assert.notEqual(statement, null, `cannot read the statement: ${raw}`);
    const name = statement[1];
    const rest = statement[2];
    switch (name) {
      case 'StrCpy':
      case 'StrLen':
      case 'IntOp':
      case 'StrCmp':
      case 'Goto':
      case 'Call':
      case 'ClearErrors':
      case 'IfErrors':
      case 'FileReadUTF16LE':
      case 'FileOpen':
      case 'FileSeek':
      case 'MessageBox':
      case 'FileClose':
        list.push({ type: name, args: nsiArgs(rest), text: rest });
        break;
      case 'Return':
        list.push({ type: 'Return' });
        break;
      default:
        assert.fail(`installer.nsi uses a statement this reader does not model: ${raw}`);
    }
  }
  return { list, i, stop: '' };
}

// Compiles the parsed statements to one flat instruction list with explicit jumps, so a
// `Goto` may target a label at any nesting depth (the component loop does exactly that).
function nsiCompile(list) {
  const code = [];
  const labels = new Map();
  let serial = 0;
  const walk = (nodes) => {
    for (const node of nodes) {
      if (node.type === 'label') {
        labels.set(node.name, code.length);
        continue;
      }
      if (node.type === 'if') {
        assert.equal(node.conds.length, node.bodies.length, 'unbalanced ${If} branches');
        for (let i = 0; i < node.bodies.length - 1; i += 1) {
          assert.equal(node.bodies[i].length, 0, 'a ${AndIf}/${OrIf} body must be empty for this reader');
        }
        const endLabel = `__end${serial++}`;
        const elseLabel = node.elseList.length > 0 ? `__else${serial++}` : endLabel;
        code.push({ type: 'branch', conds: node.conds, target: elseLabel });
        walk(node.bodies[node.bodies.length - 1]);
        if (elseLabel !== endLabel) {
          code.push({ type: 'jump', label: endLabel });
          labels.set(elseLabel, code.length);
          walk(node.elseList);
        }
        labels.set(endLabel, code.length);
        continue;
      }
      code.push(node);
    }
  };
  walk(list);
  return { code, labels };
}

function nsiProgram() {
  const lines = nsiSource().split('\n');
  const loopAt = lines.findIndex((line) => line.trim() === 'eac_validate_loop:');
  assert.notEqual(loopAt, -1, 'installer.nsi has no eac_validate_loop label');
  const openAt = lines.findIndex((line) => /^\s*FileOpen \$9\b/.test(line));
  assert.notEqual(openAt, -1, 'installer.nsi never opens the record');
  // Start at the statements that initialise the pass-1 registers, so the reader runs the
  // production initialisation instead of a copy of it held here.
  let passStart = openAt;
  while (passStart > 0 && /^\s*(StrCpy \$R\d|;|$)/.test(lines[passStart - 1])) passStart -= 1;
  assert.equal(/^\s*StrCpy \$R8\b/.test(lines[passStart]) || lines.slice(passStart, openAt).some((line) => /^\s*StrCpy \$R8\b/.test(line)), true, 'the production pass must initialise $R8 before it reads');
  let passEnd = -1;
  for (let i = passStart; i < lines.length; i += 1) {
    if (/^\s*FileClose \$9\s*$/.test(lines[i])) {
      passEnd = i;
      break;
    }
  }
  assert.notEqual(passEnd, -1, 'installer.nsi never closes the record handle after validating it');
  const pass1 = nsiCompile(nsiParseList(lines.slice(passStart, passEnd), 0).list);
  const functions = new Map();
  const from = lines.findIndex((line) => line.trim() === 'Function un.eac_check_path');
  assert.notEqual(from, -1, 'installer.nsi has no un.eac_check_path');
  const to = lines.findIndex((line, index) => index > from && line.trim() === 'FunctionEnd');
  assert.notEqual(to, -1, 'un.eac_check_path is never closed');
  functions.set('un.eac_check_path', nsiCompile(nsiParseList(lines.slice(from + 1, to), 0).list));
  return { pass1, functions };
}

function nsiValue(token, regs) {
  if (token.kind === 'register') return regs.get(token.name) ?? '';
  const raw = token.value ?? '';
  // NSIS expands registers inside quoted strings as well ("$1" is the value of $1, not the
  // two characters), and the production statements rely on that.
  return raw.includes('$') ? raw.replace(/\$R?\d/g, (name) => regs.get(name) ?? '') : raw;
}

function nsiTruth(cond, regs) {
  const left = nsiValue(cond.left, regs);
  const right = nsiValue(cond.right, regs);
  switch (cond.op) {
    case '==':
      return left === right;
    case '!=':
      return left !== right;
    case '>':
      return Number(left) > Number(right);
    case '<':
      return Number(left) < Number(right);
    default:
      assert.fail(`installer.nsi uses a comparison this reader does not model: ${cond.op}`);
  }
}

function nsiConds(conds, regs) {
  let value = nsiTruth(conds[0].cond, regs);
  for (let i = 1; i < conds.length; i += 1) {
    const next = nsiTruth(conds[i].cond, regs);
    value = conds[i].mode === 'and' ? value && next : value || next;
  }
  return value;
}

function nsiExec(program, state) {
  const { code, labels } = program;
  let ip = 0;
  const at = (label) => {
    assert.equal(labels.has(label), true, `installer.nsi jumps to a label this reader cannot find: ${label}`);
    return labels.get(label);
  };
  while (ip < code.length) {
    const statement = code[ip];
    ip += 1;
    switch (statement.type) {
      case 'branch':
        if (!nsiConds(statement.conds, state.regs)) ip = at(statement.target);
        break;
      case 'jump':
        ip = at(statement.label);
        break;
      case 'StrCpy': {
        const dest = statement.args[0].name;
        let value = nsiValue(statement.args[1], state.regs);
        if (statement.args.length >= 3) {
          const maxlen = Number(nsiValue(statement.args[2], state.regs));
          assert.equal(maxlen >= 0, true, 'installer.nsi must never use a negative StrCpy maxlen');
          const offset = statement.args.length >= 4 ? Number(nsiValue(statement.args[3], state.regs)) : 0;
          value = value.substr(offset, maxlen);
        }
        state.regs.set(dest, value);
        break;
      }
      case 'StrLen':
        state.regs.set(statement.args[0].name, String(nsiValue(statement.args[1], state.regs).length));
        break;
      case 'IntOp': {
        const dest = statement.args[0].name;
        const left = Number(nsiValue(statement.args[1], state.regs)) || 0;
        const op = statement.args[2].value;
        const right = Number(nsiValue(statement.args[3], state.regs)) || 0;
        assert.equal(op === '+' || op === '-', true, `installer.nsi uses an IntOp this reader does not model: ${op}`);
        state.regs.set(dest, String(op === '+' ? left + right : left - right));
        break;
      }
      case 'StrCmp': {
        const equal = nsiValue(statement.args[0], state.regs) === nsiValue(statement.args[1], state.regs);
        const target = statement.args[equal ? 2 : 3];
        if (target === undefined) break;
        const label = nsiValue(target, state.regs);
        if (label === '0' || label === '') break;
        ip = at(label);
        break;
      }
      case 'Goto':
        ip = at(nsiValue(statement.args[0], state.regs));
        break;
      case 'Call': {
        const name = nsiValue(statement.args[0], state.regs);
        const body = state.functions.get(name);
        assert.notEqual(body, undefined, `installer.nsi calls a function this reader does not model: ${name}`);
        const signal = nsiExec(body, state);
        const returned = signal === null || signal === undefined || signal.type === 'return';
        assert.equal(returned, true, `goto out of ${name}`);
        break;
      }
      case 'ClearErrors':
        state.errors = false;
        break;
      case 'IfErrors':
        if (state.errors) ip = at(nsiValue(statement.args[0], state.regs));
        break;
      case 'FileOpen':
      case 'FileSeek':
        // The record is supplied to the reader directly, so opening and rewinding it are no-ops.
        state.errors = false;
        break;
      case 'FileReadUTF16LE': {
        const line = state.input[state.cursor];
        state.cursor += 1;
        if (line === undefined) {
          state.errors = true;
          break;
        }
        state.errors = false;
        state.regs.set(statement.args[1].name, line);
        break;
      }
      case 'trimnewlines':
        state.regs.set(statement.args[0].name, nsiValue(statement.args[1], state.regs).replace(/[\r\n]+$/, ''));
        break;
      case 'unstrloc': {
        const found = nsiValue(statement.args[1], state.regs).indexOf(nsiValue(statement.args[2], state.regs));
        state.regs.set(statement.args[0].name, found === -1 ? '' : String(found));
        break;
      }
      case 'MessageBox':
        state.messages.push(statement.text);
        break;
      case 'FileClose':
        state.closed += 1;
        break;
      case 'Return':
        return { type: 'return' };
      default:
        assert.fail(`installer.nsi uses a statement this reader does not model: ${statement.type}`);
    }
  }
  return null;
}

// Runs the production pass-1 statements over a record and reports what they concluded.
function runProductionPass1(record) {
  const program = nsiProgram();
  const state = {
    regs: new Map(),
    functions: program.functions,
    input: record.text.split('\r\n'),
    cursor: 0,
    errors: false,
    messages: [],
    closed: 0,
  };
  const signal = nsiExec(program.pass1, state);
  const reg = (name) => state.regs.get(name) ?? '';
  return {
    signal,
    problem: reg('$R3'),
    lines: Number(reg('$R1') || 0),
    trailer: reg('$R2') === '1',
    header: reg('$R8') === '1',
    entries: Number(reg('$R9') || 0),
    messages: state.messages,
    closed: state.closed,
  };
}

function recordWithoutHeader(record) {
  const lines = record.text.split('\r\n').filter((line) => !line.includes('EAC Qt installer ownership record'));
  return { ...record, text: lines.join('\r\n') };
}

test('the production uninstaller accepts the record the builder writes', () => {
  const payload = copyPayload('production-record');
  const { plan } = dryRun(payload);
  const record = readRecord(plan.ownedRecord);
  assert.equal(record.hasBom, true, 'the builder writes a BOM');
  const result = runProductionPass1(record);
  assert.equal(result.header, true, 'the production pass must recognise the record header');
  assert.equal(result.trailer, true, 'the production pass must recognise the trailer');
  assert.equal(result.entries, plan.ownedFiles + plan.ownedDirs, 'every F/D entry must be counted');
  assert.equal(result.problem, '', `the record build.mjs writes must pass the production pass 1: ${result.problem}`);
});

test('the production uninstaller refuses the record once its header line is gone', () => {
  const payload = copyPayload('production-no-header');
  const { plan } = dryRun(payload);
  const record = readRecord(plan.ownedRecord);
  const result = runProductionPass1(recordWithoutHeader(record));
  assert.equal(result.entries > 0, true, 'the entries are still there: only the header was removed');
  assert.equal(result.trailer, true, 'the trailer is still there');
  assert.equal(result.header, false);
  assert.match(result.problem, /固定头/, 'a record without its header must be refused');
});

test('the production uninstaller does not accept a header that only shows up after the entries', () => {
  const payload = copyPayload('production-late-header');
  const { plan } = dryRun(payload);
  const record = readRecord(plan.ownedRecord);
  const lines = record.text.split('\r\n');
  const header = lines.find((line) => line.includes('EAC Qt installer ownership record'));
  assert.notEqual(header, undefined, 'the record has a header line');
  const rest = lines.filter((line) => line !== header);
  const trailerAt = rest.indexOf('# end');
  assert.notEqual(trailerAt, -1, 'the record has a trailer');
  // The header still precedes the trailer, so only the "header before the entries" rule can
  // refuse this record.
  rest.splice(trailerAt, 0, header);
  const result = runProductionPass1({ ...record, text: rest.join('\r\n') });
  assert.equal(result.header, false, 'a header after the entries is not the record header');
  assert.match(result.problem, /固定头/, 'the header has to come before the entries');
});
