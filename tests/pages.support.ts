// The browser modules for tests: pages that load them in a real browser, and the text a browser gets.
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { chromium, type Browser } from 'playwright';
import { browserModule, browserSource } from '../server/browser_modules.ts';
import { must } from '../server/checked.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const TYPES: Record<string, string> = { '.css': 'text/css', '.json': 'application/json', '.js': 'text/javascript', '.mjs': 'text/javascript', '.zip': 'application/zip', '.mp4': 'video/mp4' };

export const moduleText = (name: string): string => browserModule(ROOT, must(browserSource(ROOT, name), name));

/** An HTML page that holds these sheets, resolves three and runs one module. */
export const pageHtml = (sheets: readonly string[], body: string, bodyClass = 'm-ui-root'): string => '<!DOCTYPE html><html><head><script type="importmap">'
  + JSON.stringify({ imports: { three: '/node_modules/three/build/three.module.js', 'three/addons/': '/node_modules/three/examples/jsm/' } })
  + '</script>' + sheets.map(file => `<link rel="stylesheet" href="/${file}">`).join('') + `</head><body class="${bodyClass}">${body}</body></html>`;

export interface OpenPages { browser: Browser; base: string; asked: string[]; close: () => Promise<void> }

/** A browser and a server of the checkout. `answers` are the pages and documents of the test, by address, `asked` is the one being answered. */
export async function openPages(answers: (base: string, asked: string) => Readonly<Record<string, string | Buffer>>): Promise<OpenPages> {
  let base = '';
  const asked: string[] = [];
  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost'), served = decodeURIComponent(pathname).slice(1);
    asked.push(pathname);
    const source = browserSource(ROOT, served), file = path.resolve(ROOT, pathname === '/variants/_registry/datasets.json' ? 'core/datasets.registry.json' : served);
    const inside = file.startsWith(ROOT + path.sep) && !file.startsWith(path.join(ROOT, 'variants')) && fs.statSync(file, { throwIfNoEntry: false })?.isFile();
    const body = answers(base, pathname)[pathname] ?? (source !== null ? browserModule(ROOT, source) : inside ? fs.readFileSync(file) : null);
    if (body === null) response.statusCode = 404;
    else response.setHeader('Content-Type', typeof body === 'string' && body.startsWith('<svg') ? 'image/svg+xml' : TYPES[path.extname(pathname)] ?? 'text/html');
    response.end(body);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const browser = await chromium.launch({ headless: true });
  return {
    browser, base, asked,
    close: async () => {
      await browser.close();
      await new Promise<void>(resolve => server.close(() => { resolve(); }));
    },
  };
}
