/**
 * t188 — repeatable checks for the A/B probe that run on a host without Windows.
 *
 * They cannot prove anything about Windows window semantics. What they do prove
 * is that the probe is what it claims to be: one fixed spawn shape taken from
 * the delivered launcher, one variable, a classifier that reads class names and
 * owning pids, redaction that removes local paths and secrets, and a record
 * shape that survives a real child process.
 *
 *   node --test reports/t188-evidence/first-window-ab.selfcheck.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PROBE_SCHEMA_VERSION,
  armSpawnOptions,
  classifyWindows,
  optionsDifferOnlyInWindowsHide,
  redactLine,
  redactPath,
  relevantPids,
  runEnumerator,
} from './first-window-ab.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROBE = join(HERE, 'first-window-ab.mjs');

test('the two arms differ in exactly one property: windowsHide', () => {
  const base = {
    cwd: '/work/inst',
    env: { QT_PLUGIN_PATH: '/work/inst/app/plugins' },
    parentEnv: { PATH: '/usr/bin', HOME: '/home/user' },
  };
  const arms = armSpawnOptions(base);
  assert.equal(optionsDifferOnlyInWindowsHide(arms.hide, arms.show), true);
  assert.equal(arms.hide.windowsHide, true);
  assert.equal(arms.show.windowsHide, false);
  assert.equal(optionsDifferOnlyInWindowsHide(arms.hide, arms.omit), true);
  assert.equal(Object.hasOwn(arms.omit, 'windowsHide'), false);
});

test('the spawn shape is the delivered launcher shape', () => {
  const arms = armSpawnOptions({ cwd: '/work/inst', env: { A: '1' }, parentEnv: { PATH: '/usr/bin' } });
  assert.deepEqual(arms.hide.stdio, ['pipe', 'pipe', 'pipe']);
  assert.equal(arms.hide.cwd, '/work/inst');
  assert.equal(arms.hide.env.PATH, '/usr/bin', 'parent environment is inherited');
  assert.equal(arms.hide.env.A, '1', 'the Qt environment is layered on top');
});

test('changing the environment would break the single-variable claim', () => {
  const left = armSpawnOptions({ cwd: '/w', env: { A: '1' }, parentEnv: {} }).hide;
  const right = armSpawnOptions({ cwd: '/w', env: { A: '2' }, parentEnv: {} }).show;
  assert.equal(optionsDifferOnlyInWindowsHide(left, right), false);
});

test('classification reads class name and owning pid, and keeps hidden windows', () => {
  const windows = [
    { hwnd: '1', pid: 100, className: 'Qt652QWindowIcon', title: 'EAC', visible: true },
    { hwnd: '2', pid: 100, className: 'Intermediate D3D Window', title: '', visible: false },
    { hwnd: '3', pid: 200, processName: 'conhost.exe', className: 'ConsoleWindowClass', title: 'EAC', visible: true },
    { hwnd: '4', pid: 999, className: 'Progman', title: 'Program Manager', visible: true },
    { hwnd: '5', pid: 100, className: 'Qt652QWindowIcon', title: 'hidden', visible: false },
  ];
  const groups = classifyWindows(windows, { childPid: 100, pids: new Set([100, 200]) });
  assert.deepEqual(groups.qtMain.map((w) => w.hwnd), ['1', '5']);
  assert.deepEqual(groups.qtAux.map((w) => w.hwnd), ['2']);
  assert.deepEqual(groups.console.map((w) => w.hwnd), ['3']);
  assert.equal(groups.qtMain.some((w) => w.visible === false), true, 'a hidden Qt window must still be reported');
});

test('a window the child owns with an unknown class is still the Qt window', () => {
  const groups = classifyWindows([{ hwnd: '7', pid: 42, className: 'SomeFutureClass', visible: false }], { childPid: 42 });
  assert.deepEqual(groups.qtMain.map((w) => w.hwnd), ['7']);
});

test('console hosts are pulled into the reported pid set', () => {
  const pids = relevantPids({ processes: [{ pid: 5, name: 'conhost.exe' }, { pid: 6, name: 'node.exe' }] }, 6);
  assert.equal(pids.has(5), true);
  assert.equal(pids.has(6), true);
});

test('redaction removes local roots, user names, tokens and long hex', () => {
  const line = redactLine('open /home/user/app/qml/main.qml failed token=abc123 deadbeefdeadbeefdeadbeefdeadbeef', {
    roots: ['/home/user'],
  });
  assert.equal(line.includes('/home/user'), false);
  assert.equal(line.includes('abc123'), false);
  assert.match(line, /<path>/);
  assert.match(line, /token=<redacted>/);
  assert.match(line, /<hex>/);
  assert.equal(redactLine('C:\\Users\\alice\\AppData\\Roaming', { roots: [] }), 'C:\\Users\\<user>\\AppData\\Roaming');
  assert.equal(redactLine('x'.repeat(1000), { roots: [] }).length, 401);
});

test('path redaction keeps values the probe itself supplied', () => {
  assert.equal(redactPath('/home/user/work/app', { roots: ['/home/user'] }), '<path>/work/app');
  assert.equal(redactPath('token=abc', { roots: [] }), 'token=abc', 'argv and env are not secret-scrubbed');
});

test('the enumerator reports its absence instead of inventing evidence', () => {
  const offline = runEnumerator({ rootPid: 1, platform: 'linux' });
  assert.equal(offline.available, false);
  assert.equal(offline.reason, 'not-windows');
  const missingScript = runEnumerator({ rootPid: 1, platform: 'win32', scriptPath: '/nope/missing.ps1' });
  assert.equal(missingScript.available, false);
  assert.equal(missingScript.reason, 'enumerator-missing');
});

test('a real child is spawned twice with identical options except windowsHide', () => {
  const dir = mkdtempSync(join(tmpdir(), 't188-selfcheck-'));
  const out = join(dir, 'record.json');
  try {
    const result = spawnSync(process.execPath, [
      PROBE,
      '--child-mode', 'fake',
      '--hold-ms', '700',
      '--interval-ms', '100',
      '--grace-ms', '2000',
      '--out', out,
    ], { encoding: 'utf8', timeout: 60_000 });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(out), true);

    const payload = JSON.parse(readFileSync(out, 'utf8'));
    assert.equal(payload.schemaVersion, PROBE_SCHEMA_VERSION);
    assert.equal(payload.plan.invariant, 'arms differ only in windowsHide');
    assert.equal(payload.arms.length, 2);

    const [hideArm, showArm] = payload.arms;
    assert.equal(hideArm.windowsHide, true);
    assert.equal(showArm.windowsHide, false);
    assert.deepEqual(hideArm.argv, showArm.argv, 'argv is held fixed');
    assert.equal(hideArm.cwd, showArm.cwd);
    assert.deepEqual(hideArm.envOverrides, showArm.envOverrides);
    assert.deepEqual(hideArm.stdio, showArm.stdio);

    for (const arm of payload.arms) {
      assert.equal(arm.child.exitCode, 7, 'the child exit code is recorded, not swallowed');
      assert.equal(arm.child.killed, false);
      assert.deepEqual(arm.stderr.lines, [
        'qt: could not load the platform plugin from <path>\\plugins',
        'qt: token=<redacted>',
      ]);
      assert.match(arm.stdout.head, /fake-qt: started/);
      assert.equal(arm.enumerator.available, false);
      assert.equal(arm.enumerator.reason, 'not-windows');
      assert.equal(arm.firstSeen.qtMain, null);
    }
    assert.equal(payload.verdicts.length, 2);
    assert.equal(payload.verdicts[0].enumeratorAvailable, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('--require-enumerator fails loudly when nothing could be observed', () => {
  const dir = mkdtempSync(join(tmpdir(), 't188-selfcheck-'));
  try {
    const result = spawnSync(process.execPath, [
      PROBE,
      '--child-mode', 'fake',
      '--hold-ms', '500',
      '--interval-ms', '100',
      '--grace-ms', '1500',
      '--require-enumerator',
      '--out', join(dir, 'record.json'),
    ], { encoding: 'utf8', timeout: 60_000 });
    assert.equal(result.status, 3, result.stderr);
    assert.match(result.stderr, /enumerator unavailable/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a missing executable is reported, not spawned', () => {
  const result = spawnSync(process.execPath, [PROBE, '--exe', '/nonexistent/qt-host', '--hold-ms', '100'], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(result.status, 4);
  assert.match(result.stderr, /executable not found/);
});
