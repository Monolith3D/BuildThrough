// Pages for the tests that need a real browser: the shipped stylesheets, and a small server for the shipped modules.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { emittedScript } from './browser_emit.support.ts'
import path from 'node:path';
import { after, before } from 'node:test';
import { chromium, type Browser, type Page } from 'playwright';

const ROOT = path.resolve(import.meta.dirname, '..');
/** The stylesheets of the Builder in the order builder.html links them. */
export const BUILDER_SHEETS = ['assets/monolith-ui-contracts.css', 'assets/monolith-ui-primitives.css', 'core/tokens.css',
  'core/types.css', 'core/showroom.css', 'core/chrome.css', 'core/studio.css', 'core/edge-fade.css'];

/** A document that carries the stylesheets itself. `html` are the attributes of the root, `body` the classes of the body. */
export const styledDocument = (html: string, body: string, markup = '', sheets: readonly string[] = BUILDER_SHEETS): string => `<!doctype html><html lang="en" ${html}><head><meta charset="utf-8">`
  + sheets.map(file => '<style>' + fs.readFileSync(path.join(ROOT, file), 'utf8') + '</style>').join('') + `</head><body class="m-ui-root ${body}">${markup}</body></html>`;

/** A document that links the stylesheets and runs `boot` with the shipped modules, which it names from the root as in 'core/guide.js'. So the choice of tests for a change finds them. */
export const moduleDocument = (body: string, markup: string, boot = ''): string => '<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"><script type="importmap">'
  + JSON.stringify({ imports: { 'core/': '/core/', 'builder/': '/builder/', three: '/node_modules/three/build/three.module.js', 'three/addons/': '/node_modules/three/examples/jsm/' } }) + '</script>'
  + BUILDER_SHEETS.map(file => `<link rel="stylesheet" href="/${file}">`).join('') + `</head><body class="m-ui-root ${body}">${markup}<script type="module">${boot}</script></body></html>`;

const TYPES: Record<string, string> = { '.css': 'text/css', '.json': 'application/json', '.html': 'text/html' };
/** One browser for the tests of a file, and a server that answers with `pages` (a path to its text) and with the files of the repository. */
export function browserTests(pages: (base: string) => Record<string, string> = () => ({})): { browser: Browser; base: string } {
  const open = {} as { browser: Browser; base: string };
  const server = http.createServer((request, response) => {
    const name = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname), own = { '/variants/_registry/datasets.json': '{"schemaVersion":3,"datasets":{}}', ...pages(open.base) }[name];
    const file = path.resolve(ROOT, '.' + name)
    const script = /^\/(?:(?:builder|core)\/.+|assets\/monolith-ui-primitives)\.js$/.test(name)
    const source = script ? file.slice(0, -3) + '.ts' : file
    const found = own ?? (file.startsWith(ROOT + path.sep) && fs.statSync(source, { throwIfNoEntry: false })?.isFile()
      ? script ? emittedScript(name.slice(1)) : fs.readFileSync(file)
      : null)
    response.writeHead(found === null ? 404 : 200, { 'Content-Type': own !== undefined && !name.endsWith('.json') ? 'text/html' : TYPES[path.extname(name)] ?? 'text/javascript' });
    response.end(found);
  });
  before(async () => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    open.base = `http://127.0.0.1:${String((server.address() as { port: number }).port)}`;
    open.browser = await chromium.launch({ headless: true });
  });
  after(async () => {
    await open.browser?.close();
    await new Promise<void>(resolve => server.close(() => { resolve(); }));
  });
  return open;
}

/** Opens a page of its own for each run, and a run with an error in the page fails. */
export const pagesOf = (at: { browser: Browser }) => async (run: (page: Page) => Promise<void>, options: Parameters<Browser['newPage']>[0] = {}): Promise<void> => {
  const page = await at.browser.newPage(options), errors: string[] = [];
  page.setDefaultTimeout(10_000);
  page.on('pageerror', error => { errors.push(String(error)); });
  try { await run(page); } finally { await page.close(); }
  assert.deepEqual(errors, [], 'no browser errors');
};
