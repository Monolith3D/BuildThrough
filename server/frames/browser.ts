import { chromium } from 'playwright';
import type { Browser, CDPSession, Page } from 'playwright';
import type { DevToolsSocket } from './builder_step_shots.ts';

function renderingArgs(): string[] {
  return process.platform === 'win32'
    ? ['--use-angle=d3d11', '--ignore-gpu-blocklist']
    : process.env['MONOLITH_FRAMES_GPU'] === '1'
      ? ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu']
      : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
}

export function launchFrameBrowser(args: string[] = renderingArgs()): Promise<Browser> {
  return chromium.launch({ headless: true, args });
}

export async function openFramePage(browser: Browser, viewport: { width: number; height: number }): Promise<{ cdp: CDPSession; socket: DevToolsSocket; page: Page }> {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  const cdp = await page.context().newCDPSession(page);
  const messages: string[] = [];
  type Receiver = { resolve: (message: string | undefined) => void; reject: (error: Error) => void; timer?: ReturnType<typeof setTimeout> };
  const receivers: Receiver[] = [];
  let closed: Error | null = null;
  const enqueue = (message: string): void => {
    const receiver = receivers.shift();
    if (receiver) {
      clearTimeout(receiver.timer);
      receiver.resolve(message);
    } else messages.push(message);
  };
  page.once('close', () => {
    closed = new Error('frame page closed');
    for (const receiver of receivers.splice(0)) {
      clearTimeout(receiver.timer);
      receiver.reject(closed);
    }
  });
  cdp.on('Runtime.exceptionThrown', params => enqueue(JSON.stringify({ method: 'Runtime.exceptionThrown', params })));
  cdp.on('Runtime.consoleAPICalled', params => enqueue(JSON.stringify({ method: 'Runtime.consoleAPICalled', params })));
  const socket: DevToolsSocket = {
    send: async raw => {
      const request = JSON.parse(raw) as { id: number; method: Parameters<CDPSession['send']>[0]; params: Record<string, unknown> };
      const result = await cdp.send(request.method, request.params);
      enqueue(JSON.stringify({ id: request.id, result }));
    },
    recv: timeoutMs => {
      const message = messages.shift();
      if (message !== undefined) return Promise.resolve(message);
      if (closed) return Promise.reject(closed);
      if (timeoutMs === 0) return Promise.resolve(undefined);
      return new Promise((resolve, reject) => {
        const receiver: Receiver = { resolve, reject };
        if (timeoutMs !== undefined) receiver.timer = setTimeout(() => {
          const index = receivers.indexOf(receiver);
          if (index >= 0) receivers.splice(index, 1);
          resolve(undefined);
        }, timeoutMs);
        receivers.push(receiver);
      });
    },
  };
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  return { cdp, socket, page };
}
