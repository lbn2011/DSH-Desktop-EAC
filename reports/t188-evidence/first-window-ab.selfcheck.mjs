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
  mainWindowVerdict,
  responsiveness,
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

test('a window with an unknown class is recorded as unclassified, never as the main window', () => {
  const groups = classifyWindows([{ hwnd: '7', pid: 42, className: 'SomeFutureClass', visible: false }], {
    childPid: 42,
    processes: [{ pid: 42, parentPid: 1, name: 'node.exe', depth: 1 }],
  });
  assert.deepEqual(groups.qtMain, [], 'an unknown class must not be promoted to the Qt main window');
  assert.deepEqual(groups.unclassified.map((w) => w.hwnd), ['7']);
  assert.equal(groups.unclassified[0].reason, 'unknown-class');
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


// ------------------------------------------------------------------ t190
// The audit (reports/t189-windows-hide-semantics-audit.md §3) found that the
// first classifier treated "any window the child owns that is not a console
// class" as the Qt main window. These cases pin the corrected semantics: the
// main window is one exact class, owned by no one, in the probed process tree.

const TREE = [
  { pid: 42, parentPid: 1, name: 'node.exe', depth: 1 },
  { pid: 43, parentPid: 42, name: 'dsh.exe', depth: 2 },
  { pid: 44, parentPid: 43, name: 'dsh-qt-app.exe', depth: 3 },
];

const mainWindow = (overrides = {}) => ({
  hwnd: '10',
  pid: 44,
  className: 'Qt652QWindowIcon',
  title: 'EAC Qt',
  visible: true,
  ownerPid: 0,
  ...overrides,
});

test('a Qt tooltip is a helper window, not the main window', () => {
  const windows = [mainWindow({ hwnd: '10', visible: false }), mainWindow({ hwnd: '11', className: 'Qt652QWindowToolTip' })];
  const groups = classifyWindows(windows, { childPid: 42, processes: TREE });
  assert.deepEqual(groups.qtMain.map((w) => w.hwnd), ['10']);
  assert.deepEqual(groups.qtAux.map((w) => w.hwnd), ['11']);
  const verdict = mainWindowVerdict(windows, { childPid: 42, processes: TREE });
  assert.equal(verdict.state, 'hidden', 'a visible tooltip must not make the main window visible');
  assert.equal(verdict.count, 1);
});

test('the save-bits, popup and drag helpers are helper windows too', () => {
  const windows = [
    mainWindow({ hwnd: '20', visible: false }),
    mainWindow({ hwnd: '21', className: 'Qt652QWindowToolSaveBits' }),
    mainWindow({ hwnd: '22', className: 'Qt652QWindowPopupSaveBits' }),
    mainWindow({ hwnd: '23', className: 'Qt652QWindowDrag' }),
  ];
  const groups = classifyWindows(windows, { childPid: 42, processes: TREE });
  assert.deepEqual(groups.qtMain.map((w) => w.hwnd), ['20']);
  assert.deepEqual(groups.qtAux.map((w) => w.hwnd).sort(), ['21', '22', '23']);
});

test('IME and TSF windows are helper windows, not the main window', () => {
  const windows = [mainWindow({ hwnd: '30', visible: false }), mainWindow({ hwnd: '31', className: 'MSCTFIME UI' }), mainWindow({ hwnd: '32', className: 'IME' })];
  const groups = classifyWindows(windows, { childPid: 42, processes: TREE });
  assert.deepEqual(groups.qtMain.map((w) => w.hwnd), ['30']);
  assert.deepEqual(groups.qtAux.map((w) => w.hwnd).sort(), ['31', '32']);
  assert.equal(mainWindowVerdict(windows, { childPid: 42, processes: TREE }).state, 'hidden');
});

test('a Qt-looking window owned by another process is unclassified, not the main window', () => {
  const foreign = mainWindow({ hwnd: '40', pid: 999, processName: 'explorer.exe' });
  const groups = classifyWindows([mainWindow({ hwnd: '41', visible: false }), foreign], { childPid: 42, processes: TREE });
  assert.deepEqual(groups.qtMain.map((w) => w.hwnd), ['41']);
  assert.deepEqual(groups.unclassified.map((w) => w.hwnd), ['40']);
  assert.equal(groups.unclassified[0].reason, 'foreign-process');
});

test('the main window class is anchored: a longer Qt-ish class is not the main window', () => {
  const longer = mainWindow({ hwnd: '50', className: 'Qt652QWindowIconExtra' });
  const groups = classifyWindows([mainWindow({ hwnd: '51', visible: false }), longer], { childPid: 42, processes: TREE });
  assert.deepEqual(groups.qtMain.map((w) => w.hwnd), ['51']);
  assert.deepEqual(groups.qtAux.map((w) => w.hwnd), ['50']);
});

test('a main-class window that has an owner is not the top-level main window', () => {
  const owned = mainWindow({ hwnd: '60', ownerPid: 44, ownerHandle: '61' });
  const groups = classifyWindows([mainWindow({ hwnd: '61', visible: false }), owned], { childPid: 42, processes: TREE });
  assert.deepEqual(groups.qtMain.map((w) => w.hwnd), ['61']);
  assert.equal(groups.qtAux.some((w) => w.hwnd === '60'), true);
});

test('several main-window candidates are reported as uncertain, not as a verdict', () => {
  const windows = [mainWindow({ hwnd: '70' }), mainWindow({ hwnd: '71' })];
  const verdict = mainWindowVerdict(windows, { childPid: 42, processes: TREE });
  assert.equal(verdict.state, 'uncertain');
  assert.equal(verdict.count, 2);
  assert.deepEqual(verdict.candidates.map((w) => w.hwnd), ['70', '71']);
  assert.match(verdict.reason, /2 candidate/i);
});

test('no main window at all is absent, and a single hidden one is hidden', () => {
  const onlyAux = [mainWindow({ hwnd: '80', className: 'Qt652QWindowToolTip' })];
  assert.equal(mainWindowVerdict(onlyAux, { childPid: 42, processes: TREE }).state, 'absent');
  const hidden = [mainWindow({ hwnd: '81', visible: false })];
  assert.equal(mainWindowVerdict(hidden, { childPid: 42, processes: TREE }).state, 'hidden');
  const shown = [mainWindow({ hwnd: '82', visible: true })];
  assert.equal(mainWindowVerdict(shown, { childPid: 42, processes: TREE }).state, 'visible');
});

test('responsiveness is recorded separately and never claims the window painted', () => {
  const healthy = responsiveness({ hung: false, responsive: true });
  assert.deepEqual(healthy, { hung: false, responsive: true, painting: 'unknown' });
  const frozen = responsiveness({ hung: true, responsive: false });
  assert.deepEqual(frozen, { hung: true, responsive: false, painting: 'unknown' });
  const unknown = responsiveness({});
  assert.deepEqual(unknown, { hung: null, responsive: null, painting: 'unknown' });

  const frozenWindow = mainWindow({ hwnd: '90', visible: true, hung: true, responsive: false });
  const verdict = mainWindowVerdict([frozenWindow], { childPid: 42, processes: TREE });
  assert.equal(verdict.state, 'visible', 'visibility and responsiveness are independent facts');
  assert.deepEqual(verdict.candidates[0].responsiveness, { hung: true, responsive: false, painting: 'unknown' });
});

test('a window outside the probed process tree is never classified as Qt', () => {
  const groups = classifyWindows([mainWindow({ hwnd: '95', pid: 777 })], { childPid: 42, processes: TREE });
  assert.deepEqual(groups.qtMain, []);
  assert.deepEqual(groups.unclassified.map((w) => w.hwnd), ['95']);
});

test('the enumerator emits responsiveness bits, and the probe records the verdict', () => {
  const ps1 = readFileSync(join(HERE, 'enum-top-level-windows.ps1'), 'utf8');
  assert.match(ps1, /IsHungAppWindow/);
  assert.match(ps1, /SendMessageTimeout\(hWnd, 0x0000u/);
  assert.match(ps1, /hung\s+= \[bool\]\$w\.Hung/);
  assert.match(ps1, /responsive\s+= \[bool\]\$w\.Responsive/);
  assert.match(ps1, /schemaVersion = 2/, 'the window record gained fields, so its schema version moved');

  const probe = readFileSync(PROBE, 'utf8');
  assert.match(probe, /mainWindowVerdict\(snapshot\.windows/, 'the sampling loop must record the verdict, not only the groups');
  assert.match(probe, /unclassified: \[\]/, 'unclassified windows must reach the sample record');
});
