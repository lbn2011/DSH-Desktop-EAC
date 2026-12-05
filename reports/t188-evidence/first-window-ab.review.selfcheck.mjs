/** Regression checks for the t194 review; native Windows enumeration is replaced,
 * while the real CLI, child lifecycle, sampling and JSON writer still execute. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { classifyWindows, mainWindowVerdict, ownerHandleOf, ownerIsAbsent, resolveAppPids } from './first-window-ab.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROBE = join(HERE, 'first-window-ab.mjs');
const window = (pid, extra = {}) => ({
  hwnd: '1', pid, className: 'Qt652QWindowIcon', visible: true,
  ownerHandle: '0', ownerPid: 0, ...extra,
});
const processes = [
  { pid: 100, parentPid: 1, name: 'dsh-qt-app.exe', depth: 0 },
  { pid: 101, parentPid: 100, name: 'qt-helper.exe', depth: 1 },
  { pid: 102, parentPid: 101, name: 'dsh-qt-app.exe', depth: 2 },
];

// Promoting any descendant, even an exact-name match, must break this check.
test('only the spawned PID establishes main-window identity', () => {
  assert.deepEqual([...resolveAppPids({ childPid: 100, processes })], [100]);
  for (const pid of [101, 102]) {
    const options = { childPid: 100, processes, expectedName: 'dsh-qt-app.exe' };
    assert.equal(classifyWindows([window(pid)], options).qtMain.length, 0);
    assert.equal(mainWindowVerdict([window(pid)], options).state, 'uncertain');
  }
  assert.equal(mainWindowVerdict([window(100)], { childPid: 100, processes }).state, 'visible');
});

test('a missing executable-name match never authorizes a helper PID', () => {
  const options = { childPid: 100, processes, expectedName: 'missing.exe' };
  assert.equal(mainWindowVerdict([window(101)], options).state, 'uncertain');
});

// Zero handles can have several numeric representations; blank is not zero.
test('owner handles are normalized as integers without losing unknown values', () => {
  for (const ownerHandle of ['00', '0x00', 0, ' 0 ']) {
    assert.equal(ownerIsAbsent({ ownerHandle }), true);
    assert.equal(mainWindowVerdict([window(100, { ownerHandle })], { childPid: 100 }).state, 'visible');
  }
  assert.equal(ownerHandleOf({ ownerHandle: '0x148' }), '328');
  for (const ownerHandle of [' ', 'oops', undefined, null, Number.NaN]) {
    assert.equal(ownerHandleOf({ ownerHandle }), null);
    assert.equal(mainWindowVerdict([window(100, { ownerHandle })], { childPid: 100 }).state, 'uncertain');
  }
});

function runWithEnumerator(mode, requireEnumerator = false) {
  const dir = mkdtempSync(join(tmpdir(), 't194-review-'));
  try {
    const fixture = join(dir, 'enumerator-fixture.mjs');
    const out = join(dir, 'record.json');
    // Only the external PowerShell boundary is substituted. Matching the root
    // argument makes each synthetic window belong to the real child just spawned.
    writeFileSync(fixture, `
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const mode = ${JSON.stringify(mode)};
const original = cp.spawnSync;
const roots = new Map();
Object.defineProperty(process, 'platform', { value: 'win32' });
cp.spawnSync = function(exe, args, options) {
  if (exe !== 'powershell.exe') return original(exe, args, options);
  const pid = Number(args[args.indexOf('-RootPid') + 1]);
  if (!roots.has(pid)) roots.set(pid, 0);
  const sample = roots.get(pid);
  roots.set(pid, sample + 1);
  if (mode === 'partial' && roots.size === 1 && sample > 0) {
    return { status: 1, stdout: '', stderr: 'enumeration failed' };
  }
  const payload = {
    schemaVersion: 3, rootPid: pid,
    depthLimit: Number(args[args.indexOf('-Depth') + 1]), treeTruncated: false,
    processes: [{ pid, parentPid: process.pid, name: 'node', depth: 0 }],
    windowCount: 2,
    windows: [
      { hwnd: '10', pid, processName: 'node', className: 'Qt652QWindowIcon', visible: true, ownerHandle: '0', ownerPid: 0 },
      { hwnd: '11', pid, processName: 'node', className: 'Qt652QWindowIcon', visible: true, ownerHandle: '328', ownerPid: 0 },
    ],
  };
  if (mode === 'missing-class') delete payload.windows[0].className;
  return { status: 0, stdout: JSON.stringify(mode === 'malformed' ? {} : payload), stderr: '' };
};
syncBuiltinESMExports();
`, 'utf8');
    const result = spawnSync(process.execPath, [
      '--import', pathToFileURL(fixture).href, PROBE, '--child-mode', 'fake',
      '--hold-ms', '150', '--interval-ms', '10', '--grace-ms', '2000',
      '--out', out, ...(requireEnumerator ? ['--require-enumerator'] : []),
    ], { encoding: 'utf8', timeout: 15_000 });
    assert.equal(result.error, undefined, result.error?.message);
    return { result, payload: JSON.parse(readFileSync(out, 'utf8')) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Leaving record.enumerator null after success must fail this real CLI check.
test('successful sampling satisfies --require-enumerator for both arms', () => {
  const { result, payload } = runWithEnumerator('success', true);
  assert.equal(result.status, 0, result.stderr);
  for (const arm of payload.arms) {
    assert.ok(arm.samples.length > 0);
    assert.equal(arm.enumerator.available, true);
  }
  assert.deepEqual(payload.verdicts.map((v) => v.enumeratorAvailable), [true, true]);
});

test('saved windows retain the owner handle that explains their classification', () => {
  const { result, payload } = runWithEnumerator('success');
  assert.equal(result.status, 0, result.stderr);
  for (const arm of payload.arms) {
    assert.equal(arm.samples[0].qtMain[0].ownerHandle, '0');
    assert.equal(arm.samples[0].qtAux[0].ownerHandle, '328');
    assert.equal(arm.samples[0].qtAux[0].ownerPid, 0);
  }
});

// A failure after the first sample is partial evidence even if the other arm
// stays healthy. Both the summary and the process exit must reflect that.
test('a mid-run enumeration failure invalidates the final state and required evidence', () => {
  const { result, payload } = runWithEnumerator('partial', true);
  assert.equal(payload.arms[0].samples.length, 1);
  assert.equal(payload.verdicts[0].samplesTruncated, true);
  assert.equal(payload.verdicts[0].mainWindowLastState, null);
  assert.equal(payload.arms[0].mainWindow.lastState, null);
  assert.equal(payload.verdicts[1].enumeratorAvailable, true);
  assert.equal(result.status, 3, result.stderr);
});

test('valid JSON with no snapshot fields is not window evidence', () => {
  const { result, payload } = runWithEnumerator('malformed');
  assert.equal(result.status, 0, result.stderr);
  for (const arm of payload.arms) {
    assert.equal(arm.samples.length, 0);
    assert.equal(arm.enumerator.available, false);
    assert.equal(arm.enumerator.reason, 'invalid-snapshot');
    assert.equal(arm.mainWindow.lastState, null);
  }
});

test('a snapshot missing a class name cannot establish an absent main window', () => {
  const { result, payload } = runWithEnumerator('missing-class', true);
  assert.equal(result.status, 3, result.stderr);
  for (const arm of payload.arms) {
    assert.equal(arm.enumerator.reason, 'invalid-snapshot');
    assert.equal(arm.samples.length, 0);
    assert.equal(arm.mainWindow.lastState, null);
  }
});

// Source guards only: Linux cannot execute the PowerShell/Win32 boundary. These
// catch the reviewed mistakes, but do not substitute for a native Windows run.
const enumeratorSource = readFileSync(join(HERE, 'enum-top-level-windows.ps1'), 'utf8');
test('PowerShell source guard: integer PID keys use a hashtable, not ordered positional indexing', () => {
  assert.match(enumeratorSource, /\$selected\s*=\s*@\{\}/);
  assert.doesNotMatch(enumeratorSource, /\$selected\s*=\s*\[ordered\]/i);
});
test('Win32 source guard: EnumWindows failure throws before returning collected windows', () => {
  assert.match(enumeratorSource, /bool\s+enumerated\s*=\s*EnumWindows\(/);
  assert.match(enumeratorSource, /if\s*\(!enumerated\)\s*\{\s*int error = Marshal\.GetLastWin32Error\(\);\s*throw new System\.ComponentModel\.Win32Exception\(error, "EnumWindows failed"\);\s*\}\s*return found;/);
});
