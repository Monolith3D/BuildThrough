import fs from 'node:fs';
import path from 'node:path';
import '../builder_contexts.ts';
import { datasetDocument } from '../dataset_documents.ts';
import { frameCopies } from './camera_check.ts';
import { type CameraSlot, type CompileResult, type CopyLayoutEntry, type StepViewMeta, builderBeatMs, compileGraph, layoutCopyGrids, partNamesOf } from './compile.ts';
import { type CopyContext, type CopyOffence, copyContext, effectiveCopyContext, validateCopy, validateCopyString } from './copy.ts';
import type { modelInvariants } from './invariants.ts';
import { type Graph, type Join, type Problem, type Ref, type ResolvedCamera, type Selector, baseRefs, cameraOf, isRest, isVarRef, physicalOf, presentationOf, resolvedCamera, reverseAuthoringProblems } from './model.ts';
import { occTable, sharingParts } from './part_set.ts';
import { type Project, type Sample, BUILDER_ROOT, guideSamples, sampleHasOccurrence } from './project.ts';
import { type GraphModel, type Instance, type MechanicsModel, type SampleModel, looseInstanceProblems, resolveSelector, stateMove, structure, suppliedFormOf } from './resolve.ts';
import { type AuthoringScope, graphDiff, scopedImpact } from './scope.ts';
import { graphAt, graphText, readSequenceRevision, storePaths } from './store.ts';
import { atomicWriteFile, into, isRecord, pushTo, sha256 } from './util.ts';
import { referencesOf, resolveMechanics } from './vars.ts';
import { type ViewEntry, applyStepViews, coverTileProblems } from './views.ts';
const { resolveStepFocus } = await import('../../core/view-link.js');

type Json = Record<string, unknown>;
export const PATCH_CACHE_FORMAT = 'monolith-patch-cache-v2';
export const maxPatchSamples = (total: number, sameMech: boolean): number => Math.max(64, Math.floor(total * (sameMech ? 0.5 : 0.4)));
const VIEW_PROBLEM_CODES = new Set(['CAMERA_LINK_INVALID', 'VIEW_NOT_GIZMO', 'VIEW_NOT_LEVEL', 'CAMERA_WITHOUT_VIEW', 'COVER_NOT_ADMITTED', 'COVER_NOT_SQUARE']);
const NON_STEP_VERBS = new Set(['smart', 'tool', 'given', 'reference']);
const NON_PATCHABLE_VERBS = new Set(['smart', 'tool', 'given', 'reference', 'state']);
export type PatchSequenceSource = 'served' | 'store';
export const supportsPatchCache = (samples: readonly Sample[]): boolean => new Set(samples.map(s => s.family)).size === samples.length;

export interface PatchCache {
  format: typeof PATCH_CACHE_FORMAT;
  rev: number;
  graphSha: string | null;
  sequenceSha: string;
  contentHash: string;
  directionalHash: string;
  partNameScope: string[]
  reportSteps: CompileResult['steps'];
  copyLayouts: CopyLayoutEntry[];
  stageLabels: Record<string, string>;
  divergentAxes: Record<string, string[]>
  stepViews: StepViewMeta[];
  cameraSlots: CameraSlot[];
  resolvedCameras: Record<string, ResolvedCamera>
  baseErrors: Problem[];
  baseWarnings: Problem[];
  untitled: Problem[];
  checkedErrors: Problem[];
  checkedWarnings: Problem[];
  loose: Problem[];
  stats: CompileResult['stats']
  samples?: Record<string, string>
}
export interface PatchChecked {
  model: GraphModel;
  problems: Problem[];
  errors: Problem[];
  warnings: Problem[];
  raw: Problem[];
  kept: { invariants?: ReturnType<typeof modelInvariants> }
}
export interface PatchGuide {
  checked: PatchChecked;
  compiled: Omit<CompileResult, 'doc'>;
  text: string;
  partNames: Record<string, string>;
  copy: CopyContext;
  copyViews: Record<string, number[]>;
  offences: CopyOffence[];
  forward: Problem[];
  loose: Problem[]
}
export interface PatchDeps {
  checkSamples: (graph: Graph, samples: Sample[], joins: ReadonlySet<string>, shared?: { base: MechanicsModel; text: string }) => { checked: PatchChecked; base: MechanicsModel; text: string }
  validateSequence: (doc: unknown) => Promise<{ ok: boolean; problems: string[] }>
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const sameStrings = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
const servedSequenceFile = (dataset: string): string => process.env['JOINS_SEQUENCE_DIR'] ? path.join(process.env['JOINS_SEQUENCE_DIR'], `${dataset}.json`) : datasetDocument(BUILDER_ROOT, dataset, 'sequence');
const patchSequenceFile = (dataset: string, source: PatchSequenceSource = 'served'): string => source === 'store' ? storePaths(dataset).sequence : servedSequenceFile(dataset);
const spliceProblems = (cached: readonly Problem[], fresh: readonly Problem[], joins: ReadonlySet<string>, skip?: (p: Problem) => boolean, keepSample = false): Problem[] => [
  ...cached.filter(p => (!(p.join && joins.has(p.join)) || (keepSample && !!p.sample)) && !(skip && skip(p))),
  ...fresh.filter(p => !!p.join && joins.has(p.join) && !(keepSample && !!p.sample)),
];
const sampleHashes = (samples: readonly Sample[]): Record<string, string> => Object.fromEntries(samples.map(s => [s.key, s.seatsHash]));
const sameSamples = (cached: Record<string, string> | undefined, samples: readonly Sample[]): boolean =>
  isRecord(cached) && Object.keys(cached).length === samples.length && samples.every(s => cached[s.key] === s.seatsHash);
const sameProblems = (a: readonly Problem[], b: readonly Problem[], keep: (p: Problem) => boolean): boolean => {
  const sig = (list: readonly Problem[]): string[] => list.filter(keep).map(p => JSON.stringify(p)).sort();
  return sameStrings(sig(a), sig(b));
};
function cameraDependents(graphs: readonly Graph[], roots: ReadonlySet<string>): Set<string> {
  const linked = new Set(roots);
  for (let grew = true; grew;) {
    grew = false;
    for (const g of graphs) for (const j of g.joins) {
      const source = cameraOf(g, j)?.orientationLink?.join;
      if (!linked.has(j.id) && source !== undefined && linked.has(source)) {
        linked.add(j.id);
        grew = true;
      }
    }
  }
  for (const id of roots) linked.delete(id);
  return linked;
}

export function readPatchCache(dataset: string): PatchCache | null {
  try {
    const raw = JSON.parse(fs.readFileSync(storePaths(dataset).patchCache, 'utf8')) as unknown;
    if (!isRecord(raw) || raw['format'] !== PATCH_CACHE_FORMAT || typeof raw['rev'] !== 'number' || typeof raw['sequenceSha'] !== 'string') return null;
    if (!['reportSteps', 'copyLayouts', 'stepViews', 'cameraSlots', 'partNameScope'].every(k => Array.isArray(raw[k]))) return null;
    if (!['stageLabels', 'divergentAxes', 'resolvedCameras'].every(k => isRecord(raw[k]))) return null;
    return raw as unknown as PatchCache;
  } catch { return null; }
}

export const writePatchCache = (dataset: string, cache: PatchCache): void => {
  atomicWriteFile(storePaths(dataset).patchCache, JSON.stringify(cache));
};

export function buildPatchCache(project: Project, graph: Graph, graphSha: string | null, doc: Json, guide: PatchGuide, sequenceSha?: string): PatchCache {
  const timelines = (((doc['seq'] ?? {}) as Json)['stageTimelines'] ?? {}) as Record<string, Json>;
  const stageLabels = Object.fromEntries(Object.entries(timelines).map(([id, tl]) => [id, String(tl['label'] ?? id)]));
  const resolvedCameras: Record<string, ResolvedCamera> = {};
  const scopeNames = new Set<string>();
  for (const j of guide.checked.model.graph.joins) {
    const cam = resolvedCamera(cameraOf(guide.checked.model.graph, j));
    if (cam) resolvedCameras[j.id] = cam;
  }
  for (const sm of guide.checked.model.samples) for (const id of sm.owner.keys()) {
    const name = project.occ.get(id)?.name;
    if (name !== undefined) scopeNames.add(name);
  }
  return {
    format: PATCH_CACHE_FORMAT, rev: graph.rev, graphSha, sequenceSha: sequenceSha ?? sha256(graphText({ ...doc, _rev: graph.rev })),
    contentHash: project.contentHash, directionalHash: project.directionalHash ?? '', partNameScope: [...scopeNames],
    reportSteps: guide.compiled.steps, copyLayouts: guide.compiled.copyLayouts, stageLabels, divergentAxes: guide.compiled.divergentAxes ?? {},
    stepViews: guide.compiled.stepViews ?? [], cameraSlots: guide.compiled.cameraSlots, resolvedCameras,
    baseErrors: guide.compiled.errors.filter(p => !VIEW_PROBLEM_CODES.has(p.code)), baseWarnings: guide.compiled.warnings.filter(p => !VIEW_PROBLEM_CODES.has(p.code)),
    untitled: guide.compiled.untitled, checkedErrors: guide.checked.errors, checkedWarnings: guide.checked.warnings, loose: guide.loose, stats: guide.compiled.stats,
    samples: sampleHashes(guideSamples(project, graph.covers)),
  };
}

const conditionAxesOf = (graph: Graph): string[] => [...new Set(graph.joins.flatMap(j => Object.keys(j.motion?.when ?? {})))].sort();
const hasViewVarRef = (cam: ReturnType<typeof cameraOf>): boolean =>
  !!cam && (isVarRef(cam.view) || (!!cam.cover && isVarRef(cam.cover.view)) || Object.values(cam.heads ?? {}).some(h => isVarRef(h.view)));

export function canPatchSequence(beforeGraph: Graph, afterGraph: Graph, scopeJoins: ReadonlySet<string>): { ok: true; directJoins: Set<string>; continuedJoins: Set<string>; sameMech: boolean; textOrViewOnly: boolean } | { ok: false } {
  const sameTop = ([
    [beforeGraph.covers, afterGraph.covers], [beforeGraph.acceptances, afterGraph.acceptances], [beforeGraph.positions, afterGraph.positions],
    [beforeGraph.presentation?.title, afterGraph.presentation?.title], [beforeGraph.presentation?.home, afterGraph.presentation?.home],
    [beforeGraph.presentation?.chapterOrder, afterGraph.presentation?.chapterOrder], [beforeGraph.presentation?.chapters, afterGraph.presentation?.chapters],
    [beforeGraph.presentation?.openUnits, afterGraph.presentation?.openUnits],
  ] as const).every(([a, b]) => sameJson(a, b));
  if (!sameTop || beforeGraph.joins.length !== afterGraph.joins.length || beforeGraph.joins.some((j, i) => j.id !== afterGraph.joins[i]?.id)) return { ok: false };
  const beforeMech = resolveMechanics(beforeGraph).graph, afterMech = resolveMechanics(afterGraph).graph;
  if (!sameStrings(conditionAxesOf(beforeMech), conditionAxesOf(afterMech))) return { ok: false };
  const stBefore = structure(beforeMech), stAfter = structure(afterMech);
  if (!sameStrings(stBefore.walk, stAfter.walk) || stBefore.walk.some(id => stBefore.chapterOf.get(id) !== stAfter.chapterOf.get(id) || stBefore.chainStart.get(id) !== stAfter.chainStart.get(id))) return { ok: false };
  const diff = graphDiff(beforeGraph, afterGraph);
  if (diff.global) return { ok: false };
  const directJoins = new Set<string>(diff.joins);
  const bVars = beforeGraph.vars ?? {};
  const aVars = afterGraph.vars ?? {};
  const changedVars = new Set([...Object.keys(bVars), ...Object.keys(aVars)].filter(k => !sameJson(bVars[k], aVars[k])));
  if (changedVars.size) for (const r of [...referencesOf(beforeGraph), ...referencesOf(afterGraph)]) if (changedVars.has(r.name)) directJoins.add(r.join);
  if (!directJoins.size || [...directJoins].some(id => !scopeJoins.has(id))) return { ok: false };
  const bById = new Map(beforeMech.joins.map(j => [j.id, j]));
  const aById = new Map(afterMech.joins.map(j => [j.id, j]));
  for (const j of afterMech.joins) {
    if (isRest(j) || directJoins.has(j.id)) continue;
    const bj = bById.get(j.id);
    if (!bj || !sameJson(bj, j) || !sameJson(beforeGraph.presentation?.steps?.[j.id], afterGraph.presentation?.steps?.[j.id])) return { ok: false };
  }
  const continuedJoins = new Set<string>();
  for (const [id, step] of Object.entries(afterGraph.presentation?.steps ?? {})) if (step.continues) {
    continuedJoins.add(id);
    continuedJoins.add(step.continues);
  }
  const sameMech = sameJson(physicalOf(beforeMech), physicalOf(afterMech));
  let textOrViewOnly = sameMech;
  for (const id of directJoins) {
    const bj = bById.get(id), aj = aById.get(id);
    if (!bj || !aj || bj.verb !== aj.verb) return { ok: false };
    const sameJoin = sameJson(bj, aj);
    if (sameJoin) {
      if (NON_STEP_VERBS.has(bj.verb)) return { ok: false };
    } else {
      textOrViewOnly = false;
      if (NON_PATCHABLE_VERBS.has(bj.verb)) return { ok: false };
      if (bj.sets || aj.sets || bj.context || aj.context || bj.motion?.when || aj.motion?.when || (bj.operations?.length ?? 0) > 0 || (aj.operations?.length ?? 0) > 0) return { ok: false };
      if (!sameJson(bj.rests, aj.rests) || !sameJson(bj.workingFrame, aj.workingFrame) || (bj.name ?? null) !== (aj.name ?? null) || (bj.chapter ?? null) !== (aj.chapter ?? null) || !sameJson(bj.walk, aj.walk)) return { ok: false };
    }
    const bp = presentationOf(beforeGraph, id), ap = presentationOf(afterGraph, id);
    if ((bp.continues ?? null) !== (ap.continues ?? null) || !sameJson(bp.spacing, ap.spacing) || !sameJson(bp.layout, ap.layout)) return { ok: false };
    if (!sameJson(presentationOf(beforeMech, id).spacing, presentationOf(afterMech, id).spacing)) return { ok: false };
    if (textOrViewOnly) {
      const bc = cameraOf(beforeGraph, bj), ac = cameraOf(afterGraph, aj);
      const headKeys = new Set([...Object.keys(bc?.heads ?? {}), ...Object.keys(ac?.heads ?? {})]);
      const focusSame = sameJson(bc?.focus, ac?.focus) && sameJson(bc?.cover?.focus, ac?.cover?.focus)
        && [...headKeys].every(h => sameJson(bc?.heads?.[h]?.focus, ac?.heads?.[h]?.focus));
      if (!sameJson(bp.teaching, ap.teaching) || !sameJson(bp.labels, ap.labels) || !focusSame) textOrViewOnly = false;
    }
  }
  return { ok: true, directJoins, continuedJoins, sameMech, textOrViewOnly };
}

const barePartOf = (target: string): string | null => {
  if (!target.startsWith('occ|')) return null;
  const cut = target.indexOf('#build:');
  return cut < 0 ? target.slice(4) : target.slice(4, cut);
};

function collectDirectParts(
  project: Project, beforeGraph: Graph, afterGraph: Graph, allSamples: readonly Sample[], directJoins: ReadonlySet<string>, servedDoc: Json, cache: PatchCache,
): Set<string> | null {
  const parts = new Set<string>();
  const addSelector = (graph: Graph, sel: Selector): void => {
    for (const s of allSamples) for (const id of resolveSelector(project, graph, s, sel)) parts.add(id);
    if (sel.seatedIn) addSelector(graph, sel.seatedIn);
    for (const sub of [...(sel.with ?? []), ...(sel.supplied ?? [])]) addSelector(graph, sub);
  };
  for (const raw of [beforeGraph, afterGraph]) {
    const graph = resolveMechanics(raw).graph;
    const byId = new Map<string, Join>(graph.joins.map(j => [j.id, j]));
    const seen = new Set<string>();
    const walkJoin = (id: string): boolean => {
      if (seen.has(id)) return true;
      seen.add(id);
      const j = byId.get(id);
      if (!j || isRest(j) || j.context?.generator || j.verb === 'smart' || j.verb === 'tool') return false;
      const isDirect = directJoins.has(id);
      if (isDirect && (j.verb === 'state' || j.motion?.when)) return false;
      if (j.motion?.through) addSelector(graph, j.motion.through);
      if (j.motion?.pivot) addSelector(graph, j.motion.pivot.part);
      for (const ref of baseRefs(j)) {
        if ('part' in ref) addSelector(graph, ref.part);
        else if (!walkJoin(ref.result)) return false;
      }
      for (const sel of j.parts ?? []) addSelector(graph, sel);
      for (const input of j.inputs ?? []) {
        if (input.part) addSelector(graph, input.part);
        for (const sel of input.stack ?? []) addSelector(graph, sel);
        if (input.result && !walkJoin(input.result)) return false;
      }
      if (isDirect) {
        const cam = cameraOf(graph, j);
        const refs = [...(cam?.focus ?? []), ...(cam?.cover?.focus ?? []), ...Object.values(cam?.heads ?? {}).flatMap(h => h.focus ?? [])];
        for (const ref of refs) {
          if ('part' in ref) addSelector(graph, ref.part);
          else if (!walkJoin(ref.result)) return false;
        }
      }
      return true;
    };
    for (const id of directJoins) if (!walkJoin(id)) return null;
  }
  const timelines = (((servedDoc['seq'] ?? {}) as Json)['stageTimelines'] ?? {}) as Record<string, Json>;
  const directStepKeys = new Set(cache.stepViews.filter(v => directJoins.has(v.join)).map(v => v.key));
  for (const tl of Object.values(timelines)) for (const seg of (tl['segments'] as Json[] | undefined) ?? []) {
    if (!directStepKeys.has(String(seg['stepKey'] ?? ''))) continue;
    const vis = (((seg['bridgeBefore'] ?? {}) as Json)['visibility'] ?? {}) as Json;
    for (const k of [...((vis['reveal'] as string[] | undefined) ?? []), ...((vis['hide'] as string[] | undefined) ?? [])]) {
      const bare = barePartOf(k);
      if (bare) parts.add(bare);
    }
    for (const t of (seg['tracks'] as Json[] | undefined) ?? []) if (typeof t['target'] === 'string') {
      const bare = barePartOf(t['target']);
      if (bare) parts.add(bare);
    }
  }
  return parts.size ? parts : null;
}

function expandPatchSamples(
  project: Project, beforeGraph: Graph, afterGraph: Graph, allSamples: readonly Sample[], scope: AuthoringScope, servedDoc: Json, cache: PatchCache,
  directJoins: ReadonlySet<string>, spliceJoins: ReadonlySet<string>, sameMech: boolean, textOrViewOnly: boolean,
): { samples: Sample[]; completeActiveSlice: boolean } | null {
  const afterById = new Map(afterGraph.joins.map(j => [j.id, j]));
  const hasInspectOrPrepare = [...directJoins].some(id => {
    const v = afterById.get(id)?.verb;
    return v === 'inspect' || v === 'prepare';
  });
  const minimalPresentation = textOrViewOnly && !hasInspectOrPrepare;
  const seedFromScope = scope.mode === 'scoped' && !minimalPresentation;
  const picked = new Set(seedFromScope ? scope.samples.map(s => s.key) : []);
  const touchedAxes = new Set<string>();
  const byLabel = new Map(allSamples.map(s => [s.label, s]));
  const scopeKeys = new Set(scope.samples.map(s => s.key));
  for (const r of cache.reportSteps) {
    if (!spliceJoins.has(r.join) || !r.samples.length) continue;
    if (r.samples.some(label => { const s = byLabel.get(label); return !!s && picked.has(s.key); })) continue;
    const candidates = r.samples.map(label => byLabel.get(label)).filter((s): s is Sample => !!s);
    const hit = candidates.find(s => scopeKeys.has(s.key)) ?? candidates[0];
    if (hit) picked.add(hit.key);
  }
  const directTargets = new Set<string>();
  const addPart = (target: string): void => {
    const bare = barePartOf(target);
    if (!bare) return;
    directTargets.add(bare);
    for (const axis of cache.divergentAxes[bare] ?? []) touchedAxes.add(axis);
  };
  const timelines = (((servedDoc['seq'] ?? {}) as Json)['stageTimelines'] ?? {}) as Record<string, Json>;
  const directStepKeys = new Set(cache.stepViews.filter(v => directJoins.has(v.join)).map(v => v.key));
  for (const tl of Object.values(timelines)) for (const seg of (tl['segments'] as Json[] | undefined) ?? []) {
    if (!directStepKeys.has(String(seg['stepKey'] ?? ''))) continue;
    const vis = (((seg['bridgeBefore'] ?? {}) as Json)['visibility'] ?? {}) as Json;
    for (const k of [...((vis['reveal'] as string[] | undefined) ?? []), ...((vis['hide'] as string[] | undefined) ?? [])]) addPart(k);
    for (const t of (seg['tracks'] as Json[] | undefined) ?? []) if (typeof t['target'] === 'string') addPart(t['target']);
  }
  if (minimalPresentation && directTargets.size) {
    const currentSamples = (): Sample[] => allSamples.filter(s => picked.has(s.key));
    for (const bare of directTargets) {
      if (currentSamples().some(s => sampleHasOccurrence(s, bare))) continue;
      const hit = allSamples.find(s => scopeKeys.has(s.key) && sampleHasOccurrence(s, bare)) ?? allSamples.find(s => sampleHasOccurrence(s, bare));
      if (hit) picked.add(hit.key);
    }
  }
  if (touchedAxes.size) {
    const axes = [...touchedAxes].sort();
    const seen = new Set<string>();
    const tupleOf = (s: Sample): string => axes.map(a => String(s.params[a] ?? '')).join('\0');
    for (const s of allSamples) if (picked.has(s.key)) seen.add(tupleOf(s));
    for (const s of allSamples) {
      const t = tupleOf(s);
      if (!seen.has(t)) {
        seen.add(t);
        picked.add(s.key);
      }
    }
  }
  if (!picked.size && scope.samples.length) picked.add((scope.samples[0] as Sample).key);
  const ordered = allSamples.filter(s => picked.has(s.key));
  if (!ordered.length) return null;
  if (ordered.length >= allSamples.length) return { samples: ordered, completeActiveSlice: true };
  if (!sameMech) {
    const directParts = collectDirectParts(project, beforeGraph, afterGraph, allSamples, directJoins, servedDoc, cache);
    if (directParts) {
      const slicePicked = new Set(picked);
      const cachedLabels = new Set<string>();
      for (const list of [cache.baseErrors, cache.baseWarnings, cache.checkedErrors, cache.checkedWarnings, cache.loose]) {
        for (const p of list) if (p.join && spliceJoins.has(p.join) && p.sample) cachedLabels.add(p.sample);
      }
      for (const s of allSamples) {
        if (slicePicked.has(s.key)) continue;
        if (cachedLabels.has(s.label)) {
          slicePicked.add(s.key);
          continue;
        }
        for (const id of directParts) if (sampleHasOccurrence(s, id)) {
          slicePicked.add(s.key);
          break;
        }
      }
      const slice = allSamples.filter(s => slicePicked.has(s.key));
      if (slice.length > 0 && slice.length < allSamples.length && slice.length <= maxPatchSamples(allSamples.length, false)) {
        return { samples: slice, completeActiveSlice: true };
      }
    }
    return allSamples.length <= maxPatchSamples(allSamples.length, false) ? { samples: [...allSamples], completeActiveSlice: true } : null;
  }
  return ordered.length > maxPatchSamples(allSamples.length, true) ? null : { samples: ordered, completeActiveSlice: false };
}

const instanceSig = (inst: Instance): unknown => ({
  id: inst.id, origin: inst.origin, startParts: inst.startParts, baseParts: inst.baseParts, partsAfter: inst.partsAfter,
  arrivals: inst.arrivals.map(a => ({ input: a.input, unit: a.unit, isUnit: a.kind === 'unit', state: stateMove(a), occ: a.occ, order: a.order, sub: a.sub })),
});

function checkMechanicalInvariants(beforeModel: GraphModel, afterModel: GraphModel, directJoins: ReadonlySet<string>): boolean {
  if (beforeModel.steps.length !== afterModel.steps.length || beforeModel.samples.length !== afterModel.samples.length) return false;
  for (let i = 0; i < beforeModel.steps.length; i++) {
    const bs = beforeModel.steps[i], as = afterModel.steps[i];
    if (!bs || !as || bs.key !== as.key || bs.join !== as.join || bs.kind !== as.kind || bs.cls !== as.cls || bs.stage !== as.stage) return false;
  }
  for (let si = 0; si < beforeModel.samples.length; si++) {
    const bm = beforeModel.samples[si] as SampleModel, am = afterModel.samples[si] as SampleModel;
    if (bm.sample.key !== am.sample.key) return false;
    for (const id of directJoins) {
      const bn = bm.nodes.get(id), an = am.nodes.get(id);
      if (!!bn?.exists !== !!an?.exists) return false;
      if (!bn || !an) continue;
      if (bn.instances.length !== an.instances.length) return false;
      for (let k = 0; k < bn.instances.length; k++) {
        const bi = bn.instances[k] as Instance, ai = an.instances[k] as Instance;
        if (!sameJson(instanceSig(bi), instanceSig(ai)) || !sameJson(bm.frames.get(bi.id), am.frames.get(ai.id))) return false;
      }
      if (!sameJson([...(bm.posesAfter.get(id)?.entries() ?? [])], [...(am.posesAfter.get(id)?.entries() ?? [])])) return false;
      if (!sameJson([...(bm.rotationsAfter?.get(id)?.entries() ?? [])], [...(am.rotationsAfter?.get(id)?.entries() ?? [])])) return false;
      if (!sameJson(bm.copies.classes.get(id) ?? null, am.copies.classes.get(id) ?? null)) return false;
      for (const step of beforeModel.steps) if (step.join === id && ((bm.states.get(step.key)?.represented?.length ?? 0) > 0 || (am.states.get(step.key)?.represented?.length ?? 0) > 0)) return false;
    }
    for (const [id, bn] of bm.nodes) if (isRest(bn.join)) {
      const an = am.nodes.get(id);
      if (!an || !sameJson(bn.instances.map(instanceSig), an.instances.map(instanceSig))) return false;
    }
  }
  return true;
}

const stripViewFields = (step: Json, coverFocus: boolean): Json => {
  const out = structuredClone(step);
  delete out['orientationLink'];
  delete out['views'];
  delete out['isStageThumbnail'];
  if (coverFocus && isRecord(out['cover'])) delete (out['cover'] as Json)['views']; else delete out['cover'];
  return out;
};
const stripSegTransient = (seg: Json): Json => {
  const { focusEffective: _f, ...rest } = seg;
  return rest;
};
const splitSets = (seg: Json, units: boolean): Json[] => ((seg['sets'] as Json[] | undefined) ?? []).filter(s => String(s['id'] ?? '').startsWith('unit_') === units);
const deltaSet = (served: readonly string[], before: readonly string[], after: readonly string[]): Set<string> => {
  const bSet = new Set(before);
  const aSet = new Set(after);
  const next = new Set(served);
  for (const k of bSet) if (!aSet.has(k)) next.delete(k);
  for (const k of aSet) if (!bSet.has(k)) next.add(k);
  return next;
};
function mergeBridgeVisibility(servedSeg: Json, beforeSeg: Json, afterSeg: Json): { reveal: string[]; hide: string[] } {
  const visOf = (seg: Json) => {
    const v = (((seg['bridgeBefore'] ?? {}) as Json)['visibility'] ?? {}) as Json;
    return { reveal: (v['reveal'] as string[] | undefined) ?? [], hide: (v['hide'] as string[] | undefined) ?? [] };
  };
  const s = visOf(servedSeg);
  const b = visOf(beforeSeg);
  const a = visOf(afterSeg);
  if (sameStrings(b.reveal, a.reveal) && sameStrings(b.hide, a.hide)) return { reveal: [...s.reveal], hide: [...s.hide] };
  const nextRev = deltaSet(s.reveal, b.reveal, a.reveal);
  const nextHide = deltaSet(s.hide, b.hide, a.hide);
  for (const k of nextRev) nextHide.delete(k);
  return { reveal: [...nextRev].sort(), hide: [...nextHide].sort() };
}

function patchInitialPose(servedPose: Record<string, number[]>, beforePose: Record<string, number[]>, afterPose: Record<string, number[]>): Record<string, number[]> | null {
  if (sameJson(beforePose, afterPose)) return servedPose;
  const bKeys = Object.keys(beforePose);
  const aKeys = Object.keys(afterPose);
  const sKeys = Object.keys(servedPose);
  if (sameStrings(bKeys, aKeys)) {
    const next: Record<string, number[]> = { ...servedPose };
    for (const k of aKeys) if (!sameJson(beforePose[k], afterPose[k])) {
      if (!(k in next)) return null;
      next[k] = [...(afterPose[k] as number[])];
    }
    return next;
  }
  let lo = 0;
  let hiB = bKeys.length;
  let hiA = aKeys.length;
  while (lo < bKeys.length && lo < aKeys.length && bKeys[lo] === aKeys[lo] && sameJson(beforePose[bKeys[lo] as string], afterPose[aKeys[lo] as string])) lo++;
  while (hiB > lo && hiA > lo && bKeys[hiB - 1] === aKeys[hiA - 1] && sameJson(beforePose[bKeys[hiB - 1] as string], afterPose[aKeys[hiA - 1] as string])) {
    hiB--;
    hiA--;
  }
  const bSlice = bKeys.slice(lo, hiB), aSlice = aKeys.slice(lo, hiA);
  let pos = -1;
  if (bSlice.length) {
    for (let i = 0; i <= sKeys.length - bSlice.length; i++) if (bSlice.every((k, j) => sKeys[i + j] === k)) {
      pos = i;
      break;
    }
    if (pos < 0) return null;
  } else {
    const prevKey = lo > 0 ? bKeys[lo - 1] : undefined;
    const nextKey = hiB < bKeys.length ? bKeys[hiB] : undefined;
    const prevPos = prevKey !== undefined ? sKeys.indexOf(prevKey) : -1;
    const nextPos = nextKey !== undefined ? sKeys.indexOf(nextKey) : sKeys.length;
    if ((prevKey !== undefined && prevPos < 0) || (nextKey !== undefined && nextPos < 0) || prevPos + 1 !== nextPos) return null;
    pos = nextPos;
  }
  const out: Record<string, number[]> = {};
  for (let i = 0; i < pos; i++) {
    const k = sKeys[i] as string;
    out[k] = [...(servedPose[k] as number[])];
  }
  for (const k of aSlice) out[k] = [...(afterPose[k] as number[])];
  for (let i = pos + bSlice.length; i < sKeys.length; i++) {
    const k = sKeys[i] as string;
    if (!(k in out)) out[k] = [...(servedPose[k] as number[])];
  }
  return out;
}

function focusChangedSafe(project: Project, beforeGraph: Graph, afterGraph: Graph, allSamples: readonly Sample[], patchSamples: readonly Sample[], joinId: string, divergentAxes: Record<string, string[]>, completeActiveSlice = false): { ok: boolean; mainChanged: boolean; coverChanged: boolean; teachingChanged: boolean; changedHeads: Set<string> } {
  const joinIn = (g: Graph): Join | undefined => g.joins.find(j => j.id === joinId);
  const bj = joinIn(beforeGraph), aj = joinIn(afterGraph);
  const bc = bj ? cameraOf(beforeGraph, bj) : undefined, ac = aj ? cameraOf(afterGraph, aj) : undefined;
  const mainChanged = !sameJson(bc?.focus, ac?.focus);
  const coverChanged = !sameJson(bc?.cover?.focus, ac?.cover?.focus);
  const headKeys = new Set([...Object.keys(bc?.heads ?? {}), ...Object.keys(ac?.heads ?? {})]);
  const changedHeads = new Set([...headKeys].filter(h => !sameJson(bc?.heads?.[h]?.focus, ac?.heads?.[h]?.focus)));
  const teachingChanged = !sameJson(presentationOf(beforeGraph, joinId).teaching, presentationOf(afterGraph, joinId).teaching);
  if (patchSamples.length >= allSamples.length || completeActiveSlice) return { ok: true, mainChanged, coverChanged, teachingChanged, changedHeads };
  if ((bj?.context || aj?.context) && (mainChanged || coverChanged || changedHeads.size > 0 || teachingChanged)) return { ok: false, mainChanged, coverChanged, teachingChanged, changedHeads };
  const everyBuildAlike = (refs: Ref[] | null | undefined): boolean => (refs ?? []).every(ref => {
    if ('result' in ref) return false;
    const [first, ...rest] = allSamples.map(s => resolveSelector(project, afterGraph, s, ref.part).filter(id => sampleHasOccurrence(s, id)).sort());
    return !!first?.length && first.every(id => !divergentAxes[id]?.length) && rest.every(ids => sameStrings(ids, first));
  });
  const ok = (!(mainChanged || teachingChanged) || everyBuildAlike(ac?.focus)) && (!(coverChanged || teachingChanged) || everyBuildAlike(ac?.cover?.focus))
    && [...(teachingChanged ? headKeys : changedHeads)].every(h => everyBuildAlike(ac?.heads?.[h]?.focus));
  return { ok, mainChanged, coverChanged, teachingChanged, changedHeads };
}

function contiguousSpan(metas: readonly StepViewMeta[], joinId: string): { start: number; end: number; stage: string } | null {
  let start = -1;
  let end = -1;
  let stage = '';
  for (let i = 0; i < metas.length; i++) {
    const m = metas[i] as StepViewMeta;
    if (m.join !== joinId) continue;
    if (start < 0) {
      start = i;
      end = i + 1;
      stage = m.stage;
    }
    else if (i === end && m.stage === stage) end = i + 1;
    else return null;
  }
  return start < 0 ? null : { start, end, stage };
}

function resetCopyGridRecord(record: Json, entry: CopyLayoutEntry): void {
  if (record['kind'] !== undefined || record['destinations'] !== undefined) return;
  const standsFor = record['standsFor'];
  for (const k of Object.keys(record)) delete record[k];
  Object.assign(record, { id: entry.id, sourceTarget: `set|${entry.id}`, createdAtStepKey: entry.step, copies: entry.copies, offset: [...entry.grid.offset], columns: entry.grid.columns, rowOffset: [...entry.grid.rowOffset], slot: 1, ...(standsFor !== undefined ? { standsFor } : {}) });
}

export function compileJoinsPatch(args: {
  project: Project; beforeGraph: Graph; afterGraph: Graph; graphSha: string | null; servedDoc: Json; cache: PatchCache
  directJoins: ReadonlySet<string>; continuedJoins: ReadonlySet<string>; allSamples: readonly Sample[]; patchSamples: readonly Sample[]
  beforeModel: GraphModel; afterChecked: PatchChecked; beforeCompiled: CompileResult; afterCompiled: CompileResult
  completeActiveSlice?: boolean; textOrViewOnly?: boolean
}): { doc: Json; compiled: Omit<CompileResult, 'doc'>; copyViews: Record<string, number[]>; nextResolvedCameras: Record<string, ResolvedCamera>; spliceJoins: Set<string> } | null {
  const { project, beforeGraph, afterGraph, servedDoc, cache, directJoins, continuedJoins, allSamples, patchSamples, beforeModel, afterChecked, beforeCompiled, afterCompiled, completeActiveSlice = false, textOrViewOnly = false } = args;
  const afterResolvedGraph = afterChecked.model.graph;
  if (!sameJson(beforeCompiled.divergentAxes ?? {}, afterCompiled.divergentAxes ?? {})) return null;
  const dependents = cameraDependents([beforeGraph, afterGraph, beforeModel.graph, afterResolvedGraph], directJoins);
  const spliceJoins = new Set([...directJoins, ...dependents]);
  const resolvedById = (g: Graph): Map<string, ResolvedCamera | undefined> => new Map(g.joins.map(j => [j.id, resolvedCamera(cameraOf(g, j))]));
  const beforeCameras = resolvedById(beforeModel.graph);
  const afterCameras = resolvedById(afterResolvedGraph);
  if ([...new Set([...beforeCameras.keys(), ...afterCameras.keys()])].some(id => !spliceJoins.has(id) && !sameJson(beforeCameras.get(id), afterCameras.get(id)))) return null;

  const servedSeq = servedDoc['seq'] as Json;
  const servedSteps = servedSeq['steps'] as Json[];
  const servedTimelines = servedSeq['stageTimelines'] as Record<string, Json>;
  const stageOrder = servedSeq['stageOrder'] as string[];
  if (cache.stepViews.length !== servedSteps.length || servedSteps.some((s, i) => String(s?.['key'] ?? '') !== cache.stepViews[i]?.key)) return null;

  const beforeSeq = beforeCompiled.doc['seq'] as Json, afterSeq = afterCompiled.doc['seq'] as Json;
  const beforeSteps = beforeSeq['steps'] as Json[], afterSteps = afterSeq['steps'] as Json[];
  const beforeTimelines = beforeSeq['stageTimelines'] as Record<string, Json>;
  const afterTimelines = afterSeq['stageTimelines'] as Record<string, Json>;
  const beforeViews = beforeCompiled.stepViews ?? [], afterViews = afterCompiled.stepViews ?? [];
  const beforeStageOrder = (beforeSeq['stageOrder'] as string[] | undefined) ?? [];
  const afterStageOrder = (afterSeq['stageOrder'] as string[] | undefined) ?? [];
  if (beforeViews.length !== beforeSteps.length || afterViews.length !== afterSteps.length || !sameStrings(beforeStageOrder, afterStageOrder)) return null;
  let stagePos = 0;
  for (const sid of beforeStageOrder) {
    const found = stageOrder.indexOf(sid, stagePos);
    if (found < 0) return null;
    stagePos = found + 1;
  }

  const indexSegs = (timelines: Record<string, Json>): Map<string, { stage: string; index: number; seg: Json }> => {
    const out = new Map<string, { stage: string; index: number; seg: Json }>();
    for (const [stage, tl] of Object.entries(timelines)) ((tl['segments'] as Json[] | undefined) ?? []).forEach((seg, index) => {
      const k = String(seg['stepKey'] ?? '');
      if (!out.has(k)) out.set(k, { stage, index, seg });
    });
    return out;
  };
  const servedSegByKey = indexSegs(servedTimelines);
  const beforeSegByKey = indexSegs(beforeTimelines);
  const afterSegByKey = indexSegs(afterTimelines);
  for (const stageId of beforeStageOrder) {
    const bt = beforeTimelines[stageId], at = afterTimelines[stageId];
    if (!bt || !at || String(bt['label'] ?? '') !== String(at['label'] ?? '') || String(bt['label'] ?? '') !== (cache.stageLabels[stageId] ?? '')) return null;
    if (!sameJson(((bt['initial'] ?? {}) as Json)['visible'], ((at['initial'] ?? {}) as Json)['visible']) || !sameJson(bt['smartObjects'] ?? null, at['smartObjects'] ?? null) || !sameJson(bt['narrationDuplicates'] ?? null, at['narrationDuplicates'] ?? null)) return null;
  }

  const untouchedBefore = beforeViews.filter(v => !directJoins.has(v.join));
  const untouchedAfter = afterViews.filter(v => !directJoins.has(v.join));
  if (untouchedBefore.length !== untouchedAfter.length) return null;
  const bStepByKey = new Map(beforeSteps.map(s => [String(s['key']), s]));
  const aStepByKey = new Map(afterSteps.map(s => [String(s['key']), s]));
  for (let i = 0; i < untouchedBefore.length; i++) {
    const bv = untouchedBefore[i] as StepViewMeta, av = untouchedAfter[i] as StepViewMeta;
    const bs = bStepByKey.get(bv.key);
    const as = aStepByKey.get(av.key);
    const bSeg = beforeSegByKey.get(bv.key)?.seg;
    const aSeg = afterSegByKey.get(av.key)?.seg;
    if (bv.key !== av.key || bv.stage !== av.stage || bv.coverFocus !== av.coverFocus || !bs || !as || !bSeg || !aSeg) return null;
    if (!sameJson(stripViewFields(bs, !!bv.coverFocus), stripViewFields(as, !!av.coverFocus)) || !sameJson(stripSegTransient(bSeg), stripSegTransient(aSeg))) return null;
  }

  const copyFocus = (step: Json, src: Json): void => {
    if (src['focus'] !== undefined) step['focus'] = structuredClone(src['focus']);
    else delete step['focus'];
  };
  const mergeSegSets = (seg: Json, srcSeg: Json): void => {
    const kept = new Map<string, Json>();
    for (const u of [...splitSets(srcSeg, true), ...splitSets(seg, true)]) kept.set(String(u['id']), structuredClone(u));
    const merged = [...splitSets(seg, false), ...[...kept.values()].sort((x, y) => String(x['id']) < String(y['id']) ? -1 : String(x['id']) > String(y['id']) ? 1 : 0)];
    if (merged.length) seg['sets'] = merged; else delete seg['sets'];
  };
  type JoinPatch = { join: string; stage: string; served: { start: number; end: number }; segStart: number; segEnd: number; steps: Json[]; segs: Json[]; views: StepViewMeta[]; slots: CameraSlot[] };
  const joinPatches = new Map<string, JoinPatch>(), affectedStages = new Set<string>();

  for (const id of directJoins) {
    const sSpan = contiguousSpan(cache.stepViews, id);
    const bSpan = contiguousSpan(beforeViews, id);
    const aSpan = contiguousSpan(afterViews, id);
    if (!sSpan && !bSpan && !aSpan) continue;
    if (!sSpan || !bSpan || !aSpan || sSpan.stage !== bSpan.stage || sSpan.stage !== aSpan.stage) return null;
    const sKeys = cache.stepViews.slice(sSpan.start, sSpan.end).map(v => v.key);
    const bKeys = beforeViews.slice(bSpan.start, bSpan.end).map(v => v.key);
    if (!sameStrings(sKeys, bKeys) || (continuedJoins.has(id) && (aSpan.end - aSpan.start) !== (bSpan.end - bSpan.start))) return null;
    const focusInfo = focusChangedSafe(project, beforeGraph, afterGraph, allSamples, patchSamples, id, cache.divergentAxes, completeActiveSlice);
    if (!focusInfo.ok) return null;
    const afterJoin = afterGraph.joins.find(j => j.id === id);
    const heads = afterJoin ? cameraOf(afterGraph, afterJoin)?.heads : undefined;
    const sSeg0 = servedSegByKey.get(sKeys[0] as string);
    const sSegLast = servedSegByKey.get(sKeys[sKeys.length - 1] as string);
    if (!sSeg0 || !sSegLast || sSeg0.stage !== sSpan.stage || sSegLast.stage !== sSpan.stage || sSegLast.index - sSeg0.index + 1 !== sKeys.length) return null;

    const servedByK = new Map<string, { step: Json; seg: Json; meta: StepViewMeta }>();
    const beforeByK = new Map<string, { step: Json; seg: Json }>();
    for (let i = 0; i < sKeys.length; i++) {
      const k = sKeys[i] as string;
      const ss = servedSteps[sSpan.start + i] as Json;
      const bs = beforeSteps[bSpan.start + i] as Json;
      const sSeg = servedSegByKey.get(k)?.seg, bSeg = beforeSegByKey.get(k)?.seg;
      if (!sSeg || !bSeg || sSeg['durationMs'] !== bSeg['durationMs'] || !sameJson(sSeg['tracks'], bSeg['tracks']) || !sameJson(splitSets(sSeg, false), splitSets(bSeg, false)) || !sameJson(ss['scopedOperations'] ?? null, bs['scopedOperations'] ?? null) || !sameJson(ss['inspectionTargets'] ?? null, bs['inspectionTargets'] ?? null)) return null;
      for (const t of (sSeg['tracks'] as Json[] | undefined) ?? []) {
        const bare = typeof t['target'] === 'string' ? barePartOf(t['target']) : null;
        if (bare && !sameStrings(cache.divergentAxes[bare] ?? [], beforeCompiled.divergentAxes?.[bare] ?? [])) return null;
      }
      servedByK.set(k, { step: ss, seg: sSeg, meta: cache.stepViews[sSpan.start + i] as StepViewMeta });
      beforeByK.set(k, { step: bs, seg: bSeg });
    }

    const ownedTargets = new Set<string>();
    for (const sm of beforeModel.samples) for (const inst of sm.nodes.get(id)?.instances ?? []) {
      for (const p of [...inst.startParts, ...inst.partsAfter, ...inst.arrivals.flatMap(a => a.occ)]) ownedTargets.add(`occ|${p}`);
    }
    const bSeg0 = beforeByK.get(sKeys[0] as string)?.seg as Json;
    const sSegFirst = servedByK.get(sKeys[0] as string)?.seg as Json;
    const bVis0 = ((bSeg0['bridgeBefore'] as Json)?.['visibility'] ?? {}) as Json;
    const bVis0Set = new Set<string>([...((bVis0['reveal'] as string[] | undefined) ?? []), ...((bVis0['hide'] as string[] | undefined) ?? [])]);
    const patchedSteps: Json[] = [], patchedSegs: Json[] = [];
    const aViews = afterViews.slice(aSpan.start, aSpan.end);
    const aSlots = afterCompiled.cameraSlots.slice(aSpan.start, aSpan.end);

    for (let i = 0; i < aViews.length; i++) {
      const meta = aViews[i] as StepViewMeta;
      const k = meta.key;
      const rawStep = afterSteps[aSpan.start + i] as Json;
      const rawSeg = afterSegByKey.get(k)?.seg;
      if (!rawSeg) return null;
      const step = stripViewFields(rawStep, !!meta.coverFocus);
      const servedPair = servedByK.get(k);
      const firstPair = servedByK.get(sKeys[0] as string);
      const matchedServed = servedPair?.step;
      const address = `class${meta.cls + 1}:${meta.head}`;
      const ownFocus = meta.copies ? undefined : (heads?.[address] ?? (meta.head > 0 ? heads?.[String(meta.head)] : undefined))?.focus;
      const headChanged = focusInfo.changedHeads.has(address) || focusInfo.changedHeads.has(String(meta.head));
      const mainStale = (i === 0 || meta.head === 0) && !ownFocus && focusInfo.mainChanged;
      const keepServed = !completeActiveSlice && patchSamples.length < allSamples.length && !focusInfo.teachingChanged && !headChanged && !mainStale;
      const sameMeta = (src: StepViewMeta): boolean => src.cls === meta.cls && src.head === meta.head && src.follower === meta.follower && src.copies === meta.copies;
      const source = i === 0 ? firstPair : servedPair;
      if (keepServed && source && sameMeta(source.meta)) copyFocus(step, source.step);
      if (!focusInfo.coverChanged && matchedServed && meta.coverFocus && isRecord(matchedServed['cover']) && matchedServed['cover']['focus'] !== undefined) step['cover'] = { focus: structuredClone(matchedServed['cover']['focus']) };

      const seg = structuredClone(rawSeg);
      const bb = seg['bridgeBefore'] as Json;
      const prevPair = servedByK.get(k);
      const prevBefore = beforeByK.get(k);
      if (i === 0 || (prevPair && prevBefore)) {
        const srcSeg = i === 0 ? sSegFirst : (prevPair as { seg: Json }).seg;
        const prevBSeg = i === 0 ? bSeg0 : (prevBefore as { seg: Json }).seg;
        bb['visibility'] = mergeBridgeVisibility(srcSeg, prevBSeg, seg);
        if (i === 0) bb['durationMs'] = Number((sSegFirst['bridgeBefore'] as Json)['durationMs'] ?? 0);
        mergeSegSets(seg, srcSeg);
      } else {
        const vis = (bb['visibility'] ?? {}) as Json;
        for (const t of [...((vis['reveal'] as string[] | undefined) ?? []), ...((vis['hide'] as string[] | undefined) ?? [])]) {
          const baseT = t.includes('#build:') ? t.slice(0, t.indexOf('#build:')) : t;
          if (!ownedTargets.has(baseT) && !bVis0Set.has(t)) return null;
        }
      }
      patchedSteps.push(step);
      patchedSegs.push(seg);
    }
    affectedStages.add(sSpan.stage);
    joinPatches.set(id, { join: id, stage: sSpan.stage, served: { start: sSpan.start, end: sSpan.end }, segStart: sSeg0.index, segEnd: sSegLast.index + 1, steps: patchedSteps, segs: patchedSegs, views: aViews, slots: aSlots });
  }

  const nextReportSteps: CompileResult['steps'] = [];
  const beforeRepByJoin = new Map<string, CompileResult['steps']>();
  const afterRepByJoin = new Map<string, CompileResult['steps']>();
  const doneRepJoins = new Set<string>();
  for (const r of beforeCompiled.steps) pushTo(beforeRepByJoin, r.join, r);
  for (const r of afterCompiled.steps) pushTo(afterRepByJoin, r.join, r);
  for (const r of cache.reportSteps) {
    if (!directJoins.has(r.join)) {
      nextReportSteps.push(structuredClone(r));
      continue;
    }
    if (doneRepJoins.has(r.join)) continue;
    doneRepJoins.add(r.join);
    const cachedList = cache.reportSteps.filter(x => x.join === r.join);
    const beforeList = beforeRepByJoin.get(r.join) ?? [];
    const afterList = afterRepByJoin.get(r.join) ?? [];
    if (!sameStrings(cachedList.map(x => x.key), beforeList.map(x => x.key))) return null;
    const cachedByKey = new Map(cachedList.map(x => [x.key, x]));
    const beforeByKey = new Map(beforeList.map(x => [x.key, x]));
    const firstBefore = beforeList[0];
    const firstCached = cachedList[0];
    if (completeActiveSlice && patchSamples.length < allSamples.length) {
      if (cachedList.some(cr => !sameStrings(cr.samples, beforeByKey.get(cr.key)?.samples ?? []))) return null;
    }
    for (const ar of afterList) {
      if (patchSamples.length >= allSamples.length || completeActiveSlice) {
        nextReportSteps.push(structuredClone(ar));
        continue;
      }
      const br = beforeByKey.get(ar.key), cr = cachedByKey.get(ar.key);
      if (br && cr && sameStrings(ar.samples, br.samples)) nextReportSteps.push({ ...ar, families: [...cr.families], samples: [...cr.samples] });
      else if (firstBefore && firstCached && sameStrings(ar.samples, firstBefore.samples)) nextReportSteps.push({ ...ar, families: [...firstCached.families], samples: [...firstCached.samples] });
      else return null;
    }
  }

  const patchByStart = new Map([...joinPatches.values()].map(jp => [jp.served.start, jp]));
  const beforeSlotByKey = new Map(beforeCompiled.cameraSlots.map(s => [s.key, s]));
  const afterSlotByKey = new Map(afterCompiled.cameraSlots.map(s => [s.key, s]));
  const nextSteps: Json[] = [];
  const nextStepViews: StepViewMeta[] = [];
  const nextCameraSlots: CameraSlot[] = [];
  for (let i = 0; i < servedSteps.length;) {
    const jp = patchByStart.get(i);
    if (jp) {
      nextSteps.push(...jp.steps);
      nextStepViews.push(...jp.views);
      nextCameraSlots.push(...jp.slots);
      i = jp.served.end;
      continue;
    }
    const meta = cache.stepViews[i] as StepViewMeta;
    nextSteps.push(stripViewFields(servedSteps[i] as Json, !!meta.coverFocus));
    nextStepViews.push(structuredClone(meta));
    const cachedSlot = cache.cameraSlots[i] as CameraSlot;
    if (dependents.has(meta.join)) {
      const beforeSlot = beforeSlotByKey.get(meta.key);
      const afterSlot = afterSlotByKey.get(meta.key);
      if (!beforeSlot || !afterSlot || !sameJson(beforeSlot, cachedSlot)) return null;
      nextCameraSlots.push(structuredClone(afterSlot));
    } else nextCameraSlots.push(structuredClone(cachedSlot));
    i++;
  }

  const patchedDoc = structuredClone(servedDoc);
  const patchedSeq = patchedDoc['seq'] as Json;
  const patchedTimelines = patchedSeq['stageTimelines'] as Record<string, Json>;
  patchedSeq['steps'] = nextSteps;
  const segPatchesByStage = new Map<string, Map<number, JoinPatch>>();
  for (const jp of joinPatches.values()) into(segPatchesByStage, jp.stage, () => new Map()).set(jp.segStart, jp);
  for (const stageId of affectedStages) {
    const tl = patchedTimelines[stageId] as Json;
    const oldSegs = tl['segments'] as Json[];
    const byStart = segPatchesByStage.get(stageId) ?? new Map<number, JoinPatch>();
    const nextSegs: Json[] = [];
    for (let i = 0; i < oldSegs.length;) {
      const jp = byStart.get(i);
      if (jp) {
        nextSegs.push(...jp.segs);
        i = jp.segEnd;
      }
      else {
        nextSegs.push(oldSegs[i] as Json);
        i++;
      }
    }
    tl['segments'] = nextSegs;
    const init = tl['initial'] as Json;
    const nextPose = patchInitialPose(init['pose'] as Record<string, number[]>, ((beforeTimelines[stageId]?.['initial'] as Json)?.['pose'] ?? {}) as Record<string, number[]>, ((afterTimelines[stageId]?.['initial'] as Json)?.['pose'] ?? {}) as Record<string, number[]>);
    if (!nextPose) return null;
    init['pose'] = nextPose;
  }

  const stepIndexOf = new Map(nextSteps.map((st, idx) => [String(st['key']), idx]));
  const focusChangedJoins = new Set<string>(spliceJoins);
  let trackCount = 0;
  for (const stageId of stageOrder) for (const seg of (patchedTimelines[stageId]?.['segments'] as Json[] | undefined) ?? []) {
    const k = String(seg['stepKey'] ?? '');
    const idx = stepIndexOf.get(k);
    if (idx !== undefined) {
      const nextEff = resolveStepFocus(nextSteps, idx);
      const prevEff = servedSegByKey.get(k)?.seg['focusEffective'];
      seg['focusEffective'] = nextEff;
      if (!sameJson(prevEff ?? null, nextEff ?? null)) {
        const meta = nextStepViews[idx];
        if (meta) focusChangedJoins.add(meta.join);
      }
    }
    trackCount += ((seg['tracks'] as unknown[] | undefined) ?? []).length;
  }
  if (completeActiveSlice && patchSamples.length < allSamples.length && [...focusChangedJoins].some(id => !spliceJoins.has(id))) return null;

  const nextResolvedCameras: Record<string, ResolvedCamera> = { ...cache.resolvedCameras };
  const afterById = new Map(afterResolvedGraph.joins.map(j => [j.id, j]));
  for (const id of spliceJoins) {
    const cam = afterCameras.get(id);
    if (cam) nextResolvedCameras[id] = cam;
    else delete nextResolvedCameras[id];
  }
  const viewEntries: ViewEntry[] = [];
  for (let i = 0; i < nextSteps.length; i++) {
    const meta = nextStepViews[i] as StepViewMeta, join = afterById.get(meta.join);
    if (!join) return null;
    const rawCam = nextResolvedCameras[meta.join], camera = rawCam ? structuredClone(rawCam) : undefined;
    if (camera?.orientationLink) {
      const src = afterById.get(camera.orientationLink.join);
      const srcCam = src ? nextResolvedCameras[src.id] : undefined;
      if (!src || src === join || !srcCam?.view || !!srcCam.orientationLink || camera.view !== undefined || camera.zoom !== undefined) delete camera.orientationLink;
    }
    const own = meta.copies ? undefined : camera?.heads?.[`class${meta.cls + 1}:${meta.head}`] ?? (meta.head > 0 ? camera?.heads?.[String(meta.head)] : undefined);
    const headCamera: ResolvedCamera | undefined = own ? { ...camera, ...(own.view !== undefined ? { view: own.view } : {}), ...(own.zoom !== undefined ? { zoom: own.zoom } : {}), reason: own.reason } : camera;
    if (own?.view !== undefined && headCamera) delete headCamera.orientationLink;
    viewEntries.push({ step: nextSteps[i] as Json, join, copies: meta.copies, follower: meta.follower, camera: meta.copies ? undefined : headCamera, face: meta.face });
  }

  const viewProblems = applyStepViews(viewEntries, afterGraph.presentation.home, { chapters: afterGraph.presentation.chapters, admission: nextReportSteps });
  frameCopies(patchedDoc, new Set(nextCameraSlots.filter(s => s.keepsView).map(s => s.key)));
  for (const entry of cache.copyLayouts) {
    const record = ((patchedTimelines[entry.stage]?.['narrationDuplicates'] ?? []) as Json[]).find(r => r['id'] === entry.id);
    if (record) resetCopyGridRecord(record, entry);
  }
  const copyViews = layoutCopyGrids(patchedDoc, cache.copyLayouts);
  const coverAuthored = new Set(Object.entries(nextResolvedCameras).flatMap(([id, cam]) => cam.cover?.view !== undefined ? [id] : []));
  const coverProblems = coverTileProblems(patchedDoc, new Map(nextReportSteps.map(st => [st.key, st.join])), coverAuthored);
  patchedDoc['_rev'] = afterGraph.rev;
  patchedSeq['authority'] = { ...((patchedSeq['authority'] ?? {}) as Json), joinGraphRev: afterGraph.rev, stages: Object.fromEntries(stageOrder.map(id => [id, { joinGraphRev: afterGraph.rev }])) };

  const focusHit = (p: Problem): boolean => p.code === 'FOCUS_HIDDEN' && !!p.join && focusChangedJoins.has(p.join);
  const spliced = (p: Problem): boolean => !!p.join && spliceJoins.has(p.join);
  const notView = (p: Problem): boolean => !VIEW_PROBLEM_CODES.has(p.code);
  const inside = (p: Problem): boolean => spliced(p) || focusHit(p);
  const outside = (p: Problem): boolean => !inside(p);
  const preservePerSample = textOrViewOnly && patchSamples.length < allSamples.length;
  const beforeErrors = beforeCompiled.errors.filter(notView);
  const beforeWarnings = beforeCompiled.warnings.filter(notView);
  const afterErrors = afterCompiled.errors.filter(notView);
  const afterWarnings = afterCompiled.warnings.filter(notView);
  if (preservePerSample) {
    if (!sameProblems(beforeErrors, afterErrors, p => !!p.sample) || !sameProblems(beforeWarnings, afterWarnings, p => !!p.sample)) return null;
    if (!sameProblems(cache.baseErrors, beforeErrors, p => !p.sample && inside(p)) || !sameProblems(cache.baseWarnings, beforeWarnings, p => !p.sample && inside(p)) || !sameProblems(cache.untitled, beforeCompiled.untitled, inside)) return null;
  } else if (patchSamples.length < allSamples.length && (!sameProblems(cache.baseErrors, beforeErrors, inside) || !sameProblems(cache.baseWarnings, beforeWarnings, inside) || !sameProblems(cache.untitled, beforeCompiled.untitled, inside))) return null;
  if (!sameProblems(beforeErrors, afterErrors, outside) || !sameProblems(beforeWarnings, afterWarnings, outside) || !sameProblems(beforeCompiled.untitled, afterCompiled.untitled, outside)) return null;
  const keepCached = (p: Problem): boolean => outside(p) || (preservePerSample && !!p.sample);
  const takeFresh = (p: Problem): boolean => inside(p) && !(preservePerSample && !!p.sample);
  const errors = [...cache.baseErrors.filter(keepCached), ...afterErrors.filter(takeFresh)];
  const warnings = [...cache.baseWarnings.filter(keepCached), ...afterWarnings.filter(takeFresh)];
  for (const p of viewProblems) (p.warning ? warnings : errors).push(p);
  errors.push(...coverProblems);
  const compiled: Omit<CompileResult, 'doc'> = {
    steps: nextReportSteps, warnings, errors, untitled: spliceProblems(cache.untitled, afterCompiled.untitled, spliceJoins),
    cameraSlots: nextCameraSlots, copyLayouts: cache.copyLayouts, copyViews, divergentAxes: cache.divergentAxes, stepViews: nextStepViews,
    stats: { steps: nextSteps.length, stages: stageOrder.length, tracks: trackCount, groups: ((patchedSeq['groups'] as unknown[] | undefined) ?? []).length, carts: ((patchedSeq['carts'] as unknown[] | undefined) ?? []).length },
  };
  return { doc: patchedDoc, compiled, copyViews, nextResolvedCameras, spliceJoins };
}

export function validPatchCache(
  project: Project, dataset: string, graph: Graph, pinnedGraphSha: string | null, allSamples?: readonly Sample[], source: PatchSequenceSource = 'served',
): { cache: PatchCache; beforeGraph: Graph; servedBytes: Buffer; allSamples: Sample[] } | null {
  const samples = allSamples ? [...allSamples] : guideSamples(project, graph.covers);
  if (!supportsPatchCache(samples)) return null;
  const servedPath = patchSequenceFile(dataset, source);
  if (!fs.existsSync(servedPath) || !fs.statSync(servedPath).isFile()) return null;
  const cache = readPatchCache(dataset);
  if (!cache || cache.contentHash !== project.contentHash || cache.directionalHash !== (project.directionalHash ?? '')) return null;
  const servedBytes = fs.readFileSync(servedPath);
  const servedRev = readSequenceRevision(servedPath, dataset).rev;
  if (sha256(servedBytes) !== cache.sequenceSha || servedRev === null || servedRev !== cache.rev || servedRev > graph.rev) return null;
  if (!sameSamples(cache.samples, samples)) return null;
  const beforeState = servedRev === graph.rev ? { graph, sha256: pinnedGraphSha } : graphAt(dataset, graph, servedRev);
  if (!beforeState || (cache.graphSha !== null && beforeState.sha256 !== null && beforeState.sha256 !== cache.graphSha)) return null;
  return { cache, beforeGraph: beforeState.graph, servedBytes, allSamples: samples };
}

export async function tryIncrementalBuild(
  project: Project, dataset: string, graph: Graph, pinnedGraphSha: string | null, scope: AuthoringScope, timings: Record<string, number>, deps: PatchDeps, source: PatchSequenceSource = 'served',
): Promise<{ guide: PatchGuide; doc: Json; cache: PatchCache; scope: AuthoringScope } | null> {
  const allowChainedSlice = scope.mode === 'full' && scope.reason === 'chained-motion';
  if ((scope.mode !== 'scoped' && !allowChainedSlice) || !scope.joins.size) return null;
  const t0 = performance.now();
  const valid = validPatchCache(project, dataset, graph, pinnedGraphSha, undefined, source);
  if (!valid) return null;
  const { cache, beforeGraph, servedBytes, allSamples } = valid;
  const structural = canPatchSequence(beforeGraph, graph, scope.joins);
  if (!structural.ok) return null;
  const viewVarIn = (g: Graph, id: string): boolean => {
    const j = g.joins.find(x => x.id === id);
    return !!j && hasViewVarRef(cameraOf(g, j));
  };
  if ([...structural.directJoins].some(id => viewVarIn(beforeGraph, id) || viewVarIn(graph, id))) return null;
  let servedDoc: unknown;
  try { servedDoc = JSON.parse(servedBytes.toString('utf8')); } catch { return null; }
  if (!isRecord(servedDoc) || !isRecord(servedDoc['seq']) || !Array.isArray(servedDoc['seq']['steps']) || !isRecord(servedDoc['seq']['stageTimelines']) || !Array.isArray(servedDoc['seq']['stageOrder'])) return null;
  const splicePreview = new Set([...structural.directJoins, ...cameraDependents([beforeGraph, graph], structural.directJoins)]);
  const expanded = expandPatchSamples(project, beforeGraph, graph, allSamples, scope, servedDoc, cache, structural.directJoins, splicePreview, structural.sameMech, structural.textOrViewOnly);
  if (!expanded) return null;
  const { samples: patchSamples, completeActiveSlice } = expanded;

  const checkJoinsScope = scope.mode === 'scoped' ? new Set([...scope.joins, ...splicePreview]) : splicePreview;
  const beforeRun = deps.checkSamples(beforeGraph, patchSamples, checkJoinsScope);
  const afterRun = deps.checkSamples(graph, patchSamples, checkJoinsScope, { base: beforeRun.base, text: beforeRun.text });
  if (!checkMechanicalInvariants(beforeRun.checked.model, afterRun.checked.model, structural.directJoins)) return null;
  const beatMs = await builderBeatMs(), table = occTable(project);
  const beforeCompiled = sharingParts(() => compileGraph(beforeRun.checked.model, { beatMs, layoutCopies: false }), table);
  const afterCompiled = sharingParts(() => compileGraph(afterRun.checked.model, { beatMs, layoutCopies: false }), table);
  const spliced = compileJoinsPatch({
    project, beforeGraph, afterGraph: graph, graphSha: pinnedGraphSha, servedDoc, cache, directJoins: structural.directJoins, continuedJoins: structural.continuedJoins,
    allSamples, patchSamples, beforeModel: beforeRun.checked.model, afterChecked: afterRun.checked, beforeCompiled, afterCompiled,
    completeActiveSlice, textOrViewOnly: structural.textOrViewOnly,
  });
  if (!spliced || !(await deps.validateSequence(spliced.doc)).ok) return null;

  const forward = reverseAuthoringProblems(graph, j => suppliedFormOf(project, graph, j));
  const forwardJoins = new Set(forward.map(f => f.join));
  const beforeForward = new Set(reverseAuthoringProblems(beforeGraph, j => suppliedFormOf(project, beforeGraph, j)).map(f => f.join));
  const { spliceJoins } = spliced;
  if ([...spliceJoins].some(id => !checkJoinsScope.has(id))) return null;
  const freshLoose = looseInstanceProblems(afterRun.checked.model).filter(p => !forwardJoins.has(p.join));
  const beforeLoose = looseInstanceProblems(beforeRun.checked.model).filter(p => !beforeForward.has(p.join));
  const inSplice = (p: Problem): boolean => !!p.join && spliceJoins.has(p.join);
  const outSplice = (p: Problem): boolean => !inSplice(p) && !forwardJoins.has(p.join ?? '');
  const preservePerSample = structural.textOrViewOnly && patchSamples.length < allSamples.length;
  if (preservePerSample) {
    if (!sameProblems(beforeRun.checked.errors, afterRun.checked.errors, p => !!p.sample) || !sameProblems(beforeRun.checked.warnings, afterRun.checked.warnings, p => !!p.sample) || !sameProblems(beforeLoose, freshLoose, p => !!p.sample)) return null;
    if (!sameProblems(cache.checkedErrors, beforeRun.checked.errors, p => !p.sample && inSplice(p)) || !sameProblems(cache.checkedWarnings, beforeRun.checked.warnings, p => !p.sample && inSplice(p)) || !sameProblems(cache.loose, beforeLoose, p => !p.sample && inSplice(p))) return null;
  } else if (patchSamples.length < allSamples.length && (!sameProblems(cache.checkedErrors, beforeRun.checked.errors, inSplice) || !sameProblems(cache.checkedWarnings, beforeRun.checked.warnings, inSplice) || !sameProblems(cache.loose, beforeLoose, inSplice))) return null;
  if (!sameProblems(beforeRun.checked.errors, afterRun.checked.errors, p => !inSplice(p)) || !sameProblems(beforeRun.checked.warnings, afterRun.checked.warnings, p => !inSplice(p)) || !sameProblems(beforeLoose, freshLoose, outSplice)) return null;
  const loose = spliceProblems(cache.loose, freshLoose, spliceJoins, p => forwardJoins.has(p.join), preservePerSample);
  const checkedErrors = spliceProblems(cache.checkedErrors, afterRun.checked.errors, spliceJoins, undefined, preservePerSample);
  const checkedWarnings = spliceProblems(cache.checkedWarnings, afterRun.checked.warnings, spliceJoins, undefined, preservePerSample);
  const mergedChecked: PatchChecked = { ...afterRun.checked, errors: checkedErrors, warnings: checkedWarnings, problems: [...checkedErrors, ...checkedWarnings] };
  const partNames = partNamesOf(afterRun.checked.model);
  const copy: CopyContext = { ...copyContext(project, undefined, { doc: spliced.doc, steps: spliced.compiled.steps }), partNameScope: cache.partNameScope };
  const copyCheck = effectiveCopyContext(dataset, partNames, copy);
  const offences = [...validateCopy(spliced.doc, copyCheck), ...graph.joins.flatMap(j => j.name ? validateCopyString(j.name, { path: `joins[${JSON.stringify(j.id)}].name`, step: j.id }, copyCheck, false, 'name') : [])];
  const guide: PatchGuide = { checked: mergedChecked, compiled: spliced.compiled, text: '', partNames, copy, copyViews: spliced.copyViews, offences, forward, loose };
  const nextCache: PatchCache = {
    ...cache, rev: graph.rev, graphSha: pinnedGraphSha, sequenceSha: '', reportSteps: spliced.compiled.steps, stepViews: spliced.compiled.stepViews ?? [],
    cameraSlots: spliced.compiled.cameraSlots, resolvedCameras: spliced.nextResolvedCameras,
    baseErrors: spliced.compiled.errors.filter(p => !VIEW_PROBLEM_CODES.has(p.code)), baseWarnings: spliced.compiled.warnings.filter(p => !VIEW_PROBLEM_CODES.has(p.code)),
    untitled: spliced.compiled.untitled, checkedErrors, checkedWarnings, loose, stats: spliced.compiled.stats, samples: sampleHashes(allSamples),
  };
  const effectiveScope = scopedImpact({
    reason: allowChainedSlice ? 'patch-active-slice' : scope.reason,
    joins: checkJoinsScope,
    graphJoins: allowChainedSlice ? structural.directJoins : scope.graphJoins,
    spatialJoins: allowChainedSlice ? new Set() : scope.spatialJoins,
    samples: patchSamples,
    totalJoins: scope.totalJoins,
    totalBuilds: scope.totalBuilds,
  });
  timings['patch'] = Math.round((performance.now() - t0) * 10) / 10;
  return { guide, doc: spliced.doc, cache: nextCache, scope: effectiveScope };
}
