// Unit and staging tests for scripts/fetch-qt.mjs.
//
// The real-artifact case is opt-in: set DSH_QT_ARTIFACT_SOURCE to a staging
// directory containing <artifactName>/<stagedPath> for the lock entries. CI
// artifacts are ephemeral, so the committed test uses synthetic files with the
// same schema and only executes containers that the script itself defines.

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'scripts', 'fetch-qt.mjs');
const LOCK = path.join(ROOT, 'scripts', 'qt-artifacts.lock.json');
const TMP_ROOT = path.join(ROOT, 'tests', '.tmp-fetch-qt');

function makeTemp(t, name) {
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  const dir = fs.mkdtempSync(path.join(TMP_ROOT, `${name}-`));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function gzipBytes(text = 'x') {
  return Buffer.concat([Buffer.from([0x1f, 0x8b, 0x08, 0x00]), Buffer.from(text)]);
}

function writeFile(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}

function lockFor(artifact) {
  return {
    schemaVersion: 1,
    provenance: {
      appRepository: 'lbn2011/dsh-qt-app',
      appCommit: '43d15d59ebea6b6b075f014f93f72b403ff2bbd1',
      appVersion: '0.1.0',
      addonRepository: 'lbn2011/dsh-qt-napi',
      addonCommit: '87084a6901297a4fe9af997d4b8cdf9d829b0f67',
      testRun: 45432445005,
      buildRun: 45432444889,
    },
    platforms: {
      'linux-x64': { status: 'verified', reason: null },
      'windows-x64': { status: 'verified', reason: null },
      'macos-arm64': {
        status: 'unavailable',
        reason: 'macOS jobs were cancelled before any step; no artifact evidence.',
      },
    },
    artifacts: [{
      id: artifact.id ?? 'fixture-archive',
      platform: artifact.platform ?? 'linux-x64',
      kind: artifact.kind ?? 'archive',
      format: artifact.format ?? 'tar.gz',
      file: artifact.file ?? 'fixture.tar.gz',
      stagedPath: artifact.stagedPath ?? 'fixture.tar.gz',
      artifactName: artifact.artifactName ?? 'fixture-package',
      availability: 'ci-artifact',
      size: artifact.size,
      sha256: artifact.sha256,
      origin: {
        run: artifact.run ?? 'test',
        runId: artifact.run === 'build' ? 45432444889 : 45432445005,
        artifactId: 14940270793,
      },
    }],
  };
}

function run(args, options = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...options.env },
    timeout: 60_000,
  });
}

function writeLock(dir, artifact) {
  const file = path.join(dir, 'lock.json');
  fs.writeFileSync(file, `${JSON.stringify(lockFor(artifact), null, 2)}\n`);
  return file;
}

function writeSource(dir, artifact, bytes) {
  const artifactName = artifact.artifactName ?? 'fixture-package';
  const stagedPath = artifact.stagedPath ?? 'fixture.tar.gz';
  writeFile(path.join(dir, artifactName, stagedPath), bytes);
}

test('list prints the matrix and marks macOS unavailable without reading sources', (t) => {
  const dir = makeTemp(t, 'list');
  const result = run(['--list', '--cache', path.join(dir, 'cache')]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /platform macos-arm64: unavailable/);
  assert.match(result.stdout, /artifact linux-x64-archive-tar-gz/);
  assert.doesNotMatch(result.stdout, /https?:\/\//);
  assert.equal(fs.existsSync(path.join(dir, 'cache')), false);

  const windows = run(['--list', '--platform', 'windows-x64', '--cache', path.join(dir, 'cache')]);
  assert.equal(windows.status, 0, windows.stderr);
  assert.match(windows.stdout, /artifact windows-x64-archive-zip/);
  assert.doesNotMatch(windows.stdout, /artifact linux-x64-/);
});

test('fetch writes the cache and a second run reuses it without a source', (t) => {
  const dir = makeTemp(t, 'reuse');
  const bytes = gzipBytes('payload');
  const artifact = {
    size: bytes.length,
    sha256: sha256(bytes),
    file: 'fixture.tar.gz',
    stagedPath: 'fixture.tar.gz',
    artifactName: 'fixture-package',
  };
  const lock = writeLock(dir, artifact);
  const source = path.join(dir, 'source');
  const cache = path.join(dir, 'cache');
  writeSource(source, artifact, bytes);

  const first = run(['--lock', lock, '--source', source, '--cache', cache]);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(fs.readFileSync(path.join(cache, 'linux-x64', 'archive', 'fixture.tar.gz')).toString(), bytes.toString());

  const second = run(['--lock', lock, '--cache', cache]);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /cache hit fixture-archive/);

  const check = run(['--lock', lock, '--cache', cache, '--check']);
  assert.equal(check.status, 0, check.stderr);
  assert.match(check.stdout, /check ok fixture-archive/);
});

test('a bad source checksum is rejected and does not replace a good cache', (t) => {
  const dir = makeTemp(t, 'bad-source');
  const good = gzipBytes('good');
  const bad = Buffer.from(good);
  bad[bad.length - 1] ^= 0xff;
  const artifact = {
    size: good.length,
    sha256: sha256(good),
    file: 'fixture.tar.gz',
    stagedPath: 'fixture.tar.gz',
    artifactName: 'fixture-package',
  };
  const lock = writeLock(dir, artifact);
  const goodSource = path.join(dir, 'good-source');
  const badSource = path.join(dir, 'bad-source');
  const cache = path.join(dir, 'cache');
  writeSource(goodSource, artifact, good);
  assert.equal(run(['--lock', lock, '--source', goodSource, '--cache', cache]).status, 0);

  const original = fs.readFileSync(path.join(cache, 'linux-x64', 'archive', 'fixture.tar.gz'));
  writeSource(badSource, artifact, bad);
  const forced = run(['--lock', lock, '--source', badSource, '--cache', cache, '--force']);
  assert.equal(forced.status, 1);
  assert.match(forced.stderr, /staged artifact rejected/);
  assert.match(forced.stderr, /sha256/);
  assert.deepEqual(fs.readFileSync(path.join(cache, 'linux-x64', 'archive', 'fixture.tar.gz')), original);
});

test('cache tampering is detected by --check', (t) => {
  const dir = makeTemp(t, 'tamper');
  const bytes = gzipBytes('tamper');
  const artifact = { size: bytes.length, sha256: sha256(bytes) };
  const lock = writeLock(dir, artifact);
  const source = path.join(dir, 'source');
  const cache = path.join(dir, 'cache');
  writeSource(source, artifact, bytes);
  assert.equal(run(['--lock', lock, '--source', source, '--cache', cache]).status, 0);

  const cached = path.join(cache, 'linux-x64', 'archive', 'fixture.tar.gz');
  fs.appendFileSync(cached, Buffer.from('!'));
  const check = run(['--lock', lock, '--cache', cache, '--check']);
  assert.equal(check.status, 1);
  assert.match(check.stdout, /check FAILED fixture-archive: size/);
});

test('bytes with a matching hash but the wrong container magic are rejected', (t) => {
  const dir = makeTemp(t, 'magic');
  const bytes = Buffer.from('this is not a gzip stream');
  const artifact = {
    size: bytes.length,
    sha256: sha256(bytes),
    file: 'fixture.tar.gz',
    stagedPath: 'fixture.tar.gz',
    artifactName: 'fixture-package',
  };
  const lock = writeLock(dir, artifact);
  const source = path.join(dir, 'source');
  const cache = path.join(dir, 'cache');
  writeSource(source, artifact, bytes);
  const result = run(['--lock', lock, '--source', source, '--cache', cache]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not a valid tar\.gz: not a gzip stream/);
  assert.equal(fs.existsSync(path.join(cache, 'linux-x64', 'archive', 'fixture.tar.gz')), false);
});

test('symlinked source entries are rejected', (t) => {
  if (process.platform === 'win32') {
    t.skip('symlink creation needs privileges on Windows');
    return;
  }
  const dir = makeTemp(t, 'symlink');
  const bytes = gzipBytes('symlink');
  const artifact = {
    size: bytes.length,
    sha256: sha256(bytes),
    file: 'fixture.tar.gz',
    stagedPath: 'fixture.tar.gz',
    artifactName: 'fixture-package',
  };
  const lock = writeLock(dir, artifact);
  const source = path.join(dir, 'source');
  const outside = path.join(dir, 'outside.tar.gz');
  fs.writeFileSync(outside, bytes);
  fs.mkdirSync(path.join(source, artifact.artifactName), { recursive: true });
  fs.symlinkSync(outside, path.join(source, artifact.artifactName, artifact.stagedPath));
  const result = run(['--lock', lock, '--source', source, '--cache', path.join(dir, 'cache')]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /symlink/);
});

test('a lock with path traversal is rejected before touching the cache', (t) => {
  const dir = makeTemp(t, 'traversal');
  const bytes = gzipBytes('traversal');
  const artifact = {
    size: bytes.length,
    sha256: sha256(bytes),
    stagedPath: '../escape.tar.gz',
    artifactName: 'fixture-package',
  };
  const lock = writeLock(dir, artifact);
  const result = run(['--lock', lock, '--cache', path.join(dir, 'cache')]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unsafe path segment/);
  assert.equal(fs.existsSync(path.join(dir, 'cache')), false);
});

test('an unknown option is a usage error', () => {
  const result = run(['--bogus']);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown argument: --bogus/);
});

test('real staged artifacts match the committed lock', { skip: process.env.DSH_QT_ARTIFACT_SOURCE ? false : 'set DSH_QT_ARTIFACT_SOURCE to run' }, (t) => {
  const source = process.env.DSH_QT_ARTIFACT_SOURCE;
  const dir = makeTemp(t, 'real');
  const cache = path.join(dir, 'cache');
  const fetched = run(['--lock', LOCK, '--source', source, '--cache', cache]);
  assert.equal(fetched.status, 0, fetched.stderr);
  const lock = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
  for (const artifact of lock.artifacts) {
    const file = path.join(cache, artifact.platform, artifact.kind, artifact.file);
    assert.equal(fs.statSync(file).size, artifact.size, artifact.id);
    assert.equal(sha256(fs.readFileSync(file)), artifact.sha256, artifact.id);
  }
  const check = run(['--lock', LOCK, '--cache', cache, '--check']);
  assert.equal(check.status, 0, check.stderr);
});