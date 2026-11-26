#!/usr/bin/env node
// Linux x64 native directory assembly — no Tauri, no Rust, no network.
//
// The Tauri shell is not the only way to ship this app on Linux: `stage-resources.mjs`
// assembles Tauri's resource tree, while `desktop-launch.js` boots the Node host straight
// out of a plain directory. The Windows portable/NSIS payloads have always been built that
// second way. This script provides the same entry for Linux x64, from EAC's own code only.
//
// It never copies a source tree and never builds anything. Every input is either
//   * an explicitly named runtime directory (already-built EAC artifacts), or
//   * a staged Qt artifact directory consumed by `fetch-qt.mjs`.
//
// Exit codes: 0 assembled, 1 refused/failed (no usable output left behind), 2 usage.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLATFORM = 'linux-x64';
const LAUNCHER = path.join('dsh-desktop', 'scripts', 'desktop-launch.js');

// Compiled root modules of dsh-desktop. `runtime-paths.js` requires `../../updater`
// at load time, so a tree without these fails before it can print --help. The list is
// the same one tauri-shell/stage-resources.mjs ships (ROOT_FILES); it is repeated here
// rather than imported because that module also asserts a dpx checkout this path must
// not depend on.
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

// Files the assembled tree needs from the runtime directory, in copy order.
// Directories are copied recursively; each entry is relative to the runtime root.
const RUNTIME_ENTRIES = [
  'dsh-desktop/lib',
  'dsh-desktop/scripts',
  'dsh-desktop/package.json',
  'dsh-desktop/vendor/node',
  'dsh-desktop/vendor/npm',
  'dsh-desktop/vendor/pnpm',
  'dsh-desktop/assets',
];

// Present only when the runtime was built for a packaged deployment.
const OPTIONAL_RUNTIME_ENTRIES = ['dsh-desktop/node_modules'];

// The Qt lock and its fetcher must travel with the tree: without them the first
// installed launch fails as `lock-missing` and exits 3 with no remedy in the tree.
const QT_SCRIPTS = ['qt-artifacts.lock.json', 'fetch-qt.mjs'];

const USAGE = `Usage: node scripts/stage-linux-native.mjs --runtime-root DIR --source DIR --dest DIR [options]

Assemble a relocatable Linux x64 directory from an already-built EAC runtime and
staged Qt artifacts. Nothing is downloaded, nothing is executed, no source tree is
copied.

  --runtime-root DIR   Built EAC runtime root, i.e. a checkout or build output that
                       already contains dsh-desktop/lib, dsh-desktop/scripts and the
                       dsh-desktop/vendor/{node,npm,pnpm} caches.
  --source DIR         Staged Qt artifacts, laid out as
                       <DIR>/<artifactName>/<stagedPath> (see qt-artifacts.lock.json).
                       Repeatable.
  --dest DIR           Output directory. Must not exist or must be an empty directory;
                       an existing directory is never overwritten.
  --lock FILE          Qt artifact lock. Defaults to the lock inside --runtime-root.
  --skip-qt            Do not fetch Qt artifacts (assemble the runtime alone).
  --dry-run            Validate inputs and report the plan without writing anything.
  --help               Show this message.

Exit codes: 0 assembled, 1 refused (nothing usable left behind), 2 usage.`;

// Usage errors are about how the script was called (exit 2). Refusals are about the
// inputs themselves — an incomplete runtime, an occupied destination (exit 1), which is
// what a wrapper script needs to tell apart.
function fail(message) {
  throw new UsageError(message);
}

function refuse(message) {
  throw new RefusalError(message);
}

class UsageError extends Error {}

class RefusalError extends Error {}

function parseArgs(argv) {
  const opts = {
    runtimeRoot: null,
    sources: [],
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
      case '--source':
        opts.sources.push(next());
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
  if (!opts.dest) fail('--dest is required');
  if (!opts.skipQt && opts.sources.length === 0) {
    fail('--source is required unless --skip-qt is passed');
  }
  return opts;
}

function absolute(p) {
  return path.resolve(process.cwd(), p);
}

// ---------------------------------------------------------------------------
// Input validation. Every check runs before anything is written.
// ---------------------------------------------------------------------------

function requireDirectory(label, dir) {
  let stat;
  try {
    stat = fs.lstatSync(dir);
  } catch (error) {
    refuse(`${label} does not exist: ${dir}`);
  }
  if (stat.isSymbolicLink()) refuse(`${label} is a symlink, refusing: ${dir}`);
  if (!stat.isDirectory()) refuse(`${label} is not a directory: ${dir}`);
}

function requireRuntime(root) {
  requireDirectory('--runtime-root', root);
  const missing = [];
  for (const entry of RUNTIME_ENTRIES) {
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

function requireSources(sources) {
  return sources.map((source) => {
    requireDirectory('--source', source);
    return source;
  });
}

function requireDest(dest) {
  const resolved = absolute(dest);
  let stat = null;
  try {
    stat = fs.lstatSync(resolved);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (stat === null) return resolved;
  if (stat.isSymbolicLink()) refuse(`--dest is a symlink, refusing: ${resolved}`);
  if (!stat.isDirectory()) refuse(`--dest exists and is not a directory: ${resolved}`);
  const entries = fs.readdirSync(resolved);
  if (entries.length > 0) {
    refuse(`--dest already exists and is not empty, refusing to overwrite: ${resolved}`);
  }
  return resolved;
}

function requireLock(runtimeRoot, explicit) {
  const candidates = explicit ? [absolute(explicit)] : [path.join(runtimeRoot, 'dsh-desktop', 'scripts', 'qt-artifacts.lock.json')];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  refuse(`Qt artifact lock not found: ${candidates[0]}`);
}

// ---------------------------------------------------------------------------
// Copy helpers. All writes go under `staging`, which is renamed into place only
// after every step succeeded, so a failed run never leaves a usable-looking tree.
// ---------------------------------------------------------------------------

function copyEntry(sourceRoot, relative, destRoot) {
  const from = path.join(sourceRoot, relative);
  const to = path.join(destRoot, relative);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, {
    recursive: true,
    dereference: false,
    preserveTimestamps: true,
    filter: (src) => path.basename(src) !== '.git',
  });
}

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

function writeLauncher(staging, log) {
  const launcher = path.join(staging, LAUNCHER);
  if (!fs.existsSync(launcher)) refuse(`assembled tree has no launcher at ${LAUNCHER}`);
  fs.chmodSync(launcher, 0o755);
  log(`launcher ${LAUNCHER}`);
}

// The launcher is a compiled CommonJS entry point; the only thing worth asserting
// here is that it is a real, non-empty file. Its behaviour is covered by the real
// entry checks against an actual build.
function assertLauncherReachable(staging) {
  const launcher = path.join(staging, LAUNCHER);
  const stat = fs.statSync(launcher);
  if (!stat.isFile() || stat.size === 0) {
    fail(`launcher at ${LAUNCHER} is empty or not a regular file`);
  }
}

// The lock that ships must be the lock that was used. A runtime can carry an older
// lock than the one passed via --lock; shipping the runtime's copy would make the
// installed tree diagnose its own freshly fetched artifacts as corrupt.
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

function writeManifest(staging, runtimeRoot, lock, log) {
  const generated = new Date().toISOString();
  const manifest = {
    schemaVersion: 1,
    kind: 'linux-native-stage',
    generatedAt: generated,
    platform: PLATFORM,
    runtimeRoot,
    lock,
    launcher: LAUNCHER,
    entry: `node dsh-desktop/scripts/desktop-launch.js`,
    entries: RUNTIME_ENTRIES,
  };
  const target = path.join(staging, 'stage-manifest.json');
  fs.writeFileSync(target, `${JSON.stringify(manifest, null, 2)}\n`);
  log(`manifest stage-manifest.json`);
}

// ---------------------------------------------------------------------------
// Self-check of the finished tree.
// ---------------------------------------------------------------------------

function selfCheck(staging, expectQt) {
  const problems = [];
  const required = [
    LAUNCHER,
    'dsh-desktop/updater.js',
    'dsh-desktop/lib/desktop/runtime-paths.js',
    'dsh-desktop/scripts/qt-artifacts.lock.json',
    'dsh-desktop/scripts/fetch-qt.mjs',
    'dsh-desktop/vendor/node/node',
    'dsh-desktop/vendor/npm/bin/npm-cli.js',
    'dsh-desktop/vendor/pnpm/bin/pnpm.cjs',
  ];
  for (const relative of required) {
    const full = path.join(staging, relative);
    if (!fs.existsSync(full)) problems.push(`missing ${relative}`);
  }
  if (expectQt) {
    const cache = path.join(staging, 'dsh-desktop', 'vendor', 'qt', PLATFORM);
    if (!fs.existsSync(cache)) problems.push(`missing Qt cache ${PLATFORM}`);
  }
  const node = path.join(staging, 'dsh-desktop', 'vendor', 'node', 'node');
  if (fs.existsSync(node)) {
    const stat = fs.statSync(node);
    if ((stat.mode & 0o111) === 0) problems.push('vendor/node/node is not executable');
  }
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
  const log = (line) => process.stdout.write(`[stage-linux] ${line}\n`);

  const runtimeRoot = absolute(opts.runtimeRoot);
  const sources = opts.skipQt ? [] : requireSources(opts.sources);
  const dest = requireDest(opts.dest);
  const runtime = requireRuntime(runtimeRoot);
  const lock = requireLock(runtimeRoot, opts.lock);
  log(`runtime root ${runtimeRoot}`);
  log(`destination ${dest}`);
  log(`lock ${lock}`);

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
    writeLauncher(staging, log);
    if (!opts.skipQt) fetchQt(staging, sources, lock, log);
    writeManifest(staging, runtimeRoot, lock, log);
    selfCheck(staging, !opts.skipQt);
    // Move the staged children into the destination, then drop the staging dir.
    for (const entry of fs.readdirSync(staging)) {
      fs.renameSync(path.join(staging, entry), path.join(dest, entry));
    }
    fs.rmdirSync(staging);
    committed = true;
    log(`assembled ${dest}`);
    return 0;
  } finally {
    if (!committed) {
      fs.rmSync(staging, { recursive: true, force: true });
      // Leave the destination empty rather than holding a partial tree.
      for (const entry of fs.readdirSync(dest)) {
        fs.rmSync(path.join(dest, entry), { recursive: true, force: true });
      }
    }
  }
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  if (error instanceof UsageError) {
    process.stderr.write(`stage-linux: error: ${error.message}\n${USAGE}\n`);
    process.exitCode = 2;
  } else {
    const prefix = error instanceof RefusalError ? 'stage-linux: refused: ' : 'stage-linux: failed: ';
    process.stderr.write(`${prefix}${error.message}\n`);
    process.exitCode = 1;
  }
}