import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { Browser } from 'playwright';
import { address, identity as dataIdentity } from '../pipeline/builder_data_assets.ts';
import { identity as runtimeIdentity, prefix } from '../pipeline/builder_runtime_assets.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { launchFrameBrowser } from '../server/frames/browser.ts';
import { dedupErrors } from '../server/frames/builder_step_shots.ts';
import { BUNDLE_BROWSER_ARGS, inPage, probe, serveFolder } from './frames/bundle_page.ts';
import { playStage, readerBuild, readerConfigurations } from './frames/release-playback.ts';
import type { PlayedStep, ReaderConfiguration } from './frames/release-playback.ts';
import { compareCameras, DEG, MM, type Camera } from './played_cameras.ts';
import { bundlePath } from '../server/project_files.ts';

const FORMAT = 'builder-playback-v2';
export const SAMPLE_TIMES = [0, 0.25, 0.5, 0.75, 1];
const VIEWPORT = { width: 1600, height: 900 };
const NOISE = { position: 1e-4, rotation: 1e-5, duration: 1e-3, scale: 1e-4, opacity: 1e-4 };
const LINES = 12;

export interface PlayedConfiguration { format: string; dataset: string; code: string; errors: string[]; steps: PlayedStep[] }
export interface ProjectRecord {
  project: string; configurations: ReaderConfiguration[]; sample: string[];
  pairs: number; values: number;
  steps: number; distinctSteps: number;
}
export interface PlaybackIndex {
  format: string; sampleTimes: number[]; viewport: { width: number; height: number }; all: boolean;
  only: string | null;
  skipped: Record<string, string>; projects: Record<string, ProjectRecord>;
}

export function combinationsOf(options: Record<string, string>, strength: 1 | 2): string[] {
  const values = Object.entries(options).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([axis, value]) => `${axis}=${value}`);
  return strength === 1 ? values : [...values, ...values.flatMap((value, at) => values.slice(at + 1).map(other => `${value} & ${other}`))];
}

export function coverSample(configurations: readonly ReaderConfiguration[], strength: 1 | 2): { codes: string[]; combinations: number } {
  const needs = configurations.map(configuration => new Set(combinationsOf(configuration.options, strength)));
  const left = new Set(needs.flatMap(set => [...set])), combinations = left.size, chosen = new Set<number>();
  while (left.size) {
    let best = -1, gain = 0;
    needs.forEach((set, at) => {
      let n = 0;
      for (const need of set) if (left.has(need)) n++;
      if (n > gain) { best = at; gain = n; }
    });
    chosen.add(best);
    for (const need of needs[best] ?? []) left.delete(need);
  }
  return { codes: configurations.filter((_, at) => chosen.has(at)).map(configuration => configuration.code), combinations };
}

const hashOf = (...parts: (string | number)[]): string => parts.filter(part => part !== '').join('/');
const fileOf = (out: string, dataset: string, code: string): string => path.join(out, dataset, `${encodeURIComponent(code) || '_'}.json.gz`);

async function playConfiguration(browser: Browser, base: string, modules: string, dataset: string, project: string, code: string): Promise<PlayedConfiguration> {
  const spelled = code.toUpperCase();
  return inPage(browser, `${base}builder.html#${hashOf(project, spelled)}`, VIEWPORT, async c => {
    const build = await probe(c, readerBuild, modules);
    if (build.code.toUpperCase() !== spelled) throw new Error(`${dataset} ${code}: the reader opened ${build.code || 'no configuration'} instead`);
    const steps: PlayedStep[] = [];
    for (let stage = 1; ; stage++) {
      const played = await probe(c, playStage, modules, hashOf(project, spelled, stage, 1), SAMPLE_TIMES);
      if (!played) break;
      steps.push(...played);
    }
    const ids = steps.map(step => step.id);
    if (ids.join('\n') !== build.steps.join('\n')) throw new Error(`${dataset} ${code}: played ${ids.length} steps, the stages list ${build.steps.length}`);
    await c.drain(0);
    const errors = dedupErrors(c.takeErrors().map(text => text.replace(/ \([^()]*:\d+\)$/, '')));
    return { format: FORMAT, dataset, code, errors, steps };
  });
}

interface Registry { datasets?: Record<string, { project?: string; seq?: string }> }

async function record(bundle: string, out: string, { all = false, only = null as string | null } = {}): Promise<PlaybackIndex> {
  const root = fs.realpathSync(bundle), runtime = runtimeIdentity(root), modules = runtime ? prefix(runtime) : '';
  const index: PlaybackIndex = { format: FORMAT, sampleTimes: SAMPLE_TIMES, viewport: VIEWPORT, all, only, skipped: {}, projects: {} };
  const registryFile = path.join(root, modules, 'core', 'datasets.registry.json');
  const write = (): void => { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(index, null, 1) + '\n'); };
  if (!fs.existsSync(registryFile)) { console.log(`Nothing to play: ${bundle} has no dataset registry`); write(); return index; }
  const sealed = dataIdentity(root)?.files ?? {};
  const present = (logical: string): boolean => fs.existsSync(path.join(root, sealed[logical] ? address(logical, sealed[logical]) : logical));
  const datasets = Object.entries((JSON.parse(fs.readFileSync(registryFile, 'utf8')) as Registry).datasets ?? {}).filter(([id]) => !only || id === only);
  if (only && !datasets.length) throw new Error(`${only} is not in the bundle's registry`);
  const playable = datasets.filter(([id, row]) => {
    if (row.seq && present(bundlePath(id, row, 'sequence'))) return true;
    index.skipped[id] = 'no released sequence data';
    console.log(`Skipped ${id}: no released sequence data in the bundle`);
    return false;
  });
  if (!playable.length) { write(); return index; }
  const server = await serveFolder(root), browser = await launchFrameBrowser(BUNDLE_BROWSER_ARGS);
  try {
    for (const [dataset, row] of playable) {
      const project = row.project ?? dataset, started = Date.now();
      const configurations = await inPage(browser, `${server.base}builder.html#${hashOf(project, 'configure')}`, VIEWPORT, c => probe(c, readerConfigurations, server.base + modules, project));
      const released = configurations.filter(configuration => configuration.released);
      if (!released.length) { index.skipped[dataset] = 'no configuration whose guide ships'; console.log(`Skipped ${dataset}: no configuration whose guide ships`); continue; }
      const pairs = coverSample(released, 2), values = coverSample(released, 1).combinations;
      const sample = all ? released.map(configuration => configuration.code) : pairs.codes;
      console.log(`${dataset}: ${configurations.length} configurations, ${released.length} released. Playing ${all ? 'all of them' : `a pairwise sample of ${sample.length}`}: `
        + `all ${pairs.combinations - values} pairs of option values and all ${values} option values the released configurations hold`);
      fs.mkdirSync(path.join(out, dataset), { recursive: true });
      let steps = 0;
      const distinct = new Set<string>();
      for (const code of sample) {
        const at = Date.now(), played = await playConfiguration(browser, server.base, server.base + modules, dataset, project, code);
        fs.writeFileSync(fileOf(out, dataset, code), zlib.gzipSync(JSON.stringify(played)));
        steps += played.steps.length;
        for (const step of played.steps) distinct.add(step.id);
        console.log(`  ${code}: ${played.steps.length} steps${played.errors.length ? `, ${played.errors.length} page errors` : ''}, ${((Date.now() - at) / 1000).toFixed(1)} s`);
      }
      index.projects[dataset] = { project, configurations, sample, pairs: pairs.combinations - values, values, steps, distinctSteps: distinct.size };
      console.log(`${dataset}: ${plural(sample.length, 'configuration')}, ${plural(steps, 'played step')} of ${plural(distinct.size, 'distinct step')}, ${Math.round((Date.now() - started) / 1000)} s`);
    }
  } finally {
    await browser.close();
    server.close();
  }
  write();
  return index;
}

function readIndex(dir: string): PlaybackIndex {
  if (!fs.existsSync(path.join(dir, 'index.json'))) throw new Error(`${dir} holds no playback record (index.json, written when a record finishes)`);
  const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')) as PlaybackIndex;
  if (index.format !== FORMAT) throw new Error(`${dir} is not a ${FORMAT} record`);
  return { ...index, only: index.only ?? null };
}

function readConfiguration(dir: string, dataset: string, code: string): PlayedConfiguration {
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(fileOf(dir, dataset, code))).toString('utf8')) as PlayedConfiguration;
}

const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;
const listed = (keys: readonly string[]): string => `${keys.slice(0, 6).join(', ')}${keys.length > 6 ? `, and ${keys.length - 6} more` : ''}`;
const fixed = (value: number): string => value >= 10 ? value.toFixed(1) : value.toFixed(3);
const cameraTuple = (step: PlayedStep): Camera => (step.camera.projection === 'orthographic'
  ? [...step.camera.eye, ...step.camera.target, ...step.camera.up, 'orthographic']
  : [...step.camera.eye, ...step.camera.target, ...step.camera.up]) as Camera;

function poseChange(a: readonly number[][], b: readonly number[][]): { position: number; rotation: number } {
  let position = a.length === b.length ? 0 : Infinity, rotation = 0;
  a.forEach((m, at) => {
    const n = b[at];
    if (!n) return;
    position = Math.max(position, Math.hypot((m[12] ?? 0) - (n[12] ?? 0), (m[13] ?? 0) - (n[13] ?? 0), (m[14] ?? 0) - (n[14] ?? 0)));
    for (const k of [0, 1, 2, 4, 5, 6, 8, 9, 10]) rotation = Math.max(rotation, Math.abs((m[k] ?? 0) - (n[k] ?? 0)));
  });
  return { position, rotation };
}

function shapeChange(a: readonly number[][] | undefined, b: readonly number[][] | undefined): number {
  if (!a || !b || a.length !== b.length || a.some((buffer, at) => buffer.length !== b[at]?.length)) return Infinity;
  return Math.max(0, ...a.flatMap((buffer, at) => buffer.map((value, k) => Math.abs(value - (b[at]?.[k] ?? 0)))));
}

export function configurationDifferences(was: PlayedConfiguration, is: PlayedConfiguration): string[] {
  const lines: string[] = [];
  if (was.errors.join('\n') !== is.errors.join('\n')) lines.push(`page errors ${JSON.stringify(was.errors)} -> ${JSON.stringify(is.errors)}`);
  else if (is.errors.length) lines.push(`page errors present in after: ${JSON.stringify(is.errors)}`);
  const idsA = was.steps.map(step => step.id), idsB = is.steps.map(step => step.id);
  if (idsA.join('\n') !== idsB.join('\n')) {
    const gone = idsA.filter(id => !idsB.includes(id)), came = idsB.filter(id => !idsA.includes(id));
    lines.push(`plays ${idsA.length} -> ${idsB.length} steps${gone.length ? `, without ${listed(gone)}` : ''}${came.length ? `, with ${listed(came)}` : ''}${!gone.length && !came.length ? ', in another order' : ''}`);
  }
  const cameras = compareCameras({ [was.code]: was.steps.map(step => [step.id, cameraTuple(step)]) }, { [is.code]: is.steps.map(step => [step.id, cameraTuple(step)]) });
  const moves = new Map(cameras.moves.map(move => [move.key, move]));
  const after = new Map(is.steps.map(step => [step.id, step]));
  for (const a of was.steps) {
    const b = after.get(a.id), move = moves.get(a.id);
    if (!b) continue;
    if (move && (move.eye > MM || move.target > MM || move.up > DEG)) lines.push(`${a.id} camera moves: eye ${fixed(move.eye)} mm, target ${fixed(move.target)} mm, up ${move.up.toFixed(3)} deg`);
    for (const field of ['title', 'shown', 'stage'] as const) if (a[field] !== b[field]) lines.push(`${a.id} ${field} ${JSON.stringify(a[field])} -> ${JSON.stringify(b[field])}`);
    const stopped = a.moving.filter(key => !b.moving.includes(key)), started = b.moving.filter(key => !a.moving.includes(key));
    if (stopped.length || started.length) lines.push(`${a.id} moves${stopped.length ? ` no longer ${listed(stopped)}` : ''}${started.length ? ` now ${listed(started)}` : ''}`);
    if (Math.abs(a.durationMs - b.durationMs) > NOISE.duration) lines.push(`${a.id} lasts ${a.durationMs} -> ${b.durationMs} ms`);
    if (a.camera.projection !== b.camera.projection || Math.abs(a.camera.scale - b.camera.scale) > NOISE.scale) {
      lines.push(`${a.id} camera ${a.camera.projection} ${a.camera.scale} -> ${b.camera.projection} ${b.camera.scale}`);
    }
    if (a.samples.length !== b.samples.length) { lines.push(`${a.id} sampled ${a.samples.length} -> ${b.samples.length} times`); continue; }
    a.samples.forEach((then, at) => {
      const now = b.samples[at] ?? { poses: {}, shapes: {}, faded: {} }, time = SAMPLE_TIMES[at] ?? at;
      const keysA = Object.keys(then.poses), hidden = keysA.filter(key => !(key in now.poses)), shown = Object.keys(now.poses).filter(key => !(key in then.poses));
      if (hidden.length || shown.length) lines.push(`${a.id} at ${time}:${hidden.length ? ` no longer shows ${listed(hidden)}` : ''}${shown.length ? ` now shows ${listed(shown)}` : ''}`);
      const moved = keysA.flatMap(key => {
        const other = now.poses[key];
        if (!other) return [];
        const change = poseChange(then.poses[key] ?? [], other);
        return change.position > NOISE.position || change.rotation > NOISE.rotation ? [{ key, ...change }] : [];
      }).sort((x, y) => y.position - x.position || y.rotation - x.rotation);
      const worst = moved[0];
      if (worst) lines.push(`${a.id} at ${time}: ${moved.length} part${moved.length > 1 ? 's' : ''} posed differently, most ${worst.key} (${fixed(worst.position)} mm, rotation ${worst.rotation.toExponential(1)})`);
      const redrawn = [...new Set([...Object.keys(then.shapes), ...Object.keys(now.shapes)])]
        .map(key => ({ key, change: shapeChange(then.shapes[key], now.shapes[key]) })).filter(({ change }) => change > NOISE.position).sort((x, y) => y.change - x.change);
      const most = redrawn[0];
      if (most) lines.push(`${a.id} at ${time}: ${redrawn.length} part${redrawn.length > 1 ? 's' : ''} drawn differently, most ${most.key} (${Number.isFinite(most.change) ? `${fixed(most.change)} mm` : 'other buffers'})`);
      const faded = [...new Set([...Object.keys(then.faded), ...Object.keys(now.faded)])].filter(key => Math.abs((then.faded[key] ?? 1) - (now.faded[key] ?? 1)) > NOISE.opacity);
      if (faded.length) lines.push(`${a.id} at ${time}: ${faded.length} part${faded.length > 1 ? 's' : ''} faded differently, such as ${faded[0]} (${then.faded[faded[0] ?? ''] ?? 1} -> ${now.faded[faded[0] ?? ''] ?? 1})`);
    });
  }
  return lines;
}

export function compare(before: string, after: string, print: (line: string) => void = console.log): boolean {
  const a = readIndex(before), b = readIndex(after);
  let failed = false, configurations = 0, steps = 0;
  const fail = (line: string): void => { print(line); failed = true; };
  if (a.sampleTimes.join() !== b.sampleTimes.join()) { fail(`The records sample other times (${a.sampleTimes.join(', ')} and ${b.sampleTimes.join(', ')})`); return true; }
  const viewportOf = (index: PlaybackIndex): string | null => index.viewport && typeof index.viewport.width === 'number' && typeof index.viewport.height === 'number' ? `${index.viewport.width}x${index.viewport.height}` : null;
  const viewA = viewportOf(a), viewB = viewportOf(b);
  if (viewA !== null && viewB !== null && viewA !== viewB) { fail(`The records use different viewports (${viewA} and ${viewB})`); return true; }
  const inBoth = (dataset: string): boolean => [a.only, b.only].every(only => only === null || only === dataset);
  for (const dataset of [...new Set([...Object.keys(a.skipped), ...Object.keys(b.skipped)])]) {
    if (inBoth(dataset) && a.skipped[dataset] !== b.skipped[dataset]) fail(`${dataset} skipped: ${a.skipped[dataset] ?? 'no'} -> ${b.skipped[dataset] ?? 'no'}`);
  }
  for (const dataset of [...new Set([...Object.keys(a.projects), ...Object.keys(b.projects)])]) {
    const was = a.projects[dataset], is = b.projects[dataset];
    if (!was || !is) {
      const narrowed = (was ? b : a).only;
      if (narrowed !== null && narrowed !== dataset) print(`${dataset}: not compared, the ${was ? 'later' : 'earlier'} record holds ${narrowed} only`);
      else if (!a.skipped[dataset] && !b.skipped[dataset]) fail(`${dataset} is recorded ${was ? 'before' : 'after'} only`);
      continue;
    }
    const rows = (project: ProjectRecord): Map<string, string> => new Map(project.configurations.map(row => [row.code, JSON.stringify([row.options, row.released])]));
    const rowsA = rows(was), rowsB = rows(is);
    for (const code of new Set([...rowsA.keys(), ...rowsB.keys()])) {
      if (rowsA.get(code) !== rowsB.get(code)) fail(`${dataset} configuration ${code || '(none)'}: ${rowsA.get(code) ?? 'absent'} -> ${rowsB.get(code) ?? 'absent'}`);
    }
    const shared = was.sample.filter(code => is.sample.includes(code)), one = [...was.sample, ...is.sample].filter(code => !shared.includes(code));
    if (one.length) print(`${dataset}: ${plural(one.length, 'configuration')} sampled by one record only, not compared (${listed(one)})`);
    for (const code of shared) {
      const earlier = readConfiguration(before, dataset, code), lines = configurationDifferences(earlier, readConfiguration(after, dataset, code));
      configurations++;
      steps += earlier.steps.length;
      if (!lines.length) continue;
      fail(`${dataset} ${code}: ${plural(lines.length, 'difference')}`);
      for (const line of lines.slice(0, LINES)) print(`  ${line}`);
      if (lines.length > LINES) print(`  and ${lines.length - LINES} more`);
    }
  }
  if (!configurations) {
    if (!failed) fail('Nothing compared: no configuration is played in both records');
    else print('Nothing compared: no configuration is played in both records');
  } else {
    print(`${plural(configurations, 'configuration')} and ${plural(steps, 'played step')} compared. Playback ${failed ? 'DIFFERS' : 'identical'}`);
  }
  return failed;
}

export async function main(argv: string[]): Promise<number> {
  const parser = new CliParser('compare-playback.ts', 'Record what a packaged Builder bundle plays, per configuration, and compare two records.');
  parser.positional('command', { choices: ['record', 'compare'] });
  parser.positional('first', { help: 'record: the bundle folder. compare: the earlier record folder' });
  parser.positional('second', { help: 'record: the record folder to write. compare: the later record folder' });
  parser.option('--all', { action: 'store_true', help: 'record: every released configuration, not the pairwise sample' });
  parser.option('--only', { help: 'record: one dataset' });
  const args = parser.parse(argv);
  if (args.command === 'compare') return compare(String(args.first), String(args.second)) ? 1 : 0;
  const started = Date.now();
  await record(String(args.first), String(args.second), { all: Boolean(args.all), only: args.only as string | null });
  console.log(`Recorded in ${Math.round((Date.now() - started) / 1000)} s`);
  return 0;
}

runCli(import.meta.url, main);
