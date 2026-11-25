'use strict';

/**
 * t76 验收驱动：默认入口修复（t73 F-1..F-5）的运行期证据。
 *
 *   node reports/t76-default-entry-e2e.cjs \
 *     --root <工作树>/dsh-desktop \
 *     --cache /data/qt-phase3/tmp/t55/e2e-root/vendor/qt \
 *     --base /data/qt-phase3/tmp/t76 \
 *     --node <node 22 可执行文件>
 *
 * 四轮，全部走**真实用户命令** `scripts/desktop-launch.js`：
 *
 *   1. 首次启动（没有 settings.json）+ 载荷齐全 → entry=qt、内核零监听、渲染成功
 *   2. 首次启动 + 载荷缺失                     → entry=prompt、exit 3、零监听、不写 settings
 *   3. 显式要求 WebUI（--web）                 → entry=web、真实监听、退出回收
 *   4. 旧配置（有其它键、无入口偏好）           → entry=qt、零监听、settings.json 逐字节不变
 *
 * 参数全部可覆盖（无硬编码绝对路径）；只读已校验缓存，不重新打包工件。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (!flag.startsWith('--')) throw new Error(`未知参数 ${flag}`);
    const key = flag.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const value = argv[i + 1];
    if (!value || value.startsWith('--')) throw new Error(`${flag} 需要一个值`);
    out[key] = value;
    i += 1;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const ROOT = path.resolve(args.root || path.join(__dirname, '..', 'dsh-desktop'));
const CACHE = path.resolve(args.cache || path.join(ROOT, 'vendor', 'qt'));
const BASE = path.resolve(args.base || fs.mkdtempSync(path.join(os.tmpdir(), 't76-')));
const NODE_BIN = args.node ? path.resolve(args.node) : process.execPath;
const GRACE_MS = Number(args.graceMs || 8000);
const TIMEOUT_MS = Number(args.timeoutMs || 180000);
const CLI = path.join(ROOT, 'scripts', 'desktop-launch.js');
const PROBE_MODULE = path.join(ROOT, 'lib', 'desktop', 'qt-entry-probe.js');

fs.mkdirSync(BASE, { recursive: true });
const EMPTY_CACHE = path.join(BASE, 'empty-cache');
fs.mkdirSync(EMPTY_CACHE, { recursive: true });

/**
 * Qt 应用需要可用的显示后端：优先用 --display 指定的 X server，否则起一个私有 Xvfb，
 * 都没有时退回 QT_QPA_PLATFORM=offscreen（仍能验证桥与渲染，只是没有窗口系统）。
 */
function startDisplay() {
  const requested = args.display;
  if (requested) {
    process.stdout.write(`display=${requested}（由参数指定）\n`);
    return { env: { DISPLAY: requested }, stop() {} };
  }
  const hasXvfb = spawnSync('sh', ['-c', 'command -v Xvfb'], { encoding: 'utf8' }).status === 0;
  if (!hasXvfb) {
    process.stdout.write('display=offscreen（未找到 Xvfb，改用 QT_QPA_PLATFORM=offscreen）\n');
    return { env: { QT_QPA_PLATFORM: 'offscreen' }, stop() {} };
  }
  for (let num = 90; num < 120; num += 1) {
    if (fs.existsSync(`/tmp/.X11-unix/X${num}`)) continue;
    const child = spawn('Xvfb', [`:${num}`, '-screen', '0', '1280x800x24', '-nolisten', 'tcp'], { stdio: 'ignore' });
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline && !fs.existsSync(`/tmp/.X11-unix/X${num}`)) {
      spawnSync('sleep', ['0.1']);
    }
    if (fs.existsSync(`/tmp/.X11-unix/X${num}`)) {
      process.stdout.write(`display=:${num}（私有 Xvfb pid=${child.pid}）\n`);
      return {
        env: { DISPLAY: `:${num}` },
        stop() {
          try {
            child.kill('SIGTERM');
          } catch {
            /* 已退出 */
          }
        },
      };
    }
    try {
      child.kill('SIGKILL');
    } catch {
      /* 已退出 */
    }
  }
  throw new Error('无法启动 Xvfb');
}

const results = [];
let DISPLAY_ENV = {};
let displayStop = () => {};
function check(name, ok, detail) {
  results.push({ name, ok: Boolean(ok), detail: detail === undefined ? '' : String(detail) });
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}\n`);
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

function procTable() {
  const table = new Map();
  for (const entry of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    let stat = '';
    try {
      stat = fs.readFileSync(`/proc/${entry}/stat`, 'utf8');
    } catch {
      continue;
    }
    const tail = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    let cmd = '';
    try {
      cmd = fs.readFileSync(`/proc/${entry}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' ');
    } catch {
      cmd = '';
    }
    table.set(Number(entry), { ppid: Number(tail[1]), cmd });
  }
  return table;
}

function descendants(rootPid) {
  const table = procTable();
  const found = [];
  const queue = [rootPid];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const [pid, info] of table) {
      if (info.ppid === current) {
        found.push({ pid, cmd: info.cmd });
        queue.push(pid);
      }
    }
  }
  return found;
}

/** ss -ltnpH → [{ local, port, pid }] */
function listeners() {
  const run = spawnSync('ss', ['-ltnpH'], { encoding: 'utf8' });
  if (run.status !== 0) return [];
  const rows = [];
  for (const line of run.stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    const local = parts[3] || '';
    const port = Number(local.split(':').pop() || '0');
    const pidMatch = trimmed.match(/pid=(\d+)/);
    rows.push({ local, port, pid: pidMatch ? Number(pidMatch[1]) : null });
  }
  return rows;
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await sleep(100);
  }
  process.stdout.write(`TIMEOUT waiting for ${label}\n`);
  return false;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * 跑一轮：起 CLI → 收事件 → 采样监听/进程树 → SIGTERM → 等退出。
 * spec = { name, settings, cache, extraArgs, expectEntry, expectStarted, expectListening, expectExit, expectSettings, expectRender }
 */
async function runRound(spec) {
  const dir = path.join(BASE, spec.name);
  const home = path.join(dir, 'home');
  const userDataDir = path.join(dir, 'desktop');
  fs.mkdirSync(userDataDir, { recursive: true });
  const settingsFile = path.join(userDataDir, 'settings.json');
  const out = path.join(dir, 'out');
  fs.mkdirSync(out, { recursive: true });
  if (spec.settings) {
    fs.writeFileSync(settingsFile, `${JSON.stringify(spec.settings, null, 2)}\n`);
  } else {
    try {
      fs.unlinkSync(settingsFile);
    } catch {
      /* 本来就不存在 */
    }
  }
  const settingsBefore = fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile, 'utf8') : null;
  const probeFile = path.join(out, 'probe.json');
  const logFile = path.join(out, 'cli.log');
  const log = fs.createWriteStream(logFile);

  const before = new Set(listeners().map((row) => row.local));
  const cache = spec.cache === 'empty' ? EMPTY_CACHE : CACHE;
  const cliArgs = [
    CLI,
    '--json',
    '--root', ROOT,
    '--cache', cache,
    '--home', home,
    '--user-data-dir', userDataDir,
    '--node', NODE_BIN,
    '--grace-ms', String(GRACE_MS),
    '--timeout-ms', String(TIMEOUT_MS),
  ];
  if (spec.expectStarted) {
    cliArgs.push('--probe-file', PROBE_MODULE, '--exit-after-ms', '15000');
  }
  cliArgs.push(...(spec.extraArgs || []));

  const env = { ...process.env, ...DISPLAY_ENV };
  delete env.DSH_EAC_QT_DESKTOP;
  delete env.DSH_EAC_QT_FALLBACK;
  if (spec.expectStarted) {
    env.DSH_EAC_QT_PROBE_FILE = probeFile;
    env.DSH_EAC_QT_PROBE_TIMEOUT_MS = '90000';
  }
  const cli = spawn(NODE_BIN, cliArgs, { env, stdio: ['ignore', 'pipe', 'pipe'] });

  const events = [];
  let buffered = '';
  cli.stdout.on('data', (chunk) => {
    log.write(chunk);
    buffered += chunk.toString();
    let index = buffered.indexOf('\n');
    while (index >= 0) {
      const line = buffered.slice(0, index).trim();
      buffered = buffered.slice(index + 1);
      if (line) {
        try {
          events.push(JSON.parse(line));
        } catch {
          events.push({ event: 'raw', message: line });
        }
      }
      index = buffered.indexOf('\n');
    }
  });
  cli.stderr.on('data', (chunk) => log.write(chunk));
  const exited = new Promise((resolve) => cli.on('exit', (code, signal) => resolve({ code, signal })));
  const exit = exited;

  const prefix = `[${spec.name}]`;
  await waitFor(() => events.some((event) => event.event === 'plan'), TIMEOUT_MS, `${spec.name} plan`);
  const planEvent = events.find((event) => event.event === 'plan');
  check(`${prefix} plan.entry=${spec.expectEntry}`, Boolean(planEvent) && planEvent.entry === spec.expectEntry, planEvent ? `entry=${planEvent.entry} reason=${planEvent.reason} profile=${planEvent.profile}` : 'no plan event');

  let tree = [{ pid: cli.pid, cmd: 'cli' }];
  let sample = { listeners: [], tree: [] };
  if (spec.expectStarted) {
    const startedOk = await waitFor(() => events.some((event) => event.event === 'started' || event.event === 'error'), TIMEOUT_MS, `${spec.name} started`);
    const started = events.find((event) => event.event === 'started');
    check(`${prefix} 走到 started`, startedOk && Boolean(started), JSON.stringify(started || events.slice(-3)));
    if (started) {
      if (spec.expectListening === 'none') {
        check(`${prefix} started.port=0（内核不监听）`, started.port === 0, `port=${started.port} url=${started.webUrl || '(none)'}`);
      } else {
        check(`${prefix} started.port>0（真实监听）`, started.port > 0, `port=${started.port}`);
      }
    }
    // 等 Qt 就绪再采样（探针写盘即代表插件已 connected）
    if (spec.expectRender) {
      await waitFor(() => fs.existsSync(probeFile) || !pidAlive(cli.pid), GRACE_MS + 12000, `${spec.name} probe`);
    } else {
      await sleep(3000);
    }
    tree = [{ pid: cli.pid, cmd: 'cli' }, ...descendants(cli.pid)];
    const treePids = new Set(tree.map((item) => item.pid));
    const during = listeners();
    sample = { listeners: during, tree };
    const own = during.filter((row) => row.pid !== null && treePids.has(row.pid));
    const leaked = during.filter((row) => !before.has(row.local));
    if (spec.expectListening === 'none') {
      check(`${prefix} 进程树零监听`, own.length === 0, JSON.stringify(own));
      check(`${prefix} 运行期无新增端口`, leaked.length === 0, JSON.stringify(leaked.map((row) => row.local)));
    } else {
      check(`${prefix} 进程树内确有监听`, own.length > 0, JSON.stringify(own));
    }
  } else {
    const done = await exit;
    check(`${prefix} 未启动内核即退出`, events.some((event) => event.event === 'plan') && !events.some((event) => event.event === 'started'), `events=${events.map((event) => event.event).join(',')}`);
    check(`${prefix} 退出码=${spec.expectExit}`, done.code === spec.expectExit, `exit=${done.code}`);
    const during = listeners();
    const leaked = during.filter((row) => !before.has(row.local));
    check(`${prefix} 缺件时零监听`, leaked.length === 0, JSON.stringify(leaked.map((row) => row.local)));
    tree = [];
  }

  if (spec.expectStarted) {
    cli.kill('SIGTERM');
    const done = await exit;
    check(`${prefix} CLI 响应 SIGTERM 且退出码=${spec.expectExit}`, done.code === spec.expectExit, `exit=${done.code} signal=${done.signal}`);
    const alive = await (async () => {
      const deadline = Date.now() + 15000;
      let remaining = [];
      while (Date.now() < deadline) {
        remaining = tree.map((item) => item.pid).filter((pid) => pidAlive(pid));
        if (remaining.length === 0) return remaining;
        await sleep(200);
      }
      return remaining;
    })();
    check(`${prefix} 进程树无残留`, alive.length === 0, JSON.stringify(alive));
    const after = listeners();
    const leakedAfter = after.filter((row) => !before.has(row.local));
    check(`${prefix} 退出后监听回基线`, leakedAfter.length === 0, JSON.stringify(leakedAfter.map((row) => row.local)));
  }

  // settings.json：只有 WebUI 入口才允许写 webPort，其它情况必须原样。
  const settingsAfter = fs.existsSync(settingsFile) ? fs.readFileSync(settingsFile, 'utf8') : null;
  if (spec.expectSettings === 'absent') {
    check(`${prefix} 未凭空创建 settings.json`, settingsAfter === null, settingsFile);
  } else if (spec.expectSettings === 'unchanged') {
    check(`${prefix} settings.json 逐字节未变`, settingsAfter === settingsBefore, settingsBefore === null ? 'was absent' : `${settingsBefore.length}B`);
  }

  // 渲染证据（只在 Qt 轮）
  if (spec.expectRender) {
    const probe = readJson(probeFile);
    check(`${prefix} Qt 桥 connected 并完成渲染`, Boolean(probe && probe.ok), probe ? `states=${JSON.stringify(probe.states)} handled=${probe.host && probe.host.handled} failed=${probe.host && probe.host.failed}` : 'no probe');
    check(`${prefix} 渲染内容来自 N-API`, Boolean(probe && probe.render && /eac qt entry probe/.test(probe.render.html || '')), probe && probe.render ? JSON.stringify(probe.render.html) : 'none');
  }

  return { name: spec.name, plan: planEvent, events, sample, settingsBefore, settingsAfter };
}

async function main() {
  process.stdout.write(`root=${ROOT}\ncache=${CACHE}\nbase=${BASE}\nnode=${NODE_BIN}\n`);
  const display = startDisplay();
  DISPLAY_ENV = display.env;
  displayStop = display.stop;
  const rounds = [];

  rounds.push(await runRound({
    name: 'first-run-payload',
    settings: null,
    cache: 'good',
    expectEntry: 'qt',
    expectStarted: true,
    expectListening: 'none',
    expectExit: 0,
    expectSettings: 'absent',
    expectRender: true,
  }));

  rounds.push(await runRound({
    name: 'first-run-missing',
    settings: null,
    cache: 'empty',
    expectEntry: 'prompt',
    expectStarted: false,
    expectListening: 'none',
    expectExit: 3,
    expectSettings: 'absent',
  }));

  rounds.push(await runRound({
    name: 'explicit-web',
    settings: null,
    cache: 'good',
    expectEntry: 'web',
    expectStarted: true,
    expectListening: 'some', // 端口由内核动态挑选，非 0 即算真实监听
    expectExit: 0,
    extraArgs: ['--web'],
  }));

  rounds.push(await runRound({
    name: 'legacy-config',
    settings: { shareWebProfile: true, removedPlugins: ['dsh-example'], webPort: 38080 },
    cache: 'good',
    expectEntry: 'qt',
    expectStarted: true,
    expectListening: 'none',
    expectExit: 0,
    expectSettings: 'unchanged',
    expectRender: true,
  }));

  return finish(rounds);
}

function finish(rounds) {
  const code = results.every((item) => item.ok) ? 0 : 1;
  const summary = {
    at: new Date().toISOString(),
    root: ROOT,
    cache: CACHE,
    base: BASE,
    node: NODE_BIN,
    code,
    rounds: rounds.map((round) => ({
      name: round.name,
      entry: round.plan && round.plan.entry,
      reason: round.plan && round.plan.reason,
      profile: round.plan && round.plan.profile,
      listenersDuring: round.sample ? round.sample.listeners.map((row) => row.local) : [],
      tree: round.sample ? round.sample.tree.map((item) => `${item.pid} ${item.cmd}`) : [],
      events: round.events.map((event) => event.event),
      settingsBefore: round.settingsBefore,
      settingsAfter: round.settingsAfter,
    })),
    results,
  };
  displayStop();
  fs.writeFileSync(path.join(BASE, 'result.json'), `${JSON.stringify(summary, null, 2)}\n`);
  process.stdout.write(`\n=== ${results.filter((r) => r.ok).length}/${results.length} checks passed, exit=${code} ===\n`);
  process.stdout.write(`证据: ${path.join(BASE, 'result.json')}\n`);
  process.exitCode = code;
  return code;
}

main().catch((error) => {
  process.stderr.write(`驱动异常: ${error && error.stack ? error.stack : error}\n`);
  finish([]);
});
