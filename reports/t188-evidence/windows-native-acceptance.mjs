// CI boundary: raw probe records stay local; only this allowlisted projection is uploaded.
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const STATES = new Set(['visible', 'hidden', 'absent', 'uncertain', 'multiple']);
const KINDS = ['qtMain', 'qtAux', 'console', 'unclassified'];
const ROOT = dirname(fileURLToPath(import.meta.url));
const count = n => Number.isSafeInteger(n) && n >= 0;
const milliseconds = n => Number.isFinite(n) && n >= 0;
const state = s => STATES.has(s) ? s : null;
const isSha = value => typeof value === 'string' && value.length === 40 && SHA.test(value);
const isDigest = value => typeof value === 'string' && value.length === 64 && DIGEST.test(value);

export function sourcePin(lock) {
  const p = lock?.provenance;
  if (lock?.schemaVersion !== 1 || p?.appRepository !== 'lbn2011/dsh-qt-app' || !isSha(p?.appCommit)) {
    throw new Error('invalid-source-pin');
  }
  return { repository: p.appRepository, commit: p.appCommit };
}

export function summarizeNativeProbe(payload, provenance = {}) {
  if (!provenance || typeof provenance !== 'object' || Array.isArray(provenance)) provenance = {};
  const validProvenance = isSha(provenance.sourceCommit) && isSha(provenance.eacCommit) &&
    isDigest(provenance.executableSha256);
  const summary = {
    schemaVersion: 1, evidenceKind: 'source-rebuild', acceptance: 'failed', reason: 'invalid-record',
    sourceCommit: isSha(provenance.sourceCommit) ? provenance.sourceCommit : null,
    eacCommit: isSha(provenance.eacCommit) ? provenance.eacCommit : null,
    executableSha256: isDigest(provenance.executableSha256) ? provenance.executableSha256 : null,
    qtVersion: '6.7.3', nodeVersion: process.versions.node,
    probeExitCode: Number.isSafeInteger(provenance.probeExitCode) ? provenance.probeExitCode : null,
    arms: [],
  };
  if (!validProvenance) { summary.reason = 'invalid-provenance'; return summary; }
  if (payload?.platform !== 'win32') { summary.reason = 'native-platform-required'; return summary; }
  if (payload.schemaVersion !== 3 || !Array.isArray(payload.arms) || payload.arms.length !== 2 ||
      payload.plan?.invariant !== 'arms differ only in windowsHide') return summary;
  const arms = [true, false].map(hide => payload.arms.find(a => a?.arm === `windowsHide:${hide}` && a.windowsHide === hide));
  if (arms.some(a => !a)) return summary;
  for (const key of ['argv', 'cwd', 'envOverrides', 'stdio', 'observation']) {
    if (!isDeepStrictEqual(arms[0][key], arms[1][key])) return summary;
  }
  if (arms.some(a => a.exe?.sha256 !== provenance.executableSha256 ||
      typeof a.cwd !== 'string' || a.cwd.length === 0 ||
      !a.envOverrides || typeof a.envOverrides !== 'object' || Array.isArray(a.envOverrides) ||
      Object.values(a.envOverrides).some(value => typeof value !== 'string') ||
      !Array.isArray(a.argv) || a.argv.some(arg => typeof arg !== 'string') ||
      !isDeepStrictEqual(a.stdio, ['pipe', 'pipe', 'pipe']) ||
      !['holdMs', 'intervalMs', 'graceMs'].every(key => count(a.observation?.[key]) && a.observation[key] > 0) ||
      !Array.isArray(a.samples) || typeof a.samplesTruncated !== 'boolean' ||
      !Number.isSafeInteger(a.child?.pid) || a.child.pid <= 0 || typeof a.child.killed !== 'boolean' ||
      (a.child.exitCode !== null && !Number.isSafeInteger(a.child.exitCode)) ||
      !milliseconds(a.child.lifetimeMs) ||
      !Array.isArray(a.child.spawnErrors) || !Array.isArray(a.mainWindow?.states) ||
      a.mainWindow.states.some(s => !STATES.has(s)) ||
      (a.mainWindow.firstState !== null && !STATES.has(a.mainWindow.firstState)) ||
      (a.mainWindow.lastState !== null && !STATES.has(a.mainWindow.lastState)) ||
      a.samples.some(s => !milliseconds(s?.tMs) || !count(s.windowCount) ||
        typeof s.treeTruncated !== 'boolean' || !STATES.has(s.verdict?.state) ||
        KINDS.some(kind => !Array.isArray(s[kind]))))) return summary;

  let incomplete = false;
  let childFailed = false;
  for (const a of arms) {
    const lastSample = a.samples.at(-1);
    const complete = a.enumerator?.available === true && a.enumerator.schemaVersion === 3 &&
      count(a.enumerator.depth) && a.enumerator.depth > 0 && a.enumeratorDepth === a.enumerator.depth &&
      count(a.windowCount) && typeof a.treeTruncated === 'boolean' &&
      !a.samplesTruncated && a.samples.length > 0 &&
      STATES.has(a.mainWindow.firstState) && STATES.has(a.mainWindow.lastState) &&
      a.mainWindow.firstState === a.samples[0].verdict.state &&
      a.mainWindow.lastState === lastSample.verdict.state &&
      a.windowCount === lastSample.windowCount && a.treeTruncated === lastSample.treeTruncated;
    incomplete ||= !complete;
    childFailed ||= a.child.spawnErrors.length > 0 || !Number.isSafeInteger(a.child.exitCode) ||
      a.child.lifetimeMs < a.observation.holdMs || (!a.child.killed && a.child.exitCode !== 0);
    summary.arms.push({
      arm: a.windowsHide ? 'windowsHide:true' : 'windowsHide:false',
      exitCode: Number.isSafeInteger(a.child.exitCode) ? a.child.exitCode : null,
      killedAfterObservation: a.child.killed,
      enumeratorAvailable: a.enumerator?.available === true,
      samplesTruncated: a.samplesTruncated,
      samplesTaken: a.samples.length,
      windowCount: count(a.windowCount) ? a.windowCount : null,
      treeTruncated: a.treeTruncated === true,
      enumeratorDepth: count(a.enumeratorDepth) ? a.enumeratorDepth : null,
      maxClassCounts: Object.fromEntries(KINDS.map(kind => [kind, Math.max(0, ...a.samples.map(s => s[kind].length))])),
      firstQtMainMs: milliseconds(a.firstSeen?.qtMain?.tMs) ? a.firstSeen.qtMain.tMs : null,
      mainWindowFirstState: state(a.mainWindow.firstState),
      mainWindowLastState: complete ? state(a.mainWindow.lastState) : null,
    });
  }
  summary.reason = summary.probeExitCode !== 0 ? 'probe-failed' : incomplete ? 'incomplete-enumeration' :
    childFailed ? 'child-failed' : 'complete-native-sampling';
  summary.acceptance = summary.reason === 'complete-native-sampling' ? 'passed' : 'failed';
  return summary;
}

function args(argv) {
  const [command, ...rest] = argv;
  const allowed = command === 'pin' ? new Set(['--lock']) :
    new Set(['--exe', '--raw-dir', '--safe-dir', '--source-commit', '--eac-commit']);
  const values = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!allowed.has(rest[i]) || !rest[i + 1] || values[rest[i]] !== undefined) throw new Error('invalid-arguments');
    values[rest[i]] = rest[i + 1];
  }
  if (!['pin', 'run'].includes(command) || [...allowed].some(key => !values[key])) throw new Error('invalid-arguments');
  return { command, values };
}

function saveSafe(safeDir, summary) {
  mkdirSync(safeDir, { recursive: true });
  writeFileSync(join(safeDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(join(safeDir, 'acceptance.log'), [
    'evidence=source-rebuild', `acceptance=${summary.acceptance}`, `reason=${summary.reason}`,
    `probe_exit_code=${summary.probeExitCode ?? 'unavailable'}`, `arms=${summary.arms.length}`, '',
  ].join('\n'));
}

function main(argv) {
  const { command, values: v } = args(argv);
  if (command === 'pin') {
    const pin = sourcePin(JSON.parse(readFileSync(v['--lock'], 'utf8')));
    const output = `repository=${pin.repository}\ncommit=${pin.commit}\n`;
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, output);
    else process.stdout.write(output);
    return 0;
  }
  const safeDir = resolve(v['--safe-dir']);
  const rawDir = resolve(v['--raw-dir']);
  const within = relative(safeDir, rawDir);
  if (within === '' || (!within.startsWith('..') && !isAbsolute(within))) throw new Error('unsafe-output-layout');
  const provenance = { sourceCommit: v['--source-commit'], eacCommit: v['--eac-commit'], probeExitCode: null };
  let payload = null;
  let summary;
  try {
    if (process.platform !== 'win32') {
      summary = summarizeNativeProbe(null, provenance);
      summary.reason = 'native-platform-required';
    } else {
      provenance.executableSha256 = createHash('sha256').update(readFileSync(v['--exe'])).digest('hex');
      mkdirSync(rawDir, { recursive: true });
      const runDir = mkdtempSync(join(rawDir, 'run-'));
      const rawRecord = join(runDir, 'record.json');
      const result = spawnSync(process.execPath, [join(ROOT, 'first-window-ab.mjs'),
        '--exe', resolve(v['--exe']), '--cwd', dirname(resolve(v['--exe'])),
        '--hold-ms', '8000', '--interval-ms', '250', '--grace-ms', '2000',
        '--require-enumerator', '--out', rawRecord,
      ], { encoding: 'utf8', windowsHide: true, timeout: 90000, maxBuffer: 8 * 1024 * 1024 });
      // Captured streams can include window titles or native errors: never echo or upload.
      writeFileSync(join(runDir, 'probe.stdout.log'), result.stdout ?? '');
      writeFileSync(join(runDir, 'probe.stderr.log'), result.stderr ?? '');
      provenance.probeExitCode = result.error ? null : result.status;
      try { payload = JSON.parse(readFileSync(rawRecord, 'utf8')); } catch { /* fixed failure summary below */ }
      summary = summarizeNativeProbe(payload, provenance);
    }
  } catch {
    summary = summarizeNativeProbe(null, provenance);
  }
  saveSafe(safeDir, summary);
  process.stdout.write(`native-acceptance=${summary.acceptance}; reason=${summary.reason}\n`);
  return summary.acceptance === 'passed' ? 0 : 1;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch { process.stderr.write('native-acceptance-failed: invalid configuration or output unavailable\n'); process.exitCode = 1; }
}
