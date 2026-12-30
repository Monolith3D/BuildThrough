import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, type Browser, type BrowserContext, type BrowserServer, type Page } from 'playwright';
import JSZipModule from '../assets/vendor/jszip-3.10.1.mjs';
import { configCode, hasGuide, matrixBuildConfigs, type BuildMatrix } from '../core/build-lanes.js';
import { readBuilderRoute } from '../core/builder-route.js';
import * as builderDataAssets from '../pipeline/builder_data_assets.ts';
import * as builderRuntimeAssets from '../pipeline/builder_runtime_assets.ts';
import { BUILDER_FILES } from '../server/project_files.ts';
import { advanceAssemblyStep } from './builder-journey-navigation.ts';
import { serveFolder } from './frames/bundle_page.ts';

interface ZipEntry { async(type: 'string'): Promise<string>; async(type: 'nodebuffer'): Promise<Buffer> }
const JSZip = JSZipModule as { loadAsync(data: Uint8Array, options: { checkCRC32: boolean }): Promise<{ files: Record<string, unknown>; file(name: string): ZipEntry | null }> };
interface JourneyReceipt {
  format: 'monolith-builder-journey-v1';
  ok: boolean;
  manifestSha256: string;
  datasets: string[];
  scope: string;
  routes: { dataset: string; name: string; url: string; durationMs: number }[];
  pageErrors: string[];
  httpErrors: { url: string; status: number }[];
  download: Record<string, unknown> | null;
  downloads?: Record<string, Record<string, unknown>>;
  durationMs?: number;
  rendering?: { mode: 'default' | 'software'; viewport: { width: number; height: number }; deviceScaleFactor: number; timeoutMs: number | null; renderer?: string };
  browser?: string;
  configuration?: string;
  stageCount?: number;
  assembly?: { firstStep: string; nextStep: string; route: string };
  error?: string;
  failedURL?: string;
  visibleText?: string | null;
}

const { values } = parseArgs({ options: { bundle: { type: 'string' }, report: { type: 'string' }, artifacts: { type: 'string' }, project: { type: 'string' }, software: { type: 'boolean', default: false }, 'timeout-ms': { type: 'string' } } });
assert(values.bundle && values.report && values.artifacts, '--bundle, --report and --artifacts are required');
const software = values.software;
assert(!software || process.platform === 'linux', '--software requires Linux with Mesa EGL and llvmpipe');
const timeoutMs = values['timeout-ms'] === undefined ? (software ? 300000 : null) : Number(values['timeout-ms']);
assert(timeoutMs === null || (Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 1800000), '--timeout-ms must be an integer from 1 to 1800000');
const rendering: NonNullable<JourneyReceipt['rendering']> = { mode: software ? 'software' : 'default', viewport: { width: 1920, height: 1080 }, deviceScaleFactor: software ? 0.5 : 1, timeoutMs };
const reportPath = values.report;
const root = resolve(values.bundle);
const artifacts = resolve(values.artifacts);
await mkdir(artifacts, { recursive: true });
const manifestBytes = await readFile(resolve(root, 'bundle-manifest.json'));
const manifest = JSON.parse(manifestBytes.toString('utf8')) as { datasets: string[] };
const journeyDatasets = values.project ? [values.project] : manifest.datasets;
assert(journeyDatasets.length > 0 && journeyDatasets.every(id => manifest.datasets.includes(id)), 'The release journey requires an enabled release dataset in bundle-manifest.json');

const dataId = builderDataAssets.identity(root);
const runtimeId = builderRuntimeAssets.identity(root);
function bundleJson(logical: string): unknown {
  const file = [dataId?.files[logical] ? resolve(root, builderDataAssets.address(logical, dataId.files[logical])) : null, runtimeId?.files[logical] ? resolve(root, builderRuntimeAssets.prefix(runtimeId) + logical) : null, resolve(root, logical)].find((item): item is string => item !== null && existsSync(item));
  return file ? JSON.parse(readFileSync(file, 'utf8')) as unknown : null;
}
const siteRegistry = bundleJson(BUILDER_FILES.siteRegistry) as { datasets: Record<string, { base?: string; matrix?: string }> };
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const receipt: JourneyReceipt = {
  format: 'monolith-builder-journey-v1', ok: false, manifestSha256: sha(manifestBytes), datasets: manifest.datasets,
  scope: 'Enabled project pages, Configure, real Download, assembly and any withheld paths', routes: [], pageErrors: [], httpErrors: [], download: null, rendering,
};
const server = await serveFolder(root), base = server.base.replace(/\/$/, '');
let browserServer: BrowserServer | undefined;
let browser: Browser | undefined;
let context: BrowserContext | undefined;
let page: Page | undefined;
const livePage = (): Page => {
  assert(page, 'the journey page is open');
  return page;
};
const ready = async (): Promise<void> => {
  await livePage().locator('body.booted').waitFor({ state: 'attached' });
  await livePage().locator('#loadOverlay').waitFor({ state: 'hidden' });
};
const assertBrowserHealth = (): void => {
  assert.deepEqual(receipt.pageErrors, [], 'Browser exceptions');
  assert.deepEqual(receipt.httpErrors, [], 'Failed release resources');
};

async function route(dataset: string, name: string, action: () => Promise<unknown>, verify: () => Promise<unknown>): Promise<void> {
  const started = performance.now();
  console.log(`Checking ${dataset} ${name}…`);
  await action();
  await ready();
  await verify();
  assertBrowserHealth();
  const row = { dataset, name, url: livePage().url().replace(base, ''), durationMs: Math.round(performance.now() - started) };
  receipt.routes.push(row);
  console.log(`${dataset} ${name}: ${row.durationMs} ms`);
}

async function pickOption(key: string, code: string): Promise<void> {
  console.log(`Selecting ${key} ${code}…`);
  await livePage().locator(`#cfgSel [data-detail-key="${key}"] button[data-val="${code}"]`).click();
  await livePage().waitForFunction(({ detailKey, value }) => document.querySelector(`#cfgSel [data-detail-key="${detailKey}"] button.on`)?.getAttribute('data-val') === value, { detailKey: key, value: code });
}

function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    }
    else if (ch === ',' && !quoted) {
      row.push(cell);
      cell = '';
    }
    else if ((ch === '\r' || ch === '\n') && !quoted) {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = '';
    }
    else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const startedAt = performance.now();
let deadline: ReturnType<typeof setTimeout> | undefined, timedOut = false, picture: Promise<unknown> | undefined;
const failurePicture = (): Promise<unknown> => picture ??= page?.screenshot({ path: resolve(artifacts, 'failure.png'), timeout: 10000 }).catch(() => null) ?? Promise.resolve();
try {
  const mesaVendor = '/usr/share/glvnd/egl_vendor.d/50_mesa.json';
  if (software) await stat(mesaVendor);
  browserServer = await chromium.launchServer({
    host: '127.0.0.1', headless: true, timeout: Math.min(30000, timeoutMs ?? 30000),
    ...(software ? { env: { ...process.env, LIBGL_ALWAYS_SOFTWARE: '1', GALLIUM_DRIVER: 'llvmpipe', EGL_PLATFORM: 'surfaceless', __EGL_VENDOR_LIBRARY_FILENAMES: mesaVendor, __GLX_VENDOR_LIBRARY_NAME: 'mesa' } } : {}),
    args: software ? ['--use-gl=angle', '--use-angle=gl-egl', '--ignore-gpu-blocklist', '--disable-gpu-compositing'] : [],
  });
  if (timeoutMs !== null) deadline = setTimeout(() => {
    timedOut = true;
    void failurePicture().finally(() => browserServer?.kill()).catch(() => {});
  }, Math.max(1, timeoutMs - (performance.now() - startedAt)));
  browser = await chromium.connect(browserServer.wsEndpoint(), { timeout: Math.min(30000, timeoutMs ?? 30000) });
  receipt.browser = browser.version();
  context = await browser.newContext({ viewport: rendering.viewport, deviceScaleFactor: rendering.deviceScaleFactor, acceptDownloads: true });
  page = await context.newPage();
  page.setDefaultTimeout(120000);
  const p = page, tile = (sel: string) => p.locator(`body.builder #buildTiles ${sel}`);
  const bomLoaded = () => p.waitForFunction(() => /\d/.test(document.querySelector('#bomCount')?.textContent || ''));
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
  p.on('response', r => {
    if (r.status() >= 400 && !r.url().endsWith('/favicon.ico') && !(r.status() === 404 && new URL(r.url()).pathname === '/catalogue.json')) receipt.httpErrors.push({ url: r.url(), status: r.status() });
  });
  const shown = (surface: 'config' | 'deliv') => p.locator('body.' + surface).count().then(Boolean);
  const arrived = (tiles: string, ...skippedTo: string[]) => p.locator([`body.builder #buildTiles :is(${tiles})`, ...skippedTo].join(', ')).filter({ visible: true }).first().waitFor();
  for (const datasetId of journeyDatasets) {
    await route(datasetId, 'project', () => p.goto(`${base}/builder.html#${datasetId}`), () => arrived('.cfgtile, .stagetile, .delivtile', 'body.config #cfgDone', 'body.deliv #bomCount'));
    let configuredURL = p.url(), configuration: string | null = null;
    if (await shown('config') || await tile('.cfgtile').count() > 0) {
      await route(datasetId, 'Configure', async () => {
        if (!await shown('config')) await tile('.cfgtile').click();
        const openButton = p.getByRole('button', { name: 'Open', exact: true });
        await p.locator('#cfgDone:visible').or(openButton).waitFor();
        if (await openButton.isVisible()) await openButton.click();
      }, () => p.locator('#cfgDone').waitFor());
      const toggle = await p.evaluate(() => {
        for (const group of document.querySelectorAll('#cfgSel [data-detail-key]')) {
          const key = group.getAttribute('data-detail-key');
          const current = group.querySelector('button.on[data-val]')?.getAttribute('data-val');
          const other = group.querySelector('button[data-val]:not(.on, .bcollapsed, [aria-disabled="true"])')?.getAttribute('data-val');
          if (key && current && other) return { key, current, other };
        }
        return null;
      });
      if (toggle) {
        await pickOption(toggle.key, toggle.other);
        await pickOption(toggle.key, toggle.current);
      }
      await route(datasetId, 'configured stages', () => p.locator('#cfgDone').click(), () => arrived('.stagetile, .soontile, .delivtile', 'body.deliv #bomCount'));
      configuredURL = p.url();
      configuration = readBuilderRoute(new URL(configuredURL), server.projectPaths).code;
      assert(configuration, 'Configured build must have a shareable configuration code');
      receipt.configuration ??= configuration;
    }
    receipt.stageCount ??= await tile('.stagetile').count();
    const onDownload = await shown('deliv');
    if (onDownload || await tile('.delivtile').count() > 0) {
      await route(datasetId, 'Download', () => onDownload ? Promise.resolve() : tile('.delivtile').click(), bomLoaded);
      const bomCount = await p.locator('#bomCount').innerText();
      const totals = /^(\d+) distinct items?(?: · (\d+) parts?)?(?: · (\d+) kits?)?$/i.exec(bomCount.trim());
      assert(totals, 'BOM must show its item total, and parts and kits when it has any: ' + bomCount);
      const [itemCount, partCount, kitCount] = totals.slice(1).map(v => Number(v ?? 0)) as [number, number, number];
      const dlButton = p.locator('#dlPkg');
      if (await dlButton.count() > 0 && await dlButton.isVisible() && await dlButton.isEnabled()) {
        const downloadStarted = performance.now();
        const completed = p.waitForEvent('download', { timeout: 1200000 });
        await dlButton.click();
        const download = await completed;
        assert.equal(await download.failure(), null);
        const zipPath = resolve(artifacts, journeyDatasets.length === 1 ? 'download.zip' : `${datasetId}-download.zip`);
        await download.saveAs(zipPath);
        await p.waitForFunction(() => document.querySelector('#dlProg')?.textContent?.startsWith('Downloaded'));
        const progress = await p.locator('#dlProg').innerText();
        assert(!/could not|failed/i.test(progress), progress);
        const bytes = await readFile(zipPath);
        const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
        const entries = Object.keys(zip.files);
        const csv = await zip.file('BOM/BOM.csv')?.async('string');
        assert(csv, 'Download must include BOM');
        const rows = csvRows(csv);
        const header = rows.shift() ?? [];
        const kitIndex = header.indexOf('Kit');
        const qtyIndex = header.indexOf('Quantity');
        const unitIndex = header.indexOf('Unit');
        const nameIndex = header.indexOf('Part Name');
        assert(kitIndex >= 0 && qtyIndex >= 0 && nameIndex >= 0);
        const top = rows.filter(r => !r[kitIndex]);
        const byLength = await p.locator('#bomTable details.bomcat > table.bom > tbody > tr:not(.bomkit)').evaluateAll(cells => cells.flatMap(r => {
          const qty = r.querySelector(':scope > td.qty')?.textContent?.trim() ?? '';
          const label = r.querySelector(':scope > td:nth-child(2)');
          const name = label?.querySelector(':scope > .bomtoggle')?.textContent ?? label?.firstChild?.textContent ?? '';
          return /^[\d.]+ \S+$/.test(qty) ? [{ name: name.trim(), quantity: qty }] : [];
        }));
        assert.deepEqual(top.filter(r => unitIndex >= 0 && r[unitIndex]).map(r => ({ name: r[nameIndex], quantity: `${r[qtyIndex]} ${r[unitIndex]}` })), byLength, 'CSV amounts and their units must match the page');
        const kits = rows.filter((r, i) => !r[kitIndex] && !!rows[i + 1]?.[kitIndex]);
        const loose = top.filter(r => !kits.includes(r));
        const counted = loose.filter(r => unitIndex < 0 || !r[unitIndex]);
        assert.equal(loose.length, itemCount);
        assert.equal(counted.reduce((s, r) => s + Number(r[qtyIndex]), 0), partCount);
        assert.equal(kits.reduce((s, r) => s + Number(r[qtyIndex]), 0), kitCount);
        const stls: { entry: string; triangles: number; bytes: number; sha256: string }[] = [];
        for (const entry of entries.filter(n => /\.stl$/i.test(n))) {
          const file = zip.file(entry);
          assert(file, entry);
          const data: Buffer = await file.async('nodebuffer');
          assert(data.length >= 84, entry);
          const triangles = data.readUInt32LE(80);
          assert(triangles > 0);
          assert.equal(data.length, 84 + triangles * 50, `${entry} binary STL length`);
          stls.push({ entry, triangles, bytes: data.length, sha256: sha(data) });
        }
        const sheet = await zip.file('Build_sheet.html')?.async('string');
        if (configuration) assert(sheet?.includes(configuration), 'Build sheet must preserve the configured build');
        const downloadInfo = { durationMs: Math.round(performance.now() - downloadStarted), sha256: sha(bytes), bytes: bytes.length, archive: zipPath, entries, items: loose.length, parts: partCount, kits: kitCount, stls, configuration, progress };
        receipt.download ??= downloadInfo;
        (receipt.downloads ??= {})[datasetId] = downloadInfo;
        console.log(`Download verified (${datasetId}): ${loose.length} items, ${partCount} parts, ${kitCount} kits, ${stls.length} STL`);
      }
      if (!onDownload) await route(datasetId, 'return to stages', () => p.goBack(), () => arrived('.stagetile, .soontile, .cfgtile'));
    }
    if (await tile('.stagetile').count() > 0) {
      await route(datasetId, 'assembly', () => tile('.stagetile').first().click(), () => p.locator('#pvTitle').waitFor());
      const firstStep = await p.locator('#pvTitle').innerText();
      assert(firstStep.trim());
      await advanceAssemblyStep(p, firstStep);
      const assembly = { firstStep, nextStep: await p.locator('#pvTitle').innerText(), route: p.url().replace(base, '') };
      receipt.assembly ??= assembly;
      await p.screenshot({ path: resolve(artifacts, journeyDatasets.length === 1 ? 'assembly.png' : `${datasetId}-assembly.png`) });
      await route(datasetId, 'direct assembly link', () => p.goto(base + assembly.route), () => p.locator('#pvTitle').waitFor());
      assert.equal(await p.locator('#pvTitle').innerText(), assembly.nextStep);
    }
    const { base: folder = '', matrix: tree = `${folder}decision_matrix.json` } = siteRegistry.datasets[datasetId] ?? {}, matrix = bundleJson(tree) as BuildMatrix | null, builds = matrixBuildConfigs(matrix);
    for (const { guide, optAxis = '', optCode = '' } of matrix?.rows ?? []) {
      const build = guide === false && builds.find(config => config[optAxis] === optCode && !hasGuide(matrix, config));
      if (!build) continue;
      const label = `${optAxis} ${optCode}`;
      await p.goto(`${base}/builder.html#${datasetId}/${configCode(matrix, build)}/configure`);
      await ready();
      await p.locator('#cfgDone').waitFor();
      const closed = tile('.soontile');
      await route(datasetId, `${label} guide boundary`, async () => {
        await p.locator('#cfgDone').click();
        const switchBuild = p.getByRole('button', { name: 'Switch and clear', exact: true });
        await closed.or(switchBuild).waitFor();
        if (await switchBuild.isVisible()) await switchBuild.click();
      }, () => closed.waitFor());
      assert.equal(await tile('.stagetile').count(), 0);
      if (await tile('.delivtile').count() > 0) {
        await route(datasetId, `${label} BOM`, () => tile('.delivtile').click(), bomLoaded);
        await p.waitForFunction(() => {
          const el = document.querySelector<HTMLButtonElement>('#dlPkg');
          return !!el && !el.disabled && el.offsetParent !== null;
        });
        assert(await p.locator('#dlPkg').isEnabled(), `${label} must offer its files while its guide is withheld`);
      }
    }
  }
  assertBrowserHealth();
  assert.equal(sha(await readFile(resolve(root, 'bundle-manifest.json'))), receipt.manifestSha256, 'Bundle identity changed during journey');
  assert(!timedOut && (timeoutMs === null || performance.now() - startedAt < timeoutMs), `Journey exceeded overall budget of ${String(timeoutMs)} ms`);
  receipt.ok = true;
} catch (error) {
  receipt.error = timedOut ? `Journey exceeded overall budget of ${String(timeoutMs)} ms` : String((error as { stack?: unknown } | null)?.stack || error);
  console.error(receipt.error);
  if (page) {
    receipt.failedURL = page.url();
    await failurePicture();
    receipt.visibleText = await page.locator('body').innerText({ timeout: 10000 }).catch(() => null);
  }
} finally {
  if (deadline) clearTimeout(deadline);
  await picture;
  await browserServer?.kill().catch(() => {});
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  server.close();
  receipt.durationMs = Math.round(performance.now() - startedAt);
  await writeFile(reportPath, JSON.stringify(receipt, null, 2) + '\n');
}
process.exitCode = receipt.ok ? 0 : 1;
