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
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_TREE_DEPTH,
  PROBE_SCHEMA_VERSION,
  armSpawnOptions,
  classifyWindows,
  mainWindowVerdict,
  ownerHandleOf,
  ownerIsAbsent,
  resolveAppPids,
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
    { hwnd: '1', pid: 100, className: 'Qt652QWindowIcon', title: 'EAC', visible: true, ownerHandle: '0' },
    { hwnd: '2', pid: 100, className: 'Intermediate D3D Window', title: '', visible: false, ownerHandle: '0' },
    { hwnd: '3', pid: 200, processName: 'conhost.exe', className: 'ConsoleWindowClass', title: 'EAC', visible: true, ownerHandle: '0' },
    { hwnd: '4', pid: 999, className: 'Progman', title: 'Program Manager', visible: true, ownerHandle: '0' },
    { hwnd: '5', pid: 100, className: 'Qt652QWindowIcon', title: 'hidden', visible: false, ownerHandle: '0' },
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
      '--enumerator', 'none',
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
      assert.equal(arm.enumerator.reason, 'disabled');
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
      '--enumerator', 'none',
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

// The probe directly spawns app PID 42. PID 43 is a helper, and PID 44
// is another same-name executable; neither descendant establishes app identity.
const TREE = [
  { pid: 42, parentPid: 1, name: 'dsh-qt-app.exe', depth: 0 },
  { pid: 43, parentPid: 42, name: 'qt-helper.exe', depth: 1 },
  { pid: 44, parentPid: 43, name: 'dsh-qt-app.exe', depth: 2 },
];

const mainWindow = (overrides = {}) => ({
  hwnd: '10',
  pid: 42,
  processName: 'dsh-qt-app.exe',
  className: 'Qt652QWindowIcon',
  title: 'EAC Qt',
  visible: true,
  ownerHandle: '0',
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
  const owned = mainWindow({ hwnd: '60', ownerPid: 43, ownerHandle: '61' });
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
  assert.match(ps1, /schemaVersion = 3/, 'the window record gained fields, so its schema version moved');

  const probe = readFileSync(PROBE, 'utf8');
  assert.match(probe, /mainWindowVerdict\(snapshot\.windows/, 'the sampling loop must record the verdict, not only the groups');
  assert.match(probe, /unclassified: \[\]/, 'unclassified windows must reach the sample record');
});

// ------------------------------------------------------------------ t194
// t193 (reports/t193-evidence/probe-identity-audit.mjs) showed that the t190
// probe still promoted windows it could not bind to the process it spawned, read
// the owner pid instead of the owner handle, and reported `absent` from a walk it
// had silently bounded. These cases pin the corrected semantics.

const PS1 = join(HERE, 'enum-top-level-windows.ps1');

test('the owner handle, not the owner pid, decides whether a window is top-level', () => {
  assert.equal(ownerHandleOf({ ownerHandle: '0' }), '0');
  assert.equal(ownerHandleOf({ ownerHandle: '328' }), '328');
  assert.equal(ownerHandleOf({ ownerHandle: '0x148' }), '328', 'a hex handle is normalised, not compared as text');
  assert.equal(ownerHandleOf({ ownerPid: 0 }), null, 'a missing handle is unknown, not "no owner"');
  assert.equal(ownerIsAbsent({ ownerHandle: '0' }), true);
  assert.equal(ownerIsAbsent({ ownerHandle: '328' }), false);
  assert.equal(ownerIsAbsent({ ownerPid: 0 }), false);

  // A window whose handle says it is owned stays out of qtMain even though the
  // owner pid is 0 (the owner window may belong to a dead process).
  const ownedByDeadWindow = mainWindow({ hwnd: '100', ownerHandle: '328' });
  const groups = classifyWindows([ownedByDeadWindow], { childPid: 42, processes: TREE });
  assert.deepEqual(groups.qtMain, []);
  assert.equal(groups.qtAux[0].reason, 'owned-window');
});

test('a main-class window with no owner field is not promoted', () => {
  const noHandle = mainWindow({ hwnd: '101' });
  delete noHandle.ownerHandle;
  const groups = classifyWindows([noHandle], { childPid: 42, processes: TREE });
  assert.deepEqual(groups.qtMain, []);
  assert.equal(groups.unclassified[0].reason, 'owner-unknown');
  assert.equal(mainWindowVerdict([noHandle], { childPid: 42, processes: TREE }).state, 'uncertain');
});

test('only the spawned process establishes app identity, regardless of executable name', () => {
  const app = resolveAppPids({ childPid: 42, processes: TREE });
  assert.deepEqual([...app], [42]);
  assert.equal(app.has(43), false);
  assert.equal(app.has(44), false);
  assert.deepEqual([...resolveAppPids({ childPid: 42, processes: TREE, expectedName: 'dsh-qt-app.exe' })], [42]);
  assert.deepEqual([...resolveAppPids({ childPid: 42, processes: TREE, expectedName: 'nope.exe' })], [42]);
});

test('a main window of a process the probe cannot bind is uncertain, never visible', () => {
  const deep = mainWindow({ hwnd: '110', pid: 44, processName: 'qt-helper.exe' });
  const groups = classifyWindows([mainWindow({ hwnd: '111', visible: false }), deep], { childPid: 42, processes: TREE });
  assert.deepEqual(groups.qtMain.map((w) => w.hwnd), ['111']);
  assert.deepEqual(groups.unclassified.map((w) => w.hwnd), ['110']);
  assert.equal(groups.unclassified[0].reason, 'unresolved-identity');

  const verdict = mainWindowVerdict([mainWindow({ hwnd: '111' }), deep], { childPid: 42, processes: TREE });
  assert.equal(verdict.state, 'uncertain', 'a visible candidate plus an unbound one is not a verdict');
  assert.match(verdict.reason, /identity unresolved/);
});

test('an empty window station is an environment problem, not an absent window', () => {
  const verdict = mainWindowVerdict([], { childPid: 42, processes: TREE, windowCount: 0 });
  assert.equal(verdict.state, 'uncertain');
  assert.match(verdict.reason, /environment-suspect/);
  assert.equal(mainWindowVerdict([], { childPid: 42, processes: TREE }).state, 'absent', 'without a station count the probe still says absent');
});

test('a truncated process walk cannot produce absent', () => {
  const empty = [];
  const truncated = mainWindowVerdict(empty, { childPid: 42, processes: TREE, treeTruncated: true, windowCount: 12 });
  assert.equal(truncated.state, 'uncertain');
  assert.match(truncated.reason, /depth limit/);
  const fine = mainWindowVerdict(empty, { childPid: 42, processes: TREE, treeTruncated: false, windowCount: 12 });
  assert.equal(fine.state, 'absent');
});

test('the enumerator is called with an explicit depth and reports the walk bound', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 't194-enum-'));
  try {
    const argsFile = join(dir, 'args.txt');
    const fake = join(dir, 'fake-powershell.sh');
    const writeFake = (payload) => {
      writeFileSync(
        fake,
        `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\nprintf '%s' '${JSON.stringify(payload)}'\n`,
        'utf8',
      );
      chmodSync(fake, 0o755);
    };

    writeFake({ schemaVersion: 3, rootPid: 123, depthLimit: DEFAULT_TREE_DEPTH, treeTruncated: false, processes: [{ pid: 123, parentPid: 1, name: 'node.exe', depth: 0 }], windows: [], windowCount: 0 });
    const shallow = runEnumerator({ rootPid: 123, platform: 'win32', scriptPath: PS1, powershell: fake });
    const argv = readFileSync(argsFile, 'utf8').trim().split('\n');
    assert.equal(argv.includes('-Depth'), true, 'the probe must ask for a bounded depth itself');
    assert.equal(argv[argv.indexOf('-Depth') + 1], String(DEFAULT_TREE_DEPTH));
    assert.equal(argv[argv.indexOf('-RootPid') + 1], '123');
    assert.equal(shallow.available, true);
    assert.equal(shallow.windowCount, 0);
    assert.equal(shallow.treeTruncated, false);
    assert.equal(shallow.depth, DEFAULT_TREE_DEPTH);

    writeFake({ schemaVersion: 3, rootPid: 123, depthLimit: DEFAULT_TREE_DEPTH, treeTruncated: true, processes: [{ pid: 123, depth: DEFAULT_TREE_DEPTH }], windows: [], windowCount: 0 });
    const deep = runEnumerator({ rootPid: 123, platform: 'win32', scriptPath: PS1, powershell: fake });
    assert.equal(deep.treeTruncated, true, 'a process at the depth bound means its children were never walked');
    assert.equal(deep.windowCount, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the probe records partial evidence instead of a last state it did not observe', () => {
  const probe = readFileSync(PROBE, 'utf8');
  assert.match(probe, /args\.push\('-Depth'/, 'the depth bound is passed explicitly');
  assert.match(probe, /samplesTruncated = true/);
  assert.match(probe, /mainWindowLastState: record\.samplesTruncated \? null/);
  assert.match(probe, /windowCount/);
  assert.match(probe, /treeTruncated/);

  const ps1 = readFileSync(PS1, 'utf8');
  assert.match(ps1, /treeTruncated = \[bool\]\$treeTruncated/);
  assert.match(ps1, /windowCount\s+= \[int\]\$windows\.Count/);
  assert.match(ps1, /depthLimit\s+= \[int\]\$Depth/);
});
