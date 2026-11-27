#!/usr/bin/env node
// Windows x64 NSIS payload assembly — no Tauri, no Cargo, no network.
//
// The Windows test installers (t75, t140) were built by copying a Tauri-staged tree. That
// tree carries the Tauri shell, a Node sidecar, dpx and the skin manager, none of which
// the Qt-native host uses: `desktop-launch.js` boots the bundled kernel directly and the
// Qt plugin pulls the Qt binary itself. This script assembles the smaller tree the
// Qt-native installer actually needs, from EAC's own code plus a pinned set of fixed
// inputs, so the payload can be rebuilt without `cargo fetch` or `tauri build`.
//
// Everything the tree must contain is decided by two real consumers, not by taste:
//   * `lib/desktop/runtime-paths.js` resolves the bundled Node at
//     `<appRoot>/vendor/node/node.exe` and the kernel through
//     `require.resolve('@deepseek-ai/dsh/lib/bin.js')`;
//   * the NSIS launcher stub runs `<installDir>/node/node.exe` on
//     `dsh-desktop\scripts\desktop-launch.js`, so the same node.exe is staged twice.
//
// Exit codes: 0 assembled, 1 refused/failed (no usable output left behind), 2 usage.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import {
  RefusalError,
  UsageError,
  absolute,
  auditWindowsPaths,
  commitStaging,
  copyEntry,
  copySelectedFile,
  discardStaging,
  fail,
  fileSize,
  refuse,
  requireDest,
  requireDirectory,
  sha256File,
  validateStagingLinks,
  windowsPathProblem,
  writeJsonFile,
} from './stage-native-common.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLATFORM = 'windows-x64';
const LAUNCHER = path.join('dsh-desktop', 'scripts', 'desktop-launch.js');

// Where the bundled Node goes. NODE_BUNDLED is what runtime-paths.nodeExe() returns for
// an unpackaged install (`path.resolve(appRoot(),'vendor','node','node.exe')`);
// NODE_STUB is what the NSIS launcher passes to desktop-launch.js. Both are written from
// one verified input file.
const NODE_BUNDLED = path.join('dsh-desktop', 'vendor', 'node', 'node.exe');
const NODE_STUB = path.join('node', 'node.exe');
const VC_REDIST = 'vc_redist.x64.exe';
const LICENSES_DIR = 'licenses';
const QT_CACHE = path.join('dsh-desktop', 'vendor', 'qt', PLATFORM);

// Payload owned by the Tauri shell. A Qt-native tree that contains any of these is a
// sign that a Tauri staging directory was used as the runtime root; the extra files are
// dead weight at best and a second, unmanaged copy of the host at worst.
const FOREIGN_PAYLOAD = ['sidecar', 'dpx', 'ui-skin-manager'];

// The same compiled-module closure the Linux entry ships. The entry chain
// (desktop-launch → proc/platform/runtime-paths/profile/runtime-patches/boot-server →
// package-manager, the Qt profile modules and the plugin inventory) is platform neutral;
// what differs per platform is data (node file name, Qt platform directory, extra fixed
// payload), so the lists stay identical and a test pins that equality.
const ROOT_FILES = [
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

// `dsh-desktop/vendor/node` is deliberately absent: a runtime root built on Linux holds a
// POSIX `node` there, and copying it into a Windows payload would ship a binary the stub
// cannot even execute. node.exe arrives as a fixed input instead.
const RUNTIME_ENTRIES = [
  'dsh-desktop/package.json',
  'dsh-desktop/vendor/npm',
  'dsh-desktop/vendor/pnpm',
  'dsh-desktop/assets',
];

const RUNTIME_SOURCE_DIRS = ['dsh-desktop/lib', 'dsh-desktop/scripts'];

const LIB_ROOT_FILES = ['atomic-json.js', 'bundle-identity.js', 'plugin-copy.js'];

const LIB_DESKTOP_FILES = [
  // entry chain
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
  // Qt profile + plugin inventory
  'qt-desktop.js',
  'qt-entry-probe.js',
  'plugin-inventory.js',
  'plugin-inventory-snapshot.js',
  'welcome-account.js',
  // plugin governance
  'guard-box.js',
  'companion-sync.js',
  'plugin-ops.js',
  'install-profile.js',
  'plugin-sync-registry.js',
  'lite-skins.js',
  'file-roots.js',
  // client update closure — the Windows half of it is what a Windows install runs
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

const SCRIPT_FILES = [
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

const REQUIRED_LIB = [
  'desktop-launch.js',
  'runtime-paths.js',
  'boot-server.js',
  'platform.js',
  'proc.js',
  'profile.js',
  'runtime-patches.js',
  'full-composition.js',
  'package-manager.js',
  'qt-desktop.js',
];

const REQUIRED_SCRIPTS = ['desktop-launch.js', 'fetch-qt.mjs'];

// Which compiled modules the first start cannot do without is not a matter of taste
// either. The installer stub runs `dsh-desktop/scripts/desktop-launch.js`, which requires
// the lib entry, which requires the rest; a file in that graph that is missing from the
// payload fails the very first launch with MODULE_NOT_FOUND. The graph is therefore walked
// over the runtime tree being packaged — the bytes that actually ship — instead of a
// hand-maintained list that can fall behind. (t160 F2: a payload without
// `plugin-inventory-snapshot.js` passed a list-based check and was published, while
// `desktop-launch.ts` imports it statically.)
const LAUNCH_ENTRIES = [
  path.join('dsh-desktop', 'scripts', 'desktop-launch.js'),
  path.join('dsh-desktop', 'lib', 'desktop', 'desktop-launch.js'),
];
const MODULE_SUFFIXES = ['', '.js', '.cjs', '.mjs'];
const LAUNCH_SUFFIX = '.js';

const OPTIONAL_RUNTIME_ENTRIES = ['dsh-desktop/node_modules'];

const KERNEL_BIN = path.join('dsh-desktop', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');

const USAGE = `Usage: node scripts/stage-windows-native.mjs --runtime-root DIR --inputs FILE --dest DIR [options]

Assemble a relocatable Windows x64 directory for the Qt-native NSIS installer, from an
already-built EAC runtime, a pinned set of fixed inputs and staged Qt artifacts. Nothing
is downloaded, nothing is executed, no source tree is copied and no Tauri payload is
reused.

  --runtime-root DIR   Built EAC runtime root (a checkout or build output) that already
                       contains dsh-desktop/lib, dsh-desktop/scripts, the
                       dsh-desktop/vendor/{npm,pnpm} caches and the bundled kernel at
                       dsh-desktop/node_modules/@deepseek-ai/dsh/lib/bin.js.
  --inputs FILE        Fixed-input lock (JSON): the launcher stub, node.exe, the VC++
                       redistributable and the licence texts, each pinned by size and
                       SHA-256. See "Fixed-input lock" below.
  --inputs-root DIR    Directory the lock's \`source\` paths are relative to. Defaults to
                       the directory containing --inputs.
  --source DIR         Staged Qt artifacts, laid out as <DIR>/<artifactName>/<stagedPath>
                       (see qt-artifacts.lock.json). Repeatable.
  --qt-runtime DIR     Deployed Qt runtime for the app directory (windeployqt output):
                       the Qt libraries, qt.conf, qml/ and plugins/ that sit beside
                       dsh-qt-app.exe. Must carry qt-runtime-manifest.json, which pins
                       every file by size and SHA-256 and lists every file present.
  --dest DIR           Output directory. Must not exist or must be an empty directory; an
                       existing directory is never overwritten.
  --lock FILE          Qt artifact lock. Defaults to the lock inside --runtime-root.
  --skip-qt            Do not fetch Qt artifacts (assemble the runtime alone).
  --dry-run            Validate every input and report the plan without writing anything.
  --help               Show this message.

Fixed-input lock (schemaVersion 1):

  {
    "schemaVersion": 1,
    "platform": "windows-x64",
    "entries": [
      { "role": "launcher",  "source": "EAC-Qt.exe",        "dest": "EAC-Qt.exe",        "size": N, "sha256": "..." },
      { "role": "node",      "source": "node.exe",          "dest": "node/node.exe",     "size": N, "sha256": "..." },
      { "role": "vc-redist", "source": "vc_redist.x64.exe", "dest": "vc_redist.x64.exe", "size": N, "sha256": "..." },
      { "role": "license",   "source": "licenses/Qt-LGPL-3.0-only.txt",
                             "dest": "licenses/Qt-LGPL-3.0-only.txt", "size": N, "sha256": "..." }
    ],
    "qtRuntime": ["dsh-qt-app.exe", "qt.conf", "plugins/platforms/qwindows.dll"]
  }

  role      launcher | node | vc-redist | license | extra. The first three are required
            exactly once, at least one licence text is required, "extra" is optional and
            repeatable (README, third-party notice).
  qtRuntime Optional list of paths, relative to
            dsh-desktop/vendor/qt/windows-x64/app, that must exist after fetching Qt.

Qt runtime directory (--qt-runtime):

  qt-runtime-manifest.json pins the deployment that is copied beside dsh-qt-app.exe:

  {
    "schemaVersion": 1,
    "platform": "windows-x64",
    "files": [ { "path": "Qt6Core.dll", "size": N, "sha256": "..." } ]
  }

  Every file in the directory must be listed and every listed file must match its pinned
  size and SHA-256; a symlink, a directory not walked by the manifest or an unlisted file
  is refused. The manifest carries no absolute paths and no source tree is read.

Exit codes: 0 assembled, 1 refused (nothing usable left behind), 2 usage.`;

function parseArgs(argv) {
  const opts = {
    runtimeRoot: null,
    inputs: null,
    inputsRoot: null,
    sources: [],
    qtRuntime: null,
    dest: null,
    lock: null,
    skipQt: false,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined) fail(`${flag} needs a value`);
      i += 1;
      return value;
    };
    switch (flag) {
      case '--runtime-root':
        opts.runtimeRoot = next();
        break;
      case '--inputs':
        opts.inputs = next();
        break;
      case '--inputs-root':
        opts.inputsRoot = next();
        break;
      case '--source':
        opts.sources.push(next());
        break;
      case '--qt-runtime':
        opts.qtRuntime = next();
        break;
      case '--dest':
        opts.dest = next();
        break;
      case '--lock':
        opts.lock = next();
        break;
      case '--skip-qt':
        opts.skipQt = true;
        break;
      case '--dry-run':
        opts.dryRun = true;
        break;
      case '--help':
      case '-h':
        opts.help = true;
        break;
      default:
        fail(`unknown argument ${flag}`);
    }
  }
  if (opts.help) return opts;
  if (!opts.runtimeRoot) fail('--runtime-root is required');
  if (!opts.inputs) fail('--inputs is required');
  if (!opts.dest) fail('--dest is required');
  if (!opts.skipQt && opts.sources.length === 0) {
    fail('--source is required unless --skip-qt is passed');
  }
  if (!opts.skipQt && !opts.qtRuntime) {
    fail('--qt-runtime is required unless --skip-qt is passed');
  }
  return opts;
}

// ---------------------------------------------------------------------------
// Input validation. Every check runs before anything is written.
// ---------------------------------------------------------------------------

// A Qt-native Windows payload must not carry the Tauri shell's payload. Checking the
// runtime root as well as the finished tree names the real problem (wrong source tree)
// instead of reporting dead files after the copy.
function assertNoForeignPayload(root, label) {
  const hits = [];
  for (const name of FOREIGN_PAYLOAD) {
    for (const relative of [name, path.join('dsh-desktop', name)]) {
      if (fs.existsSync(path.join(root, relative))) hits.push(relative.split(path.sep).join('/'));
    }
  }
  if (hits.length > 0) {
    refuse(
      `${label} carries payload the Qt-native tree must not ship: ${hits.join(', ')}\n` +
        '        sidecar/, dpx/ and ui-skin-manager/ belong to the Tauri shell. The Qt host\n' +
        '        starts the kernel directly and the Qt plugin pulls Qt itself, so these\n' +
        '        directories are not runtime dependencies of this payload.',
    );
  }
}

function requireRuntime(root) {
  requireDirectory('--runtime-root', root);
  assertNoForeignPayload(root, '--runtime-root');
  const missing = [];
  for (const entry of [...RUNTIME_ENTRIES, ...RUNTIME_SOURCE_DIRS]) {
    const full = path.join(root, entry);
    if (!fs.existsSync(full)) missing.push(entry);
  }
  if (missing.length > 0) {
    refuse(
      `--runtime-root is incomplete, missing: ${missing.join(', ')}\n` +
        '        Build the runtime first (npm ci in dsh-desktop, then\n' +
        '        npm run fetch-node, npm run fetch-npm, npm run fetch-pnpm).',
    );
  }
  const launcher = path.join(root, LAUNCHER);
  if (!fs.existsSync(launcher)) {
    refuse(
      `--runtime-root has no compiled launcher at ${LAUNCHER}\n` +
        '        Compile it first: npm run build (tsc) in dsh-desktop.',
    );
  }
  return { launcher, optional: OPTIONAL_RUNTIME_ENTRIES.filter((e) => fs.existsSync(path.join(root, e))) };
}

// The default entry boots the bundled kernel. Refusing here is the only place the
// failure is still actionable: after installation the launcher gets as far as
// `require.resolve` and dies with a module-not-found that says nothing about staging.
function requireKernel(runtimeRoot) {
  const bundled = path.join(runtimeRoot, KERNEL_BIN);
  if (fs.existsSync(bundled)) {
    const from = path.join(runtimeRoot, 'dsh-desktop', 'package.json');
    try {
      createRequire(from).resolve('@deepseek-ai/dsh/lib/bin.js');
    } catch (error) {
      refuse(
        `the bundled kernel at ${KERNEL_BIN} does not resolve @deepseek-ai/dsh/lib/bin.js: ${error.message}`,
      );
    }
    return bundled;
  }
  refuse(
    `--runtime-root has no bundled kernel at ${KERNEL_BIN}\n` +
      '        The default entry resolves @deepseek-ai/dsh/lib/bin.js from the application\n' +
      '        root; the user overlay (<userDataDir>/agent) cannot replace it because the\n' +
      '        updater only writes one from an install that already boots.\n' +
      '        Install the runtime dependencies first: npm ci in dsh-desktop.',
  );
}

function requireSources(sources) {
  return sources.map((source) => {
    requireDirectory('--source', source);
    return source;
  });
}

function requireLock(runtimeRoot, explicit) {
  const candidates = explicit
    ? [absolute(explicit)]
    : [path.join(runtimeRoot, 'dsh-desktop', 'scripts', 'qt-artifacts.lock.json')];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  refuse(`Qt artifact lock not found: ${candidates[0]}`);
}

// ---------------------------------------------------------------------------
// Fixed inputs.
//
// These files cannot be produced by this repository: the launcher stub is compiled by
// makensis, node.exe comes from the official Windows build, vc_redist.x64.exe from
// Microsoft and the licence texts from the Qt/Node distributions. They are therefore
// external inputs, pinned by byte size and SHA-256 in a lock so that an upgraded or
// truncated file is refused instead of shipped. Every source is a regular file inside
// --inputs-root: no symlink, no directory, no `..`.
// ---------------------------------------------------------------------------

const REQUIRED_ROLES = ['launcher', 'node', 'vc-redist'];

function requireSafeRelative(value, label) {
  if (typeof value !== 'string' || value.length === 0) refuse(`${label} must be a non-empty string`);
  const problem = windowsPathProblem(value);
  if (problem) refuse(`${label} is not a valid relative path: ${problem} (${value})`);
  return value;
}

function validateEntry(entry, index) {
  const where = `--inputs entries[${index}]`;
  if (entry === null || typeof entry !== 'object') refuse(`${where} is not an object`);
  const role = entry.role;
  if (!REQUIRED_ROLES.includes(role) && role !== 'license' && role !== 'extra') {
    refuse(`${where} has an unknown role ${JSON.stringify(role)}; expected launcher, node, vc-redist, license or extra`);
  }
  const source = requireSafeRelative(entry.source, `${where}.source`);
  const dest = requireSafeRelative(entry.dest, `${where}.dest`);
  if (!Number.isInteger(entry.size) || entry.size <= 0) {
    refuse(`${where}.size must be a positive integer`);
  }
  if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
    refuse(`${where}.sha256 must be 64 lower-case hex characters`);
  }
  if (role === 'launcher') {
    if (dest.includes('/')) refuse(`${where}.dest must be at the payload root, not in a subdirectory: ${dest}`);
    if (!/\.exe$/i.test(dest)) refuse(`${where}.dest must be an .exe: ${dest}`);
  }
  if (role === 'node') {
    if (path.posix.basename(dest) !== 'node.exe') refuse(`${where}.dest must be node.exe: ${dest}`);
    if (dest !== NODE_STUB && dest !== NODE_BUNDLED) {
      refuse(
        `${where}.dest must be ${NODE_STUB} (what the installer stub runs) or ` +
          `${NODE_BUNDLED} (what runtime-paths.nodeExe() resolves): ${dest}`,
      );
    }
  }
  if (role === 'vc-redist' && dest !== VC_REDIST) {
    refuse(`${where}.dest must be ${VC_REDIST}: ${dest}`);
  }
  if (role === 'license' && !dest.startsWith(`${LICENSES_DIR}/`)) {
    refuse(`${where}.dest must live under ${LICENSES_DIR}/: ${dest}`);
  }
  return { role, source, dest, size: entry.size, sha256: entry.sha256 };
}

function verifyFixedInputs(inputsPath, inputsRootOpt) {
  let raw;
  try {
    raw = fs.readFileSync(inputsPath, 'utf8');
  } catch (error) {
    refuse(`cannot read --inputs ${inputsPath}: ${error.message}`);
  }
  let lock;
  try {
    lock = JSON.parse(raw);
  } catch (error) {
    refuse(`--inputs is not valid JSON: ${error.message}`);
  }
  if (lock === null || typeof lock !== 'object' || Array.isArray(lock)) refuse('--inputs must be a JSON object');
  if (lock.schemaVersion !== 1) refuse(`--inputs schemaVersion must be 1, got ${JSON.stringify(lock.schemaVersion)}`);
  if (lock.platform !== PLATFORM) {
    refuse(`--inputs is for platform ${JSON.stringify(lock.platform)}, not ${PLATFORM}`);
  }
  if (!Array.isArray(lock.entries) || lock.entries.length === 0) refuse('--inputs entries must be a non-empty array');

  const entries = lock.entries.map((entry, index) => validateEntry(entry, index));

  const byDest = new Map();
  for (const entry of entries) {
    const key = entry.dest.toLowerCase();
    const previous = byDest.get(key);
    if (previous) refuse(`--inputs lists ${entry.dest} twice (as ${previous.role} and ${entry.role})`);
    byDest.set(key, entry);
  }
  for (const role of REQUIRED_ROLES) {
    const count = entries.filter((entry) => entry.role === role).length;
    if (count !== 1) refuse(`--inputs must list exactly one ${role} entry, found ${count}`);
  }
  if (!entries.some((entry) => entry.role === 'license')) refuse(`--inputs must list at least one license entry`);

  let qtRuntime = [];
  if (lock.qtRuntime !== undefined) {
    if (!Array.isArray(lock.qtRuntime)) refuse('--inputs qtRuntime must be an array');
    qtRuntime = lock.qtRuntime.map((value, index) => requireSafeRelative(value, `--inputs qtRuntime[${index}]`));
  }

  const inputsRoot = inputsRootOpt ? absolute(inputsRootOpt) : path.dirname(inputsPath);
  requireDirectory('--inputs-root', inputsRoot);

  for (const entry of entries) {
    const full = path.join(inputsRoot, entry.source);
    let stat;
    try {
      stat = fs.lstatSync(full);
    } catch (error) {
      refuse(`fixed input ${entry.role} is missing: ${entry.source} (looked in ${inputsRoot})`);
    }
    if (stat.isSymbolicLink()) refuse(`fixed input ${entry.role} is a symlink, refusing: ${entry.source}`);
    if (!stat.isFile()) refuse(`fixed input ${entry.role} is not a regular file: ${entry.source}`);
    if (stat.size !== entry.size) {
      refuse(
        `fixed input ${entry.role} has size ${stat.size}, expected ${entry.size}: ${entry.source}\n` +
          '        The pinned size and the file on disk disagree; regenerate --inputs from the',
          '        file you actually intend to ship.',
      );
    }
    const digest = sha256File(full);
    if (digest !== entry.sha256) {
      refuse(
        `fixed input ${entry.role} has sha256 ${digest}, expected ${entry.sha256}: ${entry.source}\n` +
          '        Refusing to ship an input that is not the pinned one; regenerate --inputs.',
      );
    }
    entry.path = full;
  }

  const launcher = entries.find((entry) => entry.role === 'launcher');
  const node = entries.find((entry) => entry.role === 'node');
  const vcRedist = entries.find((entry) => entry.role === 'vc-redist');
  return {
    path: inputsPath,
    root: inputsRoot,
    entries,
    qtRuntime,
    launcher: launcher.dest,
    node: node.source,
    vcRedist: vcRedist.dest,
  };
}

function stageFixedInputs(fixed, staging, log) {
  for (const entry of fixed.entries) {
    const to = path.join(staging, entry.dest);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(entry.path, to);
    log(`fixed ${entry.role} ${entry.source} -> ${entry.dest}`);
  }
  // The installer stub runs node.exe from the payload root, while runtime-paths.nodeExe()
  // resolves it under dsh-desktop/vendor/node. Ship the one verified file to both places
  // rather than trusting either consumer to find the other copy.
  const nodeFrom = path.join(staging, NODE_STUB);
  const nodeTo = path.join(staging, NODE_BUNDLED);
  fs.mkdirSync(path.dirname(nodeTo), { recursive: true });
  fs.copyFileSync(nodeFrom, nodeTo);
  log(`fixed node ${NODE_STUB} -> ${NODE_BUNDLED}`);
}

function requireDestFile(staging, relative, what) {
  const full = path.join(staging, relative);
  let stat;
  try {
    stat = fs.lstatSync(full);
  } catch (error) {
    return `${what} missing at ${relative.split(path.sep).join('/')}`;
  }
  if (!stat.isFile() || stat.size === 0) return `${what} at ${relative.split(path.sep).join('/')} is empty or not a file`;
  return null;
}

// ---------------------------------------------------------------------------
// Startup closure: what the first launch really needs, read off the runtime tree.
// ---------------------------------------------------------------------------

function posixRelative(from, to) {
  return path.relative(from, to).split(path.sep).join('/');
}

// Literal relative specifiers only. A computed require (`require('./' + name)`) cannot be
// seen without executing the module, so it is out of scope for this walk and is called out
// in the record instead of being guessed at.
function relativeSpecifiers(source) {
  const specifiers = new Set();
  const patterns = [
    /require\(\s*["'](\.{1,2}\/[^"']*)["']\s*\)/g,
    /from\s+["'](\.{1,2}\/[^"']*)["']/g,
    /import\(\s*["'](\.{1,2}\/[^"']*)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(source)) !== null) specifiers.add(match[1]);
  }
  return [...specifiers].sort();
}

// Resolve the way Node would for a compiled commonjs tree, without running anything.
function resolveSpecifier(runtimeRoot, fromRelative, specifier) {
  const base = path.resolve(path.dirname(path.join(runtimeRoot, fromRelative)), specifier);
  const candidates = [...MODULE_SUFFIXES.map((suffix) => base + suffix), path.join(base, 'index.js')];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return { missing: `${base}${LAUNCH_SUFFIX}` };
}

// Is this runtime-relative path a file the allowlist above already ships?
function shippedByAllowlist(relative) {
  const prefix = 'dsh-desktop/';
  if (!relative.startsWith(prefix)) return false;
  const tail = relative.slice(prefix.length);
  if (!tail.includes('/')) return ROOT_FILES.includes(tail);
  const directories = [
    ['lib/desktop/', LIB_DESKTOP_FILES],
    ['lib/', LIB_ROOT_FILES],
    ['scripts/', SCRIPT_FILES],
  ];
  for (const [directory, files] of directories) {
    if (tail.startsWith(directory)) return files.includes(tail.slice(directory.length));
  }
  return false;
}

// One line per file, naming every module that asked for it — a file required by three
// modules must not be reported three times.
function noteRequirer(collected, file, requirer) {
  if (!collected.has(file)) collected.set(file, new Set());
  collected.get(file).add(requirer);
}

function describeRequirements(collected) {
  return [...collected.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([file, requisitors]) => `${file} (required by ${[...requisitors].sort().join(', ')})`)
    .join('; ');
}

// Walk the entries over the runtime tree. Returns the modules that must be present; a
// specifier that resolves to nothing, or to a file the allowlist does not ship, is a
// refusal rather than a warning — both mean the payload cannot start.
function startupClosure(runtimeRoot, log) {
  const present = LAUNCH_ENTRIES.filter((entry) => fs.existsSync(path.join(runtimeRoot, entry)));
  if (present.length === 0) {
    refuse(
      '--runtime-root has no launcher entry: expected at least one of ' +
        `${LAUNCH_ENTRIES.map((entry) => posixRelative(runtimeRoot, path.join(runtimeRoot, entry))).join(' or ')}\n` +
        '        Compile the runtime first: npm run build (tsc) in dsh-desktop.',
    );
  }
  const visited = new Set();
  const missing = new Map();
  const unshipped = new Map();
  const queue = [...present];
  while (queue.length > 0) {
    const current = posixRelative(runtimeRoot, path.join(runtimeRoot, queue.shift()));
    if (visited.has(current)) continue;
    visited.add(current);
    const source = fs.readFileSync(path.join(runtimeRoot, current), 'utf8');
    for (const specifier of relativeSpecifiers(source)) {
      const resolved = resolveSpecifier(runtimeRoot, current, specifier);
      if (typeof resolved !== 'string') {
        noteRequirer(missing, posixRelative(runtimeRoot, resolved.missing), current);
        continue;
      }
      const relative = posixRelative(runtimeRoot, resolved);
      if (!shippedByAllowlist(relative)) {
        noteRequirer(unshipped, relative, current);
        continue;
      }
      if (!visited.has(relative)) queue.push(relative);
    }
  }
  if (missing.size > 0) {
    refuse(
      `--runtime-root is missing required compiled modules: ${describeRequirements(missing)}\n` +
        '        Compile the runtime first: npm run build (tsc) in dsh-desktop.',
    );
  }
  if (unshipped.size > 0) {
    refuse(
      `the launcher requires modules the allowlist does not ship: ${describeRequirements(unshipped)}\n` +
        '        Add them to ROOT_FILES, LIB_ROOT_FILES, LIB_DESKTOP_FILES or SCRIPT_FILES.',
    );
  }
  const members = [...visited].sort();
  log(`startup closure: ${members.length} modules reachable from ${present.length} entry(ies)`);
  return members;
}

// ---------------------------------------------------------------------------
// Runtime copy: the same allowlist discipline as the Linux entry, minus
// dsh-desktop/vendor/node (see RUNTIME_ENTRIES).
// ---------------------------------------------------------------------------

function copyRuntime(runtimeRoot, optional, staging, log) {
  const missingRoot = ROOT_FILES.filter((f) => !fs.existsSync(path.join(runtimeRoot, 'dsh-desktop', f)));
  if (missingRoot.length > 0) {
    refuse(
      `--runtime-root is missing compiled dsh-desktop modules: ${missingRoot.join(', ')}\n` +
        '        Compile the runtime first: npm run build (tsc) in dsh-desktop.',
    );
  }
  for (const entry of RUNTIME_ENTRIES) {
    copyEntry(runtimeRoot, entry, staging);
    log(`runtime ${entry}`);
  }

  // Every module the launcher reaches at load time has to be in the payload, whether or
  // not a hand-written list happened to name it (t160 F2).
  const startup = startupClosure(runtimeRoot, log);
  const requiredIn = (directory) =>
    startup.filter((member) => member.startsWith(`${directory}/`)).map((member) => member.slice(directory.length + 1));
  const union = (listed, walked) => [...new Set([...listed, ...walked])].sort();
  const requiredLibRoot = requiredIn('dsh-desktop/lib').filter((file) => LIB_ROOT_FILES.includes(file));
  const requiredLibDesktop = requiredIn('dsh-desktop/lib/desktop').filter((file) => LIB_DESKTOP_FILES.includes(file));
  const requiredScripts = requiredIn('dsh-desktop/scripts').filter((file) => SCRIPT_FILES.includes(file));

  const selection = [
    ['dsh-desktop/lib', LIB_ROOT_FILES, requiredLibRoot],
    [
      'dsh-desktop/lib/desktop',
      LIB_DESKTOP_FILES,
      union(
        REQUIRED_LIB.filter((f) => LIB_DESKTOP_FILES.includes(f)),
        requiredLibDesktop,
      ),
    ],
    ['dsh-desktop/scripts', SCRIPT_FILES, union(REQUIRED_SCRIPTS, requiredScripts)],
  ];
  const missingRequired = [];
  for (const [directory, files, required] of selection) {
    let copied = 0;
    const optional = [];
    for (const file of files) {
      const relative = path.join(directory, file);
      if (copySelectedFile(runtimeRoot, relative, staging)) copied += 1;
      else if (required.includes(file)) missingRequired.push(relative);
      else optional.push(file);
    }
    const needed = files.filter((file) => required.includes(file)).length;
    log(`runtime ${directory}: ${copied}/${files.length} selected files (${needed} required at startup)`);
    if (optional.length > 0) log(`runtime ${directory}: optional and absent: ${optional.join(', ')}`);
  }
  if (missingRequired.length > 0) {
    refuse(
      `--runtime-root is missing required compiled modules: ${missingRequired.join(', ')}\n` +
        '        Compile the runtime first: npm run build (tsc) in dsh-desktop.',
    );
  }

  for (const file of ROOT_FILES) {
    const relative = path.join('dsh-desktop', file);
    fs.mkdirSync(path.dirname(path.join(staging, relative)), { recursive: true });
    fs.copyFileSync(path.join(runtimeRoot, relative), path.join(staging, relative));
    log(`runtime ${relative}`);
  }
  for (const entry of optional) {
    copyEntry(runtimeRoot, entry, staging);
    log(`runtime ${entry} (optional)`);
  }
}

function assertLauncherReachable(staging) {
  const launcher = path.join(staging, LAUNCHER);
  const stat = fs.statSync(launcher);
  if (!stat.isFile() || stat.size === 0) {
    refuse(`launcher at ${LAUNCHER} is empty or not a regular file`);
  }
}

// The lock that ships must be the lock that was used. A runtime can carry an older lock
// than the one passed via --lock; shipping the runtime's copy would make the installed
// tree diagnose its own freshly fetched artifacts as corrupt.
function copyQtScripts(runtimeRoot, staging, lock, log) {
  const scriptsRoot = path.join(runtimeRoot, 'dsh-desktop', 'scripts');
  const from = path.join(scriptsRoot, 'fetch-qt.mjs');
  if (!fs.existsSync(from)) refuse('runtime is missing dsh-desktop/scripts/fetch-qt.mjs');
  const scriptsDest = path.join(staging, 'dsh-desktop', 'scripts');
  fs.mkdirSync(scriptsDest, { recursive: true });
  fs.copyFileSync(from, path.join(scriptsDest, 'fetch-qt.mjs'));
  log('qt script fetch-qt.mjs');
  fs.copyFileSync(lock, path.join(scriptsDest, 'qt-artifacts.lock.json'));
  log(`qt lock ${path.basename(lock)} -> dsh-desktop/scripts/qt-artifacts.lock.json`);
}

function fetchQt(staging, sources, lock, log) {
  const fetcher = path.join(staging, 'dsh-desktop', 'scripts', 'fetch-qt.mjs');
  const cache = path.join(staging, 'dsh-desktop', 'vendor', 'qt');
  const args = [fetcher, '--lock', lock, '--cache', cache, '--platform', PLATFORM];
  for (const source of sources) args.push('--source', source);
  log(`fetch-qt ${args.slice(1).join(' ')}`);
  const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  if (output) log(output.split('\n').map((line) => `  ${line}`).join('\n'));
  if (result.status !== 0) {
    refuse(`fetch-qt failed with exit ${result.status}; no Qt artifacts were staged`);
  }
  return cache;
}

// ---------------------------------------------------------------------------
// Qt tree shape.
//
// fetch-qt verifies every artifact against the lock, so the bytes are already trusted.
// What it cannot know is whether the *layout* is the one the host reads: the app
// directory must contain the executable, its Qt runtime and the platform plugin
// (qt.conf points the plugin search at this directory), the addon must be the single
// .node under the addon kind, and the plugin must be a single tarball.
// ---------------------------------------------------------------------------

function listFilesUnder(root, prefix = '') {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(path.join(root, prefix), { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return out;
    throw error;
  }
  for (const entry of entries) {
    const relative = prefix ? path.join(prefix, entry.name) : entry.name;
    if (entry.isDirectory()) out.push(...listFilesUnder(root, relative));
    else out.push(relative);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Qt runtime deployment.
//
// The Qt lock pins the application executable, the addon and the plugin tarball. It does
// not pin what the executable loads: the Qt libraries, qt.conf, qml modules and the
// platform plugin, which come out of windeployqt at build time. Those are a separate
// input — a directory whose own manifest pins every file, in the same spirit as the Qt
// lock. Both directions are enforced: every listed file must match, and every file
// present must be listed, so a stray DLL cannot ride along unnoticed.
// ---------------------------------------------------------------------------

const QT_RUNTIME_MANIFEST = 'qt-runtime-manifest.json';

function readQtRuntimeManifest(dir) {
  const manifestPath = path.join(dir, QT_RUNTIME_MANIFEST);
  let raw;
  try {
    raw = fs.readFileSync(manifestPath, 'utf8');
  } catch (error) {
    refuse(`--qt-runtime has no ${QT_RUNTIME_MANIFEST}: ${dir}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(raw);
  } catch (error) {
    refuse(`--qt-runtime ${QT_RUNTIME_MANIFEST} is not valid JSON: ${error.message}`);
  }
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    refuse(`--qt-runtime ${QT_RUNTIME_MANIFEST} must be a JSON object`);
  }
  if (manifest.schemaVersion !== 1) {
    refuse(`--qt-runtime ${QT_RUNTIME_MANIFEST} schemaVersion must be 1`);
  }
  if (manifest.platform !== PLATFORM) {
    refuse(`--qt-runtime is for ${JSON.stringify(manifest.platform)}, not ${PLATFORM}`);
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    refuse(`--qt-runtime ${QT_RUNTIME_MANIFEST} lists no files`);
  }
  const files = manifest.files.map((entry, index) => {
    const where = `--qt-runtime files[${index}]`;
    if (entry === null || typeof entry !== 'object') refuse(`${where} is not an object`);
    const relative = requireSafeRelative(entry.path, `${where}.path`);
    if (relative === QT_RUNTIME_MANIFEST) refuse(`${where}.path must not be the manifest itself`);
    if (!Number.isInteger(entry.size) || entry.size <= 0) refuse(`${where}.size must be a positive integer`);
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
      refuse(`${where}.sha256 must be 64 lower-case hex characters`);
    }
    return { path: relative, size: entry.size, sha256: entry.sha256 };
  });
  const seen = new Set();
  for (const file of files) {
    if (seen.has(file.path)) refuse(`--qt-runtime lists ${file.path} twice`);
    seen.add(file.path);
  }
  return files;
}

function verifyQtRuntime(dir) {
  requireDirectory('--qt-runtime', dir);
  const files = readQtRuntimeManifest(dir);
  const listed = new Map(files.map((file) => [file.path.split('/').join(path.sep), file]));

  // Walk what is actually there and compare both ways.
  const present = [];
  const walk = (prefix) => {
    for (const entry of fs.readdirSync(path.join(dir, prefix), { withFileTypes: true })) {
      const relative = prefix ? path.join(prefix, entry.name) : entry.name;
      if (entry.isSymbolicLink()) {
        refuse(`--qt-runtime contains a symlink, refusing: ${relative.split(path.sep).join('/')}`);
      }
      if (entry.isDirectory()) walk(relative);
      else present.push(relative);
    }
  };
  walk('');

  const unlisted = present.filter((relative) => {
    if (!prefixIsManifest(relative)) return !listed.has(relative);
    return false;
  });
  if (unlisted.length > 0) {
    refuse(
      `--qt-runtime contains files the manifest does not list: ` +
        unlisted.map((relative) => relative.split(path.sep).join('/')).join(', '),
    );
  }
  for (const [relative, file] of listed) {
    const full = path.join(dir, relative);
    let stat;
    try {
      stat = fs.lstatSync(full);
    } catch (error) {
      refuse(`--qt-runtime is missing ${file.path}`);
    }
    if (stat.isSymbolicLink()) refuse(`--qt-runtime entry ${file.path} is a symlink, refusing`);
    if (!stat.isFile()) refuse(`--qt-runtime entry ${file.path} is not a regular file`);
    if (stat.size !== file.size) {
      refuse(`--qt-runtime entry ${file.path} has size ${stat.size}, expected ${file.size}`);
    }
    const digest = sha256File(full);
    if (digest !== file.sha256) {
      refuse(`--qt-runtime entry ${file.path} has sha256 ${digest}, expected ${file.sha256}`);
    }
  }
  return { dir, files };
}

function prefixIsManifest(relative) {
  return relative.split(path.sep).pop() === QT_RUNTIME_MANIFEST;
}

function stageQtRuntime(qtRuntime, appDir, log) {
  const copied = [];
  for (const file of qtRuntime.files) {
    const from = path.join(qtRuntime.dir, file.path.split('/').join(path.sep));
    const to = path.join(appDir, file.path.split('/').join(path.sep));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    copied.push(path.relative(appDir, to).split(path.sep).join('/'));
  }
  fs.copyFileSync(path.join(qtRuntime.dir, QT_RUNTIME_MANIFEST), path.join(appDir, QT_RUNTIME_MANIFEST));
  log(`qt runtime ${copied.length} files staged beside the app executable`);
  return copied;
}

function checkQtTree(staging, qtRuntime, log) {
  const problems = [];
  const platformDir = path.join(staging, QT_CACHE);
  if (!fs.existsSync(platformDir)) {
    refuse(`Qt cache ${QT_CACHE} was not staged`);
  }
  // Only the target platform may ship: a cache holding linux-x64 as well would be dead
  // weight, and a *only*-linux cache is the failure this catches.
  const platforms = fs
    .readdirSync(path.join(staging, 'dsh-desktop', 'vendor', 'qt'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const wrong = platforms.filter((name) => name !== PLATFORM);
  if (wrong.length > 0) problems.push(`Qt cache holds foreign platforms: ${wrong.join(', ')}`);

  const appDir = path.join(platformDir, 'app');
  const appFiles = listFilesUnder(appDir);
  if (appFiles.length === 0) problems.push(`Qt app directory ${QT_CACHE}/app is empty`);
  const exes = appFiles.filter((file) => path.extname(file).toLowerCase() === '.exe');
  if (exes.length !== 1) problems.push(`Qt app must hold exactly one .exe, found ${exes.length}`);
  const appDlls = appFiles.filter((file) => path.extname(file).toLowerCase() === '.dll');
  if (appDlls.length === 0) problems.push('Qt app holds no .dll — the Qt runtime was not staged');
  if (!appDlls.some((file) => /^Qt6[A-Za-z]+\.dll$/i.test(path.basename(file)))) {
    problems.push('Qt app holds no Qt6*.dll');
  }
  if (!appFiles.includes('qt.conf')) problems.push('Qt app has no qt.conf');
  const platformPlugin = path.join('plugins', 'platforms', 'qwindows.dll');
  if (!appFiles.includes(platformPlugin)) problems.push(`Qt app has no ${platformPlugin.split(path.sep).join('/')}`);
  if (!appFiles.some((file) => file.startsWith(`qml${path.sep}`))) problems.push('Qt app ships no qml/ files');

  const addonFiles = listFilesUnder(path.join(platformDir, 'addon')).filter((file) => file.endsWith('.node'));
  if (addonFiles.length !== 1) problems.push(`Qt addon must hold exactly one .node, found ${addonFiles.length}`);
  const pluginFiles = listFilesUnder(path.join(platformDir, 'plugin')).filter((file) => file.endsWith('.tgz'));
  if (pluginFiles.length !== 1) problems.push(`Qt plugin must hold exactly one .tgz, found ${pluginFiles.length}`);

  for (const relative of qtRuntime) {
    if (!appFiles.includes(relative.split('/').join(path.sep))) {
      problems.push(`qtRuntime path missing from the Qt app directory: ${relative}`);
    }
  }

  if (problems.length > 0) refuse(`staged Qt tree is not usable: ${problems.join('; ')}`);
  log(
    `qt ${PLATFORM}: app ${appFiles.length} files (${exes.length} exe, ${appDlls.length} dll), ` +
      `addon ${addonFiles[0]}, plugin ${pluginFiles[0]}`,
  );
  return { app: appFiles, addon: addonFiles[0], plugin: pluginFiles[0] };
}

function writeManifest(staging, runtimeRoot, lock, fixed, qt, log) {
  const manifest = {
    schemaVersion: 1,
    kind: 'windows-native-stage',
    generatedAt: new Date().toISOString(),
    platform: PLATFORM,
    runtimeRoot,
    lock,
    launcher: LAUNCHER,
    entry: 'node dsh-desktop/scripts/desktop-launch.js',
    installerStub: fixed.launcher,
    bundledNode: NODE_BUNDLED,
    stubNode: NODE_STUB,
    vcRedist: fixed.vcRedist,
    fixedInputs: fixed.entries.map((entry) => ({
      role: entry.role,
      source: entry.source,
      dest: entry.dest,
      size: entry.size,
      sha256: entry.sha256,
    })),
    qt: qt
      ? {
          platform: PLATFORM,
          cache: QT_CACHE.split(path.sep).join('/'),
          app: qt.app,
          addon: qt.addon,
          plugin: qt.plugin,
        }
      : null,
    entries: RUNTIME_ENTRIES,
    selected: {
      'dsh-desktop/lib': LIB_ROOT_FILES,
      'dsh-desktop/lib/desktop': LIB_DESKTOP_FILES,
      'dsh-desktop/scripts': SCRIPT_FILES,
      'dsh-desktop': ROOT_FILES,
    },
  };
  writeJsonFile(path.join(staging, 'stage-manifest.json'), manifest);
  log('manifest stage-manifest.json');
}

// ---------------------------------------------------------------------------
// Self-check of the finished tree.
// ---------------------------------------------------------------------------

function selfCheck(staging, fixed, expectQt) {
  const problems = [
    requireDestFile(staging, fixed.launcher, 'installer stub'),
    requireDestFile(staging, NODE_STUB, 'node.exe for the installer stub'),
    requireDestFile(staging, NODE_BUNDLED, 'bundled node.exe'),
    requireDestFile(staging, fixed.vcRedist, 'VC++ redistributable'),
    requireDestFile(staging, LAUNCHER, 'launcher'),
    requireDestFile(staging, 'dsh-desktop/updater.js', 'updater'),
    requireDestFile(staging, 'dsh-desktop/lib/desktop/runtime-paths.js', 'runtime-paths'),
    requireDestFile(staging, 'dsh-desktop/scripts/qt-artifacts.lock.json', 'Qt lock'),
    requireDestFile(staging, 'dsh-desktop/scripts/fetch-qt.mjs', 'Qt fetcher'),
    requireDestFile(staging, 'dsh-desktop/vendor/npm/bin/npm-cli.js', 'npm cli'),
    requireDestFile(staging, 'dsh-desktop/vendor/pnpm/bin/pnpm.cjs', 'pnpm cli'),
    // The default entry resolves this out of the application root; without it the tree
    // installs cleanly and then fails at first boot, which is the worst place to learn.
    requireDestFile(staging, KERNEL_BIN, 'bundled kernel'),
  ].filter(Boolean);

  // A POSIX node in a Windows payload is the signature of a Linux runtime root reused by
  // mistake: the installer stub would launch a file Windows cannot execute.
  if (fs.existsSync(path.join(staging, 'dsh-desktop', 'vendor', 'node', 'node'))) {
    problems.push('dsh-desktop/vendor/node/node is a POSIX binary; this payload must ship node.exe');
  }
  if (!fixed.entries.some((entry) => entry.role === 'license')) problems.push('no licence text was staged');
  if (expectQt && !fs.existsSync(path.join(staging, QT_CACHE))) problems.push(`missing Qt cache ${PLATFORM}`);

  if (problems.length > 0) refuse(`assembled tree failed self-check: ${problems.join('; ')}`);
  return problems;
}

// ---------------------------------------------------------------------------

function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const log = (line) => process.stdout.write(`[stage-windows] ${line}\n`);

  const runtimeRoot = absolute(opts.runtimeRoot);
  const sources = opts.skipQt ? [] : requireSources(opts.sources);
  const dest = requireDest(opts.dest);
  const runtime = requireRuntime(runtimeRoot);
  const kernel = requireKernel(runtimeRoot);
  const lock = requireLock(runtimeRoot, opts.lock);
  const fixed = verifyFixedInputs(absolute(opts.inputs), opts.inputsRoot);
  const qtRuntime = opts.skipQt ? null : verifyQtRuntime(absolute(opts.qtRuntime));
  log(`runtime root ${runtimeRoot}`);
  log(`destination ${dest}`);
  log(`lock ${lock}`);
  log(`kernel ${path.relative(runtimeRoot, kernel)}`);
  log(`fixed inputs ${fixed.entries.length} verified against ${fixed.path}`);
  log(`installer stub ${fixed.launcher}, node ${NODE_BUNDLED}, vc redist ${fixed.vcRedist}`);
  if (qtRuntime) log(`qt runtime ${qtRuntime.files.length} files from ${qtRuntime.dir}`);

  if (opts.dryRun) {
    log('dry run: inputs valid, nothing written');
    return 0;
  }

  fs.mkdirSync(dest, { recursive: true });
  const staging = path.join(dest, '.staging');
  let committed = false;
  try {
    copyRuntime(runtimeRoot, runtime.optional, staging, log);
    copyQtScripts(runtimeRoot, staging, lock, log);
    assertLauncherReachable(staging);
    stageFixedInputs(fixed, staging, log);
    assertNoForeignPayload(staging, 'assembled tree');
    let qt = null;
    if (!opts.skipQt) {
      fetchQt(staging, sources, lock, log);
      // The deployment goes beside the executable fetch-qt just wrote, then the combined
      // directory is checked: fetch-qt and the runtime manifest prove the bytes, this
      // proves the layout is the one the Qt host actually reads.
      stageQtRuntime(qtRuntime, path.join(staging, QT_CACHE, 'app'), log);
      qt = checkQtTree(staging, fixed.qtRuntime, log);
    }
    writeManifest(staging, runtimeRoot, lock, fixed, qt, log);
    selfCheck(staging, fixed, !opts.skipQt);
    // Windows path rules are checked on the finished tree: this is where a name the build
    // machine accepted becomes a name the target machine cannot create.
    auditWindowsPaths(staging, log);
    // Every link is judged against the finished tree, not against the runtime it came
    // from: this is the only point where "the target was actually shipped" is knowable.
    validateStagingLinks(staging, log);
    commitStaging(dest, staging);
    committed = true;
    log(`assembled ${dest}`);
    return 0;
  } finally {
    if (!committed) discardStaging(dest, staging);
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  if (error instanceof UsageError) {
    process.stderr.write(`stage-windows: error: ${error.message}\n${USAGE}\n`);
    process.exitCode = 2;
  } else {
    const prefix = error instanceof RefusalError ? 'stage-windows: refused: ' : 'stage-windows: failed: ';
    process.stderr.write(`${prefix}${error.message}\n`);
    process.exitCode = 1;
  }
}
