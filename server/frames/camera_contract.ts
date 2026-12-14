import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cameraOf, type Camera, type Graph, type Join, type StepPresentation } from '../joins/model.ts';
import type { LintFinding } from '../joins/hardware_lint.ts';

export const HIDDEN_PART = 0.5;
export const START_HIDDEN_PART = 0.10;
export const FINISH_HIDDEN_PART = 0.95;
export const RENDER_TTL_MS = 6 * 60 * 60 * 1000;

export type CameraRelation = 'linked' | 'mirrored' | 'continued' | 'inherited';
export interface AffectedCamera { join: string; relation: CameraRelation; via: string }
export type CutSeverity = 'error' | 'lint';

export function hiddenThreshold(at: 'start' | 'finish', role: 'mover' | 'receiver'): number {
  if (role === 'receiver') return HIDDEN_PART;
  return at === 'start' ? START_HIDDEN_PART : FINISH_HIDDEN_PART;
}

export function cutSeverity(role: 'mover' | 'receiver'): CutSeverity {
  return role === 'mover' ? 'error' : 'lint';
}

function stepOf(graph: Pick<Graph, 'presentation'>, id: string): StepPresentation | undefined {
  return graph.presentation?.steps?.[id];
}

export function cameraEditedJoins(before: Pick<Graph, 'presentation'>, after: Pick<Graph, 'presentation'>, presentationIds: readonly string[]): string[] {
  const edited: string[] = [];
  for (const id of new Set(presentationIds)) {
    const prev = stepOf(before, id)?.camera ?? null;
    const next = stepOf(after, id)?.camera ?? null;
    if (JSON.stringify(prev) !== JSON.stringify(next)) edited.push(id);
  }
  return edited;
}

interface ChannelDelta { dir: boolean; zoom: boolean; aim: boolean }

function changedChannels(before: Camera | undefined, after: Camera | undefined): ChannelDelta {
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const linkChanged = !same(before?.orientationLink, after?.orientationLink);
  return {
    dir: linkChanged || !same(before?.view, after?.view) || !same(before?.projection, after?.projection),
    zoom: linkChanged || !same(before?.zoom, after?.zoom),
    aim: !same(before?.focus, after?.focus),
  };
}

function stageKeyOf(
  id: string,
  joinMap: ReadonlyMap<string, Pick<Join, 'id' | 'chapter'>>,
  chapterOf: ReadonlyMap<string, string | null> | null,
  chainStart: ReadonlyMap<string, string> | null,
): string {
  const ch = chapterOf ? chapterOf.get(id) ?? null : (joinMap.get(id)?.chapter ?? null);
  return ch ? `ch:${ch}` : `br:${chainStart?.get(id) ?? id}`;
}

export interface CameraGraphModel {
  walk?: readonly string[] | null;
  chapterOf?: ReadonlyMap<string, string | null> | null;
  chainStart?: ReadonlyMap<string, string> | null;
}

export function affectedCamerasOf(
  graph: Pick<Graph, 'joins' | 'presentation'>,
  model: CameraGraphModel | null,
  editedIds: readonly string[],
  before?: Pick<Graph, 'presentation'> | null,
): AffectedCamera[] {
  if (!editedIds.length) return [];
  const edited = new Set(editedIds);
  const joinMap = new Map(graph.joins.map(j => [j.id, j]));
  const walk = model?.walk ?? null;
  const chapterOf = model?.chapterOf ?? null;
  const chainStart = model?.chainStart ?? null;
  const order = walk?.length ? [...walk, ...graph.joins.map(j => j.id).filter(id => !walk.includes(id))] : graph.joins.map(j => j.id);
  const deltaBy = new Map<string, ChannelDelta>();
  for (const id of edited) {
    deltaBy.set(id, before ? changedChannels(stepOf(before, id)?.camera, stepOf(graph, id)?.camera) : { dir: true, zoom: true, aim: true });
  }
  const affected = new Map<string, AffectedCamera>();
  const deltaOf = (id: string): ChannelDelta | undefined => deltaBy.get(id);
  const mark = (id: string, relation: CameraRelation, via: string, delta: ChannelDelta): boolean => {
    if (edited.has(id)) return false;
    const prev = deltaBy.get(id);
    const merged: ChannelDelta = { dir: !!(prev?.dir || delta.dir), zoom: !!(prev?.zoom || delta.zoom), aim: !!(prev?.aim || delta.aim) };
    if (!merged.dir && !merged.zoom && !merged.aim) return false;
    const grew = !prev || merged.dir !== prev.dir || merged.zoom !== prev.zoom || merged.aim !== prev.aim;
    deltaBy.set(id, merged);
    if (!affected.has(id)) affected.set(id, { join: id, relation, via });
    return grew;
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of order) {
      const step = stepOf(graph, id);
      const cont = step?.continues;
      if (cont) {
        const d = deltaOf(cont);
        if (d && mark(id, 'continued', cont, d)) changed = true;
        continue;
      }
      const link = step?.camera?.orientationLink;
      if (link) {
        const d = deltaOf(link.join);
        if (d && (d.dir || d.zoom)) {
          if (mark(id, link.transform === 'mirror-yz' ? 'mirrored' : 'linked', link.join, { dir: d.dir, zoom: d.zoom, aim: false })) changed = true;
        }
      }
    }
    let lastStage: string | undefined;
    let dirCarrier: string | null = null;
    let zoomCarrier: string | null = null;
    let aimCarrier: string | null = null;
    for (const id of order) {
      const stage = stageKeyOf(id, joinMap, chapterOf, chainStart);
      if (stage !== lastStage) { lastStage = stage; dirCarrier = null; zoomCarrier = null; aimCarrier = null; }
      const join = joinMap.get(id) ?? { id };
      const step = stepOf(graph, id);
      const effective = cameraOf(graph, join);
      const hasDir = effective?.view !== undefined || effective?.orientationLink !== undefined;
      const hasZoom = effective?.zoom !== undefined || effective?.orientationLink !== undefined;
      const hasAim = Array.isArray(effective?.focus);
      if (!step?.continues) {
        const fromDir = !hasDir && dirCarrier ? { via: dirCarrier, delta: { dir: true, zoom: false, aim: false } } : null;
        const fromZoom = !hasZoom && zoomCarrier ? { via: zoomCarrier, delta: { dir: false, zoom: true, aim: false } } : null;
        const fromAim = !hasAim && aimCarrier ? { via: aimCarrier, delta: { dir: false, zoom: false, aim: true } } : null;
        for (const hit of [fromDir, fromZoom, fromAim]) {
          if (hit && mark(id, 'inherited', hit.via, hit.delta)) changed = true;
        }
      }
      const cur = deltaOf(id);
      if (hasDir) dirCarrier = cur?.dir ? id : null;
      else if (edited.has(id) && cur?.dir) dirCarrier = id;
      if (hasZoom) zoomCarrier = cur?.zoom ? id : null;
      else if (edited.has(id) && cur?.zoom) zoomCarrier = id;
      if (hasAim) aimCarrier = cur?.aim ? id : null;
      else if (edited.has(id) && cur?.aim) aimCarrier = id;
    }
  }
  return order.flatMap(id => { const item = affected.get(id); return item ? [item] : []; });
}

export function zoomWithoutFocusLint(
  graph: Pick<Graph, 'joins' | 'presentation'>,
  editedIds: readonly string[],
  model: CameraGraphModel | null = null,
): LintFinding[] {
  if (!editedIds.length) return [];
  const edited = new Set(editedIds);
  const joinMap = new Map(graph.joins.map(j => [j.id, j]));
  const walk = model?.walk ?? null;
  const chapterOf = model?.chapterOf ?? null;
  const chainStart = model?.chainStart ?? null;
  const order = walk?.length ? [...walk, ...graph.joins.map(j => j.id).filter(id => !walk.includes(id))] : graph.joins.map(j => j.id);
  const out: LintFinding[] = [];
  let lastStage: string | undefined;
  let stageFocused = false;
  for (const id of order) {
    const stage = stageKeyOf(id, joinMap, chapterOf, chainStart);
    if (stage !== lastStage) { lastStage = stage; stageFocused = false; }
    const join = joinMap.get(id) ?? { id };
    const cam = stepOf(graph, id)?.camera;
    const effective = cameraOf(graph, join);
    if (Array.isArray(effective?.focus)) stageFocused = effective.focus.length > 0;
    if (!edited.has(id) || !cam || cam.orientationLink) continue;
    const explicitEmpty = Array.isArray(cam.focus) && cam.focus.length === 0;
    const effectiveFocused = explicitEmpty ? false : stageFocused;
    if (!effectiveFocused && typeof cam.zoom === 'number' && Math.abs(cam.zoom - 1) > 1e-6) {
      out.push({
        code: 'CAMERA_ZOOM_WITHOUT_FOCUS',
        join: id,
        score: 0.5,
        message: `${id} sets zoom ${cam.zoom} without focus parts: non-focus steps should stay at natural 1.0 framing`,
        measured: `zoom=${cam.zoom}, focus=[]`,
        expected: 'zoom omitted or 1.0 when focus is empty, or set explicit focus parts',
        verify: `set-camera ${id} with focus parts or drop zoom`,
      });
    }
  }
  return out;
}

function latestMtimeMs(dir: string, fallback: number): number {
  let latest = fallback;
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      try {
        const mtime = fs.statSync(path.join(dir, entry.name)).mtimeMs;
        if (mtime > latest) latest = mtime;
      } catch {
        continue;
      }
    }
  } catch {
    return latest;
  }
  return latest;
}

export function pruneRenderRoot(root: string, maxAgeMs = RENDER_TTL_MS, keep: ReadonlySet<string> = new Set(), now = Date.now()): string[] {
  if (!fs.existsSync(root)) return [];
  const removed: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const target = path.join(root, entry.name);
    if (keep.has(target)) continue;
    try {
      const stat = fs.statSync(target);
      if (now - latestMtimeMs(target, stat.mtimeMs) >= maxAgeMs) {
        fs.rmSync(target, { recursive: true, force: true });
        removed.push(target);
      }
    } catch {
      continue;
    }
  }
  return removed;
}

export interface CameraVerdictMeasure {
  configs: readonly string[];
  direction?: { view?: string | null };
  belowBench: boolean;
  hidden: readonly { part: string; role: 'mover' | 'receiver'; at: 'start' | 'finish'; share: number; by: readonly string[] }[];
  cut: readonly { part: string; role: 'mover' | 'receiver'; at: 'start' | 'finish'; share: number; severity: CutSeverity }[];
}

export interface CameraVerdictStepInput {
  key: string;
  join: string;
  where?: 'bench' | 'hand' | 'machine';
  configs?: readonly string[];
  played: readonly CameraVerdictMeasure[];
}

export interface CameraVerdictExpected {
  key: string;
  join: string;
  configs?: readonly string[];
}

export interface CameraVerdictIssue {
  kind: string;
  step: string;
  join: string;
  configs: readonly string[];
  view?: string | null;
  part?: string;
  at?: 'start' | 'finish';
  share?: number;
  by?: readonly string[];
}

export interface CameraVerdictStep {
  step: string;
  join: string;
  view: string | null;
  configs: readonly string[];
  verdict: 'pass' | 'fail';
  problems: Record<string, number>;
  lint: Record<string, number>;
}

export interface CameraVerdict {
  verdict: 'pass' | 'fail';
  steps: CameraVerdictStep[];
  problemCounts: Record<string, number>;
  lintCounts: Record<string, number>;
  examples: CameraVerdictIssue[];
  lint: CameraVerdictIssue[];
}

const VERDICT_EXAMPLE_LIMIT = 20;

export function cameraVerdict(steps: readonly CameraVerdictStepInput[], expected?: readonly CameraVerdictExpected[]): CameraVerdict {
  const problemCounts: Record<string, number> = {};
  const lintCounts: Record<string, number> = {};
  const examples: CameraVerdictIssue[] = [];
  const lint: CameraVerdictIssue[] = [];
  const stepRows: CameraVerdictStep[] = [];
  const bump = (map: Record<string, number>, kind: string): void => { map[kind] = (map[kind] ?? 0) + 1; };
  const record = (own: Record<string, number>, total: Record<string, number>, bucket: CameraVerdictIssue[], issue: CameraVerdictIssue): void => {
    bump(own, issue.kind);
    bump(total, issue.kind);
    if (bucket.length < VERDICT_EXAMPLE_LIMIT) bucket.push(issue);
  };
  const measuredByStep = new Map<string, Set<string>>();
  for (const s of steps) {
    const covered = measuredByStep.get(s.key) ?? new Set<string>();
    measuredByStep.set(s.key, covered);
    const benchGround = s.where === undefined || s.where === 'bench';
    for (const p of s.played) {
      for (const c of p.configs) covered.add(c);
      const ownProblems: Record<string, number> = {};
      const ownLint: Record<string, number> = {};
      const view = p.direction?.view ?? null;
      if (p.belowBench && benchGround) record(ownProblems, problemCounts, examples, { kind: 'below-bench', step: s.key, join: s.join, configs: p.configs, view });
      for (const h of p.hidden) {
        const kind = h.role === 'mover' ? (h.at === 'start' ? 'mover-hidden-start' : 'mover-hidden-finish') : 'receiver-hidden';
        record(ownProblems, problemCounts, examples, { kind, step: s.key, join: s.join, configs: p.configs, part: h.part, at: h.at, share: h.share, by: h.by });
      }
      for (const c of p.cut) {
        const issue: CameraVerdictIssue = { kind: c.role === 'mover' ? 'mover-cut' : 'receiver-cut', step: s.key, join: s.join, configs: p.configs, part: c.part, at: c.at, share: c.share };
        if (c.severity === 'error') record(ownProblems, problemCounts, examples, issue);
        else record(ownLint, lintCounts, lint, issue);
      }
      stepRows.push({ step: s.key, join: s.join, view, configs: p.configs, verdict: Object.keys(ownProblems).length ? 'fail' : 'pass', problems: ownProblems, lint: ownLint });
    }
    const missing = (s.configs ?? []).filter(c => !covered.has(c));
    if (!s.played.length || missing.length) {
      const ownProblems: Record<string, number> = {};
      const unmeasuredConfigs = missing.length ? missing : (s.configs ?? []);
      record(ownProblems, problemCounts, examples, { kind: 'unmeasured', step: s.key, join: s.join, configs: unmeasuredConfigs });
      stepRows.push({ step: s.key, join: s.join, view: null, configs: unmeasuredConfigs, verdict: 'fail', problems: ownProblems, lint: {} });
    }
  }
  for (const exp of expected ?? []) {
    const covered = measuredByStep.get(exp.key);
    const missing = (exp.configs ?? []).filter(c => !covered?.has(c));
    if (!covered || missing.length) {
      const ownProblems: Record<string, number> = {};
      const unmeasuredConfigs = missing.length ? missing : (exp.configs ?? []);
      record(ownProblems, problemCounts, examples, { kind: 'unmeasured', step: exp.key, join: exp.join, configs: unmeasuredConfigs });
      stepRows.push({ step: exp.key, join: exp.join, view: null, configs: unmeasuredConfigs, verdict: 'fail', problems: ownProblems, lint: {} });
    }
  }
  return { verdict: Object.keys(problemCounts).length ? 'fail' : 'pass', steps: stepRows, problemCounts, lintCounts, examples, lint };
}

export type StaleCameraReason = 'motion' | 'ground' | 'parts' | 'chapter';
export interface StaleCamera { join: string; chapter: string | null; reasons: StaleCameraReason[]; via?: string }
export interface AffectedStage { chapter: string | null; branch?: string; joins: string[]; direct: boolean }
export interface StageContinuityBreak { fromChapter: string | null; fromBranch?: string; toChapter: string | null; toBranch?: string; fromStep: string; toStep: string; sample: string; missing: string[] }

export interface StageStepState {
  active: boolean;
  bench: boolean;
  start: ReadonlySet<string>;
  finish: ReadonlySet<string>;
  away?: ReadonlySet<string>;
  arrivals: readonly { kind: string; occ: readonly string[] }[];
}

export interface StageModelSnapshot extends CameraGraphModel {
  uses?: ReadonlyMap<string, readonly { join: string }[]> | null;
  steps?: readonly { key: string; join: string; stage: string }[] | null;
  samples?: readonly {
    sample: { key: string; stored: boolean };
    states: ReadonlyMap<string, StageStepState>;
  }[] | null;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function valueUsesKey(value: unknown, key: 'var' | 'position', names: ReadonlySet<string>): boolean {
  if (!names.size || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(item => valueUsesKey(item, key, names));
  const record = value as Record<string, unknown>;
  if (typeof record[key] === 'string' && names.has(record[key])) return true;
  return Object.values(record).some(item => valueUsesKey(item, key, names));
}

function inputMotionShape(inputs: Join['inputs']): unknown {
  return (inputs ?? []).map(i => ({ how: i.how, leave: i.leave ?? null, short: i.short ?? null, held: i.held ?? null, together: i.together ?? null }));
}

function inputPartsShape(inputs: Join['inputs']): unknown {
  return (inputs ?? []).map(i => ({
    part: i.part ?? null, result: i.result ?? null, stack: i.stack ?? null, carrier: i.carrier ?? null,
    screw: i.screw ?? null, count: i.count ?? null, in: i.in ?? null, origin: i.origin ?? null,
  }));
}

export function staleCamerasOf(
  before: Pick<Graph, 'joins' | 'presentation' | 'vars' | 'positions'>,
  after: Pick<Graph, 'joins' | 'presentation' | 'vars' | 'positions'>,
  model: CameraGraphModel | null,
  touchedIds: readonly string[],
  camEditedIds: readonly string[],
): StaleCamera[] {
  const beforeMap = new Map(before.joins.map(j => [j.id, j]));
  const afterMap = new Map(after.joins.map(j => [j.id, j]));
  const camEdited = new Set(camEditedIds);
  const changedVars = new Set<string>();
  for (const name of new Set([...Object.keys(before.vars ?? {}), ...Object.keys(after.vars ?? {})])) {
    if (!sameJson(before.vars?.[name]?.value, after.vars?.[name]?.value)) changedVars.add(name);
  }
  const changedPositions = new Set<string>();
  for (const name of new Set([...Object.keys(before.positions ?? {}), ...Object.keys(after.positions ?? {})])) {
    if (!sameJson(before.positions?.[name], after.positions?.[name])) changedPositions.add(name);
  }
  const candidates = new Set<string>(touchedIds);
  if (changedVars.size || changedPositions.size) {
    for (const j of after.joins) if (beforeMap.has(j.id)) candidates.add(j.id);
  }
  if (!candidates.size) return [];
  const walk = model?.walk ?? null;
  const chapterOf = model?.chapterOf ?? null;
  const order = walk?.length ? [...walk, ...after.joins.map(j => j.id).filter(id => !walk.includes(id))] : after.joins.map(j => j.id);
  const directReasons = new Map<string, StaleCameraReason[]>();
  for (const id of candidates) {
    const prev = beforeMap.get(id), next = afterMap.get(id);
    if (!prev || !next) continue;
    const reasons: StaleCameraReason[] = [];
    const motionShape = inputMotionShape(next.inputs);
    const partsShape = inputPartsShape(next.inputs);
    const groundChanged = !sameJson(prev.rests, next.rests) || !sameJson(prev.workingFrame, next.workingFrame)
      || valueUsesKey(next.rests, 'var', changedVars) || valueUsesKey(next.workingFrame, 'var', changedVars)
      || valueUsesKey(next.rests, 'position', changedPositions) || valueUsesKey(next.workingFrame, 'position', changedPositions);
    const motionChanged = prev.verb !== next.verb || !sameJson(prev.motion, next.motion) || prev.returns !== next.returns
      || !sameJson(inputMotionShape(prev.inputs), motionShape)
      || valueUsesKey(next.motion, 'var', changedVars) || valueUsesKey(motionShape, 'var', changedVars)
      || valueUsesKey(next.motion, 'position', changedPositions) || valueUsesKey(motionShape, 'position', changedPositions);
    const partsChanged = !sameJson(prev.base, next.base) || !sameJson(prev.parts, next.parts)
      || !sameJson(inputPartsShape(prev.inputs), partsShape)
      || valueUsesKey(partsShape, 'var', changedVars)
      || valueUsesKey(next.base, 'position', changedPositions) || valueUsesKey(next.parts, 'position', changedPositions)
      || valueUsesKey(partsShape, 'position', changedPositions);
    const chapterChanged = prev.chapter !== next.chapter;
    if (motionChanged) reasons.push('motion');
    if (groundChanged) reasons.push('ground');
    if (partsChanged) reasons.push('parts');
    if (chapterChanged) reasons.push('chapter');
    if (reasons.length) directReasons.set(id, reasons);
  }
  if (!directReasons.size) return [];
  const chapterFor = (id: string): string | null => chapterOf ? chapterOf.get(id) ?? null : (afterMap.get(id)?.chapter ?? null);
  const out = new Map<string, StaleCamera>();
  for (const [id, reasons] of directReasons) {
    if (!camEdited.has(id)) out.set(id, { join: id, chapter: chapterFor(id), reasons });
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of order) {
      if (camEdited.has(id) || out.has(id)) continue;
      const step = stepOf(after, id);
      const via = step?.continues && out.has(step.continues)
        ? step.continues
        : (step?.camera?.orientationLink && out.has(step.camera.orientationLink.join) ? step.camera.orientationLink.join : null);
      if (via) {
        const upstream = out.get(via);
        if (upstream) {
          out.set(id, { join: id, chapter: chapterFor(id), reasons: upstream.reasons, via });
          changed = true;
        }
      }
    }
  }
  return order.flatMap(id => { const item = out.get(id); return item ? [item] : []; });
}

export interface StageDigest extends CameraGraphModel { uses?: StageModelSnapshot['uses']; signatures: ReadonlyMap<string, string>; breaks: StageContinuityBreak[] }

export function stageDigest(model: StageModelSnapshot | null): StageDigest | null {
  if (!model) return null;
  const rows = new Map<string, crypto.Hash>();
  const stored = model.steps?.length ? (model.samples ?? []).filter(sm => sm.sample.stored) : [];
  for (const sm of stored) for (const step of model.steps ?? []) {
    const st = sm.states.get(step.key), key = stageKeyOf(step.join, new Map(), model.chapterOf ?? null, model.chainStart ?? null), hash = rows.get(key);
    const row = st?.active ? `${sm.sample.key}|${step.key}|${st.bench ? 'b' : 'm'}|${[...st.start].sort().join(',')}|${[...st.finish].sort().join(',')}` : null;
    if (row !== null) { if (hash) hash.update('\n' + row); else rows.set(key, crypto.createHash('sha256').update(row)); }
  }
  return { walk: model.walk ?? null, uses: model.uses ?? null, chapterOf: model.chapterOf ?? null, chainStart: model.chainStart ?? null, signatures: new Map([...rows].map(([key, hash]) => [key, hash.digest('hex')])), breaks: continuityBreaks(model) };
}

export function affectedStagesOf(
  before: StageDigest | null,
  after: StageDigest | null,
  touchedIds: readonly string[],
): AffectedStage[] {
  if (!after?.walk?.length && !before?.walk?.length) return [];
  const touched = new Set(touchedIds);
  const downstream = new Set<string>();
  const queue = [...touched];
  while (queue.length) {
    const id = queue.pop();
    if (!id) continue;
    for (const use of after?.uses?.get(id) ?? []) {
      if (!touched.has(use.join) && !downstream.has(use.join)) {
        downstream.add(use.join);
        queue.push(use.join);
      }
    }
  }
  const keyOf = (m: StageDigest, id: string): { key: string; chapter: string | null; branch?: string } => {
    const ch = m.chapterOf?.get(id) ?? null;
    if (ch) return { key: `ch:${ch}`, chapter: ch };
    const branch = m.chainStart?.get(id) ?? id;
    return { key: `br:${branch}`, chapter: null, branch };
  };
  const stages = new Map<string, { chapter: string | null; branch?: string; joins: Set<string>; direct: boolean }>();
  const ensure = (meta: { key: string; chapter: string | null; branch?: string }, direct: boolean): { joins: Set<string>; direct: boolean } => {
    let row = stages.get(meta.key);
    if (!row) {
      row = { chapter: meta.chapter, ...(meta.branch ? { branch: meta.branch } : {}), joins: new Set(), direct };
      stages.set(meta.key, row);
    }
    if (direct) row.direct = true;
    return row;
  };
  const afterOrder: string[] = [];
  const seenStage = new Set<string>();
  if (after) {
    for (const id of after.walk ?? []) {
      const meta = keyOf(after, id);
      if (!seenStage.has(meta.key)) { seenStage.add(meta.key); afterOrder.push(meta.key); }
      if (touched.has(id)) ensure(meta, true).joins.add(id);
      else if (downstream.has(id)) ensure(meta, false).joins.add(id);
    }
  }
  if (before && after) {
    for (const id of before.walk ?? []) {
      if (!touched.has(id)) continue;
      const meta = keyOf(before, id);
      if (!seenStage.has(meta.key)) { seenStage.add(meta.key); afterOrder.push(meta.key); }
      ensure(meta, true).joins.add(id);
    }
    for (const stageKey of afterOrder) {
      if (stages.has(stageKey)) continue;
      if ((before.signatures.get(stageKey) ?? '') !== (after.signatures.get(stageKey) ?? '')) {
        const firstJoin = (after.walk ?? []).find(id => keyOf(after, id).key === stageKey);
        if (firstJoin) ensure(keyOf(after, firstJoin), false);
      }
    }
  }
  return afterOrder.flatMap(key => {
    const row = stages.get(key);
    return row ? [{ chapter: row.chapter, ...(row.branch ? { branch: row.branch } : {}), joins: [...row.joins], direct: row.direct }] : [];
  });
}

function decodeStageLabel(stage: string): { chapter: string | null; branch?: string } {
  return stage.startsWith('\u0000') ? { chapter: null, branch: stage.slice(1) } : { chapter: stage };
}

function continuityBreakKey(b: StageContinuityBreak): string {
  return `${b.fromChapter ?? ''}|${b.fromBranch ?? ''}|${b.toChapter ?? ''}|${b.toBranch ?? ''}|${b.fromStep}|${b.toStep}|${b.sample}|${b.missing.join(',')}`;
}

export function stageContinuityOf(model: StageDigest | null, before?: StageDigest | null): StageContinuityBreak[] {
  const prior = before ? new Set(before.breaks.map(continuityBreakKey)) : null;
  return (model?.breaks ?? []).filter(item => !prior?.has(continuityBreakKey(item)));
}

function continuityBreaks(model: StageModelSnapshot): StageContinuityBreak[] {
  if (!model.steps?.length || !model.samples?.length) return [];
  const breaks: StageContinuityBreak[] = [];
  for (const sm of model.samples) {
    if (!sm.sample.stored) continue;
    let prev: { step: { key: string; stage: string }; visible: Set<string> } | null = null;
    for (const step of model.steps) {
      const st = sm.states.get(step.key);
      if (!st?.active || st.bench) continue;
      if (prev && prev.step.stage !== step.stage) {
        const missing = [...prev.visible].filter(p => !st.start.has(p) && !st.away?.has(p)).sort();
        if (missing.length) {
          const from = decodeStageLabel(prev.step.stage), to = decodeStageLabel(step.stage);
          const item: StageContinuityBreak = {
            fromChapter: from.chapter, ...(from.branch ? { fromBranch: from.branch } : {}),
            toChapter: to.chapter, ...(to.branch ? { toBranch: to.branch } : {}),
            fromStep: prev.step.key, toStep: step.key, sample: sm.sample.key, missing,
          };
          breaks.push(item);
        }
      }
      const gone = new Set(st.arrivals.filter(a => a.kind === 'leave').flatMap(a => a.occ));
      const visible = new Set([...st.finish].filter(p => !gone.has(p)));
      prev = { step, visible };
    }
  }
  return breaks;
}
