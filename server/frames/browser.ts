import fs from 'node:fs';
import { chromium, type Browser, type CDPSession, type LaunchOptions, type Page } from 'playwright';
import type { DevToolsSocket } from './builder_step_shots.ts';

const NVIDIA_DEVICE = '/dev/nvidia0', NVIDIA_VENDOR = '/usr/share/glvnd/egl_vendor.d/10_nvidia.json', MESA_VENDOR = '/usr/share/glvnd/egl_vendor.d/50_mesa.json';
const LINUX_GPU_ARGS = ['--use-gl=angle', '--use-angle=gl-egl', '--ignore-gpu-blocklist', '--enable-gpu'];
const OTHER_GPU_ARGS = ['--use-gl=angle', '--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu'];
const MESA_ARGS = ['--use-gl=angle', '--use-angle=gl-egl', '--ignore-gpu-blocklist', '--disable-gpu-compositing'];
const SWIFTSHADER_ARGS = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];

function hasNvidiaEgl(): boolean {
  try {
    if (!fs.existsSync(NVIDIA_VENDOR)) return false;
    fs.accessSync(NVIDIA_DEVICE, fs.constants.R_OK | fs.constants.W_OK);
    return true;
  } catch { return false; }
}

export interface FrameLaunchProbe { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; hasGpu?: boolean; hasMesa?: boolean }

export function frameLaunchOptions(probe: FrameLaunchProbe = {}): LaunchOptions {
  const platform = probe.platform ?? process.platform, env = probe.env ?? process.env;
  if (platform === 'win32') return { headless: true, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist'] };
  const gpu = env['MONOLITH_FRAMES_GPU'];
  if (platform !== 'linux') return { headless: true, args: gpu === '1' ? OTHER_GPU_ARGS : SWIFTSHADER_ARGS };
  if (gpu === '1' || (gpu !== '0' && (probe.hasGpu ?? hasNvidiaEgl()))) return { headless: true, args: LINUX_GPU_ARGS };
  if (probe.hasMesa ?? fs.existsSync(MESA_VENDOR)) {
    const cleanEnv = Object.fromEntries(Object.entries(env).filter((pair): pair is [string, string] => pair[1] !== undefined));
    return {
      headless: true,
      args: MESA_ARGS,
      env: { ...cleanEnv, LIBGL_ALWAYS_SOFTWARE: '1', GALLIUM_DRIVER: 'llvmpipe', EGL_PLATFORM: 'surfaceless', __EGL_VENDOR_LIBRARY_FILENAMES: MESA_VENDOR, __GLX_VENDOR_LIBRARY_NAME: 'mesa' },
    };
  }
  return { headless: true, args: SWIFTSHADER_ARGS };
}

export const launchFrameBrowser = (args?: string[]): Promise<Browser> =>
  chromium.launch(args ? { headless: true, args } : frameLaunchOptions());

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
    for (const r of receivers.splice(0)) {
      clearTimeout(r.timer);
      r.reject(closed);
    }
  });
  cdp.on('Runtime.exceptionThrown', params => enqueue(JSON.stringify({ method: 'Runtime.exceptionThrown', params })));
  cdp.on('Runtime.consoleAPICalled', params => enqueue(JSON.stringify({ method: 'Runtime.consoleAPICalled', params })));
  const socket: DevToolsSocket = {
    send: async raw => {
      const request = JSON.parse(raw) as { id: number; method: Parameters<CDPSession['send']>[0]; params: Record<string, unknown> };
      enqueue(JSON.stringify({ id: request.id, result: await cdp.send(request.method, request.params) }));
    },
    recv: timeoutMs => {
      const message = messages.shift();
      if (message !== undefined) return Promise.resolve(message);
      if (closed) return Promise.reject(closed);
      if (timeoutMs === 0) return Promise.resolve(undefined);
      return new Promise((resolve, reject) => {
        const receiver: Receiver = { resolve, reject };
        if (timeoutMs !== undefined) receiver.timer = setTimeout(() => {
          const i = receivers.indexOf(receiver);
          if (i >= 0) receivers.splice(i, 1);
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
