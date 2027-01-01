import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import type { Browser, BrowserContext, Page } from 'playwright';
import { advanceAssemblyStep } from '../../scripts/builder-journey-navigation.ts';
import { reconcileMatrixWithManifest } from '../../core/matrix-seed.js';
import { PROJECT_DOCUMENT } from '../../server/project_files.ts';
import { guideOf } from '../../core/guide.support.ts';
import { guideText } from '../../server/guide_file.ts';
import { bomDocument, readJson, writeJson } from '../../pipeline/refresh_derived_data.ts';

export const ROOT = path.resolve(import.meta.dirname, '../..');
const FIXTURE_ENCLOSURE = path.join(ROOT, 'tests', 'fixtures', 'enclosure', 'model');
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
  fs.mkdirSync(path.join(projectDir, 'profiles'), { recursive: true });
  fs.cpSync(FIXTURE_ENCLOSURE, path.join(projectDir, 'model'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'tests', 'fixtures', 'frame', '2020.profile.json'), path.join(projectDir, 'profiles', '2020.profile.json'));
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
  // Each build has its own three rails: the second and the third come down into place.
  const page = (id: string, title: string, text: string, there: string[], comes: string[], at: number) => ({ id, stage: 'Frame', title, text, opens: there, shows: [...there, ...comes], moving: comes, ms: 200, lead: at ? 100 : 0, focus: 3 * at + 2, moves: [{ of: 3 * at + 2, start: 0, ms: 200, from: [0, 0, 20] as [number, number, number], to: [0, 0, 0] as [number, number, number] }], lay: [{ of: 3 * at + 2, at: [0, 0, 20] as [number, number, number] }] });
  const guide = guideOf([
    page('s1', 'Place side rail', 'Set the side rail in position.', [a1, b1], [a2, b2], 0),
    page('s2', 'Place top rail', 'Set the top rail on the frame.', [a1, b1, a2, b2], [a3, b3], 1),
  ], { dataset: 'enclosure' });
  fs.writeFileSync(path.join(projectDir, 'guide', 'sequence.json'), guideText(guide));
  const projectDoc = {
    format: 'builder-project-v1',
    id: 'enclosure',
    registry: {
      label: 'Enclosure fixture',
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

/** The walkthrough project as a release: with its parts list and download, and the guide of its second frame option withheld. */
export function stageReleaseProject(rootDir: string): string {
  const project = stageWalkthroughProject(rootDir), edit = (name: string, change: (doc: Record<string, unknown>) => void): void => {
    const file = path.join(project, name), doc = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    change(doc);
    fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
  };
  edit(PROJECT_DOCUMENT, doc => {
    Object.assign(doc.registry as object, { repo: 'example/enclosure', repoLicense: 'MIT', derived: { bom: true, provenance: false } });
    Object.assign((doc.settings as { phaseSurfaces: object }).phaseSurfaces, { 'builder.download': true });
  });
  edit('model/decision_matrix.json', doc => { Object.assign((doc.rows as { id: string }[]).find(row => row.id === 'opt_family_fi') as object, { guide: false }); });
  writeJson(path.join(project, 'model', 'derived', 'bom.json'), bomDocument(readJson(path.join(project, 'model', 'manifest.json'))));
  return project;
}

async function waitForHttp(timeoutMs: number, exited: Promise<string>, listening: Promise<string>): Promise<string> {
  const died = exited.then((reason): never => { throw new Error(`Preview server ${reason} before listening`); });
  const late = once(AbortSignal.timeout(timeoutMs), 'abort').then((): never => { throw new Error(`Timed out waiting for preview server`); });
  const base = await Promise.race([died, late, listening]);
  const url = `${base}/builder.html`;
  const status = await new Promise<number>((resolve, reject) => {
    http.get(url, { agent: false, signal: AbortSignal.timeout(timeoutMs) }, res => { res.resume(); resolve(res.statusCode ?? 0); }).on('error', reject);
  });
  if (status < 200 || status >= 300) throw new Error(`${url} answered ${String(status)}`);
  return base;
}

export async function startPreviewServer(options: {
  root?: string;
  projectDir: string;
  theme?: string | null;
  legacyBrand?: string | null;
}): Promise<{ base: string; close: () => Promise<void> }> {
  const cwd = options.root ?? ROOT;
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-srv-'));
  const args = ['scripts/serve.ts', '--host', '127.0.0.1', '--port', '0', '--readonly', '--lan-readonly-port', '0', '--projects', options.projectDir];
  if (options.theme) args.push('--theme', options.theme);
  if (options.legacyBrand) args.push('--brand', options.legacyBrand);
  const child = spawn(process.execPath, args, {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, MONOLITH_STUDIO_REVISION_DIR: stateDir },
  });
  let logs = '';
  const listening = new Promise<string>(resolve => child.stdout?.on('data', (chunk: Buffer) => {
    logs += chunk.toString('utf8');
    const base = logs.match(/^\s*open\s+(http:\/\/127\.0\.0\.1:\d+)\/builder\.html/m)?.[1];
    if (base) resolve(base);
  }));
  child.stderr?.on('data', (chunk: Buffer) => { logs += chunk.toString('utf8'); });
  const exited = new Promise<string>(resolve => {
    child.once('exit', (code, signal) => resolve(`exited with ${signal ?? `code ${String(code)}`}`));
    child.once('error', error => resolve(`failed to start: ${error.message}`));
  });
  const close = async (): Promise<void> => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await Promise.race([exited, once(AbortSignal.timeout(3000), 'abort')]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await exited;
      }
    }
    fs.rmSync(stateDir, { recursive: true, force: true });
  };
  try {
    const base = await waitForHttp(60_000, exited, listening);
    return { base, close };
  } catch (error) {
    await close();
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${logs}`);
  }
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

export async function runThemeWalkthrough(browser: Browser, projectDir: string, theme: string | null, mark?: (page: Page, point: 'start' | 'open' | 'choice' | 'page') => Promise<void>): Promise<WalkthroughSnapshot> {
  const server = await startPreviewServer({ projectDir, theme });
  let context: BrowserContext | null = null;
  try {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    // Keep Configure still while timing the renderer in the benchmark.
    if (mark) await page.emulateMedia({ reducedMotion: 'reduce' })
    page.setDefaultTimeout(30_000);
    const pageErrors: string[] = [];
    const httpErrors: string[] = [];
    page.on('pageerror', error => pageErrors.push(String(error)));
    const optionalPaths = new Set(['/favicon.ico', '/catalogue.json']);
    page.on('response', response => {
      const pathname = new URL(response.url()).pathname;
      if (response.status() >= 400 && !optionalPaths.has(pathname)) {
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

    await mark?.(page, 'start')
    await page.locator('#buildTiles .projtile').first().click();
    await page.locator('body.booted').waitFor({ state: 'attached' });
    // The project page of this project offers one single way on, so its card opens Configure.
    await page.locator('#cfgDone').waitFor({ state: 'visible' });
    await page.locator('#cfgSel [data-detail-key="family"] button.on').waitFor({ state: 'visible' });
    addresses.push(relativeUrl());
    // Only the new document shows Configure. Wait for its own overlay to clear.
    await page.locator('#loadOverlay').waitFor({ state: 'hidden' })
    await mark?.(page, 'open')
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

    await mark?.(page, 'start')
    await page.locator('#cfgSel [data-detail-key="family"] button[data-val="FI"]').click();
    await page.waitForFunction(() => document.querySelector('#cfgSel [data-detail-key="family"] button.on')?.getAttribute('data-val') === 'FI');
    addresses.push(relativeUrl());
    await mark?.(page, 'choice')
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

    if (mark && step1.toggles['animTgl'] === 'true') {
      await page.keyboard.press('m')
      await page.locator('#animTgl[aria-pressed="false"]').waitFor({ state: 'attached' })
    }
    await mark?.(page, 'start')
    await advanceAssemblyStep(page, step1.title);
    await page.waitForFunction(() => {
      const label = document.getElementById('playLbl')?.textContent?.trim();
      return label === 'Play' || label === 'Replay';
    });
    addresses.push(relativeUrl());
    await mark?.(page, 'page')
    const step2 = await readStepState(page);

    assert.deepEqual(pageErrors, [], 'no browser page errors');
    assert.deepEqual(httpErrors, [], 'no failed HTTP responses');
    return { addresses, pickerTiles, configureBefore, configureAfter, stageTiles, step1, step2, topLeftTitle };
  } finally {
    await context?.close();
    await server.close();
  }
}
