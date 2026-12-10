import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import type { Browser, BrowserContext, Page } from 'playwright';
import { advanceAssemblyStep } from '../../scripts/builder-journey-navigation.ts';
import { reconcileMatrixWithManifest } from '../../core/matrix-seed.js';
import { PROJECT_DOCUMENT } from '../../server/project_files.ts';

export const ROOT = path.resolve(import.meta.dirname, '../..');
const FIXTURE_ENCLOSURE = path.join(ROOT, 'tests', 'fixtures', 'enclosure', 'projects', 'enclosure');
const MESA_VENDOR = '/usr/share/glvnd/egl_vendor.d/50_mesa.json';

export interface WalkthroughSnapshot {
  addresses: string[];
  pickerTiles: string[];
  configureBefore: { selected: Record<string, string>; visibleParts: number; doneDisabled: boolean };
  configureAfter: { selected: Record<string, string>; visibleParts: number; doneDisabled: boolean };
  stageTiles: number;
  step1: { step: string; title: string; visibleParts: number; prevDisabled: boolean; nextDisabled: boolean; trackerRows: number; toggles: Record<string, string | null> };
  step2: { step: string; title: string; visibleParts: number; prevDisabled: boolean; nextDisabled: boolean; trackerRows: number; toggles: Record<string, string | null> };
  topLeftTitle: string;
}

export function stageWalkthroughProject(rootDir: string): string {
  const projectDir = path.join(rootDir, 'enclosure');
  fs.mkdirSync(path.join(projectDir, 'model'), { recursive: true });
  fs.mkdirSync(path.join(projectDir, 'guide'), { recursive: true });
  fs.cpSync(FIXTURE_ENCLOSURE, path.join(projectDir, 'model'), { recursive: true });
  const bindings = path.join(projectDir, 'model', 'material_bindings.json');
  if (!fs.existsSync(bindings)) fs.writeFileSync(bindings, JSON.stringify({ version: 1, bindings: {} }) + '\n');
  const rawMatrix = JSON.parse(fs.readFileSync(path.join(FIXTURE_ENCLOSURE, 'decision_matrix.json'), 'utf8')) as {
    rows: Array<{ name: string; occurrences?: string[] }>;
  };
  const manifest = JSON.parse(fs.readFileSync(path.join(FIXTURE_ENCLOSURE, 'manifest.json'), 'utf8')) as Record<string, {
    parts?: Array<{ occId: string; name?: string; rel?: string[] }>;
  }>;
  const reconciled = reconcileMatrixWithManifest(rawMatrix as never, manifest);
  const matrix = reconciled.document as { rows: Array<{ name: string; occurrences?: string[] }> };
  fs.writeFileSync(path.join(projectDir, 'model', 'decision_matrix.json'), JSON.stringify(matrix) + '\n');
  const parts = Object.values(manifest)[0]?.parts ?? [];
  const fiBack = parts.filter(part => part.rel?.includes('FI_250_Back:1') && !part.name?.startsWith('[a]_')).map(part => part.occId);
  const flBack = parts.filter(part => part.rel?.includes('FL_250_Back:1') && !part.name?.startsWith('[a]_')).map(part => part.occId);
  const a1 = `occ|${String(fiBack[0] ?? flBack[0])}`;
  const a2 = `occ|${String(fiBack[1] ?? flBack[1])}`;
  const a3 = `occ|${String(fiBack[2] ?? flBack[2])}`;
  const b1 = `occ|${String(flBack[0] ?? fiBack[0])}`;
  const b2 = `occ|${String(flBack[1] ?? fiBack[1])}`;
  const b3 = `occ|${String(flBack[2] ?? fiBack[2])}`;
  const sequence = {
    version: 2,
    _rev: 1,
    format: 'monolith-sequence-doc-v2',
    dataset: 'enclosure',
    seq: {
      timelineVersion: 1,
      stageOrder: ['frame'],
      groups: [
        { id: 'grp_base', name: 'Base rail', members: [a1, b1] },
        { id: 'grp_side', name: 'Side rail', members: [a2, b2] },
        { id: 'grp_top', name: 'Top rail', members: [a3, b3] },
      ],
      roleGroup: { [a1]: 'grp_base', [b1]: 'grp_base', [a2]: 'grp_side', [b2]: 'grp_side', [a3]: 'grp_top', [b3]: 'grp_top' },
      steps: [
        { key: 's1', id: 's1', stageId: 'frame', title: 'Place side rail', desc: 'Set the side rail in position.', group: 'Frame', focus: [a2, b2] },
        { key: 's2', id: 's2', stageId: 'frame', title: 'Place top rail', desc: 'Set the top rail on the frame.', group: 'Frame', focus: [a3, b3] },
      ],
      stageTimelines: {
        frame: {
          version: 1,
          id: 'frame',
          label: 'Frame',
          initial: { visible: [a1, b1], pose: {}, rotation: {}, rotationPivot: {} },
          segments: [
            {
              kind: 'step', stepKey: 's1', durationMs: 200,
              bridgeBefore: { kind: 'bridge', durationMs: 100, visibility: { reveal: [a2, b2], hide: [] }, tracks: [] },
              visibility: { reveal: [], hide: [] },
              focusEffective: [a2, b2],
              behaviors: {},
              tracks: [{ id: 't1', target: a2, channel: 'translation', startMs: 0, durationMs: 200, from: [0, 0, 20], to: [0, 0, 0] }],
            },
            {
              kind: 'step', stepKey: 's2', durationMs: 200,
              bridgeBefore: { kind: 'bridge', durationMs: 100, visibility: { reveal: [a3, b3], hide: [] }, tracks: [] },
              visibility: { reveal: [], hide: [] },
              focusEffective: [a3, b3],
              behaviors: {},
              tracks: [{ id: 't2', target: a3, channel: 'translation', startMs: 0, durationMs: 200, from: [0, 0, 20], to: [0, 0, 0] }],
            },
          ],
        },
      },
    },
  };
  fs.writeFileSync(path.join(projectDir, 'guide', 'sequence.json'), JSON.stringify(sequence, null, 2) + '\n');
  const projectDoc = {
    format: 'builder-project-v1',
    id: 'enclosure',
    registry: {
      project: 'enclosure',
      projectLabel: 'Enclosure fixture',
      label: 'Enclosure fixture',
      seq: 'enclosure',
      instanced: true,
      derived: { bom: false, provenance: false },
    },
    settings: {
      projectAvailability: true,
      phaseSurfaces: { 'builder.project-selector': true, 'builder.introduction': false, 'builder.download': false },
      stageReleases: { frame: true },
    },
  };
  fs.writeFileSync(path.join(projectDir, PROJECT_DOCUMENT), JSON.stringify(projectDoc, null, 2) + '\n');
  return projectDir;
}

const claimedPorts = new Set<number>();

export async function freePortInRange(min = 8830, max = 8899): Promise<number> {
  const start = min + Math.floor(Math.random() * (max - min + 1));
  for (let offset = 0; offset <= max - min; offset++) {
    const port = min + ((start - min + offset) % (max - min + 1));
    if (claimedPorts.has(port)) continue;
    const ok = await new Promise<boolean>(resolve => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
    });
    if (ok) {
      claimedPorts.add(port);
      return port;
    }
  }
  throw new Error(`No free port in ${min}..${max}`);
}

async function waitForHttp(url: string, timeoutMs: number, exited: Promise<string>): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const died = exited.then((reason): never => { throw new Error(`Preview server ${reason} before ${url} answered`); });
  died.catch(() => undefined);
  while (Date.now() < deadline) {
    const ok = await Promise.race([died, new Promise<boolean>(resolve => {
      const req = http.get(url, { agent: false, timeout: 5000 }, res => {
        res.resume();
        resolve((res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300);
      });
      req.on('error', () => resolve(false));
      req.on('timeout', () => { req.destroy(); resolve(false); });
    })]);
    if (ok) return;
    await Promise.race([died, new Promise(resolve => setTimeout(resolve, 150))]);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

export async function startPreviewServer(options: {
  root?: string;
  projectDir: string;
  theme?: string | null;
  legacyBrand?: string | null;
}): Promise<{ base: string; close: () => Promise<void> }> {
  const cwd = options.root ?? ROOT;
  const port = await freePortInRange(8830, 8899);
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-srv-'));
  const args = ['scripts/serve.ts', '--host', '127.0.0.1', '--port', String(port), '--readonly', '--lan-readonly-port', '0', '--projects', options.projectDir];
  if (options.theme) args.push('--theme', options.theme);
  if (options.legacyBrand) args.push('--brand', options.legacyBrand);
  const child = spawn(process.execPath, args, {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, MONOLITH_STUDIO_REVISION_DIR: stateDir },
  });
  let logs = '';
  child.stdout?.on('data', (chunk: Buffer) => { logs += chunk.toString('utf8'); });
  child.stderr?.on('data', (chunk: Buffer) => { logs += chunk.toString('utf8'); });
  const exited = new Promise<string>(resolve => {
    child.once('exit', (code, signal) => resolve(`exited with ${signal ?? `code ${String(code)}`}`));
    child.once('error', error => resolve(`failed to start: ${error.message}`));
  });
  const close = async (): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await exited;
      }
    }
    claimedPorts.delete(port);
    fs.rmSync(stateDir, { recursive: true, force: true });
  };
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForHttp(`${base}/builder.html`, 60_000, exited);
  } catch (error) {
    await close();
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${logs}`);
  }
  return { base, close };
}

export async function launchHeadlessBrowser(): Promise<Browser> {
  const software = process.platform === 'linux' && fs.existsSync(MESA_VENDOR);
  return chromium.launch({
    headless: true,
    ...(software ? {
      env: {
        ...process.env,
        LIBGL_ALWAYS_SOFTWARE: '1',
        GALLIUM_DRIVER: 'llvmpipe',
        EGL_PLATFORM: 'surfaceless',
        __EGL_VENDOR_LIBRARY_FILENAMES: MESA_VENDOR,
        __GLX_VENDOR_LIBRARY_NAME: 'mesa',
      },
      args: ['--use-gl=angle', '--use-angle=gl-egl', '--ignore-gpu-blocklist', '--disable-gpu-compositing'],
    } : {}),
  });
}

async function visiblePartCount(page: Page): Promise<number> {
  return page.evaluate(async (moduleUrl: string) => {
    const mod = await import(moduleUrl) as {
      MODEL_STATE: { registry: Map<string, { meshes: Array<{ visible: boolean; parent: { visible: boolean; parent: unknown } | null }> }> };
    };
    let count = 0;
    for (const entry of mod.MODEL_STATE.registry.values()) {
      const shown = entry.meshes.some(mesh => {
        let cur: { visible: boolean; parent: unknown } | null = mesh;
        while (cur) {
          if (!cur.visible) return false;
          cur = cur.parent as { visible: boolean; parent: unknown } | null;
        }
        return true;
      });
      if (shown) count++;
    }
    return count;
  }, '/core/state-model.js');
}

async function readStepState(page: Page): Promise<WalkthroughSnapshot['step1']> {
  const dom = await page.evaluate(() => ({
    step: document.getElementById('pvStep')?.textContent?.trim() ?? '',
    title: document.getElementById('pvTitle')?.textContent?.trim() ?? '',
    prevDisabled: (document.getElementById('prev') as HTMLButtonElement | null)?.disabled ?? false,
    nextDisabled: (document.getElementById('next') as HTMLButtonElement | null)?.disabled ?? false,
    trackerRows: document.querySelectorAll('#pvTrackList li').length,
    toggles: {
      repeatAll: document.getElementById('repeatAll')?.getAttribute('aria-pressed') ?? null,
      animTgl: document.getElementById('animTgl')?.getAttribute('aria-pressed') ?? null,
      substepTgl: document.getElementById('substepTgl')?.getAttribute('aria-pressed') ?? null,
    },
  }));
  return { ...dom, visibleParts: await visiblePartCount(page) };
}

export async function runThemeWalkthrough(browser: Browser, projectDir: string, theme: string | null): Promise<WalkthroughSnapshot> {
  const server = await startPreviewServer({ projectDir, theme });
  let context: BrowserContext | null = null;
  try {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    const pageErrors: string[] = [];
    const httpErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(String(error)));
    const optionalPaths = new Set(['/favicon.ico', '/catalogue.json', '/variants/_printers/bases.local.json']);
    const optionalSuffixes = ['/thumbnail.jpg', '/smart_objects.json', '/members.json', '/part_names.json', '/introduction.json', '/size_playback.json', '/frame_catalog.json'];
    const optionalPrefixes = ['/variants/_builder_copy/', '/variants/_look/', '/variants/_authored/', '/variants/_forms/', '/variants/_rules/'];
    page.on('response', response => {
      const pathname = new URL(response.url()).pathname;
      if (response.status() >= 400 && !optionalPaths.has(pathname) && !optionalSuffixes.some(s => pathname.endsWith(s)) && !optionalPrefixes.some(p => pathname.startsWith(p))) {
        httpErrors.push(`${response.status()} ${response.url()}`);
      }
    });
    const relativeUrl = (): string => {
      const parsed = new URL(page.url());
      return parsed.pathname + parsed.search + parsed.hash;
    };
    const addresses: string[] = [];
    await page.goto(`${server.base}/builder.html`);
    await page.locator('body.booted').waitFor({ state: 'attached' });
    await page.locator('#buildTiles .projtile').first().waitFor({ state: 'visible' });
    addresses.push(relativeUrl());
    const topLeftTitle = (await page.locator('#buildTop .lockup').innerText()).trim();
    const pickerTiles = await page.locator('#buildTiles .projtile .gname').allInnerTexts();

    await page.locator('#buildTiles .projtile').first().click();
    await page.locator('body.booted').waitFor({ state: 'attached' });
    await page.locator('#loadOverlay').waitFor({ state: 'hidden' });
    await page.locator('#buildTiles .cfgtile').waitFor({ state: 'visible' });
    addresses.push(relativeUrl());

    await page.locator('#buildTiles .cfgtile').click();
    await page.locator('#cfgDone').waitFor({ state: 'visible' });
    await page.locator('#cfgSel [data-detail-key="family"] button.on').waitFor({ state: 'visible' });
    addresses.push(relativeUrl());
    const readConfig = async (): Promise<WalkthroughSnapshot['configureBefore']> => {
      const dom = await page.evaluate(() => {
        const selected: Record<string, string> = {};
        document.querySelectorAll('#cfgSel [data-detail-key]').forEach(group => {
          const key = group.getAttribute('data-detail-key');
          const val = group.querySelector('button.on[data-val]')?.getAttribute('data-val');
          if (key && val) selected[key] = val;
        });
        return { selected, doneDisabled: (document.getElementById('cfgDone') as HTMLButtonElement | null)?.disabled ?? false };
      });
      return { ...dom, visibleParts: await visiblePartCount(page) };
    };
    const configureBefore = await readConfig();

    await page.locator('#cfgSel [data-detail-key="family"] button[data-val="FI"]').click();
    await page.waitForFunction(() => document.querySelector('#cfgSel [data-detail-key="family"] button.on')?.getAttribute('data-val') === 'FI');
    addresses.push(relativeUrl());
    const configureAfter = await readConfig();

    await page.locator('#cfgDone').click();
    await page.locator('#buildTiles .stagetile').first().waitFor({ state: 'visible' });
    addresses.push(relativeUrl());
    const stageTiles = await page.locator('#buildTiles .stagetile').count();

    const firstStage = page.locator('#buildTiles .stagetile').first();
    const locked = await firstStage.evaluate(el => el.classList.contains('seqlocked'));
    await firstStage.click();
    if (locked) {
      await page.locator('.dok').waitFor({ state: 'visible' });
      await page.locator('.dok').click();
    }
    await page.locator('#pvTitle').waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const title = document.getElementById('pvTitle')?.textContent?.trim();
      const label = document.getElementById('playLbl')?.textContent?.trim();
      return Boolean(title) && (label === 'Play' || label === 'Replay');
    });
    addresses.push(relativeUrl());
    const step1 = await readStepState(page);

    await advanceAssemblyStep(page, step1.title);
    await page.waitForFunction(() => {
      const label = document.getElementById('playLbl')?.textContent?.trim();
      return label === 'Play' || label === 'Replay';
    });
    addresses.push(relativeUrl());
    const step2 = await readStepState(page);

    assert.deepEqual(pageErrors, [], 'no browser page errors');
    assert.deepEqual(httpErrors, [], 'no failed HTTP responses');
    return { addresses, pickerTiles, configureBefore, configureAfter, stageTiles, step1, step2, topLeftTitle };
  } finally {
    await context?.close();
    await server.close();
  }
}
