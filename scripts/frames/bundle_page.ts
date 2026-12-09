import fs from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Browser } from 'playwright';
import { openFramePage } from '../../server/frames/browser.ts';
import { Cdp, waitForVisibleBuilder } from '../../server/frames/builder_step_shots.ts';

export const BUNDLE_BROWSER_ARGS = process.platform === 'linux' ? ['--use-gl=angle', '--use-angle=gl-egl', '--ignore-gpu-blocklist'] : undefined;
const BOOT_SECONDS = 180;

export async function serveFolder(root: string): Promise<{ base: string; close: () => void }> {
  const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.glb': 'model/gltf-binary', '.woff2': 'font/woff2' };
  const server = createServer((request, response) => {
    const file = path.join(root, decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname));
    if (!file.startsWith(root + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'application/octet-stream' });
    fs.createReadStream(file).on('error', () => response.destroy()).pipe(response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => { server.closeAllConnections(); server.close(); } };
}

export async function probe<T>(c: Cdp, fn: (...args: never[]) => Promise<T>, ...args: unknown[]): Promise<T> {
  return await c.eval(`(${fn.toString()})(${args.map(arg => JSON.stringify(arg)).join(',')})`, true) as T;
}

export async function inPage<T>(browser: Browser, url: string, viewport: { width: number; height: number }, work: (c: Cdp) => Promise<T>): Promise<T> {
  const { socket, page } = await openFramePage(browser, viewport);
  try {
    const c = new Cdp(socket);
    await c.send('Page.navigate', { url });
    while (!await c.eval('document.readyState !== "loading"')) await new Promise(resolve => setTimeout(resolve, 50));
    await waitForVisibleBuilder(c, { timeout: BOOT_SECONDS });
    return await work(c);
  } finally {
    await page.close();
  }
}
