import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import type { Browser, BrowserContext, BrowserServer, Page } from 'playwright';
import JSZipModule from '../assets/vendor/jszip-3.10.1.mjs';
import { readBuilderRoute } from '../core/builder-route.js';
import * as builderDataAssets from '../pipeline/builder_data_assets.ts';
import * as builderRuntimeAssets from '../pipeline/builder_runtime_assets.ts';
import { BUILDER_FILES } from '../server/project_files.ts';
import { advanceAssemblyStep } from './builder-journey-navigation.ts';

interface ZipEntry { async(type: 'string'): Promise<string>; async(type: 'nodebuffer'): Promise<Buffer> }
interface ZipArchive { files: Record<string, unknown>; file(name: string): ZipEntry | null }
const JSZip = JSZipModule as {loadAsync(data: Uint8Array, options: {checkCRC32: boolean}): Promise<ZipArchive>};

interface JourneyRoute { dataset: string; name: string; url: string; durationMs: number }
interface JourneyReceipt {
  format: 'monolith-builder-journey-v1';
  ok: boolean;
  manifestSha256: string;
  datasets: string[];
  scope: string;
  routes: JourneyRoute[];
  pageErrors: string[];
  httpErrors: {url: string; status: number}[];
  download: Record<string, unknown> | null;
  downloads?: Record<string, Record<string, unknown>>;
  durationMs?: number;
  rendering?: {mode: 'default' | 'software'; viewport: {width: number; height: number}; deviceScaleFactor: number; timeoutMs: number | null; renderer?: string};
  browser?: string;
  configuration?: string;
  stageCount?: number;
  assembly?: {firstStep: string; nextStep: string; route: string};
  error?: string;
  failedURL?: string;
  visibleText?: string | null;
}

const {values} = parseArgs({options: {bundle: {type: 'string'}, report: {type: 'string'}, artifacts: {type: 'string'},
  project: {type: 'string'}, software: {type: 'boolean', default: false}, 'timeout-ms': {type: 'string'}}});
assert(values.bundle && values.report && values.artifacts, '--bundle, --report and --artifacts are required');
const software = values.software;
assert(!software || process.platform === 'linux', '--software requires Linux with Mesa EGL and llvmpipe');
const timeoutMs = values['timeout-ms'] === undefined ? (software ? 300000 : null) : Number(values['timeout-ms']);
assert(timeoutMs === null || (Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 1800000), '--timeout-ms must be an integer from 1 to 1800000');
const rendering: NonNullable<JourneyReceipt['rendering']> = {mode: software ? 'software' : 'default',
  viewport: {width: 1920, height: 1080}, deviceScaleFactor: software ? 0.5 : 1, timeoutMs};
const reportPath = values.report;
const root = resolve(values.bundle), artifacts = resolve(values.artifacts);
await mkdir(artifacts, {recursive: true});
const manifestBytes = await readFile(resolve(root, 'bundle-manifest.json'));
const manifest = JSON.parse(manifestBytes.toString('utf8')) as {datasets: string[]};
const journeyDatasets = values.project ? [values.project] : manifest.datasets;
assert(journeyDatasets.length > 0 && journeyDatasets.every(id => manifest.datasets.includes(id)), 'The release journey requires an enabled release dataset in bundle-manifest.json');
function bundleJson(logical: string): unknown {
  const data = builderDataAssets.identity(root), runtime = builderRuntimeAssets.identity(root);
  const candidates = [
    data?.files[logical] ? resolve(root, builderDataAssets.address(logical, data.files[logical])) : null,
    runtime?.files[logical] ? resolve(root, builderRuntimeAssets.prefix(runtime) + logical) : null,
    resolve(root, logical),
  ];
  const file = candidates.find((item): item is string => item !== null && existsSync(item));
  return file ? JSON.parse(readFileSync(file, 'utf8')) as unknown : null;
}
const bundleSettings = bundleJson(BUILDER_FILES.settings) as {withheldSurfacePaths?: Record<string, Record<string, Record<string, string[]>>>} | null;
const bundleRegistry = bundleJson(BUILDER_FILES.registry) as {datasets?: Record<string, {project?: string}>} | null;
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const receipt: JourneyReceipt = {format: 'monolith-builder-journey-v1', ok: false, manifestSha256: sha(manifestBytes),
  datasets: manifest.datasets, scope: 'Enabled project pages, Configure, real Download, assembly and any withheld paths',
  routes: [], pageErrors: [], httpErrors: [], download: null, rendering};
const types: Record<string, string> = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json',
  '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.wasm': 'application/wasm',
  '.glb': 'model/gltf-binary', '.woff2': 'font/woff2'};
const server = createServer((req, res) => { void (async () => {
  try {
    assert(req.method === 'GET' || req.method === 'HEAD');
    const pathname = decodeURIComponent(new URL(String(req.url), 'http://localhost').pathname);
    const file = resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
    assert(file.startsWith(root + sep));
    const info = await stat(file); assert(info.isFile());
    res.writeHead(200, {'Content-Type': types[extname(file)] || 'application/octet-stream', 'Content-Length': info.size});
    if (req.method === 'HEAD') res.end(); else createReadStream(file).pipe(res);
  } catch { res.writeHead(404); res.end('Not found'); }
})(); });
await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
let browserServer: BrowserServer | undefined, browser: Browser | undefined, context: BrowserContext | undefined, page: Page | undefined;
const livePage = (): Page => { assert(page, 'the journey page is open'); return page; };
async function ready(): Promise<void> {
  await livePage().locator('body.booted').waitFor({state: 'attached'});
  await livePage().locator('#loadOverlay').waitFor({state: 'hidden'});
}
function assertBrowserHealth(): void {
  assert.deepEqual(receipt.pageErrors, [], 'Browser exceptions');
  assert.deepEqual(receipt.httpErrors, [], 'Failed release resources');
}
async function route(dataset: string, name: string, action: () => Promise<unknown>, verify: () => Promise<unknown>): Promise<void> {
  const started = performance.now(); console.log('Checking ' + dataset + ' ' + name + '…');
  await action(); await ready(); await verify();
  assertBrowserHealth();
  const row = {dataset, name, url: livePage().url().replace(base, ''), durationMs: Math.round(performance.now() - started)};
  receipt.routes.push(row); console.log(dataset + ' ' + name + ': ' + row.durationMs + ' ms');
}
async function pickOption(key: string, code: string): Promise<void> {
  console.log('Selecting ' + key + ' ' + code + '…');
  const option = livePage().locator('#cfgSel [data-detail-key="' + key + '"] button[data-val="' + code + '"]');
  await option.click();
  await livePage().waitForFunction(({detailKey, value}) => document.querySelector('#cfgSel [data-detail-key="' + detailKey + '"] button.on')?.getAttribute('data-val') === value, {detailKey: key, value: code});
}
function csvRows(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') { if (quoted && text[i + 1] === '"') { cell += '"'; i++; } else quoted = !quoted; }
    else if (char === ',' && !quoted) { row.push(cell); cell = ''; }
    else if ((char === '\r' || char === '\n') && !quoted) {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); if (row.some(Boolean)) rows.push(row); row = []; cell = '';
    } else cell += char;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); } return rows;
}
const startedAt = performance.now();
let deadline: ReturnType<typeof setTimeout> | undefined, timedOut = false;
try {
  const mesaVendor = '/usr/share/glvnd/egl_vendor.d/50_mesa.json';
  if (software) await stat(mesaVendor);
  browserServer = await chromium.launchServer({host: '127.0.0.1', headless: true, timeout: Math.min(30000, timeoutMs ?? 30000),
    ...(software ? {env: {...process.env, LIBGL_ALWAYS_SOFTWARE: '1', GALLIUM_DRIVER: 'llvmpipe', EGL_PLATFORM: 'surfaceless',
      __EGL_VENDOR_LIBRARY_FILENAMES: mesaVendor, __GLX_VENDOR_LIBRARY_NAME: 'mesa'}} : {}),
    args: software ? ['--use-gl=angle', '--use-angle=gl-egl', '--ignore-gpu-blocklist', '--disable-gpu-compositing'] : []});
  if (timeoutMs !== null) deadline = setTimeout(() => {
    timedOut = true;
    void browserServer?.kill().catch(() => {});
  }, Math.max(1, timeoutMs - (performance.now() - startedAt)));
  browser = await chromium.connect(browserServer.wsEndpoint(), {timeout: Math.min(30000, timeoutMs ?? 30000)});
  receipt.browser = browser.version();
  context = await browser.newContext({viewport: rendering.viewport, deviceScaleFactor: rendering.deviceScaleFactor, acceptDownloads: true});
  page = await context.newPage(); page.setDefaultTimeout(120000);
  const p = page;
  rendering.renderer = await p.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) throw new Error('WebGL 2 is unavailable');
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return name;
  });
  if (software) assert.match(rendering.renderer, /llvmpipe/i, 'The software journey must use llvmpipe');
  p.on('pageerror', error => receipt.pageErrors.push(String(error)));
  const noCatalogue = (status: number, url: string): boolean => status === 404 && new URL(url).pathname === '/catalogue.json';
  p.on('response', response => { if (response.status() >= 400 && !response.url().endsWith('/favicon.ico') && !noCatalogue(response.status(), response.url())) receipt.httpErrors.push({url: response.url(), status: response.status()}); });
  for (const datasetId of journeyDatasets) {
    await route(datasetId, 'project', () => p.goto(base + '/builder.html#' + datasetId),
      () => p.locator('#buildTiles .cfgtile, #buildTiles .stagetile, #buildTiles .delivtile').first().waitFor());
    let configuredURL = p.url();
    let configuration: string | null = null;
    if (await p.locator('#buildTiles .cfgtile').count() > 0) {
      await route(datasetId, 'Configure', async () => {
        await p.locator('#buildTiles .cfgtile').click();
        const openButton = p.getByRole('button', {name: 'Open', exact: true});
        await p.locator('#cfgDone:visible').or(openButton).waitFor();
        if (await openButton.isVisible()) await openButton.click();
      }, () => p.locator('#cfgDone').waitFor());
      const toggle = await p.evaluate(() => {
        for (const group of document.querySelectorAll('#cfgSel [data-detail-key]')) {
          const key = group.getAttribute('data-detail-key');
          const current = group.querySelector('button.on[data-val]')?.getAttribute('data-val');
          const other = group.querySelector('button[data-val]:not(.on):not(:disabled)')?.getAttribute('data-val');
          if (key && current && other) return {key, current, other};
        }
        return null;
      });
      if (toggle) {
        await pickOption(toggle.key, toggle.other);
        await pickOption(toggle.key, toggle.current);
      }
      await route(datasetId, 'configured stages', () => p.locator('#cfgDone').click(),
        () => p.locator('#buildTiles .stagetile, #buildTiles .soontile, #buildTiles .delivtile').first().waitFor());
      configuredURL = p.url();
      configuration = readBuilderRoute(new URL(configuredURL)).code;
      assert(configuration, 'Configured build must have a shareable configuration code');
      receipt.configuration ??= configuration;
    }
    const stageCount = await p.locator('#buildTiles .stagetile').count();
    if (receipt.stageCount === undefined) receipt.stageCount = stageCount;
    if (await p.locator('#buildTiles .delivtile').count() > 0) {
      await route(datasetId, 'Download', () => p.locator('#buildTiles .delivtile').click(), () => p.waitForFunction(() => /\d/.test(document.querySelector('#bomCount')?.textContent || '')));
      const bomCount = await p.locator('#bomCount').innerText();
      const totals = /^(\d+) distinct items? · (\d+) parts?(?: · (\d+) kits?)?$/i.exec(bomCount.trim());
      assert(totals, 'BOM must show item and part totals, and kits when it has any: ' + bomCount);
      const [itemCount, partCount, kitCount] = totals.slice(1).map(value => Number(value ?? 0)) as [number, number, number];
      const dlButton = p.locator('#dlPkg');
      if (await dlButton.count() > 0 && await dlButton.isVisible() && await dlButton.isEnabled()) {
        const downloadStarted = performance.now();
        const completed = p.waitForEvent('download', {timeout: 1200000});
        await dlButton.click(); const download = await completed;
        assert.equal(await download.failure(), null);
        const zipPath = resolve(artifacts, journeyDatasets.length === 1 ? 'download.zip' : datasetId + '-download.zip');
        await download.saveAs(zipPath);
        await p.waitForFunction(() => document.querySelector('#dlProg')?.textContent?.startsWith('Downloaded'));
        const progress = await p.locator('#dlProg').innerText(); assert(!/could not|failed/i.test(progress), progress);
        const bytes = await readFile(zipPath), zip = await JSZip.loadAsync(bytes, {checkCRC32: true});
        const entries = Object.keys(zip.files), csv = await zip.file('BOM/BOM.csv')?.async('string'); assert(csv, 'Download must include BOM');
        const rows = csvRows(csv), header = rows.shift() ?? [], kitIndex = header.indexOf('Kit'), qtyIndex = header.indexOf('Quantity');
        const unitIndex = header.indexOf('Unit'), nameIndex = header.indexOf('Part Name');
        assert(kitIndex >= 0 && qtyIndex >= 0 && nameIndex >= 0); const top = rows.filter(row => !row[kitIndex]);
        const byLength = await p.locator('#bomTable details.bomcat > table.bom > tbody > tr:not(.bomkit)').evaluateAll(cells => cells.flatMap(row => {
          const qty = row.querySelector(':scope > td.qty')?.textContent?.trim() ?? '', label = row.querySelector(':scope > td:nth-child(2)');
          const name = label?.querySelector(':scope > .bomtoggle')?.textContent ?? label?.firstChild?.textContent ?? '';
          return /^[\d.]+ \S+$/.test(qty) ? [{name: name.trim(), quantity: qty}] : [];
        }));
        const amounts = top.filter(row => unitIndex >= 0 && row[unitIndex]);
        assert.deepEqual(amounts.map(row => ({name: row[nameIndex], quantity: row[qtyIndex] + ' ' + row[unitIndex]})), byLength,
          'CSV amounts and their units must match the page');
        const kits = rows.filter((row, index) => !row[kitIndex] && !!rows[index + 1]?.[kitIndex]);
        const loose = top.filter(row => !kits.includes(row)), counted = loose.filter(row => unitIndex < 0 || !row[unitIndex]);
        assert.equal(loose.length, itemCount); assert.equal(counted.reduce((sum, row) => sum + Number(row[qtyIndex]), 0), partCount);
        assert.equal(kits.reduce((sum, row) => sum + Number(row[qtyIndex]), 0), kitCount);
        const stls: {entry: string; triangles: number; bytes: number; sha256: string}[] = [];
        for (const entry of entries.filter(name => /\.stl$/i.test(name))) {
          const file = zip.file(entry); assert(file, entry);
          const data: Buffer = await file.async('nodebuffer'); assert(data.length >= 84, entry);
          const triangles = data.readUInt32LE(80); assert(triangles > 0); assert.equal(data.length, 84 + triangles * 50, entry + ' binary STL length');
          stls.push({entry, triangles, bytes: data.length, sha256: sha(data)});
        }
        const sheet = await zip.file('Build_sheet.html')?.async('string');
        if (configuration) assert(sheet?.includes(configuration), 'Build sheet must preserve the configured build');
        const downloadInfo = {durationMs: Math.round(performance.now() - downloadStarted), sha256: sha(bytes), bytes: bytes.length,
          archive: zipPath, entries, items: loose.length, parts: partCount, kits: kitCount, stls, configuration, progress};
        receipt.download ??= downloadInfo;
        (receipt.downloads ??= {})[datasetId] = downloadInfo;
        console.log('Download verified (' + datasetId + '): ' + loose.length + ' items, ' + partCount + ' parts, ' + kitCount + ' kits, ' + stls.length + ' STL');
      }
      await route(datasetId, 'return to stages', () => p.goBack(),
        () => p.locator('#buildTiles .stagetile, #buildTiles .soontile, #buildTiles .cfgtile').first().waitFor());
    }
    if (await p.locator('#buildTiles .stagetile').count() > 0) {
      await route(datasetId, 'assembly', () => p.locator('#buildTiles .stagetile').first().click(), () => p.locator('#pvTitle').waitFor());
      const firstStep = await p.locator('#pvTitle').innerText(); assert(firstStep.trim());
      await advanceAssemblyStep(p, firstStep);
      const assembly = {firstStep, nextStep: await p.locator('#pvTitle').innerText(), route: p.url().replace(base, '')};
      receipt.assembly ??= assembly;
      await p.screenshot({path: resolve(artifacts, journeyDatasets.length === 1 ? 'assembly.png' : datasetId + '-assembly.png')});
      const assemblyURL = base + assembly.route;
      await route(datasetId, 'direct assembly link', () => p.goto(assemblyURL), () => p.locator('#pvTitle').waitFor());
      assert.equal(await p.locator('#pvTitle').innerText(), assembly.nextStep);
    }
    const project = bundleRegistry?.datasets?.[datasetId]?.project ?? datasetId;
    const withheld = bundleSettings?.withheldSurfacePaths?.[project]?.['builder.stage-preview'] ?? {};
    for (const [axisKey, codes] of Object.entries(withheld)) {
      for (const code of codes) {
        await p.goto(configuredURL); await ready(); await p.locator('#buildTiles .cfgtile').click();
        const button = p.locator('#cfgSel [data-detail-key="' + axisKey + '"] button[data-val="' + code + '"]');
        const label = (await button.innerText()).trim() || code;
        await pickOption(axisKey, code);
        await route(datasetId, label + ' guide boundary', async () => {
          await p.locator('#cfgDone').click();
          const boundary = p.locator('#buildTiles .soontile');
          const switchBuild = p.getByRole('button', {name: 'Switch and clear', exact: true});
          await boundary.or(switchBuild).waitFor();
          if (await switchBuild.isVisible()) await switchBuild.click();
        }, () => p.locator('#buildTiles .soontile').waitFor());
        assert.equal(await p.locator('#buildTiles .stagetile').count(), 0);
        if (await p.locator('#buildTiles .delivtile').count() > 0) {
          await route(datasetId, label + ' BOM', () => p.locator('#buildTiles .delivtile').click(), () => p.waitForFunction(() => /\d/.test(document.querySelector('#bomCount')?.textContent || '')));
          await p.waitForFunction(() => { const el = document.querySelector<HTMLButtonElement>('#dlPkg'); return !!el && !el.disabled && el.offsetParent !== null; });
          assert(await p.locator('#dlPkg').isEnabled(), label + ' must offer its files while its guide is withheld');
        }
      }
    }
  }
  assertBrowserHealth();
  assert.equal(sha(await readFile(resolve(root, 'bundle-manifest.json'))), receipt.manifestSha256, 'Bundle identity changed during journey');
  assert(!timedOut && (timeoutMs === null || performance.now() - startedAt < timeoutMs), 'Journey exceeded overall budget of ' + timeoutMs + ' ms');
  receipt.ok = true;
} catch (error) {
  receipt.error = timedOut ? 'Journey exceeded overall budget of ' + timeoutMs + ' ms' : String((error as {stack?: unknown} | null)?.stack || error); console.error(receipt.error);
  if (page) {
    receipt.failedURL = page.url(); receipt.visibleText = await page.locator('body').innerText().catch(() => null);
    await page.screenshot({path: resolve(artifacts, 'failure.png')}).catch(() => {});
  }
} finally {
  await browserServer?.kill().catch(() => {});
  if (deadline) clearTimeout(deadline);
  await context?.close().catch(() => {}); await browser?.close().catch(() => {});
  await new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); });
  receipt.durationMs = Math.round(performance.now() - startedAt);
  await writeFile(reportPath, JSON.stringify(receipt, null, 2) + '\n');
}
process.exitCode = receipt.ok ? 0 : 1;
