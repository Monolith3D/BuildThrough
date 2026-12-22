import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { posixRelative, walk } from '../pipeline/builder_bundle_files.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { BUILDER_FILES, DATA_DIR, PRIVATE_DIR, projectCheckFile, projectFolders, projectsRoots } from '../server/project_files.ts';
import { LEGACY_BRAND_OPTION_ERROR, THEME_DOCUMENT, THEMES_ROOT, hasLegacyBrandOption, isThemeName } from '../server/theme.ts';
import { PLUGINS_ENV, configurePlugins, pluginsRoots, takePluginsOption } from '../server/plugins.ts';
import { profilePluginFolders, releasedProjectFolders } from './site.ts';
import { TRUNK_REF, gitText, runText, withProjects } from './script_utils.ts';
import { playedPages, upTurn, type Camera, type Page, type PlayedPages, type Pose } from './played_cameras.ts';

export const ROOT = path.resolve(import.meta.dirname, '..');
const PINS_FORMAT = 'monolith-pinned-guides-v1';
const COMMIT_STAMPED = new Set(['builder-version.json', 'bundle-manifest.json']);
const SHOWN = 3;
const HASH = /[0-9a-f]{64}/g;

type Json = Record<string, unknown>;
export interface Anchor {
  dataset: string;
  store?: string;
  builds?: string[];
  approved?: boolean;
  unapprovedStages?: string[];
  approvedStages?: string[]
}
interface StepRecord {
  key: string;
  title: string;
  stage: string;
  parts: string[];
  motion: string[];
  sha: string;
  fields: Record<string, string>
}
interface Pin {
  head: string;
  graphRev: number;
  sequenceSha256: string;
  reportSha256: string;
  steps: number;
  records: StepRecord[];
  configurations: Record<string, string[]>;
  seq: Record<string, string>
}
export interface PlayedPin extends PlayedPages { head: string; filmed: string[] }
export interface PinsFile { format: string; anchors: Record<string, Anchor>; pins: Record<string, Pin>; played?: Record<string, PlayedPin> }
interface Finding { approved: boolean; lines: string[] }

export const sha256 = (data: string | Buffer): string => crypto.createHash('sha256').update(data).digest('hex');
const short = (value: unknown, n = 160): string => {
  const t = typeof value === 'string' ? value : JSON.stringify(value) ?? 'undefined';
  return t.length > n ? `${t.slice(0, n)}...` : t;
};
const git = (...args: string[]): string => gitText(args, { cwd: ROOT }).trim();
const headCommit = (): string => {
  try { return git('rev-parse', 'HEAD') + (git('status', '--porcelain', '--untracked-files=no') ? '+dirty' : ''); } catch { return 'no Git history'; }
};
export const run = (command: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): string =>
  runText(command[0] ?? '', command.slice(1), { cwd: options.cwd ?? ROOT, env: options.env ?? process.env, maxBuffer: 1 << 30, label: command.slice(0, 3).join(' '), tailLines: 15 });

export function stepRecords(doc: Json): StepRecord[] {
  const seq = (doc['seq'] ?? {}) as Json, segments = new Map<string, Json[]>();
  for (const tl of Object.values((seq['stageTimelines'] ?? {}) as Record<string, Json>)) {
    for (const seg of (tl['segments'] ?? []) as Json[]) {
      const k = String(seg['stepKey'] ?? '');
      if (k) {
        let list = segments.get(k);
        if (!list) segments.set(k, list = []);
        list.push(seg);
      }
    }
  }
  return ((seq['steps'] ?? []) as Json[]).map(step => {
    const key = String(step['key'] ?? '');
    const own = segments.get(key) ?? [];
    const parts = new Set<string>();
    const motion: string[] = [];
    const fields: Record<string, string> = {};
    for (const seg of own) {
      for (const vis of [(seg['bridgeBefore'] as Json | undefined)?.['visibility'], seg['visibility']] as (Json | undefined)[]) for (const t of (vis?.['reveal'] ?? []) as string[]) parts.add(t);
      for (const tr of (seg['tracks'] ?? []) as Json[]) {
        parts.add(String(tr['target']));
        motion.push(`${String(tr['target'])} ${String(tr['channel'])} ${JSON.stringify(tr['from'])} -> ${JSON.stringify(tr['to'])} at ${String(tr['startMs'])}+${String(tr['durationMs'])}`);
      }
    }
    for (const [f, v] of Object.entries(step)) fields[f] = sha256(JSON.stringify(v)).slice(0, 16);
    own.forEach((seg, i) => {
      for (const [f, v] of Object.entries(seg)) fields[`segment ${i + 1} ${f}`] = sha256(JSON.stringify(v)).slice(0, 16);
    });
    return { key, title: String(step['title'] ?? ''), stage: String(step['stageId'] ?? ''), parts: [...parts].sort(), motion, sha: sha256(JSON.stringify([step, own])), fields };
  });
}

export function configurationLists(records: StepRecord[], reportSteps: Json[]): Record<string, string[]> {
  const families = new Map(reportSteps.map(s => [String(s['key']), (s['families'] ?? []) as string[]]));
  const all = [...new Set(reportSteps.flatMap(s => (s['families'] ?? []) as string[]))].sort();
  if (!all.length) return { all: records.map(r => r.key) };
  const lists: Record<string, string[]> = Object.fromEntries(all.map(f => [f, []]));
  let current = all;
  for (const r of records) {
    const own = families.get(r.key);
    if (own) current = own.length ? own : all;
    for (const f of current) lists[f]?.push(r.key);
  }
  return lists;
}

function seqParts(doc: Json): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries((doc['seq'] ?? {}) as Json)) {
    if (key === 'steps') continue;
    if (key === 'stageTimelines') for (const [s, tl] of Object.entries(value as Record<string, Json>)) out[`stageTimelines.${s}`] = sha256(JSON.stringify({ ...tl, segments: undefined }));
    else out[key] = sha256(JSON.stringify(value));
  }
  return out;
}

export function pinOf(head: string, graphRev: number, sequence: Buffer, report: Buffer, reportSteps: Json[]): Pin {
  const doc = JSON.parse(sequence.toString('utf8')) as Json;
  const records = stepRecords(doc);
  return { head, graphRev, sequenceSha256: sha256(sequence), reportSha256: sha256(report), steps: records.length, records, configurations: configurationLists(records, reportSteps), seq: seqParts(doc) };
}

export function scratchStore(anchor: Anchor, scratch: string): string {
  if (!anchor.store) throw new Error(`the ${anchor.dataset} anchor names no store`);
  const store = path.join(scratch, 'store');
  const state = path.join(store, '.state');
  const source = path.join(anchor.store, '.state');
  fs.mkdirSync(state, { recursive: true });
  fs.cpSync(path.join(anchor.store, anchor.dataset), path.join(store, anchor.dataset), { recursive: true });
  if (fs.existsSync(source)) for (const e of fs.readdirSync(source)) if (e.startsWith(`${anchor.dataset}.`)) fs.cpSync(path.join(source, e), path.join(state, e), { recursive: true });
  return store;
}

export const projectFoldersAt = (site?: string | null): string[] => projectsRoots().length ? projectsRoots() : releasedProjectFolders(site);
const releasedFolderOf = (dataset: string, folders: readonly string[] = projectFoldersAt()): string | null => {
  try {
    return projectFolders(folders).find(p => p.id === dataset)?.folder ?? null;
  } catch {
    return null;
  }
};
const registryHas = (file: string, dataset: string): boolean => fs.existsSync(file) && Object.prototype.hasOwnProperty.call((JSON.parse(fs.readFileSync(file, 'utf8')) as { datasets?: Json }).datasets ?? {}, dataset);

function compileAnchor(name: string, anchor: Anchor, head: string): Pin {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), `pinned-${name}-`));
  try {
    const store = scratchStore(anchor, scratch);
    const folder = registryHas(path.join(ROOT, BUILDER_FILES.localRegistry), anchor.dataset) ? null : releasedFolderOf(anchor.dataset);
    const plugins = pluginsRoots();
    const env: NodeJS.ProcessEnv = { ...process.env, JOINS_STORE_DIR: store, ...(plugins.length ? { [PLUGINS_ENV]: plugins.join(path.delimiter) } : {}) };
    const answer = JSON.parse(run([process.execPath, 'scripts/joins.ts', ...(folder ? ['--projects', folder] : []), JSON.stringify({ op: 'compile', dataset: anchor.dataset, report: 'full' })], { env })) as Json;
    if (answer['ok'] !== true) throw new Error(`${name}: compile refused: ${short(answer['problems'] ?? answer, 600)}`);
    const written = (file: string): Buffer => fs.readFileSync(path.join(store, anchor.dataset, file));
    return pinOf(head, Number(answer['rev']), written('sequence.json'), written('compile-report.json'), (answer['steps'] ?? []) as Json[]);
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

const isApproved = (anchor: Anchor, stage: string): boolean => anchor.approved !== false && !(anchor.unapprovedStages ?? []).includes(stage) && (anchor.approvedStages?.includes(stage) ?? true);
const describeStep = (label: string, r: StepRecord | undefined): string => r ? `${label} ${r.key} "${r.title}" (${r.stage}, ${r.parts.length} parts, ${r.motion.length} moves)` : `${label} (none)`;

function stepDifference(before: StepRecord | undefined, after: StepRecord | undefined): string[] {
  const lines = [describeStep('was', before), describeStep('now', after)];
  if (!before || !after) return lines;
  const gone = before.parts.filter(p => !after.parts.includes(p));
  const added = after.parts.filter(p => !before.parts.includes(p));
  if (gone.length || added.length) lines.push(`parts: -[${gone.slice(0, 8).join(', ')}] +[${added.slice(0, 8).join(', ')}]`);
  for (const m of before.motion.filter(m => !after.motion.includes(m)).slice(0, 4)) lines.push(`motion - ${m}`);
  for (const m of after.motion.filter(m => !before.motion.includes(m)).slice(0, 4)) lines.push(`motion + ${m}`);
  const changed = [...new Set([...Object.keys(before.fields), ...Object.keys(after.fields)])].filter(f => before.fields[f] !== after.fields[f]);
  if (lines.length === 2 || changed.length) lines.push(`changed fields: ${changed.join(', ')}`);
  return lines;
}

export function compareGuide(anchor: Anchor, pin: Pin, now: Pin): Finding[] {
  const findings: Finding[] = [];
  if (pin.sequenceSha256 === now.sequenceSha256 && pin.reportSha256 === now.reportSha256) return findings;
  const before = new Map(pin.records.map(r => [r.key, r]));
  const after = new Map(now.records.map(r => [r.key, r]));
  const approvedStep = (k: string | undefined): boolean => [before.get(k ?? '')?.stage, after.get(k ?? '')?.stage].some(s => s !== undefined && isApproved(anchor, s));
  let shown = 0;
  let approvedConfigs = 0;
  let otherConfigs = 0;
  for (const cfg of [...new Set([...Object.keys(pin.configurations), ...Object.keys(now.configurations)])].sort()) {
    const was = pin.configurations[cfg] ?? [];
    const is = now.configurations[cfg] ?? [];
    const differing: number[] = [];
    for (let at = 0; at < Math.max(was.length, is.length); at++) if (was[at] !== is[at] || before.get(was[at] ?? '')?.sha !== after.get(is[at] ?? '')?.sha) differing.push(at);
    if (!differing.length) continue;
    const approvedKey = [...new Set([...was, ...is])].find(k => approvedStep(k) && before.get(k)?.sha !== after.get(k)?.sha);
    const reordered = was.filter(approvedStep).join('\n') !== is.filter(approvedStep).join('\n');
    const approved = approvedKey !== undefined || reordered;
    if (approved) approvedConfigs++; else otherConfigs++;
    if (shown++ >= SHOWN) continue;
    const at = differing[0] ?? 0;
    const lines = [`configuration ${cfg}: ${differing.length} differing positions of ${was.length} -> ${is.length}`, `  step ${at + 1}:`, ...stepDifference(before.get(was[at] ?? ''), after.get(is[at] ?? '')).map(l => `    ${l}`)];
    if (approvedKey !== undefined && approvedKey !== was[at] && approvedKey !== is[at]) lines.push(`  approved step ${approvedKey}:`, ...stepDifference(before.get(approvedKey), after.get(approvedKey)).map(l => `    ${l}`));
    else if (approvedKey === undefined && reordered) lines.push('  the approved steps play in another order');
    findings.push({ approved, lines });
  }
  if (approvedConfigs + otherConfigs > SHOWN) findings.push({ approved: approvedConfigs > 0, lines: [`${approvedConfigs + otherConfigs} configurations differ (${approvedConfigs} in approved content), the first ${SHOWN} shown`] });
  for (const part of [...new Set([...Object.keys(pin.seq), ...Object.keys(now.seq)])].filter(k => pin.seq[k] !== now.seq[k])) {
    const stage = part.startsWith('stageTimelines.') ? part.slice('stageTimelines.'.length) : '';
    findings.push({ approved: anchor.approved !== false && (!stage || isApproved(anchor, stage)), lines: [`sequence ${part} differs${stage ? ' (its entry state, outside the steps)' : ''}`] });
  }
  if (!findings.length && pin.sequenceSha256 !== now.sequenceSha256) findings.push({ approved: anchor.approved !== false, lines: ['sequence bytes differ with the same steps and parts: its document format or key order changed'] });
  if (pin.reportSha256 !== now.reportSha256) findings.push({ approved: false, lines: [`compile report differs (${pin.reportSha256.slice(0, 12)} -> ${now.reportSha256.slice(0, 12)}): its findings or counts changed`] });
  return findings;
}

const MOVE_MM = 0.05, CAMERA_MM = 1, TURN_DEG = 0.5;
const gap = (a: readonly unknown[], b: readonly unknown[], from: number): number => Math.hypot(...[0, 1, 2].map(i => Number(a[from + i] ?? 0) - Number(b[from + i] ?? 0)));
const turned = (chord: number): number => 2 * Math.asin(Math.min(1, chord / 2)) * 180 / Math.PI;
const listed = (keys: readonly string[], names: Record<string, string>): string => {
  const count = new Map<string, number>();
  for (const key of keys) count.set(names[key] ?? key, (count.get(names[key] ?? key) ?? 0) + 1);
  const shown = [...count].map(([name, n]) => n > 1 ? `${n}x ${name}` : name);
  return `${shown.slice(0, 6).join(', ')}${shown.length > 6 ? `, and ${shown.length - 6} more` : ''}`;
};

export function pageDifferences(was: Page, now: Page, names: Record<string, string>): string[] {
  const out: string[] = [];
  if (was.title !== now.title) out.push(`title "${was.title}" -> "${now.title}"`);
  if (!was.detail || !now.detail) return out;
  const p = was.detail, q = now.detail;
  const without = (a: readonly string[], b: readonly string[]): string[] => { const set = new Set(b); return a.filter(k => !set.has(k)); };
  const say = (text: string, keys: readonly string[]): void => { if (keys.length) out.push(`${text}: ${listed(keys, names)}`); };
  const before = Object.keys(p.moves), after = Object.keys(q.moves);
  say('no longer move', without(before, after));
  say('newly move', without(after, before));
  let far = 0, turn = 0;
  const other = before.filter(key => {
    const a = p.moves[key] ?? [], b = q.moves[key];
    if (!b) return false;
    const mm = Math.max(0, ...a.map((pose, i) => gap(pose, b[i] ?? [], 0))), deg = Math.max(0, ...a.flatMap((pose, i) => [3, 6].map(at => turned(gap(pose, b[i] ?? [], at)))));
    if (mm <= MOVE_MM && deg <= TURN_DEG) return false;
    far = Math.max(far, mm);
    turn = Math.max(turn, deg);
    return true;
  });
  say(`move differently (up to ${far.toFixed(1)} mm, ${turn.toFixed(0)} deg)`, other);
  say('no longer appear', without(p.adds, q.adds));
  say('newly appear', without(q.adds, p.adds));
  say('no longer leave', without(p.drops, q.drops));
  say('newly leave', without(q.drops, p.drops));
  const a = p.camera, b = q.camera;
  if (a && b) {
    const eye = gap(a, b, 0), target = gap(a, b, 3), up = upTurn(a, b);
    if (eye > CAMERA_MM || target > CAMERA_MM || up > TURN_DEG || a[9] !== b[9]) out.push(`camera: eye ${eye.toFixed(0)} mm, target ${target.toFixed(0)} mm, up ${up.toFixed(0)} deg${a[9] !== b[9] ? `, ${a[9] ?? 'perspective'} -> ${b[9] ?? 'perspective'}` : ''}`);
  } else if (a) out.push('camera: none');
  return out;
}

const pagesByStage = (side: PlayedPages, code: string): Map<string, Page[]> => {
  const out = new Map<string, Page[]>();
  for (const at of side.builds[code] ?? []) {
    const page = side.pages[at];
    if (page) out.set(page.stage, [...out.get(page.stage) ?? [], page]);
  }
  return out;
};

export function comparePlayed(anchor: Anchor, pin: PlayedPages, now: PlayedPages): Finding[] {
  const names = { ...pin.names, ...now.names }, found = new Map<string, { approved: boolean; codes: string[]; detail: string[] }>();
  const add = (code: string, approved: boolean, title: string, detail: string[] = []): void => {
    const id = [title, ...detail].join('\n'), known = found.get(id);
    if (known) known.codes.push(code); else found.set(id, { approved, codes: [code], detail: [title, ...detail] });
  };
  const same = new Map<string, string[]>();
  const differences = (p: Page, q: Page): string[] => {
    const id = `${pin.pages.indexOf(p)}|${now.pages.indexOf(q)}`;
    let lines = same.get(id);
    if (!lines) same.set(id, lines = pageDifferences(p, q, names));
    return lines;
  };
  for (const code of new Set([...Object.keys(pin.builds), ...Object.keys(now.builds)])) {
    if (!now.builds[code] || !pin.builds[code]) {
      add(code, anchor.approved !== false, now.builds[code] ? 'builds the pin does not know' : 'builds that are gone');
      continue;
    }
    const before = pagesByStage(pin, code), after = pagesByStage(now, code), kept = [...before.keys()].filter(s => isApproved(anchor, s));
    if (kept.filter(s => after.has(s)).join('\n') !== [...after.keys()].filter(s => kept.includes(s)).join('\n')) add(code, true, 'the approved stages play in another order');
    for (const stage of new Set([...before.keys(), ...after.keys()])) {
      const approved = isApproved(anchor, stage), was = before.get(stage) ?? [], is = after.get(stage) ?? [];
      if (!was.length) {
        add(code, approved, `stage "${stage}" is not pinned`);
        continue;
      }
      let head = 0, tail = 0;
      const least = Math.min(was.length, is.length);
      if (was.length !== is.length) {
        const equal = (p: Page | undefined, q: Page | undefined): boolean => !!p && !!q && !differences(p, q).length;
        while (head < least && equal(was[head], is[head])) head++;
        while (tail < least - head && equal(was[was.length - 1 - tail], is[is.length - 1 - tail])) tail++;
        const step = (p: Page): string => `"${p.title}" (${p.key}, ${listed(Object.keys(p.detail?.moves ?? {}), names) || 'no moving part'})`;
        add(code, approved, `stage "${stage}": ${was.length} -> ${is.length} steps`, [...was.slice(head, was.length - tail).map(p => `was ${step(p)}`), ...is.slice(head, is.length - tail).map(p => `now ${step(p)}`)].slice(0, 12));
        continue;
      }
      was.forEach((p, at) => {
        const q = is[at], lines = q ? differences(p, q) : [];
        if (q && lines.length) add(code, approved, `stage "${stage}", step ${at + 1} of ${was.length} "${p.title || q.title}" (${p.key}${p.key === q.key ? '' : ` -> ${q.key}`})`, lines);
      });
    }
  }
  return [...found.values()].sort((a, b) => Number(b.approved) - Number(a.approved) || b.codes.length - a.codes.length)
    .map(({ approved, codes, detail }) => ({ approved, lines: [`${detail[0]}: in ${codes.length} build${codes.length > 1 ? 's' : ''}, such as ${codes[0]}`, ...detail.slice(1).map(line => `  ${line}`)] }));
}

export const stagesAfter = (anchor: Anchor, pinned: boolean, stages: readonly string[] | null): string[] | undefined =>
  stages && (anchor.approvedStages || !pinned) ? [...new Set([...anchor.approvedStages ?? [], ...stages])] : anchor.approvedStages;

export function approveStages(pin: PlayedPin, now: PlayedPin, stages: readonly string[]): PlayedPin {
  const pages: Page[] = [], places = new Map<string, number>(), builds: Record<string, number[]> = {};
  for (const code of Object.keys(now.builds)) {
    const before = pagesByStage(pin, code), after = pagesByStage(now, code);
    const order = [...after.keys(), ...[...before.keys()].filter(s => !after.has(s))];
    builds[code] = order.flatMap(s => (stages.includes(s) ? after : before).get(s) ?? []).map(page => {
      const text = JSON.stringify(page);
      let at = places.get(text);
      if (at === undefined) places.set(text, at = pages.push(page) - 1);
      return at;
    });
  }
  return { ...now, pages, builds, names: { ...pin.names, ...now.names } };
}

type PartRow = [string, string];
type PackedPage = Omit<Page, 'detail'> & { camera?: Camera | null; moves?: [number, Pose[]][]; adds?: number[]; drops?: number[] };
type PackedPin = Omit<PlayedPin, 'pages' | 'names'> & { parts: PartRow[]; pages: PackedPage[] };

export function pinsText(pins: PinsFile): string {
  const { played, ...rest } = pins, text = JSON.stringify(rest, null, 1);
  if (!played) return `${text}\n`;
  const rows = (items: readonly unknown[]): string => items.map(v => `    ${JSON.stringify(v)}`).join(',\n');
  const entries = (of: object): string => Object.entries(of).map(([k, v]) => `   ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n');
  const blocks = Object.entries(played).map(([name, { pages, builds, names, ...head }]) => {
    const parts = Object.entries(names).sort(([a], [b]) => a < b ? -1 : 1), place = new Map(parts.map(([key], at) => [key, at]));
    const at = (keys: readonly string[]): number[] => keys.map(key => place.get(key) ?? -1).sort((a, b) => a - b);
    const packed = pages.map(({ detail, ...page }): PackedPage => detail ? { ...page, camera: detail.camera, moves: Object.entries(detail.moves).map(([key, poses]): [number, Pose[]] => [place.get(key) ?? -1, poses]).sort(([a], [b]) => a - b), adds: at(detail.adds), drops: at(detail.drops) } : page);
    return `  ${JSON.stringify(name)}: {\n${entries(head)},\n   "parts": [\n${rows(parts)}\n   ],\n   "pages": [\n${rows(packed)}\n   ],\n   "builds": {\n${entries(builds)}\n   }\n  }`;
  });
  return `${text.slice(0, -2)},\n "played": {\n${blocks.join(',\n')}\n }\n}\n`;
}

const unpackPlayed = ({ parts, pages, ...rest }: PackedPin): PlayedPin => {
  const key = (at: number): string => parts[at]?.[0] ?? '';
  return { ...rest, names: Object.fromEntries(parts), pages: pages.map(({ camera, moves, adds, drops, ...page }) => ({ ...page, detail: moves ? { camera: camera ?? null, moves: Object.fromEntries(moves.map(([at, poses]) => [key(at), poses])), adds: (adds ?? []).map(key), drops: (drops ?? []).map(key) } : null })) };
};

function bundleFiles(dir: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  for (const step of walk(dir)) for (const name of step.files) {
    const full = path.join(step.directory, name);
    files.set(posixRelative(full, dir), fs.readFileSync(full));
  }
  return files;
}

export function firstJsonDifference(a: unknown, b: unknown, at = ''): string | null {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = firstJsonDifference((a as Json)[k], (b as Json)[k], `${at}/${k}`);
      if (found) return found;
    }
  }
  return `${at || '/'}: ${short(a)} -> ${short(b)}`;
}

function packageAt(root: string, out: string, folders: readonly string[], theme: string | null): Map<string, Buffer> {
  const themeArgs = theme && (isThemeName(theme) ? fs.existsSync(path.join(root, THEMES_ROOT, theme, THEME_DOCUMENT)) : fs.existsSync(path.join(theme, THEME_DOCUMENT))) ? ['--theme', theme] : [];
  const plugins = pluginsRoots();
  const env = plugins.length ? { ...process.env, [PLUGINS_ENV]: plugins.join(path.delimiter) } : process.env;
  run([process.execPath, 'pipeline/package_builder_deploy.ts', '--out', out, ...themeArgs, ...folders.flatMap(f => ['--projects', f])], { cwd: root, env });
  return bundleFiles(out);
}

const logical = (file: string): string => {
  const name = file.replace(/(^|\/)_runtime\/[0-9a-f]{64}\//, '$1').replace(/\.[0-9a-f]{64}(?=\.)/g, '');
  return name === BUILDER_FILES.registry ? BUILDER_FILES.siteRegistry : name;
};
const repoRel = (top: string, folder: string): string | null => {
  const rel = path.relative(top, path.resolve(folder)).split(path.sep).join('/');
  return rel && rel !== '.' && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : null;
};

function conePatterns(dirs: readonly string[]): string {
  const lines = new Set<string>(['/*', '!/*/']), parents = new Set<string>();
  for (const dir of dirs) {
    const p = dir.split('/').filter(Boolean);
    for (let i = 1; i < p.length; i++) parents.add(p.slice(0, i).join('/'));
  }
  for (const parent of [...parents].sort()) {
    lines.add(`/${parent}/`);
    lines.add(`!/${parent}/*/`);
  }
  for (const dir of [...new Set(dirs)].sort()) lines.add(`/${dir}/`);
  return [...lines].join('\n') + '\n';
}

export function atBase<T>(base: string, scratch: string, work: (checkout: string) => T, folders: readonly string[] = []): T {
  const checkout = path.join(scratch, 'base');
  const prefix = git('rev-parse', '--show-prefix').replace(/\/$/, '');
  try {
    if (!prefix) run(['git', 'worktree', 'add', '--detach', '--quiet', checkout, base]);
    else {
      const top = git('rev-parse', '--show-toplevel');
      const extraDirs = [...new Set(folders.map(f => repoRel(top, f)).filter((r): r is string => r !== null && r !== prefix && !r.startsWith(`${prefix}/`)))];
      run(['git', 'worktree', 'add', '--detach', '--quiet', '--no-checkout', checkout, base]);
      const patterns = path.resolve(checkout, run(['git', '-C', checkout, 'rev-parse', '--git-path', 'info/sparse-checkout']).trim());
      fs.mkdirSync(path.dirname(patterns), { recursive: true });
      fs.writeFileSync(patterns, conePatterns([prefix, ...extraDirs]));
      run(['git', '-c', 'core.sparseCheckout=true', '-c', 'core.sparseCheckoutCone=true', '-C', checkout, 'read-tree', '-mu', 'HEAD']);
    }
    const builder = path.join(checkout, prefix);
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(builder, 'node_modules'));
    return work(builder);
  } finally { try { gitText(['worktree', 'remove', '--force', checkout], { cwd: ROOT }); } catch {} }
}

function compareBundles(base: string, folders: readonly string[], theme: string | null): Finding[] {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'pinned-bundles-'));
  try {
    return atBase(base, scratch, checkout => {
      const top = git('rev-parse', '--show-toplevel');
      const checkoutTop = path.join(scratch, 'base');
      const baseFolders = folders.map(f => {
        const rel = repoRel(top, f);
        const c = rel ? path.join(checkoutTop, ...rel.split('/')) : null;
        return c && fs.existsSync(c) ? c : f;
      });
      const byName = (files: Map<string, Buffer>): Map<string, Buffer> => new Map([...files].map(([f, b]) => [logical(f), b]));
      const was = byName(packageAt(checkout, path.join(scratch, 'was'), baseFolders, theme));
      const is = byName(packageAt(ROOT, path.join(scratch, 'is'), folders, theme));
      const findings: Finding[] = [], runtime: string[] = [];
      for (const file of [...new Set([...was.keys(), ...is.keys()])].sort()) {
        if (COMMIT_STAMPED.has(path.posix.basename(file))) continue;
        const a = was.get(file), b = is.get(file);
        if (!file.startsWith(DATA_DIR) || file === BUILDER_FILES.siteRegistry) {
          if (a?.toString('latin1').replace(HASH, '#') !== b?.toString('latin1').replace(HASH, '#')) runtime.push(file);
          continue;
        }
        if (a && b && a.equals(b)) continue;
        const lines = [`bundle ${file}: ${!a ? 'added' : !b ? 'removed' : 'differs'}`];
        if (a && b && file.endsWith('.json')) {
          const before = JSON.parse(a.toString('utf8')) as Json;
          const after = JSON.parse(b.toString('utf8')) as Json;
          if (Array.isArray(before['pages']) && Array.isArray(after['pages'])) {
            const [old, fresh] = [before, after].map(guide => (guide['pages'] as Json[]).map(page => String(page['id']))) as [string[], string[]], gone = old.filter(id => !fresh.includes(id)), came = fresh.filter(id => !old.includes(id));
            if (gone.length || came.length) lines.push(`  pages ${old.length} -> ${fresh.length}: -[${gone.slice(0, 8).join(', ')}] +[${came.slice(0, 8).join(', ')}]`);
          }
          const first = firstJsonDifference(before, after);
          if (first) lines.push(`  ${first}`);
        }
        findings.push({ approved: true, lines });
      }
      if (runtime.length) findings.push({ approved: false, lines: [`Builder runtime code differs in ${runtime.length} files (a code change, not guide data): ${runtime.slice(0, 6).join(', ')}${runtime.length > 6 ? ', ...' : ''}`] });
      return findings;
    }, folders);
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

export function readPins(file: string): PinsFile | null {
  if (!fs.existsSync(file)) return null;
  const { played, ...pins } = JSON.parse(fs.readFileSync(file, 'utf8')) as Omit<PinsFile, 'played'> & { played?: Record<string, PackedPin> };
  if (pins.format !== PINS_FORMAT || !pins.anchors) throw new Error(`${file} is not a ${PINS_FORMAT} file`);
  pins.pins ??= {};
  return played ? { ...pins, played: Object.fromEntries(Object.entries(played).map(([name, pin]) => [name, unpackPlayed(pin)])) } : pins;
}

export function compilable(anchor: Anchor): string | null {
  if (!anchor.store) return 'it names no store to compile';
  if (!fs.existsSync(path.join(anchor.store, anchor.dataset, 'graph.json'))) return `its store has no ${anchor.dataset} graph`;
  const known = registryHas(path.join(ROOT, BUILDER_FILES.registry), anchor.dataset) || registryHas(path.join(ROOT, BUILDER_FILES.localRegistry), anchor.dataset) || releasedFolderOf(anchor.dataset) !== null;
  return known ? null : `dataset ${anchor.dataset} is in no registry or released project folder here (the private registry ${BUILDER_FILES.localRegistry} and ${PRIVATE_DIR} are absent)`;
}

function print(title: string, findings: Finding[]): void {
  if (!findings.length) {
    console.log(`${title}: identical`);
    return;
  }
  const red = findings.filter(f => f.approved).length;
  console.log(`${title}: ${red ? `REGRESSION in approved content (${red})` : 'changed in unapproved content only, to look at'}`);
  for (const f of findings) console.log(f.lines.map((line, i) => `  ${i ? ' ' : f.approved ? '!' : '?'} ${line}`).join('\n'));
}

export function main(argv: string[]): number {
  const parser = new CliParser('pinned_guides.ts', 'Compare compiled and packaged guides with their pins. An anchor with `builds` (starts of configuration codes) approves what those builds play: step order and titles in every build, motion, parts and cameras in enough of them to show every step under every option. `approvedStages` limits it to stages by name.')
    .positional('command', { choices: ['record', 'check'] })
    .option('--projects', { action: 'append', help: 'project folder or root (repeatable)' })
    .option('--site', { help: 'site profile naming local project folders' })
    .option('--theme', { help: 'theme name or folder path worn when comparing bundles' })
    .option('--pins', { help: 'explicit pins file (default: each project folder)' })
    .option('--only', { help: 'one anchor, or bundles' })
    .option('--stage', { action: 'append', help: 'record: approve only this stage of an anchor with builds and keep its other stages pinned as they are (repeatable)' })
    .option('--base', { default: TRUNK_REF, help: 'the ref whose packaged bundles check compares with' });
  if (hasLegacyBrandOption(argv)) {
    process.stderr.write(`${parser.usage()}\npinned_guides.ts: error: ${LEGACY_BRAND_OPTION_ERROR}\n`);
    return 2;
  }
  const savedPlugins = process.env[PLUGINS_ENV];
  try {
    const args = parser.parse(takePluginsOption(argv)), cliProjects = args.projects as string[] | null;
    return withProjects(cliProjects?.length ? cliProjects : null, () => {
      const command = String(args.command);
      const only = args.only as string | null;
      const site = args.site ? path.resolve(String(args.site)) : null;
      if (site && !pluginsRoots().length) {
        const sitePlugins = profilePluginFolders(site);
        if (sitePlugins.length) configurePlugins(sitePlugins);
      }
    const rawTheme = args.theme ? String(args.theme) : null;
    const theme = rawTheme ? (isThemeName(rawTheme) ? rawTheme : path.resolve(rawTheme)) : null;
    const folders = projectFoldersAt(site);
    const explicitPins = args.pins ? path.resolve(String(args.pins)) : null;
    if (!explicitPins && !folders.length) {
      console.log('pinned guides: skipped, no project folders given (pass --projects, --site or set BUILDER_RELEASED_PROJECTS)');
      return 0;
    }
    const head = command === 'record' ? headCommit() : '';
    const files = explicitPins ? [explicitPins] : projectFolders(folders).map(p => projectCheckFile(p.folder, 'pinnedGuides')).filter(f => fs.existsSync(f));
    const loaded = files.flatMap(file => {
      const found = readPins(file);
      return found ? [{ file, pins: found }] : [];
    });
    let failed = false;
    if (!loaded.length) console.log(explicitPins ? `anchors: skipped, no pins file at ${path.relative(ROOT, explicitPins)}` : 'anchors: skipped, no pinned guides file in the given project folders');
    const entries = loaded.flatMap(({ file, pins }) => Object.entries(pins.anchors).map(([name, anchor]) => ({ file, pins, name, anchor })));
    if (only && only !== 'bundles' && !entries.some(e => e.name === only)) {
      console.log(`${only}: no such anchor`);
      return 2;
    }
    for (const { file, pins, name, anchor } of entries) {
      if (only && only !== name) continue;
      if (anchor.builds) {
        const pin = pins.played?.[name], stages = (args.stage as string[] | null)?.length ? args.stage as string[] : null;
        if (command === 'check' && !pin) {
          console.log(`${name}: no pin, run record first`);
          failed = true;
          continue;
        }
        const now = playedPages(anchor.dataset, folders, anchor.builds, pin?.filmed ?? null);
        if (command === 'check' && pin) {
          const findings = comparePlayed(anchor, pin, now);
          print(`${name} (${Object.keys(pin.builds).length} builds, motion and cameras in ${pin.filmed.length} of them, pinned at ${pin.head.slice(0, 8)})`, findings);
          failed ||= findings.some(f => f.approved);
          continue;
        }
        const latest = readPins(file) ?? pins, kept = latest.played?.[name];
        const recorded: PlayedPin = { head, ...now };
        for (const stage of stages ?? []) if (!now.pages.some(p => p.stage === stage)) throw new Error(`${name}: no build plays a stage named "${stage}"`);
        const saved = stagesAfter(anchor, !!kept, stages);
        latest.anchors[name] = saved ? { ...anchor, approvedStages: saved } : anchor;
        latest.played = { ...latest.played, [name]: stages && kept ? approveStages(kept, recorded, stages) : recorded };
        fs.writeFileSync(file, pinsText(latest));
        console.log(`${name}: pinned ${stages ? stages.join(', ') : 'every stage'} in ${Object.keys(now.builds).length} builds, sequence ${now.sequenceSha256.slice(0, 16)}`);
        continue;
      }
      const why = compilable(anchor);
      if (why) {
        const fails = anchor.approved !== false;
        console.log(`${name}: ${fails ? 'FAILED' : 'skipped'}, ${why}`);
        failed ||= fails;
        continue;
      }
      const now = compileAnchor(name, anchor, head);
      if (command === 'record') {
        const latest = readPins(file) ?? pins;
        latest.pins[name] = now;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, pinsText(latest));
        console.log(`${name}: pinned graph ${now.graphRev}, ${now.steps} steps, ${Object.keys(now.configurations).length} configurations, sequence ${now.sequenceSha256.slice(0, 16)}`);
        continue;
      }
      const pin = pins.pins[name];
      if (!pin) {
        console.log(`${name}: no pin, run record first`);
        failed = true;
        continue;
      }
      if (pin.graphRev !== now.graphRev) console.log(`${name}: its store moved from graph ${pin.graphRev} to ${now.graphRev}: pin a frozen copy`);
      const findings = compareGuide(anchor, pin, now);
      print(`${name} (graph ${now.graphRev}, pinned at ${pin.head.slice(0, 8)})`, findings);
      if (findings.some(f => f.approved)) failed = true;
    }
    if (command === 'check' && (!only || only === 'bundles') && folders.length) {
      const findings = compareBundles(String(args.base), folders, theme);
      print(`released bundles against ${String(args.base)}`, findings);
      if (findings.some(f => f.approved)) failed = true;
    }
    console.log(`${command} ${failed ? 'FAILED' : 'passed'}`);
    return failed ? 1 : 0;
    });
  } finally {
    if (savedPlugins === undefined) delete process.env[PLUGINS_ENV];
    else process.env[PLUGINS_ENV] = savedPlugins;
  }
}

runCli(import.meta.url, main);
