// Red/green tests for scripts/stage-linux-native.mjs.
//
// Two layers, deliberately kept apart:
//
//  * SIMULATED entry: fixture runtimes carry a tiny stand-in for
//    dsh-desktop/scripts/desktop-launch.js. It reports its own root and argv, so the
//    tests can prove the assembled tree is executable, relocatable and forwards
//    arguments — without needing a compiled EAC build on this machine.
//  * REAL entry: this workspace has no compiled dsh-desktop/lib (the checkout only
//    ships TypeScript), so the real launcher cannot load; §"real entry" below records
//    that blocker as an explicit, skipped-with-reason test instead of pretending.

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
const SCRIPT = path.join(REPO, 'scripts', 'stage-linux-native.mjs');
const FETCH_QT = path.join(REPO, 'scripts', 'fetch-qt.mjs');

// Scratch space honours TMPDIR so a constrained runner can keep it on the volume it
// has room on; nothing here assumes a particular machine layout.
const SCRATCH_ROOT = path.join(fs.mkdtempSync(path.join(ensureTmpDir(), 'linux-native-stage-')), 'cases');

function ensureTmpDir() {
  const base = process.env.TMPDIR && process.env.TMPDIR.length > 0 ? process.env.TMPDIR : os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return base;
}

const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);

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

// The stand-in launcher: same contract shape (root derived from __dirname, argv
// forwarded) with none of the EAC runtime's dependencies.
const STUB_LAUNCHER = `#!/usr/bin/env node
'use strict';
const path = require('node:path');
const root = path.resolve(__dirname, '..', '..');
process.stdout.write(JSON.stringify({ root, argv: process.argv.slice(2) }) + '\\n');
`;

// ---------------------------------------------------------------- fixtures

function elfBytes(size = 64) {
  const buffer = Buffer.alloc(size, 0x00);
  ELF_MAGIC.copy(buffer, 0);
  buffer.fill(0x41, 4);
  return buffer;
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function makeLock({ size, digest, platformStatus = 'verified' }) {
  return {
    schemaVersion: 1,
    provenance: {
      appCommit: 'a'.repeat(40),
      addonCommit: 'b'.repeat(40),
      appRepository: 'fixture/eac-desktop',
      addonRepository: 'fixture/dsh-qt-napi',
      testRun: 401,
      buildRun: 402,
    },
    platforms: {
      'linux-x64': platformStatus === 'verified' ? { status: 'verified' } : { status: 'unavailable', reason: 'fixture' },
      'macos-arm64': { status: 'unavailable', reason: 'no macOS jobs in this fixture' },
    },
    artifacts: [
      {
        id: 'linux-x64-app',
        platform: 'linux-x64',
        kind: 'app',
        format: 'elf',
        file: 'dsh-qt-app',
        stagedPath: 'dsh-qt-app',
        artifactName: 'dsh-qt-app-Linux-X64',
        availability: 'ci-artifact',
        size,
        sha256: digest,
        origin: { run: 'build', runId: 402, artifactId: 9001 },
      },
    ],
  };
}

// The compiled root modules the launcher's require chain reaches (`runtime-paths.js`
// loads `../../updater` at module scope). Kept in sync with ROOT_FILES by the
// "root module list matches the shipped tree" test below.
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

// The compiled modules directly under dsh-desktop/lib. `log.js` and `state.js` are
// retired paths, so they are absent on purpose — the fixture adds them as noise.
const LIB_ROOT_FILE_NAMES = ['atomic-json.js', 'bundle-identity.js', 'plugin-copy.js'];

// The compiled modules under dsh-desktop/lib/desktop the assembly ships.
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

// The compiled entry points under dsh-desktop/scripts. Everything else in a real
// checkout there is a build tool, a test harness or a TypeScript source.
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

// The bundled kernel the default entry resolves out of the application root. The
// fixture writes a real (if empty) package so `createRequire(...).resolve()` in the
// script takes the same path a installed tree does.
const KERNEL_PACKAGE = 'dsh-desktop/node_modules/@deepseek-ai/dsh';
const KERNEL_BIN = path.join(KERNEL_PACKAGE, 'lib', 'bin.js');

function writeKernel(root, { omitBin = false } = {}) {
  writeFile(
    path.join(root, KERNEL_PACKAGE, 'package.json'),
    `${JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.0.1', main: 'lib/bin.js' }, null, 2)}\n`,
  );
  if (!omitBin) writeFile(path.join(root, KERNEL_PACKAGE, 'lib', 'bin.js'), '// kernel\n');
}

function makeRuntime(root, { withLauncher = true } = {}) {
  writeFile(path.join(root, 'dsh-desktop', 'package.json'), '{"name":"eac-desktop-fixture","version":"0.0.0"}\n');
  writeFile(path.join(root, 'dsh-desktop', 'lib', 'desktop', 'desktop-launch.js'), '// fixture\n');
  writeFile(path.join(root, 'dsh-desktop', 'lib', 'desktop', 'runtime-paths.js'), '// fixture\n');
  // The rest of the allowlist: present so a normal fixture run assembles cleanly. The
  // fixture deliberately also carries files the allowlist must NOT ship (see
  // makeRuntimeNoise below), which is what the selection tests assert on.
  for (const name of LIB_ROOT_FILE_NAMES) {
    writeFile(path.join(root, 'dsh-desktop', 'lib', name), '// fixture\n');
  }
  for (const name of LIB_DESKTOP_FILE_NAMES) {
    writeFile(path.join(root, 'dsh-desktop', 'lib', 'desktop', name), '// fixture\n');
  }
  for (const name of ROOT_FILE_NAMES) {
    writeFile(path.join(root, 'dsh-desktop', name), '// fixture\n');
  }
  writeFile(path.join(root, 'dsh-desktop', 'assets', 'placeholder.txt'), 'assets\n');
  fs.mkdirSync(path.join(root, 'dsh-desktop', 'scripts'), { recursive: true });
  for (const name of SCRIPT_FILE_NAMES) {
    // desktop-launch.js is written below (or deliberately omitted); fetch-qt.mjs must
    // be the real script so the fixture exercises the true fetcher.
    if (name === 'desktop-launch.js') continue;
    if (name === 'fetch-qt.mjs') fs.copyFileSync(FETCH_QT, path.join(root, 'dsh-desktop', 'scripts', name));
    else writeFile(path.join(root, 'dsh-desktop', 'scripts', name), '// fixture\n');
  }
  if (withLauncher) writeFile(path.join(root, 'dsh-desktop', 'scripts', 'desktop-launch.js'), STUB_LAUNCHER);
  writeFile(path.join(root, 'dsh-desktop', 'vendor', 'node', 'node'), '#!/bin/sh\nexit 0\n');
  fs.chmodSync(path.join(root, 'dsh-desktop', 'vendor', 'node', 'node'), 0o755);
  writeFile(path.join(root, 'dsh-desktop', 'vendor', 'npm', 'bin', 'npm-cli.js'), '// npm\n');
  writeFile(path.join(root, 'dsh-desktop', 'vendor', 'pnpm', 'bin', 'pnpm.cjs'), '// pnpm\n');
  writeKernel(root);
  const bytes = elfBytes();
  const lock = makeLock({ size: bytes.length, digest: sha256(bytes) });
  writeFile(path.join(root, 'dsh-desktop', 'scripts', 'qt-artifacts.lock.json'), `${JSON.stringify(lock, null, 2)}\n`);
  return { bytes, lock };
}

// Files a real checkout carries but the assembly must never ship: TypeScript sources
// next to their compiled output, tests, and development-only scripts.
const NOISE_FILES = [
  ['dsh-desktop/lib/desktop/desktop-launch.ts', '// source\n'],
  ['dsh-desktop/lib/desktop/qt-desktop.ts', '// source\n'],
  ['dsh-desktop/lib/atomic-json.ts', '// source\n'],
  ['dsh-desktop/lib/log.js', '// retired module, verify-staged-runtime rejects it\n'],
  ['dsh-desktop/lib/state.js', '// retired module, verify-staged-runtime rejects it\n'],
  ['dsh-desktop/scripts/desktop-launch.ts', '// source\n'],
  ['dsh-desktop/scripts/fetch-kernel.ts', '// source\n'],
  ['dsh-desktop/scripts/e2e-full.js', '// development script\n'],
  ['dsh-desktop/scripts/test-runner.js', '// development script\n'],
  ['dsh-desktop/scripts/seed-builder-cache.ps1', '// development script\n'],
  ['dsh-desktop/scripts/qt-artifact-verification/t62.md', '// development note\n'],
  ['dsh-desktop/scripts/npm-runtime/package.json', '{}\n'],
];

function addNoise(root) {
  for (const [relative, content] of NOISE_FILES) writeFile(path.join(root, relative), content);
}

function makeSource(root, lock, bytes) {
  const artifact = lock.artifacts[0];
  const staged = path.join(root, artifact.artifactName, artifact.stagedPath);
  writeFile(staged, bytes);
  return root;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// ---------------------------------------------------------------- usage

test('refuses to run without --runtime-root and --dest', () => {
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
  const root = scratch('usage-src');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  const result = run(['--runtime-root', runtime, '--dest', path.join(root, 'out')]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /--source is required unless --skip-qt/);
});

test('--help prints usage and exits 0', () => {
  const result = run(['--help']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /stage-linux-native\.mjs --runtime-root DIR/);
});

// ---------------------------------------------------------------- refusals

test('refuses an incomplete runtime and leaves no destination behind', () => {
  const root = scratch('incomplete');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  fs.rmSync(path.join(runtime, 'dsh-desktop', 'vendor', 'pnpm'), { recursive: true });
  const dest = path.join(root, 'out');
  const source = path.join(root, 'source');
  makeSource(source, readJson(path.join(runtime, 'dsh-desktop', 'scripts', 'qt-artifacts.lock.json')), elfBytes());

  const result = run(['--runtime-root', runtime, '--source', source, '--dest', dest]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--runtime-root is incomplete, missing: dsh-desktop\/vendor\/pnpm/);
  assert.equal(fs.existsSync(dest), false);
});

test('refuses a runtime without a compiled launcher', () => {
  const root = scratch('no-launcher');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime, { withLauncher: false });
  const result = run(['--runtime-root', runtime, '--source', root, '--dest', path.join(root, 'out'), '--skip-qt']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /has no compiled launcher at dsh-desktop\/scripts\/desktop-launch\.js/);
});

test('refuses to overwrite a non-empty destination', () => {
  const root = scratch('occupied');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  const dest = path.join(root, 'out');
  writeFile(path.join(dest, 'keep.txt'), 'existing\n');

  const result = run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--dest already exists and is not empty/);
  assert.equal(fs.readFileSync(path.join(dest, 'keep.txt'), 'utf8'), 'existing\n');
});

test('refuses a symlinked destination', () => {
  const root = scratch('symlink-dest');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  const real = path.join(root, 'real');
  fs.mkdirSync(real, { recursive: true });
  const link = path.join(root, 'link');
  fs.symlinkSync(real, link);

  const result = run(['--runtime-root', runtime, '--dest', link, '--skip-qt']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /--dest is a symlink, refusing/);
});

test('refuses a missing runtime lock', () => {
  const root = scratch('no-lock');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  fs.rmSync(path.join(runtime, 'dsh-desktop', 'scripts', 'qt-artifacts.lock.json'));
  const result = run(['--runtime-root', runtime, '--dest', path.join(root, 'out'), '--skip-qt']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Qt artifact lock not found/);
});

test('accepts an empty destination directory', () => {
  const root = scratch('empty-dest');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  const dest = path.join(root, 'out');
  fs.mkdirSync(dest, { recursive: true });
  const result = run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']);
  assert.equal(result.status, 0, result.stderr);
});

// ---------------------------------------------------------------- red: bad Qt input

test('red: a corrupted Qt artifact fails the assembly and leaves no usable tree', () => {
  const root = scratch('corrupt');
  const runtime = path.join(root, 'runtime');
  const { bytes, lock } = makeRuntime(runtime);
  const source = path.join(root, 'source');
  makeSource(source, lock, bytes);
  // Flip one byte after the ELF magic so size still matches but sha256 does not.
  const staged = path.join(source, lock.artifacts[0].artifactName, lock.artifacts[0].stagedPath);
  const tampered = Buffer.from(bytes);
  tampered[16] = 0xff;
  fs.writeFileSync(staged, tampered);

  const dest = path.join(root, 'out');
  const result = run(['--runtime-root', runtime, '--source', source, '--dest', dest]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fetch-qt failed with exit 1/);
  assert.equal(fs.existsSync(path.join(dest, 'dsh-desktop')), false, 'no partial tree may survive');
  assert.equal(fs.existsSync(path.join(dest, '.staging')), false, 'staging must be cleaned up');
});

test('red: a missing Qt artifact fails the assembly', () => {
  const root = scratch('missing-artifact');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  const source = path.join(root, 'empty-source');
  fs.mkdirSync(source, { recursive: true });
  const dest = path.join(root, 'out');
  const result = run(['--runtime-root', runtime, '--source', source, '--dest', dest]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fetch-qt failed with exit 1/);
  assert.equal(fs.existsSync(path.join(dest, 'dsh-desktop')), false);
});

// ---------------------------------------------------------------- green: assembly

test('green: assembles a tree with the lock, the fetcher and the Qt artifacts', () => {
  const root = scratch('green');
  const runtime = path.join(root, 'runtime');
  const { bytes, lock } = makeRuntime(runtime);
  const source = path.join(root, 'source');
  makeSource(source, lock, bytes);
  const dest = path.join(root, 'out');

  const result = run(['--runtime-root', runtime, '--source', source, '--dest', dest]);
  assert.equal(result.status, 0, result.stderr);

  for (const relative of [
    'dsh-desktop/scripts/desktop-launch.js',
    'dsh-desktop/scripts/qt-artifacts.lock.json',
    'dsh-desktop/scripts/fetch-qt.mjs',
    'dsh-desktop/vendor/node/node',
    'dsh-desktop/vendor/npm/bin/npm-cli.js',
    'dsh-desktop/vendor/pnpm/bin/pnpm.cjs',
    'dsh-desktop/vendor/qt/linux-x64/app/dsh-qt-app',
    'stage-manifest.json',
  ]) {
    assert.ok(fs.existsSync(path.join(dest, relative)), `expected ${relative}`);
  }
  const stagedQt = fs.readFileSync(path.join(dest, 'dsh-desktop/vendor/qt/linux-x64/app/dsh-qt-app'));
  assert.deepEqual(stagedQt, bytes, 'staged Qt artifact must be byte-identical to the verified input');
  const manifest = readJson(path.join(dest, 'stage-manifest.json'));
  assert.equal(manifest.platform, 'linux-x64');
  assert.equal(manifest.entry, 'node dsh-desktop/scripts/desktop-launch.js');
  assert.equal(manifest.runtimeRoot, runtime);
  assert.equal(fs.existsSync(path.join(dest, '.staging')), false);
});

test('green: the assembled launcher is executable and forwards arguments', () => {
  const root = scratch('entry');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  const dest = path.join(root, 'out');
  assert.equal(run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']).status, 0);

  const launcher = path.join(dest, 'dsh-desktop', 'scripts', 'desktop-launch.js');
  assert.notEqual(fs.statSync(launcher).mode & 0o111, 0, 'launcher must be executable');

  const result = spawnSync(process.execPath, [launcher, '--json', '--exit-after-ms', '250', '--web'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout.trim());
  assert.deepEqual(payload.argv, ['--json', '--exit-after-ms', '250', '--web']);
  assert.equal(payload.root, dest, 'launcher must resolve its own root from the assembled tree');
});

test('green: a directory containing spaces works and still runs after being moved', () => {
  const root = scratch('spaces');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  const dest = path.join(root, 'stage output dir');
  assert.equal(run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']).status, 0);

  const first = spawnSync(process.execPath, [path.join(dest, 'dsh-desktop', 'scripts', 'desktop-launch.js'), '--json'], {
    encoding: 'utf8',
  });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(JSON.parse(first.stdout.trim()).root, dest);

  const moved = path.join(root, 'moved stage dir');
  fs.renameSync(dest, moved);
  const manifest = readJson(path.join(moved, 'stage-manifest.json'));
  assert.equal(manifest.launcher, 'dsh-desktop/scripts/desktop-launch.js');

  const second = spawnSync(process.execPath, [path.join(moved, 'dsh-desktop', 'scripts', 'desktop-launch.js'), '--json'], {
    encoding: 'utf8',
  });
  assert.equal(second.status, 0, second.stderr);
  assert.equal(JSON.parse(second.stdout.trim()).root, moved, 'the tree must be relocatable');
});

test('--skip-qt assembles the runtime without a Qt cache', () => {
  const root = scratch('skip-qt');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  const dest = path.join(root, 'out');
  const result = run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(fs.existsSync(path.join(dest, 'dsh-desktop', 'scripts', 'fetch-qt.mjs')));
  assert.equal(fs.existsSync(path.join(dest, 'dsh-desktop', 'vendor', 'qt')), false);
});

test('--dry-run validates inputs without writing anything', () => {
  const root = scratch('dry-run');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  const dest = path.join(root, 'out');
  const result = run(['--runtime-root', runtime, '--dest', dest, '--skip-qt', '--dry-run']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /dry run: inputs valid, nothing written/);
  assert.equal(fs.existsSync(dest), false);
});

test('the Qt lock travels with the tree even when the runtime lock differs', () => {
  const root = scratch('lock-travel');
  const runtime = path.join(root, 'runtime');
  const { bytes, lock } = makeRuntime(runtime);
  // Different content, not just a different path: the shipped lock must be the one
  // used to fetch, otherwise the installed tree diagnoses its own artifacts as corrupt.
  const alternateLock = { ...lock, provenance: { ...lock.provenance, appCommit: 'c'.repeat(40) } };
  const alternate = path.join(root, 'alt-lock', 'qt-artifacts.lock.json');
  writeFile(alternate, `${JSON.stringify(alternateLock, null, 2)}\n`);
  const source = path.join(root, 'source');
  makeSource(source, lock, bytes);
  const dest = path.join(root, 'out');
  const result = run(['--runtime-root', runtime, '--source', source, '--dest', dest, '--lock', alternate]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(
    readJson(path.join(dest, 'dsh-desktop', 'scripts', 'qt-artifacts.lock.json')),
    alternateLock,
    'the shipped lock must be the one that was used to fetch',
  );
});

// ---------------------------------------------------------------- real entry

test('real entry: the shipped launcher needs a compiled dsh-desktop/lib', () => {
  // This workspace only carries TypeScript sources; `lib/**/*.js` is gitignored and no
  // build output exists, so `desktop-launch.js` cannot resolve its require chain here.
  // Recorded rather than faked: the command below is the one to run against a real build.
  const compiled = path.join(REPO, 'lib', 'desktop', 'desktop-launch.js');
  if (!fs.existsSync(compiled)) {
    const inventory = fs.readdirSync(path.join(REPO, 'lib', 'desktop'));
    assert.ok(
      inventory.includes('desktop-launch.ts'),
      'expected the TypeScript source to be present, which is why no compiled entry exists',
    );
    assert.equal(
      inventory.includes('desktop-launch.js'),
      false,
      'if a build output appeared, this test should be upgraded to run the real entry',
    );
    return;
  }
  // With a compiled lib the real entry must at least answer --help.
  const result = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'desktop-launch.js'), '--help'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
});

test('cleanup', () => {
  fs.rmSync(path.dirname(SCRATCH_ROOT), { recursive: true, force: true });
  assert.equal(fs.existsSync(path.dirname(SCRATCH_ROOT)), false);
});
// A refusal may leave the destination directory itself behind (it is created before the
// copy starts), but never a partial tree that could be mistaken for a finished one.
function assertNoUsableTree(dest) {
  if (!fs.existsSync(dest)) return;
  assert.deepEqual(fs.readdirSync(dest), [], `refusal left files behind in ${dest}`);
}

// ---------------------------------------------------------------- selection (F1)

test('selection: only the compiled modules the launcher needs are shipped', () => {
  const root = scratch('selection');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  addNoise(runtime);
  const dest = path.join(root, 'out');

  const result = run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']);
  assert.equal(result.status, 0, result.stderr);

  // Every allowlisted file is present...
  for (const relative of [
    ...LIB_ROOT_FILE_NAMES.map((n) => path.join('dsh-desktop', 'lib', n)),
    ...LIB_DESKTOP_FILE_NAMES.map((n) => path.join('dsh-desktop', 'lib', 'desktop', n)),
    ...SCRIPT_FILE_NAMES.map((n) => path.join('dsh-desktop', 'scripts', n)),
  ]) {
    assert.ok(fs.existsSync(path.join(dest, relative)), `expected ${relative}`);
  }

  // ...and nothing else from those directories came along. In particular no TypeScript
  // source, no retired module and no development script.
  for (const [relative] of NOISE_FILES) {
    assert.equal(fs.existsSync(path.join(dest, relative)), false, `must not ship ${relative}`);
  }

  // No stray file of any kind under the two selected directories.
  const shippedLib = listFiles(path.join(dest, 'dsh-desktop', 'lib'));
  const shippedScripts = listFiles(path.join(dest, 'dsh-desktop', 'scripts'));
  const allowedLib = new Set([
    ...LIB_ROOT_FILE_NAMES,
    ...LIB_DESKTOP_FILE_NAMES.map((n) => path.join('desktop', n)),
  ]);
  for (const relative of shippedLib) {
    assert.ok(allowedLib.has(relative), `unexpected file in the shipped lib: ${relative}`);
  }
  const allowedScripts = new Set([...SCRIPT_FILE_NAMES, 'qt-artifacts.lock.json']);
  for (const relative of shippedScripts) {
    assert.ok(allowedScripts.has(relative), `unexpected file in the shipped scripts: ${relative}`);
  }

  const manifest = readJson(path.join(dest, 'stage-manifest.json'));
  assert.deepEqual(manifest.selected['dsh-desktop/lib/desktop'], LIB_DESKTOP_FILE_NAMES);
});

function listFiles(root, prefix = '') {
  if (!fs.existsSync(root)) return [];
  const out = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const child = prefix ? path.join(prefix, entry.name) : entry.name;
    if (entry.isDirectory()) out.push(...listFiles(path.join(root, entry.name), child));
    else out.push(child);
  }
  return out;
}

// ---------------------------------------------------------------- links (F3)

test('links: a relocatable link that stays inside the tree is preserved', () => {
  const root = scratch('link-ok');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  // Both ends of the link are selected files, so the text survives verbatim and the
  // target is present in the product.
  const target = path.join(runtime, 'dsh-desktop', 'lib', 'desktop', 'environment.js');
  fs.rmSync(target);
  fs.symlinkSync('platform.js', target);
  const dest = path.join(root, 'out');

  const result = run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']);
  assert.equal(result.status, 0, result.stderr);
  const shipped = path.join(dest, 'dsh-desktop', 'lib', 'desktop', 'environment.js');
  assert.equal(fs.lstatSync(shipped).isSymbolicLink(), true);
  assert.equal(fs.readlinkSync(shipped), 'platform.js', 'the link text must stay relative and unchanged');
  assert.equal(
    fs.readlinkSync(shipped).includes(root),
    false,
    'the link must not be pinned to the build machine',
  );
  assert.equal(fs.existsSync(path.join(shipped)), true, 'the link must resolve inside the assembled tree');
});

test('links: a chain of relative links resolves inside the assembled tree', () => {
  const root = scratch('link-chain');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  const dir = path.join(runtime, 'dsh-desktop', 'lib', 'desktop');
  // environment.js -> lite-skins.js -> file-roots.js, all selected, all present in the
  // product. None of the three is in REQUIRED_LIB, so replacing them is legal input.
  fs.rmSync(path.join(dir, 'environment.js'));
  fs.rmSync(path.join(dir, 'lite-skins.js'));
  fs.symlinkSync('lite-skins.js', path.join(dir, 'environment.js'));
  fs.symlinkSync('file-roots.js', path.join(dir, 'lite-skins.js'));
  const dest = path.join(root, 'out');

  const result = run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']);
  assert.equal(result.status, 0, result.stderr);
  const shipped = path.join(dest, 'dsh-desktop', 'lib', 'desktop', 'environment.js');
  assert.equal(fs.readlinkSync(shipped), 'lite-skins.js');
  assert.equal(fs.readFileSync(shipped, 'utf8'), '// fixture\n', 'the chain must resolve to the real file');
});

test('links: a link whose target was not selected is refused before publishing', () => {
  // The link resolves fine in the runtime and passes the source-side check; only the
  // finished tree can tell that the target was never shipped. Publishing it would put a
  // dangling link in the product.
  const root = scratch('link-unshipped');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  const dir = path.join(runtime, 'dsh-desktop', 'lib', 'desktop');
  fs.rmSync(path.join(dir, 'environment.js'));
  writeFile(path.join(dir, 'environment.js.orig'), '// not on the allowlist\n');
  fs.symlinkSync('environment.js.orig', path.join(dir, 'environment.js'));
  const dest = path.join(root, 'out');

  const result = run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /refusing to publish .*environment\.js.*not in the assembled tree/);
  assertNoUsableTree(dest);
  assert.equal(fs.existsSync(path.join(dir, 'environment.js.orig')), true, 'the source must be left alone');
});

test('links: a cycle between selected files is refused', () => {
  const root = scratch('link-cycle');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  const dir = path.join(runtime, 'dsh-desktop', 'lib', 'desktop');
  fs.rmSync(path.join(dir, 'environment.js'));
  fs.rmSync(path.join(dir, 'lite-skins.js'));
  fs.symlinkSync('lite-skins.js', path.join(dir, 'environment.js'));
  fs.symlinkSync('environment.js', path.join(dir, 'lite-skins.js'));
  const dest = path.join(root, 'out');

  const result = run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /refusing to publish .*is a link cycle/);
  assertNoUsableTree(dest);
});

test('links: an absolute link is refused and leaves no tree behind', () => {
  const root = scratch('link-abs');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  const target = path.join(runtime, 'dsh-desktop', 'lib', 'desktop', 'environment.js');
  fs.rmSync(target);
  fs.symlinkSync('/etc/hostname', target);
  const dest = path.join(root, 'out');

  const result = run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /refusing to ship .*environment\.js.*absolute target/);
  assertNoUsableTree(dest);
});

test('links: a link escaping the assembled tree is refused', () => {
  const root = scratch('link-escape');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  writeFile(path.join(root, 'secret.txt'), 'outside the runtime\n');
  const target = path.join(runtime, 'dsh-desktop', 'lib', 'desktop', 'environment.js');
  fs.rmSync(target);
  fs.symlinkSync(path.join('..', '..', '..', '..', 'secret.txt'), target);
  const dest = path.join(root, 'out');

  const result = run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /points outside the assembled tree/);
  assertNoUsableTree(dest);
});

test('links: a dangling link is refused', () => {
  const root = scratch('link-dangling');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  const target = path.join(runtime, 'dsh-desktop', 'lib', 'desktop', 'environment.js');
  fs.rmSync(target);
  fs.symlinkSync('environment.js.missing', target);
  const dest = path.join(root, 'out');

  const result = run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']);
  assert.equal(result.status, 1);
  // A link whose target is absent from the runtime and a link whose target was merely
  // not selected are the same defect in the product, so they share one report.
  assert.match(result.stderr, /refusing to publish .*environment\.js.*not in the assembled tree/);
  assertNoUsableTree(dest);
});

// ---------------------------------------------------------------- exit codes (F2)

test('an empty launcher is a refusal (exit 1), not a usage error (exit 2)', () => {
  const root = scratch('empty-launcher');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  writeFile(path.join(runtime, 'dsh-desktop', 'scripts', 'desktop-launch.js'), '');
  const dest = path.join(root, 'out');

  const result = run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^stage-linux: refused: /m);
  assert.doesNotMatch(result.stderr, /用法|Usage/);
  assertNoUsableTree(dest);
});

test('a usage error still exits 2', () => {
  const root = scratch('usage-code');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  const result = run(['--runtime-root', runtime]);
  assert.equal(result.status, 2);
});

// ---------------------------------------------------------------- drift

test('the fixture root-module list matches the script that ships it', () => {
  // The assembly script refuses a runtime missing any of these; if the two lists drift
  // the fixtures would pass while a real assembly silently rejected a good runtime.
  const source = fs.readFileSync(SCRIPT, 'utf8');
  const block = source.slice(source.indexOf('const ROOT_FILES = ['), source.indexOf('];', source.indexOf('const ROOT_FILES = [')));
  const shipped = [...block.matchAll(/'([^']+\.(?:js|json))'/g)].map((m) => m[1]).sort();
  assert.deepEqual(shipped, [...ROOT_FILE_NAMES].sort());
});

function scriptList(name) {
  const source = fs.readFileSync(SCRIPT, 'utf8');
  const marker = `const ${name} = [`;
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `the script declares ${name}`);
  const block = source.slice(start, source.indexOf('];', start));
  return [...block.matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

test('the fixture allowlists match the ones the script ships', () => {
  // Same reason as the root-module drift test: a divergence here would let the
  // fixtures prove a selection the real script no longer makes.
  assert.deepEqual(scriptList('LIB_ROOT_FILES').sort(), [...LIB_ROOT_FILE_NAMES].sort());
  assert.deepEqual(scriptList('LIB_DESKTOP_FILES').sort(), [...LIB_DESKTOP_FILE_NAMES].sort());
  assert.deepEqual(scriptList('SCRIPT_FILES').sort(), [...SCRIPT_FILE_NAMES].sort());
});

test('the selection excludes TypeScript sources and development scripts', () => {
  const shipped = [
    ...scriptList('LIB_ROOT_FILES'),
    ...scriptList('LIB_DESKTOP_FILES'),
    ...scriptList('SCRIPT_FILES'),
  ];
  for (const name of shipped) {
    assert.doesNotMatch(name, /\.ts$/, `${name} is a TypeScript source`);
  }
  for (const retired of ['log.js', 'state.js']) {
    assert.equal(scriptList('LIB_ROOT_FILES').includes(retired), false, `${retired} is a retired path`);
  }
  for (const dev of ['e2e-full.js', 'test-runner.js', 'fetch-kernel.ts', 'seed-builder-cache.ps1']) {
    assert.equal(scriptList('SCRIPT_FILES').includes(dev), false, `${dev} is a build-time script`);
  }
});

test('a runtime missing a compiled root module is refused', () => {
  const root = scratch('no-root-module');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  fs.rmSync(path.join(runtime, 'dsh-desktop', 'updater.js'));
  const result = run(['--runtime-root', runtime, '--dest', path.join(root, 'out'), '--skip-qt']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing compiled dsh-desktop modules: updater\.js/);
});

// ---------------------------------------------------------------- bundled kernel (F4)

test('a runtime without the bundled kernel is refused with an actionable message', () => {
  // The default entry resolves @deepseek-ai/dsh/lib/bin.js out of the application root.
  // Without it the tree installs cleanly and dies at first boot, so staging must refuse.
  const root = scratch('no-kernel');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  fs.rmSync(path.join(runtime, KERNEL_PACKAGE), { recursive: true, force: true });
  const dest = path.join(root, 'out');

  const result = run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /has no bundled kernel at dsh-desktop\/node_modules\/@deepseek-ai\/dsh\/lib\/bin\.js/);
  assert.match(result.stderr, /userDataDir.*cannot replace it/);
  assertNoUsableTree(dest);
});

test('a kernel whose bin.js is missing is refused, not silently shipped', () => {
  const root = scratch('kernel-no-bin');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  fs.rmSync(path.join(runtime, KERNEL_PACKAGE, 'lib', 'bin.js'));
  const dest = path.join(root, 'out');

  const result = run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /has no bundled kernel/);
  assertNoUsableTree(dest);
});

test('the kernel is copied into the assembled tree and is listed as required', () => {
  const root = scratch('kernel-present');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  const dest = path.join(root, 'out');

  const result = run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']);
  assert.equal(result.status, 0, result.stderr);
  const shipped = path.join(dest, KERNEL_PACKAGE, 'lib', 'bin.js');
  assert.equal(fs.existsSync(shipped), true, 'the bundled kernel must be in the product');
  assert.match(result.stdout, /kernel dsh-desktop\/node_modules\/@deepseek-ai\/dsh\/lib\/bin\.js/);
});

// --------------------------------------------------- whole-directory entries (F1/F3)

test('links inside a wholesale entry keep their text and resolve in the tree', () => {
  const root = scratch('entry-link-ok');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  const vendorNode = path.join(runtime, 'dsh-desktop', 'vendor', 'node');
  fs.symlinkSync('node', path.join(vendorNode, 'node-alias'));
  const dest = path.join(root, 'out');

  const result = run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']);
  assert.equal(result.status, 0, result.stderr);
  const shipped = path.join(dest, 'dsh-desktop', 'vendor', 'node', 'node-alias');
  assert.equal(fs.lstatSync(shipped).isSymbolicLink(), true);
  assert.equal(fs.readlinkSync(shipped), 'node', 'cpSync must not rewrite the link into an absolute path');
});

test('an absolute link inside a wholesale entry is refused before publishing', () => {
  // vendor/ is copied as a whole directory, so the per-file policy never sees this link;
  // only the finished-tree walk catches it.
  const root = scratch('entry-link-abs');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  const vendorNode = path.join(runtime, 'dsh-desktop', 'vendor', 'node');
  fs.rmSync(path.join(vendorNode, 'node'));
  fs.symlinkSync('/bin/sh', path.join(vendorNode, 'node'));
  const dest = path.join(root, 'out');

  const result = run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /refusing to publish .*vendor\/node\/node.*absolute target/);
  assertNoUsableTree(dest);
  assert.equal(fs.readlinkSync(path.join(vendorNode, 'node')), '/bin/sh', 'the source must be left alone');
});

// ------------------------------------------------- relocatable entry without sources

test('the tree boots after the fixture source is gone and the tree is renamed', () => {
  // The product must not depend on the runtime directory it was assembled from, in
  // either its link text or its resolved dependency graph.
  const root = scratch('relocate');
  const runtime = path.join(root, 'runtime');
  makeRuntime(runtime);
  const dest = path.join(root, 'assembled');
  assert.equal(run(['--runtime-root', runtime, '--dest', dest, '--skip-qt']).status, 0);

  fs.rmSync(runtime, { recursive: true, force: true });
  const renamed = path.join(root, 'renamed tree');
  fs.renameSync(dest, renamed);

  const elsewhere = fs.mkdtempSync(path.join(root, 'cwd-'));
  const result = spawnSync(process.execPath, [path.join(renamed, 'dsh-desktop', 'scripts', 'desktop-launch.js'), '--json'], {
    encoding: 'utf8',
    cwd: elsewhere,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout.trim()).root, renamed);
  assert.equal(fs.existsSync(path.join(renamed, KERNEL_BIN)), true, 'the kernel must travel with the tree');
});
