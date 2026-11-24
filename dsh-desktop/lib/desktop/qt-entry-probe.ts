'use strict';

// 原生 Qt 入口的取证插件（EAC 自有；只由测试/诊断按绝对路径插入 patch 行）。
//
// 为什么需要它：从 EAC 正式入口（boot-server → 内核 → profile）启动后，握手与
// 渲染都发生在内核进程里，外部只能看到日志。本插件在**同一个内核进程**内等
// 到 `qtRenderer` / `hostBridge` 两个服务，记录宿主状态机、真实 N-API 渲染
// 结果与帧计数，再落到 JSON 文件，供测试断言。
//
// 安全边界：只有设置了 DSH_EAC_QT_PROBE_FILE 才会动作；否则 apply 直接返回，
// 不注册任何副作用。它不写用户数据、不发网络请求，产物只落在调用方指定的
// 临时目录。

import fs = require('node:fs');

interface ProbeRecord {
  startedAt: string;
  finishedAt?: string;
  pid: number;
  node: string;
  ok: boolean;
  error?: string;
  states: string[];
  renderer?: Record<string, unknown>;
  host?: Record<string, unknown>;
  hostAfter?: Record<string, unknown>;
  render?: { html?: string; error?: string };
  ping?: unknown;
  quit?: unknown;
}

export const name = 'eac-qt-entry-probe';

export function apply(ctx: any): void {
  const target = process.env.DSH_EAC_QT_PROBE_FILE || '';
  if (!target) return;
  const timeoutMs = Number(process.env.DSH_EAC_QT_PROBE_TIMEOUT_MS || '60000') || 60000;
  const wantQuit = process.env.DSH_EAC_QT_PROBE_QUIT === '1';
  const record: ProbeRecord = {
    startedAt: new Date().toISOString(),
    pid: process.pid,
    node: process.version,
    ok: false,
    states: [],
  };
  const write = (): void => {
    record.finishedAt = new Date().toISOString();
    const temp = `${target}.tmp-${process.pid}`;
    try {
      fs.writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
      fs.renameSync(temp, target);
    } catch (err) {
      // 取证失败不能影响宿主：只在 stderr 留痕。
      process.stderr.write(`[eac-qt-probe] write failed: ${String((err as Error).message || err)}\n`);
    }
  };
  const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

  ctx.inject(['qtRenderer', 'hostBridge'], (c: any) => {
    void (async () => {
      const renderer = c.qtRenderer;
      const host = c.hostBridge;
      try {
        record.renderer = { ...(renderer && renderer.stats ? renderer.stats : {}) };
        const deadline = Date.now() + timeoutMs;
        let state = '';
        while (Date.now() < deadline) {
          state = host && host.stats ? String(host.stats.state) : '';
          if (state && record.states[record.states.length - 1] !== state) record.states.push(state);
          if (state === 'connected') break;
          if (state === 'unavailable' || state === 'disconnected') break;
          await sleep(100);
        }
        record.host = host && host.stats ? { ...host.stats } : {};
        if (state !== 'connected') throw new Error(`host did not connect (state=${state || 'unknown'})`);
        const html = await renderer.renderMarkdown('# eac qt entry probe\n\nvia **napi**');
        record.render = { html: String(html) };
        record.ping = await host.invoke('host.ping', { note: 'eac-qt-entry-probe' });
        record.hostAfter = host.stats ? { ...host.stats } : {};
        if (wantQuit) record.quit = await host.invoke('host.quit');
        record.ok = true;
      } catch (err) {
        record.error = String((err && (err as Error).message) || err);
        record.host = record.host ?? (host && host.stats ? { ...host.stats } : {});
      } finally {
        write();
      }
    })();
  });
}
