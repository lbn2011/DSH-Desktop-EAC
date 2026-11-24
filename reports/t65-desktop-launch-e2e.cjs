'use strict';

/**
 * t65 验收驱动：沿**真实用户启动命令**跑 EAC 原生 Qt 桌面入口。
 *
 *   node reports/t65-desktop-launch-e2e.cjs \
 *     --root /data/qt-phase3/eac/wt/compat-probe/dsh-desktop \
 *     --cache /data/qt-phase3/tmp/t55/e2e-root/vendor/qt \
 *     --home /data/qt-phase3/tmp/t65/home \
 *     --user-data-dir /data/qt-phase3/tmp/t65/home/desktop \
 *     --node /usr/local/lib/nodejs/cache/_npx/<hash>/node_modules/node/bin/node \
 *     --out /data/qt-phase3/tmp/t65/out
 *
 * 参数全部可覆盖（无硬编码绝对路径），因此在别的机器/临时根上可以重跑。
 * 记录：入口→内核→Qt 的调用链、运行期间整棵进程树的监听、一次真实渲染、
 * 退出回收、用户配置保留。不重新打包工件，只读已校验缓存。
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
const HOME = path.resolve(args.home || fs.mkdtempSync(path.join(os.tmpdir(), 't65-home-')));
const USER_DATA_DIR = path.resolve(args.userDataDir || path.join(HOME, 'desktop'));
const NODE_BIN = args.node ? path.resolve(args.node) : process.execPath;
const OUT = path.resolve(args.out || fs.mkdtempSync(path.join(os.tmpdir(), 't65-out-')));
const GRACE_MS = Number(args.graceMs || 8000);
const TIMEOUT_MS = Number(args.timeoutMs || 180000);
const PROBE_MODULE = path.join(ROOT, 'lib', 'desktop', 'qt-entry-probe.js');
const CLI = path.join(ROOT, 'scripts', 'desktop-launch.js');
const PROBE_FILE = path.join(OUT, 'probe.json');
const LOG_FILE = path.join(OUT, 'cli.log');

fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(USER_DATA_DIR, { recursive: true });
const settingsFile = path.join(USER_DATA_DIR, 'settings.json');
const userSettings = { qtDesktop: { enabled: true }, userNote: 'keep-me', shareWebProfile: false };
fs.writeFileSync(settingsFile, `${JSON.stringify(userSettings, null, 2)}\n`);

const results = [];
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
    const ppid = Number(tail[1]);
    let cmd = '';
    try {
      cmd = fs.readFileSync(`/proc/${entry}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' ');
    } catch {
      cmd = '';
    }
    table.set(Number(entry), { ppid, cmd });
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

/** ss 输出 → [{ proto, addr, port, pid }] */
function listeners() {
  const run = spawnSync('ss', ['-ltnpH'], { encoding: 'utf8' });
  if (run.status !== 0) return [];
  const rows = [];
  for (const line of run.stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    const local = parts[3] || '';
    const port = Number((local.split(':').pop() || '0'));
    const pidMatch = trimmed.match(/pid=(\d+)/);
    rows.push({ local, port, pid: pidMatch ? Number(pidMatch[1]) : null });
  }
  return rows;
}

function portKey(row) {
  return `${row.local}`;
}

function listenerSet() {
  return new Set(listeners().map(portKey));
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

async function main() {
  process.stdout.write(`root=${ROOT}\ncache=${CACHE}\nhome=${HOME}\nuserDataDir=${USER_DATA_DIR}\nnode=${NODE_BIN}\nout=${OUT}\n`);
  const before = listenerSet();

  const log = fs.createWriteStream(LOG_FILE);
  const cli = spawn(NODE_BIN, [
    CLI,
    '--json',
    '--root', ROOT,
    '--cache', CACHE,
    '--home', HOME,
    '--user-data-dir', USER_DATA_DIR,
    '--node', NODE_BIN,
    '--probe-file', PROBE_MODULE,
    '--grace-ms', String(GRACE_MS),
    '--timeout-ms', String(TIMEOUT_MS),
  ], {
    env: { ...process.env, DSH_EAC_QT_PROBE_FILE: PROBE_FILE, DSH_EAC_QT_PROBE_TIMEOUT_MS: '90000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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

  const planEvent = await (async () => {
    const ok = await waitFor(() => events.some((event) => event.event === 'plan'), TIMEOUT_MS, 'plan event');
    return ok ? events.find((event) => event.event === 'plan') : undefined;
  })();
  check('入口计划可读（entry/profile/工件）', Boolean(planEvent), planEvent ? JSON.stringify({ entry: planEvent.entry, reason: planEvent.reason, profileDir: planEvent.profileDir }) : 'no plan event');

  const startedEvent = await (async () => {
    const ok = await waitFor(() => events.some((event) => event.event === 'started' || event.event === 'error' || event.event === 'stopped'), TIMEOUT_MS, 'started event');
    return ok ? events.find((event) => event.event === 'started') : undefined;
  })();
  check('CLI 走到 started（真实用户命令）', Boolean(startedEvent), JSON.stringify(startedEvent || events.slice(-3)));
  if (!startedEvent) {
    cli.kill('SIGKILL');
    return finish(1);
  }
  check('入口是 qt 且不监听 WebUI', startedEvent.entry === 'qt' && startedEvent.webUrl === '' && startedEvent.port === 0, JSON.stringify({ entry: startedEvent.entry, webUrl: startedEvent.webUrl, port: startedEvent.port }));

  // ---- 调用链：入口 → 内核 → Qt ----
  const chain = await (async () => {
    let found = [];
    for (let attempt = 0; attempt < 60; attempt += 1) {
      found = descendants(cli.pid);
      if (found.some((item) => item.cmd.includes(path.join(CACHE, 'linux-x64', 'app', 'dsh-qt-app')))) return found;
      await sleep(200);
    }
    return found;
  })();
  const kernel = chain.find((item) => item.cmd.includes('eac-cli.js') || item.cmd.includes(path.join('lib', 'bin.js')));
  const qt = chain.find((item) => item.cmd.includes(path.join(CACHE, 'linux-x64', 'app', 'dsh-qt-app')));
  check('调用链含内核 Node 宿主', Boolean(kernel), kernel ? `${kernel.pid} ${kernel.cmd}` : chain.map((c) => `${c.pid} ${c.cmd}`).join(' | '));
  check('调用链含 Qt 子进程（由插件拉起，非直接 exec）', Boolean(qt), qt ? `${qt.pid} ${qt.cmd}` : '未找到');
  check('内核不带 --host/--port（零监听入口）', Boolean(kernel) && !/--host|--port/.test(kernel.cmd), kernel ? kernel.cmd : '');

  // ---- 运行期间整棵进程树的监听 ----
  const treePids = new Set([cli.pid, ...chain.map((item) => item.pid)]);
  const duringRows = listeners();
  const treeListeners = duringRows.filter((row) => row.pid !== null && treePids.has(row.pid));
  check('运行期间进程树零监听', treeListeners.length === 0, JSON.stringify(treeListeners));
  const during = new Set(duringRows.map(portKey));
  const added = [...during].filter((key) => !before.has(key));
  check('运行期间未新增监听端口', added.length === 0, JSON.stringify(added));

  // ---- 一次真实渲染（同进程取证插件）----
  const probeOk = await waitFor(() => fs.existsSync(PROBE_FILE), 120000, 'probe.json');
  let probe = null;
  if (probeOk) {
    const settled = await waitFor(() => {
      try {
        probe = JSON.parse(fs.readFileSync(PROBE_FILE, 'utf8'));
        return Boolean(probe && (probe.ok || probe.error));
      } catch {
        return false;
      }
    }, 90000, 'probe settled');
    if (!settled) probe = null;
  }
  check('取证插件写出结果', Boolean(probe), probe ? `ok=${probe.ok}` : 'no probe.json');
  if (probe) {
    check('宿主状态机 connecting → connected', Array.isArray(probe.states) && probe.states.includes('connecting') && probe.states.includes('connected'), JSON.stringify(probe.states));
    check('真实 N-API 渲染（renderer.renderMarkdown）', typeof probe.render?.html === 'string' && probe.render.html.includes('<h1>'), probe.render?.html);
    check('bridge 未降级（bridgeSource=explicit）', probe.renderer?.bridgeSource === 'explicit' && probe.renderer?.bridgeDegraded === false, JSON.stringify({ bridgeSource: probe.renderer?.bridgeSource, bridgeDegraded: probe.renderer?.bridgeDegraded }));
  }

  // ---- 退出回收 ----
  cli.kill('SIGTERM');
  const exited = await (async () => {
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      if (cli.exitCode !== null) return true;
      await sleep(100);
    }
    return false;
  })();
  check('CLI 响应 SIGTERM 并退出', exited, `exitCode=${cli.exitCode}`);
  check('CLI 退出码 0', cli.exitCode === 0, `exitCode=${cli.exitCode}`);
  const leftovers = await (async () => {
    const deadline = Date.now() + 15000;
    let alive = [];
    while (Date.now() < deadline) {
      alive = [...treePids].filter((pid) => pidAlive(pid));
      if (alive.length === 0) return alive;
      await sleep(200);
    }
    return alive;
  })();
  check('进程树无残留', leftovers.length === 0, JSON.stringify(leftovers));
  const after = listenerSet();
  const leaked = [...after].filter((key) => !before.has(key));
  check('退出后监听回基线', leaked.length === 0, JSON.stringify(leaked));

  // ---- 用户配置与 profile ----
  const savedSettings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  check('用户配置保留（userNote/shareWebProfile）', savedSettings.userNote === 'keep-me' && savedSettings.shareWebProfile === false, JSON.stringify(savedSettings));
  check('用户设置 qtDesktop.enabled 未被改写', savedSettings.qtDesktop?.enabled === true, JSON.stringify(savedSettings.qtDesktop));
  const profileDir = planEvent && planEvent.profileDir ? planEvent.profileDir : path.join(HOME, 'profiles', 'qt-desktop');
  const profileManifest = path.join(profileDir, 'package.json');
  if (fs.existsSync(profileManifest)) {
    const manifest = JSON.parse(fs.readFileSync(profileManifest, 'utf8'));
    const bundles = manifest.dsh?.profile?.bundles || [];
    check('Qt profile 不挂 Web 运行时 bundle', !bundles.includes('@deepseek-ai/dsh-web-app'), JSON.stringify(bundles));
  } else {
    check('Qt profile 不挂 Web 运行时 bundle', false, `no manifest at ${profileManifest}`);
  }
  const pluginPkg = path.join(profileDir, 'node_modules', '@deepseek-ai', 'dsh-qt-app', 'package.json');
  check('profile 内装有固定插件', fs.existsSync(pluginPkg), pluginPkg);
  const patchFile = path.join(profileDir, 'cordis.patch.yml');
  const patchText = fs.existsSync(patchFile) ? fs.readFileSync(patchFile, 'utf8') : '';
  check('受管 patch 块存在', patchText.includes('# >>> eac-qt-desktop') && patchText.includes("'@deepseek-ai/dsh-qt-app'"), patchFile);
  const nestedCordis = spawnSync('find', [path.join(HOME, 'profiles'), '-mindepth', '1', '-maxdepth', '6', '-type', 'd', '-name', 'cordis'], { encoding: 'utf8' });
  const nested = (nestedCordis.stdout || '').split('\n').filter(Boolean);
  check('profile 内无第二个 Cordis', nested.length === 0, JSON.stringify(nested));

  return finish(results.every((item) => item.ok) ? 0 : 1);
}

function finish(code) {
  const summary = {
    at: new Date().toISOString(),
    root: ROOT,
    cache: CACHE,
    home: HOME,
    userDataDir: USER_DATA_DIR,
    node: NODE_BIN,
    probeFile: PROBE_FILE,
    code,
    results,
  };
  fs.writeFileSync(path.join(OUT, 'result.json'), `${JSON.stringify(summary, null, 2)}\n`);
  process.stdout.write(`\n=== ${results.filter((r) => r.ok).length}/${results.length} checks passed, exit=${code} ===\n`);
  process.stdout.write(`证据: ${path.join(OUT, 'result.json')} / ${LOG_FILE} / ${PROBE_FILE}\n`);
  process.exitCode = code;
}

main().catch((error) => {
  process.stderr.write(`驱动异常: ${error && error.stack ? error.stack : error}\n`);
  finish(1);
});
