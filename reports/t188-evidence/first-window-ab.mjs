#!/usr/bin/env node
/**
 * t188 — single-variable A/B probe for the Windows symptom
 * "the Qt child process is alive but never shows a first window".
 *
 * The delivered plugin spawns the Qt host at package/lib/host/launcher.js:104-109:
 *
 *     const child = spawn(resolved.path, options.args ?? [], {
 *         cwd: options.cwd,
 *         env: { ...process.env, ...options.env },
 *         stdio: ['pipe', 'pipe', 'pipe'],
 *         windowsHide: true,
 *     });
 *
 * This probe reproduces exactly that call and changes exactly one thing:
 * `windowsHide`. Everything else — executable, cwd, plain argv, the three pipes,
 * the Qt environment, the inherited parent environment — is held fixed, and the
 * probe asserts that the two arms differ in nothing else (see
 * optionsDifferOnlyInWindowsHide).
 *
 * For every arm it records, without guessing:
 *   - every top-level window of the child (and of the console host Windows
 *     attaches to it), visible or hidden, sampled over time;
 *   - the first moment a Qt main window and a console window appear;
 *   - the child's exit code / signal / lifetime;
 *   - the child's stderr, line by line, redacted.
 *
 * It starts only its own child, kills only that child's tree, and writes nothing
 * outside --out. It does not install, launch, or touch any real plugin.
 *
 * Usage (Windows, one shot):
 *   node first-window-ab.mjs ^
 *     --exe "%INSTDIR%\dsh-desktop\vendor\qt\windows-x64\app\dsh-qt-app.exe" ^
 *     --cwd "%INSTDIR%" ^
 *     --env QT_PLUGIN_PATH="%INSTDIR%\dsh-desktop\vendor\qt\windows-x64\app\plugins" ^
 *     --out "%TEMP%\t188-first-window-ab.json"
 *
 * Modes:
 *   --plan            print both arms' spawn options and exit (runs anywhere)
 *   --self-check      run the built-in invariant checks and exit (runs anywhere)
 *   --child-mode fake run the orchestrator against a stand-in child, so the
 *                     plumbing can be exercised on a host without Windows
 *   --enumerator none do not call PowerShell at all
 */

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir, tmpdir } from 'node:os';

export const PROBE_SCHEMA_VERSION = 3;

/**
 * Descendant depth the enumerator is asked for. The probe never enumerates an
 * unbounded tree: it asks for a fixed depth and records whether the answer hit
 * that bound, so a GUI process deeper than the limit is reported as "cannot be
 * excluded" instead of "no window" (t193 F3).
 */
export const DEFAULT_TREE_DEPTH = 6;

/** The three pipes the delivered launcher opens. */
export const STDIO = ['pipe', 'pipe', 'pipe'];

/**
 * Top-level window classes that mean "this is a console window", not "this is
 * the Qt main window". On Windows 10+ the console window belongs to conhost.exe
 * (or Windows Terminal), never to the console-subsystem child, which is why
 * classification also looks at the owning process.
 */
export const CONSOLE_WINDOW_CLASSES = [
  'ConsoleWindowClass',
  'PseudoConsoleWindow',
  'CASCADIA_HOSTING_WINDOW_CLASS',
];

/**
 * Qt's top-level main window class is exactly `Qt<digits>QWindowIcon`; the
 * digits are the Qt major version (`Qt652QWindowIcon`). The pattern is anchored
 * on purpose: `Qt652QWindowIconExtra` is not the main window, and a looser
 * prefix test let windows of unrelated processes in (t189 audit §3.2).
 */
export const QT_MAIN_WINDOW_CLASS = /^Qt\d*QWindowIcon$/i;

/**
 * Qt helper windows that share the `Qt…QWindow` prefix but are never the main
 * window: tooltips, tool/popup save-bits, the drag pixmap and plain popups.
 */
export const QT_HELPER_WINDOW_CLASS = /^Qt[\w.]*QWindow/i;

/**
 * Windows owned by the GUI stack or the input method that are not Qt windows at
 * all but are easy to mistake for one when a probe only asks "is this ours?".
 */
export const QT_AUX_WINDOW_CLASSES = ['Intermediate D3D Window', 'MSCTFIME UI', 'IME'];

const CONSOLE_HOST_PROCESS = /conhost|openconsole|windowsterminal/i;

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ENUMERATOR = join(HERE, 'enum-top-level-windows.ps1');

// ---------------------------------------------------------------- spawn shape

/**
 * Build the spawn options of the delivered launcher.
 *
 * `hide` is the single variable under test: true, false, or 'omit' (leave the
 * option out entirely, which is a third distinguishable shape to record).
 */
export function buildSpawnOptions({ cwd, env, hide, parentEnv = process.env }) {
  const options = {
    cwd,
    env: { ...parentEnv, ...(env ?? {}) },
    stdio: [...STDIO],
  };
  if (hide !== 'omit') options.windowsHide = Boolean(hide);
  return options;
}

/** The two (optionally three) arms of the experiment, from one fixed base. */
export function armSpawnOptions(base) {
  return {
    hide: buildSpawnOptions({ ...base, hide: true }),
    show: buildSpawnOptions({ ...base, hide: false }),
    omit: buildSpawnOptions({ ...base, hide: 'omit' }),
  };
}

function digestOptions(options) {
  const { windowsHide, env, ...rest } = options;
  const keys = Object.keys(env ?? {}).sort();
  return JSON.stringify({
    ...rest,
    envEntries: keys.map((key) => `${key}\u0000${env[key]}`),
  });
}

/**
 * The invariant that makes this an A/B: the arms must agree on executable, cwd,
 * argv, stdio shape and the whole environment, and disagree only on windowsHide.
 */
export function optionsDifferOnlyInWindowsHide(a, b) {
  if (digestOptions(a) !== digestOptions(b)) return false;
  const left = Object.prototype.hasOwnProperty.call(a, 'windowsHide') ? a.windowsHide : '<absent>';
  const right = Object.prototype.hasOwnProperty.call(b, 'windowsHide') ? b.windowsHide : '<absent>';
  return left !== right;
}

// ---------------------------------------------------------------- redaction

function escapeRegExp(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strip the things that must never leave the machine: absolute roots, the
 * Windows user name, token-shaped values, and long hex identifiers.
 */
export function redactLine(line, { roots = [] } = {}) {
  let text = redactPath(line, { roots });
  text = text.replace(/([A-Za-z]:\\Users\\)[^\\\s"']+/g, '$1<user>');
  text = text.replace(/\b(token|password|secret|apikey|api_key|key)=([^\s"']+)/gi, '$1=<redacted>');
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer <redacted>');
  text = text.replace(/\b[0-9a-f]{32,}\b/gi, '<hex>');
  if (text.length > 400) text = `${text.slice(0, 400)}…`;
  return text;
}

/**
 * Replace machine-local absolute roots only. Used for values the probe itself
 * supplies (argv, cwd, env overrides): those are our input, not the child's
 * output, so token/hex scrubbing would corrupt them for no benefit.
 */
export function redactPath(text, { roots = [] } = {}) {
  let value = String(text ?? '');
  const ordered = [...new Set(roots.filter((root) => typeof root === 'string' && root.length > 0))]
    .sort((a, b) => b.length - a.length);
  for (const root of ordered) {
    // Root prefix only: the identity-bearing part goes, the rest of the path
    // stays readable, which is what makes the record useful for diagnosis.
    value = value.replace(new RegExp(escapeRegExp(root), 'gi'), '<path>');
  }
  return value;
}

/** Every root that may appear in a child's output on this machine. */
export function defaultRoots({ cwd, exe } = {}) {
  const roots = [homedir(), tmpdir(), process.cwd(), cwd, exe ? dirname(exe) : undefined];
  return roots.filter((root) => typeof root === 'string' && root.length > 1);
}

// ---------------------------------------------------------------- classification

/** PIDs whose windows are worth reporting: the child and any console host. */
export function relevantPids(snapshot, childPid) {
  const pids = new Set([Number(childPid)]);
  for (const entry of snapshot?.processes ?? []) {
    // The enumerator already returns only the root and its descendants, so every
    // process in the snapshot is part of the tree under test: a Qt window is
    // owned by the GUI process, not by the node child the probe spawned.
    pids.add(Number(entry.pid));
    if (CONSOLE_HOST_PROCESS.test(String(entry.name ?? ''))) pids.add(Number(entry.pid));
  }
  return pids;
}

/** Normalize a reported decimal/hex owner handle; missing or invalid is unknown. */
export function ownerHandleOf(window) {
  const raw = window?.ownerHandle;
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'number' && !Number.isSafeInteger(raw)) return null;
  const text = String(raw).trim();
  if (!/^(?:-?\d+|0x[0-9a-f]+)$/i.test(text)) return null;
  return BigInt(text).toString(10);
}

/** True only when the snapshot positively says GW_OWNER returned NULL. */
export function ownerIsAbsent(window) {
  return ownerHandleOf(window) === '0';
}

/**
 * The probe directly spawns --exe, so only child.pid identifies the GUI under
 * test. A descendant's depth or executable name does not establish identity.
 * Descendant windows remain evidence, but never become main-window candidates.
 */
export function resolveAppPids({ childPid } = {}) {
  const pid = Number(childPid);
  return new Set(Number.isSafeInteger(pid) && pid > 0 ? [pid] : []);
}

function sameClass(className, candidates) {
  const upper = String(className ?? '').toUpperCase();
  return candidates.some((candidate) => candidate.toUpperCase() === upper);
}

/**
 * Sort one snapshot of top-level windows into the Qt main window, Qt helper
 * windows, console windows and everything the probe cannot identify.
 *
 * The main window is one exact class (`Qt<digits>QWindowIcon`), owned by no one
 * (GW_OWNER is NULL) and belongs to the exact process spawned by this probe. Anything else is recorded where it belongs instead of being promoted:
 * helper classes to `qtAux`, unknown classes and windows of foreign processes to
 * `unclassified`. Nothing is filtered out for being hidden: a hidden main window
 * is exactly what candidate A predicts.
 */
export function classifyWindows(windows, { childPid, pids = [], processes = [] } = {}) {
  const child = Number(childPid);
  const tree = new Set([child]);
  for (const pid of pids ?? []) tree.add(Number(pid));
  for (const proc of processes ?? []) tree.add(Number(proc.pid));
  const app = resolveAppPids({ childPid: child });

  const result = { qtMain: [], qtAux: [], console: [], unclassified: [] };
  const keep = (window, role, reason) => ({ ...window, role, reason });

  for (const window of windows ?? []) {
    const pid = Number(window.pid);
    const className = String(window.className ?? '');

    if (sameClass(className, CONSOLE_WINDOW_CLASSES)) {
      result.console.push(keep(window, 'console', 'console-class'));
      continue;
    }
    if (!tree.has(pid)) {
      // A window of a process the probe never spawned, even if it looks like Qt.
      result.unclassified.push(keep(window, 'unclassified', 'foreign-process'));
      continue;
    }
    if (QT_MAIN_WINDOW_CLASS.test(className)) {
      const owner = ownerHandleOf(window);
      if (owner === null) {
        // No owner field: the snapshot cannot prove the window is top-level.
        result.unclassified.push(keep(window, 'unclassified', 'owner-unknown'));
        continue;
      }
      if (owner !== '0') {
        result.qtAux.push(keep(window, 'qtAux', 'owned-window'));
        continue;
      }
      if (!app.has(pid)) {
        // Right class, no owner, inside the tree — but not a process the probe
        // can bind to what it spawned. Recorded, never promoted.
        result.unclassified.push(keep(window, 'unclassified', 'unresolved-identity'));
        continue;
      }
      result.qtMain.push(keep(window, 'qtMain', 'main-class'));
      continue;
    }
    if (QT_HELPER_WINDOW_CLASS.test(className) || sameClass(className, QT_AUX_WINDOW_CLASSES)) {
      result.qtAux.push(keep(window, 'qtAux', 'helper-class'));
      continue;
    }
    result.unclassified.push(keep(window, 'unclassified', 'unknown-class'));
  }
  return result;
}

/**
 * Read the main window out of one snapshot, or say why there is no verdict.
 *
 * `uncertain` is a real answer: two windows that both satisfy the main-window
 * predicate mean the probe cannot pick one, and a probe that picks one anyway
 * invents evidence. The same goes for a main-class window owned by a process the
 * probe cannot bind to what it spawned, for a process tree that hit the depth
 * limit, and for an enumerator that saw no top-level windows at all (the probe is
 * then looking at the wrong window station or desktop, not at an app without a
 * window).
 */
export function mainWindowVerdict(windows, options = {}) {
  const groups = classifyWindows(windows, options);
  const candidates = groups.qtMain.map((window) => ({ ...window, responsiveness: responsiveness(window) }));
  const unresolved = groups.unclassified.filter(
    (window) => window.reason === 'unresolved-identity' || window.reason === 'owner-unknown',
  );
  const treeTruncated = options.treeTruncated === true;
  const rawCount = options.windowCount;
  const windowCount = rawCount === undefined || rawCount === null ? null : Number(rawCount);

  if (windowCount === 0) {
    // An empty station is an environment fact, not an application fact: the
    // enumerator runs in the caller's window station and desktop, so zero
    // top-level windows means the probe cannot see the desktop the app is on.
    return {
      state: 'uncertain',
      count: 0,
      candidates: [],
      reason: 'environment-suspect: the enumerator saw no top-level windows at all, so the window station or desktop under observation is probably not the one the app is on',
    };
  }
  if (unresolved.length > 0) {
    return {
      state: 'uncertain',
      count: candidates.length,
      candidates,
      reason: `${unresolved.length} main-class window(s) belong to a process the probe cannot bind to the process it spawned (${unresolved
        .map((window) => `${window.className}@${window.pid}`)
        .join(', ')}); identity unresolved`,
    };
  }
  if (candidates.length === 0) {
    if (treeTruncated) {
      return {
        state: 'uncertain',
        count: 0,
        candidates: [],
        reason: 'no candidate, but the process tree hit the enumeration depth limit, so a GUI process below the limit cannot be excluded',
      };
    }
    return {
      state: 'absent',
      count: 0,
      candidates: [],
      reason: 'no window matches the Qt main-window predicate (class Qt<digits>QWindowIcon, no owner, owned by the spawned PID)',
    };
  }
  if (candidates.length > 1) {
    return {
      state: 'uncertain',
      count: candidates.length,
      candidates,
      reason: `${candidates.length} candidates match the Qt main-window predicate; the probe does not pick one`,
    };
  }
  const only = candidates[0];
  return {
    state: only.visible ? 'visible' : 'hidden',
    count: 1,
    candidates,
    reason: only.visible
      ? 'the single main-window candidate is visible'
      : 'the single main-window candidate exists but is not visible',
  };
}

/**
 * Responsiveness, recorded next to the window but never folded into its state.
 *
 * `IsHungAppWindow` and a `WM_NULL` round trip say whether the GUI thread pumps
 * messages. They say nothing about whether anything was painted: a frozen window
 * (t93-1) and a window that painted once and stopped look identical to them, and
 * a responsive window may still be blank. `painting` therefore stays 'unknown'
 * unless a screenshot is compared, which this probe does not do.
 */
export function responsiveness(window = {}) {
  return {
    hung: typeof window.hung === 'boolean' ? window.hung : null,
    responsive: typeof window.responsive === 'boolean' ? window.responsive : null,
    painting: 'unknown',
  };
}

function compactWindow(window, roots) {
  return {
    hwnd: String(window.hwnd ?? ''),
    pid: Number(window.pid),
    processName: String(window.processName ?? ''),
    className: String(window.className ?? ''),
    title: redactLine(window.title ?? '', { roots }),
    visible: Boolean(window.visible),
    ownerHandle: ownerHandleOf(window),
    ownerPid: Number(window.ownerPid ?? 0),
    role: String(window.role ?? ''),
    reason: String(window.reason ?? ''),
    responsiveness: responsiveness(window),
    rect: window.rect ?? null,
  };
}

// ---------------------------------------------------------------- enumerator

/**
 * Call the PowerShell enumerator once. Never throws: a host without Windows or
 * without PowerShell produces `{ available: false, reason }` and the probe
 * records that instead of pretending it observed anything.
 */
export function runEnumerator({
  rootPid,
  scriptPath = DEFAULT_ENUMERATOR,
  powershell = 'powershell.exe',
  timeoutMs = 30_000,
  platform = process.platform,
  roots = [],
  depth = DEFAULT_TREE_DEPTH,
} = {}) {
  if (platform !== 'win32') return { available: false, reason: 'not-windows', platform };
  if (!scriptPath || !existsSync(scriptPath)) {
    return { available: false, reason: 'enumerator-missing', scriptPath: basename(String(scriptPath ?? '')) };
  }
  const depthLimit = Number(depth);
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    scriptPath,
    '-RootPid',
    String(rootPid),
  ];
  // Ask for a bounded depth explicitly: the probe must not inherit whatever
  // default the script happens to carry, and it has to know the bound to report
  // truncation honestly (t193 F3).
  if (Number.isFinite(depthLimit)) args.push('-Depth', String(depthLimit));
  const result = spawnSync(powershell, args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) {
    return { available: false, reason: 'powershell-unavailable', detail: redactLine(result.error.message, { roots }) };
  }
  if (result.status !== 0) {
    return {
      available: false,
      reason: 'powershell-exit',
      status: result.status,
      stderr: redactLine(String(result.stderr ?? '').slice(0, 2000), { roots }),
    };
  }
  try {
    const parsed = JSON.parse(result.stdout);
    if (!parsed || Array.isArray(parsed) || parsed.schemaVersion !== PROBE_SCHEMA_VERSION ||
        parsed.rootPid !== Number(rootPid) || parsed.depthLimit !== depthLimit ||
        typeof parsed.treeTruncated !== 'boolean' || !Array.isArray(parsed.processes) ||
        !Array.isArray(parsed.windows) || !Number.isSafeInteger(parsed.windowCount) ||
        parsed.windowCount < 0 || parsed.windowCount !== parsed.windows.length ||
        parsed.processes.some((proc) => !proc || !Number.isSafeInteger(proc.pid) || proc.pid <= 0 ||
          !Number.isInteger(proc.depth) || proc.depth < 0) ||
        parsed.windows.some((window) => !window || !Number.isSafeInteger(window.pid) || window.pid <= 0 ||
          typeof window.visible !== 'boolean' || typeof window.className !== 'string' ||
          window.className.trim().length === 0)) {
      return { available: false, reason: 'invalid-snapshot' };
    }
    const processes = parsed.processes;
    const deepest = processes.reduce((max, proc) => Math.max(max, Number(proc.depth ?? 0)), 0);
    const truncated =
      parsed.treeTruncated === true || (Number.isFinite(depthLimit) && deepest >= depthLimit);
    const windowCount = Number.isFinite(Number(parsed.windowCount))
      ? Number(parsed.windowCount)
      : Array.isArray(parsed.windows)
        ? parsed.windows.length
        : null;
    return {
      ...parsed,
      available: true,
      depth: Number.isFinite(depthLimit) ? depthLimit : null,
      deepestDepth: deepest,
      windowCount,
      treeTruncated: truncated,
    };
  } catch (error) {
    return { available: false, reason: 'json-parse', detail: redactLine(error.message, { roots }) };
  }
}

// ---------------------------------------------------------------- one arm

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sha256OfFile(path) {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  } catch {
    return null;
  }
}

function killTree(child) {
  if (!child?.pid) return false;
  if (process.platform === 'win32') {
    const result = spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true });
    return result.status === 0;
  }
  try {
    return child.kill('SIGKILL');
  } catch {
    return false;
  }
}

/**
 * Run one arm to completion and return its record. The only difference between
 * the two arms of a real run is `spawnOptions.windowsHide`.
 */
export async function runArm({
  label,
  exe,
  args = [],
  spawnOptions,
  envOverrides = {},
  holdMs = 8000,
  intervalMs = 250,
  graceMs = 5000,
  enumerator = { enabled: true, scriptPath: DEFAULT_ENUMERATOR, powershell: 'powershell.exe' },
  roots = [],
  log = () => {},
} = {}) {
  const record = {
    schemaVersion: PROBE_SCHEMA_VERSION,
    arm: label,
    windowsHide: Object.prototype.hasOwnProperty.call(spawnOptions, 'windowsHide') ? spawnOptions.windowsHide : null,
    exe: { name: basename(String(exe ?? '')), sha256: exe ? sha256OfFile(exe) : null },
    cwd: spawnOptions.cwd === undefined ? '<inherited>' : redactPath(spawnOptions.cwd, { roots }),
    argv: args.map((arg) => redactPath(arg, { roots })),
    envOverrides: Object.fromEntries(Object.entries(envOverrides).map(([key, value]) => [key, redactPath(String(value), { roots })])),
    stdio: spawnOptions.stdio,
    observation: { holdMs, intervalMs, graceMs },
    samples: [],
    firstSeen: { qtMain: null, qtAux: null, console: null, unclassified: null },
    mainWindow: { firstState: null, lastState: null, states: [] },
    // Partial-evidence bookkeeping: `samplesTruncated` says the run lost its
    // enumerator before the hold window ended, so `mainWindowLastState` must not
    // be read as the state at the end of the run (t193 F5).
    samplesTruncated: false,
    windowCount: null,
    treeTruncated: null,
    enumeratorDepth: null,
    child: null,
    stdout: { bytes: 0, head: '' },
    stderr: { bytes: 0, lines: [], truncated: false },
    enumerator: null,
  };

  if (!exe || !existsSync(exe)) {
    record.error = 'exe-missing';
    return record;
  }

  const startedAt = Date.now();
  let child;
  try {
    child = spawn(exe, args, spawnOptions);
  } catch (error) {
    record.error = `spawn-failed: ${redactLine(error.message, { roots })}`;
    return record;
  }

  const stdoutChunks = [];
  let stderrBuffer = '';
  const seen = new Map();
  const spawnError = [];
  child.on('error', (error) => spawnError.push(redactLine(error.message, { roots })));

  child.stdout?.on('data', (chunk) => {
    record.stdout.bytes += chunk.length;
    if (stdoutChunks.length < 64) stdoutChunks.push(chunk);
  });
  child.stderr?.on('data', (chunk) => {
    record.stderr.bytes += chunk.length;
    stderrBuffer += chunk.toString('utf8');
    const lines = stderrBuffer.split(/\r?\n/);
    stderrBuffer = lines.pop() ?? '';
    for (const line of lines) {
      if (record.stderr.lines.length >= 80) {
        record.stderr.truncated = true;
        continue;
      }
      record.stderr.lines.push(redactLine(line, { roots }));
    }
  });
  // stdin stays open for the whole observation window: the delivered launcher
  // keeps it open too, and closing it early would change the child's behaviour.

  const exited = new Promise((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
    child.on('error', () => resolve({ code: null, signal: null }));
  });
  let exitInfo = null;
  exited.then((info) => { exitInfo = info; });

  const childPid = child.pid;
  while (Date.now() - startedAt < holdMs) {
    if (exitInfo) break;
    if (!enumerator.enabled) {
      record.enumerator = { available: false, reason: 'disabled' };
      break;
    }
    const snapshot = runEnumerator({ rootPid: childPid, scriptPath: enumerator.scriptPath, powershell: enumerator.powershell, roots, depth: enumerator.depth ?? DEFAULT_TREE_DEPTH });
    const tMs = Date.now() - startedAt;
    if (!snapshot.available) {
      // Losing the enumerator mid-run is evidence in its own right: everything
      // sampled so far stands, but the window is now partial and a "last state"
      // taken from it would read as an observation of the end of the run.
      record.enumerator = snapshot;
      if (record.samples.length > 0) record.samplesTruncated = true;
      record.mainWindow.lastState = null;
      break;
    }
    record.enumerator = { available: true, schemaVersion: snapshot.schemaVersion, depth: snapshot.depth };
    const pids = relevantPids(snapshot, childPid);
    const processes = snapshot.processes ?? [];
    const options = {
      childPid,
      pids,
      processes,
      treeTruncated: snapshot.treeTruncated === true,
      windowCount: snapshot.windowCount ?? null,
    };
    const groups = classifyWindows(snapshot.windows, options);
    const verdict = mainWindowVerdict(snapshot.windows, options);
    record.windowCount = snapshot.windowCount ?? null;
    record.treeTruncated = snapshot.treeTruncated === true;
    record.enumeratorDepth = snapshot.depth ?? null;
    if (!record.mainWindow.firstState) record.mainWindow.firstState = verdict.state;
    record.mainWindow.lastState = verdict.state;
    if (!record.mainWindow.states.includes(verdict.state)) record.mainWindow.states.push(verdict.state);
    const sample = {
      tMs,
      processes,
      windowCount: snapshot.windowCount ?? null,
      treeTruncated: snapshot.treeTruncated === true,
      verdict: { state: verdict.state, count: verdict.count, reason: verdict.reason },
      qtMain: [],
      qtAux: [],
      console: [],
      unclassified: [],
    };
    for (const kind of ['qtMain', 'qtAux', 'console', 'unclassified']) {
      for (const window of groups[kind]) {
        const compact = compactWindow(window, roots);
        sample[kind].push(compact);
        if (!seen.has(compact.hwnd)) {
          seen.set(compact.hwnd, { kind, tMs, ...compact });
          if (!record.firstSeen[kind]) record.firstSeen[kind] = { tMs, ...compact };
          log(`[${label}] first ${kind} window at +${tMs}ms: ${compact.className} visible=${compact.visible}`);
        }
      }
    }
    record.samples.push(sample);
    await sleep(intervalMs);
  }

  if (!exitInfo) {
    child.stdin?.end();
    const deadline = Date.now() + graceMs;
    while (Date.now() < deadline && !exitInfo) await sleep(50);
  }
  let killed = false;
  if (!exitInfo) {
    killed = killTree(child);
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !exitInfo) await sleep(50);
  }

  if (stderrBuffer.length > 0 && record.stderr.lines.length < 80) {
    record.stderr.lines.push(redactLine(stderrBuffer, { roots }));
  }
  record.stdout.head = redactLine(Buffer.concat(stdoutChunks).toString('utf8').slice(0, 2000), { roots });
  record.child = {
    pid: childPid ?? null,
    exitCode: exitInfo?.code ?? null,
    signal: exitInfo?.signal ?? null,
    killed,
    lifetimeMs: Date.now() - startedAt,
    spawnErrors: spawnError,
  };
  if (record.samples.length === 0 && record.enumerator === null) {
    record.enumerator = { available: false, reason: 'not-sampled' };
  }
  return record;
}

// ---------------------------------------------------------------- CLI

function parseArgs(argv) {
  const options = {
    exe: null,
    cwd: null,
    args: [],
    env: {},
    out: null,
    holdMs: 8000,
    intervalMs: 250,
    graceMs: 5000,
    plan: false,
    selfCheck: false,
    childMode: null,
    enumerator: 'auto',
    requireEnumerator: false,
    omitArm: false,
    powershell: 'powershell.exe',
  };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const next = () => {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`missing value for ${token}`);
      index += 1;
      return value;
    };
    if (token === '--exe') options.exe = next();
    else if (token === '--cwd') options.cwd = next();
    else if (token === '--arg') options.args.push(next());
    else if (token === '--args') options.args = next().split(',').filter(Boolean);
    else if (token === '--env') {
      const pair = next();
      const split = pair.indexOf('=');
      if (split <= 0) throw new Error(`--env expects KEY=VALUE, got ${pair}`);
      options.env[pair.slice(0, split)] = pair.slice(split + 1);
    } else if (token === '--out') options.out = next();
    else if (token === '--hold-ms') options.holdMs = Number(next());
    else if (token === '--interval-ms') options.intervalMs = Number(next());
    else if (token === '--grace-ms') options.graceMs = Number(next());
    else if (token === '--child-mode') options.childMode = next();
    else if (token === '--enumerator') options.enumerator = next();
    else if (token === '--powershell') options.powershell = next();
    else if (token === '--plan') options.plan = true;
    else if (token === '--self-check') options.selfCheck = true;
    else if (token === '--require-enumerator') options.requireEnumerator = true;
    else if (token === '--omit-arm') options.omitArm = true;
    else if (token === '--help' || token === '-h') options.help = true;
    else throw new Error(`unknown argument: ${token}`);
  }
  return options;
}

const USAGE = `first-window-ab.mjs — single-variable windowsHide A/B probe

  --exe PATH              Qt executable to spawn (required for a real run)
  --cwd PATH              working directory handed to the child
  --arg VALUE             one argv entry (repeatable)
  --args a,b,c            argv entries, comma separated
  --env KEY=VALUE         extra environment entry (repeatable), e.g. QT_PLUGIN_PATH
  --out FILE              write the JSON record here
  --hold-ms N             how long to keep the child alive while sampling (default 8000)
  --interval-ms N         sampling period (default 250)
  --grace-ms N            how long to wait for exit after stdin closes (default 5000)
  --enumerator auto|none  call enum-top-level-windows.ps1, or do not (default auto)
  --powershell PATH       PowerShell binary (default powershell.exe)
  --require-enumerator    exit 3 when the enumerator is unavailable
  --omit-arm              also run a third arm with windowsHide omitted
  --child-mode fake       spawn this Node binary as a stand-in child (plumbing test)
  --plan                  print both arms' spawn options and exit
  --self-check            run built-in invariant checks and exit
  --help                  this text
`;

const FAKE_CHILD_SOURCE = [
  "process.stdout.write('fake-qt: started\\n');",
  "process.stderr.write('qt: could not load the platform plugin from ' + (process.env.T188_FAKE_ROOT || '<unset>') + '\\\\plugins\\n');",
  "process.stderr.write('qt: token=deadbeefdeadbeefdeadbeefdeadbeef\\n');",
  "setTimeout(() => process.exit(7), 250);",
].join('\n');

function selfCheck() {
  const failures = [];
  const check = (name, condition, detail) => {
    if (!condition) failures.push({ name, detail });
  };

  const base = { cwd: '/tmp/work', env: { QT_PLUGIN_PATH: '/tmp/work/app/plugins' }, parentEnv: { PATH: '/usr/bin', HOME: '/home/x' } };
  const arms = armSpawnOptions(base);
  check('arms differ only in windowsHide', optionsDifferOnlyInWindowsHide(arms.hide, arms.show));
  check('omit arm differs from hide arm', optionsDifferOnlyInWindowsHide(arms.hide, arms.omit));
  check('omit arm has no windowsHide key', !Object.prototype.hasOwnProperty.call(arms.omit, 'windowsHide'));
  check('stdio is three pipes', JSON.stringify(arms.hide.stdio) === JSON.stringify(['pipe', 'pipe', 'pipe']));
  check('env merges over parent', arms.hide.env.PATH === '/usr/bin' && arms.hide.env.QT_PLUGIN_PATH === '/tmp/work/app/plugins');
  check('cwd is preserved', arms.hide.cwd === '/tmp/work');
  check('windowsHide true arm is true', arms.hide.windowsHide === true && arms.show.windowsHide === false);

  const windows = [
    { hwnd: '1', pid: 100, className: 'Qt652QWindowIcon', title: 'EAC', visible: true, ownerHandle: '0' },
    { hwnd: '2', pid: 100, className: 'Intermediate D3D Window', title: '', visible: false, ownerHandle: '0' },
    { hwnd: '3', pid: 200, processName: 'conhost.exe', className: 'ConsoleWindowClass', title: 'EAC console', visible: true, ownerHandle: '0' },
    { hwnd: '4', pid: 999, className: 'Progman', title: 'Program Manager', visible: true, ownerHandle: '0' },
    { hwnd: '5', pid: 100, className: 'SomeFutureQtClass', title: 'x', visible: false, ownerHandle: '0' },
  ];
  const tree = [
    { pid: 100, parentPid: 1, name: 'node.exe', depth: 0 },
    { pid: 101, parentPid: 100, name: 'dsh-qt-app.exe', depth: 1 },
    { pid: 102, parentPid: 101, name: 'qt-helper.exe', depth: 2 },
  ];
  const groups = classifyWindows(windows, { childPid: 100, pids: new Set([100, 200]), processes: tree });
  check('qt main window classified', groups.qtMain.some((w) => w.hwnd === '1'));
  check('qt aux window classified', groups.qtAux.some((w) => w.hwnd === '2'));
  check('console window classified', groups.console.some((w) => w.hwnd === '3'));
  check('foreign window unclassified', groups.unclassified.some((w) => w.hwnd === '4' && w.reason === 'foreign-process'));
  check('unknown class is unclassified, not qt main', groups.unclassified.some((w) => w.hwnd === '5' && w.reason === 'unknown-class'));
  check('unknown class never reaches qtMain', !groups.qtMain.some((w) => w.hwnd === '5'));
  check('hidden qt main window is not dropped', mainWindowVerdict([
    { hwnd: '6', pid: 101, className: 'Qt652QWindowIcon', visible: false, ownerHandle: '0' },
    { hwnd: '7', pid: 101, className: 'Qt652QWindowToolTip', visible: true, ownerHandle: '0' },
  ], { childPid: 101, processes: tree }).state === 'hidden');
  check('two main candidates are uncertain', mainWindowVerdict([
    { hwnd: '8', pid: 101, className: 'Qt652QWindowIcon', visible: true, ownerHandle: '0' },
    { hwnd: '9', pid: 101, className: 'Qt652QWindowIcon', visible: true, ownerHandle: '0' },
  ], { childPid: 101, processes: tree }).state === 'uncertain');
  check('a main window of an unbound process is uncertain', mainWindowVerdict([
    { hwnd: '12', pid: 102, className: 'Qt652QWindowIcon', visible: true, ownerHandle: '0' },
  ], { childPid: 100, processes: tree }).state === 'uncertain');
  check('a window with an owner handle is not the main window', classifyWindows([
    { hwnd: '13', pid: 101, className: 'Qt652QWindowIcon', visible: true, ownerHandle: '328' },
  ], { childPid: 100, processes: tree }).qtMain.length === 0);
  check('an empty station is uncertain, not absent', mainWindowVerdict([], { childPid: 100, processes: tree, windowCount: 0 }).state === 'uncertain');
  check('responsiveness never claims paint', responsiveness({ hung: true, responsive: false }).painting === 'unknown');

  const redacted = redactLine('open /home/x/app/qml/main.qml failed token=abc123 deadbeefdeadbeefdeadbeefdeadbeef', { roots: ['/home/x'] });
  check('root redacted', redacted.includes('<path>') && !redacted.includes('/home/x'));
  check('token redacted', redacted.includes('token=<redacted>') && !redacted.includes('abc123'));
  check('hex redacted', redacted.includes('<hex>'));
  check('windows user redacted', redactLine('C:\\Users\\alice\\AppData\\Roaming', { roots: [] }) === 'C:\\Users\\<user>\\AppData\\Roaming');
  check('long line truncated', redactLine('x'.repeat(1000), { roots: [] }).length <= 401);

  const offline = runEnumerator({ rootPid: 1, platform: 'linux' });
  check('enumerator reports not-windows', offline.available === false && offline.reason === 'not-windows');

  if (failures.length === 0) {
    process.stdout.write('self-check: all checks passed\n');
    return 0;
  }
  for (const failure of failures) process.stderr.write(`self-check FAILED: ${failure.name}${failure.detail ? ` (${failure.detail})` : ''}\n`);
  return 1;
}

async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`${error.message}\n\n${USAGE}`);
    return 2;
  }
  if (options.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (options.selfCheck) return selfCheck();

  const exe = options.childMode === 'fake' ? process.execPath : options.exe;
  const args = options.childMode === 'fake' ? ['-e', FAKE_CHILD_SOURCE] : options.args;
  const envOverrides = options.childMode === 'fake'
    ? { ...options.env, T188_FAKE_ROOT: options.env.T188_FAKE_ROOT ?? homedir() }
    : options.env;
  const roots = defaultRoots({ cwd: options.cwd ?? undefined, exe });

  const arms = armSpawnOptions({ cwd: options.cwd ?? undefined, env: envOverrides });
  const plan = {
    exe: exe ? basename(exe) : null,
    argvCount: args.length,
    cwd: options.cwd,
    envKeys: Object.keys(envOverrides).sort(),
    arms: [
      { label: 'windowsHide:true', windowsHide: arms.hide.windowsHide, stdio: arms.hide.stdio },
      { label: 'windowsHide:false', windowsHide: arms.show.windowsHide, stdio: arms.show.stdio },
    ],
    invariant: optionsDifferOnlyInWindowsHide(arms.hide, arms.show)
      ? 'arms differ only in windowsHide'
      : 'ARMS DIFFER IN MORE THAN windowsHide — this is a bug, do not run',
  };
  if (options.omitArm) plan.arms.push({ label: 'windowsHide:omitted', windowsHide: '<absent>', stdio: arms.omit.stdio });
  if (options.plan) {
    process.stdout.write(`${JSON.stringify({ plan, schemaVersion: PROBE_SCHEMA_VERSION }, null, 2)}\n`);
    return 0;
  }
  if (!optionsDifferOnlyInWindowsHide(arms.hide, arms.show)) {
    process.stderr.write('refusing to run: the two arms differ in more than windowsHide\n');
    return 2;
  }
  if (!exe || !existsSync(exe)) {
    process.stderr.write(`executable not found: ${exe ?? '<none>'}\n`);
    return 4;
  }

  const enumerator = {
    enabled: options.enumerator !== 'none',
    scriptPath: DEFAULT_ENUMERATOR,
    powershell: options.powershell,
  };
  const log = (message) => process.stderr.write(`${message}\n`);
  const records = [];
  for (const [label, spawnOptions] of [['windowsHide:true', arms.hide], ['windowsHide:false', arms.show]]) {
    records.push(await runArm({
      label,
      exe,
      args,
      spawnOptions,
      envOverrides,
      holdMs: options.holdMs,
      intervalMs: options.intervalMs,
      graceMs: options.graceMs,
      enumerator,
      roots,
      log,
    }));
  }
  if (options.omitArm) {
    records.push(await runArm({
      label: 'windowsHide:omitted',
      exe,
      args,
      spawnOptions: arms.omit,
      envOverrides,
      holdMs: options.holdMs,
      intervalMs: options.intervalMs,
      graceMs: options.graceMs,
      enumerator,
      roots,
      log,
    }));
  }

  const payload = {
    schemaVersion: PROBE_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    platform: process.platform,
    node: process.version,
    plan,
    arms: records,
    verdicts: records.map((record) => ({
      arm: record.arm,
      qtMainSeen: Boolean(record.firstSeen.qtMain),
      qtMainVisible: record.firstSeen.qtMain ? record.firstSeen.qtMain.visible : null,
      qtMainFirstSeenMs: record.firstSeen.qtMain ? record.firstSeen.qtMain.tMs : null,
      consoleSeen: Boolean(record.firstSeen.console),
      unclassifiedSeen: Boolean(record.firstSeen.unclassified),
      mainWindowFirstState: record.mainWindow.firstState,
      mainWindowLastState: record.samplesTruncated ? null : record.mainWindow.lastState,
      mainWindowStates: record.mainWindow.states,
      samplesTruncated: Boolean(record.samplesTruncated),
      samplesTaken: record.samples.length,
      windowCount: record.windowCount,
      treeTruncated: record.treeTruncated,
      enumeratorDepth: record.enumeratorDepth,
      exitCode: record.child?.exitCode ?? null,
      enumeratorAvailable: Boolean(record.enumerator?.available),
      enumeratorReason: record.enumerator?.available ? null : record.enumerator?.reason ?? null,
    })),
  };
  if (options.out) {
    mkdirSync(dirname(options.out), { recursive: true });
    writeFileSync(options.out, `${JSON.stringify(payload, null, 2)}\n`);
  }
  process.stdout.write(`${JSON.stringify(payload.verdicts, null, 2)}\n`);

  const unavailable = records.some((record) => !record.enumerator?.available || record.samplesTruncated);
  if (options.requireEnumerator && unavailable) {
    process.stderr.write('enumerator unavailable or sampling incomplete for at least one arm: no complete A/B window evidence was collected\n');
    return 3;
  }
  return 0;
}

const invokedDirectly = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      process.stderr.write(`probe failed: ${error?.stack ?? error}\n`);
      process.exit(1);
    },
  );
}
