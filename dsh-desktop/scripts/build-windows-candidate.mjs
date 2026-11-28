#!/usr/bin/env node
// Build a verifiable Windows installer candidate from declared production inputs.
//
// This is the entry a *Windows build machine* runs. It owns no packaging logic of its
// own: it verifies a declared plan, then drives the two reviewed pieces —
// scripts/stage-windows-native.mjs (which assembles the payload from the staged runtime
// root, the fixed-input lock and the staged Qt artifacts) and installer/windows/build.mjs
// (which compiles the NSIS recipe). What it adds is the part a build machine needs to be
// trustworthy:
//
//   1. the plan is data, not environment: every path is declared, absolute and free of
//      "..", and the source commit is a pinned 40-character sha. When the plan also names
//      the checkout it came from, that checkout has to be at that commit — the entry asks
//      git about that one directory only, never about its own working directory, and never
//      adopts a repository that merely encloses the inputs. Offline inputs without git
//      metadata stay usable and their commit is recorded as a declared value;
//   2. every pinned byte is verified *before* anything is assembled — the Qt artifact
//      lock (platform status, provenance, artifact size+sha256 against the staged source
//      directories), the fixed-input lock (launcher stub, node.exe, VC++ redistributable,
//      licence texts) and the presence of the windeployqt output;
//   3. the finished Setup is hashed and the whole chain is written next to it, from the
//      lock through the staged tree to the installer bytes;
//   4. nothing is published: the entry refuses to write inside the repository, into a
//      release directory, over an existing installer, or over its own inputs, and it
//      never copies a source tree — the assembler reads the declared directories in place.
//
// Usage:
//   node dsh-desktop/scripts/build-windows-candidate.mjs --plan <plan.json> [options]
//   node dsh-desktop/scripts/build-windows-candidate.mjs --check <candidate.json>
//
// Options:
//   --plan FILE       Declared plan of kind "windows-native-candidate-plan".
//   --check FILE      Verify a recorded candidate instead of building one.
//   --makensis PATH   NSIS compiler to use (default: the plan, then the MAKENSIS
//                     environment variable, then "makensis" from PATH).
//   --dry-run         Verify the plan, the locks and the sources; print the resolved
//                     plan as JSON and assemble nothing.
//   --help            Print this text.
//
// Exit codes: 0 success, 1 refused (the message says which pin or input failed),
// 2 usage error.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(DESKTOP_ROOT, '..');
const STAGE_SCRIPT = path.join(HERE, 'stage-windows-native.mjs');
const INSTALLER_SCRIPT = path.join(DESKTOP_ROOT, 'installer', 'windows', 'build.mjs');
const DEFAULT_LOCK_RELATIVE = path.join('dsh-desktop', 'scripts', 'qt-artifacts.lock.json');
const MANIFEST_NAME = 'stage-manifest.json';
const PLAN_KIND = 'windows-native-candidate-plan';
const CANDIDATE_KIND = 'windows-native-candidate';
const STAGE_KIND = 'windows-native-stage';
const PLATFORM = 'windows-x64';
const REPORT_SUFFIX = '.candidate.json';
const REQUIRED_PROVENANCE = [
  'appRepository',
  'appCommit',
  'appVersion',
  'addonRepository',
  'addonCommit',
  'testRun',
  'buildRun',
];
const REQUIRED_ARTIFACT_KINDS = ['app', 'addon', 'plugin'];

class UsageError extends Error {}
class RefusalError extends Error {}

function log(message) {
  process.stderr.write(`build-windows-candidate: ${message}\n`);
}

function usage() {
  return [
    'usage: node dsh-desktop/scripts/build-windows-candidate.mjs --plan <plan.json> [options]',
    '       node dsh-desktop/scripts/build-windows-candidate.mjs --check <candidate.json>',
    '',
    'Builds a Windows installer candidate from a declared plan of production inputs,',
    `verifies every pinned byte and records the hash chain. The plan must be of kind`,
    `"${PLAN_KIND}" and describe:`,
    '',
    '  schemaVersion  1',
    '  kind           "windows-native-candidate-plan"',
    '  platform       "windows-x64"',
    '  source         { commit: <40 hex>, root?: <absolute checkout>, repository?: string }',
    '                 commit is data. With source.root the entry checks that this checkout is',
    '                 at that commit and refuses otherwise; without it (offline inputs with no',
    '                 git metadata) the commit is recorded as a declared value, not a verified',
    '                 one. A matching checkout ties the record to the tree the inputs were',
    '                 taken from — it is never presented as proof of what compiled the payload.',
    '  runtimeRoot    staged EAC runtime root (compiled dsh-desktop/lib, vendor/, kernel)',
    '  fixedInputs    fixed-input lock (launcher stub, node.exe, vc_redist, licences)',
    '  inputsRoot     directory the fixed-input lock resolves against (default: its own)',
    '  qtSources      staged Qt artifact directories, <DIR>/<artifactName>/<stagedPath>',
    '  qtRuntime      windeployqt output (with its qt-runtime-manifest.json)',
    '  qtLock         Qt artifact lock (default: <runtimeRoot>/dsh-desktop/scripts/…)',
    '  version        optional payload version, e.g. "6.1.0"',
    '  outDir         where the Setup and its record are written (outside the repository)',
    '  outFile        Setup file name, ending in .exe',
    '  work           scratch directory (default: <outDir>/.candidate-work)',
    '  makensis       optional compiler path',
    '  expect         optional { setupSha256, setupSize } the build must reproduce',
    '',
    'Options: --check FILE, --makensis PATH, --dry-run, --help.',
    'There is deliberately no publishing mode: the entry refuses to write inside the',
    'repository, into a release directory, or over an existing installer.',
    '',
  ].join('\n');
}

function parseArgs(argv) {
  const opts = { plan: null, check: null, makensis: null, dryRun: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined) throw new UsageError(`${flag} needs a value`);
      i += 1;
      return value;
    };
    switch (flag) {
      case '--plan':
        opts.plan = next();
        break;
      case '--check':
        opts.check = next();
        break;
      case '--makensis':
        opts.makensis = next();
        break;
      case '--dry-run':
        opts.dryRun = true;
        break;
      case '--help':
      case '-h':
        opts.help = true;
        break;
      default:
        throw new UsageError(`unknown argument ${flag}`);
    }
  }
  if (opts.help) return opts;
  if (opts.plan && opts.check) throw new UsageError('--plan and --check are mutually exclusive');
  if (!opts.plan && !opts.check) throw new UsageError('--plan is required (or --check <candidate.json>)');
  return opts;
}

function refuse(message) {
  throw new RefusalError(message);
}

function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function isInside(parent, target) {
  const relative = path.relative(path.resolve(parent), path.resolve(target));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function toPosix(relative) {
  return relative.split(path.sep).join('/');
}

function requireAbsolute(field, value) {
  if (typeof value !== 'string' || value.length === 0) refuse(`plan ${field} is missing`);
  if (!path.isAbsolute(value)) refuse(`plan ${field} must be an absolute path: ${value}`);
  if (value.split(/[\\/]+/).includes('..')) refuse(`plan ${field} must not contain '..': ${value}`);
  return value;
}

function realPathOf(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return null;
  }
}

// git, asked about one declared directory only. Never about the process working directory,
// so a build that happens to run inside some unrelated repository cannot borrow its HEAD.
// "safe.directory=*" only relaxes the ownership check for these read-only rev-parse calls:
// a build machine routinely inspects a checkout that another user unpacked, and without it
// git answers "dubious ownership" — which must never be mistaken for "no git metadata".
function gitRevParse(root, ...args) {
  const result = spawnSync('git', ['-c', 'safe.directory=*', '-C', root, 'rev-parse', ...args], {
    encoding: 'utf8',
  });
  if (result.error !== undefined && result.error !== null) {
    return { status: 'error', message: `git could not be run: ${result.error.message}` };
  }
  const stderr = `${result.stderr ?? ''}`.trim();
  if (result.status !== 0) {
    if (/not a git repository/i.test(stderr)) return { status: 'absent', message: stderr };
    return { status: 'error', message: stderr.length > 0 ? stderr : `git exited ${result.status}` };
  }
  const value = `${result.stdout ?? ''}`.trim();
  if (value.length === 0) return { status: 'absent', message: 'git printed no revision' };
  return { status: 'ok', value };
}

// Separate what was verified from what was merely declared. The plan's commit is data; it
// becomes a verified value only when the plan also names a checkout and that checkout is
// demonstrably at that commit. Even then the record says what that does and does not mean:
// it identifies the tree the inputs were taken from, it does not prove what compiled them.
function resolveSource(source) {
  const declared = (note) => ({
    commit: source.commit,
    provenance: 'declared',
    checkout: null,
    note: `declared value: ${note}`,
  });
  if (source.root === undefined) {
    return declared('the plan names no source checkout, so the commit was not verified');
  }
  const root = requireAbsolute('source.root', source.root);
  let stat = null;
  try {
    stat = fs.lstatSync(root);
  } catch {
    stat = null;
  }
  if (stat === null || !stat.isDirectory()) {
    return declared(`${root} is not a directory, so the commit was not verified`);
  }
  const rootReal = realPathOf(root);
  const top = gitRevParse(root, '--show-toplevel');
  if (top.status === 'absent') {
    return declared(`${root} carries no git metadata, so the commit was not verified`);
  }
  if (top.status === 'error') {
    return declared(
      `the plan declares a checkout but git could not inspect ${root} (${top.message}), so the commit was not verified`,
    );
  }
  const toplevel = top.value;
  const toplevelReal = realPathOf(toplevel);
  if (rootReal === null || toplevelReal === null || toplevelReal !== rootReal) {
    return declared(
      `the nearest repository is ${toplevel}, which is not the declared checkout, so its HEAD was not used`,
    );
  }
  const headResult = gitRevParse(root, 'HEAD');
  if (headResult.status !== 'ok') {
    return declared(`${root} is a git checkout without a readable HEAD (${headResult.message})`);
  }
  const head = headResult.value;
  if (head !== source.commit) {
    refuse(
      `the source checkout is at ${head}, but the plan pins ${source.commit} (${root})`,
    );
  }
  return {
    commit: source.commit,
    provenance: 'checkout',
    checkout: { root, head, toplevel },
    note:
      'the checkout named by the plan is at this commit; that ties the record to the tree the ' +
      'inputs were taken from, it is not a proof that the compiled payload came from this checkout',
  };
}

function readPlan(file) {
  const planFile = path.resolve(file);
  if (!fs.existsSync(planFile)) refuse(`candidate plan is missing: ${planFile}`);
  let plan;
  try {
    plan = readJsonFile(planFile);
  } catch (error) {
    refuse(`candidate plan is not valid JSON: ${error.message}`);
  }
  if (plan === null || typeof plan !== 'object' || Array.isArray(plan)) {
    refuse('candidate plan must be a JSON object');
  }
  if (plan.kind !== PLAN_KIND) {
    refuse(`candidate plan kind must be "${PLAN_KIND}", got ${JSON.stringify(plan.kind)}`);
  }
  if (plan.schemaVersion !== 1) {
    refuse(`candidate plan schemaVersion must be 1, got ${JSON.stringify(plan.schemaVersion)}`);
  }
  if (plan.platform !== PLATFORM) {
    refuse(`plan platform must be ${PLATFORM}, got ${JSON.stringify(plan.platform)}`);
  }
  const source = plan.source;
  if (source === null || typeof source !== 'object' || Array.isArray(source)) {
    refuse('plan source is missing');
  }
  if (typeof source.commit !== 'string' || !/^[0-9a-f]{40}$/.test(source.commit)) {
    refuse(`plan source.commit must be a 40-character hex commit, got ${JSON.stringify(source.commit)}`);
  }
  if (typeof plan.outFile !== 'string' || !/\.exe$/i.test(plan.outFile)) {
    refuse(`plan outFile must name a .exe file, got ${JSON.stringify(plan.outFile)}`);
  }
  if (plan.outFile.includes('/') || plan.outFile.includes('\\')) {
    refuse(`plan outFile must be a bare file name, got ${JSON.stringify(plan.outFile)}`);
  }
  if (plan.version !== undefined && !/^\d+(\.\d+){1,3}$/.test(String(plan.version))) {
    refuse(`plan version must look like 6.1.0, got ${JSON.stringify(plan.version)}`);
  }
  const qtSources = plan.qtSources;
  if (!Array.isArray(qtSources) || qtSources.length === 0) {
    refuse('plan qtSources must be a non-empty array of staged Qt artifact directories');
  }
  return {
    file: planFile,
    source: resolveSource(source),
    version: plan.version === undefined ? null : String(plan.version),
    outFile: plan.outFile,
    outDir: requireAbsolute('outDir', plan.outDir),
    runtimeRoot: requireAbsolute('runtimeRoot', plan.runtimeRoot),
    fixedInputs: requireAbsolute('fixedInputs', plan.fixedInputs),
    inputsRoot:
      plan.inputsRoot === undefined
        ? path.dirname(plan.fixedInputs)
        : requireAbsolute('inputsRoot', plan.inputsRoot),
    qtRuntime: requireAbsolute('qtRuntime', plan.qtRuntime),
    qtSources: qtSources.map((entry, index) => requireAbsolute(`qtSources[${index}]`, entry)),
    qtLock:
      plan.qtLock === undefined
        ? path.join(plan.runtimeRoot, DEFAULT_LOCK_RELATIVE)
        : requireAbsolute('qtLock', plan.qtLock),
    work:
      plan.work === undefined
        ? path.join(plan.outDir, '.candidate-work')
        : requireAbsolute('work', plan.work),
    makensis: typeof plan.makensis === 'string' && plan.makensis.length > 0 ? plan.makensis : null,
    expect:
      plan.expect !== undefined && plan.expect !== null && typeof plan.expect === 'object'
        ? plan.expect
        : null,
  };
}

// The candidate is a private artifact: it may not land in the repository, in a release
// directory, inside its own inputs, or replace something already there.
function guardPublish(plan) {
  for (const [field, target] of [
    ['outDir', plan.outDir],
    ['work', plan.work],
  ]) {
    if (isInside(REPO_ROOT, target)) {
      refuse(`refusing to write the candidate inside the repository: plan ${field} is ${target}`);
    }
  }
  const base = path.basename(plan.outDir).toLowerCase();
  if (base === 'dist' || base === 'release') {
    refuse(`refusing to write the candidate into a release directory: ${plan.outDir}`);
  }
  for (const source of plan.qtSources) {
    if (isInside(REPO_ROOT, source)) {
      refuse(`refusing Qt sources inside the repository: ${source}`);
    }
  }
  for (const [field, target] of [
    ['runtimeRoot', plan.runtimeRoot],
    ['qtRuntime', plan.qtRuntime],
  ]) {
    if (isInside(target, plan.outDir) || isInside(target, plan.work)) {
      refuse(`refusing to write the candidate inside its own inputs: plan ${field} is ${target}`);
    }
  }
}

function readLock(plan) {
  if (!fs.existsSync(plan.qtLock)) refuse(`Qt artifact lock is missing: ${plan.qtLock}`);
  let lock;
  try {
    lock = readJsonFile(plan.qtLock);
  } catch (error) {
    refuse(`Qt artifact lock is not valid JSON: ${error.message}`);
  }
  if (lock.schemaVersion !== 1) {
    refuse(`Qt artifact lock schemaVersion must be 1, got ${JSON.stringify(lock.schemaVersion)}`);
  }
  const platformEntry = lock.platforms === undefined ? undefined : lock.platforms[PLATFORM];
  if (platformEntry === undefined || platformEntry === null) {
    refuse(`Qt artifact lock has no entry for ${PLATFORM}`);
  }
  if (platformEntry.status !== 'verified') {
    refuse(`lock platform ${PLATFORM} is ${platformEntry.status}: ${platformEntry.reason ?? 'no reason recorded'}`);
  }
  const provenance = lock.provenance === undefined ? {} : lock.provenance;
  for (const field of REQUIRED_PROVENANCE) {
    const value = provenance[field];
    if (value === undefined || value === null || value === '') {
      refuse(`lock provenance is incomplete: missing ${field}`);
    }
  }
  const artifacts = (Array.isArray(lock.artifacts) ? lock.artifacts : []).filter(
    (artifact) => artifact !== null && typeof artifact === 'object' && artifact.platform === PLATFORM,
  );
  for (const kind of REQUIRED_ARTIFACT_KINDS) {
    if (!artifacts.some((artifact) => artifact.kind === kind)) {
      refuse(`Qt artifact lock lists no ${kind} artifact for ${PLATFORM}`);
    }
  }
  for (const artifact of artifacts) {
    const id = `${PLATFORM}-${artifact.kind}`;
    if (typeof artifact.artifactName !== 'string' || typeof artifact.stagedPath !== 'string') {
      refuse(`Qt artifact ${id} has no artifactName/stagedPath in the lock`);
    }
    if (!Number.isInteger(artifact.size) || artifact.size <= 0) {
      refuse(`Qt artifact ${id} has no pinned size in the lock`);
    }
    if (!/^[0-9a-f]{64}$/.test(String(artifact.sha256))) {
      refuse(`Qt artifact ${id} has no pinned sha256 in the lock`);
    }
  }
  return { lock, provenance, artifacts, sha256: sha256File(plan.qtLock) };
}

// Every artifact the lock pins must be present in a declared source directory with the
// pinned size *and* bytes. This runs before the assembler, so a wrong artifact is a
// refusal rather than a payload nobody checked.
function verifyArtifacts(plan, artifacts) {
  const verified = [];
  const absent = [];
  for (const artifact of artifacts) {
    const id = `${PLATFORM}-${artifact.kind}`;
    const relative = path.join(artifact.artifactName, artifact.stagedPath);
    let found = null;
    for (const source of plan.qtSources) {
      const candidate = path.join(source, relative);
      if (fs.existsSync(candidate)) {
        found = candidate;
        break;
      }
    }
    if (found === null) {
      // Only the three artifacts the Windows payload consumes are mandatory. The others
      // the lock pins for this platform (the packaged archive) are not part of the
      // payload: they are verified when a source holds them and recorded as absent when
      // it does not, so nothing is ever assumed.
      if (!REQUIRED_ARTIFACT_KINDS.includes(artifact.kind)) {
        absent.push({ id, kind: artifact.kind, file: artifact.stagedPath, reason: 'not staged for this payload' });
        continue;
      }
      refuse(`qt artifact ${id} is missing: no Qt source holds ${toPosix(relative)}`);
    }
    const stat = fs.lstatSync(found);
    if (!stat.isFile()) refuse(`qt artifact ${id} is not a regular file: ${found}`);
    if (stat.size !== artifact.size) {
      refuse(`qt artifact ${id} has size ${stat.size}, expected ${artifact.size} (${found})`);
    }
    const digest = sha256File(found);
    if (digest !== artifact.sha256) {
      refuse(`qt artifact ${id} has sha256 ${digest}, expected ${artifact.sha256} (${found})`);
    }
    verified.push({
      id,
      kind: artifact.kind,
      file: typeof artifact.file === 'string' ? artifact.file : artifact.stagedPath,
      size: stat.size,
      sha256: digest,
      source: found,
    });
  }
  return { verified, absent };
}

function verifyFixedInputs(plan) {
  if (!fs.existsSync(plan.fixedInputs)) refuse(`fixed input lock is missing: ${plan.fixedInputs}`);
  let lock;
  try {
    lock = readJsonFile(plan.fixedInputs);
  } catch (error) {
    refuse(`fixed input lock is not valid JSON: ${error.message}`);
  }
  if (lock.schemaVersion !== 1) {
    refuse(`fixed input lock schemaVersion must be 1, got ${JSON.stringify(lock.schemaVersion)}`);
  }
  if (!Array.isArray(lock.entries) || lock.entries.length === 0) {
    refuse('fixed input lock lists no entries');
  }
  const verified = [];
  for (const entry of lock.entries) {
    const role = typeof entry.role === 'string' ? entry.role : 'entry';
    if (typeof entry.source !== 'string' || entry.source.length === 0) {
      refuse(`fixed input ${role} has no source in the lock`);
    }
    const file = path.join(plan.inputsRoot, entry.source);
    if (!fs.existsSync(file)) refuse(`fixed input ${role} is missing: ${file}`);
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) refuse(`fixed input ${role} is not a regular file: ${file}`);
    if (stat.size !== entry.size) {
      refuse(`fixed input ${role} has size ${stat.size}, expected ${entry.size} (${file})`);
    }
    const digest = sha256File(file);
    if (digest !== entry.sha256) {
      refuse(`fixed input ${role} has sha256 ${digest}, expected ${entry.sha256} (${file})`);
    }
    verified.push({ role, source: entry.source, dest: entry.dest, size: stat.size, sha256: digest });
  }
  return verified;
}

function verifyQtRuntime(plan) {
  if (!fs.existsSync(plan.qtRuntime)) refuse(`qt runtime directory is missing: ${plan.qtRuntime}`);
  if (!fs.lstatSync(plan.qtRuntime).isDirectory()) {
    refuse(`qt runtime directory is not a directory: ${plan.qtRuntime}`);
  }
  const manifest = path.join(plan.qtRuntime, 'qt-runtime-manifest.json');
  if (!fs.existsSync(manifest)) {
    refuse(`qt runtime directory has no qt-runtime-manifest.json: ${plan.qtRuntime}`);
  }
}

function resolveMakensis(opts, plan) {
  const value = opts.makensis ?? plan.makensis ?? process.env.MAKENSIS ?? 'makensis';
  if (path.isAbsolute(value)) {
    if (!fs.existsSync(value)) refuse(`makensis is missing: ${value}`);
    return { path: value, version: null };
  }
  const probe = spawnSync(value, ['-VERSION'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) {
    refuse(`makensis is not available: ${value} (pass --makensis <path> or install NSIS)`);
  }
  return { path: value, version: (probe.stdout ?? '').trim() || null };
}

function runStage(plan, work) {
  const dest = path.join(work, 'stage');
  fs.mkdirSync(work, { recursive: true });
  fs.rmSync(dest, { recursive: true, force: true });
  const args = [
    '--runtime-root',
    plan.runtimeRoot,
    '--inputs',
    plan.fixedInputs,
    '--inputs-root',
    plan.inputsRoot,
  ];
  for (const source of plan.qtSources) args.push('--source', source);
  args.push('--qt-runtime', plan.qtRuntime, '--dest', dest, '--lock', plan.qtLock);
  const result = spawnSync(process.execPath, [STAGE_SCRIPT, ...args], {
    encoding: 'utf8',
    cwd: DESKTOP_ROOT,
  });
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim();
    refuse(`the assembler refused: ${detail}`);
  }
  return dest;
}

// A digest of the payload that does not depend on the build machine: sorted relative
// POSIX paths, sizes and per-file hashes. Symlinks are refused outright, so the digest
// always describes real bytes inside the tree.
//
// The assembler's own stage-manifest.json carries a generatedAt timestamp, so it is
// excluded here and pinned separately: a digest that changed on every run would say
// nothing about whether the payload did.
function digestTree(root, options = {}) {
  const excluded = new Set(options.exclude ?? []);
  const skipped = [];
  const lines = [];
  let bytes = 0;
  const walk = (relative) => {
    const directory = relative === '' ? root : path.join(root, relative);
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const next = relative === '' ? entry.name : path.join(relative, entry.name);
      if (entry.isSymbolicLink()) refuse(`the staged tree holds a symbolic link: ${toPosix(next)}`);
      if (entry.isDirectory()) {
        walk(next);
        continue;
      }
      if (!entry.isFile()) refuse(`the staged tree holds a non-regular entry: ${toPosix(next)}`);
      const relativePosix = toPosix(next);
      if (excluded.has(relativePosix)) {
        skipped.push(relativePosix);
        continue;
      }
      const file = path.join(root, next);
      const stat = fs.statSync(file);
      bytes += stat.size;
      lines.push(`${relativePosix}\u0000${stat.size}\u0000${sha256File(file)}`);
    }
  };
  walk('');
  lines.sort();
  const digest = createHash('sha256').update(`${lines.join('\n')}\n`).digest('hex');
  return { root, files: lines.length, bytes, digest: `sha256:${digest}`, excluded: skipped.sort() };
}

function runInstaller(plan, payload, work, makensis) {
  const setup = path.join(plan.outDir, plan.outFile);
  fs.mkdirSync(plan.outDir, { recursive: true });
  const args = ['--payload', payload, '--out', setup, '--work', path.join(work, 'installer')];
  if (plan.version !== null) args.push('--version', plan.version);
  if (makensis !== null) args.push('--makensis', makensis);
  const result = spawnSync(process.execPath, [INSTALLER_SCRIPT, ...args], {
    encoding: 'utf8',
    cwd: DESKTOP_ROOT,
  });
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim();
    refuse(`the installer recipe refused: ${detail}`);
  }
  if (!fs.existsSync(setup)) {
    refuse(`the installer recipe reported success without writing ${setup}`);
  }
  return setup;
}

function reportPath(outDir, outFile) {
  return path.join(outDir, `${outFile.replace(/\.exe$/i, '')}${REPORT_SUFFIX}`);
}

function writeReport(plan, context) {
  const record = {
    schemaVersion: 1,
    kind: CANDIDATE_KIND,
    platform: PLATFORM,
    generatedAt: new Date().toISOString(),
    source: plan.source,
    plan: { file: path.basename(plan.file), path: plan.file, sha256: sha256File(plan.file) },
    lock: {
      file: path.basename(plan.qtLock),
      path: plan.qtLock,
      sha256: context.lock.sha256,
      provenance: context.lock.provenance,
    },
    fixedInputs: context.fixedInputs,
    qtArtifacts: context.artifacts.map((artifact) => ({
      id: artifact.id,
      kind: artifact.kind,
      file: artifact.file,
      size: artifact.size,
      sha256: artifact.sha256,
    })),
    qtArtifactsAbsent: context.absent,
    stagedTree: context.tree,
    stageManifest: context.stageManifest,
    setup: context.setup,
    tools: {
      node: process.version,
      platform: process.platform,
      makensis: context.makensis.path,
      makensisVersion: context.makensis.version,
    },
    steps: context.steps,
  };
  const file = reportPath(plan.outDir, plan.outFile);
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  return file;
}

function build(opts) {
  const plan = readPlan(opts.plan);
  const steps = [];
  const done = (name, detail) => steps.push({ name, status: 'ok', detail });
  done('plan', `${plan.file} (source ${plan.source.commit})`);

  guardPublish(plan);
  done('publish-guard', `output stays outside the repository: ${plan.outDir}`);

  const setup = path.join(plan.outDir, plan.outFile);
  if (fs.existsSync(setup)) refuse(`refusing to overwrite an existing installer: ${setup}`);
  const recordFile = reportPath(plan.outDir, plan.outFile);
  if (fs.existsSync(recordFile)) {
    refuse(`refusing to overwrite an existing candidate record: ${recordFile}`);
  }

  const lock = readLock(plan);
  done('lock', `${plan.qtLock} sha256 ${lock.sha256}`);

  const stagedArtifacts = verifyArtifacts(plan, lock.artifacts);
  const artifacts = stagedArtifacts.verified;
  done('qt-artifacts', artifacts.map((artifact) => artifact.id).join(', '));
  if (stagedArtifacts.absent.length > 0) {
    log(`not part of this payload: ${stagedArtifacts.absent.map((entry) => entry.id).join(', ')}`);
  }

  const fixedInputs = verifyFixedInputs(plan);
  done('fixed-inputs', `${fixedInputs.length} pinned inputs in ${plan.inputsRoot}`);

  verifyQtRuntime(plan);
  done('qt-runtime', plan.qtRuntime);

  if (opts.dryRun) {
    const printed = {
      dryRun: true,
      platform: PLATFORM,
      plan: plan.file,
      source: plan.source,
      runtimeRoot: plan.runtimeRoot,
      fixedInputs: fixedInputs.map((entry) => ({
        role: entry.role,
        dest: entry.dest,
        size: entry.size,
        sha256: entry.sha256,
      })),
      qtSources: plan.qtSources,
      qtRuntime: plan.qtRuntime,
      qtArtifacts: artifacts.map((artifact) => ({
        id: artifact.id,
        file: artifact.file,
        size: artifact.size,
        sha256: artifact.sha256,
      })),
      lock: { file: plan.qtLock, sha256: lock.sha256, provenance: lock.provenance },
      version: plan.version,
      outDir: plan.outDir,
      outFile: plan.outFile,
      setup,
      record: recordFile,
      work: plan.work,
      steps,
    };
    process.stdout.write(`${JSON.stringify(printed, null, 2)}\n`);
    return;
  }

  const makensis = resolveMakensis(opts, plan);
  done('makensis', `${makensis.path}${makensis.version === null ? '' : ` (${makensis.version})`}`);

  const stageRoot = runStage(plan, plan.work);
  done('stage', stageRoot);

  const tree = digestTree(stageRoot, { exclude: [MANIFEST_NAME] });
  done('staged-tree', `${tree.files} files, ${tree.bytes} bytes, ${tree.digest}`);

  const manifestFile = path.join(stageRoot, MANIFEST_NAME);
  if (!fs.existsSync(manifestFile)) refuse(`the assembler wrote no ${MANIFEST_NAME} in ${stageRoot}`);
  const manifest = readJsonFile(manifestFile);
  if (manifest.kind !== STAGE_KIND || manifest.platform !== PLATFORM) {
    refuse(
      `the assembler wrote an unexpected manifest: kind=${JSON.stringify(manifest.kind)} platform=${JSON.stringify(manifest.platform)}`,
    );
  }
  if (manifest.installerStub !== undefined && !/\.exe$/i.test(String(manifest.installerStub))) {
    refuse(`the assembler staged a launcher that is not an executable: ${manifest.installerStub}`);
  }
  const stageManifest = {
    file: MANIFEST_NAME,
    sha256: sha256File(manifestFile),
    generatedAt: typeof manifest.generatedAt === 'string' ? manifest.generatedAt : null,
  };
  done('stage-manifest', `${MANIFEST_NAME} (kind ${manifest.kind}, platform ${manifest.platform})`);

  const written = runInstaller(plan, stageRoot, plan.work, makensis.path);
  const setupBytes = fs.readFileSync(written);
  const setupSha = createHash('sha256').update(setupBytes).digest('hex');
  done('installer', `${written} (${setupBytes.length} bytes)`);

  const expect = plan.expect;
  if (expect !== null && typeof expect.setupSha256 === 'string' && expect.setupSha256 !== setupSha) {
    refuse(`setup sha256 ${setupSha} does not match the expected ${expect.setupSha256}`);
  }
  if (expect !== null && Number.isInteger(expect.setupSize) && expect.setupSize !== setupBytes.length) {
    refuse(`setup size ${setupBytes.length} does not match the expected ${expect.setupSize}`);
  }
  done('setup-hash', `sha256 ${setupSha}`);

  const file = writeReport(plan, {
    lock,
    artifacts,
    absent: stagedArtifacts.absent,
    fixedInputs,
    tree,
    stageManifest,
    makensis,
    steps,
    setup: { file: plan.outFile, path: written, size: setupBytes.length, sha256: setupSha },
  });

  process.stdout.write(
    `${JSON.stringify(
      {
        ok: true,
        platform: PLATFORM,
        setup: { file: plan.outFile, path: written, size: setupBytes.length, sha256: setupSha },
        record: file,
        stagedTree: { files: tree.files, bytes: tree.bytes, digest: tree.digest },
        steps,
      },
      null,
      2,
    )}\n`,
  );
}

// Re-verify a recorded candidate without rebuilding it: the installer bytes, and the
// staged tree when it is still on the build machine.
function check(file) {
  const recordFile = path.resolve(file);
  if (!fs.existsSync(recordFile)) refuse(`candidate record is missing: ${recordFile}`);
  let record;
  try {
    record = readJsonFile(recordFile);
  } catch (error) {
    refuse(`candidate record is not valid JSON: ${error.message}`);
  }
  if (record.kind !== CANDIDATE_KIND) {
    refuse(`candidate record kind must be "${CANDIDATE_KIND}", got ${JSON.stringify(record.kind)}`);
  }
  if (record.setup === null || typeof record.setup !== 'object' || typeof record.setup.file !== 'string') {
    refuse('candidate record has no setup entry');
  }
  const setupPath =
    typeof record.setup.path === 'string'
      ? record.setup.path
      : path.join(path.dirname(recordFile), record.setup.file);
  if (!fs.existsSync(setupPath)) refuse(`setup is missing: ${setupPath}`);
  const stat = fs.lstatSync(setupPath);
  if (!stat.isFile()) refuse(`setup is not a regular file: ${setupPath}`);
  const digest = sha256File(setupPath);
  if (digest !== record.setup.sha256) {
    refuse(`setup sha256 ${digest} does not match the recorded ${record.setup.sha256} (${setupPath})`);
  }
  if (stat.size !== record.setup.size) {
    refuse(`setup size ${stat.size} does not match the recorded ${record.setup.size} (${setupPath})`);
  }
  let tree = null;
  if (
    record.stagedTree !== null &&
    typeof record.stagedTree === 'object' &&
    typeof record.stagedTree.root === 'string' &&
    fs.existsSync(record.stagedTree.root)
  ) {
    tree = digestTree(record.stagedTree.root, {
      exclude: Array.isArray(record.stagedTree.excluded) ? record.stagedTree.excluded : [],
    });
    if (tree.digest !== record.stagedTree.digest) {
      refuse(
        `staged tree digest ${tree.digest} does not match the recorded ${record.stagedTree.digest} (${record.stagedTree.root})`,
      );
    }
  }
  process.stdout.write(
    `${JSON.stringify(
      {
        ok: true,
        record: recordFile,
        setup: { file: record.setup.file, size: stat.size, sha256: digest },
        stagedTree: tree === null ? null : { files: tree.files, bytes: tree.bytes, digest: tree.digest },
        lock: record.lock === undefined ? null : { file: record.lock.file, sha256: record.lock.sha256 },
        source: record.source === undefined ? null : record.source,
      },
      null,
      2,
    )}\n`,
  );
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      log(error.message);
      process.stderr.write(usage());
      return 2;
    }
    throw error;
  }
  if (opts.help) {
    process.stdout.write(usage());
    return 0;
  }
  try {
    if (opts.check !== null) check(opts.check);
    else build(opts);
  } catch (error) {
    if (error instanceof RefusalError) {
      log(error.message);
      return 1;
    }
    if (error instanceof UsageError) {
      log(error.message);
      return 2;
    }
    throw error;
  }
  return 0;
}

process.exitCode = main(process.argv.slice(2));
