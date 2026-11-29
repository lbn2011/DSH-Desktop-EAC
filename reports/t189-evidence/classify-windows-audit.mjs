#!/usr/bin/env node
// t189 — audit of the t188 A/B probe's window classification and arm hygiene.
//
// Purpose: exercise the *shipped* t188 classifier (imported, not copied) against
// window snapshots that a real Windows session can produce, and record what the
// probe's own reading table would conclude from them. No Windows host is needed:
// classifyWindows() is pure, and the PowerShell enumerator is only the producer
// of the snapshot shape used here.
//
// Run: node reports/t189-evidence/classify-windows-audit.mjs
// Exit code 0 = every documented behaviour reproduced; 1 = the module changed.

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  classifyWindows,
  relevantPids,
  buildSpawnOptions,
  armSpawnOptions,
  optionsDifferOnlyInWindowsHide,
  CONSOLE_WINDOW_CLASSES,
  QT_AUX_WINDOW_CLASSES,
  STDIO,
} from '../t188-evidence/first-window-ab.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

const CHILD = 4242;
const CONHOST = 5252;

let failures = 0;
const lines = [];
function log(line = '') {
  lines.push(line);
  console.log(line);
}
function check(id, expected, actual, note = '') {
  const ok = JSON.stringify(expected) === JSON.stringify(actual);
  if (!ok) failures += 1;
  log(`${ok ? 'PASS' : 'FAIL'} ${id}: expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}${note ? `  # ${note}` : ''}`);
}

let hwndSeq = 0;
// A window record shaped exactly like enum-top-level-windows.ps1 emits it.
function win(pid, className, { visible = true, title = '', ownerPid = 0 } = {}) {
  return {
    hwnd: `0x${(0x10000 + (hwndSeq += 1)).toString(16)}`,
    pid,
    className,
    title,
    visible,
    ownerPid,
    rect: { left: 100, top: 100, right: 900, bottom: 700 },
  };
}

log('t189 / classifyWindows audit against reports/t188-evidence/first-window-ab.mjs');
log(`child pid=${CHILD} console-host pid=${CONHOST}`);
log('');

// ---------------------------------------------------------------- case group 1
// Qt 6 on Windows names its windows "Qt<majorminor>QWindow<Kind>". Only one kind
// is the top-level window; the rest are helpers that Qt creates for tooltips,
// popups, drag pixmaps and save-bits. All of them are owned by the child process.
log('## 1. Which Qt classes land in qtMain');
const qtWindows = [
  win(CHILD, 'Qt652QWindowIcon', { title: 'Deepseek Harness' }),      // the real main window
  win(CHILD, 'Qt652QWindowToolSaveBits', { visible: false }),          // tooltip helper
  win(CHILD, 'Qt652QWindowPopupSaveBits', { visible: false }),         // popup helper
  win(CHILD, 'Qt652QWindowDrag', { visible: false }),                  // drag pixmap helper
  win(CHILD, 'Qt652QWindowToolTip', { visible: false }),               // tooltip
];
const qtBuckets = classifyWindows(qtWindows, { childPid: CHILD, pids: [CHILD] });
check('1.1 qtMain size (helpers included)', 5, qtBuckets.qtMain.length,
  'every child-owned non-console class falls through to qtMain at first-window-ab.mjs:205-208');
check('1.2 qtAux size', 0, qtBuckets.qtAux.length);
log(`     qtMain classes: ${qtBuckets.qtMain.map((w) => w.className).join(', ')}`);
log('');

// ---------------------------------------------------------------- case group 2
// The fallback branch makes the class whitelist decorative for child-owned
// windows: any name at all becomes "the Qt main window".
log('## 2. Unnamed / unexpected helper windows owned by the child');
const unknownChildWindows = [
  win(CHILD, 'MSCTFIME UI', { visible: false }),   // TSF/IME helper created on demand
  win(CHILD, 'IME', { visible: false }),           // legacy IME window
  win(CHILD, 'NotAQtQWindowFoo', { visible: false }),
  win(CHILD, '', { visible: false }),              // empty class name
];
const unknownBuckets = classifyWindows(unknownChildWindows, { childPid: CHILD, pids: [CHILD] });
check('2.1 qtMain size (all four counted as the Qt main window)', 4, unknownBuckets.qtMain.length,
  'line 205-208 comment: "Owned by the child and not a console class"');
check('2.2 other size', 0, unknownBuckets.other.length);
log('');

// ---------------------------------------------------------------- case group 3
// The regex has no "$" anchor, so a non-child process whose class merely starts
// with "Qt...QWindow" is also reported as the Qt main window.
log('## 3. QT_MAIN_WINDOW_CLASS has no end anchor');
const OTHER = 9001;
const anchored = classifyWindows(
  [win(OTHER, 'Qt652QWindowIconExtra'), win(OTHER, 'NotAQtQWindowFoo')],
  { childPid: CHILD, pids: [OTHER] },
);
check('3.1 foreign process matched by /^Qt[\\w.]*QWindow/i', 1, anchored.qtMain.length,
  'no "$" anchor at first-window-ab.mjs:74, so "Qt652QWindowIconExtra" from a non-child pid is the Qt main window');
check('3.2 foreign class that matches nothing is filed as a console window', 1, anchored.console.length,
  'the final else at :209-211 labels every unmatched descendant window "console"');
log('');

// ---------------------------------------------------------------- case group 4
// Console arm blindness: an inherited console produces no new window, and a
// pre-existing console window belongs to a conhost that is *not* a descendant
// of the child, so `keep` filters it out.
log('## 4. Console arm hygiene');
const snapshot = {
  processes: [
    { pid: 1000, parentPid: 4, name: 'node.exe' },
    { pid: CHILD, parentPid: 1000, name: 'dsh-qt-app.exe' },
    { pid: CONHOST, parentPid: 1000, name: 'conhost.exe' }, // sibling, not a child of the app
  ],
  windows: [
    win(CHILD, 'Qt652QWindowIcon', { title: 'Deepseek Harness' }),
    win(1001, 'ConsoleWindowClass', { title: 'C:\\Windows\\system32\\cmd.exe' }), // unrelated conhost
  ],
};
const pids = relevantPids(snapshot, CHILD);
check('4.1 relevantPids adds the child and every conhost-looking process in the snapshot', [CHILD, CONHOST], [...pids],
  'relevantPids (:174-179) filters by name only, not by parentage; the descendant filter lives in the PowerShell BFS');
const consoleBuckets = classifyWindows(snapshot.windows, { childPid: CHILD, pids: [CHILD] });
check('4.2 console windows visible to the probe', 0, consoleBuckets.console.length,
  'the pre-existing console window is dropped by keep.has(pid) at :196');
check('4.3 qtMain size', 1, consoleBuckets.qtMain.length);
log('');

// ---------------------------------------------------------------- case group 5
// Hidden vs visible: the classifier records both, so a reading that says "both
// arms had a visible Qt main window" must additionally inspect `visible` and
// must first establish that the qtMain entry really is the top-level window.
log('## 5. Hidden vs visible are the same bucket');
const hiddenMain = classifyWindows([win(CHILD, 'Qt652QWindowIcon', { visible: false })], {
  childPid: CHILD, pids: [CHILD],
});
check('5.1 hidden main window still lands in qtMain', 1, hiddenMain.qtMain.length);
check('5.2 hidden main window visible flag', false, hiddenMain.qtMain[0].visible,
  'the visible flag survives; only a reader that checks it can tell the arms apart');
log('');

// ---------------------------------------------------------------- case group 6
// Arm hygiene: exactly one variable differs between the arms.
log('## 6. Arm hygiene (single variable)');
const base = { cwd: 'C:\\work', env: { A: '1', B: '2' } };
const hideArm = buildSpawnOptions({ ...base, hide: true });
const showArm = buildSpawnOptions({ ...base, hide: false });
const omitArm = buildSpawnOptions({ ...base, hide: 'omit' });
check('6.1 hide/show differ only in windowsHide', true, optionsDifferOnlyInWindowsHide(hideArm, showArm));
check('6.2 hide/omit differ only in windowsHide', true, optionsDifferOnlyInWindowsHide(hideArm, omitArm));
check('6.3 omit arm has no windowsHide key', false, Object.hasOwn(omitArm, 'windowsHide'));
check('6.4 stdio is three pipes in every arm', true,
  [hideArm, showArm, omitArm].every((o) => JSON.stringify(o.stdio) === JSON.stringify(STDIO)));
const tampered = { ...showArm, env: { ...showArm.env, A: '9' } };
check('6.5 a changed env breaks the single-variable claim', false,
  optionsDifferOnlyInWindowsHide(hideArm, tampered));
const arms = armSpawnOptions(base);
check('6.6 armSpawnOptions returns hide/show/omit', ['hide', 'omit', 'show'], Object.keys(arms).sort());
log(`     arms: ${Object.entries(arms).map(([name, options]) => `${name}(windowsHide=${String(options.windowsHide)})`).join(', ')}`);
log('');

// ---------------------------------------------------------------- case group 7
// Constant tables that the reading depends on.
log('## 7. Constant tables');
check('7.1 console classes', ['ConsoleWindowClass', 'PseudoConsoleWindow', 'CASCADIA_HOSTING_WINDOW_CLASS'], CONSOLE_WINDOW_CLASSES);
check('7.2 aux classes (exact match only)', ['Intermediate D3D Window'], QT_AUX_WINDOW_CLASSES,
  'Qt tool windows are NOT in this list; they fall into qtMain via the fallback');
check('7.3 "Intermediate D3D Window" classifies as aux', 1,
  classifyWindows([win(CHILD, 'Intermediate D3D Window')], { childPid: CHILD, pids: [CHILD] }).qtAux.length);
log('');

// ---------------------------------------------------------------- case group 8
// The consequence for the t188 reading table. Its first row is "both arms had a
// visible Qt main window => windowsHide is unrelated to the missing first window".
// A visible *helper* window is enough to satisfy that row.
log('## 8. What the t188 reading table would conclude');
function armSnapshot({ mainVisible, helperVisible }) {
  return classifyWindows(
    [
      win(CHILD, 'Qt652QWindowIcon', { visible: mainVisible, title: 'Deepseek Harness' }),
      win(CHILD, 'Qt652QWindowToolTip', { visible: helperVisible }),
    ],
    { childPid: CHILD, pids: [CHILD] },
  );
}
const hiddenMainArm = armSnapshot({ mainVisible: false, helperVisible: true });
const visibleMainArm = armSnapshot({ mainVisible: true, helperVisible: true });
const row1Fires = (b) => b.qtMain.some((w) => w.visible === true);
check('8.1 an arm whose main window is hidden still has a "visible qtMain"', true, row1Fires(hiddenMainArm),
  'the tooltip helper is visible, so row 1 of the reading table fires on a hidden main window');
check('8.2 both arms satisfy row 1 while the main window is hidden in one', true,
  row1Fires(hiddenMainArm) && row1Fires(visibleMainArm));
check('8.3 the main window is only identifiable by class + owner + title', 1,
  hiddenMainArm.qtMain.filter((w) => /^Qt\d*QWindowIcon$/i.test(w.className) && !w.ownerPid).length,
  'the reading needs "exactly one child-owned, unowned, Qt...QWindowIcon window", not "qtMain is non-empty"');
log('');

log(`RESULT ${failures === 0 ? 'all checks reproduced' : `${failures} check(s) did not match the module`} (${lines.length} lines)`);
process.exit(failures === 0 ? 0 : 1);
