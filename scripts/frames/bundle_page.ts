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
const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.woff2': 'font/woff2' };

export async function serveFolder(root: string, extras: ReadonlyMap<string, string> = new Map()): Promise<{ base: string; projectPaths: boolean; close: () => void }> {
  const index = path.resolve(root, 'index.html');
  const projectPaths = fs.existsSync(index) && /<base\b[^>]*\bdata-project-paths\b/i.test(fs.readFileSync(index, 'utf8'));
  const server = createServer((req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(404).end();
        return;
      }
      const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
      const extra = extras.get(pathname);
      let file = extra ? path.resolve(extra) : path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
      let info = (extra || file.startsWith(root + path.sep)) ? fs.statSync(file, { throwIfNoEntry: false }) : undefined;
      if (!info?.isFile() && projectPaths && !extra && !pathname.includes('.') && req.headers.accept?.includes('text/html')) {
        file = index;
        info = fs.statSync(file);
      }
      if (!info?.isFile()) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream', 'Content-Length': info.size });
      if (req.method === 'HEAD') res.end(); else fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
    } catch { res.writeHead(404).end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    projectPaths, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => {
      server.closeAllConnections();
      server.close();
    }
  };
}

export const probe = <T>(c: Cdp, fn: (...args: never[]) => Promise<T>, ...args: unknown[]): Promise<T> =>
  c.eval(`(${fn.toString()})(${args.map(arg => JSON.stringify(arg)).join(',')})`, true) as Promise<T>;

export async function inPage<T>(browser: Browser, url: string, viewport: { width: number; height: number }, work: (c: Cdp) => Promise<T>): Promise<T> {
  const { socket, page } = await openFramePage(browser, viewport);
  try {
    const c = new Cdp(socket);
    await c.send('Page.navigate', { url });
    while (!await c.eval('document.readyState !== "loading"')) await new Promise(r => setTimeout(r, 50));
    await waitForVisibleBuilder(c, { timeout: BOOT_SECONDS });
    return await work(c);
  } finally { await page.close(); }
}
