#!/usr/bin/env node
// Fetch the pinned dsh-qt-app artifacts into a local, integrity-checked cache.
//
// This follows the vendored-kernel convention: the repository only carries a
// lock file with immutable provenance and checksums, never binaries. A caller
// stages CI artifacts or the addon prebuild into one or more directories and
// passes them with --source. No download URL is invented here, and this script
// never performs network I/O.
//
// Usage:
//   node scripts/fetch-qt.mjs --list
//   node scripts/fetch-qt.mjs --source <staging-dir> [--source <dir> ...]
//   node scripts/fetch-qt.mjs --check [--cache <dir>]
//
// Exit codes: 0 success, 1 missing/mismatched artifact, 2 usage or lock error.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DEFAULT_LOCK = path.join(ROOT, 'scripts', 'qt-artifacts.lock.json');
const DEFAULT_CACHE = path.join(ROOT, 'vendor', 'qt');
const SHA256 = /^[0-9a-f]{64}$/;
const COMMIT = /^[0-9a-f]{40}$/;
const KINDS = new Set(['archive', 'app', 'addon', 'plugin']);
const FORMATS = new Set(['tar.gz', 'zip', 'nsis', 'elf', 'pe']);
const AVAILABILITY = new Set(['ci-artifact']);
const PLATFORM_STATUS = new Set(['verified', 'unavailable']);

class UsageError extends Error {}

function fail(message, code = 1) {
  process.stderr.write(`fetch-qt: error: ${message}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const options = {
    sources: [],
    cache: DEFAULT_CACHE,
    lock: DEFAULT_LOCK,
    platform: null,
    kind: null,
    check: false,
    list: false,
    force: false,
    help: false,
    explicitSource: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const takeValue = (name) => {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new UsageError(`${name} requires a value`);
      }
      index += 1;
      return value;
    };
    if (arg === '--source') {
      options.sources.push(takeValue(arg));
      options.explicitSource = true;
    } else if (arg.startsWith('--source=')) {
      options.sources.push(arg.slice('--source='.length));
      options.explicitSource = true;
    }
    else if (arg === '--cache') options.cache = takeValue(arg);
    else if (arg.startsWith('--cache=')) options.cache = arg.slice('--cache='.length);
    else if (arg === '--lock') options.lock = takeValue(arg);
    else if (arg.startsWith('--lock=')) options.lock = arg.slice('--lock='.length);
    else if (arg === '--platform') options.platform = takeValue(arg);
    else if (arg.startsWith('--platform=')) options.platform = arg.slice('--platform='.length);
    else if (arg === '--kind') options.kind = takeValue(arg);
    else if (arg.startsWith('--kind=')) options.kind = arg.slice('--kind='.length);
    else if (arg === '--check') options.check = true;
    else if (arg === '--list') options.list = true;
    else if (arg === '--force') options.force = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new UsageError(`unknown argument: ${arg}`);
  }
  const envSources = (process.env.DSH_QT_ARTIFACT_SOURCE ?? '')
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter(Boolean);
  options.sources.unshift(...envSources);
  if (options.kind !== null && !KINDS.has(options.kind)) {
    throw new UsageError(`unknown kind: ${options.kind}`);
  }
  return options;
}

function usage() {
  process.stdout.write(`Usage: node scripts/fetch-qt.mjs [options]

  --source DIR      Directory holding staged artifacts (repeatable).
                    Expected layout: <DIR>/<artifactName>/<stagedPath>.
  --cache DIR       Cache root (default: dsh-desktop/vendor/qt).
  --lock FILE       Alternate lock file (default: scripts/qt-artifacts.lock.json).
  --platform NAME   Only fetch one platform, for example linux-x64.
  --kind KIND       Only fetch archive, app, addon, or plugin.
  --check           Verify only the cache; do not read sources.
  --list            Print the lock matrix without touching the cache.
  --force           Replace a valid cache entry from --source.
  --help            Print this help.

DSH_QT_ARTIFACT_SOURCE may list source directories separated by the host
path delimiter. The script never downloads anything and never executes an
artifact.
`);
}

function readJson(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new UsageError(`cannot read lock file ${file}: ${error.code ?? error.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new UsageError(`lock file is not valid JSON: ${error.message}`);
  }
}

function assertRelative(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new UsageError(`${label} must be a non-empty string`);
  }
  if (path.isAbsolute(value) || value.includes('\0')) {
    throw new UsageError(`${label} must be relative: ${value}`);
  }
  const segments = value.split(/[\\/]/);
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new UsageError(`${label} contains an unsafe path segment: ${value}`);
  }
}

function assertBasename(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new UsageError(`${label} must be a non-empty string`);
  }
  if (path.basename(value) !== value || value.includes('/') || value.includes('\\')) {
    throw new UsageError(`${label} must be a plain file name: ${value}`);
  }
}

function validateLock(lock) {
  if (lock === null || typeof lock !== 'object') throw new UsageError('lock must be an object');
  if (lock.schemaVersion !== 1) throw new UsageError('lock schemaVersion must be 1');
  const provenance = lock.provenance;
  if (provenance === null || typeof provenance !== 'object') {
    throw new UsageError('lock provenance is required');
  }
  for (const key of ['appCommit', 'addonCommit']) {
    if (!COMMIT.test(provenance[key] ?? '')) {
      throw new UsageError(`provenance.${key} must be a 40-character lowercase commit`);
    }
  }
  if (provenance.pluginRun !== undefined && !Number.isInteger(provenance.pluginRun)) {
    throw new UsageError('provenance.pluginRun must be a workflow run id');
  }
  if (provenance.pluginAppCommit !== undefined && !COMMIT.test(provenance.pluginAppCommit)) {
    throw new UsageError('provenance.pluginAppCommit must be a 40-character lowercase commit');
  }
  if (typeof provenance.appRepository !== 'string' || !provenance.appRepository.includes('/')) {
    throw new UsageError('provenance.appRepository must be owner/name');
  }
  if (typeof provenance.addonRepository !== 'string' || !provenance.addonRepository.includes('/')) {
    throw new UsageError('provenance.addonRepository must be owner/name');
  }
  if (!Number.isInteger(provenance.testRun) || !Number.isInteger(provenance.buildRun)) {
    throw new UsageError('provenance.testRun and provenance.buildRun must be workflow run ids');
  }
  if (lock.platforms === null || typeof lock.platforms !== 'object' || Array.isArray(lock.platforms)) {
    throw new UsageError('lock platforms must be an object');
  }
  for (const [name, platform] of Object.entries(lock.platforms)) {
    if (platform === null || typeof platform !== 'object') {
      throw new UsageError(`platforms.${name} must be an object`);
    }
    if (!PLATFORM_STATUS.has(platform.status)) {
      throw new UsageError(`platforms.${name}.status is invalid`);
    }
    if (platform.status === 'unavailable' && typeof platform.reason !== 'string') {
      throw new UsageError(`platforms.${name}.reason is required when unavailable`);
    }
  }
  if (!Array.isArray(lock.artifacts) || lock.artifacts.length === 0) {
    throw new UsageError('lock artifacts must be a non-empty array');
  }
  const ids = new Set();
  const targets = new Set();
  let hasPlugin = false;
  for (const artifact of lock.artifacts) {
    if (artifact === null || typeof artifact !== 'object') {
      throw new UsageError('artifact entries must be objects');
    }
    assertBasename(artifact.id, 'artifact.id');
    assertBasename(artifact.file, `${artifact.id}.file`);
    if (ids.has(artifact.id)) throw new UsageError(`duplicate artifact id: ${artifact.id}`);
    ids.add(artifact.id);
    if (!Object.hasOwn(lock.platforms, artifact.platform)) {
      throw new UsageError(`${artifact.id}.platform is not declared in platforms`);
    }
    if (!KINDS.has(artifact.kind)) throw new UsageError(`${artifact.id}.kind is invalid`);
    if (!FORMATS.has(artifact.format)) throw new UsageError(`${artifact.id}.format is invalid`);
    if (!AVAILABILITY.has(artifact.availability)) {
      throw new UsageError(`${artifact.id}.availability is invalid`);
    }
    assertBasename(artifact.artifactName, `${artifact.id}.artifactName`);
    assertRelative(artifact.stagedPath, `${artifact.id}.stagedPath`);
    if (!Number.isSafeInteger(artifact.size) || artifact.size <= 0) {
      throw new UsageError(`${artifact.id}.size must be a positive integer`);
    }
    if (!SHA256.test(artifact.sha256 ?? '')) {
      throw new UsageError(`${artifact.id}.sha256 must be a 64-character lowercase digest`);
    }
    const origin = artifact.origin;
    if (origin === null || typeof origin !== 'object') {
      throw new UsageError(`${artifact.id}.origin is required`);
    }
    if (!['test', 'build', 'plugin'].includes(origin.run)) {
      throw new UsageError(`${artifact.id}.origin.run must be test, build, or plugin`);
    }
    if (artifact.kind === 'plugin') {
      hasPlugin = true;
      if (origin.run !== 'plugin') {
        throw new UsageError(`${artifact.id}.origin.run must be plugin for a plugin artifact`);
      }
    } else if (origin.run === 'plugin') {
      throw new UsageError(`${artifact.id}.origin.run=plugin requires kind=plugin`);
    }
    const expectedRun = provenance[`${origin.run}Run`];
    if (origin.runId !== expectedRun) {
      throw new UsageError(`${artifact.id}.origin.runId does not match provenance.${origin.run}Run`);
    }
    if (!Number.isInteger(origin.artifactId) || origin.artifactId <= 0) {
      throw new UsageError(`${artifact.id}.origin.artifactId must be a positive integer`);
    }
    const target = `${artifact.platform}/${artifact.kind}/${artifact.file}`;
    if (targets.has(target)) throw new UsageError(`duplicate cache path: ${target}`);
    targets.add(target);
  }
  if (hasPlugin && !COMMIT.test(provenance.pluginAppCommit ?? '')) {
    throw new UsageError('provenance.pluginAppCommit is required for plugin artifacts');
  }
  return lock;
}

function sha256File(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let count;
    while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, count));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function inspect(file, artifact) {
  let stat;
  try {
    stat = fs.lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return { ok: false, reason: 'missing' };
    throw error;
  }
  if (stat.isSymbolicLink()) return { ok: false, reason: 'symlink' };
  if (!stat.isFile()) return { ok: false, reason: 'not a regular file' };
  if (stat.size !== artifact.size) {
    return { ok: false, reason: `size ${stat.size} != ${artifact.size}` };
  }
  const digest = sha256File(file);
  if (digest !== artifact.sha256) {
    return { ok: false, reason: `sha256 ${digest} != ${artifact.sha256}` };
  }
  return { ok: true, reason: null };
}

function containerProblem(file, artifact) {
  const fd = fs.openSync(file, 'r');
  const header = Buffer.alloc(8);
  let count = 0;
  try {
    count = fs.readSync(fd, header, 0, header.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  const bytes = header.subarray(0, count);
  if (artifact.format === 'tar.gz') {
    if (bytes.length < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) return 'not a gzip stream';
    return null;
  }
  if (artifact.format === 'zip') {
    if (bytes.length < 2 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) return 'not a ZIP container';
    return null;
  }
  if (artifact.format === 'nsis' || artifact.format === 'pe') {
    if (bytes.length < 2 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return 'not a PE/MZ executable';
    return null;
  }
  if (artifact.format === 'elf') {
    if (bytes.length < 4 || bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46) {
      return 'not an ELF executable';
    }
    return null;
  }
  return `unknown format ${artifact.format}`;
}

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative !== '' && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative);
}

function cachePath(cacheRoot, artifact) {
  return path.join(cacheRoot, artifact.platform, artifact.kind, artifact.file);
}

function prepareCache(cacheDir) {
  const resolved = path.resolve(cacheDir);
  if (fs.existsSync(resolved)) {
    const stat = fs.lstatSync(resolved);
    if (stat.isSymbolicLink()) throw new UsageError(`cache directory must not be a symlink: ${resolved}`);
    if (!stat.isDirectory()) throw new UsageError(`cache path is not a directory: ${resolved}`);
  } else {
    fs.mkdirSync(resolved, { recursive: true });
  }
  return fs.realpathSync(resolved);
}

function prepareTarget(cacheRoot, artifact) {
  const target = cachePath(cacheRoot, artifact);
  const parent = path.dirname(target);
  fs.mkdirSync(parent, { recursive: true });
  const realParent = fs.realpathSync(parent);
  if (!inside(cacheRoot, realParent)) {
    throw new UsageError(`cache target escapes the cache root: ${target}`);
  }
  return target;
}

function sourceCandidates(sources, artifact) {
  const candidates = [];
  for (const source of sources) {
    const resolved = path.resolve(source);
    let root;
    try {
      root = fs.realpathSync(resolved);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw new UsageError(`cannot resolve source ${source}: ${error.message}`);
    }
    if (!fs.statSync(root).isDirectory()) throw new UsageError(`source is not a directory: ${root}`);
    const candidate = path.join(root, artifact.artifactName, artifact.stagedPath);
    if (!fs.existsSync(candidate)) continue;
    const stat = fs.lstatSync(candidate);
    if (stat.isSymbolicLink()) {
      candidates.push({ file: candidate, reason: 'symlink' });
      continue;
    }
    if (!stat.isFile()) {
      candidates.push({ file: candidate, reason: 'not a regular file' });
      continue;
    }
    const realCandidate = fs.realpathSync(candidate);
    if (!inside(root, realCandidate)) {
      candidates.push({ file: candidate, reason: 'escapes the source directory' });
      continue;
    }
    candidates.push({ file: realCandidate, reason: null });
  }
  return candidates;
}

function copyVerified(candidate, target, artifact) {
  const temporary = path.join(
    path.dirname(target),
    `.fetch-qt-${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  try {
    fs.copyFileSync(candidate, temporary, fs.constants.COPYFILE_EXCL);
    if (artifact.kind === 'app' && process.platform !== 'win32') fs.chmodSync(temporary, 0o755);
    const verified = inspect(temporary, artifact);
    if (!verified.ok) throw new Error(`copied bytes failed verification: ${verified.reason}`);
    const problem = containerProblem(temporary, artifact);
    if (problem !== null) throw new Error(`copied bytes are not a valid ${artifact.format}: ${problem}`);
    if (fs.existsSync(target)) fs.rmSync(target, { force: true });
    fs.renameSync(temporary, target);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function fetchOne(cacheRoot, sources, artifact, force) {
  const target = prepareTarget(cacheRoot, artifact);
  const current = inspect(target, artifact);
  if (current.ok && !force) {
    process.stdout.write(`fetch-qt: cache hit ${artifact.id} -> ${target}\n`);
    return;
  }
  if (current.ok && force) process.stdout.write(`fetch-qt: refreshing ${artifact.id} (--force)\n`);
  else if (current.reason !== 'missing') process.stdout.write(`fetch-qt: cache invalid ${artifact.id}: ${current.reason}\n`);

  const candidates = sourceCandidates(sources, artifact);
  if (candidates.length === 0) {
    throw new Error(`no staged source found for ${artifact.id} (${artifact.artifactName}/${artifact.stagedPath})`);
  }
  const rejected = [];
  for (const candidate of candidates) {
    if (candidate.reason !== null) {
      rejected.push(`${candidate.file}: ${candidate.reason}`);
      continue;
    }
    const verified = inspect(candidate.file, artifact);
    if (!verified.ok) {
      rejected.push(`${candidate.file}: ${verified.reason}`);
      continue;
    }
    const problem = containerProblem(candidate.file, artifact);
    if (problem !== null) {
      rejected.push(`${candidate.file}: not a valid ${artifact.format}: ${problem}`);
      continue;
    }
    copyVerified(candidate.file, target, artifact);
    process.stdout.write(`fetch-qt: cached ${artifact.id} -> ${target}\n`);
    return;
  }
  throw new Error(`staged artifact rejected for ${artifact.id}: ${rejected.join('; ')}`);
}

function checkOne(cacheRoot, artifact) {
  const target = cachePath(cacheRoot, artifact);
  const result = inspect(target, artifact);
  if (!result.ok) {
    process.stdout.write(`fetch-qt: check FAILED ${artifact.id}: ${result.reason}\n`);
    return false;
  }
  const problem = containerProblem(target, artifact);
  if (problem !== null) {
    process.stdout.write(`fetch-qt: check FAILED ${artifact.id}: ${problem}\n`);
    return false;
  }
  process.stdout.write(`fetch-qt: check ok ${artifact.id}\n`);
  return true;
}

function listLock(lock, artifacts) {
  process.stdout.write(`fetch-qt: app ${lock.provenance.appRepository}@${lock.provenance.appCommit}\n`);
  process.stdout.write(`fetch-qt: addon ${lock.provenance.addonRepository}@${lock.provenance.addonCommit}\n`);
  process.stdout.write(`fetch-qt: runs test=${lock.provenance.testRun} build=${lock.provenance.buildRun}${lock.provenance.pluginRun === undefined ? '' : ` plugin=${lock.provenance.pluginRun}`}\n`);
  for (const [name, platform] of Object.entries(lock.platforms)) {
    process.stdout.write(`platform ${name}: ${platform.status}${platform.reason === null ? '' : ` (${platform.reason})`}\n`);
  }
  for (const artifact of artifacts) {
    process.stdout.write(
      `artifact ${artifact.id} platform=${artifact.platform} kind=${artifact.kind} `
      + `format=${artifact.format} size=${artifact.size} sha256=${artifact.sha256} `
      + `availability=${artifact.availability}\n`,
    );
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    usage();
    return;
  }
  if (options.list && options.check) {
    throw new UsageError('--list cannot be combined with --check');
  }
  if (options.list && options.force) {
    throw new UsageError('--list cannot be combined with --force');
  }
  if (options.check && options.explicitSource) {
    throw new UsageError('--check verifies the cache only; do not pass --source');
  }
  const lock = validateLock(readJson(options.lock));
  const artifacts = lock.artifacts.filter((artifact) => (
    (options.platform === null || artifact.platform === options.platform)
    && (options.kind === null || artifact.kind === options.kind)
  ));
  if (artifacts.length === 0) {
    throw new UsageError('no artifact matches the selected platform/kind');
  }
  if (options.platform !== null && !Object.hasOwn(lock.platforms, options.platform)) {
    throw new UsageError(`unknown platform: ${options.platform}`);
  }
  if (options.list) {
    listLock(lock, artifacts);
    return;
  }
  const cacheRoot = prepareCache(options.cache);
  if (options.check) {
    const failures = artifacts.filter((artifact) => !checkOne(cacheRoot, artifact));
    if (failures.length > 0) process.exit(1);
    return;
  }
  for (const artifact of artifacts) {
    fetchOne(cacheRoot, options.sources, artifact, options.force);
  }
}

try {
  main();
} catch (error) {
  if (error instanceof UsageError) fail(error.message, 2);
  fail(error instanceof Error ? error.message : String(error), 1);
}