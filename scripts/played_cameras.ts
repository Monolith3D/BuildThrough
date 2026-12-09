import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { at as itemAt, got, must } from '../server/checked.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { ROOT, atBase, run, sha256 } from './pinned_guides.ts';
import { TRUNK_REF } from './trunk.ts';

export { ROOT };
import type { CameraProjection, CameraRig, CameraStop } from '../server/frames/camera_path.ts';
import { upOf } from '../server/frames/camera_frame.ts';
export { upOf };
import { registryDocument } from '../server/dataset_documents.ts';
import { PROJECTS_ENV, bundlePath, configureProjects, projectCheckFile, projectFile, projectFolders, projectsRoots, sourceFile } from '../server/project_files.ts';
import { releasedProjectFolders } from './site.ts';

type Json = Record<string, unknown>;
const FORMAT = 'monolith-played-cameras-v1';
export const MM = 0.01, DEG = 0.01;
const POSITION = 1e3, DIRECTION = 1e6;
export const ALL_UP_TO = 50;

export type Camera =
  | [number, number, number, number, number, number, number, number, number]
  | [number, number, number, number, number, number, number, number, number, CameraProjection];
export type Played = Record<string, [string, Camera][]>;
export interface Pin {
  format: string; dataset: string; sequence: string; sequenceSha256: string; recordedAt: string; configurations: number;
  declared: Record<string, string>;
  cameras: Record<string, Camera[]>; codes: Record<string, [string, number][]>;
}

const round = (value: number, scale: number): number => { const r = Math.round(value * scale) / scale; return r === 0 ? 0 : r; };

export function cameraOf(stop: Pick<CameraStop, 'eye' | 'target' | 'world'> & { projection?: CameraStop['projection'] }): Camera {
  const up = upOf(stop.world);
  const tuple = [...stop.eye.map(v => round(v, POSITION)), ...stop.target.map(v => round(v, POSITION)), ...up.map(v => round(v, DIRECTION))];
  return (stop.projection === 'orthographic' ? [...tuple, 'orthographic'] : tuple) as Camera;
}

export function coverOf(codes: readonly string[], plays: (code: string) => string[]): string[] {
  if (codes.length <= ALL_UP_TO) return [...codes];
  const needs = new Map(codes.map(code => {
    const parts = code.split('-'), keys = plays(code);
    return [code, new Set(keys.flatMap(key => [key, ...parts.map((part, at) => `${key}\n${at}\n${part}`)]))];
  }));
  const left = new Set([...needs.values()].flatMap(set => [...set])), chosen: string[] = [];
  while (left.size) {
    let best = '', gain = 0;
    for (const code of codes) {
      let n = 0;
      for (const need of got(needs, code)) if (left.has(need)) n++;
      if (n > gain) { best = code; gain = n; }
    }
    chosen.push(best);
    for (const need of got(needs, best)) left.delete(need);
  }
  return codes.filter(code => chosen.includes(code));
}

interface Registry { datasets: Record<string, { project?: string; seq?: string }> }
const foldersAt = (site?: string | null): string[] => projectsRoots().length ? projectsRoots() : releasedProjectFolders(site);
function withProjectsAt<T>(folders: readonly string[], fn: () => T): T {
  const before = projectsRoots();
  configureProjects(folders);
  try { return fn(); } finally { configureProjects(before); }
}
const registryAt = (root: string, folders: readonly string[] = foldersAt()): Registry => withProjectsAt(folders, () => registryDocument(root, { includeLocal: false }) as unknown as Registry);
export function releasedDatasets(root = ROOT, site?: string | null): string[] {
  const folders = foldersAt(site);
  return withProjectsAt(folders, () => Object.entries(registryAt(root, folders).datasets).filter(([id, row]) => row.seq && fs.existsSync(projectFile(root, id, row, 'sequence'))).map(([id]) => id));
}
const sequenceOf = (root: string, dataset: string, folders: readonly string[] = foldersAt()): string => bundlePath(dataset, registryAt(root, folders).datasets[dataset] ?? {}, 'sequence');

export function cameraPathModule(root: string): string {
  const moved = path.join(root, 'server', 'frames', 'camera_path.ts');
  return fs.existsSync(moved) ? moved : path.join(root, 'scripts', 'frames', 'camera_path.ts');
}

async function play(root: string, dataset: string, wanted: string[] | null): Promise<{ total: number; sequenceSha256: string; played: Played }> {
  const before = projectsRoots(), folders = foldersAt();
  configureProjects(folders);
  try {
    const row = registryAt(root, folders).datasets[dataset];
    if (!row) throw new Error(`${dataset} is not in ${root}'s registry`);
    const { cameraRig } = await import(pathToFileURL(cameraPathModule(root)).href) as { cameraRig: (...a: unknown[]) => Promise<CameraRig> };
    const bytes = fs.readFileSync(sourceFile(root, sequenceOf(root, dataset, folders)));
    const rig = await cameraRig(root, root, row.project ?? dataset, JSON.parse(bytes.toString('utf8')) as Json);
    try {
      const codes = rig.codes(), steps = rig.steps();
      const plays = (code: string): string[] => steps.flatMap((step, at) => rig.admits(code, at) ? [String(step['key'])] : []);
      const chosen = wanted ?? coverOf(codes, plays);
      const played: Played = {};
      for (const code of chosen) played[code] = codes.includes(code) ? rig.path(code).map(stop => [stop.key, cameraOf(stop)]) : [];
      return { total: codes.length, sequenceSha256: sha256(bytes), played };
    } finally { rig.close(); }
  } finally { configureProjects(before); }
}

function playIn(root: string, dataset: string, codes: string[] | null, scratch: string, folders: readonly string[]): Awaited<ReturnType<typeof play>> {
  const out = path.join(scratch, `${dataset}-${sha256(root).slice(0, 8)}-${Date.now()}.json`), list = path.join(scratch, `${dataset}-codes.json`);
  if (codes) fs.writeFileSync(list, JSON.stringify(codes));
  const command = [process.execPath, '--max-old-space-size=6144', path.join(ROOT, 'scripts', 'played_cameras.ts'), 'play', '--root', root, '--dataset', dataset, '--out', out, ...(codes ? ['--codes', list] : [])];
  const env = { ...process.env };
  if (folders.length) env[PROJECTS_ENV] = folders.join(path.delimiter);
  else delete env[PROJECTS_ENV];
  run(process.platform === 'win32' ? command : ['nice', '-n', '10', ...command], { cwd: root, env });
  return JSON.parse(fs.readFileSync(out, 'utf8')) as Awaited<ReturnType<typeof play>>;
}

export function pinOf(dataset: string, sequence: string, recordedAt: string, side: Awaited<ReturnType<typeof play>>, declared: Record<string, string> = {}): Pin {
  const cameras: Record<string, Camera[]> = {}, codes: Record<string, [string, number][]> = {};
  for (const [code, stops] of Object.entries(side.played)) {
    codes[code] = stops.map(([key, camera]) => {
      const known = cameras[key] ??= [], text = JSON.stringify(camera);
      let at = known.findIndex(c => JSON.stringify(c) === text);
      if (at < 0) at = known.push(camera) - 1;
      return [key, at];
    });
  }
  return { format: FORMAT, dataset, sequence, sequenceSha256: side.sequenceSha256, recordedAt, configurations: side.total, declared, cameras, codes };
}

export function playedOf(pin: Pin): Played {
  return Object.fromEntries(Object.entries(pin.codes).map(([code, stops]) => [code, stops.map(([key, at]) => [key, itemAt(must(pin.cameras[key], `the cameras of ${key}`), at)] as [string, Camera])]));
}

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

export interface Move { code: string; key: string; eye: number; target: number; up: number; projection?: [CameraProjection, CameraProjection] }
export interface Difference { moves: Move[]; otherSteps: string[] }

const projectionOf = (camera: Camera): CameraProjection => camera[9] === 'orthographic' ? 'orthographic' : 'perspective';

const dist = (a: Camera, b: Camera, from: 0 | 3): number => from === 0
  ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
  : Math.hypot(a[3] - b[3], a[4] - b[4], a[5] - b[5]);
export function upTurn(a: Camera, b: Camera): number {
  const cross = Math.hypot(a[7] * b[8] - a[8] * b[7], a[8] * b[6] - a[6] * b[8], a[6] * b[7] - a[7] * b[6]);
  return Math.atan2(cross, a[6] * b[6] + a[7] * b[7] + a[8] * b[8]) * 180 / Math.PI;
}

export function compareCameras(was: Played, is: Played): Difference {
  const moves: Move[] = [], otherSteps: string[] = [];
  for (const code of [...new Set([...Object.keys(was), ...Object.keys(is)])]) {
    const a = was[code] ?? [], b = is[code] ?? [];
    const keysA = a.map(([key]) => key), keysB = b.map(([key]) => key);
    if (keysA.join('\n') !== keysB.join('\n')) {
      const gone = keysA.filter(key => !keysB.includes(key)), came = keysB.filter(key => !keysA.includes(key));
      otherSteps.push(`${code}: plays ${keysA.length} -> ${keysB.length} steps${!b.length ? ' (not a configuration any more)' : ''}${gone.length ? `, -[${gone.slice(0, 6).join(', ')}${gone.length > 6 ? ', ...' : ''}]` : ''}${came.length ? `, +[${came.slice(0, 6).join(', ')}${came.length > 6 ? ', ...' : ''}]` : ''}${!gone.length && !came.length ? ', in another order' : ''}`);
    }
    const after = new Map(b);
    for (const [key, camera] of a) {
      const now = after.get(key);
      if (!now) continue;
      const wasProjection = projectionOf(camera), isProjection = projectionOf(now);
      const projectionChanged = wasProjection !== isProjection;
      const move: Move = {
        code, key, eye: dist(camera, now, 0), target: dist(camera, now, 3), up: upTurn(camera, now),
        ...(projectionChanged ? { projection: [wasProjection, isProjection] as [CameraProjection, CameraProjection] } : {}),
      };
      if (move.eye > MM || move.target > MM || move.up > DEG || projectionChanged) moves.push(move);
    }
  }
  return { moves, otherSteps };
}

const mm = (v: number): string => v >= 10 ? v.toFixed(0) : v >= 0.1 ? v.toFixed(1) : v.toFixed(3);
export function differenceLines(dataset: string, difference: Difference, declared: Record<string, string>, all = false): { lines: string[]; failed: boolean } {
  const lines: string[] = [], byKey = new Map<string, Move[]>();
  for (const move of difference.moves) byKey.set(move.key, [...(byKey.get(move.key) ?? []), move]);
  let failed = difference.otherSteps.length > 0;
  for (const line of difference.otherSteps) lines.push(`${dataset} ${line}`);
  const size = (m: Move): number => Math.max(m.eye, m.target);
  for (const [key, moves] of [...byKey].sort(([, a], [, b]) => Math.max(...b.map(size)) - Math.max(...a.map(size)))) {
    const why = declared[key], mark = why !== undefined ? `declared (${why})` : 'MOVES';
    failed ||= why === undefined;
    const shown = all ? moves : [moves.reduce((w, m) => size(m) > size(w) ? m : w)];
    const proj = (m: Move): string => m.projection ? `, projection ${m.projection[0]} -> ${m.projection[1]}` : '';
    for (const m of shown) lines.push(`${dataset} ${key} ${mark}${all ? '' : ` in ${moves.length} configuration${moves.length > 1 ? 's' : ''}, most`} in ${m.code}: eye ${mm(m.eye)} mm, target ${mm(m.target)} mm, up ${m.up.toFixed(2)} deg${proj(m)}`);
  }
  for (const [key, why] of Object.entries(declared)) {
    if (byKey.has(key)) continue;
    failed = true;
    lines.push(`${dataset} ${key} is declared to move (${why}) but plays its pinned camera: remove the declaration`);
  }
  return { lines, failed };
}

function report(dataset: string, label: string, was: Played, is: Played, declared: Record<string, string>, all: boolean): boolean {
  const difference = compareCameras(was, is), { lines, failed } = differenceLines(dataset, difference, declared, all);
  const stops = Object.values(was).reduce((n, list) => n + list.length, 0);
  const keys = new Set(difference.moves.map(m => m.key)).size;
  console.log(`${dataset} ${label}: ${Object.keys(was).length} configurations, ${stops} played steps, ${difference.moves.length ? `${keys} steps move in ${difference.moves.length} played steps` : 'no camera moves'}${difference.otherSteps.length ? `, ${difference.otherSteps.length} configurations play other steps` : ''} (tolerance ${MM} mm, ${DEG} deg)`);
  for (const line of lines) console.log(`  ${line}`);
  return failed;
}

const git = (...args: string[]): string => run(['git', '-C', ROOT, ...args]).trim();

function atRef<T>(ref: string | null, scratch: string, folders: readonly string[], work: (checkout: string, commit: string) => T): T {
  if (!ref) return work(ROOT, git('rev-parse', 'HEAD'));
  const commit = git('rev-parse', `${ref}^{commit}`);
  return atBase(commit, scratch, checkout => {
    run([process.execPath, 'scripts/typecheck.ts'], { cwd: checkout });
    return work(checkout, commit);
  }, folders);
}

export async function main(argv: string[]): Promise<number> {
  const parser = new CliParser('played_cameras.ts', 'Compare the cameras released guides play with their pins or a base.');
  parser.positional('command', { choices: ['check', 'compare', 'record', 'play'] });
  parser.option('--projects', { action: 'append', help: 'project folder or root (repeatable)' });
  parser.option('--site', { help: 'site profile naming local project folders' });
  parser.option('--only', { help: 'one dataset' });
  parser.option('--base', { default: TRUNK_REF, help: 'compare: the ref played against this checkout' });
  parser.option('--at', { help: 'record: the ref to record at (default this checkout)' });
  parser.option('--pins', { help: 'override folder of pins (default: each project folder)' });
  parser.option('--all', { action: 'store_true', help: 'one line per configuration and step, not per step' });
  parser.option('--root', { help: 'play: the checkout that plays' });
  parser.option('--dataset', { help: 'play: the dataset' });
  parser.option('--codes', { help: 'play: a JSON list of configurations (default the cover)' });
  parser.option('--out', { help: 'play: where its cameras are written' });
  const args = parser.parse(argv);
  if (args.command === 'play') {
    const codes = args.codes ? JSON.parse(fs.readFileSync(String(args.codes), 'utf8')) as string[] : null;
    fs.writeFileSync(String(args.out), JSON.stringify(await play(path.resolve(String(args.root)), String(args.dataset), codes)));
    return 0;
  }
  const previousProjects = projectsRoots();
  if ((args.projects as string[] | null)?.length) configureProjects(args.projects as string[]);
  try {
    const only = args.only as string | null, dir = args.pins ? path.resolve(String(args.pins)) : null, all = Boolean(args.all);
    const site = args.site ? path.resolve(String(args.site)) : null;
    const folders = foldersAt(site);
    if (!folders.length && !only) {
      console.log('played cameras: skipped, no project folders given (pass --projects, --site or set BUILDER_RELEASED_PROJECTS)');
      return 0;
    }
    const byDataset = new Map(projectFolders(folders).map(project => [project.id, project.folder]));
    const datasets = releasedDatasets(ROOT, site).filter(d => !only || d === only);
    if (only && !datasets.length) { console.log(`${only}: not a released dataset here`); return 2; }
    if (!datasets.length) { console.log('played cameras: skipped, no released datasets in the given project folders'); return 0; }
    const pinFile = (dataset: string): string => dir ? path.join(dir, `${dataset}.json`) : projectCheckFile(must(byDataset.get(dataset), `project folder for ${dataset}`), 'playedCameras');
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'played-cameras-'));
    let failed = false;
    try {
      if (args.command === 'record') {
        atRef(args.at as string | null, scratch, folders, (checkout, commit) => {
          for (const dataset of datasets) {
            const file = pinFile(dataset), started = Date.now();
            fs.mkdirSync(path.dirname(file), { recursive: true });
            const pin = pinOf(dataset, sequenceOf(checkout, dataset, folders), commit, playIn(checkout, dataset, null, scratch, folders), readPin(file)?.declared ?? {});
            fs.writeFileSync(file, pinText(pin));
            console.log(`${dataset}: pinned ${Object.keys(pin.codes).length} of ${pin.configurations} configurations at ${commit.slice(0, 8)}, ${Object.values(pin.codes).reduce((n, l) => n + l.length, 0)} played steps, ${Math.round((Date.now() - started) / 1000)} s`);
          }
        });
        return 0;
      }
      if (args.command === 'check') {
        for (const dataset of datasets) {
          const pin = readPin(pinFile(dataset));
          if (!pin) { console.log(`${dataset}: no pin, run record first`); failed = true; continue; }
          const now = playIn(ROOT, dataset, Object.keys(pin.codes), scratch, folders);
          if (now.sequenceSha256 !== pin.sequenceSha256) console.log(`${dataset}: its sequence file changed since the pin (${pin.sequenceSha256.slice(0, 12)} -> ${now.sequenceSha256.slice(0, 12)})`);
          failed = report(dataset, `against its pin of ${pin.recordedAt.slice(0, 8)}`, playedOf(pin), now.played, pin.declared, all) || failed;
        }
      } else {
        const base = String(args.base);
        const here = new Map(datasets.map(dataset => [dataset, playIn(ROOT, dataset, null, scratch, folders).played]));
        atRef(base, scratch, folders, (checkout, commit) => {
          for (const [dataset, now] of here) {
            const was = playIn(checkout, dataset, Object.keys(now), scratch, folders);
            failed = report(dataset, `${commit.slice(0, 8)} -> here`, was.played, now, {}, all) || failed;
          }
        });
      }
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
    console.log(`played cameras ${failed ? 'DIFFER' : 'identical'}`);
    return failed ? 1 : 0;
  } finally {
    configureProjects(previousProjects);
  }
}

runCli(import.meta.url, main);
