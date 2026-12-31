import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cameraOf, type Camera, type Graph, type Join, type StepPresentation } from '../joins/model.ts';
import type { LintFinding } from '../joins/hardware_lint.ts';
import { covers, setText } from '../joins/part_set.ts';
import { memoWeak } from '../joins/util.ts';

export const HIDDEN_PART = 0.5;
export const START_HIDDEN_PART = 0.10;
export const FINISH_HIDDEN_PART = 0.95;
export const NEARLY_HIDDEN_PART = 0.9;
export const OFF_CENTRE = 0.35;
export const COVER_SEEN = 0.3;
export const COVER_ADDED_SEEN = 0.2;
export const COVER_ADDED_AREA = 0.1;
export const COVER_FILL = 0.07;
export const COVER_FILL_LOOSE = 0.15;
export const COVER_OWN_AREA = 0.04;
export const COVER_INSIDE_FILL = 0.85;
export const RENDER_TTL_MS = 6 * 60 * 60 * 1000;
export type CameraRelation = 'linked' | 'mirrored' | 'continued' | 'inherited';
export interface AffectedCamera { join: string; relation: CameraRelation; via: string }
export type CutSeverity = 'error' | 'lint';
export const hiddenThreshold = (at: 'start' | 'finish', role: 'mover' | 'receiver'): number => role === 'receiver' ? HIDDEN_PART : at === 'start' ? START_HIDDEN_PART : FINISH_HIDDEN_PART;
export const cutSeverity = (role: 'mover' | 'receiver' | 'aim'): CutSeverity => role === 'mover' ? 'error' : 'lint';

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const stepOf = (graph: Pick<Graph, 'presentation'>, id: string): StepPresentation | undefined => graph.presentation?.steps?.[id];
const orderedValues = <T>(order: readonly string[], map: ReadonlyMap<string, T>): T[] => order.flatMap(id => {
  const item = map.get(id);
  return item ? [item] : [];
});
const buildOrder = (joins: readonly Pick<Join, 'id'>[], walk?: readonly string[] | null): string[] => {
  if (!walk?.length) return joins.map(j => j.id);
  const seen = new Set(walk);
  return [...walk, ...joins.map(j => j.id).filter(id => !seen.has(id))];
};
export const cameraEditedJoins = (before: Pick<Graph, 'presentation'>, after: Pick<Graph, 'presentation'>, presentationIds: readonly string[]): string[] =>
  [...new Set(presentationIds)].filter(id => !sameJson(stepOf(before, id)?.camera, stepOf(after, id)?.camera));

const CHANNELS = ['dir', 'zoom', 'aim'] as const;
type Channel = typeof CHANNELS[number];
type ChannelDelta = Record<Channel, boolean>;
const changedChannels = (before: Camera | undefined, after: Camera | undefined): ChannelDelta => {
  const link = !sameJson(before?.orientationLink, after?.orientationLink);
  return { dir: link || !sameJson(before?.view, after?.view) || !sameJson(before?.projection, after?.projection), zoom: link || !sameJson(before?.zoom, after?.zoom), aim: !sameJson(before?.focus, after?.focus) };
};

interface StageMeta { key: string; chapter: string | null; branch?: string }
function stageMetaOf(id: string, model: CameraGraphModel | null, joinMap?: ReadonlyMap<string, Pick<Join, 'id' | 'chapter'>>): StageMeta {
  const ch = model?.chapterOf ? (model.chapterOf.get(id) ?? null) : (joinMap?.get(id)?.chapter ?? null);
  if (ch) return { key: `ch:${ch}`, chapter: ch };
  const branch = model?.chainStart?.get(id) ?? id;
  return { key: `br:${branch}`, chapter: null, branch };
}
export interface CameraGraphModel {
  walk?: readonly string[] | null;
  chapterOf?: ReadonlyMap<string, string | null> | null;
  chainStart?: ReadonlyMap<string, string> | null
}

export function affectedCamerasOf(graph: Pick<Graph, 'joins' | 'presentation'>, model: CameraGraphModel | null, editedIds: readonly string[], before?: Pick<Graph, 'presentation'> | null): AffectedCamera[] {
  if (!editedIds.length) return [];
  const edited = new Set(editedIds);
  const joinMap = new Map(graph.joins.map(j => [j.id, j]));
  const order = buildOrder(graph.joins, model?.walk);
  const deltaBy = new Map<string, ChannelDelta>([...edited].map(id => [id, before ? changedChannels(stepOf(before, id)?.camera, stepOf(graph, id)?.camera) : { dir: true, zoom: true, aim: true }]));
  const affected = new Map<string, AffectedCamera>();
  const mark = (id: string, relation: CameraRelation, via: string, delta: ChannelDelta): boolean => {
    if (edited.has(id)) return false;
    const prev = deltaBy.get(id);
    const merged: ChannelDelta = { dir: !!(prev?.dir || delta.dir), zoom: !!(prev?.zoom || delta.zoom), aim: !!(prev?.aim || delta.aim) };
    if (!merged.dir && !merged.zoom && !merged.aim) return false;
    deltaBy.set(id, merged);
    if (!affected.has(id)) affected.set(id, { join: id, relation, via });
    return !prev || CHANNELS.some(ch => merged[ch] !== prev[ch]);
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const id of order) {
      const step = stepOf(graph, id), cont = step?.continues;
      if (cont) {
        const d = deltaBy.get(cont);
        if (d && mark(id, 'continued', cont, d)) changed = true;
        continue;
      }
      const link = step?.camera?.orientationLink, d = link ? deltaBy.get(link.join) : undefined;
      if (link && d && (d.dir || d.zoom) && mark(id, link.transform === 'mirror-yz' ? 'mirrored' : 'linked', link.join, { dir: d.dir, zoom: d.zoom, aim: false })) changed = true;
    }
    let lastStage: string | undefined;
    const carriers: Record<Channel, string | null> = { dir: null, zoom: null, aim: null };
    for (const id of order) {
      const stage = stageMetaOf(id, model, joinMap).key;
      if (stage !== lastStage) {
        lastStage = stage;
        carriers.dir = carriers.zoom = carriers.aim = null;
      }
      const effective = cameraOf(graph, joinMap.get(id) ?? { id });
      const step = stepOf(graph, id);
      const cur = deltaBy.get(id);
      const has: ChannelDelta = { dir: effective?.view !== undefined || effective?.orientationLink !== undefined, zoom: effective?.zoom !== undefined || effective?.orientationLink !== undefined, aim: Array.isArray(effective?.focus) };
      for (const ch of CHANNELS) {
        if (!step?.continues && !has[ch] && carriers[ch] && mark(id, 'inherited', carriers[ch], { dir: ch === 'dir', zoom: ch === 'zoom', aim: ch === 'aim' })) changed = true;
        if (has[ch]) carriers[ch] = cur?.[ch] ? id : null; else if (edited.has(id) && cur?.[ch]) carriers[ch] = id;
      }
    }
  }
  return orderedValues(order, affected);
}

export function zoomWithoutFocusLint(graph: Pick<Graph, 'joins' | 'presentation'>, editedIds: readonly string[], model: CameraGraphModel | null = null): LintFinding[] {
  if (!editedIds.length) return [];
  const edited = new Set(editedIds);
  const joinMap = new Map(graph.joins.map(j => [j.id, j]));
  const out: LintFinding[] = [];
  let lastStage: string | undefined, stageFocused = false;
  for (const id of buildOrder(graph.joins, model?.walk)) {
    const stage = stageMetaOf(id, model, joinMap).key;
    if (stage !== lastStage) {
      lastStage = stage;
      stageFocused = false;
    }
    const cam = stepOf(graph, id)?.camera;
    const effective = cameraOf(graph, joinMap.get(id) ?? { id });
    if (Array.isArray(effective?.focus)) stageFocused = effective.focus.length > 0;
    if (!edited.has(id) || !cam || cam.orientationLink) continue;
    const effectiveFocused = Array.isArray(cam.focus) && cam.focus.length === 0 ? false : stageFocused;
    if (!effectiveFocused && typeof cam.zoom === 'number' && Math.abs(cam.zoom - 1) > 1e-6) {
      out.push({
        code: 'CAMERA_ZOOM_WITHOUT_FOCUS', join: id, score: 0.5, message: `${id} sets zoom ${cam.zoom} without focus parts: non-focus steps should stay at natural 1.0 framing`,
        measured: `zoom=${cam.zoom}, focus=[]`, expected: 'zoom omitted or 1.0 when focus is empty, or set explicit focus parts', verify: `set-camera ${id} with focus parts or drop zoom`
      });
    }
  }
  return out;
}

export function pruneRenderRoot(root: string, maxAgeMs = RENDER_TTL_MS, keep: ReadonlySet<string> = new Set(), now = Date.now()): string[] {
  if (!fs.existsSync(root)) return [];
  const removed: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const target = path.join(root, entry.name);
    if (!entry.isDirectory() || keep.has(target)) continue;
    try {
      let latest = fs.statSync(target).mtimeMs;
      try {
        for (const child of fs.readdirSync(target, { withFileTypes: true })) {
          try {
            latest = Math.max(latest, fs.statSync(path.join(target, child.name)).mtimeMs);
          } catch {}
        }
      } catch {}
      if (now - latest >= maxAgeMs) {
        fs.rmSync(target, { recursive: true, force: true });
        removed.push(target);
      }
    } catch {}
  }
  return removed;
}

type VerdictCut = { part: string; role: 'mover' | 'receiver' | 'aim'; at: 'start' | 'finish'; share: number; severity: CutSeverity };
export interface CameraVerdictMeasure {
  configs: readonly string[];
  direction?: { view?: string | null };
  belowBench: boolean;
  inside?: string | null;
  bare?: readonly string[];
  aside?: readonly { part: string; at: 'start' | 'finish'; share: number }[];
  hidden: readonly { part: string; role: 'mover' | 'receiver'; at: 'start' | 'finish'; share: number; by: readonly string[] }[];
  nearlyHidden?: readonly { part: string; share: number; by: readonly string[] }[];
  cut: readonly VerdictCut[];
}
/** The share of these parts that nothing hides, null when the picture has none, the share of the picture they would fill alone, and what hides them. */
export interface CoverLook { seen: number | null; area: number; by: readonly string[] }
export interface CameraVerdictCover { configs: readonly string[]; stage: string; view: string | null; inside: string | null; work: 'builds' | 'prepares' | 'checks'; fill: number; own: CoverLook; added: CoverLook }
export interface CameraVerdictStepInput {
  key: string;
  join: string;
  where?: 'bench' | 'hand' | 'machine';
  configs?: readonly string[];
  played: readonly CameraVerdictMeasure[];
  covers?: readonly CameraVerdictCover[];
  failed?: readonly { configs: readonly string[]; why: string }[];
}
export interface CameraVerdictExpected { key: string; join: string; configs?: readonly string[] }
export interface CameraVerdictIssue {
  kind: string;
  step: string;
  join: string;
  stage?: string;
  configs: readonly string[];
  view?: string | null;
  part?: string;
  at?: 'start' | 'finish';
  share?: number;
  by?: readonly string[];
  why?: string;
  frameMm?: number
}
export interface CameraVerdictStep {
  step: string;
  join: string;
  view: string | null;
  configs: readonly string[];
  verdict: 'pass' | 'fail';
  problems: Record<string, number>;
  lint: Record<string, number>
}
export interface CameraVerdict {
  verdict: 'pass' | 'fail';
  steps: CameraVerdictStep[];
  problemCounts: Record<string, number>;
  lintCounts: Record<string, number>;
  examples: CameraVerdictIssue[];
  lint: CameraVerdictIssue[]
}

const VERDICT_EXAMPLE_LIMIT = 20;

export function cameraVerdict(steps: readonly CameraVerdictStepInput[], expected?: readonly CameraVerdictExpected[], limit = VERDICT_EXAMPLE_LIMIT): CameraVerdict {
  const problemCounts: Record<string, number> = {};
  const lintCounts: Record<string, number> = {};
  const examples: CameraVerdictIssue[] = [];
  const lint: CameraVerdictIssue[] = [];
  const stepRows: CameraVerdictStep[] = [];
  const record = (own: Record<string, number>, total: Record<string, number>, bucket: CameraVerdictIssue[], issue: CameraVerdictIssue): void => {
    own[issue.kind] = (own[issue.kind] ?? 0) + 1;
    total[issue.kind] = (total[issue.kind] ?? 0) + 1;
    if (bucket.length < limit) bucket.push(issue);
  };
  const measuredByStep = new Map<string, Set<string>>();
  const checkMissing = (step: string, join: string, configs: readonly string[] = [], force = false): void => {
    const cov = measuredByStep.get(step);
    const missing = configs.filter(c => !cov?.has(c));
    if (!force && cov && !missing.length) return;
    const own: Record<string, number> = {};
    const cfgs = missing.length ? missing : configs;
    record(own, problemCounts, examples, { kind: 'unmeasured', step, join, configs: cfgs });
    stepRows.push({ step, join, view: null, configs: cfgs, verdict: 'fail', problems: own, lint: {} });
  };
  for (const s of steps) {
    const covered = measuredByStep.get(s.key) ?? new Set<string>();
    const benchGround = s.where === undefined || s.where === 'bench';
    measuredByStep.set(s.key, covered);
    for (const p of s.played) {
      for (const c of p.configs) covered.add(c);
      const ownProblems: Record<string, number> = {};
      const ownLint: Record<string, number> = {};
      const view = p.direction?.view ?? null;
      if (p.belowBench && benchGround) record(ownProblems, problemCounts, examples, { kind: 'below-bench', step: s.key, join: s.join, configs: p.configs, view });
      const own = { step: s.key, join: s.join, configs: p.configs, view };
      if (p.inside) record(ownProblems, problemCounts, examples, { kind: 'camera-inside', ...own, part: p.inside });
      for (const part of p.bare ?? []) record(ownProblems, problemCounts, examples, { kind: 'part-without-shape', ...own, part });
      for (const { part, at, share } of p.aside ?? []) record(ownLint, lintCounts, lint, { kind: 'mover-off-centre', ...own, part, at, share });
      for (const { part, share, by } of p.nearlyHidden ?? []) record(ownLint, lintCounts, lint, { kind: 'mover-nearly-hidden', ...own, part, at: 'finish', share, by });
      for (const h of p.hidden) record(ownProblems, problemCounts, examples, { kind: h.role === 'mover' ? (h.at === 'start' ? 'mover-hidden-start' : 'mover-hidden-finish') : 'receiver-hidden', step: s.key, join: s.join, configs: p.configs, part: h.part, at: h.at, share: h.share, by: h.by });
      for (const c of p.cut) {
        const issue: CameraVerdictIssue = { kind: `${c.role}-cut`, step: s.key, join: s.join, configs: p.configs, part: c.part, at: c.at, share: c.share };
        if (c.severity === 'error') record(ownProblems, problemCounts, examples, issue);
        else record(ownLint, lintCounts, lint, issue);
      }
      stepRows.push({ step: s.key, join: s.join, view, configs: p.configs, verdict: Object.keys(ownProblems).length ? 'fail' : 'pass', problems: ownProblems, lint: ownLint });
    }
    for (const c of s.covers ?? []) {
      const problems: Record<string, number> = {}, own = { step: s.key, join: s.join, stage: c.stage, configs: c.configs, view: c.view }, ownFill = c.own.area * (c.own.seen ?? 0), under = (look: CoverLook, least: number): boolean => look.seen !== null && look.seen < least;
      const lost = under(c.own, COVER_SEEN), unseen = lost ? c.own : c.added.area >= COVER_ADDED_AREA && under(c.added, COVER_ADDED_SEEN) ? c.added : null;
      for (const config of c.configs) covered.add(config);
      if (c.inside && (lost || (c.own.seen === null && c.work !== 'checks' && c.fill >= COVER_INSIDE_FILL))) record(problems, problemCounts, examples, { kind: 'cover-inside', ...own, part: c.inside });
      else if (unseen) record(problems, problemCounts, examples, { kind: 'cover-hidden', ...own, share: Math.round((1 - (unseen.seen ?? 0)) * 100) / 100, by: unseen.by });
      if (c.work === 'builds' && (c.fill < COVER_FILL || (c.fill < COVER_FILL_LOOSE && ownFill < COVER_OWN_AREA))) record(problems, problemCounts, examples, { kind: 'cover-too-small', ...own, share: Math.round(Math.min(c.fill, ownFill) * 1000) / 1000 });
      if (Object.keys(problems).length) stepRows.push({ step: s.key, join: s.join, view: c.view, configs: c.configs, verdict: 'fail', problems, lint: {} });
    }
    for (const { configs, why } of s.failed ?? []) {
      const problems: Record<string, number> = {};
      for (const c of configs) covered.add(c);
      record(problems, problemCounts, examples, { kind: 'unmeasured', step: s.key, join: s.join, configs, why });
      stepRows.push({ step: s.key, join: s.join, view: null, configs, verdict: 'fail', problems, lint: {} });
    }
    checkMissing(s.key, s.join, s.configs, !s.played.length && !s.covers?.length && !s.failed?.length);
  }
  for (const exp of expected ?? []) checkMissing(exp.key, exp.join, exp.configs);
  return { verdict: Object.keys(problemCounts).length ? 'fail' : 'pass', steps: stepRows, problemCounts, lintCounts, examples, lint };
}

export type StaleCameraReason = 'motion' | 'ground' | 'parts' | 'chapter';
export interface StaleCamera {
  join: string;
  chapter: string | null;
  reasons: StaleCameraReason[];
  via?: string
}
export interface AffectedStage {
  chapter: string | null;
  branch?: string;
  joins: string[];
  direct: boolean
}
export interface StageContinuityBreak {
  fromChapter: string | null;
  fromBranch?: string;
  toChapter: string | null;
  toBranch?: string;
  fromStep: string;
  toStep: string;
  sample: string;
  missing: string[]
}
export interface StageStepState {
  active: boolean;
  bench: boolean;
  start: ReadonlySet<string>;
  finish: ReadonlySet<string>;
  away?: ReadonlySet<string>;
  arrivals: readonly { kind: string; occ: readonly string[] }[]
}
export interface StageModelSnapshot extends CameraGraphModel {
  uses?: ReadonlyMap<string, readonly { join: string }[]> | null; steps?: readonly { key: string; join: string; stage: string }[] | null;
  samples?: readonly { sample: { key: string }; states: ReadonlyMap<string, StageStepState> }[] | null;
}

function valueUsesKey(value: unknown, key: 'var' | 'position', names: ReadonlySet<string>): boolean {
  if (!names.size || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(item => valueUsesKey(item, key, names));
  const record = value as Record<string, unknown>;
  return (typeof record[key] === 'string' && names.has(record[key])) || Object.values(record).some(item => valueUsesKey(item, key, names));
}
const inputMotionShape = (inputs: Join['inputs']): unknown => (inputs ?? []).map(i => ({ how: i.how, leave: i.leave ?? null, short: i.short ?? null, held: i.held ?? null, together: i.together ?? null }));
const inputPartsShape = (inputs: Join['inputs']): unknown => (inputs ?? []).map(i => ({ part: i.part ?? null, result: i.result ?? null, stack: i.stack ?? null, carrier: i.carrier ?? null, screw: i.screw ?? null, count: i.count ?? null, in: i.in ?? null, origin: i.origin ?? null }));
const changedKeys = <T>(a: Record<string, T> | undefined, b: Record<string, T> | undefined, pick: (v: T | undefined) => unknown = v => v): Set<string> =>
  new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})].filter(k => !sameJson(pick(a?.[k]), pick(b?.[k]))));

export function staleCamerasOf(
  before: Pick<Graph, 'joins' | 'presentation' | 'vars' | 'positions'>, after: Pick<Graph, 'joins' | 'presentation' | 'vars' | 'positions'>,
  model: CameraGraphModel | null, touchedIds: readonly string[], camEditedIds: readonly string[],
): StaleCamera[] {
  const beforeMap = new Map(before.joins.map(j => [j.id, j]));
  const afterMap = new Map(after.joins.map(j => [j.id, j]));
  const camEdited = new Set(camEditedIds);
  const changedVars = changedKeys(before.vars, after.vars, v => v?.value);
  const changedPositions = changedKeys(before.positions, after.positions);
  const candidates = new Set<string>(touchedIds);
  if (changedVars.size || changedPositions.size) for (const j of after.joins) if (beforeMap.has(j.id)) candidates.add(j.id);
  if (!candidates.size) return [];
  const order = buildOrder(after.joins, model?.walk);
  const directReasons = new Map<string, StaleCameraReason[]>();
  const usesRef = (values: unknown[], checkVars = true): boolean => values.some(v => (checkVars && valueUsesKey(v, 'var', changedVars)) || valueUsesKey(v, 'position', changedPositions));
  for (const id of candidates) {
    const prev = beforeMap.get(id), next = afterMap.get(id);
    if (!prev || !next) continue;
    const motionShape = inputMotionShape(next.inputs);
    const partsShape = inputPartsShape(next.inputs);
    const reasons: StaleCameraReason[] = [];
    if (prev.verb !== next.verb || !sameJson(prev.motion, next.motion) || prev.returns !== next.returns || !sameJson(inputMotionShape(prev.inputs), motionShape) || usesRef([next.motion, motionShape])) reasons.push('motion');
    if (!sameJson(prev.rests, next.rests) || !sameJson(prev.workingFrame, next.workingFrame) || usesRef([next.rests, next.workingFrame])) reasons.push('ground');
    if (!sameJson(prev.base, next.base) || !sameJson(prev.parts, next.parts) || !sameJson(inputPartsShape(prev.inputs), partsShape) || valueUsesKey(partsShape, 'var', changedVars) || usesRef([next.base, next.parts, partsShape], false)) reasons.push('parts');
    if (prev.chapter !== next.chapter) reasons.push('chapter');
    if (reasons.length) directReasons.set(id, reasons);
  }
  if (!directReasons.size) return [];
  const chapterFor = (id: string): string | null => stageMetaOf(id, model, afterMap).chapter;
  const out = new Map<string, StaleCamera>();
  for (const [id, reasons] of directReasons) if (!camEdited.has(id)) out.set(id, { join: id, chapter: chapterFor(id), reasons });
  for (let changed = true; changed;) {
    changed = false;
    for (const id of order) {
      if (camEdited.has(id) || out.has(id)) continue;
      const step = stepOf(after, id);
      const via = step?.continues && out.has(step.continues) ? step.continues : (step?.camera?.orientationLink && out.has(step.camera.orientationLink.join) ? step.camera.orientationLink.join : null);
      const upstream = via ? out.get(via) : undefined;
      if (via && upstream) {
        out.set(id, { join: id, chapter: chapterFor(id), reasons: upstream.reasons, via });
        changed = true;
      }
    }
  }
  return orderedValues(order, out);
}

export interface StageDigest extends CameraGraphModel {
  uses?: StageModelSnapshot['uses'];
  signatures: ReadonlyMap<string, string>;
  breaks: StageContinuityBreak[]
}

const shownTexts = new WeakMap<StageStepState, string>();
export function stageDigest(model: StageModelSnapshot | null): StageDigest | null {
  if (!model) return null;
  const rows = new Map<string, crypto.Hash>();
  const steps = (model.steps ?? []).map(step => ({ key: step.key, stage: stageMetaOf(step.join, model).key }));
  for (const sm of steps.length ? model.samples ?? [] : []) for (const step of steps) {
    const st = sm.states.get(step.key);
    if (!st?.active) continue;
    const row = `${sm.sample.key}|${step.key}|${memoWeak(shownTexts, st, () => crypto.createHash('sha256').update(`${st.bench ? 'b' : 'm'}|${setText(st.start)}|${setText(st.finish)}`).digest('base64'))}`;
    const hash = rows.get(step.stage);
    if (hash) hash.update('\n' + row); else rows.set(step.stage, crypto.createHash('sha256').update(row));
  }
  return {
    walk: model.walk ?? null, uses: model.uses ?? null, chapterOf: model.chapterOf ?? null, chainStart: model.chainStart ?? null,
    signatures: new Map([...rows].map(([key, hash]) => [key, hash.digest('hex')])), breaks: continuityBreaks(model)
  };
}

const asStageDigest = (value: StageDigest | StageModelSnapshot | null | undefined): StageDigest | null => !value ? null : 'signatures' in value ? value : stageDigest(value);

export function affectedStagesOf(before: StageDigest | StageModelSnapshot | null, after: StageDigest | StageModelSnapshot | null, touchedIds: readonly string[]): AffectedStage[] {
  if (!after?.walk?.length && !before?.walk?.length) return [];
  const prev = asStageDigest(before);
  const next = asStageDigest(after);
  const touched = new Set(touchedIds);
  const downstream = new Set<string>();
  const queue = [...touched];
  while (queue.length) {
    const id = queue.pop();
    if (!id) continue;
    for (const use of next?.uses?.get(id) ?? []) if (!touched.has(use.join) && !downstream.has(use.join)) {
      downstream.add(use.join);
      queue.push(use.join);
    }
  }
  const stages = new Map<string, { chapter: string | null; branch?: string; joins: Set<string>; direct: boolean }>();
  const afterOrder: string[] = [];
  const seenStage = new Set<string>();
  const trackStage = (key: string): void => {
    if (!seenStage.has(key)) {
      seenStage.add(key);
      afterOrder.push(key);
    }
  };
  const ensure = (meta: StageMeta, direct: boolean) => {
    let row = stages.get(meta.key);
    if (!row) stages.set(meta.key, row = { chapter: meta.chapter, ...(meta.branch ? { branch: meta.branch } : {}), joins: new Set(), direct });
    if (direct) row.direct = true;
    return row;
  };
  for (const id of next?.walk ?? []) {
    const meta = stageMetaOf(id, next);
    trackStage(meta.key);
    if (touched.has(id) || downstream.has(id)) ensure(meta, touched.has(id)).joins.add(id);
  }
  if (prev && next) {
    for (const id of prev.walk ?? []) if (touched.has(id)) {
      const meta = stageMetaOf(id, prev);
      trackStage(meta.key);
      ensure(meta, true).joins.add(id);
    }
    for (const stageKey of afterOrder) {
      if (stages.has(stageKey) || (prev.signatures.get(stageKey) ?? '') === (next.signatures.get(stageKey) ?? '')) continue;
      const firstJoin = (next.walk ?? []).find(id => stageMetaOf(id, next).key === stageKey);
      if (firstJoin) ensure(stageMetaOf(firstJoin, next), false);
    }
  }
  return afterOrder.flatMap(key => {
    const row = stages.get(key);
    return row ? [{ chapter: row.chapter, ...(row.branch ? { branch: row.branch } : {}), joins: [...row.joins], direct: row.direct }] : [];
  });
}

const decodeStageLabel = (stage: string): { chapter: string | null; branch?: string } => stage.startsWith('\u0000') ? { chapter: null, branch: stage.slice(1) } : { chapter: stage };
const continuityBreakKey = (b: StageContinuityBreak): string => `${b.fromChapter ?? ''}|${b.fromBranch ?? ''}|${b.toChapter ?? ''}|${b.toBranch ?? ''}|${b.fromStep}|${b.toStep}|${b.sample}|${b.missing.join(',')}`;

export function stageContinuityOf(model: StageDigest | StageModelSnapshot | null, before?: StageDigest | StageModelSnapshot | null): StageContinuityBreak[] {
  const cur = asStageDigest(model);
  const prev = asStageDigest(before);
  const prior = prev ? new Set(prev.breaks.map(continuityBreakKey)) : null;
  return (cur?.breaks ?? []).filter(item => !prior?.has(continuityBreakKey(item)));
}

function continuityBreaks(model: StageModelSnapshot): StageContinuityBreak[] {
  if (!model.steps?.length || !model.samples?.length) return [];
  const breaks: StageContinuityBreak[] = [];
  for (const sm of model.samples) {
    let prev: { step: { key: string; stage: string }; visible: ReadonlySet<string>; gone: Set<string> | null } | null = null;
    for (const step of model.steps) {
      const st = sm.states.get(step.key);
      if (!st?.active || st.bench) continue;
      if (prev && prev.step.stage !== step.stage && !covers(prev.visible, st.start, st.away)) {
        const prevGone = prev.gone;
        const missing = [...prev.visible].filter(p => !prevGone?.has(p) && !st.start.has(p) && !st.away?.has(p)).sort();
        if (missing.length) {
          const from = decodeStageLabel(prev.step.stage);
          const to = decodeStageLabel(step.stage);
          breaks.push({ fromChapter: from.chapter, ...(from.branch ? { fromBranch: from.branch } : {}), toChapter: to.chapter, ...(to.branch ? { toBranch: to.branch } : {}), fromStep: prev.step.key, toStep: step.key, sample: sm.sample.key, missing });
        }
      }
      let gone: Set<string> | null = null;
      for (const a of st.arrivals) if (a.kind === 'leave') {
        gone ??= new Set();
        for (const o of a.occ) gone.add(o);
      }
      prev = { step, visible: st.finish, gone };
    }
  }
  return breaks;
}
