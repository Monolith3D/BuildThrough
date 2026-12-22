import fs from 'node:fs';
import { affectedCamerasOf, cameraEditedJoins } from '../frames/camera_contract.ts';
import { type Graph, type How, type Join, type Motion, type Selector, baseRefs, cameraOf, globMatch, isRest, literalOf, refuse } from './model.ts';
import { type Project, type Sample, guideSamples } from './project.ts';
import { type GraphModel, resolveSelector, structure } from './resolve.ts';
import { storePaths } from './store.ts';
import { atomicWriteFile, isRecord } from './util.ts';
import { referencesOf, resolveMechanics } from './vars.ts';
import { type Box, type Vec3, boxCorners, boxOf, boxSize, boxesOverlap, growBoxBy, invertRigid, len, parseDirection, scale, shiftBox, sub, transformBox, transformPoint, unionBox } from './vec.ts';

export type CheckScopeMode = 'scoped' | 'full';
export interface ScopeReport {
  mode: CheckScopeMode;
  reason: string;
  impactedJoins: number;
  totalJoins: number;
  impactedBuilds: number;
  totalBuilds: number;
  graphJoins?: number;
  spatialJoins?: number;
  joins?: string[];
  builds?: string[]
}
export interface AuthoringScope {
  mode: CheckScopeMode;
  reason: string;
  joins: Set<string>;
  graphJoins: Set<string>;
  spatialJoins: Set<string>;
  samples: Sample[];
  families: Set<string>;
  totalJoins: number;
  totalBuilds: number;
  report: () => ScopeReport
}
export const SCOPE_BASELINE_FORMAT = 'monolith-join-scope-v2';
export interface ScopeBaseline {
  format: typeof SCOPE_BASELINE_FORMAT;
  rev: number;
  graphSha: string | null;
  contentHash: string;
  directionalHash: string;
  samples: Record<string, string>;
  nonMatrixContentHash?: string;
  proofInputIdentity?: string;
  openFailureJoins?: string[];
  openFailureFamilies?: string[];
  openFailureSamples?: string[];
  hasGlobalFailure?: boolean
}
export interface ScopeBaselineExtra {
  proofInputIdentity?: string;
  openFailureJoins?: Iterable<string>;
  openFailureFamilies?: Iterable<string>;
  openFailureSamples?: Iterable<string>;
  hasGlobalFailure?: boolean
}
export interface BaselineSampleDiff {
  newSamples: Set<string>;
  newParts: Set<string>;
  changedSamples: Set<string>;
  removedSamples: Set<string>;
  hasUnscopedNewSample: boolean
}
type Env = { boxes: Box[]; entries: [string, Box][]; missing: boolean; moved: Set<string> };

const DEFAULT_MARGIN_MM = 2;
const AUTO_CLEAR_MARGIN_MM = 250;
const FALLBACK_FASTENER_MM = 80;
const ACT_VERBS = new Set(['actuate', 'push', 'unscrew', 'retighten']);
const movesWorkingFrame = (wf: Join['workingFrame']): boolean => {
  if (!wf) return false;
  if ('offset' in wf && Array.isArray(wf.offset) && wf.offset.some(v => typeof v !== 'number' || v !== 0)) return true;
  return wf.angle !== undefined && (typeof wf.angle !== 'number' || wf.angle !== 0);
};
const diffJson = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);
const someIn = <T>(iter: Iterable<T>, pred: (v: T) => boolean): boolean => {
  for (const v of iter) if (pred(v)) return true;
  return false;
};
const whenMatches = (when: Record<string, string[]>, params: Record<string, unknown>): boolean =>
  Object.entries(when).every(([axis, values]) => values.some(v => globMatch(v, String(params[axis] ?? ''))));
const sampleOccs = function*(s: Sample): Generator<string> {
  yield* s.occIds;
  if (s.narration) yield* s.narration.keys();
};
const hasOcc = (s: Sample, id: string): boolean => s.occIds.has(id) || !!s.narration?.has(id);
export const sampleSig = (project: Pick<Project, 'checkSamples'>, s: Sample): string => `${s.seatsHash}|${s.family}|${s.code ?? ''}|${s.label}|${project.checkSamples.get(s.family)?.key === s.key ? '1' : '0'}`;
const seatSig = (s: Sample, id: string): string => {
  const seat = s.seat(id);
  return seat ? JSON.stringify([seat.world, seat.box]) : 'none';
};
const sortedUnique = (values: Iterable<string> | undefined): string[] => [...new Set(values ?? [])].sort();
const chapterSequence = (g: Graph): string => {
  const { walk, chapterOf } = structure(g);
  return JSON.stringify([...new Set(walk.flatMap(id => {
    const chapter = chapterOf.get(id);
    return chapter ? [chapter] : [];
  }))]);
};

export function parseScope(raw: unknown): CheckScopeMode | null {
  if (raw === undefined) return null;
  if (raw === 'scoped' || raw === 'full') return raw;
  refuse('BAD_SHAPE', 'scope must be "scoped" or "full"');
}

export function readScopeBaseline(dataset: string): ScopeBaseline | null {
  try {
    const raw = JSON.parse(fs.readFileSync(storePaths(dataset).scope, 'utf8')) as unknown;
    if (!isRecord(raw)) return null;
    const lists = ['openFailureJoins', 'openFailureFamilies', 'openFailureSamples'].every(k => Array.isArray(raw[k]));
    const hashes = ['proofInputIdentity', 'nonMatrixContentHash'].every(k => typeof raw[k] === 'string' && raw[k] !== '');
    const valid = raw['format'] === SCOPE_BASELINE_FORMAT && typeof raw['rev'] === 'number' && isRecord(raw['samples']) && lists && hashes && typeof raw['hasGlobalFailure'] === 'boolean';
    return valid ? raw as unknown as ScopeBaseline : null;
  } catch { return null; }
}

export function writeScopeBaseline(dataset: string, project: Project, rev: number, graphSha: string | null, extra: ScopeBaselineExtra = {}): void {
  const samples = Object.fromEntries(project.samples.map(s => [s.key, sampleSig(project, s)]));
  const doc: ScopeBaseline = {
    format: SCOPE_BASELINE_FORMAT,
    rev,
    graphSha,
    contentHash: project.contentHash,
    directionalHash: project.directionalHash ?? '',
    samples,
    nonMatrixContentHash: project.nonMatrixContentHash ?? project.contentHash,
    ...(extra.proofInputIdentity ? { proofInputIdentity: extra.proofInputIdentity } : {}),
    openFailureJoins: sortedUnique(extra.openFailureJoins),
    openFailureFamilies: sortedUnique(extra.openFailureFamilies),
    openFailureSamples: sortedUnique(extra.openFailureSamples),
    hasGlobalFailure: extra.hasGlobalFailure === true,
  };
  atomicWriteFile(storePaths(dataset).scope, JSON.stringify(doc));
}

export function diffBaselineSamples(project: Pick<Project, 'checkSamples'>, baseline: ScopeBaseline | null, allSamples: readonly Sample[], known: readonly Sample[] = allSamples): BaselineSampleDiff {
  const newSamples = new Set<string>();
  const newParts = new Set<string>();
  const changedSamples = new Set<string>();
  const removedSamples = new Set<string>();
  if (!baseline) return { newSamples, newParts, changedSamples, removedSamples, hasUnscopedNewSample: false };
  const unchangedOccs = new Set<string>();
  const unchanged: Sample[] = [];
  const changed: Sample[] = [];
  const knownKeys = new Set(known.map(s => s.key));
  for (const key of Object.keys(baseline.samples)) if (!knownKeys.has(key)) removedSamples.add(key);
  for (const s of allSamples) {
    const prior = baseline.samples[s.key];
    if (prior === undefined || prior !== sampleSig(project, s)) {
      newSamples.add(s.key);
      changed.push(s);
      if (prior !== undefined) changedSamples.add(s.key);
    }
    else {
      unchanged.push(s);
      for (const id of sampleOccs(s)) unchangedOccs.add(id);
    }
  }
  if (!changed.length) return { newSamples, newParts, changedSamples, removedSamples, hasUnscopedNewSample: false };
  if (!unchangedOccs.size) return { newSamples, newParts, changedSamples, removedSamples, hasUnscopedNewSample: true };
  const seenSeats = new Map<string, Set<string>>();
  const seatsHashes = new Set<string>();
  for (const s of unchanged) {
    if (seatsHashes.has(s.seatsHash)) continue;
    seatsHashes.add(s.seatsHash);
    for (const id of sampleOccs(s)) {
      let sigs = seenSeats.get(id);
      if (!sigs) seenSeats.set(id, sigs = new Set());
      sigs.add(seatSig(s, id));
    }
  }
  let hasUnscopedNewSample = false;
  for (const s of changed) {
    let introduces = false;
    for (const id of sampleOccs(s)) {
      const sigs = seenSeats.get(id);
      if (sigs && sigs.has(seatSig(s, id))) continue;
      newParts.add(id);
      introduces = true;
    }
    if (!introduces) hasUnscopedNewSample = true;
  }
  return { newSamples, newParts, changedSamples, removedSamples, hasUnscopedNewSample };
}

export function graphDiff(before: Graph, after: Graph): { global: boolean; reason?: string; joins: Set<string>; presentationOnly: boolean } {
  const global = (reason: string) => ({ global: true, reason, joins: new Set<string>(), presentationOnly: false });
  if (diffJson(before.covers, after.covers)) return global('covers-changed');
  if (diffJson(before.acceptances, after.acceptances)) return global('acceptances-changed');
  if (diffJson(before.presentation?.chapterOrder, after.presentation?.chapterOrder)) return global('chapter-order-changed');
  for (const key of ['home', 'chapters', 'title', 'openUnits'] as const) if (diffJson(before.presentation?.[key], after.presentation?.[key])) return global(`presentation-${key}-changed`);
  const joins = new Set<string>(), presJoins = new Set<string>();
  const changedKeys = <T>(a: Record<string, T> | undefined, b: Record<string, T> | undefined): Set<string> => {
    const x = a ?? {}, y = b ?? {};
    return new Set([...Object.keys(x), ...Object.keys(y)].filter(k => diffJson(x[k], y[k])));
  };
  const changedVars = changedKeys(before.vars, after.vars);
  if (changedVars.size) {
    const refs = [...referencesOf(before), ...referencesOf(after)].filter(r => changedVars.has(r.name));
    if (!refs.length) return global('var-changed');
    if (refs.some(r => r.scope === 'chapter')) return global('chapter-var-changed');
    for (const r of refs) (r.scope === 'join' ? joins : presJoins).add(r.join);
  }
  const changedPos = changedKeys(before.positions, after.positions);
  if (changedPos.size) {
    const names = [...changedPos].map(name => `"position":${JSON.stringify(name)}`);
    const mentions = (v: unknown): boolean => {
      const text = JSON.stringify(v ?? null);
      return names.some(n => text.includes(n));
    };
    for (const g of [before, after]) {
      if (mentions(g.presentation?.chapters)) return global('chapter-position-changed');
      for (const j of g.joins) if (mentions(j)) joins.add(j.id);
      for (const [id, step] of Object.entries(g.presentation?.steps ?? {})) if (mentions(step)) presJoins.add(id);
    }
  }
  const bMap = new Map(before.joins.map(j => [j.id, j]));
  const aMap = new Map(after.joins.map(j => [j.id, j]));
  let joinChanged = false;
  for (const id of new Set([...bMap.keys(), ...aMap.keys()])) {
    const bj = bMap.get(id), aj = aMap.get(id);
    if (!diffJson(bj, aj)) continue;
    if ((bj && isRest(bj)) || (aj && isRest(aj))) return global('rest-changed');
    if (bj && aj ? diffJson(bj.chapter, aj.chapter) || diffJson(bj.walk, aj.walk) : (bj ?? aj)?.walk !== undefined) return global('chapter-or-walk-changed');
    joinChanged = true;
    joins.add(id);
  }
  if (joinChanged && chapterSequence(before) !== chapterSequence(after)) return global('chapter-or-walk-changed');
  const bSteps = before.presentation?.steps ?? {}, aSteps = after.presentation?.steps ?? {};
  for (const id of changedKeys(bSteps, aSteps)) (bSteps[id]?.continues !== aSteps[id]?.continues ? joins : presJoins).add(id);
  if (!joins.size && presJoins.size) return { global: false, joins: presJoins, presentationOnly: true };
  for (const id of presJoins) joins.add(id);
  return { global: false, joins, presentationOnly: false };
}

function coveringSamples(samples: readonly Sample[], prefer?: ReadonlySet<string>): Sample[] {
  const uncovered = new Set<string>();
  const picked: Sample[] = [];
  const used = new Set<Sample>();
  for (const s of samples) for (const id of sampleOccs(s)) uncovered.add(id);
  if (prefer?.size) for (const s of samples) if (prefer.has(s.key)) {
    let adds = false;
    for (const id of sampleOccs(s)) if (uncovered.delete(id)) adds = true;
    if (adds) {
      picked.push(s);
      used.add(s);
    }
  }
  while (uncovered.size) {
    let best: Sample | null = null, bestCount = 0;
    for (const s of samples) {
      if (used.has(s)) continue;
      let n = 0;
      for (const id of sampleOccs(s)) if (uncovered.has(id)) n++;
      if (n > bestCount) {
        bestCount = n;
        best = s;
      }
    }
    if (!best) break;
    used.add(best);
    picked.push(best);
    for (const id of sampleOccs(best)) uncovered.delete(id);
  }
  return picked.length ? picked : samples.slice(0, 1);
}

function selectorMatches(project: Project, graph: Graph, samples: readonly Sample[], sel: Selector, out: Set<string>, seatBox: (id: string) => Box | undefined): void {
  const mine: string[] = [];
  for (const s of samples) for (const id of resolveSelector(project, graph, s, sel)) {
    if (!out.has(id)) mine.push(id);
    out.add(id);
  }
  const subs = [...(sel.with ?? []), ...(sel.supplied ?? [])];
  if (!subs.length || !mine.length) return;
  const parentBoxes = mine.map(seatBox).filter((b): b is Box => !!b);
  if (!parentBoxes.length) return;
  const parentSuper = boxOf(parentBoxes);
  for (const sub of subs) {
    const candidates = new Set<string>();
    selectorMatches(project, graph, samples, sub, candidates, seatBox);
    for (const id of candidates) {
      const b = seatBox(id);
      if (b && boxesOverlap(b, parentSuper, DEFAULT_MARGIN_MM) && parentBoxes.some(pb => boxesOverlap(b, pb, DEFAULT_MARGIN_MM))) out.add(id);
    }
  }
}

function expandHowBox(project: Project, parts: Iterable<string>, how: How | undefined, seatBox: (id: string) => Box | undefined): { boxes: Box[]; entries: [string, Box][]; missing: boolean } {
  const boxes: Box[] = [], entries: [string, Box][] = [];
  let missing = false;
  for (const id of parts) {
    const base = seatBox(id);
    if (!base) {
      missing = true;
      continue;
    }
    let env = base;
    if (how) {
      const dist = typeof how.distance === 'number' ? how.distance : undefined;
      const rawDir = how.dir !== undefined ? literalOf(how.dir) : undefined;
      const dir = typeof rawDir === 'string' || Array.isArray(rawDir) ? parseDirection(rawDir) : null;
      if (dir) env = unionBox(env, shiftBox(base, scale(dir, dist ?? AUTO_CLEAR_MARGIN_MM)));
      else if (typeof rawDir === 'string' && /^(?:-?head|-?axis)$/.test(rawDir)) {
        const f = project.occ.get(id)?.fastener;
        const axis = rawDir.includes('head') ? (f?.head ?? f?.inferredHead ?? f?.axis) : f?.axis;
        env = axis ? unionBox(env, shiftBox(base, scale(axis, (rawDir.startsWith('-') ? -1 : 1) * (dist ?? FALLBACK_FASTENER_MM)))) : growBoxBy(env, dist ?? FALLBACK_FASTENER_MM);
      } else if (dist !== undefined) env = growBoxBy(env, dist);
      for (const wp of Array.isArray(how.via) ? how.via : []) {
        const vec = Array.isArray(wp) && wp.length === 3 && wp.every(x => typeof x === 'number') ? wp as Vec3
          : isRecord(wp) && Array.isArray(wp['at']) && wp['at'].length === 3 && (wp['at'] as unknown[]).every(x => typeof x === 'number') ? wp['at'] as Vec3 : null;
        if (vec) env = unionBox(env, shiftBox(base, vec));
        else if (Array.isArray(wp)) {
          let offset: Vec3 = [0, 0, 0];
          for (const step of wp) if (isRecord(step)) {
            const sd = parseDirection(literalOf<unknown>(step['dir']));
            const d = literalOf<unknown>(step['distance']);
            if (sd && typeof d === 'number') offset = [offset[0] + sd[0] * d, offset[1] + sd[1] * d, offset[2] + sd[2] * d];
          }
          env = unionBox(env, shiftBox(base, offset));
        }
      }
      if (how.rock) env = growBoxBy(env, len(boxSize(base)));
    }
    boxes.push(env);
    entries.push([id, env]);
  }
  return { boxes, entries, missing };
}

export function computeSpatialScope(
  project: Project, beforeGraph: Graph | null, afterGraph: Graph,
  opts: { requested?: CheckScopeMode | null; seedJoins?: Iterable<string>; presentationSeeds?: Iterable<string>; seedParts?: Iterable<string>; newSampleKeys?: ReadonlySet<string>; forceFamilies?: Iterable<string>; forceSamples?: Iterable<string>; beforeModel?: GraphModel | null; reason?: string; marginMm?: number } = {},
): AuthoringScope {
  const allSamples = guideSamples(project, afterGraph.covers);
  const allJoins = afterGraph.joins.map(j => j.id);
  const full = (reason: string): AuthoringScope => ({
    mode: 'full', reason, joins: new Set(allJoins), graphJoins: new Set(allJoins), spatialJoins: new Set(), samples: allSamples, families: new Set(allSamples.map(s => s.family)), totalJoins: allJoins.length, totalBuilds: allSamples.length,
    report: () => ({ mode: 'full', reason, impactedJoins: allJoins.length, totalJoins: allJoins.length, impactedBuilds: allSamples.length, totalBuilds: allSamples.length }),
  });
  if (opts.requested === 'full') return full(opts.reason ?? 'explicit-full');
  if (!allSamples.length) return full('no-samples');
  const margin = opts.marginMm ?? DEFAULT_MARGIN_MM;
  const initialSeeds = [...(opts.seedJoins ?? [])];
  const presSeeds = [...(opts.presentationSeeds ?? [])];
  const seeds = new Set([...initialSeeds, ...presSeeds]);
  const seedParts = new Set(opts.seedParts ?? []);
  const newSamples = opts.newSampleKeys ?? new Set<string>();
  let reason = opts.reason ?? 'spatial-impact';
  let presentationOnly = false;
  if (beforeGraph) {
    const diff = graphDiff(beforeGraph, afterGraph);
    if (diff.global) return full(diff.reason ?? 'global-graph-change');
    for (const id of diff.joins) seeds.add(id);
    if ((diff.presentationOnly || (!diff.joins.size && presSeeds.length > 0)) && !seedParts.size && !newSamples.size && !initialSeeds.length) {
      reason = 'presentation-edit';
      presentationOnly = true;
    }
  }
  if (!seeds.size && !seedParts.size && !newSamples.size) return full('no-scoped-diff');

  const resolvedAfter = resolveMechanics(afterGraph).graph;
  const resolvedBefore = beforeGraph ? resolveMechanics(beforeGraph).graph : null;
  const structureAfter = structure(resolvedAfter);
  const usesAfter = structureAfter.uses;
  const usesBefore = resolvedBefore ? structure(resolvedBefore).uses : null;
  const restIds = new Set([...resolvedAfter.joins, ...(resolvedBefore?.joins ?? [])].filter(isRest).map(j => j.id));
  const byIdAfter = new Map(resolvedAfter.joins.map(j => [j.id, j]));
  const byIdBefore = new Map((resolvedBefore?.joins ?? []).map(j => [j.id, j]));
  const isInstalledUnit = (id: string, uses: typeof usesAfter, seen = new Set<string>()): boolean => {
    if (restIds.has(id) || seen.has(id)) return false;
    seen.add(id);
    return (uses.get(id) ?? []).some(u => u.role === 'input' || (u.role === 'base' && isInstalledUnit(u.join, uses, seen)));
  };
  const graphJoins = new Set<string>(), queue: string[] = [];
  const enqueue = (id: string): void => {
    if (!restIds.has(id) && !graphJoins.has(id)) {
      graphJoins.add(id);
      queue.push(id);
    }
  };
  const follow = (cur: string, uses: typeof usesAfter | null, byId: Map<string, Join>): void => {
    if (!uses) return;
    const unit = isInstalledUnit(cur, uses);
    for (const u of uses.get(cur) ?? []) if (u.role === 'input' || unit || (seeds.has(cur) && ACT_VERBS.has(byId.get(u.join)?.verb ?? ''))) enqueue(u.join);
  };
  const drainQueue = (): void => {
    while (queue.length) {
      const cur = queue.shift() as string;
      follow(cur, usesAfter, byIdAfter);
      follow(cur, usesBefore, byIdBefore);
    }
  };
  for (const id of seeds) enqueue(id);
  if (!presentationOnly) drainQueue();
  if (presentationOnly && !graphJoins.size) return full('rest-changed');

  const cover = allSamples.length <= 16 ? [...allSamples] : coveringSamples(allSamples, newSamples);
  const seatBoxes = new Map<string, Box | undefined>();
  const seatSamples = (() => {
    const seen = new Set<string>();
    const out: Sample[] = [];
    for (const s of allSamples) if (!seen.has(s.seatsHash)) {
      seen.add(s.seatsHash);
      out.push(s);
    }
    return out;
  })();
  const seatBox = (id: string): Box | undefined => {
    if (seatBoxes.has(id)) return seatBoxes.get(id);
    const boxes: Box[] = [], base = project.occ.get(id)?.box;
    if (base) boxes.push(base);
    for (const s of seatSamples) {
      const b = s.seat(id)?.box;
      if (b && b !== base) boxes.push(b);
    }
    const out = boxes.length ? (boxes.length === 1 ? boxes[0] : boxOf(boxes)) : undefined;
    seatBoxes.set(id, out);
    return out;
  };
  const joinDirectParts = new Map<string, Set<string>>();
  const joinEnv = new Map<string, Box[]>();
  const joinMissing = new Set<string>();
  const collectJoin = (graph: Graph, j: Join): Set<string> => {
    const parts = new Set<string>();
    for (const ref of baseRefs(j)) if ('part' in ref) selectorMatches(project, graph, cover, ref.part, parts, seatBox);
    for (const sel of j.parts ?? []) selectorMatches(project, graph, cover, sel, parts, seatBox);
    for (const input of j.inputs ?? []) {
      if (input.part) selectorMatches(project, graph, cover, input.part, parts, seatBox);
      for (const sel of input.stack ?? []) selectorMatches(project, graph, cover, sel, parts, seatBox);
    }
    return parts;
  };
  for (const j of resolvedAfter.joins) joinDirectParts.set(j.id, collectJoin(resolvedAfter, j));
  for (const j of resolvedBefore?.joins ?? []) if (!joinDirectParts.has(j.id)) joinDirectParts.set(j.id, collectJoin(resolvedBefore ?? resolvedAfter, j));
  for (const sm of opts.beforeModel?.samples ?? []) for (const [id, node] of sm.nodes) {
    let set = joinDirectParts.get(id);
    if (!set) joinDirectParts.set(id, set = new Set());
    for (const inst of node.instances) {
      for (const p of inst.startParts) set.add(p);
      for (const a of inst.arrivals) for (const p of a.occ) set.add(p);
    }
  }
  type UnitParts = (id: string) => Set<string>;
  const unitPartsFor = (byId: ReadonlyMap<string, Join>): UnitParts => {
    const cache = new Map<string, Set<string>>();
    const unitParts = (id: string, seen = new Set<string>()): Set<string> => {
      const cached = cache.get(id);
      if (cached) return cached;
      const out = new Set<string>(joinDirectParts.get(id) ?? []);
      const j = byId.get(id);
      if (seen.has(id) || !j) return out;
      seen.add(id);
      for (const ref of baseRefs(j)) if ('result' in ref && !restIds.has(ref.result)) for (const p of unitParts(ref.result, seen)) out.add(p);
      for (const input of j.inputs ?? []) if (input.result && !restIds.has(input.result)) for (const p of unitParts(input.result, seen)) out.add(p);
      cache.set(id, out);
      return out;
    };
    return id => unitParts(id);
  };
  const unitPartsOf = unitPartsFor(byIdAfter);
  const unitPartsBefore = unitPartsFor(byIdBefore);
  const ownPartsOf = (id: string): Set<string> => {
    const j = byIdAfter.get(id);
    const out = new Set<string>(joinDirectParts.get(id) ?? []);
    for (const input of j?.inputs ?? []) if (input.result && !restIds.has(input.result)) for (const p of unitPartsOf(input.result)) out.add(p);
    return out;
  };
  const pivotRegion = (graph: Graph, motion: Motion): Box | null => {
    const ids = new Set<string>(), points: Box[] = [];
    if (motion.kind === 'hinge' && motion.through) {
      selectorMatches(project, graph, cover, motion.through, ids, seatBox);
      for (const id of ids) {
        const b = seatBox(id);
        if (!b) return null;
        points.push(b);
      }
    } else if (motion.kind === 'turn' && motion.pivot) {
      const pivot = motion.pivot;
      selectorMatches(project, graph, cover, pivot.part, ids, seatBox);
      for (const id of ids) for (const seat of new Set([project.occ.get(id), ...seatSamples.map(s => s.seat(id))])) if (seat) {
        const bounds = seat.local ?? transformBox(invertRigid(seat.world), seat.box);
        const local = pivot.at ? pivot.at.map((f, i) => (bounds.min[i] ?? 0) + f * ((bounds.max[i] ?? 0) - (bounds.min[i] ?? 0))) as Vec3 : pivot.point;
        if (!local || local.some(v => !Number.isFinite(v))) return null;
        const p = transformPoint(seat.world, local);
        points.push({ min: p, max: p });
      }
    }
    return points.length ? boxOf(points) : null;
  };
  const motionParts = (graph: Graph, j: Join, unitParts: UnitParts): Set<string> => {
    const moved = new Set<string>();
    if (j.parts?.length) for (const sel of j.parts) selectorMatches(project, graph, cover, sel, moved, seatBox);
    else for (const p of unitParts(j.id)) moved.add(p);
    return moved;
  };
  const inputParts = (graph: Graph, input: NonNullable<Join['inputs']>[number], unitParts: UnitParts): Set<string> => {
    const moved = new Set<string>();
    if (input.part) selectorMatches(project, graph, cover, input.part, moved, seatBox);
    for (const sel of input.stack ?? []) selectorMatches(project, graph, cover, sel, moved, seatBox);
    if (input.result && !restIds.has(input.result)) for (const p of unitParts(input.result)) moved.add(p);
    return moved;
  };
  const motionEnv = (graph: Graph, motion: Motion, moved: ReadonlySet<string>): { boxes: Box[]; entries: [string, Box][]; missing: boolean } => {
    const boxes: Box[] = [];
    const entries: [string, Box][] = [];
    if (!moved.size) return { boxes, entries, missing: true };
    const dist = typeof motion.distance === 'number' && Number.isFinite(motion.distance) ? motion.distance : undefined;
    const dir = motion.kind === 'translate' ? parseDirection(motion.dir) : null;
    const local = motion.kind === 'translate' && typeof motion.dir === 'string' && motion.dir.startsWith('part:');
    const region = motion.kind === 'translate' ? null : pivotRegion(graph, motion);
    if (motion.kind === 'translate' ? dist === undefined || (!dir && !local) : !region) return { boxes, entries, missing: true };
    for (const id of moved) {
      const base = seatBox(id);
      if (!base) return { boxes, entries, missing: true };
      const reach = region ? Math.max(...boxCorners(base).flatMap(q => boxCorners(region).map(c => len(sub(q, c))))) : 0;
      const env = region ? unionBox(base, growBoxBy(region, reach)) : dir ? unionBox(base, shiftBox(base, scale(dir, dist ?? 0))) : growBoxBy(base, Math.abs(dist ?? 0));
      boxes.push(env);
      entries.push([id, env]);
    }
    return { boxes, entries, missing: false };
  };
  const computeEnv = (graph: Graph, j: Join, unitParts: UnitParts, motionMoved: ReadonlySet<string> | null): Env => {
    const baseCheck = expandHowBox(project, joinDirectParts.get(j.id) ?? [], undefined, seatBox);
    const boxes = [...baseCheck.boxes];
    const entries: [string, Box][] = [...baseCheck.entries];
    const moved = new Set<string>(motionMoved ?? []);
    let missing = baseCheck.missing;
    for (const input of j.inputs ?? []) {
      const parts = inputParts(graph, input, unitParts);
      for (const p of parts) moved.add(p);
      const r = expandHowBox(project, parts, input.how, seatBox);
      boxes.push(...r.boxes);
      entries.push(...r.entries);
      if (r.missing) missing = true;
    }
    if (j.motion && motionMoved) {
      const r = motionEnv(graph, j.motion, motionMoved);
      boxes.push(...r.boxes);
      entries.push(...r.entries);
      if (r.missing) missing = true;
    }
    return { boxes, entries, missing, moved };
  };
  const walkEnvs = (graph: Graph, walk: readonly string[], byId: ReadonlyMap<string, Join>, unitParts: UnitParts, wanted: (id: string) => boolean): Map<string, Env | null> => {
    const out = new Map<string, Env | null>();
    const displaced = new Set<string>();
    const order = [...new Set([...walk, ...byId.keys()])];
    for (const id of order) {
      const j = byId.get(id);
      if (!j || isRest(j)) continue;
      const motionMoved = j.motion ? motionParts(graph, j, unitParts) : null;
      if (wanted(id)) {
        const env = computeEnv(graph, j, unitParts, motionMoved);
        out.set(id, someIn(env.moved, p => displaced.has(p)) ? null : env);
      }
      if (motionMoved && j.returns !== true) for (const p of motionMoved) displaced.add(p);
      if (movesWorkingFrame(j.workingFrame)) for (const p of unitParts(id)) displaced.add(p);
    }
    return out;
  };
  const addFocusParts = (graph: Graph, j: Join | undefined, unitParts: UnitParts, out: Set<string>): void => {
    const cam = j ? cameraOf(graph, j) : undefined;
    if (!cam) return;
    const refs = [...(cam.focus ?? []), ...(cam.cover?.focus ?? []), ...Object.values(cam.heads ?? {}).flatMap(h => h.focus ?? [])];
    for (const ref of refs) {
      if ('part' in ref) selectorMatches(project, graph, cover, ref.part, out, seatBox);
      else if (!restIds.has(ref.result)) for (const p of unitParts(ref.result)) out.add(p);
    }
  };
  const joinEntries = new Map<string, [string, Box][]>();
  const joinChained = new Set<string>();
  const changedParts = new Set<string>(seedParts);
  const spatialJoins = new Set<string>();
  let hitsChanged: (box: Box) => boolean = () => false;
  if (presentationOnly) {
    for (const id of graphJoins) {
      for (const p of ownPartsOf(id)) changedParts.add(p);
      for (const p of unitPartsOf(id)) changedParts.add(p);
    }
  } else {
    for (const [id, r] of walkEnvs(resolvedAfter, structureAfter.walk, byIdAfter, unitPartsOf, () => true)) {
      if (!r) {
        joinChained.add(id);
        joinMissing.add(id);
        continue;
      }
      joinEnv.set(id, r.boxes);
      joinEntries.set(id, r.entries);
      if (r.missing) joinMissing.add(id);
    }
    if (seedParts.size) {
      for (const j of resolvedAfter.joins) if (!isRest(j) && !graphJoins.has(j.id) && someIn(joinDirectParts.get(j.id) ?? [], p => seedParts.has(p))) enqueue(j.id);
      drainQueue();
    }
    const changedBoxes: Box[] = [];
    for (const id of graphJoins) {
      for (const p of ownPartsOf(id)) changedParts.add(p);
      for (const b of joinEnv.get(id) ?? []) changedBoxes.push(growBoxBy(b, margin));
      if (joinChained.has(id)) return full('chained-motion');
      if (joinMissing.has(id)) return full('motion-bounds-missing');
    }
    if (resolvedBefore) {
      const envsBefore = walkEnvs(resolvedBefore, structure(resolvedBefore).walk, byIdBefore, unitPartsBefore, id => graphJoins.has(id));
      for (const [id, r] of envsBefore) {
        const bj = byIdBefore.get(id);
        if (!bj) continue;
        for (const p of collectJoin(resolvedBefore, bj)) changedParts.add(p);
        if (!r) return full('chained-motion');
        for (const b of r.boxes) changedBoxes.push(growBoxBy(b, margin));
        if (r.missing) return full('motion-bounds-missing');
      }
    }
    for (const id of changedParts) {
      const b = seatBox(id);
      if (!b) return full('part-bounds-missing');
      changedBoxes.push(growBoxBy(b, margin));
    }
    if (!changedBoxes.length) return full('no-spatial-bounds');
    const superBox = boxOf(changedBoxes);
    const connectedParts = new Set<string>();
    hitsChanged = (box: Box): boolean => boxesOverlap(box, superBox, 0) && changedBoxes.some(b => boxesOverlap(box, b, 0));
    for (const p of changedParts) for (const c of project.connectionsOf.get(p) ?? []) for (const m of c.members) connectedParts.add(m.occId);
    for (const j of resolvedAfter.joins) {
      if (isRest(j) || graphJoins.has(j.id)) continue;
      if (someIn(ownPartsOf(j.id), p => changedParts.has(p) || connectedParts.has(p))) {
        graphJoins.add(j.id);
        continue;
      }
      if ((joinMissing.has(j.id) && ((j.inputs?.length ?? 0) > 0 || !!j.motion)) || (joinEnv.get(j.id) ?? []).some(hitsChanged)) spatialJoins.add(j.id);
    }
  }
  const linkedJoins = new Set<string>();
  const links: [string, string][] = [];
  const viewUsers = new Map<string, Set<string>>();
  for (const g of beforeGraph ? [beforeGraph, afterGraph] : [afterGraph]) {
    for (const j of g.joins) {
      const link = cameraOf(g, j)?.orientationLink?.join;
      if (link) links.push([j.id, link]);
    }
    for (const r of referencesOf(g)) if (r.type === 'view' && r.scope !== 'chapter') {
      let users = viewUsers.get(r.name);
      if (!users) viewUsers.set(r.name, users = new Set());
      users.add(r.join);
    }
  }
  const linkedIn = (id: string): boolean => graphJoins.has(id) || linkedJoins.has(id);
  const link = (id: string): boolean => {
    if (linkedIn(id) || restIds.has(id) || !byIdAfter.has(id)) return false;
    linkedJoins.add(id);
    return true;
  };
  const cameraChanged = new Set<string>();
  if (beforeGraph) {
    const stepIds = new Set([...Object.keys(beforeGraph.presentation?.steps ?? {}), ...Object.keys(afterGraph.presentation?.steps ?? {})]);
    const changedVars = new Set(Object.keys({ ...beforeGraph.vars, ...afterGraph.vars }).filter(k => diffJson(beforeGraph.vars?.[k], afterGraph.vars?.[k])));
    for (const id of cameraEditedJoins(beforeGraph, afterGraph, [...stepIds])) cameraChanged.add(id);
    for (const r of referencesOf(afterGraph)) if (r.scope === 'presentation' && changedVars.has(r.name)) cameraChanged.add(r.join);
    for (const a of affectedCamerasOf(afterGraph, structureAfter, [...cameraChanged])) cameraChanged.add(a.join);
  }
  for (const id of cameraChanged) link(id);
  for (let grew = true; grew;) {
    grew = false;
    for (const [id, source] of links) {
      if (linkedIn(source) && link(id)) grew = true;
      if (cameraChanged.has(id) && link(source)) grew = true;
    }
    for (const users of viewUsers.values()) if (someIn(users, linkedIn)) for (const id of users) if (link(id)) grew = true;
  }
  const impactedJoins = new Set<string>([...graphJoins, ...spatialJoins]);
  const sigOccs = new Set<string>(changedParts);
  const addJoinFocus = (id: string): void => {
    addFocusParts(resolvedAfter, byIdAfter.get(id), unitPartsOf, sigOccs);
    if (resolvedBefore) addFocusParts(resolvedBefore, byIdBefore.get(id), unitPartsBefore, sigOccs);
  };
  for (const id of graphJoins) {
    for (const p of ownPartsOf(id)) sigOccs.add(p);
    for (const p of joinDirectParts.get(id) ?? []) sigOccs.add(p);
    addJoinFocus(id);
  }
  for (const id of linkedJoins) addJoinFocus(id);
  for (const id of spatialJoins) {
    if (joinMissing.has(id)) {
      for (const p of ownPartsOf(id)) sigOccs.add(p);
      for (const p of joinDirectParts.get(id) ?? []) sigOccs.add(p);
    } else for (const [p, b] of joinEntries.get(id) ?? []) if (hitsChanged(b)) sigOccs.add(p);
  }
  if (!presentationOnly) {
    for (const id of project.occ.keys()) {
      if (sigOccs.has(id)) continue;
      const b = seatBox(id);
      if (b && hitsChanged(b)) sigOccs.add(id);
    }
  }
  const nearbyOccs = [...sigOccs].sort();

  const impactedJoinObjs = resolvedAfter.joins.filter(j => impactedJoins.has(j.id) || (presentationOnly && linkedJoins.has(j.id)));
  const joinWhens = (j: Join): Record<string, string[]>[] => [...(j.motion?.when ? [j.motion.when] : []), ...(j.operations?.flatMap(o => o.when ? [o.when] : []) ?? [])];
  const whenGuards = impactedJoinObjs.flatMap(joinWhens);
  const contextAxes = new Set<string>();
  for (const j of resolvedAfter.joins) if (graphJoins.has(j.id)) {
    for (const axis of Object.keys(j.context?.buildCells ?? {})) contextAxes.add(axis);
    if (j.context?.generator || j.verb === 'smart') for (const axis of project.space.axes) contextAxes.add(axis.id);
  }
  const extraAxes = [...contextAxes].sort();
  const candidates = !seeds.size && newSamples.size ? allSamples.filter(s => newSamples.has(s.key))
    : allSamples.filter(s => newSamples.has(s.key) || someIn(changedParts, p => hasOcc(s, p)) || impactedJoinObjs.some(j => {
      const guards = joinWhens(j);
      return (!guards.length || guards.some(w => whenMatches(w, s.params))) && someIn(joinDirectParts.get(j.id) ?? [], p => hasOcc(s, p));
    }));
  const pool = candidates.length ? candidates : allSamples.slice(0, 1);
  const bySig = new Map<string, Sample>();
  const preferred = new Set(project.checkSamples.values());
  for (const s of [...pool].sort((a, b) => Number(preferred.has(b)) - Number(preferred.has(a)) || Number(newSamples.has(b.key)) - Number(newSamples.has(a.key)))) {
    const partsSig: string[] = [];
    for (const id of nearbyOccs) if (hasOcc(s, id)) {
      const seat = s.seat(id), base = project.occ.get(id);
      partsSig.push(seat === base ? id : `${id}@${seat ? JSON.stringify(seat.world) : 'none'}`);
    }
    const sig = `${whenGuards.map(w => whenMatches(w, s.params) ? '1' : '0').join('')}|${extraAxes.map(a => `${a}=${String(s.params[a] ?? '')}`).join(',')}|${partsSig.join(',')}`;
    if (!bySig.has(sig)) bySig.set(sig, s);
  }
  const impactedSamples = [...bySig.values()];
  const kept = new Set(impactedSamples.map(s => s.key));
  const allByKey = new Map(allSamples.map(s => [s.key, s]));
  for (const family of new Set(opts.forceFamilies ?? [])) if (!impactedSamples.some(s => s.family === family)) {
    const pick = allByKey.get(project.checkSamples.get(family)?.key ?? '') ?? allSamples.find(s => s.family === family);
    if (!pick) return full('open-failure-family-missing');
    kept.add(pick.key);
    impactedSamples.push(pick);
  }
  for (const key of new Set(opts.forceSamples ?? [])) {
    const pick = allByKey.get(key);
    if (!pick) return full('open-failure-sample-missing');
    if (!kept.has(key)) {
      kept.add(key);
      impactedSamples.push(pick);
    }
  }
  for (const id of linkedJoins) impactedJoins.add(id);
  const activates = (s: Sample, j: Join, parts: ReadonlySet<string>): boolean => {
    const guards = joinWhens(j);
    return (!guards.length || guards.some(w => whenMatches(w, s.params))) && someIn(parts, p => hasOcc(s, p));
  };
  for (const id of impactedJoins) {
    const j = byIdAfter.get(id);
    if (!j || isRest(j)) continue;
    const parts = unitPartsOf(id);
    if (!parts.size) return full('join-activation-unknown');
    if (impactedSamples.some(s => activates(s, j, parts))) continue;
    const active = allSamples.filter(s => activates(s, j, parts));
    const pick = active.find(s => preferred.has(s)) ?? active[0];
    if (pick && !kept.has(pick.key)) {
      kept.add(pick.key);
      impactedSamples.push(pick);
    }
  }
  for (const family of new Set(impactedSamples.map(s => s.family))) {
    const canonical = project.checkSamples.get(family);
    const member = canonical ? allByKey.get(canonical.key) : undefined;
    if (member && !kept.has(member.key)) {
      kept.add(member.key);
      impactedSamples.push(member);
    }
  }
  if (impactedSamples.length >= allSamples.length && impactedJoins.size >= allJoins.length) return full('scope-covers-all');
  return scopedImpact({ reason, joins: impactedJoins, graphJoins, spatialJoins, samples: impactedSamples, totalJoins: allJoins.length, totalBuilds: allSamples.length });
}

export function scopedImpact(impact: Omit<AuthoringScope, 'mode' | 'families' | 'report'>): AuthoringScope {
  const { reason, joins, graphJoins, spatialJoins, samples, totalJoins, totalBuilds } = impact;
  return {
    ...impact, mode: 'scoped', families: new Set(samples.map(s => s.family)),
    report: () => ({ mode: 'scoped', reason, impactedJoins: joins.size, totalJoins, impactedBuilds: samples.length, totalBuilds, graphJoins: graphJoins.size, spatialJoins: spatialJoins.size, joins: [...joins].sort(), builds: samples.map(s => s.label) }),
  };
}
