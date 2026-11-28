// Red/green tests for scripts/build-windows-candidate.mjs.
//
// The entry under test is the one a *Windows build machine* runs: it consumes a declared
// plan of production inputs (a staged EAC runtime root, the fixed-input lock, the Qt
// artifact staging directories, the windeployqt output and the Qt artifact lock), verifies
// every pinned byte before anything is assembled, drives the reviewed assembler and the
// reviewed installer recipe, and records a hash chain from the lock to the finished Setup.
//
// Everything here is offline and KB-scale: the runtime root is the same stand-in tree the
// assembler tests use, the Qt artifacts are three tiny stand-in files pinned by a fixture
// lock, and the installer is compiled by the real makensis when it is installed (skipped
// with a message when it is not). No download, no install, no Windows machine, no wine.
//
// What this file can prove on Linux: the plan/lock/byte checks, the refusal matrix, the
// recorded chain and that the hash check notices a tampered installer. What it cannot
// prove: that the same bytes install and uninstall on Windows — that needs the interactive
// machine, and reports/windows-native-candidate.md says so.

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


// Keep the fixture trees out of the way once the run is over.
process.on('exit', () => {
  fs.rmSync(path.dirname(SCRATCH_ROOT), { recursive: true, force: true });
});

// ---------------------------------------------------------------- candidate entry

const CANDIDATE = path.join(REPO, 'scripts', 'build-windows-candidate.mjs');
const MAKENSIS = process.env.MAKENSIS ?? 'makensis';
const HAVE_MAKENSIS = spawnSync(MAKENSIS, ['-VERSION'], { encoding: 'utf8' }).status === 0;
const NEEDS_MAKENSIS = HAVE_MAKENSIS ? {} : { skip: 'makensis is not installed on this host' };
const SETUP_NAME = 'EAC-Qt-Windows-x64-Setup.exe';

function runCandidate(args, options = {}) {
  const result = spawnSync(process.execPath, [CANDIDATE, ...args], {
    encoding: 'utf8',
    cwd: options.cwd ?? REPO,
    timeout: 120000,
    ...(options.env === undefined ? {} : { env: options.env }),
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

// A declared plan: everything a Windows build machine has to supply, nothing inferred.
function candidatePlan(kase, overrides = {}) {
  const plan = {
    schemaVersion: 1,
    kind: 'windows-native-candidate-plan',
    platform: 'windows-x64',
    source: { commit: 'c'.repeat(40) },
    runtimeRoot: kase.runtime,
    fixedInputs: kase.inputs.file,
    qtSources: [kase.source],
    qtRuntime: kase.qtRuntime.root,
    version: '6.1.0',
    outDir: path.join(kase.root, 'out'),
    outFile: SETUP_NAME,
    work: path.join(kase.root, 'work'),
    ...overrides,
  };
  const file = path.join(kase.root, `plan-${createHash('sha256').update(JSON.stringify(plan)).digest('hex').slice(0, 8)}.json`);
  writeFile(file, `${JSON.stringify(plan, null, 2)}\n`);
  return { file, plan };
}

function reportPath(outDir, outFile = SETUP_NAME) {
  return path.join(outDir, `${outFile.replace(/\.exe$/i, '')}.candidate.json`);
}

// A makensis stand-in that only records that it ran: used to prove a refusal happened
// *before* the compiler was invoked, and that no installer was left behind.
function markerMakensis(root) {
  const marker = path.join(root, 'makensis-was-called');
  const script = path.join(root, 'makensis-stub.sh');
  writeFile(script, `#!/bin/sh\nprintf 'called %s\\n' "$*" >> ${JSON.stringify(marker)}\nexit 0\n`);
  fs.chmodSync(script, 0o755);
  return { path: script, marker };
}

// ---------------------------------------------------------------- usage

test('refuses to run without a plan', () => {
  const result = runCandidate([]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--plan is required/);
});

test('refuses an unknown flag instead of inventing a publishing mode', () => {
  const result = runCandidate(['--publish', 'dist']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown argument --publish/);
});

test('refuses a plan combined with --check', () => {
  const kase = fullCase('usage-both');
  const { file } = candidatePlan(kase);
  const result = runCandidate(['--plan', file, '--check', path.join(kase.root, 'nope.json')]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--plan and --check are mutually exclusive/);
});

test('documents itself with --help', () => {
  const result = runCandidate(['--help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /build-windows-candidate/);
  assert.match(result.stdout, /windows-native-candidate-plan/);
});

// ---------------------------------------------------------------- the plan is data

test('refuses a plan file that is not there', () => {
  const kase = fullCase('plan-missing');
  const result = runCandidate(['--plan', path.join(kase.root, 'absent.json')]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /candidate plan is missing/);
});

test('refuses a plan of the wrong kind', () => {
  const kase = fullCase('plan-kind');
  const { file } = candidatePlan(kase, { kind: 'windows-native-stage' });
  const result = runCandidate(['--plan', file]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /windows-native-candidate-plan/);
});

test('refuses a plan for another platform', () => {
  const kase = fullCase('plan-platform');
  const { file } = candidatePlan(kase, { platform: 'linux-x64' });
  const result = runCandidate(['--plan', file]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /plan platform must be windows-x64/);
});

test('refuses a relative path in the plan', () => {
  const kase = fullCase('plan-relative');
  const { file } = candidatePlan(kase, { runtimeRoot: 'runtime' });
  const result = runCandidate(['--plan', file]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /runtimeRoot must be an absolute path/);
});

test('refuses a plan path that climbs out with ..', () => {
  const kase = fullCase('plan-dotdot');
  // Built by hand on purpose: path.join() would collapse the ".." before the entry sees it.
  const { file } = candidatePlan(kase, { fixedInputs: `${kase.root}/../../fixed-inputs.json` });
  const result = runCandidate(['--plan', file]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fixedInputs must not contain '\.\.'/);
});

test('refuses a source commit that is not a commit', () => {
  const kase = fullCase('plan-commit');
  const { file } = candidatePlan(kase, { source: { commit: 'HEAD' } });
  const result = runCandidate(['--plan', file]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /source\.commit must be a 40-character hex commit/);
});

// ---------------------------------------------------------------- the lock is checked

test('refuses a lock whose platform is unavailable', () => {
  const kase = fullCase('lock-unavailable');
  const lockFile = path.join(kase.root, 'lock-unavailable.json');
  const lock = readJson(path.join(kase.runtime, 'dsh-desktop', 'scripts', 'qt-artifacts.lock.json'));
  lock.platforms['windows-x64'] = { status: 'unavailable', reason: 'fixture says so' };
  writeFile(lockFile, `${JSON.stringify(lock, null, 2)}\n`);
  const { file } = candidatePlan(kase, { qtLock: lockFile });
  const result = runCandidate(['--plan', file]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /lock platform windows-x64 is unavailable: fixture says so/);
});

test('refuses a lock with an incomplete provenance block', () => {
  const kase = fullCase('lock-provenance');
  const lockFile = path.join(kase.root, 'lock-provenance.json');
  const lock = readJson(path.join(kase.runtime, 'dsh-desktop', 'scripts', 'qt-artifacts.lock.json'));
  delete lock.provenance.addonCommit;
  writeFile(lockFile, `${JSON.stringify(lock, null, 2)}\n`);
  const { file } = candidatePlan(kase, { qtLock: lockFile });
  const result = runCandidate(['--plan', file]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /lock provenance is incomplete: missing addonCommit/);
});

test('refuses when a locked Qt artifact is missing from the sources', () => {
  const kase = fullCase('lock-missing');
  const { file } = candidatePlan(kase);
  fs.rmSync(path.join(kase.source, 'napi-prebuild-Windows-X64', 'win32-x64', 'qt-bridge.node'));
  const result = runCandidate(['--plan', file]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /qt artifact windows-x64-addon is missing/);
});

test('refuses when a staged Qt artifact has the wrong size', () => {
  const kase = fullCase('lock-size');
  const { file } = candidatePlan(kase);
  const target = path.join(kase.source, 'dsh-qt-app-Windows-X64', 'dsh-qt-app.exe');
  const bytes = fs.readFileSync(target);
  writeFile(target, Buffer.concat([bytes, Buffer.from('x')]));
  const result = runCandidate(['--plan', file]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /qt artifact windows-x64-app has size \d+, expected \d+/);
});

test('refuses when a staged Qt artifact has the wrong bytes', () => {
  const kase = fullCase('lock-sha');
  const { file } = candidatePlan(kase);
  const target = path.join(kase.source, 'dsh-qt-app-plugin', 'deepseek-ai-dsh-qt-app-0.1.0.tgz');
  const bytes = fs.readFileSync(target);
  bytes[0] ^= 0xff;
  writeFile(target, bytes);
  const result = runCandidate(['--plan', file]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /qt artifact windows-x64-plugin has sha256 [0-9a-f]{64}, expected [0-9a-f]{64}/);
});

// ---------------------------------------------------------------- no publishing

test('refuses to write the candidate inside the repository', () => {
  const kase = fullCase('no-publish-repo');
  const { file } = candidatePlan(kase, { outDir: path.join(REPO, 'dist') });
  const result = runCandidate(['--plan', file]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /refusing to write the candidate inside the repository/);
});

test('refuses Qt sources that live inside the repository', () => {
  const kase = fullCase('no-copy-repo');
  const { file } = candidatePlan(kase, { qtSources: [path.join(REPO, 'vendor', 'qt')] });
  const result = runCandidate(['--plan', file]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /refusing Qt sources inside the repository/);
});

test('refuses to overwrite an existing installer', () => {
  const kase = fullCase('no-overwrite');
  const { file, plan } = candidatePlan(kase);
  writeFile(path.join(plan.outDir, SETUP_NAME), Buffer.from('previous candidate'));
  const result = runCandidate(['--plan', file]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /refusing to overwrite an existing installer/);
});

test('the entry never reaches the network, a shell or a copy of the tree', () => {
  const source = fs.readFileSync(CANDIDATE, 'utf8');
  assert.doesNotMatch(source, /https?:\/\//);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /shell:\s*true/);
  assert.doesNotMatch(source, /\bexecSync\b/);
  assert.doesNotMatch(source, /cpSync|copyTree|git clone/);
  assert.doesNotMatch(source, /\bflock\b|systemd-run/);
  assert.match(source, /process\.execPath/);
});

// ---------------------------------------------------------------- end to end

test('builds a candidate from the declared plan and records the hash chain', NEEDS_MAKENSIS, () => {
  const kase = fullCase('e2e');
  const { file, plan } = candidatePlan(kase);
  const result = runCandidate(['--plan', file, '--makensis', MAKENSIS]);
  assert.equal(result.status, 0, result.stderr);
  const setup = path.join(plan.outDir, SETUP_NAME);
  assert.ok(fs.existsSync(setup), 'the installer must exist');
  const setupBytes = fs.readFileSync(setup);
  assert.ok(setupBytes.length > 0);

  const report = readJson(reportPath(plan.outDir));
  assert.equal(report.kind, 'windows-native-candidate');
  assert.equal(report.platform, 'windows-x64');
  assert.equal(report.source.commit, plan.source.commit);
  assert.equal(report.lock.sha256, sha256(fs.readFileSync(path.join(kase.runtime, 'dsh-desktop', 'scripts', 'qt-artifacts.lock.json'))));
  assert.equal(report.lock.provenance.appCommit, 'a'.repeat(40));
  assert.ok(report.fixedInputs.some((entry) => entry.role === 'node' && entry.dest === 'node/node.exe'));
  const ids = report.qtArtifacts.map((artifact) => artifact.id);
  for (const id of ['windows-x64-app', 'windows-x64-addon', 'windows-x64-plugin']) {
    assert.ok(ids.includes(id), `the report must pin ${id}`);
  }
  assert.ok(report.stagedTree.files > 50, `expected a real tree, got ${report.stagedTree.files} files`);
  assert.match(report.stagedTree.digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(report.setup.file, SETUP_NAME);
  assert.equal(report.setup.size, setupBytes.length);
  assert.equal(report.setup.sha256, sha256(setupBytes));
  assert.equal(report.plan.sha256, sha256(fs.readFileSync(file)));
  assert.ok(report.steps.every((step) => step.status === 'ok'), JSON.stringify(report.steps));
});

test('records the same staged tree digest on a second run', NEEDS_MAKENSIS, () => {
  const kase = fullCase('e2e-twice');
  const first = candidatePlan(kase, { outDir: path.join(kase.root, 'out-a'), work: path.join(kase.root, 'work-a') });
  const second = candidatePlan(kase, { outDir: path.join(kase.root, 'out-b'), work: path.join(kase.root, 'work-b') });
  assert.equal(runCandidate(['--plan', first.file, '--makensis', MAKENSIS]).status, 0);
  assert.equal(runCandidate(['--plan', second.file, '--makensis', MAKENSIS]).status, 0);
  const a = readJson(reportPath(first.plan.outDir));
  const b = readJson(reportPath(second.plan.outDir));
  assert.equal(a.stagedTree.digest, b.stagedTree.digest);
  assert.equal(a.stagedTree.files, b.stagedTree.files);
  assert.match(a.setup.sha256, /^[0-9a-f]{64}$/);
  assert.match(b.setup.sha256, /^[0-9a-f]{64}$/);
});

test('refuses to assemble when a pinned fixed input was swapped', () => {
  const kase = fullCase('e2e-tampered-input');
  const { file, plan } = candidatePlan(kase);
  const marker = markerMakensis(kase.root);
  const node = path.join(kase.inputs.root, 'node.exe');
  const bytes = fs.readFileSync(node);
  bytes[bytes.length - 1] ^= 0xff;
  writeFile(node, bytes);
  const result = runCandidate(['--plan', file, '--makensis', marker.path]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fixed input node has sha256/);
  assert.ok(!fs.existsSync(marker.marker), 'makensis must not run for a payload that cannot be trusted');
  assert.ok(!fs.existsSync(path.join(plan.outDir, SETUP_NAME)));
});

test('refuses when the runtime root is missing a startup module', () => {
  const kase = fullCase('e2e-missing-module');
  const { file, plan } = candidatePlan(kase);
  const marker = markerMakensis(kase.root);
  fs.rmSync(path.join(kase.runtime, 'dsh-desktop', 'lib', 'desktop', 'plugin-inventory-snapshot.js'));
  const result = runCandidate(['--plan', file, '--makensis', marker.path]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing required compiled modules/);
  assert.ok(!fs.existsSync(marker.marker));
  assert.ok(!fs.existsSync(path.join(plan.outDir, SETUP_NAME)));
});

test('refuses when the windeployqt output is not there', () => {
  const kase = fullCase('e2e-missing-qt');
  const { file } = candidatePlan(kase, { qtRuntime: path.join(kase.root, 'no-qt-runtime') });
  const marker = markerMakensis(kase.root);
  const result = runCandidate(['--plan', file, '--makensis', marker.path]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /qt runtime directory is missing/);
  assert.ok(!fs.existsSync(marker.marker));
});

test('--dry-run validates the plan without assembling anything', () => {
  const kase = fullCase('e2e-dry');
  const { file, plan } = candidatePlan(kase);
  const marker = markerMakensis(kase.root);
  const result = runCandidate(['--plan', file, '--dry-run', '--makensis', marker.path]);
  assert.equal(result.status, 0, result.stderr);
  const printed = JSON.parse(result.stdout);
  assert.equal(printed.platform, 'windows-x64');
  assert.equal(printed.outFile, SETUP_NAME);
  assert.deepEqual(printed.qtArtifacts.map((artifact) => artifact.id).sort(), ['windows-x64-addon', 'windows-x64-app', 'windows-x64-plugin']);
  assert.ok(!fs.existsSync(marker.marker));
  assert.ok(!fs.existsSync(path.join(plan.outDir, SETUP_NAME)));
  assert.ok(!fs.existsSync(reportPath(plan.outDir)));
});

// ---------------------------------------------------------------- the recorded hash

test('--check accepts a fresh candidate', NEEDS_MAKENSIS, () => {
  const kase = fullCase('check-ok');
  const { file, plan } = candidatePlan(kase);
  assert.equal(runCandidate(['--plan', file, '--makensis', MAKENSIS]).status, 0);
  const result = runCandidate(['--check', reportPath(plan.outDir)]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /ok/);
});

test('--check notices a tampered installer', NEEDS_MAKENSIS, () => {
  const kase = fullCase('check-tampered');
  const { file, plan } = candidatePlan(kase);
  assert.equal(runCandidate(['--plan', file, '--makensis', MAKENSIS]).status, 0);
  const report = readJson(reportPath(plan.outDir));
  const setup = path.join(plan.outDir, SETUP_NAME);
  fs.appendFileSync(setup, Buffer.from('x'));
  const result = runCandidate(['--check', reportPath(plan.outDir)]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /setup sha256 [0-9a-f]{64} does not match the recorded [0-9a-f]{64}/);
  assert.ok(result.stderr.includes(report.setup.sha256));
});

test('--check reports an installer that is gone', NEEDS_MAKENSIS, () => {
  const kase = fullCase('check-missing');
  const { file, plan } = candidatePlan(kase);
  assert.equal(runCandidate(['--plan', file, '--makensis', MAKENSIS]).status, 0);
  fs.rmSync(path.join(plan.outDir, SETUP_NAME));
  const result = runCandidate(['--check', reportPath(plan.outDir)]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /setup is missing/);
});

// ---------------------------------------------------------------- the source commit (t175 C1)
//
// The plan's commit is data: on its own it proves nothing. What the entry can do is check
// the checkout the plan names, and be explicit about the difference between a commit it
// verified and one it was merely told. git is only ever asked about that declared directory.

const HAVE_GIT = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0;
const NEEDS_GIT = HAVE_GIT ? {} : { skip: 'git is not installed on this host' };

function gitIn(cwd, args) {
  return spawnSync(
    'git',
    ['-c', 'user.email=fixture@example.com', '-c', 'user.name=fixture', ...args],
    { cwd, encoding: 'utf8' },
  );
}

// A real, tiny checkout: source.root has to point at something like this.
function makeCheckout(root, name = 'eac-src') {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  writeFile(path.join(dir, 'README.md'), '# stand-in source checkout\n');
  writeFile(path.join(dir, 'dsh-desktop', 'package.json'), '{"version":"6.1.0"}\n');
  assert.equal(gitIn(dir, ['init', '--quiet']).status, 0);
  assert.equal(gitIn(dir, ['add', '--all']).status, 0);
  assert.equal(gitIn(dir, ['commit', '--quiet', '-m', 'fixture commit']).status, 0);
  const head = gitIn(dir, ['rev-parse', 'HEAD']).stdout.trim();
  assert.match(head, /^[0-9a-f]{40}$/);
  return { dir, head };
}

test('refuses a plan whose commit is not the one the source checkout is at', NEEDS_GIT, () => {
  const kase = fullCase('source-mismatch');
  const checkout = makeCheckout(kase.root);
  const pinned = 'f'.repeat(40);
  const { file, plan } = candidatePlan(kase, { source: { commit: pinned, root: checkout.dir } });
  const marker = markerMakensis(kase.root);

  const dry = runCandidate(['--plan', file, '--dry-run', '--makensis', marker.path]);
  assert.equal(dry.status, 1, 'the precheck must refuse a commit the checkout is not at');
  assert.match(dry.stderr, /the source checkout is at [0-9a-f]{40}, but the plan pins f{40}/);
  assert.ok(dry.stderr.includes(checkout.head), 'the refusal names the commit it actually found');
  assert.ok(dry.stderr.includes(checkout.dir));

  const built = runCandidate(['--plan', file, '--makensis', marker.path]);
  assert.equal(built.status, 1, 'the full build must refuse the same plan');
  assert.ok(!fs.existsSync(marker.marker), 'makensis must not run for a plan the checkout contradicts');
  assert.ok(!fs.existsSync(path.join(plan.outDir, SETUP_NAME)), 'no installer may be written');
  assert.ok(!fs.existsSync(reportPath(plan.outDir)), 'no record may be written');
});

test('records the checkout a matching commit came from, without claiming it built the payload', NEEDS_GIT, () => {
  const kase = fullCase('source-match');
  const checkout = makeCheckout(kase.root);
  const { file } = candidatePlan(kase, { source: { commit: checkout.head, root: checkout.dir } });
  const result = runCandidate(['--plan', file, '--dry-run']);
  assert.equal(result.status, 0, result.stderr);
  const printed = JSON.parse(result.stdout);
  assert.equal(printed.source.commit, checkout.head);
  assert.equal(printed.source.provenance, 'checkout');
  assert.equal(printed.source.checkout.head, checkout.head);
  assert.equal(printed.source.checkout.root, checkout.dir);
  assert.match(
    printed.source.note,
    /it is not a proof that the compiled payload came from this checkout/,
    'the record must not present the checkout as build provenance',
  );
});

test('records a declared commit when the input carries no git metadata', NEEDS_GIT, () => {
  const kase = fullCase('source-declared');
  const plain = path.join(kase.root, 'offline-snapshot');
  fs.mkdirSync(plain, { recursive: true });
  writeFile(path.join(plain, 'README.md'), '# offline snapshot, no git metadata\n');

  const withRoot = candidatePlan(kase, { source: { commit: 'a'.repeat(40), root: plain } });
  const first = runCandidate(['--plan', withRoot.file, '--dry-run']);
  assert.equal(first.status, 0, first.stderr);
  const printedRoot = JSON.parse(first.stdout);
  assert.equal(printedRoot.source.provenance, 'declared');
  assert.equal(printedRoot.source.checkout, null);
  assert.match(printedRoot.source.note, /carries no git metadata, so the commit was not verified/);

  const noRoot = candidatePlan(kase, { source: { commit: 'b'.repeat(40) } });
  const second = runCandidate(['--plan', noRoot.file, '--dry-run']);
  assert.equal(second.status, 0, second.stderr);
  const printedNone = JSON.parse(second.stdout);
  assert.equal(printedNone.source.provenance, 'declared');
  assert.equal(printedNone.source.checkout, null);
  assert.match(printedNone.source.note, /names no source checkout, so the commit was not verified/);
});

test('does not adopt a repository that merely encloses the inputs', NEEDS_GIT, () => {
  const kase = fullCase('source-enclosing');
  const outer = makeCheckout(kase.root, 'outer-repo');
  const inner = path.join(outer.dir, 'vendor', 'snapshot');
  fs.mkdirSync(inner, { recursive: true });
  writeFile(path.join(inner, 'README.md'), '# snapshot inside an unrelated repository\n');
  const { file } = candidatePlan(kase, { source: { commit: 'f'.repeat(40), root: inner } });

  // Run from inside the enclosing repository: its HEAD must not be mistaken for the input's.
  const result = runCandidate(['--plan', file, '--dry-run'], { cwd: outer.dir });
  assert.equal(result.status, 0, result.stderr);
  const printed = JSON.parse(result.stdout);
  assert.equal(printed.source.provenance, 'declared');
  assert.equal(printed.source.checkout, null);
  assert.match(printed.source.note, /which is not the declared checkout, so its HEAD was not used/);
  assert.ok(!result.stdout.includes(outer.head), 'the enclosing repository HEAD must not leak into the record');
});

test('reads git only through the declared checkout, never the working directory', () => {
  const source = fs.readFileSync(CANDIDATE, 'utf8');
  assert.ok(!/process\.cwd\(/.test(source), 'the entry must not depend on the process working directory');
  assert.ok(!/process\.chdir\(/.test(source));
  assert.ok(!/git\s+clone|execSync|shell:\s*true/.test(source));
  assert.match(source, /spawnSync\('git', \['-c', 'safe\.directory=\*', '-C', root, 'rev-parse'/, 'git is asked about the declared root only');
  assert.ok(
    !/carries no git metadata/.test(source.split('function resolveSource')[1].split('function readPlan')[0].replace(/\/\/.*$/gm, '')) ||
      /top\.status === 'absent'/.test(source),
    'an unreadable checkout must not be reported as one without git metadata',
  );
});

test('records a declared commit when git cannot inspect the declared checkout', NEEDS_GIT, () => {
  const kase = fullCase('source-git-error');
  const checkout = makeCheckout(kase.root);
  const fakeBin = path.join(kase.root, 'fake-bin');
  fs.mkdirSync(fakeBin, { recursive: true });
  const stub = path.join(fakeBin, 'git');
  writeFile(stub, "#!/bin/sh\nprintf 'fatal: detected dubious ownership in repository\\n' >&2\nexit 128\n");
  fs.chmodSync(stub, 0o755);
  const { file } = candidatePlan(kase, { source: { commit: 'f'.repeat(40), root: checkout.dir } });

  const result = runCandidate(['--plan', file, '--dry-run'], {
    env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ''}` },
  });
  assert.equal(result.status, 0, result.stderr);
  const printed = JSON.parse(result.stdout);
  assert.equal(printed.source.provenance, 'declared');
  assert.equal(printed.source.checkout, null);
  assert.match(printed.source.note, /git could not inspect .* so the commit was not verified/);
  assert.ok(
    !/carries no git metadata/.test(printed.source.note),
    'a checkout git could not read is not the same as one without git metadata',
  );
});
