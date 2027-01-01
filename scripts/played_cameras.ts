import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { at as itemAt, must } from '../server/checked.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { ROOT, atBase, projectFoldersAt, run, sha256 } from './pinned_guides.ts';
export { ROOT };
import type { CameraProjection, CameraRig, CameraStop, MeshPlacements, StageCover } from '../server/frames/camera_path.ts'
import { upOf } from '../server/frames/camera_frame.ts';
export { upOf };
import { PROJECTS_ENV, projectCheckFile, projectFile, projectFileRel, projectFolders } from '../server/project_files.ts';
import { PLUGINS_ENV, pluginsRoots, takePluginsOption } from '../server/plugins.ts';
import { readGuide } from '../server/guide_file.ts';
import { profileProjectFolders, withSiteProfileEnv } from './site_profile_env.ts';
import { TRUNK_REF, gitText, withProjects } from './script_utils.ts';

const FORMAT = 'monolith-played-cameras-v1';
const POSITION = 1e3;
const DIRECTION = 1e6;
export const MM = 0.01;
export const DEG = 0.01;
export const ALL_UP_TO = 50;
const BUILDS_EACH = 8
const PAGES_EACH = 512

export type Camera =
  | [number, number, number, number, number, number, number, number, number]
  | [number, number, number, number, number, number, number, number, number, CameraProjection];
// Older pins carry only a pose. New tile entries also pin the page shown in that pose.
type Entry<T> = [key: string, value: T, coverPage?: string]
export type Played = Record<string, Entry<Camera>[]>
export interface Pin {
  format: string;
  dataset: string;
  sequence: string;
  sequenceSha256: string;
  recordedAt: string;
  configurations: number;
  declared: Record<string, string>;
  cameras: Record<string, Camera[]>;
  codes: Record<string, Entry<number>[]>
}

const round = (value: number, scale: number): number => {
  const r = Math.round(value * scale) / scale;
  return r === 0 ? 0 : r;
};

export function cameraOf(stop: Pick<CameraStop, 'eye' | 'target' | 'world'> & { projection?: CameraStop['projection'] }): Camera {
  const tuple = [...stop.eye.map(v => round(v, POSITION)), ...stop.target.map(v => round(v, POSITION)), ...upOf(stop.world).map(v => round(v, DIRECTION))];
  return (stop.projection === 'orthographic' ? [...tuple, 'orthographic'] : tuple) as Camera;
}

export function greedyCover<T>(items: readonly T[], needsOf: (item: T) => Iterable<string>): { selected: T[]; total: number } {
  // Index each requirement once. A choice only changes the scores of builds that share it.
  const owners = new Map<string, number[]>()
  const needs = items.map((item, index) => Array.from(new Set(needsOf(item)), key => {
    let row = owners.get(key)
    if (!row) owners.set(key, row = [])
    row.push(index)
    return row
  }))
  const total = owners.size
  const gains = needs.map(rows => rows.length)
  const chosen = new Set<number>()
  let remaining = total
  while (remaining) {
    const best = gains.reduce((winner, gain, index) => gain > itemAt(gains, winner) ? index : winner, 0)
    chosen.add(best)
    for (const row of itemAt(needs, best)) {
      if (!row.length) continue
      for (const index of row) gains[index] = itemAt(gains, index) - 1
      row.length = 0
      remaining--
    }
  }
  return { selected: items.filter((_, at) => chosen.has(at)), total }
}

export const coverOf = (codes: readonly string[], plays: (code: string) => string[], tiles?: (code: string) => Pick<StageCover, 'stage' | 'key'>[]): string[] =>
  codes.length <= ALL_UP_TO ? [...codes] : greedyCover(codes, code => {
    const parts = code.split('-')
    const keys = plays(code)
    const needs = keys.flatMap(key => [key, ...parts.map((part, at) => `${key}\n${at}\n${part}`)])
    // Two individually covered pages can still be neighbours in only one build.
    if (tiles) {
      keys.slice(1).forEach((key, at) => needs.push(JSON.stringify(['next', keys[at], key])))
      for (const { stage, key } of tiles(code)) needs.push(JSON.stringify(['cover', stage, key]))
    }
    return needs
  }).selected

export const releasedDatasets = (root = ROOT, site?: string | null): string[] =>
  withProjects(projectFoldersAt(site), () => projectFolders().map(({ id }) => id).filter(id => fs.existsSync(projectFile(root, id, 'sequence'))));

async function withRig<T>(root: string, dataset: string, work: (load: () => Promise<CameraRig>, sequenceSha256: string, pages: number) => Promise<T>): Promise<T> {
  return withProjects(projectFoldersAt(), async () => {
    const file = projectFile(root, dataset, 'sequence'), bytes = fs.readFileSync(file)
    const guide = readGuide(bytes.toString('utf8'), file)
    let rig: CameraRig | undefined
    const load = async () => {
      if (!rig) {
        const { cameraRig } = await import('../server/frames/camera_path.ts')
        rig = await cameraRig(root, dataset, guide)
      }
      return rig
    }
    try {
      return await work(load, sha256(bytes), guide.pages.length)
    } finally { rig?.close() }
  })
}

const coverIn = (rig: CameraRig, codes: readonly string[], tiles = false): string[] => {
  const steps = rig.steps()
  return coverOf(codes, code => steps.flatMap((s, at) => rig.admits(code, at) ? [s.key] : []), tiles ? code => rig.covers(code) : undefined)
}
interface Side { total: number; sequenceSha256: string; played: Played }
export const inTurns = (codes: readonly string[], processes: number, pages = PAGES_EACH): string[][] => {
  // Loading another copy of the model costs more than replaying a short guide.
  const count = Math.max(1, Math.min(processes, Math.ceil(codes.length / BUILDS_EACH), Math.ceil(codes.length * pages / PAGES_EACH)))
  return Array.from({ length: count }, (_, i) => codes.slice(Math.floor(i * codes.length / count), Math.floor((i + 1) * codes.length / count)))
}

export function playBuild(rig: Pick<CameraRig, 'path' | 'covers'>, code: string): Played[string] {
  const stops: Played[string] = rig.path(code).map(stop => [stop.key, cameraOf(stop)])
  for (const { stage, key, stop } of rig.covers(code)) {
    const view = stop()
    if (!view || !Number.isFinite(view.distance) || view.distance <= 0) throw new Error(`${code}: cover ${stage} has no camera at ${key}`)
    stops.push([`cover ${stage}`, cameraOf(view), key])
  }
  return stops
}

async function playBeside(root: string, dataset: string, codes: readonly string[], scratch: string, name: string): Promise<Side> {
  const list = path.join(scratch, `${name}-codes.json`), out = path.join(scratch, `${name}.json`)
  fs.writeFileSync(list, JSON.stringify(codes))
  await promisify(execFile)(process.execPath, [...process.execArgv, import.meta.filename, 'play', '--root', root, '--dataset', dataset, '--codes', list, '--out', out, '--alone'], { maxBuffer: 1 << 28 })
  return JSON.parse(fs.readFileSync(out, 'utf8')) as Side
}

const play = (root: string, dataset: string, wanted: string[] | null, alone = false): Promise<Side> => withRig(root, dataset, async (load, sequenceSha256, pages) => {
  const select = async () => {
    const rig = await load()
    return coverIn(rig, rig.codes(), true)
  }
  const all = wanted ?? await select()
  const [own = [], ...others] = inTurns(all, alone ? 1 : Math.min(4, Math.ceil(os.availableParallelism() / 4)), pages)
  const local = async (): Promise<Side> => {
    const rig = await load(), codes = new Set(rig.codes()), played: Played = {}
    for (const code of own) played[code] = codes.has(code) ? playBuild(rig, code) : []
    return { total: codes.size, sequenceSha256, played }
  }
  if (!others.length) return local()
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'played-beside-'))
  try {
    // With pinned codes every process can load its model at the same time.
    // Wait for all writers before removing the directory, even if one fails.
    const jobs = others.map((group, i) => playBeside(root, dataset, group, scratch, String(i)))
    const results = await Promise.allSettled([local(), ...jobs])
    const played: Played = {}
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason
      if (result.value.sequenceSha256 !== sequenceSha256) throw new Error(`${dataset}: guide changed during camera replay`)
      Object.assign(played, result.value.played)
    }
    return { total: (await load()).builds.size, sequenceSha256, played }
  } finally { fs.rmSync(scratch, { recursive: true, force: true }) }
})

export type Pose = [number, number, number, number, number, number, number, number, number];
export interface PageDetail { camera: Camera | null; moves: Record<string, Pose[]>; adds: string[]; drops: string[] }
export interface Page { stage: string; title: string; key: string; detail: PageDetail | null }
export interface PlayedPages { sequenceSha256: string; filmed: string[]; pages: Page[]; builds: Record<string, number[]>; names: Record<string, string> }
const PAGE_TIMES = [0, 0.5, 1];

const playPages = (root: string, dataset: string, prefixes: readonly string[], wanted: string[] | null): Promise<PlayedPages> => withRig(root, dataset, async (load, sequenceSha256) => {
  const rig = await load()
  const codes = rig.codes().filter(code => prefixes.some(p => code.startsWith(p))), steps = rig.steps();
  const filmed = new Set([...(wanted ?? []).filter(code => codes.includes(code)), ...coverIn(rig, codes)]);
  const pages: Page[] = [], places = new Map<string, number>(), builds: Record<string, number[]> = {}, names: Record<string, string> = {};
  const sampled = new Map<string, Record<string, Pose[]>>();
  const movesOf = (code: string, index: number): Record<string, Pose[]> => {
    const motion = rig.motionKey(code, index), id = motion === null ? null : `${index}|${motion}`;
    const known = id === null ? undefined : sampled.get(id);
    if (known) return known;
    const keys = rig.moving(code, index), poses: Record<string, Pose[]> = {};
    for (const at of PAGE_TIMES) for (const [key, placed] of rig.placements(code, index, at, keys)) (poses[key] ??= []).push(poseOf(placed));
    const moves = Object.fromEntries(Object.entries(poses).filter(([, p]) => p.some(pose => JSON.stringify(pose) !== JSON.stringify(p[0]))));
    if (id !== null) sampled.set(id, moves);
    return moves;
  };
  for (const code of codes) {
    const admitted = steps.flatMap((_, at) => rig.admits(code, at) ? [at] : []);
    const cameras = new Map(filmed.has(code) ? rig.path(code).map(stop => [stop.index, cameraOf(stop)]) : []);
    let before: { stage: string; parts: Set<string> } | null = null;
    const detailOf = (at: number, stage: string): PageDetail => {
      const parts = new Set(rig.scene(code, at).finish), change = partsChange(before, stage, parts);
      before = { stage, parts };
      const detail = { camera: cameras.get(at) ?? null, moves: movesOf(code, at), ...change };
      for (const key of [...Object.keys(detail.moves), ...detail.adds, ...detail.drops]) names[key] ??= rig.name(key);
      return detail;
    };
    builds[code] = admitted.map(at => {
      const { key, title, stage, follows } = itemAt(steps, at);
      const page: Page = { stage, title: follows ? '' : title.trim(), key, detail: filmed.has(code) ? detailOf(at, stage) : null };
      const text = JSON.stringify(page);
      let place = places.get(text);
      if (place === undefined) places.set(text, place = pages.push(page) - 1);
      return place;
    });
  }
  return { sequenceSha256, filmed: [...filmed], pages, builds, names };
});

export function partsChange(before: { stage: string; parts: ReadonlySet<string> } | null, stage: string, parts: ReadonlySet<string>): Pick<PageDetail, 'adds' | 'drops'> {
  const was: ReadonlySet<string> = before?.stage === stage ? before.parts : new Set();
  return { adds: [...parts].filter(k => !was.has(k)), drops: [...was].filter(k => !parts.has(k)) };
}

function poseOf(placed: MeshPlacements): Pose {
  const m = placed.meshes[0]?.matrix, [low, high] = placed.box;
  return m ? [...[12, 13, 14].map(i => round(itemAt(m, i), 100)), ...[0, 1, 2, 4, 5, 6].map(i => round(itemAt(m, i), 1e4))] as Pose
    : [round((low[0] + high[0]) / 2, 100), round((low[1] + high[1]) / 2, 100), round((low[2] + high[2]) / 2, 100), 1, 0, 0, 0, 1, 0];
}

function runPlayer(root: string, dataset: string, codes: string[] | null, scratch: string, folders: readonly string[], builds: readonly string[] = []): unknown {
  const out = path.join(scratch, `${dataset}-${sha256(root).slice(0, 8)}-${Date.now()}.json`);
  const list = path.join(scratch, `${dataset}-codes.json`);
  if (codes) fs.writeFileSync(list, JSON.stringify(codes));
  const command = [process.execPath, '--max-old-space-size=6144', path.join(root, 'scripts', 'played_cameras.ts'), 'play', '--root', root, '--dataset', dataset, '--out', out, ...(codes ? ['--codes', list] : []), ...builds.flatMap(b => ['--builds', b])];
  const env = { ...process.env };
  if (folders.length) env[PROJECTS_ENV] = folders.join(path.delimiter); else delete env[PROJECTS_ENV];
  const plugins = pluginsRoots();
  if (plugins.length) env[PLUGINS_ENV] = plugins.join(path.delimiter);
  run(process.platform === 'win32' ? command : ['nice', '-n', '10', ...command], { cwd: root, env });
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}

const playIn = (root: string, dataset: string, codes: string[] | null, scratch: string, folders: readonly string[]): Side => runPlayer(root, dataset, codes, scratch, folders) as Side;

export function playedPages(dataset: string, folders: readonly string[], builds: readonly string[], codes: string[] | null): PlayedPages {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'played-pages-'));
  try { return runPlayer(ROOT, dataset, codes, scratch, folders, builds) as PlayedPages; } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

export function pinOf(dataset: string, sequence: string, recordedAt: string, side: Side, declared: Record<string, string> = {}): Pin {
  const cameras: Record<string, Camera[]> = {};
  const codes: Record<string, Entry<number>[]> = {}
  for (const [code, stops] of Object.entries(side.played)) {
    codes[code] = stops.map(([key, camera, ...source]) => {
      const known = cameras[key] ??= [], text = JSON.stringify(camera);
      let at = known.findIndex(c => JSON.stringify(c) === text);
      if (at < 0) at = known.push(camera) - 1;
      return [key, at, ...source]
    });
  }
  return { format: FORMAT, dataset, sequence, sequenceSha256: side.sequenceSha256, recordedAt, configurations: side.total, declared, cameras, codes };
}

export const playedOf = (pin: Pin): Played =>
  Object.fromEntries(Object.entries(pin.codes).map(([code, stops]) => [code, stops.map(([key, at, ...source]): Entry<Camera> => [key, itemAt(must(pin.cameras[key], `the cameras of ${key}`), at), ...source])]))

export function pinText(pin: Pin): string {
  const block = (entries: [string, unknown][]): string => `{\n${entries.map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n')}\n }`;
  const head = Object.entries(pin).filter(([k]) => k !== 'cameras' && k !== 'codes').map(([k, v]) => ` ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
  return `{\n${head.join(',\n')},\n "cameras": ${block(Object.entries(pin.cameras))},\n "codes": ${block(Object.entries(pin.codes))}\n}\n`;
}

export function readPin(file: string): Pin | null {
  if (!fs.existsSync(file)) return null;
  const pin = JSON.parse(fs.readFileSync(file, 'utf8')) as Pin;
  if (pin.format !== FORMAT) throw new Error(`${file} is not a ${FORMAT} file`);
  return pin;
}

export interface Move {
  code: string;
  key: string;
  eye: number;
  target: number;
  up: number;
  projection?: [CameraProjection, CameraProjection]
}
export interface Difference { moves: Move[]; otherSteps: string[] }

const projectionOf = (camera: Camera): CameraProjection => camera[9] === 'orthographic' ? 'orthographic' : 'perspective';
const dist = (a: Camera, b: Camera, i: 0 | 3): number => i === 0 ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : Math.hypot(a[3] - b[3], a[4] - b[4], a[5] - b[5]);
export const upTurn = (a: Camera, b: Camera): number =>
  Math.atan2(Math.hypot(a[7] * b[8] - a[8] * b[7], a[8] * b[6] - a[6] * b[8], a[6] * b[7] - a[7] * b[6]), a[6] * b[6] + a[7] * b[7] + a[8] * b[8]) * 180 / Math.PI;

export function compareCameras(was: Played, is: Played): Difference {
  const moves: Move[] = [], otherSteps: string[] = [];
  for (const code of new Set([...Object.keys(was), ...Object.keys(is)])) {
    const a = was[code] ?? [];
    const b = is[code] ?? [];
    const keysA = a.map(([k]) => k);
    const keysB = b.map(([k]) => k);
    if (keysA.join('\n') !== keysB.join('\n')) {
      const gone = keysA.filter(k => !keysB.includes(k));
      const came = keysB.filter(k => !keysA.includes(k));
      otherSteps.push(`${code}: plays ${keysA.length} -> ${keysB.length} steps${!b.length ? ' (not a configuration any more)' : ''}${gone.length ? `, -[${gone.slice(0, 6).join(', ')}${gone.length > 6 ? ', ...' : ''}]` : ''}${came.length ? `, +[${came.slice(0, 6).join(', ')}${came.length > 6 ? ', ...' : ''}]` : ''}${!gone.length && !came.length ? ', in another order' : ''}`);
    }
    const after = new Map(b.map(entry => [entry[0], entry]))
    for (const [key, camera, source] of a) {
      const current = after.get(key)
      if (!current) continue
      const [, now, page] = current
      if (source !== undefined && source !== page) otherSteps.push(`${code}: ${key} shows ${source} -> ${page ?? 'no page'}`)
      const wasProj = projectionOf(camera);
      const isProj = projectionOf(now);
      const projChanged = wasProj !== isProj;
      const move: Move = { code, key, eye: dist(camera, now, 0), target: dist(camera, now, 3), up: upTurn(camera, now), ...(projChanged ? { projection: [wasProj, isProj] as [CameraProjection, CameraProjection] } : {}) };
      if (move.eye > MM || move.target > MM || move.up > DEG || projChanged) moves.push(move);
    }
  }
  return { moves, otherSteps };
}

const mm = (v: number): string => v >= 10 ? v.toFixed(0) : v >= 0.1 ? v.toFixed(1) : v.toFixed(3);
export function differenceLines(dataset: string, difference: Difference, declared: Record<string, string>, all = false): { lines: string[]; failed: boolean } {
  const lines = difference.otherSteps.map(line => `${dataset} ${line}`);
  const byKey = new Map<string, Move[]>();
  for (const m of difference.moves) {
    let list = byKey.get(m.key);
    if (!list) byKey.set(m.key, list = []);
    list.push(m);
  }
  let failed = difference.otherSteps.length > 0;
  const size = (m: Move): number => Math.max(m.eye, m.target);
  for (const [key, moves] of [...byKey].sort(([, a], [, b]) => Math.max(...b.map(size)) - Math.max(...a.map(size)))) {
    const why = declared[key], mark = why !== undefined ? `declared (${why})` : 'MOVES';
    failed ||= why === undefined;
    for (const m of all ? moves : [moves.reduce((w, m) => size(m) > size(w) ? m : w)]) {
      lines.push(`${dataset} ${key} ${mark}${all ? '' : ` in ${moves.length} configuration${moves.length > 1 ? 's' : ''}, most`} in ${m.code}: eye ${mm(m.eye)} mm, target ${mm(m.target)} mm, up ${m.up.toFixed(2)} deg${m.projection ? `, projection ${m.projection[0]} -> ${m.projection[1]}` : ''}`);
    }
  }
  for (const [key, why] of Object.entries(declared)) if (!byKey.has(key)) {
    failed = true;
    lines.push(`${dataset} ${key} is declared to move (${why}) but plays its pinned camera: remove the declaration`);
  }
  return { lines, failed };
}

function report(dataset: string, label: string, was: Played, is: Played, declared: Record<string, string>, all: boolean): boolean {
  const difference = compareCameras(was, is);
  const { lines, failed } = differenceLines(dataset, difference, declared, all);
  const stops = Object.values(was).reduce((n, l) => n + l.length, 0);
  const keys = new Set(difference.moves.map(m => m.key)).size;
  console.log(`${dataset} ${label}: ${Object.keys(was).length} configurations, ${stops} played steps, ${difference.moves.length ? `${keys} steps move in ${difference.moves.length} played steps` : 'no camera moves'}${difference.otherSteps.length ? `, ${difference.otherSteps.length} configurations play other steps` : ''} (tolerance ${MM} mm, ${DEG} deg)`);
  for (const line of lines) console.log(`  ${line}`);
  return failed;
}

const git = (...args: string[]): string => gitText(args, { cwd: ROOT }).trim();
function atRef<T>(ref: string | null, scratch: string, folders: readonly string[], work: (checkout: string, commit: string) => T): T {
  if (!ref) return work(ROOT, git('rev-parse', 'HEAD'));
  const commit = git('rev-parse', `${ref}^{commit}`);
  return atBase(commit, scratch, checkout => {
    run([process.execPath, 'scripts/typecheck.ts'], { cwd: checkout });
    return work(checkout, commit);
  }, folders);
}

export async function main(argv: string[]): Promise<number> {
  const savedPlugins = process.env[PLUGINS_ENV];
  try {
    const args = new CliParser('played_cameras.ts', 'Compare the cameras released guides play with their pins or a base.')
      .positional('command', { choices: ['check', 'compare', 'record', 'play'] })
      .option('--projects', { action: 'append', help: 'project folder or root (repeatable)' })
      .option('--site', { help: 'site profile naming local project folders' })
      .option('--only', { help: 'one dataset' })
      .option('--base', { default: TRUNK_REF, help: 'compare: the ref played against this checkout' })
      .option('--at', { help: 'record: the ref to record at (default this checkout)' })
      .option('--pins', { help: 'override folder of pins (default: each project folder)' })
      .option('--all', { action: 'store_true', help: 'one line per configuration and step, not per step' })
      .option('--root', { help: 'play: the checkout that plays' })
      .option('--dataset', { help: 'play: the dataset' })
      .option('--codes', { help: 'play: a JSON list of configurations (default the cover)' })
      .option('--builds', { action: 'append', help: 'play: the start of a configuration code, to write whole pages instead of cameras (repeatable)' })
      .option('--out', { help: 'play: where its cameras are written' })
      .option('--alone', { action: 'store_true', help: 'play: every build in this process' })
      .parse(takePluginsOption(argv));
    if (args.command === 'play') {
      const codes = args.codes ? JSON.parse(fs.readFileSync(String(args.codes), 'utf8')) as string[] : null;
      fs.writeFileSync(String(args.out), JSON.stringify(await ((args.builds as string[] | null)?.length ? playPages(path.resolve(String(args.root)), String(args.dataset), args.builds as string[], codes) : play(path.resolve(String(args.root)), String(args.dataset), codes, Boolean(args.alone)))));
      return 0;
    }
    const cliProjects = args.projects as string[] | null;
    const site = args.site ? path.resolve(String(args.site)) : null;
    return withSiteProfileEnv(site, () => withProjects(cliProjects?.length ? cliProjects : site ? profileProjectFolders(site) : null, () => {
      const only = args.only as string | null;
      const dir = args.pins ? path.resolve(String(args.pins)) : null;
      const all = Boolean(args.all);
    const folders = projectFoldersAt(site);
    if (!folders.length && !only) {
      console.log('played cameras: skipped, no project folders given (pass --projects, --site or set BUILDER_RELEASED_PROJECTS)');
      return 0;
    }
    const byDataset = new Map(projectFolders(folders).map(p => [p.id, p.folder]));
    const datasets = releasedDatasets(ROOT, site).filter(d => !only || d === only);
    if (only && !datasets.length) {
      console.log(`${only}: not a released dataset here`);
      return 2;
    }
    if (!datasets.length) {
      console.log('played cameras: skipped, no released datasets in the given project folders');
      return 0;
    }
    const pinFile = (dataset: string): string => dir ? path.join(dir, `${dataset}.json`) : projectCheckFile(must(byDataset.get(dataset), `project folder for ${dataset}`), 'playedCameras');
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'played-cameras-'));
    let failed = false;
    try {
      if (args.command === 'record') {
        atRef(args.at as string | null, scratch, folders, (checkout, commit) => {
          for (const dataset of datasets) {
            const file = pinFile(dataset), started = Date.now();
            fs.mkdirSync(path.dirname(file), { recursive: true });
            const pin = pinOf(dataset, projectFileRel(dataset, 'sequence'), commit, playIn(checkout, dataset, null, scratch, folders), readPin(file)?.declared ?? {});
            fs.writeFileSync(file, pinText(pin));
            console.log(`${dataset}: pinned ${Object.keys(pin.codes).length} of ${pin.configurations} configurations at ${commit.slice(0, 8)}, ${Object.values(pin.codes).reduce((n, l) => n + l.length, 0)} played steps, ${Math.round((Date.now() - started) / 1000)} s`);
          }
        });
        return 0;
      }
      if (args.command === 'check') {
        for (const dataset of datasets) {
          const pin = readPin(pinFile(dataset));
          if (!pin) {
            console.log(`${dataset}: no pin, run record first`);
            failed = true;
            continue;
          }
          const now = playIn(ROOT, dataset, Object.keys(pin.codes), scratch, folders);
          if (now.sequenceSha256 !== pin.sequenceSha256) console.log(`${dataset}: its sequence file changed since the pin (${pin.sequenceSha256.slice(0, 12)} -> ${now.sequenceSha256.slice(0, 12)})`);
          failed = report(dataset, `against its pin of ${pin.recordedAt.slice(0, 8)}`, playedOf(pin), now.played, pin.declared, all) || failed;
        }
      } else {
        const here = new Map(datasets.map(d => [d, playIn(ROOT, d, null, scratch, folders).played]));
        atRef(String(args.base), scratch, folders, (checkout, commit) => {
          for (const [dataset, now] of here) failed = report(dataset, `${commit.slice(0, 8)} -> here`, playIn(checkout, dataset, Object.keys(now), scratch, folders).played, now, {}, all) || failed;
        });
      }
    } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
    console.log(`played cameras ${failed ? 'DIFFER' : 'identical'}`);
    return failed ? 1 : 0;
    }));
  } finally {
    if (savedPlugins === undefined) delete process.env[PLUGINS_ENV];
    else process.env[PLUGINS_ENV] = savedPlugins;
  }
}

runCli(import.meta.url, main);
