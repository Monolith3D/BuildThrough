import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Graph } from './model.ts';
import type { Params, Project, Sample, Seat } from './project.ts';
import { covered, paramsKey, registryRow, resizedSeat, rowFolder, withSceneAssetSeats } from './project.ts';
import { buildModel } from './resolve.ts';
import { compileGraph } from './compile.ts';
import type { Box, Vec3 } from './vec.ts';

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);

export const SIZE_PLAYBACK_FORMAT = 'monolith-size-playback-v1';

interface SizedPartLike { shift: Vec3; box: Box }
interface SizedSceneLike { parts: Map<string, SizedPartLike>; members: Map<string, SizedPartLike>; size: Record<string, number>; reference: boolean }
interface RecipeModule {
  sizeRecipeProblems: (doc: unknown) => string[]
  sizeTableAt: (table: SizeTable, grid: Record<string, number[]>, size: Record<string, number>) => number
  sizedScene: (recipe: unknown, config: Record<string, unknown>, size: Record<string, number>, box: (id: string) => Box | undefined) => SizedSceneLike | null
}
let recipeModule: Promise<RecipeModule> | null = null;
function recipeLib(root: string): Promise<RecipeModule> {
  recipeModule ??= import(pathToFileURL(path.join(root, 'core', 'size-recipe.js')).href) as Promise<RecipeModule>;
  return recipeModule;
}

export interface SizeRecipeDoc { axis: string; families: Record<string, { tree: string; size: Record<string, number> }> }

export function sizeFiles(project: Project): { recipe: string; playback: string } {
  const base = rowFolder(registryRow(project.dataset, project.root), project.root);
  return { recipe: path.join(base, 'size_recipe.json'), playback: path.join(base, 'size_playback.json') };
}

export async function readSizeRecipe(project: Project): Promise<SizeRecipeDoc | null> {
  const file = sizeFiles(project).recipe;
  if (!fs.existsSync(file)) return null;
  const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  const problems = (await recipeLib(project.root)).sizeRecipeProblems(doc);
  if (problems.length) throw new Error(`${path.relative(project.root, file)} is not a size recipe: ${problems.join('; ')}`);
  return doc as SizeRecipeDoc;
}

export function referenceSample(project: Project, recipe: SizeRecipeDoc, family: string): Sample | undefined {
  const fam = recipe.families[family];
  if (!fam) return undefined;
  return project.samples.find(s => s.stored && s.evaluation === `tree=${fam.tree}`)
    ?? project.samples.find(s => s.stored && String(s.params[recipe.axis]) === family && Object.entries(fam.size).every(([k, v]) => Number(s.params[k]) === v));
}

export async function recipeSample(project: Project, recipe: SizeRecipeDoc, family: string, size: Record<string, number>): Promise<Sample> {
  const ref = referenceSample(project, recipe, family);
  if (!ref) throw new Error(`${project.dataset} has no stored tree for the ${family} family of its size recipe`);
  const scene = (await recipeLib(project.root)).sizedScene(recipe, { [recipe.axis]: family }, size, id => project.occ.get(id)?.box);
  if (!scene) throw new Error(`the size recipe of ${project.dataset} cannot place ${family} at ${JSON.stringify(size)}`);
  const seats = new Map<string, Seat>();
  for (const id of ref.occIds) {
    const base = ref.seat(id);
    const sized = scene.parts.get(id) ?? scene.members.get(id);
    if (!base) continue;
    if (!sized) { seats.set(id, base); continue; }
    seats.set(id, resizedSeat(base, { min: [...sized.box.min] as Vec3, max: [...sized.box.max] as Vec3 }, sized.shift));
  }
  const params: Params = { ...ref.params, ...scene.size };
  return withSceneAssetSeats(project,{
    ...ref, key: paramsKey(params), params, label: `${ref.label.split(' ')[0]} ${Object.values(scene.size).join('x')}`,
    evaluation: `the size recipe at ${paramsKey(params)}, parts named as at ${ref.label}`,
    seat: id => seats.get(id), stored: true, reference: ref,
  });
}

export interface SizeTable { dims: string[]; values: number[] }
export interface FamilyPlayback {
  size: Record<string, number>
  grid: Record<string, number[]>
  moves: [SizeTable, SizeTable, SizeTable][]
  poses: Record<string, Record<string, number>>
  pivots: Record<string, Record<string, number>>
  tracks: Record<string, { from?: number; to?: number; pivot?: number; pivotPoint?: number }>
  copies?: Record<string, Record<string, { offset?: number; rowOffset?: number }>>
  offGridMm: number
  offGrid: Record<string, number>[]
  problems: string[]
}
export interface SizePlayback { format: string; dataset: string; graphRev: number; about: string; families: Record<string, FamilyPlayback> }

export function writtenCopyIds(reference: Json, written: Json, stageNames: Map<string, string>, problems: Set<string>): Map<string, string> {
  const timelines = (doc: Json): Json => {
    const seq = (doc['seq'] ?? doc) as Json;
    return isRecord(seq['stageTimelines']) ? seq['stageTimelines'] : {};
  };
  const patterns = (stage: unknown): Json[] => isRecord(stage) && Array.isArray(stage['narrationDuplicates']) ? stage['narrationDuplicates'].filter(isRecord) : [];
  const group = (p: Json): string => JSON.stringify([p['createdAtStepKey'], p['copies'], p['columns'], p['offset'], p['rowOffset'],
    typeof p['sourceTarget'] === 'string' && p['sourceTarget'].startsWith('occ|') ? p['sourceTarget'] : null]);
  const ids = new Map<string, string>(), all = timelines(written);
  for (const [stageId, stage] of Object.entries(timelines(reference))) {
    const name = stageNames.get(stageId) ?? stageId;
    for (const pattern of patterns(stage)) {
      if (typeof pattern['id'] !== 'string') continue;
      const matches = patterns(all[name]).filter(p => group(p) === group(pattern) && typeof p['id'] === 'string');
      if (matches.length !== 1) {
        problems.add(`COPY_PATTERN_MATCH ${name}/${pattern['id']}: expected one written-guide pattern, found ${matches.length}`);
        continue;
      }
      ids.set(`${name}\t${pattern['id']}`, String(matches[0]?.['id']));
    }
  }
  return ids;
}

function pointsOf(doc: Json, keep: Set<string>, stageNames: Map<string, string>): Map<string, number[]> {
  const seq = (doc['seq'] ?? doc) as Json;
  const out = new Map<string, number[]>();
  for (const [stageId, stage] of Object.entries(isRecord(seq['stageTimelines']) ? seq['stageTimelines'] : {})) {
    if (!isRecord(stage)) continue;
    const name = stageNames.get(stageId) ?? stageId;
    for (const pattern of Array.isArray(stage['narrationDuplicates']) ? stage['narrationDuplicates'] : []) {
      if (!isRecord(pattern) || typeof pattern['id'] !== 'string') continue;
      for (const field of ['offset', 'rowOffset'] as const) {
        const v = pattern[field];
        if (Array.isArray(v)) out.set(`copy\t${name}\t${pattern['id']}\t${field}`, v as number[]);
      }
    }
    const initial = isRecord(stage['initial']) ? stage['initial'] : {};
    for (const kind of ['pose', 'rotationPivot'] as const) {
      const map = isRecord(initial[kind]) ? initial[kind] : {};
      for (const [target, v] of Object.entries(map)) if (keep.has(target) && Array.isArray(v)) out.set(`${kind === 'pose' ? 'pose' : 'pivot'}\t${stageNames.get(stageId) ?? stageId}\t${target}`, v as number[]);
    }
    for (const segment of Array.isArray(stage['segments']) ? stage['segments'] as Json[] : []) {
      const lists = [segment['tracks'], isRecord(segment['bridgeBefore']) ? segment['bridgeBefore']['tracks'] : []];
      for (const list of lists) for (const t of Array.isArray(list) ? list as Json[] : []) {
        if (!keep.has(String(t['target']))) continue;
        if (t['channel'] === 'translation') {
          out.set(`track\t${String(t['id'])}\tfrom`, t['from'] as number[]);
          out.set(`track\t${String(t['id'])}\tto`, t['to'] as number[]);
        } else {
          if (Array.isArray(t['pivot'])) out.set(`track\t${String(t['id'])}\tpivot`, t['pivot'] as number[]);
          const frame = t['pivotFrame'];
          if (isRecord(frame) && Array.isArray(frame['point'])) out.set(`track\t${String(t['id'])}\tpivotPoint`, frame['point'] as number[]);
        }
      }
    }
  }
  return out;
}

const r4 = (v: number): number => Math.round(v * 1e4) / 1e4;

export async function sizePlayback(project: Project, graph: Graph, opts: { beatMs?: number; offGrid?: Record<string, number>[]; copyViews?: Readonly<Record<string, readonly number[]>> } = {}): Promise<SizePlayback | null> {
  const recipe = await readSizeRecipe(project);
  if (!recipe) return null;
  const lib = await recipeLib(project.root);
  const beat = opts.beatMs !== undefined ? { beatMs: opts.beatMs } : {};
  const written = compileGraph(buildModel(project, graph), { ...beat, ...(opts.copyViews ? { copyViews: opts.copyViews } : {}) });
  const compileOpts = { ...beat, copyViews: opts.copyViews ?? written.copyViews };
  const writtenStages = new Map(written.steps.map(s => [s.key, s.stage]));
  const out: SizePlayback = {
    format: SIZE_PLAYBACK_FORMAT, dataset: project.dataset, graphRev: graph.rev,
    about: 'Generated by the join graph build (server/joins/sizes.ts): for each family, how every point of the written guide that the compiler places by the design rather than by its part\'s seat (a bench spot, a door\'s clear spot) moves at each offered size, from the compiler\'s own answers there. The Builder adds it at the size it shows. Do not edit: it is written again on every build.',
    families: {},
  };
  for (const [family, fam] of Object.entries(recipe.families)) {
    const ref = referenceSample(project, recipe, family);
    if (!ref || !covered(graph.covers, ref)) continue;
    const keep = new Set([...ref.occIds].map(id => 'occ|' + id));
    const problems = new Set<string>();
    let referenceStages: string[] | undefined;
    let copyIds: Map<string, string> | undefined;
    let referenceTopology: { rows: string[]; points: string[] } | undefined;
    const points = (samples: Sample[], play: Sample): Map<string, number[]> => {
      const model = buildModel(project, graph, samples);
      const played = model.samples[samples.indexOf(play)];
      if (!played) throw new Error(`the ${play.label} sample was not expanded`);
      const compiled = compileGraph({ ...model, samples: [played] }, { ...compileOpts, familyAlone: true });
      for (const e of [...compiled.errors, ...compiled.untitled]) if (problems.size < 20) problems.add(`${play.label}: ${e.code} ${e.message}`);
      const seq = compiled.doc['seq'] as Json;
      const stages = seq['stageOrder'] as string[];
      const stageIds = referenceStages ??= stages.map(id => compiled.steps.filter(s => s.stage === id).map(s => writtenStages.get(s.key)).find(s => s !== undefined) ?? id);
      const stageNames = new Map(stages.map((id, i) => [id, stageIds[i] ?? id]));
      copyIds ??= writtenCopyIds(compiled.doc, written.doc, stageNames, problems);
      const points = pointsOf(compiled.doc, keep, stageNames);
      const topology = {
        rows: compiled.steps.map(s => JSON.stringify([s.key, s.join, s.kind, stages.indexOf(s.stage), s.beats])),
        points: [...points.keys()].sort(),
      };
      if (referenceTopology === undefined) referenceTopology = topology;
      else if (JSON.stringify(topology) !== JSON.stringify(referenceTopology) && problems.size < 20) {
        const kind = JSON.stringify(topology.rows) !== JSON.stringify(referenceTopology.rows) ? 'rows' : 'points';
        const previous = referenceTopology[kind];
        const index = topology[kind].findIndex((v, i) => v !== previous[i]);
        const at = index < 0 ? topology[kind].length : index;
        problems.add(`${play.label}: GUIDE_TOPOLOGY_CHANGED ${kind}[${at}] changed from ${referenceTopology[kind][at] ?? '(absent)'} to ${topology[kind][at] ?? '(absent)'}, which a size point table cannot express`);
      }
      return points;
    };
    const base = points([ref], ref);
    const keys = [...base.keys()];
    const dims = Object.keys(fam.size);
    const grid: Record<string, number[]> = {};
    for (const d of dims) {
      const decl = project.space.dimensions.find(x => x.id === d);
      const values: number[] = [];
      if (decl && decl.step > 0) for (let v = decl.min; v <= decl.max + 1e-9; v += decl.step) values.push(v);
      grid[d] = values.length ? values : [fam.size[d] as number];
    }
    const counts = dims.map(d => (grid[d] as number[]).length);
    const strides = dims.map((_, k) => counts.slice(k + 1).reduce((n, c) => n * c, 1));
    const total = counts.reduce((n, c) => n * c, 1);
    const sizeOf = (flat: number): Record<string, number> => Object.fromEntries(dims.map((d, k) => [d, (grid[d] as number[])[Math.floor(flat / (strides[k] as number)) % (counts[k] as number)] as number]));
    const change: [Float64Array, Float64Array, Float64Array][] = keys.map(() => [new Float64Array(total), new Float64Array(total), new Float64Array(total)]);
    for (let flat = 0; flat < total; flat++) {
      const size = sizeOf(flat);
      const at = await recipeSample(project, recipe, family, size);
      const p = points([ref, at], at);
      keys.forEach((k, n) => {
        const v = p.get(k), v0 = base.get(k) as number[];
        const row = change[n]; if (row) for (const c of [0, 1, 2] as const) row[c][flat] = v ? r4((v[c] ?? 0) - (v0[c] ?? 0)) : 0;
      });
    }
    const refIndex = dims.map(d => Math.max(0, (grid[d] as number[]).indexOf(fam.size[d] as number)));
    const tableOf = (values: Float64Array): SizeTable => {
      const used = dims.filter((_, k) => values.some((v, flat) => {
        const i = Math.floor(flat / (strides[k] as number)) % (counts[k] as number);
        return i + 1 < (counts[k] as number) && Math.abs(v - (values[flat + (strides[k] as number)] as number)) > 1e-6;
      }));
      const usedCounts = used.map(d => (grid[d] as number[]).length);
      const n = usedCounts.reduce((a, c) => a * c, 1);
      const sub: number[] = [];
      for (let u = 0; u < n; u++) {
        const idx = [...refIndex];
        used.forEach((d, k) => { idx[dims.indexOf(d)] = Math.floor(u / usedCounts.slice(k + 1).reduce((a, c) => a * c, 1)) % (usedCounts[k] as number); });
        sub.push(values[idx.reduce((s, i, k) => s + i * (strides[k] as number), 0)] as number);
      }
      return { dims: used, values: sub };
    };
    const moves: [SizeTable, SizeTable, SizeTable][] = [];
    const moveIndex = new Map<string, number>();
    const poses: Record<string, Record<string, number>> = {}, pivots: Record<string, Record<string, number>> = {};
    const tracks: Record<string, { from?: number; to?: number; pivot?: number; pivotPoint?: number }> = {};
    const copies: NonNullable<FamilyPlayback['copies']> = {};
    keys.forEach((k, n) => {
      const comps = change[n] as Float64Array[];
      if (comps.every(c => c.every(v => v === 0))) return;
      const tables = comps.map(tableOf) as [SizeTable, SizeTable, SizeTable];
      const sig = JSON.stringify(tables);
      let m = moveIndex.get(sig);
      if (m === undefined) { m = moves.length; moves.push(tables); moveIndex.set(sig, m); }
      const [kind = '', a = '', b = '', c = ''] = k.split('\t');
      if (kind === 'pose') (poses[a] ??= {})[b] = m;
      else if (kind === 'pivot') (pivots[a] ??= {})[b] = m;
      else if (kind === 'copy') {
        const id = copyIds?.get(`${a}\t${b}`);
        if (id !== undefined) ((copies[a] ??= {})[id] ??= {})[c as 'offset' | 'rowOffset'] = m;
      }
      else (tracks[a] ??= {})[b as 'from' | 'to' | 'pivot' | 'pivotPoint'] = m;
    });
    let offGridMm = 0;
    const moveOf = (k: string): number | undefined => {
      const [kind = '', a = '', b = '', c = ''] = k.split('\t');
      return kind === 'pose' ? poses[a]?.[b] : kind === 'pivot' ? pivots[a]?.[b] : kind === 'copy' ? copies[a]?.[copyIds?.get(`${a}\t${b}`) ?? '']?.[c as 'offset' | 'rowOffset'] : tracks[a]?.[b as 'from' | 'to' | 'pivot' | 'pivotPoint'];
    };
    for (const size of opts.offGrid ?? []) {
      const at = await recipeSample(project, recipe, family, size);
      const p = points([ref, at], at);
      for (const k of keys) {
        const v = p.get(k), v0 = base.get(k) as number[];
        if (!v) continue;
        const m = moveOf(k);
        const c = m === undefined ? [0, 0, 0] : (moves[m] as SizeTable[]).map(t => lib.sizeTableAt(t, grid, size));
        offGridMm = Math.max(offGridMm, Math.hypot(...[0, 1, 2].map(i => (v[i] ?? 0) - (v0[i] ?? 0) - (c[i] ?? 0))));
      }
    }
    out.families[family] = { size: { ...fam.size }, grid, moves, poses, pivots, tracks, ...(Object.keys(copies).length ? { copies } : {}), offGridMm: r4(offGridMm), offGrid: opts.offGrid ?? [], problems: [...problems] };
  }
  return out;
}
