'use strict';

/**
 * 原生 Qt 桌面入口的真实用户启动命令（S1-A，t65）。
 *
 *   node dsh-desktop/scripts/desktop-launch.js                 # 默认：按设置决定入口
 *   node dsh-desktop/scripts/desktop-launch.js --web           # 用户显式选 WebUI 回退
 *   node dsh-desktop/scripts/desktop-launch.js --json          # 机器可读事件流（验收驱动用）
 *
 * 这条命令只做「启动 Node 宿主」——Qt 二进制由 profile 里的
 * `@deepseek-ai/dsh-qt-app` 插件自己拉起，本脚本永远不直接 exec Qt。
 *
 * 退出码：0 正常退出；1 启动失败；2 参数错误；3 载荷不全（只提示，未启动）。
 */

import * as launch from '../lib/desktop/desktop-launch';

interface CliArgs {
  root?: string;
  home?: string;
  userDataDir?: string;
  profile?: string;
  cache?: string;
  node?: string;
  probe?: string;
  exitAfterMs?: number;
  graceMs?: number;
  timeoutMs?: number;
  json: boolean;
  web: boolean;
  help: boolean;
}

function usage(): string {
  return [
    '用法: node dsh-desktop/scripts/desktop-launch.js [选项]',
    '',
    '  --root <dir>         应用根（含 scripts/、node_modules/、vendor/），默认本仓库',
    '  --home <dir>         DSH home（默认 $DSH_HOME 或 ~/.dsh）',
    '  --user-data-dir <d>  桌面用户数据目录（settings.json 所在）',
    '  --profile <name>     profile 名（默认 web-desktop）',
    '  --cache <dir>        Qt 产物缓存根（默认 <root>/vendor/qt）',
    '  --node <file>        覆盖内置 Node 运行时（开发态缺 vendor/node 时用）',
    '  --probe-file <file>  写入口取证 JSON（EAC 自有诊断插件，仅取证用）',
    '  --exit-after-ms <n>  启动 n 毫秒后自动停（验收用；默认一直运行到 Ctrl-C）',
    '  --grace-ms <n>       Qt 入口就绪宽限（默认 8000）',
    '  --timeout-ms <n>     等内核就绪的超时（默认 120000）',
    '  --web                显式回退 WebUI（等价 DSH_EAC_QT_FALLBACK=web）',
    '  --json               输出机器可读事件流',
    '  -h, --help           显示本帮助',
  ].join('\n');
}

function takeValue(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`${flag} 需要一个值`);
  return value;
}

function parse(argv: string[]): CliArgs {
  const args: CliArgs = { json: false, web: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i] ?? '';
    switch (flag) {
      case '--root': args.root = takeValue(argv, i, flag); i += 1; break;
      case '--home': args.home = takeValue(argv, i, flag); i += 1; break;
      case '--user-data-dir': args.userDataDir = takeValue(argv, i, flag); i += 1; break;
      case '--profile': args.profile = takeValue(argv, i, flag); i += 1; break;
      case '--cache': args.cache = takeValue(argv, i, flag); i += 1; break;
      case '--node': args.node = takeValue(argv, i, flag); i += 1; break;
      case '--probe-file': args.probe = takeValue(argv, i, flag); i += 1; break;
      case '--exit-after-ms': args.exitAfterMs = Number(takeValue(argv, i, flag)); i += 1; break;
      case '--grace-ms': args.graceMs = Number(takeValue(argv, i, flag)); i += 1; break;
      case '--timeout-ms': args.timeoutMs = Number(takeValue(argv, i, flag)); i += 1; break;
      case '--json': args.json = true; break;
      case '--web': args.web = true; break;
      case '-h':
      case '--help': args.help = true; break;
      default: throw new Error(`未知参数 ${flag}`);
    }
  }
  if (args.exitAfterMs !== undefined && !(args.exitAfterMs >= 0)) throw new Error('--exit-after-ms 必须是非负数');
  return args;
}

async function main(argv: string[]): Promise<number> {
  let args: CliArgs;
  try {
    args = parse(argv);
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n\n${usage()}\n`);
    return 2;
  }
  if (args.help) {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }
  if (args.web) process.env.DSH_EAC_QT_FALLBACK = 'web';

  const emit = (event: string, payload: Record<string, unknown>): void => {
    if (args.json) {
      process.stdout.write(`${JSON.stringify({ event, ...payload })}\n`);
      return;
    }
    const text = typeof payload.message === 'string' ? payload.message : JSON.stringify(payload);
    process.stdout.write(`[${event}] ${text}\n`);
  };
  const log = (tag: string, message: string): void => emit(tag, { message });

  const options: launch.DesktopLaunchOptions = {
    log,
    ...(args.root ? { root: args.root } : {}),
    ...(args.home ? { home: args.home } : {}),
    ...(args.userDataDir ? { userDataDir: args.userDataDir } : {}),
    ...(args.profile ? { profileName: args.profile } : {}),
    ...(args.cache ? { cacheDir: args.cache } : {}),
    ...(args.node ? { nodeExe: args.node } : {}),
    ...(args.probe ? { probeFile: args.probe } : {}),
    ...(args.graceMs !== undefined ? { qtGraceMs: args.graceMs } : {}),
    ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
  };

  let result: launch.DesktopLaunchResult;
  try {
    result = await launch.runDesktopLaunch(options);
  } catch (error) {
    emit('error', { message: `启动失败：${(error as Error).message}` });
    return 1;
  }

  emit('plan', {
    message: `entry=${result.entry} reason=${result.plan.reason}`,
    entry: result.entry,
    reason: result.plan.reason,
    profileDir: result.profile ? result.profile.profileDir : result.plan.profileDir,
    plugin: result.profile ? result.profile.plugin : null,
    patch: result.profile ? result.profile.patch : null,
    diagnosis: result.plan.diagnosis.ok ? 'ok' : result.plan.diagnosis.code,
    appBinary: result.plan.appBinary,
    addonPath: result.plan.addonPath,
    pluginTarball: result.plan.pluginTarball,
    settingsFile: result.plan.settingsFile,
    pid: process.pid,
  });

  if (result.entry === 'prompt') {
    // 载荷不全：已经打印缺项，未启动内核、未开监听。
    return 3;
  }

  emit('started', {
    message: result.entry === 'qt'
      ? '已启动（原生 Qt 入口，内核不监听 WebUI）'
      : `已启动（WebUI 回退）：${result.webUrl}`,
    entry: result.entry,
    webUrl: result.webUrl,
    port: result.port,
    pid: process.pid,
  });

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (why: string): void => {
      if (settled) return;
      settled = true;
      emit('stopping', { message: `收到 ${why}，正在停止` });
      resolve();
    };
    process.once('SIGINT', () => finish('SIGINT'));
    process.once('SIGTERM', () => finish('SIGTERM'));
    if (args.exitAfterMs !== undefined) {
      setTimeout(() => finish(`--exit-after-ms=${args.exitAfterMs}`), args.exitAfterMs).unref();
    }
  });

  try {
    await launch.stopDesktopLaunch();
  } catch (error) {
    emit('error', { message: `停止失败：${(error as Error).message}` });
    return 1;
  }
  const state = launch.desktopLaunchState();
  emit('stopped', { message: `已退出 running=${state.running}`, running: state.running, entry: result.entry });
  return 0;
}

void main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
