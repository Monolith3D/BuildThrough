import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Server } from 'node:http';
import type { Browser, CDPSession } from 'playwright';
import { BUILDER_ROOT, familyLabel, type Project, type Sample } from './project.ts';
import { Refused, continuationOwner, refuse, type Graph, type Problem } from './model.ts';
import type { Guide } from '../../core/guide.ts';
import { readList } from '../../core/guide-lists.ts';
import { launchFrameBrowser, openFramePage } from '../frames/browser.ts';
import { RENDER_TTL_MS, cameraVerdict, pruneRenderRoot, type CameraVerdictExpected, type CameraVerdictStepInput } from '../frames/camera_contract.ts';
import { REFERENCE_SHOT_SIZE, roleTint, shotModeFields } from '../frames/shot_frame.ts';
export { RENDER_TTL_MS, pruneRenderRoot };
import type { Cdp } from '../frames/builder_step_shots.ts';
import { cameraData } from './camera_data.ts';
import type { Compiled } from './build.ts';
import { errMsg, sha256 } from './util.ts';

type Json = Record<string, unknown>;
type ShotMid = { file: string; part?: unknown; index?: unknown; progress?: unknown };
type ShotItem = { file: string; endFile: string; title?: unknown; part?: unknown; errors?: unknown; motionFrames?: ShotMid[] };
type ReaderStep = Compiled['made']['steps'][number];
interface CaptureSession {
  client: Cdp;
  cdp: CDPSession;
  loaded: unknown[] | null;
  hash: string
}
interface Runtime {
  server: Server;
  browser: Browser;
  session: CaptureSession | null;
  base: string;
  sequences: string;
  closeApp: () => Promise<void>
}
type ShotTools = typeof import('../frames/builder_step_shots.ts');

const RENDER_SIZE = REFERENCE_SHOT_SIZE;
const temporaryOutputs = new Set<string>();
const configuredRoot = (): string => String(process.env['STUDIO_RENDER_DIR'] ?? '').trim();
let shotTools: Promise<ShotTools> | null = null;
let runtime: Promise<Runtime> | null = null, loadedSequence = '';
let serial: Promise<unknown> = Promise.resolve();

const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
  const run = serial.then(work);
  serial = run.catch(() => {});
  return run;
};

export const inheritedCameraProblem = (graph: Pick<Graph, 'presentation'>, id: string): Problem | null => {
  const owner = continuationOwner(graph, id);
  return owner ? { code: 'CAMERA_INHERITED', join: id, message: `${id} continues the page owned by ${owner} and inherits its camera. Edit ${owner}, or end ${id}'s continuation before giving it an independent camera.`, alternatives: [`set-camera ${owner}`, `set-narration ${id} continues: null`] } : null;
};

export const renderRoot = (): string => {
  const c = configuredRoot();
  return c ? path.resolve(c) : path.join(os.tmpdir(), 'monolith-studio', 'joins-render');
};

export function renderDirectory(dataset: string, id: string): string {
  const root = renderRoot();
  fs.mkdirSync(root, { recursive: true });
  if (!configuredRoot()) {
    pruneRenderRoot(root, RENDER_TTL_MS, temporaryOutputs);
    const dir = fs.mkdtempSync(path.join(root, `${dataset}-${id}-`));
    temporaryOutputs.add(dir);
    return dir;
  }
  const dir = path.join(root, dataset, id);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export const discardRenderOutput = (directory: string): void => {
  if (temporaryOutputs.delete(directory)) fs.rmSync(directory, { recursive: true, force: true });
};
export const renderSamples = (project: Project, steps: ReaderStep[]): Sample[] => {
  const labels = new Set(steps.flatMap(s => s.samples));
  return [...project.checkSamples.values()].filter(s => labels.has(s.label));
};
const loadShotTools = (): Promise<ShotTools> => shotTools ??= (async () => {
  process.env.MONOLITH_STUDIO_ROOT = BUILDER_ROOT;
  return await import('../frames/builder_step_shots.ts');
})();

async function start(): Promise<Runtime> {
  await loadShotTools();
  const sequences = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-render-'));
  const { loadApp, bind } = await import('../app_host.ts');
  const app = await loadApp();
  app.configureServerMode({ readonly: true });
  app.configureBuilderDataRoot(BUILDER_ROOT);
  app.appState.sequenceDir = sequences;
  const server = await bind('127.0.0.1', 0), address = server.address();
  if (!address || typeof address === 'string') throw new Error('render server has no localhost port');
  let browser: Browser;
  try { browser = await launchFrameBrowser(); }
  catch (error) {
    server.closeAllConnections();
    server.close();
    await app.close();
    throw error;
  }
  return { server, browser, session: null, base: `http://127.0.0.1:${address.port}/`, sequences, closeApp: () => app.close() };
}

export async function closeRender(): Promise<void> {
  await serial.catch(() => {});
  for (const directory of [...temporaryOutputs]) discardRenderOutput(directory);
  const pending = runtime;
  runtime = null;
  loadedSequence = '';
  const r = await pending?.catch(() => null);
  if (!r) return;
  await r.browser.close();
  r.server.closeAllConnections();
  await new Promise<void>(resolve => r.server.close(() => resolve()));
  await r.closeApp();
  fs.rmSync(r.sequences, { recursive: true, force: true });
}

export function renderJoin(project: Project, id: string, built: Compiled, cover = false, options: { only?: readonly Sample[] | 'all'; tint?: boolean } = {}): Promise<Json> {
  return enqueue(async () => {
    const before = new Set(temporaryOutputs);
    try { return await capture(project, id, cover ? coverBuild(built, id) : built, options); }
    catch (error) {
      for (const dir of [...temporaryOutputs]) if (!before.has(dir)) discardRenderOutput(dir);
      throw error;
    }
  });
}

export function coverBuild(built: Compiled, id: string): Compiled {
  const { guide, steps } = built.made, selected = steps.filter(step => step.join === id && guide.pages.some(page => page.id === step.key && page.tile)), tiles = new Set(selected.map(step => step.key));
  if (!selected.length) refuse('NO_RENDER_STEP', 'this join is not the selected chapter cover', { join: id });
  const pages = guide.pages.map((page, at) => {
    if (tiles.has(page.id)) { const { view: _view, focus: _focus, follows: _follows, ...rest } = page; return { ...rest, ...(page.cover ?? { ...(page.view ? { view: page.view } : {}), ...(page.focus === undefined ? {} : { focus: page.focus }) }), keyed: true as const }; }
    if (!page.follows || !tiles.has(guide.pages[at - 1]?.id ?? '')) return page;
    const { follows: _follows, ...rest } = page;
    return rest;
  });
  return { ...built, made: { ...built.made, steps: selected, guide: { ...guide, pages } } };
}

export const LOADED_SEQUENCE_JS = "(async()=>{const {GUIDE_STATE}=await import('./core/state-guide.js');const {jsonSourceHash}=await import('./core/data-transport.js');const guide=GUIDE_STATE.GUIDE;return {sourceHash:await jsonSourceHash(guide),staticFallback:GUIDE_STATE._guideStaticFallback===true,rev:guide?guide.rev:null};})()";

export function staleShots(expected: { sequenceSha256: string; graphRev: unknown }, loaded: { sourceHash?: unknown; staticFallback?: unknown; rev?: unknown } | null, where: { join: string; sample: string; step: string }): (Problem & Json) | null {
  if (loaded?.sourceHash === expected.sequenceSha256 && loaded.staticFallback !== true) return null;
  return {
    code: 'STALE_SHOTS', join: where.join, step: where.step, sample: where.sample,
    message: `the Builder page played ${loaded?.staticFallback === true ? 'the static fallback guide' : 'another guide'} (revision ${String(loaded?.rev ?? 'unknown')}), not the guide compiled at revision ${String(expected.graphRev)}: its shots were discarded`,
    measured: { sourceHash: loaded?.sourceHash ?? null, rev: loaded?.rev ?? null, staticFallback: loaded?.staticFallback === true }, expected: { sequenceSha256: expected.sequenceSha256, graphRev: expected.graphRev },
    verify: "GET /load-sequence?dataset=<dataset> on the look's server answers the published guide and the sourceHash of the compiled one, then look again"
  };
}

class StaleShots extends Refused {
  readonly finding: Problem & Json;
  constructor(finding: Problem & Json) {
    super([finding]);
    this.finding = finding;
  }
}
class ShotFailed extends Error {}

export interface LookProgress {
  phase: 'look';
  sample: string;
  done: number;
  total: number;
  folder: string;
  manifest: string;
  ms: { shots: number; frames: number }
}

export function lookJoins(project: Project, ids: readonly string[], built: Compiled, onProgress?: (p: LookProgress) => void, only?: readonly Sample[], shots = true, tint = true): Promise<Json> {
  return enqueue(async () => {
    const wanted = ids.map(id => ({ id, ...stepsToShoot(project, id, built), shots: new Map<string, Record<string, unknown>>(), dataSteps: [] as CameraVerdictStepInput[], expected: [] as CameraVerdictExpected[] }));
    const playing = [...project.checkSamples.values()].filter(s => wanted.some(w => w.samples.includes(s)));
    const samples = only ? playing.filter(s => only.some(o => o.family === s.family)) : playing;
    const findings: (Problem & Json)[] = wanted.flatMap(w => w.leftOut ? [{ ...w.leftOut, warning: true, message: `${w.leftOut.message}: the look leaves it out` }] : []);
    if (only && !samples.length && playing.length) findings.push({ code: 'NO_RENDER_SAMPLE', warning: true, message: `no step of ${ids.join(', ')} plays at ${[...new Set(only.map(s => familyLabel(s.family)))].join(', ')}`, alternatives: playing.map(s => `config: "${s.label}"`) });
    const joins = (): Json[] => wanted.map(w => w.samples.some(s => samples.includes(s))
      ? { id: w.id, steps: [...w.shots.values()], verdict: cameraVerdict(w.dataSteps, w.expected) }
      : { id: w.id, steps: [], notLooked: w.leftOut?.message ?? `plays at ${w.samples.map(s => s.label).join(', ')}` });
    if (!samples.length) return { dataset: project.dataset, graphRev: built.graph.rev, joins: joins(), findings };
    const root = renderRoot(), explicitRoot = Boolean(configuredRoot());
    fs.mkdirSync(root, { recursive: true });
    if (!explicitRoot) pruneRenderRoot(root, RENDER_TTL_MS, temporaryOutputs);
    const folder = fs.mkdtempSync(path.join(root, `look-${project.dataset}-`));
    const manifest = path.join(folder, 'look.json');
    try {
      const serverState = shots ? await served(project, built) : null;
      let stale = false;
      const answer = (done: number): Json => ({
        dataset: project.dataset, graphRev: built.graph.rev, folder, ...(shots ? shotModeFields(tint) : {}),
        note: shots ? (explicitRoot ? 'read the START and END shots (saved under STUDIO_RENDER_DIR)' : 'read the START and END shots (auto-pruned after 6 hours)') : 'camera verdicts only, no shots were asked',
        ...(only ? { scope: { samples: samples.map(s => s.label), notLooked: playing.filter(s => !samples.includes(s)).map(s => s.label) } } : {}),
        ...(done < samples.length ? { partial: { samples: samples.slice(0, done).map(s => s.label), of: samples.length } } : {}),
        joins: joins(), ...(findings.length ? { findings } : {})
      });
      for (const [n, sample] of samples.entries()) {
        const played = wanted.map(w => ({ w, steps: w.steps.filter(s => s.samples.includes(sample.label)) }));
        const t0 = performance.now();
        const shot = new Map<string, Json[] | string>();
        const refusedKeys = new Set<string>();
        if (shots && serverState) shooting: for (const { w, steps } of played) for (const step of steps) {
          const shown = displayedRow(built, step, sample.label);
          let frames = shot.get(shown.key);
          try {
            frames ??= await shoot(serverState.r, serverState.hash, project, shown.join, sample, shown, built, path.join(folder, shown.join, sample.code, shown.key), false, tint);
          }
          catch (error) {
            if (error instanceof StaleShots) {
              findings.push(error.finding);
              stale = true;
              break shooting;
            }
            if (!(error instanceof ShotFailed)) throw error;
            frames = error.message;
          }
          shot.set(shown.key, frames);
          if (typeof frames === 'string') {
            refusedKeys.add(step.key);
            findings.push({ code: 'NO_RENDER_STEP', warning: true, join: w.id, step: step.key, sample: sample.label, message: `the Builder did not show this step, so the look leaves it out: ${frames}` });
            continue;
          }
          for (const f of frames) {
            const key = `${String(f['sample'])}|${step.key}`;
            const row: Record<string, unknown> = w.shots.get(key) ?? { sample: f['sample'], step: step.key, ...(shown === step ? {} : { foldedInto: shown.key }), title: f['title'], callout: f['callout'], errors: f['errors'] };
            row[String(f['moment'])] = f['png'];
            w.shots.set(key, row);
          }
        }
        if (stale) {
          const out = answer(n);
          fs.writeFileSync(manifest, JSON.stringify(out, null, 1) + '\n');
          return out;
        }
        const t1 = performance.now();
        const activeIds = played.filter(p => p.steps.length > 0).map(p => p.w.id);
        for (const { w, steps } of played) for (const step of steps) if (!refusedKeys.has(step.key)) w.expected.push({ key: step.key, join: w.id, configs: [sample.code] });
        if (activeIds.length) {
          const dataSteps = ((await cameraData(built, activeIds, [sample], { playedOnly: true }))['steps'] ?? []) as CameraVerdictStepInput[];
          for (const { w } of played) for (const ds of dataSteps) if (ds.join === w.id) w.dataSteps.push(ds);
        }
        fs.writeFileSync(manifest, JSON.stringify(answer(n + 1), null, 1) + '\n');
        onProgress?.({ phase: 'look', sample: sample.label, done: n + 1, total: samples.length, folder, manifest, ms: { shots: Math.round(t1 - t0), frames: Math.round(performance.now() - t1) } });
      }
      return answer(samples.length);
    } catch (error) {
      if (!fs.existsSync(manifest)) fs.rmSync(folder, { recursive: true, force: true });
      else if (error instanceof Error) error.message += ` (shots so far: ${manifest})`;
      throw error;
    }
  });
}

function stepsToShoot(project: Project, id: string, built: Compiled): { steps: ReaderStep[]; samples: Sample[]; leftOut?: Problem } {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) refuse('UNKNOWN_JOIN', `invalid join id ${id}`);
  const steps = built.made.steps.filter(s => s.join === id);
  if (!steps.length) return { steps, samples: [], leftOut: { code: 'NO_RENDER_STEP', join: id, message: 'this join produces no reader step' } };
  const samples = renderSamples(project, steps);
  return { steps, samples, ...(samples.length ? {} : { leftOut: { code: 'NO_RENDER_SAMPLE', join: id, message: 'no family reference sample plays this join' } }) };
}

const pageAt = ({ made: { guide } }: Compiled, key: string): number => guide.pages.findIndex(page => page.id === key);
function chainOf(built: Compiled, key: string): Guide['pages'] {
  const { pages } = built.made.guide, at = pageAt(built, key);
  let first = at, last = at;
  while (first > 0 && pages[first]?.follows && pages[first - 1]?.stage === pages[at]?.stage) first--;
  while (pages[last + 1]?.follows && pages[last + 1]?.stage === pages[at]?.stage) last++;
  return at < 0 ? [] : pages.slice(first, last + 1);
}
function displayedRow(built: Compiled, step: ReaderStep, sample: string): ReaderStep {
  const heads = new Map(built.made.steps.map(s => [s.key, s]));
  return chainOf(built, step.key).map(page => heads.get(page.id)).find(head => head?.samples.includes(sample)) ?? step;
}
function moversOf(built: Compiled, key: string, sample: string): string[] {
  const { guide, builds } = built.made, plays = new Set(builds.find(build => build.sample === sample)?.pages.map(at => guide.pages[at]?.id));
  return chainOf(built, key).filter(page => plays.has(page.id)).flatMap(page => readList(guide.lists[page.moving] ?? []).map(at => { const part = guide.parts[at]; return typeof part === 'string' ? part : part?.[0] ?? ''; }));
}

async function served(project: Project, built: Compiled): Promise<{ r: Runtime; hash: string }> {
  await loadShotTools();
  const r = await (runtime ??= start().catch((error: unknown) => {
    runtime = null;
    throw error;
  }));
  const sequence = JSON.stringify(built.made.guide), hash = sha256(sequence);
  if (loadedSequence !== hash) {
    fs.writeFileSync(path.join(r.sequences, `${project.dataset}.json`), sequence);
    loadedSequence = hash;
  }
  return { r, hash };
}

async function shoot(r: Runtime, hash: string, project: Project, join: string, sample: Sample, step: ReaderStep, built: Compiled, out: string, motion: boolean, tint = true): Promise<Json[]> {
  const [shots, { stageSlug }] = await Promise.all([loadShotTools(), import('../../core/builder-route.js')]);
  const shown = displayedRow(built, step, sample.label);
  const job = {
    base: r.base, project: project.dataset, code: sample.code, stage: stageSlug(built.made.guide.stages.find(stage => stage.id === shown.stage)?.label ?? ''), steps: [1], stageId: shown.stage, stepKeys: [shown.key], out,
    ...RENDER_SIZE, settle: 0, timeout: 45, end: true, motion, frameOnly: true, tint, roleTint: tint ? roleTint(project, moversOf(built, shown.key, sample.label)) : null, thumbnails: false, quiet: true, reuseStage: true
  };
  if (!r.session) {
    const { cdp, socket } = await openFramePage(r.browser, RENDER_SIZE);
    r.session = { cdp, client: new shots.Cdp(socket), loaded: null, hash: '' };
  }
  const session = r.session;
  if (session.hash !== hash) session.loaded = null;
  let failed: Error | null = null;
  try { session.loaded = await shots.captureJob(session.client, job, session.loaded); }
  catch (error) {
    session.loaded = null;
    failed = new Error(`${errMsg(error)}\nHeadless runtime events: ${JSON.stringify(session.client.events.slice(-12))}`, { cause: error });
  }
  const loaded = await (session.client.eval(LOADED_SEQUENCE_JS, true) as Promise<Json | null>).catch((error: unknown) => {
    throw failed ?? error;
  });
  const stale = staleShots({ sequenceSha256: hash, graphRev: built.graph.rev }, loaded, { join, sample: sample.label, step: step.key });
  if (stale) {
    session.loaded = null;
    session.hash = '';
    fs.rmSync(out, { recursive: true, force: true });
    throw new StaleShots(stale);
  }
  if (failed) throw new ShotFailed(failed.message, { cause: failed.cause });
  session.hash = hash;
  const index = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8')) as { shots: ShotItem[] };
  const frames: Json[] = [];
  for (const shot of index.shots) {
    const base = { family: sample.family, sample: sample.label, code: sample.code, step: step.key, ...(shown === step ? {} : { foldedInto: shown.key }), title: shot.title };
    frames.push({ ...base, moment: 'start', png: path.join(out, shot.file), callout: shot.part, errors: shot.errors });
    for (const [n, mid] of (shot.motionFrames ?? []).entries()) frames.push({ ...base, moment: `middle-${n + 1}`, png: path.join(out, mid.file), callout: mid.part, index: mid.index, progress: mid.progress });
    frames.push({ ...base, moment: 'end', png: path.join(out, shot.endFile), callout: shot.part, errors: shot.errors });
  }
  return frames;
}

export function renderScope(id: string, playing: readonly Sample[], mode: 'render' | 'data' | 'frame', only?: readonly Sample[] | 'all'): { samples: Sample[]; notShot: Sample[] } {
  const picked = only === 'all' ? [...playing] : only ? playing.filter(s => only.some(o => o.family === s.family)) : mode === 'render' ? playing.slice(0, 1) : [...playing];
  if (!picked.length) refuse('NO_RENDER_SAMPLE', `no step of ${id} plays at ${[...new Set((only === 'all' ? [] : only ?? []).map(s => s.label))].join(', ')}`, { join: id, alternatives: playing.slice(0, 8).map(s => `config: "${s.label}"`) });
  return { samples: picked, notShot: playing.filter(s => !picked.includes(s)) };
}

async function capture(project: Project, id: string, built: Compiled, options: { directory?: string; motion?: boolean; only?: readonly Sample[] | 'all'; tint?: boolean } = {}): Promise<Json> {
  const shootable = stepsToShoot(project, id, built);
  if (shootable.leftOut) throw new Refused([shootable.leftOut]);
  const { samples, notShot } = renderScope(id, shootable.samples, 'render', options.only);
  const tint = options.tint !== false;
  const { r, hash } = await served(project, built);
  const directory = options.directory ?? renderDirectory(project.dataset, id);
  const frames: Json[] = [];
  for (const sample of samples) for (const step of shootable.steps.filter(s => s.samples.includes(sample.label))) {
    frames.push(...await shoot(r, hash, project, id, sample, step, built, path.join(directory, sample.code, step.key), options.motion ?? true, tint));
  }
  const result = {
    format: 'monolith-joins-render-v1', id, dataset: project.dataset, graphRev: built.graph.rev, sequenceSha256: hash, viewport: RENDER_SIZE, ...shotModeFields(tint),
    ...(notShot.length ? { scope: { samples: samples.map(s => s.label), notShot: notShot.map(s => s.label) } } : {}), frames, directory
  };
  const json = path.join(directory, 'render.json');
  for (const frame of frames) {
    frame['json'] = String(frame['png']).replace(/\.png$/, '.json');
    fs.writeFileSync(String(frame['json']), JSON.stringify(frame, null, 2) + '\n');
  }
  fs.writeFileSync(json, JSON.stringify(result, null, 2) + '\n');
  return { ...result, json };
}
