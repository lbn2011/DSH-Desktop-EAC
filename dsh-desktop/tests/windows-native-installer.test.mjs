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
