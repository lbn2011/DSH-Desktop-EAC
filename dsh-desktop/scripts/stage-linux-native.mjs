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
import { createRequire } from 'node:module';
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

// Directories the assembled tree needs from the runtime directory, in copy order.
// `lib` and `scripts` are NOT copied wholesale: a checkout used as --runtime-root
// also holds TypeScript sources, tests and development scripts, and shipping those
// would both contradict the "never copies a source tree" contract and leak build
// inputs into the product. They are selected file by file below instead.
const RUNTIME_ENTRIES = [
  'dsh-desktop/package.json',
  'dsh-desktop/vendor/node',
  'dsh-desktop/vendor/npm',
  'dsh-desktop/vendor/pnpm',
  'dsh-desktop/assets',
];

// Directories that must exist even though they are not copied wholesale.
const RUNTIME_SOURCE_DIRS = ['dsh-desktop/lib', 'dsh-desktop/scripts'];

// Compiled modules directly under dsh-desktop/lib. `log.js` and `state.js` are retired
// paths (verify-staged-runtime.mjs rejects them) and are deliberately not shipped.
const LIB_ROOT_FILES = ['atomic-json.js', 'bundle-identity.js', 'plugin-copy.js'];

// Compiled modules under dsh-desktop/lib/desktop. The list mirrors the Tauri resource
// stage (tauri-shell/stage-resources.mjs: LIB_DESKTOP) and adds the native-entry
// modules that only this path ships (desktop-launch, the Qt profile module and the
// plugin inventory chain). Anything not named here stays behind — including every
// `*.ts` source, every test and every development script.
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
  // client update closure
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
  // Windows-only helper the Tauri stage also ships for parity; never executed on Linux.
  'update-portable-archive.ps1',
];

// Compiled scripts under dsh-desktop/scripts. Same shape as the Tauri stage's SCRIPTS
// list, plus the launcher this path boots from and the Qt fetcher.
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

// Modules whose absence makes the tree unusable; the rest of the allowlist is optional
// because a given build may not emit every update module.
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

// Present only when the runtime was built for a packaged deployment.
const OPTIONAL_RUNTIME_ENTRIES = ['dsh-desktop/node_modules'];

// The kernel the default entry boots. `runtime-paths.dshBin()` resolves exactly this
// specifier out of the application root (`require.resolve('@deepseek-ai/dsh/lib/bin.js')`)
// whenever no user overlay is usable, and `boot-server.startServer` refuses to start
// without it. The user overlay lives in `<userDataDir>/agent` and is created by the
// updater after installation, so it can never stand in for a missing bundled kernel.
const KERNEL_BIN = path.join('dsh-desktop', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');

const USAGE = `Usage: node scripts/stage-linux-native.mjs --runtime-root DIR --source DIR --dest DIR [options]

Assemble a relocatable Linux x64 directory from an already-built EAC runtime and
staged Qt artifacts. Nothing is downloaded, nothing is executed, no source tree is
copied.

  --runtime-root DIR   Built EAC runtime root, i.e. a checkout or build output that
                       already contains dsh-desktop/lib, dsh-desktop/scripts, the
                       dsh-desktop/vendor/{node,npm,pnpm} caches and the bundled kernel
                       at dsh-desktop/node_modules/@deepseek-ai/dsh/lib/bin.js.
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
//
// The user overlay under `<userDataDir>/agent` is not an alternative — it is written by
// the updater from an already-running install, so a tree shipped without the bundled
// kernel can never produce one.
function requireKernel(runtimeRoot) {
  const bundled = path.join(runtimeRoot, KERNEL_BIN);
  if (fs.existsSync(bundled)) {
    // Resolve the way the launcher does: from the application root, which is where
    // `lib/desktop/runtime-paths.js` calls require.resolve().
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
  // `verbatimSymlinks` is load-bearing: without it cpSync rewrites a relative link
  // into an absolute path on the build machine, which both breaks relocatability and
  // pins the tree to a directory that will not exist after installation. Every link
  // that comes through here is checked against the finished staging tree by
  // validateStagingLinks() before anything is published.
  fs.cpSync(from, to, {
    recursive: true,
    dereference: false,
    verbatimSymlinks: true,
    preserveTimestamps: true,
    filter: (src) => path.basename(src) !== '.git',
  });
}

// ---------------------------------------------------------------------------
// Symlink policy.
//
// The tree must stay relocatable, so a link may only point at something inside the
// assembled tree using a relative path that cannot climb out of it. Anything else —
// an absolute target, a `..` escape, a dangling target, a cycle — would either break
// on another machine or silently pull in a file that is not part of the assembly, so
// it is refused outright instead of being copied. Package-internal links (pnpm's own
// `node_modules/.bin` style, or a relative link into a sibling directory of the same
// package) are preserved verbatim.
//
// Two checks cooperate and neither guesses:
//   * the source-side check happens while copying, so an obviously hostile link stops
//     the run before anything is written;
//   * validateStagingLinks walks the *finished* staging tree, which is the only place
//     that can tell whether a link target was actually shipped. A selected file that
//     points at a sibling that was not selected is dangling in the product even though
//     it resolved fine in the runtime.
// ---------------------------------------------------------------------------

function linkProblem(linkSource, target, root) {
  if (path.isAbsolute(target)) return 'is an absolute target';
  const resolved = path.resolve(path.dirname(linkSource), target);
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return 'points outside the assembled tree';
  return null;
}

function copySelectedFile(sourceRoot, relative, destRoot) {
  const from = path.join(sourceRoot, relative);
  const to = path.join(destRoot, relative);
  let stat;
  try {
    stat = fs.lstatSync(from);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  if (stat.isSymbolicLink()) {
    const target = fs.readlinkSync(from);
    const problem = linkProblem(from, target, sourceRoot);
    if (problem) {
      refuse(`refusing to ship ${relative}: the link ${problem} (${target})`);
    }
    // Whether the target actually ships is decided by validateStagingLinks() against the
    // finished tree: checking it here would report a cycle or an unselected sibling as
    // "does not exist" and describe the wrong defect.
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.symlinkSync(target, to);
    return true;
  }
  if (!stat.isFile()) {
    refuse(`refusing to ship ${relative}: it is not a regular file`);
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  return true;
}

// Every symlink in the finished tree, plus a resolution that stays inside it.
function listLinks(root, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(path.join(root, prefix), { withFileTypes: true })) {
    const relative = prefix ? path.join(prefix, entry.name) : entry.name;
    if (entry.isSymbolicLink()) out.push(relative);
    else if (entry.isDirectory()) out.push(...listLinks(root, relative));
  }
  return out;
}

// Resolve a link chain inside `root`. Returns the final relative target or a problem.
function resolveInsideTree(root, relative) {
  const seen = new Set();
  let current = relative;
  for (;;) {
    if (seen.has(current)) return { problem: 'is a link cycle' };
    seen.add(current);
    const full = path.join(root, current);
    let stat;
    try {
      stat = fs.lstatSync(full);
    } catch (error) {
      if (error.code === 'ENOENT') return { problem: 'targets a path that is not in the assembled tree' };
      throw error;
    }
    if (!stat.isSymbolicLink()) return { resolved: current };
    const target = fs.readlinkSync(full);
    if (path.isAbsolute(target)) return { problem: `is an absolute target (${target})` };
    const next = path.relative(root, path.resolve(path.dirname(full), target));
    if (next === '' || next.startsWith('..') || path.isAbsolute(next)) {
      return { problem: `points outside the assembled tree (${target})` };
    }
    current = next;
  }
}

function validateStagingLinks(staging, log) {
  const links = listLinks(staging);
  for (const relative of links) {
    const result = resolveInsideTree(staging, relative);
    if (result.problem) refuse(`refusing to publish ${relative}: the link ${result.problem}`);
  }
  log(`links ${links.length} checked inside the tree`);
  return links;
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

  // Selected compiled modules only — see LIB_ROOT_FILES / LIB_DESKTOP_FILES / SCRIPT_FILES.
  const selection = [
    ['dsh-desktop/lib', LIB_ROOT_FILES, []],
    ['dsh-desktop/lib/desktop', LIB_DESKTOP_FILES, REQUIRED_LIB.filter((f) => LIB_DESKTOP_FILES.includes(f))],
    ['dsh-desktop/scripts', SCRIPT_FILES, REQUIRED_SCRIPTS],
  ];
  const missingRequired = [];
  for (const [directory, files, required] of selection) {
    let copied = 0;
    for (const file of files) {
      const relative = path.join(directory, file);
      if (copySelectedFile(runtimeRoot, relative, staging)) copied += 1;
      else if (required.includes(file)) missingRequired.push(relative);
    }
    log(`runtime ${directory}: ${copied}/${files.length} selected files`);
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

function writeLauncher(staging, log) {
  const launcher = path.join(staging, LAUNCHER);
  if (!fs.existsSync(launcher)) refuse(`assembled tree has no launcher at ${LAUNCHER}`);
  fs.chmodSync(launcher, 0o755);
  log(`launcher ${LAUNCHER}`);
}

// The launcher is a compiled CommonJS entry point; the only thing worth asserting
// here is that it is a real, non-empty file. Its behaviour is covered by the real
// entry checks against an actual build.
//
// An empty or non-regular launcher is a defect in the inputs, not a mistake in the
// command line, so it is a refusal (exit 1) — the same class as a missing module.
function assertLauncherReachable(staging) {
  const launcher = path.join(staging, LAUNCHER);
  const stat = fs.statSync(launcher);
  if (!stat.isFile() || stat.size === 0) {
    refuse(`launcher at ${LAUNCHER} is empty or not a regular file`);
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
    selected: {
      'dsh-desktop/lib': LIB_ROOT_FILES,
      'dsh-desktop/lib/desktop': LIB_DESKTOP_FILES,
      'dsh-desktop/scripts': SCRIPT_FILES,
      'dsh-desktop': ROOT_FILES,
    },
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
    // The default entry resolves this out of the application root; without it the tree
    // installs cleanly and then fails at first boot, which is the worst place to learn.
    KERNEL_BIN,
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
  const kernel = requireKernel(runtimeRoot);
  const lock = requireLock(runtimeRoot, opts.lock);
  log(`runtime root ${runtimeRoot}`);
  log(`destination ${dest}`);
  log(`lock ${lock}`);
  log(`kernel ${path.relative(runtimeRoot, kernel)}`);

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
    // Every link is judged against the finished tree, not against the runtime it came
    // from: this is the only point where "the target was actually shipped" is knowable.
    // Nothing is published unless the whole tree passes.
    validateStagingLinks(staging, log);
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