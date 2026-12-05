import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const HELPER = new URL('./windows-native-acceptance.mjs', import.meta.url);
const PRIVATE = 'DO-NOT-UPLOAD-private-token-or-user-path';
const provenance = { sourceCommit: 'b'.repeat(40), eacCommit: 'a'.repeat(40), executableSha256: 'c'.repeat(64), probeExitCode: 0 };
async function implementation() {
  assert.equal(existsSync(HELPER), true, 'native acceptance helper must exist');
  return import(HELPER.href);
}
function record(state = 'hidden') {
  const arm = (hide) => ({
    arm: `windowsHide:${hide}`, windowsHide: hide,
    exe: { name: `C:\\${PRIVATE}\\app.exe`, sha256: 'c'.repeat(64) },
    argv: [PRIVATE], cwd: PRIVATE, envOverrides: { PRIVATE }, stdio: ['pipe', 'pipe', 'pipe'],
    observation: { holdMs: 8000, intervalMs: 250, graceMs: 2000 },
    enumerator: { available: true, schemaVersion: 3, depth: 6 }, samplesTruncated: false,
    windowCount: 2, treeTruncated: false, enumeratorDepth: 6,
    child: { pid: hide ? 100 : 200, exitCode: 1, killed: true, spawnErrors: [], lifetimeMs: 11000 },
    stderr: { lines: [PRIVATE] }, stdout: { head: PRIVATE },
    firstSeen: { qtMain: state === 'absent' ? null : { tMs: 123, title: PRIVATE, className: PRIVATE } },
    mainWindow: { firstState: state, lastState: state, states: [state] },
    samples: [{ tMs: 123, windowCount: 2, treeTruncated: false,
      processes: [{ pid: 100, commandLine: PRIVATE }], verdict: { state },
      qtMain: state === 'absent' ? [] : [{ title: PRIVATE, hwnd: PRIVATE }], qtAux: [], console: [{}], unclassified: [] }],
  });
  return { schemaVersion: 3, platform: 'win32', generatedAt: PRIVATE, node: PRIVATE,
    plan: { invariant: 'arms differ only in windowsHide', argv: [PRIVATE] },
    arms: [arm(true), arm(false)], verdicts: [{ unexpected: PRIVATE }] };
}

test('source pin resolves only the locked repository and a full commit', async () => {
  const { sourcePin } = await implementation();
  const lock = { schemaVersion: 1, provenance: { appRepository: 'lbn2011/dsh-qt-app', appCommit: 'b'.repeat(40) } };
  assert.deepEqual(sourcePin(lock), { repository: 'lbn2011/dsh-qt-app', commit: 'b'.repeat(40) });
  for (const change of [{ appRepository: '../injected' }, { appCommit: 'main' }, { appCommit: `b\n${PRIVATE}` }]) {
    assert.throws(() => sourcePin({ ...lock, provenance: { ...lock.provenance, ...change } }), /invalid-source-pin/);
  }
});

test('safe summary projects numbers and enums without private raw fields', async () => {
  const { summarizeNativeProbe } = await implementation();
  const summary = summarizeNativeProbe(record(), provenance);
  assert.equal(summary.acceptance, 'passed');
  assert.equal(summary.evidenceKind, 'source-rebuild');
  assert.equal(summary.arms[0].mainWindowLastState, 'hidden');
  assert.equal(summary.arms[0].firstQtMainMs, 123);
  assert.deepEqual(summary.arms[0].maxClassCounts, { qtMain: 1, qtAux: 0, console: 1, unclassified: 0 });
  assert.equal(JSON.stringify(summary).includes(PRIVATE), false);
});

test('absent and uncertain windows are diagnostic states, not a visibility gate', async () => {
  const { summarizeNativeProbe } = await implementation();
  for (const state of ['visible', 'absent', 'uncertain', 'multiple']) {
    assert.equal(summarizeNativeProbe(record(state), provenance).acceptance, 'passed', state);
  }
});

test('partial or unavailable enumeration fails and clears any terminal state', async () => {
  const { summarizeNativeProbe } = await implementation();
  for (const mutate of [
    p => { p.arms[0].samplesTruncated = true; },
    p => { p.arms[0].enumerator = { available: false, reason: PRIVATE }; },
    p => { p.arms[0].samples = []; },
  ]) {
    const payload = record(); mutate(payload);
    const summary = summarizeNativeProbe(payload, provenance);
    assert.equal(summary.acceptance, 'failed');
    assert.equal(summary.arms[0].mainWindowLastState, null);
    assert.equal(JSON.stringify(summary).includes(PRIVATE), false);
  }
});

test('wrong platform, schema, arm set or A/B settings cannot produce acceptance', async () => {
  const { summarizeNativeProbe } = await implementation();
  for (const mutate of [
    p => { p.platform = 'linux'; }, p => { p.schemaVersion = 2; },
    p => { p.arms.pop(); }, p => { p.arms[1] = p.arms[0]; },
    p => { p.arms[1].windowsHide = true; },
    p => { p.arms[1].argv = ['different']; },
    p => { p.arms[1].exe.sha256 = 'd'.repeat(64); },
    p => { p.arms[1].envOverrides = {}; },
    p => { p.arms[1].observation.holdMs = 1; },
    p => { p.arms[0].mainWindow.lastState = PRIVATE; },
  ]) {
    const payload = record(); mutate(payload);
    const summary = summarizeNativeProbe(payload, provenance);
    assert.equal(summary.acceptance, 'failed');
    assert.equal(JSON.stringify(summary).includes(PRIVATE), false);
  }
});

test('nonzero probe status and spontaneous child failure fail infrastructure acceptance', async () => {
  const { summarizeNativeProbe } = await implementation();
  assert.equal(summarizeNativeProbe(record(), { ...provenance, probeExitCode: 3 }).acceptance, 'failed');
  const payload = record(); payload.arms[0].child.killed = false;
  assert.equal(summarizeNativeProbe(payload, provenance).acceptance, 'failed');
  assert.equal(summarizeNativeProbe(record(), provenance).acceptance, 'passed', 'taskkill exit is expected after observation');
});

test('missing or malformed records produce a bounded safe failure report', async () => {
  const { summarizeNativeProbe } = await implementation();
  for (const payload of [null, {}, [], { arms: PRIVATE }]) {
    const summary = summarizeNativeProbe(payload, provenance);
    assert.equal(summary.acceptance, 'failed');
    assert.equal(JSON.stringify(summary).includes(PRIVATE), false);
  }
  assert.equal(summarizeNativeProbe(record(), { ...provenance, sourceCommit: PRIVATE }).acceptance, 'failed');
});

test('pin CLI writes only safe source outputs', async () => {
  await implementation();
  const dir = mkdtempSync(join(tmpdir(), 't195-pin-'));
  try {
    const lockPath = join(dir, 'lock.json'); const output = join(dir, 'outputs');
    writeFileSync(lockPath, JSON.stringify({ schemaVersion: 1, provenance: {
      appRepository: 'lbn2011/dsh-qt-app', appCommit: 'b'.repeat(40), private: PRIVATE,
    } }));
    const result = spawnSync(process.execPath, [fileURLToPath(HELPER), 'pin', '--lock', lockPath], {
      encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: output }, timeout: 10000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(output, 'utf8'), `repository=lbn2011/dsh-qt-app\ncommit=${'b'.repeat(40)}\n`);
    assert.equal(`${result.stdout}${result.stderr}`.includes(PRIVATE), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('SHA pins and provenance reject coercible non-string values', async () => {
  const { sourcePin, summarizeNativeProbe } = await implementation();
  assert.throws(() => sourcePin({ schemaVersion: 1, provenance: {
    appRepository: 'lbn2011/dsh-qt-app', appCommit: ['b'.repeat(40)],
  } }), /invalid-source-pin/);
  for (const key of ['sourceCommit', 'eacCommit', 'executableSha256']) {
    assert.equal(summarizeNativeProbe(record(), { ...provenance, [key]: [provenance[key]] }).acceptance, 'failed');
  }
  assert.equal(summarizeNativeProbe(record(), null).acceptance, 'failed');
});

test('equally missing A/B settings are incomplete evidence, not identical settings', async () => {
  const { summarizeNativeProbe } = await implementation();
  for (const key of ['cwd', 'envOverrides']) {
    const payload = record();
    for (const arm of payload.arms) delete arm[key];
    assert.equal(summarizeNativeProbe(payload, provenance).acceptance, 'failed', key);
  }
});

test('a child must remain observable for the hold period and have a confirmed exit', async () => {
  const { summarizeNativeProbe } = await implementation();
  for (const child of [
    { exitCode: null }, { exitCode: PRIVATE }, { exitCode: {} },
    { killed: false, exitCode: 0, lifetimeMs: 200 },
  ]) {
    const payload = record(); Object.assign(payload.arms[0].child, child);
    assert.equal(summarizeNativeProbe(payload, provenance).acceptance, 'failed');
  }
});

test('missing native schema and terminal state cannot establish completed sampling', async () => {
  const { summarizeNativeProbe } = await implementation();
  for (const mutate of [
    p => { delete p.arms[0].enumerator.schemaVersion; },
    p => { p.arms[0].mainWindow.lastState = null; },
  ]) {
    const payload = record(); mutate(payload);
    assert.equal(summarizeNativeProbe(payload, provenance).acceptance, 'failed');
  }
});

test('startup diagnostics project only fixed codes and public QML locations', async () => {
  const { summarizeNativeProbe } = await implementation();
  const payload = record();
  payload.arms[0].stderr = { bytes: 321, truncated: false, lines: [
    'QQmlApplicationEngine failed to load component',
    `qrc:/qml/main.qml:41:7: Type SettingsPanel is unavailable ${PRIVATE}`,
    'qrc:/qml/views/settings/SettingsPanel.qml:17:3: module "QtQuick.Controls.Basic" is not installed',
    PRIVATE,
  ] };
  const summary = summarizeNativeProbe(payload, provenance);
  const diagnostics = summary.arms[0].startupDiagnostics;
  assert.equal(summary.acceptance, 'passed', 'diagnostics must not rewrite the sampling gate');
  assert.equal(summary.arms[0].observationElapsedMs, 11000);
  assert.equal(diagnostics.captured, true);
  assert.equal(diagnostics.bytes, 321);
  assert.equal(diagnostics.truncated, false);
  assert.equal(diagnostics.projectionTruncated, false);
  assert.ok(diagnostics.codes.includes('qml-load-failed'));
  assert.ok(diagnostics.codes.includes('qml-module-missing'));
  assert.ok(diagnostics.codes.includes('qml-type-unavailable'));
  assert.deepEqual(diagnostics.qmlLocations, [
    { file: 'main.qml', line: 41, column: 7 },
    { file: 'views/settings/SettingsPanel.qml', line: 17, column: 3 },
  ]);
  assert.deepEqual(diagnostics.missingQtModules, ['QtQuick.Controls.Basic']);
  assert.equal(JSON.stringify(summary).includes(PRIVATE), false);
});

test('unknown paths, modules and malformed metadata never cross the diagnostic boundary', async () => {
  const { summarizeStartup } = await implementation();
  const diagnostics = summarizeStartup({ bytes: PRIVATE, truncated: PRIVATE, lines: [
    `qrc:/qml/${PRIVATE}/main.qml:12:2: private path`,
    'qrc:/qml/views/settings/../../main.qml:1:2: traversal is not a public resource',
    `file:///C:/${PRIVATE}/main.qml:11:4: local path`,
    'qrc:/qml/main.qml:1234567:2: invalid source line',
    `module "${PRIVATE}" is not installed`,
  ] });
  assert.equal(diagnostics.bytes, null);
  assert.equal(diagnostics.truncated, null);
  assert.deepEqual(diagnostics.qmlLocations, []);
  assert.deepEqual(diagnostics.missingQtModules, []);
  assert.equal(JSON.stringify(diagnostics).includes(PRIVATE), false);
  for (const stderr of [undefined, null, {}, { lines: PRIVATE }]) {
    const absent = summarizeStartup(stderr);
    assert.equal(absent.captured, false);
    assert.deepEqual(absent.codes, []);
    assert.deepEqual(absent.qmlLocations, []);
  }
});

test('startup projection bounds lines, line lengths and public location count', async () => {
  const { summarizeStartup } = await implementation();
  const diagnostics = summarizeStartup({ bytes: Infinity, truncated: false, lines: [
    `${'x'.repeat(4096)}ReferenceError: ${PRIVATE}`,
    ...Array.from({ length: 79 }, (_, index) => `qrc:/qml/main.qml:${index + 1}:1: ${PRIVATE}`),
    `TypeError: ${PRIVATE}`,
  ] });
  assert.equal(diagnostics.projectionTruncated, true);
  assert.equal(diagnostics.truncated, false, 'source and projection truncation are distinct');
  assert.equal(diagnostics.bytes, null);
  assert.equal(diagnostics.qmlLocations.length, 16);
  assert.ok(!diagnostics.codes.includes('qml-reference-error'));
  assert.ok(!diagnostics.codes.includes('qml-type-error'));
  assert.equal(JSON.stringify(diagnostics).includes(PRIVATE), false);
  assert.equal(summarizeStartup({ lines: [null, {}] }).projectionTruncated, true);
  const shortLines = Array.from({ length: 17 }, (_, index) => `qrc:/qml/main.qml:${index + 1}:1: info`);
  const locationsOnly = summarizeStartup({ lines: shortLines });
  assert.equal(locationsOnly.qmlLocations.length, 16);
  assert.equal(locationsOnly.projectionTruncated, true, 'location cap alone must report truncation');
  const duplicateLocations = summarizeStartup({ lines: Array(17).fill(shortLines[0]) });
  assert.equal(duplicateLocations.qmlLocations.length, 1);
  assert.equal(duplicateLocations.projectionTruncated, false, 'duplicate locations discard no information');
});

test('startup diagnostics preserve spontaneous-exit and incomplete-enumeration failures', async () => {
  const { summarizeNativeProbe } = await implementation();
  for (const [mutate, reason] of [
    [p => { p.arms[0].child.killed = false; p.arms[0].child.exitCode = 3; }, 'child-failed'],
    [p => { p.arms[0].enumerator.available = false; }, 'incomplete-enumeration'],
    [p => { p.arms[0].samplesTruncated = true; }, 'incomplete-enumeration'],
  ]) {
    const payload = record(); mutate(payload);
    payload.arms[0].stderr = { lines: ['QQmlApplicationEngine failed to load component'] };
    const summary = summarizeNativeProbe(payload, provenance);
    assert.equal(summary.acceptance, 'failed');
    assert.equal(summary.reason, reason);
    assert.equal(JSON.stringify(summary).includes(PRIVATE), false);
  }
});

// The actual helper CLI runs; only its external probe process is simulated.
// This verifies the publication boundary, not Windows, Qt or Win32 behavior.
test('CLI captures private raw streams, publishes safe data, and rejects stale records', async () => {
  await implementation();
  const dir = mkdtempSync(join(tmpdir(), 't195-cli-boundary-'));
  try {
    const exe = join(dir, 'app.exe'); writeFileSync(exe, 'fixture executable');
    const fixture = join(dir, 'probe-boundary.mjs');
    writeFileSync(fixture, `
      import cp from 'node:child_process';
      import { writeFileSync, readFileSync } from 'node:fs';
      import { createHash } from 'node:crypto';
      import { syncBuiltinESMExports } from 'node:module';
      const payload = ${JSON.stringify(record())};
      cp.spawnSync = (command, args) => {
        const digest = createHash('sha256').update(readFileSync(args[args.indexOf('--exe') + 1])).digest('hex');
        for (const arm of payload.arms) arm.exe.sha256 = digest;
        if (process.env.T195_FIXTURE_MODE !== 'missing') {
          writeFileSync(args[args.indexOf('--out') + 1], JSON.stringify(payload));
        }
        return { status: 0, stdout: ${JSON.stringify(PRIVATE)}, stderr: ${JSON.stringify(PRIVATE)} };
      };
      syncBuiltinESMExports();
      Object.defineProperty(process, 'platform', { value: 'win32' });
    `);
    for (const mode of ['success', 'missing']) {
      const raw = join(dir, mode + '-raw'); const safe = join(dir, mode + '-safe');
      // A stale success must never substitute for this run's missing output.
      if (mode === 'missing') {
        const { mkdirSync } = await import('node:fs');
        const { createHash } = await import('node:crypto');
        mkdirSync(raw);
        const stale = record();
        for (const arm of stale.arms) arm.exe.sha256 = createHash('sha256').update(readFileSync(exe)).digest('hex');
        writeFileSync(join(raw, 'record.json'), JSON.stringify(stale));
      }
      const result = spawnSync(process.execPath, ['--import', pathToFileURL(fixture).href, fileURLToPath(HELPER), 'run',
        '--exe', exe, '--raw-dir', raw, '--safe-dir', safe,
        '--source-commit', 'b'.repeat(40), '--eac-commit', 'a'.repeat(40)], {
        encoding: 'utf8', env: { ...process.env, T195_FIXTURE_MODE: mode }, timeout: 10000,
      });
      assert.equal(result.status, mode === 'success' ? 0 : 1, result.stderr);
      const json = readFileSync(join(safe, 'summary.json'), 'utf8');
      const log = readFileSync(join(safe, 'acceptance.log'), 'utf8');
      assert.equal(JSON.parse(json).acceptance, mode === 'success' ? 'passed' : 'failed');
      assert.equal(`${json}${log}${result.stdout}${result.stderr}`.includes(PRIVATE), false);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('native CLI refuses non-Windows locally and still writes safe failure artifacts', { skip: process.platform === 'win32' }, async () => {
  await implementation();
  const dir = mkdtempSync(join(tmpdir(), 't195-run-'));
  try {
    const safeDir = join(dir, 'safe');
    const result = spawnSync(process.execPath, [fileURLToPath(HELPER), 'run',
      '--exe', join(dir, PRIVATE), '--raw-dir', join(dir, 'raw'), '--safe-dir', safeDir,
      '--source-commit', 'b'.repeat(40), '--eac-commit', 'a'.repeat(40)], { encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 1);
    const json = readFileSync(join(safeDir, 'summary.json'), 'utf8');
    const log = readFileSync(join(safeDir, 'acceptance.log'), 'utf8');
    assert.equal(JSON.parse(json).acceptance, 'failed');
    assert.equal(`${json}${log}${result.stdout}${result.stderr}`.includes(PRIVATE), false);
    assert.match(log, /native-platform-required/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
