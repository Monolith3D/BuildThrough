import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { type BuildConfig, type BuildMatrix, buildOverrideTokenMatches, selectBuildOverrideToken } from '../../core/build-lanes.js';
import { setEntryAtoms } from '../../core/carts.js';
import { type GizmoFace, type Quat, GIZMO_CAMERA, GIZMO_FACES, coverViewName, groundUp, qangle, qaxis, qmul, qrotate, viewLevel } from '../../core/gizmo-views.ts';
import { type TimelineRecord, type TimelineSequence, type TimelineState, type TimelineStep, type TimelineTrack, groupMemberIndex, narrationDuplicatePattern, sampleTimelineState, segmentSetMembers, timelineRecordTracks, visitTimelineStages } from '../../core/stage-timeline.js';
import { isContextGeneratorKind } from '../../core/project-plugins.js';
import type { CameraView } from '../../core/view-link.js';
import { at, must } from '../checked.ts';
import { benchUp, fromBelowBench } from '../frames/propose_cameras.ts';
import { ensureNodePluginsLoaded } from '../plugin_runtime.ts';
import { builderFile } from '../project_files.ts';
import { canonicalText } from '../storage_json.ts';
import { cameraInside, effectiveView } from './camera_check.ts';
import { branchLabel, compileGraph } from './compile.ts';
import { type CopyCompilation, type CopyContext, configuredCopyPlayback, validateCopy } from './copy.ts';
import { CAMERA_CLEAR_MM } from './framing.ts';
import { type JoinProof, type Said, acceptanceLookup, acceptedBy, identityShared, physicalIdentities, physicalIssues, proofOf, withProofScope } from './geometry.ts';
import { restEntryOf } from './ground.ts';
import { type GuideStep, guideScenes, stepJoin } from './guide.ts';
import { type Graph, type Join, benchInspection, dimensionValues, heldInHand, literalOf, withRest } from './model.ts';
import type { Operation } from './operations.ts';
import { type Project, BUILDER_ROOT, bodiesOf, isCheckedSample, loadProject } from './project.ts';
import { proofQueue } from './proof.ts';
import { type GraphModel, type SampleModel, buildModel, structure } from './resolve.ts';
import { sizeFiles } from './sizes.ts';
import { readGraphFile } from './store.ts';
import { Snapshot } from './timeline.ts';
import { addTo, errMsg, into, looseFastener, memoWeak, pushTo, sha256 } from './util.ts';
import { resolveMechanics } from './vars.ts';
import { type Vec3, cross, dot, len, sub, unit } from './vec.ts';
const { resolveCoverView, resolveStepFocus, resolveStepViewDetails } = await import('../../core/view-link.js');

interface GuideDocument {
  format: string;
  dataset: string;
  seq: TimelineSequence & { authority?: { version: 1; authoring: 'sequence'; joinGraphRev?: number } }
}
export const GATE_RULES = ['cameras', 'motion', 'timing', 'chapters', 'offsets', 'visibility', 'copy'] as const;
type GateRule = typeof GATE_RULES[number];
type DupMatch = NonNullable<ReturnType<typeof narrationDuplicatePattern>>;
export interface GateFailure {
  rule: GateRule;
  code: string;
  message: string;
  stage: string | null;
  step: string | null;
  part: string | null
  partName?: string;
  field?: string;
  sample?: string;
  join?: string;
  severity?: 'error' | 'info' | 'unproven';
  proofStatus?: string;
  identity?: string;
  accepted?: Said
}
interface GateReport {
  ok: boolean;
  format: 'monolith-guide-gate-v1';
  sequenceSha: string;
  graphRev: number | null;
  status: 'pass' | 'fail' | 'unproven'
  rules: Record<GateRule, { ok: boolean; status: 'pass' | 'fail' | 'unproven'; failures: number; unproven: number; information: number }>
  failures: GateFailure[];
  findings: GateFailure[];
  support: SupportEvidence[]
}
export interface SupportEvidence {
  join: string;
  sample: string;
  status: string;
  identity?: string;
  formerIdentity?: string;
  motionKeys?: string[];
  motionIncomplete?: string;
  collisions?: JoinProof['collisions'];
  why?: string
}
export interface GateScope {
  onlyJoins?: ReadonlySet<string>;
  onlySamples?: ReadonlySet<string>
}
interface GateOptions extends GateScope {
  model?: GraphModel;
  compiledCopy?: CopyCompilation;
  support?: SupportEvidence[]
  sizePlayback?: { graphRev?: number; families?: Record<string, { grid?: Record<string, number[]>; moves?: unknown[]; copies?: Record<string, Record<string, unknown>> }> } | null | undefined
}
interface GateContext extends GateScope {
  doc: GuideDocument;
  seq: TimelineSequence;
  graph: Graph | undefined;
  model: GraphModel | undefined
  copyPlayback?: Pick<CopyContext, 'playbackSamples' | 'playbackSteps'> | undefined;
  support: SupportEvidence[]
  records: TimelineRecord[];
  steps: TimelineStep[];
  byKey: Map<string, TimelineStep>;
  stepIndex: Map<string, number>;
  recordByKey: Map<string, TimelineRecord>
  members: Map<string, string[]>;
  parents: Map<string, string>;
  joinOf: (step: string) => string | undefined;
  sizePlayback: GateOptions['sizePlayback']
  configKeys: WeakMap<SampleModel, string>;
  tokenMatches: Map<string, Map<string, boolean>>;
  tokenSelections: Map<string, Map<string, string | null>>
  poseChains: Map<string, string[]>;
  dupIndex?: Map<string, DupMatch>;
  admitted?: { known: Set<string>; samples: Map<string, Set<string>> }
}
const keyOf = (s: TimelineStep): string => String(s.key ?? s.id ?? s._k ?? '');
const occ = (s: string): string => s.startsWith('occ|') ? s : `occ|${s}`;
const bare = (s: string): string => s.startsWith('occ|') ? s.slice(4) : s;
const near = (a: number[], b: number[], tol = 0.001): boolean => a.length === b.length && a.every((v, i) => Math.abs(v - (b[i] ?? Infinity)) <= tol);
const nearVec = (a: Vec3, b: Vec3, tol = 0.001): boolean => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;
const nearDelta = (a: Vec3, b: Vec3, ea: Vec3, eb: Vec3, tol = 0.001): boolean => Math.abs((a[0] - b[0]) - (ea[0] - eb[0])) <= tol && Math.abs((a[1] - b[1]) - (ea[1] - eb[1])) <= tol && Math.abs((a[2] - b[2]) - (ea[2] - eb[2])) <= tol;
const nearStrings = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
const fail = (rule: GateRule, code: string, message: string, record?: TimelineRecord, part?: string, field?: string, extra?: Partial<GateFailure>): GateFailure => ({ rule, code, message, stage: record?.stageId ?? null, step: record?.segment.stepKey ?? null, part: part ?? null, ...(field ? { field } : {}), ...extra });
const joinMatcher = (joinIds: readonly string[]): ((step: string) => string | undefined) => {
  const idSet = new Set(joinIds), cache = new Map<string, string | undefined>();
  return step => {
    if (cache.has(step)) return cache.get(step);
    let found: string | undefined;
    if (step.startsWith('js_')) {
      const rest = step.slice(3);
      if (idSet.has(rest)) found = rest;
      else for (let i = rest.lastIndexOf('_'); i >= 0; i = i > 0 ? rest.lastIndexOf('_', i - 1) : -1) if (idSet.has(rest.slice(0, i))) {
        found = rest.slice(0, i);
        break;
      }
    }
    cache.set(step, found);
    return found;
  };
};
const continuationChain = (c: GateContext, fromIndex: number): TimelineRecord[] => {
  const stageId = c.records[fromIndex]?.stageId, out: TimelineRecord[] = [];
  for (let i = fromIndex + 1; i < c.records.length; i++) {
    const next = c.records[i] as TimelineRecord;
    if (next.stageId !== stageId || !c.byKey.get(next.segment.stepKey)?.continues) break;
    out.push(next);
  }
  return out;
};
const walkIndex = (model: GraphModel | undefined): Map<string, number> => {
  const m = new Map<string, number>();
  model?.walk.forEach((id, i) => {
    if (!m.has(id)) m.set(id, i);
  });
  return m;
};

export function gateContext(raw: unknown, graph?: Graph, options: GateOptions = {}): GateContext {
  const doc = raw as GuideDocument;
  const seq = doc.seq;
  const steps = seq.steps;
  const records: TimelineRecord[] = [];
  const recordByKey = new Map<string, TimelineRecord>();
  visitTimelineStages(seq, r => {
    records.push(r);
    if (!recordByKey.has(r.segment.stepKey)) recordByKey.set(r.segment.stepKey, r);
  });
  return {
    doc, seq, graph, model: options.model, copyPlayback: options.compiledCopy ? configuredCopyPlayback({ doc, steps: options.compiledCopy.steps }) : undefined,
    support: options.support ?? [], records, steps, byKey: new Map(steps.map(s => [keyOf(s), s])), stepIndex: new Map(steps.map((s, i) => [keyOf(s), i])), recordByKey,
    members: groupMemberIndex(seq), parents: new Map((seq.groups ?? []).map(g => [g.id, g.parent ?? ''])),
    joinOf: joinMatcher((graph?.joins ?? []).map(j => j.id)), sizePlayback: options.sizePlayback,
    configKeys: new WeakMap(), tokenMatches: new Map(), tokenSelections: new Map(), poseChains: new Map(),
    ...(options.onlyJoins ? { onlyJoins: options.onlyJoins } : {}),
    ...(options.onlySamples ? { onlySamples: options.onlySamples } : {}),
  };
}
const inJoinScope = (c: GateContext, stepKey: string): boolean => {
  if (!c.onlyJoins) return true;
  const j = c.joinOf(stepKey);
  return !j || c.onlyJoins.has(j);
};
const scopedSamplesOf = (c: GateContext, samples: readonly SampleModel[]): SampleModel[] =>
  c.onlySamples ? samples.filter(sm => c.onlySamples?.has(sm.sample.key)) : [...samples];
const checkedSamplesOf = (c: GateContext, model: GraphModel, samples: readonly SampleModel[] = scopedSamplesOf(c, model.samples)): SampleModel[] => {
  const out = samples.filter(s => isCheckedSample(model.project, s.sample));
  if (!c.onlySamples) return out;
  const families = new Set(out.map(s => s.sample.family));
  for (const s of samples) if (!families.has(s.sample.family)) {
    families.add(s.sample.family);
    out.push(s);
  }
  return out;
};
const expand = (c: GateContext, record: TimelineRecord, token: string): string[] => token.startsWith('set|') ? segmentSetMembers(record.segment, c.seq).get(token.slice(4)) ?? [] : c.members.get(token) ?? [token];

const ZERO3: Vec3 = [0, 0, 0], ZERO_BASE = { vec: ZERO3, scoped: false } as const;
const EMPTY_STRINGS: readonly string[] = [], EMPTY_BODIES: readonly (readonly string[])[] = [];
const isExactZero = (v: Vec3): boolean => v[0] === 0 && v[1] === 0 && v[2] === 0;
const isSnapshot = (m: ReadonlyMap<string, Vec3> | undefined): m is Snapshot<Vec3> => m instanceof Snapshot;
const scopeIndexes = new WeakMap<object, Map<string, string[]>>();
const scopeMatrices = new WeakMap<GraphModel, BuildMatrix>();
const scopeConfigs = new WeakMap<SampleModel, BuildConfig>();
const rootTarget = (part: string): string => part.split('#')[0] ?? part;
const poseScopeIndex = (poses: Record<string, number[]>): Map<string, string[]> => memoWeak(scopeIndexes, poses, () => {
  const index = new Map<string, string[]>();
  for (const target of Object.keys(poses)) {
    const i = target.indexOf('#build:');
    if (i >= 0) pushTo(index, target.slice(0, i), target.slice(i + 1));
  }
  return index;
});
const poseScopes = (poses: Record<string, number[]>, part: string): string[] => poseScopeIndex(poses).get(part) ?? [];
const scopeInputs = (c: GateContext, sm: SampleModel): { matrix: BuildMatrix | null; config: BuildConfig } => ({
  matrix: c.model ? memoWeak(scopeMatrices, c.model, () => ({ axes: (c.model?.project?.space?.axes ?? []).map(axis => ({ id: axis.id, values: axis.values.map(code => ({ code })) })), rows: [], sections: [] }) as unknown as BuildMatrix) : null,
  config: memoWeak(scopeConfigs, sm, () => Object.fromEntries(Object.entries(sm.sample?.params ?? {}).map(([axis, value]) => [axis, String(value)]))),
});
const configKeyOf = (c: GateContext, sm: SampleModel): string => {
  let key = c.configKeys.get(sm);
  if (key === undefined) {
    const { matrix, config } = scopeInputs(c, sm);
    c.configKeys.set(sm, key = matrix ? (matrix.axes ?? []).map(a => `${a.id}=${config[a.id] ?? ''}`).join('\0') : '');
  }
  return key;
};
const targetInSample = (c: GateContext, target: string, sm: SampleModel): boolean => {
  const i = target.indexOf('#build:');
  if (i < 0) return true;
  const token = target.slice(i + 1);
  const ckey = configKeyOf(c, sm);
  const byCfg = into(c.tokenMatches, token, () => new Map<string, boolean>());
  let hit = byCfg.get(ckey);
  if (hit === undefined) {
    const { matrix, config } = scopeInputs(c, sm);
    byCfg.set(ckey, hit = buildOverrideTokenMatches(matrix, token, config));
  }
  return hit;
};
const selectToken = (c: GateContext, tokens: string[], sm: SampleModel): string | null => {
  const tkey = tokens.length === 1 ? (tokens[0] as string) : tokens.join('\0');
  const ckey = configKeyOf(c, sm);
  const byCfg = into(c.tokenSelections, tkey, () => new Map<string, string | null>());
  let hit = byCfg.get(ckey);
  if (hit === undefined) {
    const { matrix, config } = scopeInputs(c, sm);
    const raw = selectBuildOverrideToken(matrix, config, tokens);
    byCfg.set(ckey, hit = typeof raw === 'string' ? raw : null);
  }
  return hit;
};
const poseChain = (c: GateContext, part: string): string[] => {
  let chain = c.poseChains.get(part);
  if (chain) return chain;
  const seen = new Set<string>();
  chain = [];
  for (let cur = part; cur && !seen.has(cur); cur = cur === part ? c.seq.roleGroup?.[rootTarget(part)] ?? '' : c.parents.get(cur) ?? '') {
    seen.add(cur);
    chain.push(cur);
  }
  c.poseChains.set(part, chain);
  return chain;
};
const dupIndexOf = (c: GateContext): Map<string, DupMatch> => {
  if (c.dupIndex) return c.dupIndex;
  const index = c.dupIndex = new Map<string, DupMatch>();
  for (const stageId of c.seq.stageOrder ?? Object.keys(c.seq.stageTimelines ?? {})) {
    const stage = c.seq.stageTimelines?.[stageId];
    if (stage) for (const pattern of stage.narrationDuplicates ?? []) {
      const t = 'tmpdup|' + String(pattern.id || '');
      if (!index.has(t)) index.set(t, { stageId, stage, pattern });
    }
  }
  return index;
};
const recordInSample = (c: GateContext, r: TimelineRecord, sm: SampleModel): boolean => {
  const samples = c.copyPlayback?.playbackSamples;
  if (!samples) return true;
  const idx = c.admitted ??= { known: new Set(c.copyPlayback?.playbackSteps ?? []), samples: new Map(samples.map(s => [s.sample, new Set(s.steps)])) };
  return !idx.known.has(r.segment.stepKey) || !!idx.samples.get(sm.sample.label)?.has(r.segment.stepKey);
};

const ISO: Vec3 = GIZMO_CAMERA;
const RIGHT = unit(cross([0, 1, 0], ISO));
const UP = unit(cross(ISO, RIGHT));
const IDENTITY: Quat = [0, 0, 0, 1];
const FACE_NAMES = new Set<string>(GIZMO_FACES.map(f => f.label));
const qUnit = (q: number[]): Quat => q.map(v => v / Math.hypot(...q)) as Quat;
const screenProj = (q: Quat, v: Vec3): Vec3 => {
  const r = qrotate(q, v);
  return sub(r, ISO.map(x => x * dot(r, ISO)) as Vec3);
};
const screenAngle = (p: Vec3): number => Math.atan2(dot(p, RIGHT), dot(p, UP)) * 180 / Math.PI;
function snap(direction: Vec3, vertical: Vec3 = [0, 1, 0]): Quat {
  const d = unit(direction);
  const w = 1 + dot(d, ISO);
  const q = w < 1e-8 ? qUnit([-d[1], d[0], 0, 0]) : qUnit([...cross(d, ISO), w]);
  const pv = screenProj(q, vertical);
  let t: number | null = len(pv) < 0.05 ? null : screenAngle(pv);
  if (t === null) for (let best = -Infinity, i = 0, axes: Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]; i < axes.length; i++) {
    const p = screenProj(q, axes[i] as Vec3), score = dot(p, UP) / len(p);
    if (score > best) {
      best = score;
      t = screenAngle(p);
    }
  }
  return qUnit(qmul(qaxis(ISO, (t ?? 0) * Math.PI / 180), q));
}
let callable: Quat[] | null = null;
export function gizmoViews(): Quat[] {
  if (callable) return callable;
  const seeds: Quat[] = [IDENTITY];
  for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) if (x || y || z) {
    const d = unit([x, y, z]);
    const theta = Number((Math.atan2(d[0], d[2]) * 180 / Math.PI).toFixed(1)) * Math.PI / 180;
    const phi = Math.max(0.5, Math.min(179.5, Number((Math.acos(d[1]) * 180 / Math.PI).toFixed(1)))) * Math.PI / 180;
    const dir: Vec3 = [Math.sin(phi) * Math.sin(theta), Math.cos(phi), Math.sin(phi) * Math.cos(theta)];
    for (const face of GIZMO_FACES) seeds.push(snap(dir, groundUp(face.label)));
  }
  const rotations = [IDENTITY];
  const hash = (q: Quat): string => {
    const s = (q.find(x => Math.abs(x) > 1e-6) ?? 1) < 0 ? -1 : 1;
    return q.map(x => Math.round(x * s * 1e5)).join(',');
  };
  const seen = new Set([hash(IDENTITY)]);
  for (let i = 0; i < rotations.length; i++) for (const a of [RIGHT, UP, ISO]) {
    const q = qUnit(qmul(qaxis(a, Math.PI / 2), rotations[i] as Quat)), k = hash(q);
    if (!seen.has(k)) {
      seen.add(k);
      rotations.push(q);
    }
    if (rotations.length > 24) throw new Error('Gizmo quarter-turn group exceeded 24 rotations');
  }
  return callable = seeds.flatMap(q => rotations.map(r => qUnit(qmul(r, q))));
}
export const viewOf = (c: GateContext, index: number, variant: string): CameraView | null => effectiveView(c.steps, index, variant);

function checkCameraClear(c: GateContext): GateFailure[] {
  if (!c.model) return [];
  const model = c.model;
  const checked = c.onlySamples ? checkedSamplesOf(c, model) : undefined;
  const only = c.onlyJoins ? new Set(c.records.filter(r => inJoinScope(c, r.segment.stepKey)).map(r => r.segment.stepKey)) : undefined;
  const failures: GateFailure[] = [], seen = new Set<string>();
  for (const cover of [false, true]) for (const hit of cameraInside(c.doc, model, cover, undefined, c.copyPlayback, only, true, checked)) if (!seen.has(hit.step)) {
    seen.add(hit.step);
    failures.push(fail('cameras', 'CAMERA_INSIDE_PART', `The camera stands inside ${hit.part}, or within ${CAMERA_CLEAR_MM} mm of it, when the step's view fits its focus: the reader sees a flat fill (a zoom of ${hit.clearZoom.toFixed(3)} keeps it clear)`, c.recordByKey.get(hit.step), hit.part, undefined, { sample: hit.sample }));
  }
  return failures;
}

export function checkFocusShown(c: GateContext): GateFailure[] {
  const failures: GateFailure[] = [];
  for (const r of c.records) {
    if (!inJoinScope(c, r.segment.stepKey)) continue;
    const step = c.byKey.get(r.segment.stepKey) as (TimelineStep & { focus?: string[] }) | undefined;
    const carried = !step?.focus && !step?.continues;
    const focus = (step?.focus ?? (carried ? resolveStepFocus(c.steps, c.stepIndex.get(r.segment.stepKey) ?? -1) : [])).map(String);
    if (!focus.length) continue;
    const shown = new Set([...r.start.visible, ...r.finish.visible]);
    const parts = (k: string): string[] => {
      if (k.startsWith('set|')) return expand(c, r, k);
      return c.members.get(k) ?? (k.startsWith('occ|') || k.startsWith('tmpdup|') ? [k] : []);
    };
    if (!focus.some(k => !parts(k).length) && !focus.some(k => parts(k).some(p => shown.has(p)))) failures.push(fail('cameras', 'FOCUS_HIDDEN', `The step ${carried ? 'carries on an aim at' : 'frames'} ${focus.slice(0, 3).join(', ')}, none of which it shows: the reader looks at empty space`, r, focus[0], undefined, carried ? { severity: 'info' } : undefined));
  }
  return failures;
}

const viewQuat = (v: { r: number[]; f?: number | boolean }): Quat => {
  const q = qUnit(v.r);
  return v.f ? qmul(q, [0, 1, 0, 0]) : q;
};
const gizmoTurnCache = new Map<string, boolean>();
const isGizmoTurn = (q: Quat): boolean => {
  const key = `${q[0]},${q[1]},${q[2]},${q[3]}`, hit = gizmoTurnCache.get(key);
  if (hit !== undefined) return hit;
  const ok = gizmoViews().some(p => qangle(p, q) <= 0.51);
  if (gizmoTurnCache.size > 4096) gizmoTurnCache.clear();
  gizmoTurnCache.set(key, ok);
  return ok;
};
const asView = (raw: unknown): { r: number[]; f?: number | boolean } | null => {
  if (!raw) return null;
  return Array.isArray(raw) ? { r: raw as number[] } : raw as { r: number[]; f?: number | boolean };
};

export function checkCameras(c: GateContext): GateFailure[] {
  const failures: GateFailure[] = [];
  const camFail = (code: string, msg: string, r?: TimelineRecord, field?: string, extra?: Partial<GateFailure>): void => {
    failures.push(fail('cameras', code, msg, r, undefined, field, extra));
  };
  let restLookup: { byId: Map<string, Join>; chapterOf: ReadonlyMap<string, string | null>; entries: Map<string, ReturnType<typeof restEntryOf>> } | null = null;
  const groundReason = (r: TimelineRecord, face: string): string | null => {
    if (!c.graph) return null;
    if (!restLookup) {
      const g = resolveMechanics(c.graph).graph;
      restLookup = { byId: new Map(g.joins.map(j => [j.id, j])), chapterOf: c.model?.chapterOf ?? structure(g).chapterOf, entries: new Map() };
    }
    const own = c.joinOf(r.segment.stepKey) ?? '';
    let entry = restLookup.entries.get(own);
    if (!restLookup.entries.has(own)) restLookup.entries.set(own, entry = restEntryOf(restLookup.byId, restLookup.chapterOf, own));
    return entry?.rests && (heldInHand(entry.rests) ? entry.id === own : literalOf(entry.rests.face) === face) && entry.rests.reason.trim() ? entry.rests.reason : null;
  };
  const frame = new Set<string>();
  const extrusion = /(?:^|[^0-9A-Za-z])(?:[A-Za-z][A-Za-z0-9]*-)?(?:15|20|30|40|45|60|80){2}[-_ ]\d{2,4}(?:mm)?(?:$|[^0-9A-Za-z])/i;
  for (const p of c.model?.project.occ.values() ?? []) if (extrusion.test(p.name)) frame.add(occ(p.occId));
  for (const g of c.seq.groups ?? []) if (extrusion.test(g.name ?? '')) for (const p of c.members.get(g.id) ?? []) frame.add(p);
  const variants = [...new Set(c.steps.flatMap(s => Object.keys(s.views ?? {})))];
  const coversSeen = new Set<string>();
  if (!variants.length) variants.push('0');
  c.steps.forEach((s, index) => {
    if (!s.isStageThumbnail) return;
    const key = keyOf(s), record = c.recordByKey.get(key);
    for (const variant of variants) if (!coverViewName(asView(resolveCoverView(c.steps, index, variant)) ?? { r: [...IDENTITY] })) camFail('COVER_NOT_SQUARE', 'The stage tile is not seen square: its view is no face or face-and-top-or-bottom-edge cell rolled 0 or 180 degrees', record, `cover.views.${variant}`, { step: key });
  });
  for (const r of c.records) {
    if (!inJoinScope(c, r.segment.stepKey)) continue;
    const index = c.stepIndex.get(r.segment.stepKey) ?? -1;
    for (const variant of variants) {
      const v = viewOf(c, index, variant);
      if (!v || !Array.isArray(v.r) || v.r.length !== 4 || !v.r.every((n: unknown) => typeof n === 'number' && Number.isFinite(n)) || Math.abs(Math.hypot(...v.r) - 1) > 0.001) {
        camFail('VIEW_MISSING_OR_INVALID', `Step has no effective unit view for variant ${variant}`, r, `views.${variant}`);
        continue;
      }
      const q = viewQuat(v);
      const ck = `${index}|${variant}`;
      const coverView = coversSeen.has(ck) ? null : asView(c.steps[index]?.cover?.views?.[variant]);
      coversSeen.add(ck);
      if (!isGizmoTurn(q)) camFail('VIEW_NOT_GIZMO', 'The effective view is outside cube, home, tip, spin and roll states', r, `views.${variant}`);
      if (coverView && Array.isArray(coverView.r) && coverView.r.length === 4 && !isGizmoTurn(viewQuat(coverView))) camFail('VIEW_NOT_GIZMO', 'The cover view is outside cube, home, tip, spin and roll states', r, `cover.views.${variant}`);
      if (v.ground && !FACE_NAMES.has(v.ground.face)) {
        camFail('GROUND_FACE_INVALID', 'The declared ground is not a gizmo face', r);
        continue;
      }
      const benchAt = v.ground && benchUp(v.ground.face as GizmoFace);
      if (benchAt && fromBelowBench(v.r, v.f ? [-benchAt[0], benchAt[1], -benchAt[2]] : benchAt)) camFail('VIEW_BELOW_BENCH', `The view looks at work resting on its ${v.ground?.face} face from below the bench`, r, `views.${variant}`);
      if (v.ground && !v.ground.reason?.trim() && !groundReason(r, v.ground.face)) camFail('GROUND_REASON_MISSING', 'A ground declared at a camera change needs its physical reason', r, `views.${variant}.ground.reason`);
      const level = viewLevel(q, (v.ground?.face ?? 'BOTTOM') as GizmoFace, 1);
      if ((v.ground || !frame.size || r.finish.visible.some(k => frame.has(k))) && !level.exempt && !level.level) camFail(v.ground ? 'GROUND_VIEW_INVALID' : 'VIEW_TILTED', `Screen up differs from ${v.ground?.face ?? 'model up'} by ${level.tiltDeg.toFixed(2)} degrees`, r, `views.${variant}`);
    }
  }
  return failures;
}

export function checkMotion(c: GateContext): GateFailure[] {
  if (!c.graph || !c.model) return [];
  const failures: GateFailure[] = [];
  const model = c.model;
  const recordOfJoin = new Map<string, TimelineRecord>();
  for (const r of c.records) {
    const j = c.joinOf(r.segment.stepKey);
    if (j && (!c.onlyJoins || c.onlyJoins.has(j)) && !recordOfJoin.has(j)) recordOfJoin.set(j, r);
  }
  const joins = [...recordOfJoin.keys()];
  const leadingByJoin = new Map<string, GateFailure[]>();
  const activeSamples = scopedSamplesOf(c, model.samples);
  for (const sm of activeSamples) if (sm.problems?.length) {
    let unproven: Set<string> | null = null;
    for (const p of sm.problems) if (p.code === 'ARRIVAL_FROM_LEADING_SIDE' && p.join && recordOfJoin.has(p.join)) {
      if (!unproven) {
        unproven = new Set();
        for (const q of sm.problems) if (q.code === 'ENTRY_SIDE_UNPROVEN' && q.join) unproven.add(`${q.join}\0${q.subject ?? '\u0001'}`);
      }
      pushTo(leadingByJoin, p.join, fail('motion', 'ARRIVAL_FROM_LEADING_SIDE', p.message, recordOfJoin.get(p.join), p.subject, undefined, { join: p.join, sample: sm.sample.label, ...(unproven.has(`${p.join}\0${p.subject ?? '\u0001'}`) ? { severity: 'unproven' } : {}) }));
    }
  }
  for (const join of joins) for (const f of leadingByJoin.get(join) ?? []) failures.push(f);
  const supportByKey = new Map<string, SupportEvidence>();
  for (const p of c.support) {
    const k = `${p.join}\0${p.sample}`;
    if (!supportByKey.has(k)) supportByKey.set(k, p);
  }
  const accept = acceptanceLookup(model);
  const shared = identityShared(model);
  const perJoin: GateFailure[][] = joins.map(() => []);
  for (const sm of checkedSamplesOf(c, model, activeSamples)) {
    let idOf: ((join: string) => string) | null = null;
    for (let ji = 0; ji < joins.length; ji++) {
      const join = joins[ji] as string;
      if (!sm.nodes.get(join)?.exists) continue;
      const record = recordOfJoin.get(join);
      const out = perJoin[ji] as GateFailure[];
      const ev = supportByKey.get(`${join}\0${sm.sample.label}`);
      const identity = (idOf ??= physicalIdentities(model, sm, undefined, false, shared))(join);
      if (!ev || ev.identity !== identity) out.push(fail('motion', 'MOTION_UNPROVEN', 'No current physical identity establishes clearance for this configured operation', record, undefined, undefined, { join, sample: sm.sample.label, severity: 'unproven', proofStatus: ev?.status ?? 'pending' }));
      if (!ev || ev.status === 'proven') continue;
      const row = { join, identity: ev.identity ?? '', motionKeys: ev.motionKeys ?? [], status: ev.status as JoinProof['status'], ...(ev.formerIdentity ? { formerIdentity: ev.formerIdentity } : {}), ...(ev.motionIncomplete ? { motionIncomplete: ev.motionIncomplete } : {}), ...(ev.collisions ? { collisions: ev.collisions } : {}), ...(ev.why ? { why: ev.why } : {}) };
      for (const issue of physicalIssues([{ family: sm.sample.family, checkedAt: ev.sample, joins: [row] }])) {
        const accepted = ev.identity === identity ? acceptedBy(model, issue, accept) : null;
        out.push(fail('motion', issue.code === 'SWEEP_COLLISION' ? 'MOTION_COLLISION' : 'MOTION_UNPROVEN', issue.message, record, issue.parts[0], undefined, { join, sample: issue.sample, identity: issue.identity, proofStatus: ev.status, ...(accepted ? { severity: 'info', accepted } : issue.code === 'CAD_GEOMETRY_GAP' ? { severity: 'unproven' } : {}) }));
      }
    }
  }
  for (const list of perJoin) for (const f of list) failures.push(f);
  return failures;
}

export function checkTiming(c: GateContext): GateFailure[] {
  const failures: GateFailure[] = [];
  let slotsByJoin: Map<string, Map<number, Map<SampleModel, Set<string>>>> | null = null;
  const scheduledSlots = (): Map<string, Map<number, Map<SampleModel, Set<string>>>> => {
    if (slotsByJoin) return slotsByJoin;
    slotsByJoin = new Map();
    for (const sm of c.model?.samples ?? []) for (const state of sm.states?.values() ?? []) for (const beat of state.plan) for (const move of beat.moves) {
      if (move.at === undefined || Number.isNaN(move.at)) continue;
      for (const op of move.ops) if (op.phases[move.phase]) {
        const bySm = into(into(slotsByJoin, op.join, () => new Map()), move.at * 500, () => new Map());
        for (const p of op.movers) addTo(bySm, sm, occ(p));
      }
    }
    return slotsByJoin;
  };
  for (const r of c.records) {
    if (!inJoinScope(c, r.segment.stepKey)) continue;
    const join = c.joinOf(r.segment.stepKey);
    const trackMemo = new Map<TimelineTrack, boolean>();
    const scheduled = (t: TimelineTrack): boolean => {
      const hit = trackMemo.get(t);
      if (hit !== undefined) return hit;
      let ok = false;
      if (c.model && join && t.durationMs === 500 && !Number.isNaN(t.startMs)) {
        const bySm = scheduledSlots().get(join)?.get(t.startMs);
        if (bySm) {
          const targets = expand(c, r, t.target).map(rootTarget);
          for (const [sm, movers] of bySm) if (targets.some(p => movers.has(p)) && targetInSample(c, t.target, sm)) {
            ok = true;
            break;
          }
        }
      }
      trackMemo.set(t, ok);
      return ok;
    };
    const derivedSpan = Math.max(500, ...r.segment.tracks.map(t => t.startMs + t.durationMs));
    const scheduledSpan = r.segment.durationMs === derivedSpan && r.segment.tracks.some(t => t.startMs > 0) && r.segment.tracks.every(t => t.startMs === 0 ? t.durationMs === 500 : scheduled(t));
    for (const [field, s] of [['segment', r.segment], ['bridgeBefore', r.segment.bridgeBefore]] as const) {
      if (!s) continue;
      if (s.durationMs !== 500 && !(field === 'bridgeBefore' && r.stageIndex === 0 && s.durationMs === 0) && !(field === 'segment' && scheduledSpan)) failures.push(fail('timing', 'SEGMENT_DURATION', 'Motion uses the 500 ms baseline, with a zero-duration stage entry', r, undefined, field + '.durationMs'));
      if (field === 'bridgeBefore' && s.tracks?.length) failures.push(fail('timing', 'BRIDGE_MOTION', 'Bridge motion must be represented by a step', r, undefined, field + '.tracks'));
      for (const t of s.tracks ?? []) {
        if ((t.durationMs !== 500 || t.startMs !== 0) && !(field === 'segment' && scheduled(t))) failures.push(fail('timing', 'TRACK_TIMING', 'Every track lasts 500 ms and starts at zero or its checked concurrent train slot', r, t.target, field + '.tracks'));
        if (t.behaviors?.staggerMs !== undefined && t.behaviors.staggerMs !== 500) failures.push(fail('timing', 'STAGGER_TIMING', 'Track order uses the 500 ms stagger', r, t.target));
      }
      if ('behaviors' in s && s.behaviors?.staggerMs !== undefined && s.behaviors.staggerMs !== 500) failures.push(fail('timing', 'STAGGER_TIMING', 'Segment stagger is 500 ms', r));
    }
  }
  return failures;
}

export function checkChapters(c: GateContext): GateFailure[] {
  const failures: GateFailure[] = [];
  const order = c.seq.stageOrder ?? [];
  const opened = new Set<string>();
  const labels = new Set<string>();
  const walked: string[] = [];
  let previous = '';
  for (const s of c.steps) if (s.stageId !== previous) {
    const stage = s.stageId ?? '';
    if (opened.has(stage)) failures.push(fail('chapters', 'STAGE_REOPENED', 'A chapter is opened more than once', c.recordByKey.get(keyOf(s))));
    opened.add(stage);
    walked.push(stage);
    previous = stage;
  }
  if (!nearStrings(order, walked)) failures.push(fail('chapters', 'STAGE_ORDER', 'Stage order differs from the order of the step chapters'));
  for (const id of order) {
    const label = c.seq.stageTimelines?.[id]?.label;
    if (!label || labels.has(label)) failures.push(fail('chapters', 'CHAPTER_DUPLICATE', 'Every stage has one distinct chapter label', undefined, undefined, undefined, { stage: id }));
    labels.add(label ?? '');
  }
  if (c.graph && !c.onlySamples) {
    const st = c.model?.walk && c.model?.chapterOf && c.model?.chainStart ? c.model : structure(c.graph);
    const declared: string[] = [];
    const joinById = new Map(withRest(c.graph).joins.map(x => [x.id, x]));
    for (const id of st.walk) {
      const j = must(joinById.get(id), 'walk join');
      if (!stepJoin({ graph: c.graph }, j.id)) continue;
      const chapter = st.chapterOf.get(id) ?? branchLabel(c.model, st.chainStart.get(id) ?? id, c.graph);
      if (!declared.includes(chapter)) declared.push(chapter);
    }
    const actual = order.map(id => c.seq.stageTimelines?.[id]?.label ?? '');
    if (!nearStrings(declared, actual)) {
      const mismatch = actual.findIndex((name, i) => name !== declared[i]);
      const stage = order[mismatch < 0 ? order.length - 1 : mismatch];
      failures.push(fail('chapters', 'DECLARED_CHAPTERS', `Compiled chapters ${JSON.stringify(actual)} differ from declared chapters ${JSON.stringify(declared)}`, c.records.find(r => r.stageId === stage), undefined, undefined, { stage: stage ?? null }));
    }
  }
  if (!nearStrings(c.records.map(r => r.segment.stepKey), c.steps.map(keyOf))) failures.push(fail('chapters', 'STEP_TIMELINE_ORDER', 'Every step has exactly one segment in chapter order'));
  return failures;
}

const startsUnturned = (records: readonly TimelineRecord[], part: string, accept: (target: string) => boolean = () => true): boolean => {
  const turn = records.flatMap(next => timelineRecordTracks(next)).find(t => t.channel === 'rotation' && rootTarget(t.target) === part && accept(t.target) && Array.isArray(t.from));
  return !turn || (turn.from as number[]).slice(0, 3).every(v => Math.abs(v) <= 1e-6);
};

export function checkOffsets(c: GateContext): GateFailure[] {
  const failures: GateFailure[] = [], model = c.model;
  type BaseEntry = { readonly vec: Vec3; readonly scoped: boolean };
  type StartOcc = { part: string; id: string; base: BaseEntry; order: number };
  type StartCheck = { index: number; r: TimelineRecord; join: string; startOccs: StartOcc[]; nonZeroOrScoped: StartOcc[]; zeroById: Map<string, StartOcc[]>; zeroMayInit: StartOcc[]; trackParts: { target: string; scoped: boolean; parts: string[] }[]; staticOwn: Set<string> | null; later: TimelineRecord[] | null; chain: Set<TimelineRecord> | null };
  type FinishSuspect = { raw: string; p: string; entry: BaseEntry };
  type ResultCheck = { index: number; r: TimelineRecord; join: string; step: GuideStep | undefined; beat: number; finishBase: Map<string, BaseEntry>; nonZeroOrScoped: FinishSuspect[] };
  type MemberPos = { id: string; arr: readonly string[]; pos: Map<string, number>; order: number; hasDup: boolean; hasRawOcc: boolean; fallback: boolean; nonZeroCount: number; hasMoving: boolean; active: boolean; seenStamp: number; prevStamp: number; poStamp: number };
  const perRecord: GateFailure[][] = c.records.map(() => []);
  const perRecordResult: GateFailure[][] = c.records.map(() => []);
  const startChecksByWalk = new Map<number, StartCheck[]>();
  const resultChecksByWalk = new Map<number, ResultCheck[]>();
  const walkAt = walkIndex(model);
  const stepsByJoin = new Map<string, GuideStep[]>();
  if (model) for (const st of model.steps ?? []) pushTo(stepsByJoin, st.join, st);
  let maxStartWalk = -1;
  let maxResultWalk = -1;
  let previous: TimelineRecord | undefined;
  const activeSamples = model ? scopedSamplesOf(c, model.samples) : [];
  let stateBases: WeakMap<Record<string, number[]>, Map<string, BaseEntry>> | null = new WeakMap();
  const baseOf = (state: TimelineState, part: string): BaseEntry => {
    const byPart = memoWeak(stateBases as WeakMap<Record<string, number[]>, Map<string, BaseEntry>>, state.pose, () => new Map());
    const hit = byPart.get(part);
    if (hit) return hit;
    const scopes = poseScopeIndex(state.pose);
    let x = 0;
    let y = 0;
    let z = 0;
    let scoped = false;
    for (const cur of poseChain(c, part)) {
      if (!scoped && !cur.includes('#build:') && scopes.has(cur)) scoped = true;
      const v = state.pose[cur];
      if (v?.length === 3) {
        x += v[0] as number;
        y += v[1] as number;
        z += v[2] as number;
      }
    }
    const entry: BaseEntry = !scoped && x === 0 && y === 0 && z === 0 ? ZERO_BASE : { vec: [x, y, z], scoped };
    byPart.set(part, entry);
    return entry;
  };
  for (let index = 0; index < c.records.length; index++) {
    const r = c.records[index] as TimelineRecord, out = perRecord[index] as GateFailure[];
    if (!inJoinScope(c, r.segment.stepKey)) {
      previous = r;
      continue;
    }
    const recTracks = timelineRecordTracks(r);
    const tracks = [...recTracks, ...(r.segment.bridgeBefore?.tracks ?? [])];
    const prev = previous?.stageId === r.stageId ? previous : null;
    const poseChanged = !!prev && prev.finish.pose !== r.start.pose;
    const priorVisible = prev && (poseChanged || tracks.some(t => t.channel === 'translation')) ? new Set(prev.finish.visible) : null;
    if (prev && poseChanged && priorVisible) {
      const moved = new Set(tracks.flatMap(t => expand(c, r, t.target)));
      const checkJump = (target: string, part: string): void => {
        if (!nearVec(baseOf(prev.finish, target).vec, baseOf(r.start, target).vec) && !moved.has(target) && !moved.has(part)) out.push(fail('offsets', 'PART_JUMP', 'A shown part changes offset between steps without a track', r, target));
      };
      for (const part of r.start.visible) if (priorVisible.has(part) && part.startsWith('occ|')) {
        const pScopes = poseScopes(prev.finish.pose, part);
        const sScopes = poseScopes(r.start.pose, part);
        if (!pScopes.length && !sScopes.length) checkJump(part, part);
        else for (const lane of new Set([part, ...pScopes.map(t => part + '#' + t), ...sScopes.map(t => part + '#' + t)])) checkJump(lane, part);
      }
    }
    for (const t of tracks) if (t.channel === 'translation') {
      let preceding: TimelineTrack | undefined, bestEnd = -Infinity;
      for (const p of tracks) if (p !== t && p.channel === 'translation' && p.target === t.target) {
        const end = p.startMs + p.durationMs;
        if (end <= t.startMs && end > bestEnd) {
          bestEnd = end;
          preceding = p;
        }
      }
      for (const part of expand(c, r, t.target)) {
        if (preceding && Array.isArray(t.from) && (!Array.isArray(preceding.to) || !near(preceding.to as number[], t.from as number[]))) out.push(fail('offsets', 'TRACK_START_JUMP', 'A scheduled leg jumps away from the preceding leg', r, part));
        else if (!preceding && prev && priorVisible?.has(rootTarget(part)) && Array.isArray(t.from) && !near(baseOf(prev.finish, part).vec, t.from as number[])) out.push(fail('offsets', 'TRACK_START_JUMP', 'A shown part jumps to the start of its next track', r, part));
      }
    }
    const join0 = c.joinOf(r.segment.stepKey), next = c.records[index + 1];
    if (model && join0 && r.segment.stepKey === `js_${join0}`) {
      const startOccs: StartOcc[] = [];
      const nonZeroOrScoped: StartOcc[] = [];
      const zeroById = new Map<string, StartOcc[]>();
      for (const part of r.start.visible) if (part.startsWith('occ|')) {
        const item: StartOcc = { part, id: bare(part), base: baseOf(r.start, part), order: startOccs.length };
        startOccs.push(item);
        if (item.base.scoped || !nearVec(item.base.vec, ZERO3)) nonZeroOrScoped.push(item);
        else pushTo(zeroById, item.id, item);
      }
      const trackParts = recTracks.map(t => ({ target: t.target, scoped: t.target.includes('#build:'), parts: expand(c, r, t.target).map(rootTarget) }));
      const staticOwn = trackParts.some(tp => tp.scoped) ? null : new Set(trackParts.flatMap(tp => tp.parts));
      const walkPos = walkAt.get(join0) ?? -1;
      if (walkPos > maxStartWalk) maxStartWalk = walkPos;
      pushTo(startChecksByWalk, walkPos, { index, r, join: join0, startOccs, nonZeroOrScoped, zeroById, zeroMayInit: [], trackParts, staticOwn, later: null, chain: null });
    }
    if (model && join0 && !(next?.stageId === r.stageId && c.byKey.get(next.segment.stepKey)?.continues)) {
      const stepKey = r.segment.stepKey;
      const step = stepsByJoin.get(join0)?.find(st => st.key === stepKey || (stepKey.startsWith(st.key + '_b') && /^\d+$/.test(stepKey.slice(st.key.length + 2))));
      const beat = step && stepKey !== step.key ? Number(stepKey.slice(step.key.length + 2)) - 1 : 0;
      const finishBase = new Map<string, BaseEntry>();
      const nonZeroOrScoped: FinishSuspect[] = [];
      for (const p of r.finish.visible) if (p.startsWith('occ|')) {
        const raw = p.slice(4);
        const entry = baseOf(r.finish, p);
        finishBase.set(raw, entry);
        if (entry !== ZERO_BASE) nonZeroOrScoped.push({ raw, p, entry });
      }
      const walkPos = walkAt.get(join0) ?? -1;
      if (walkPos > maxResultWalk) maxResultWalk = walkPos;
      pushTo(resultChecksByWalk, walkPos, { index, r, join: join0, step, beat, finishBase, nonZeroOrScoped });
    }
    previous = r;
  }
  stateBases = null;
  if (model && (startChecksByWalk.size || resultChecksByWalk.size)) {
    const occCache = new Map<string, string>();
    const occOf = (id: string): string => {
      let v = occCache.get(id);
      if (v === undefined) occCache.set(id, v = occ(id));
      return v;
    };
    const nonBaseOf = (after: readonly string[], base: readonly string[], pos?: Map<string, number> | null): readonly string[] => {
      if (!base.length) return after;
      if (after === base) return EMPTY_STRINGS;
      let out: string[] | null = null;
      if (pos && after.length >= base.length && base.every((p, i) => after[i] === p)) {
        for (let i = base.length; i < after.length; i++) if ((pos.get(after[i] as string) ?? i) >= base.length) (out ??= []).push(after[i] as string);
        return out ?? EMPTY_STRINGS;
      }
      const set = new Set(base);
      for (let i = 0; i < after.length; i++) if (!set.has(after[i] as string)) (out ??= []).push(after[i] as string);
      return out ?? EMPTY_STRINGS;
    };
    const checkedSet = new Set(checkedSamplesOf(c, model, activeSamples));
    const initNonZeroBySm = new Map<SampleModel, Map<string, Vec3>>();
    const everNonZeroInit = new Set<string>();
    const maxFirstWritten = new Map<string, number>();
    for (const sm of activeSamples) {
      if ((!checkedSet.has(sm) && !startChecksByWalk.size) || !sm.sample?.occIds || !sm.initialPose) continue;
      const initMap = new Map<string, Vec3>();
      const addInit = (id: string): void => {
        if (initMap.has(id)) return;
        const v = sm.initialPose(id);
        if (!isExactZero(v)) {
          initMap.set(id, v);
          everNonZeroInit.add(id);
        }
      };
      for (const src of [sm.sample.occIds, sm.sample.narration?.keys(), sm.instanceOf?.keys()]) if (src) for (const id of src) addInit(id);
      initNonZeroBySm.set(sm, initMap);
      if (startChecksByWalk.size && initMap.size) {
        const firstAt = new Map<string, number>();
        const markFirst = (p: string, w: number): void => {
          if (initMap.has(p) && !firstAt.has(p)) firstAt.set(p, w);
        };
        for (let w = 0; w <= maxStartWalk && firstAt.size < initMap.size; w++) {
          const id = model.walk[w] as string, node = sm.nodes.get(id);
          if (!node?.exists || node.lifetime === 'step' || (node.join && benchInspection(node.join))) continue;
          for (const inst of node.instances) for (const p of inst.startParts) markFirst(p, w);
          for (const op of sm.operations.get(id) ?? []) for (const p of op.movers) markFirst(p, w);
        }
        for (const p of initMap.keys()) {
          const fw = firstAt.get(p) ?? Infinity;
          if (fw > (maxFirstWritten.get(p) ?? -1)) maxFirstWritten.set(p, fw);
        }
      }
    }
    if (everNonZeroInit.size) for (const [walkPos, list] of startChecksByWalk) for (const rec of list) for (const [id, items] of rec.zeroById) if (everNonZeroInit.has(id) && (maxFirstWritten.get(id) ?? Infinity) >= walkPos) for (const item of items) rec.zeroMayInit.push(item);
    const splitHits: { idx: number; p: string }[] = [];
    let effCkey = '', effByState = new WeakMap<TimelineState, Map<string, Vec3>>();
    const effectiveFor = (state: TimelineState, part: string, sm: SampleModel): Vec3 => {
      const ckey = configKeyOf(c, sm);
      if (ckey !== effCkey) {
        effCkey = ckey;
        effByState = new WeakMap();
      }
      const byPart = memoWeak(effByState, state, () => new Map<string, Vec3>());
      const hit = byPart.get(part);
      if (hit) return hit;
      let x = 0;
      let y = 0;
      let z = 0;
      const scopes = poseScopeIndex(state.pose);
      for (const cur of poseChain(c, part)) {
        const tokens = !cur.includes('#build:') ? scopes.get(cur) : undefined;
        const token = tokens?.length ? selectToken(c, tokens, sm) : null;
        const v = (token !== null ? state.pose[cur + '#' + token] : undefined) ?? state.pose[cur];
        if (v?.length === 3) {
          x += v[0] as number;
          y += v[1] as number;
          z += v[2] as number;
        }
      }
      const out: Vec3 = [x, y, z];
      byPart.set(part, out);
      return out;
    };
    const eachBeatOp = (state: NonNullable<ReturnType<SampleModel['states']['get']>>, maxBeat: number, fn: (move: { phase: number }, op: Operation) => void): void => {
      for (let bi = 0; bi <= maxBeat && bi < state.plan.length; bi++) for (const move of (state.plan[bi] as typeof state.plan[number]).moves) for (const op of move.ops) fn(move, op);
    };
    for (const sm of activeSamples) {
      const isChecked = checkedSet.has(sm);
      const walkEnd = isChecked ? Math.max(maxStartWalk, maxResultWalk) : maxStartWalk;
      if (!isChecked && !startChecksByWalk.size) continue;
      let tracked = initNonZeroBySm.has(sm);
      let nextOrder = 0;
      let fallbackMembers = 0;
      let checkStamp = 0;
      const nonZeroUnwritten = initNonZeroBySm.get(sm) ?? new Map<string, Vec3>();
      const nonZeroWritten = new Map<string, Vec3>();
      initNonZeroBySm.delete(sm);
      const poseOf = (id: string): Vec3 | undefined => nonZeroWritten.get(id) ?? (nonZeroUnwritten.size ? nonZeroUnwritten.get(id) : undefined);
      const bodiesNarration = sm.sample.narration?.size ? new WeakMap<readonly string[], readonly (readonly string[])[]>() : null;
      const bodiesOfSm = (ids: readonly string[]): readonly (readonly string[])[] => bodiesNarration ? memoWeak(bodiesNarration, ids, () => bodiesOf(sm.sample, ids).filter(b => b.length >= 2)) : (ids.length >= 2 ? [ids] : EMPTY_BODIES);
      const seenBodyArr = new WeakSet<readonly string[]>(), candidates: MemberPos[] = [];
      const memberBodies = new Map<string, readonly (readonly string[])[]>();
      const memberPos = new Map<string, MemberPos>();
      const partToInsts = new Map<string, MemberPos[]>();
      const nonZeroMembers = new Set<MemberPos>();
      const moving = new Set<string>();
      const promoteToWritten = (list: readonly string[]): void => {
        if (nonZeroUnwritten.size) for (const p of list) {
          const v = nonZeroUnwritten.get(p);
          if (v !== undefined) {
            nonZeroUnwritten.delete(p);
            nonZeroWritten.set(p, v);
          }
        }
      };
      const addMoving = (p: string): void => {
        if (moving.has(p)) return;
        moving.add(p);
        for (const m of partToInsts.get(p) ?? []) if (m.active) m.hasMoving = true;
      };
      const setNonZero = (p: string, v: Vec3): void => {
        const wasNonZero = poseOf(p) !== undefined, isNonZero = !isExactZero(v);
        nonZeroUnwritten.delete(p);
        if (isNonZero) nonZeroWritten.set(p, v); else nonZeroWritten.delete(p);
        if (wasNonZero === isNonZero) return;
        const delta = isNonZero ? 1 : -1;
        for (const m of partToInsts.get(p) ?? []) if (m.active) {
          const prev = m.nonZeroCount;
          m.nonZeroCount = prev + delta;
          if (prev === 0 && m.nonZeroCount > 0) nonZeroMembers.add(m);
          else if (prev > 0 && m.nonZeroCount === 0) nonZeroMembers.delete(m);
        }
      };
      const addPosRaw = (m: MemberPos, raw: string, i: number): void => {
        if (raw.startsWith('occ|')) m.hasRawOcc = true;
        if (m.pos.has(raw)) m.hasDup = true;
        else {
          m.pos.set(raw, i);
          pushTo(partToInsts, raw, m);
          if (poseOf(raw) !== undefined) m.nonZeroCount++;
          if (moving.has(raw)) m.hasMoving = true;
        }
      };
      const syncFallback = (m: MemberPos): void => {
        const fb = m.hasDup || m.hasRawOcc;
        if (fb !== m.fallback) {
          m.fallback = fb;
          fallbackMembers += fb ? 1 : -1;
        }
        if (m.nonZeroCount > 0) nonZeroMembers.add(m);
      };
      const deactivateMember = (m: MemberPos): void => {
        m.active = false;
        nonZeroMembers.delete(m);
        if (m.fallback) {
          m.fallback = false;
          fallbackMembers--;
        }
      };
      const updateMemberPos = (instId: string, arr: readonly string[]): void => {
        const prev = memberPos.get(instId);
        if (prev) {
          if (prev.arr === arr) return;
          if (!prev.fallback && prev.arr.length <= arr.length && prev.arr.every((p, i) => arr[i] === p)) {
            for (let i = prev.arr.length; i < arr.length; i++) addPosRaw(prev, arr[i] as string, i);
            prev.arr = arr;
            syncFallback(prev);
            return;
          }
          deactivateMember(prev);
        }
        const entry: MemberPos = { id: instId, arr, pos: new Map(), order: prev ? prev.order : nextOrder++, hasDup: false, hasRawOcc: false, fallback: false, nonZeroCount: 0, hasMoving: false, active: true, seenStamp: 0, prevStamp: 0, poStamp: 0 };
        for (let i = 0; i < arr.length; i++) addPosRaw(entry, arr[i] as string, i);
        syncFallback(entry);
        memberPos.set(instId, entry);
      };
      const runStartChecks = (checks: readonly StartCheck[] | undefined, tempExtra: ReadonlySet<string> | null, useTracked: boolean): void => {
        if (!checks || !sm.posesBefore || !sm.sample?.occIds || !sm.initialPose) return;
        for (const rec of checks) {
          if (!recordInSample(c, rec.r, sm) || !sm.nodes.get(rec.join)?.exists) continue;
          const before = sm.posesBefore.get(rec.join);
          const fast = useTracked && isSnapshot(before);
          const out = perRecord[rec.index] as GateFailure[];
          const own = rec.staticOwn ?? new Set(rec.trackParts.filter(tp => !tp.scoped || targetInSample(c, tp.target, sm)).flatMap(tp => tp.parts));
          const checkItem = (item: StartOcc, outFails: { order: number; failure: GateFailure }[] | null): void => {
            if (own.has(item.part) || !sm.sample.occIds.has(item.id)) return;
            const checked = fast && !tempExtra ? (poseOf(item.id) ?? ZERO3) : (before?.get(item.id) ?? sm.initialPose(item.id));
            const eff = item.base.scoped ? effectiveFor(rec.r.start, item.part, sm) : item.base.vec;
            if (nearVec(eff, checked)) return;
            const laterList = (rec.later ??= c.records.slice(rec.index + 1));
            const chainSet = (rec.chain ??= new Set(continuationChain(c, rec.index)));
            const found = laterList.filter(next => next.stageId === rec.r.stageId && (c.joinOf(next.segment.stepKey) === rec.join || chainSet.has(next)))
              .flatMap(next => timelineRecordTracks(next).map(t => ({ t, join: c.joinOf(next.segment.stepKey) }))).find(({ t }) => t.channel === 'translation' && rootTarget(t.target) === item.part && targetInSample(c, t.target, sm) && Array.isArray(t.from));
            const future = found?.t, owner = found?.join ?? rec.join;
            const queued = future && (owner === rec.join || startsUnturned([...chainSet].filter(next => c.joinOf(next.segment.stepKey) === owner), item.part, target => targetInSample(c, target, sm)))
              && (sm.operations.get(owner) ?? []).some(op => !op.copy && op.kind !== 'actuate' && op.movers.includes(item.id) && near(op.stack?.unstaged ?? op.start.offset, future.from as number[]) && near(eff, op.stack?.unstaged ?? op.start.offset));
            if (!queued) {
              const failure = fail('offsets', 'PART_NOT_WHERE_CHECKED', 'A shown part stands where no check had it when its step starts: only a step moves a part', rec.r, item.part, undefined, { sample: sm.sample.label });
              if (outFails) outFails.push({ order: item.order, failure }); else out.push(failure);
            }
          };
          if (fast) {
            const hits: { order: number; failure: GateFailure }[] = [];
            const checkById = (id: string): void => {
              const list = rec.zeroById.get(id);
              if (list) for (const item of list) checkItem(item, hits);
            };
            for (const item of rec.nonZeroOrScoped) checkItem(item, hits);
            if (rec.zeroById.size < nonZeroWritten.size) {
              for (const [id, list] of rec.zeroById) if (nonZeroWritten.has(id)) for (const item of list) checkItem(item, hits);
            }
            else for (const id of nonZeroWritten.keys()) checkById(id);
            if (nonZeroUnwritten.size && rec.zeroMayInit.length) {
              if (rec.zeroMayInit.length <= nonZeroUnwritten.size) {
                for (const item of rec.zeroMayInit) if (nonZeroUnwritten.has(item.id)) checkItem(item, hits);
              }
              else for (const id of nonZeroUnwritten.keys()) checkById(id);
            }
            if (tempExtra) for (const id of tempExtra) if (poseOf(id) === undefined) checkById(id);
            if (hits.length > 1) hits.sort((a, b) => a.order - b.order);
            for (const h of hits) out.push(h.failure);
          } else for (const item of rec.startOccs) checkItem(item, null);
        }
      };
      const runResultChecks = (checks: readonly ResultCheck[] | undefined, prevPoses: Map<string, Vec3 | undefined> | null, useTracked: boolean): void => {
        if (!checks) return;
        for (const rec of checks) {
          if (!recordInSample(c, rec.r, sm) || !sm.nodes.get(rec.join)) continue;
          const out = perRecordResult[rec.index] as GateFailure[];
          const state = rec.step ? sm.states?.get(rec.step.key) : undefined;
          const baseAfter = sm.posesAfter?.get(rec.join);
          const played = state?.played && rec.step ? state.played : null;
          const trackedRec = useTracked && isSnapshot(baseAfter) && (!played || isSnapshot(sm.posesBefore?.get(rec.join)));
          let po: Map<string, Vec3> | null = null, playedSet: Set<string> | null = null;
          if (played && state) {
            const poMap = po = new Map<string, Vec3>();
            eachBeatOp(state, rec.beat, (move, op) => {
              const phase = op.phases[move.phase];
              if (phase) for (const p of op.movers) poMap.set(p, phase.to.offset);
            });
          }
          const hasUnwritten = nonZeroUnwritten.size > 0;
          const hasPrev = !!(played && prevPoses?.size);
          const hasPo = !!(po?.size);
          if (!rec.nonZeroOrScoped.length && trackedRec && !nonZeroWritten.size && !hasUnwritten && !hasPrev && !hasPo) continue;
          let overrideId: string | null = null;
          let overrideBodies: readonly (readonly string[])[] | null = null;
          let overrideSkip: Set<string> | null = null;
          const playedMp = played && !bodiesNarration ? memberPos.get(played.id) : undefined;
          if (played && state && sm.nodes.get(rec.join)?.lifetime !== 'step') {
            overrideId = played.id;
            const existing = memberBodies.get(overrideId);
            const nonBase = nonBaseOf(played.partsAfter, played.baseParts, playedMp?.arr === played.partsAfter ? playedMp.pos : null);
            let missing: readonly string[] = EMPTY_STRINGS;
            if (nonBase.length) {
              const extraArrived = new Set<string>(played.startParts);
              eachBeatOp(state, rec.beat, (move, op) => {
                if (op.phases[move.phase] && move.phase === op.phases.length - 1) for (const p of op.movers) extraArrived.add(p);
              });
              missing = nonBase.filter(p => !extraArrived.has(p));
            }
            if (!missing.length) overrideBodies = existing ?? bodiesOfSm(played.partsAfter);
            else {
              const missSet = new Set(missing);
              if (playedMp && playedMp.arr === played.partsAfter && !playedMp.fallback && existing) {
                overrideBodies = existing;
                overrideSkip = missSet;
              }
              else overrideBodies = bodiesOfSm(played.partsAfter.filter(p => !missSet.has(p)));
            }
          }
          const playedHas = (parts: readonly string[], id: string): boolean => playedMp?.arr === parts ? playedMp.pos.has(id) : (playedSet ??= new Set(parts)).has(id);
          const checkedAt = (id: string): Vec3 => {
            if (played) {
              const moved = po?.get(id);
              if (moved !== undefined) return moved;
              if (trackedRec) return prevPoses?.has(id) && playedHas(played.partsAfter, id) ? (prevPoses.get(id) ?? ZERO3) : (poseOf(id) ?? ZERO3);
              if (playedHas(played.partsAfter, id)) return sm.posesBefore?.get(rec.join)?.get(id) ?? sm.initialPose(id);
            }
            return trackedRec ? (poseOf(id) ?? ZERO3) : (baseAfter?.get(id) ?? sm.initialPose(id));
          };
          const emitSplit = (p: string): void => {
            out.push(fail('offsets', 'RESULT_SPLIT', 'Parts of one result end apart from their declared relative poses', rec.r, p, undefined, { sample: sm.sample.label }));
          };
          const checkBody = (body: readonly string[], mp: MemberPos | undefined, skipSet: ReadonlySet<string> | null, stamped: boolean): void => {
            if (body.length < 2) return;
            const hasMoving = moving.size > 0 && (mp ? mp.hasMoving : body.some(p => moving.has(p)));
            if (!hasMoving && !rec.nonZeroOrScoped.length) return;
            const bodyHasWritten = hasMoving && (mp && trackedRec ? mp.nonZeroCount > 0 : (nonZeroWritten.size > 0 || hasUnwritten));
            const bodyHasPrev = hasMoving && (stamped && mp ? mp.prevStamp === checkStamp : hasPrev);
            const bodyHasPo = hasMoving && (stamped && mp ? mp.poStamp === checkStamp : hasPo);
            const allCheckedZero = !hasMoving || (trackedRec && !bodyHasWritten && !bodyHasPrev && !bodyHasPo);
            if (allCheckedZero && !rec.nonZeroOrScoped.length) return;
            let i0 = -1, e0Entry: BaseEntry | undefined;
            if (mp && rec.finishBase.size < body.length) {
              let bestIdx = Infinity;
              for (const [raw, entry] of rec.finishBase) {
                const idx = mp.pos.get(raw);
                if (idx !== undefined && idx < bestIdx && !skipSet?.has(raw)) {
                  bestIdx = idx;
                  e0Entry = entry;
                }
              }
              if (bestIdx < Infinity) i0 = bestIdx;
            } else for (let i = 0; i < body.length; i++) {
              const raw = body[i] as string;
              if (!skipSet?.has(raw)) {
                const entry = rec.finishBase.get(mp ? raw : bare(raw));
                if (entry) {
                  i0 = i;
                  e0Entry = entry;
                  break;
                }
              }
            }
            if (i0 < 0 || !e0Entry || i0 + 1 >= body.length) return;
            const raw0 = body[i0] as string;
            const baseEff = e0Entry.scoped ? effectiveFor(rec.r.finish, occOf(raw0), sm) : e0Entry.vec;
            const baseChecked = allCheckedZero ? ZERO3 : checkedAt(raw0);
            const suspectBudget = rec.nonZeroOrScoped.length + (bodyHasWritten ? nonZeroWritten.size + nonZeroUnwritten.size : 0) + (bodyHasPrev && prevPoses ? prevPoses.size : 0) + (bodyHasPo && po ? po.size : 0);
            const simpleFast = trackedRec && !bodyHasPrev && !bodyHasPo;
            const ckOf = (raw: string): Vec3 => {
              if (allCheckedZero) return ZERO3;
              return simpleFast ? (poseOf(raw) ?? ZERO3) : checkedAt(raw);
            };
            if (mp && trackedRec && suspectBudget < body.length && nearDelta(ZERO3, baseEff, ZERO3, baseChecked)) {
              const pos = mp.pos;
              splitHits.length = 0;
              for (const s of rec.nonZeroOrScoped) {
                const idx = pos.get(s.raw);
                if (idx !== undefined && idx > i0 && !skipSet?.has(s.raw) && !nearDelta(s.entry.scoped ? effectiveFor(rec.r.finish, s.p, sm) : s.entry.vec, baseEff, ckOf(s.raw), baseChecked)) splitHits.push({ idx, p: s.p });
              }
              if (!allCheckedZero) {
                const testKey = (raw: string): void => {
                  const idx = pos.get(raw);
                  if (idx !== undefined && idx > i0 && !skipSet?.has(raw) && rec.finishBase.get(raw) === ZERO_BASE && !nearDelta(ZERO3, baseEff, ckOf(raw), baseChecked)) splitHits.push({ idx, p: occOf(raw) });
                };
                if (bodyHasWritten) {
                  for (const raw of nonZeroWritten.keys()) testKey(raw);
                  if (hasUnwritten) for (const raw of nonZeroUnwritten.keys()) testKey(raw);
                }
                if (bodyHasPrev && prevPoses) for (const raw of prevPoses.keys()) testKey(raw);
                if (bodyHasPo && po) for (const raw of po.keys()) testKey(raw);
              }
              if (splitHits.length) {
                if (splitHits.length > 1) splitHits.sort((a, b) => a.idx - b.idx);
                for (let i = 0, prevIdx = -1; i < splitHits.length; i++) {
                  const h = splitHits[i] as { idx: number; p: string };
                  if (h.idx !== prevIdx) {
                    prevIdx = h.idx;
                    emitSplit(h.p);
                  }
                }
              }
              return;
            }
            for (let i = i0 + 1; i < body.length; i++) {
              const raw = body[i] as string;
              if (skipSet?.has(raw)) continue;
              const entry = rec.finishBase.get(mp ? raw : bare(raw));
              if (entry && !nearDelta(entry.scoped ? effectiveFor(rec.r.finish, occOf(raw), sm) : entry.vec, baseEff, ckOf(raw), baseChecked)) emitSplit(occOf(raw));
            }
          };
          if (trackedRec && !bodiesNarration && !fallbackMembers) {
            const stamp = ++checkStamp;
            candidates.length = 0;
            const mark = (m: MemberPos): void => {
              if (m.seenStamp !== stamp) {
                m.seenStamp = stamp;
                candidates.push(m);
              }
            };
            const markRaw = (raw: string, needMoving: boolean, kind: 0 | 1 | 2): void => {
              const list = partToInsts.get(raw);
              if (list) for (const m of list) if (m.active && (!needMoving || m.hasMoving)) {
                if (kind === 1) m.prevStamp = stamp;
                else if (kind === 2) m.poStamp = stamp;
                mark(m);
              }
            };
            for (const m of nonZeroMembers) if (m.active && m.hasMoving) mark(m);
            for (const s of rec.nonZeroOrScoped) markRaw(s.raw, false, 0);
            if (hasPrev && prevPoses && moving.size) for (const raw of prevPoses.keys()) markRaw(raw, true, 1);
            if (hasPo && po && moving.size) for (const raw of po.keys()) markRaw(raw, true, 2);
            if (candidates.length > 1) candidates.sort((a, b) => a.order - b.order);
            for (const m of candidates) {
              const over = m.id === overrideId ? overrideBodies : null;
              if (over && over[0] !== m.arr) for (const b of over) checkBody(b, undefined, null, false);
              else checkBody(m.arr, m, over ? overrideSkip : null, true);
            }
          } else for (const [instId, bodies] of memberBodies) {
            const over = instId === overrideId ? overrideBodies : null;
            const mp = memberPos.get(instId);
            for (const b of over ?? bodies) checkBody(b, mp && mp.arr === b && !mp.fallback ? mp : undefined, over ? overrideSkip : null, false);
          }
          if (overrideId !== null && overrideBodies && !memberBodies.has(overrideId)) for (const b of overrideBodies) checkBody(b, undefined, overrideSkip, false);
        }
      };
      runStartChecks(startChecksByWalk.get(-1), null, false);
      if (isChecked) runResultChecks(resultChecksByWalk.get(-1), null, false);
      for (let w = 0; w <= walkEnd; w++) {
        const id = model.walk[w] as string;
        const node = sm.nodes.get(id);
        const temp = !!node && (node.lifetime === 'step' || (!!node.join && benchInspection(node.join)));
        const snapBefore = sm.posesBefore?.get(id);
        const snapAfter = sm.posesAfter?.get(id);
        const ops = sm.operations.get(id);
        if (tracked && node?.exists && !temp) {
          if (!isSnapshot(snapBefore) || !isSnapshot(snapAfter)) tracked = false;
          else for (const inst of node.instances) for (const p of inst.startParts) setNonZero(p, snapBefore.get(p) ?? sm.initialPose(p));
        }
        const startChecks = startChecksByWalk.get(w);
        if (startChecks) {
          let tempExtra: Set<string> | null = null;
          if (temp && tracked && node && isSnapshot(snapBefore)) {
            tempExtra = new Set();
            for (const inst of node.instances) {
              for (const p of inst.startParts) tempExtra.add(p);
              if (node.lifetime === 'step') for (const p of inst.partsAfter) tempExtra.add(p);
            }
          }
          runStartChecks(startChecks, tempExtra, tracked);
        }
        if (isChecked && resultChecksByWalk.size) {
          if (node && node.lifetime !== 'step') for (const inst of node.instances) {
            const bodies = bodiesOfSm(inst.partsAfter);
            if (bodies.length) {
              memberBodies.set(inst.id, bodies);
              if (!bodiesNarration) updateMemberPos(inst.id, inst.partsAfter);
            }
            else {
              memberBodies.delete(inst.id);
              const old = memberPos.get(inst.id);
              if (old) {
                deactivateMember(old);
                memberPos.delete(inst.id);
              }
            }
            if (tracked && nonZeroUnwritten.size && !seenBodyArr.has(inst.partsAfter)) {
              const mp = !bodiesNarration ? memberPos.get(inst.id) : undefined;
              if (inst.baseParts.length && seenBodyArr.has(inst.baseParts)) promoteToWritten(nonBaseOf(inst.partsAfter, inst.baseParts, mp?.arr === inst.partsAfter ? mp.pos : null));
              else {
                promoteToWritten(inst.partsAfter);
                if (inst.baseParts.length) seenBodyArr.add(inst.baseParts);
              }
              seenBodyArr.add(inst.partsAfter);
            }
          }
          if (ops) for (const op of ops) if ((op.kind === 'actuate' && !!sm.nodes.get(op.join)?.join.parts?.length) || looseFastener(op.fastenerState) || op.kind === 'unscrew' || op.kind === 'retighten' || op.kind === 'push') for (const p of op.movers) addMoving(p);
          if (node) for (const inst of node.instances) for (const a of inst.arrivals) if (a.held || a.short !== undefined) for (const p of a.occ) addMoving(p);
        }
        const resultChecks = isChecked ? resultChecksByWalk.get(w) : undefined;
        let prevPoses: Map<string, Vec3 | undefined> | null = null;
        if (tracked && node?.exists && !temp && isSnapshot(snapAfter)) {
          if (resultChecks && ops?.length) prevPoses = new Map();
          if (ops) for (const op of ops) for (const p of op.movers) {
            if (prevPoses && !prevPoses.has(p)) prevPoses.set(p, poseOf(p));
            setNonZero(p, snapAfter.get(p) ?? sm.initialPose(p));
          }
        }
        if (resultChecks) runResultChecks(resultChecks, prevPoses, tracked && !temp);
      }
    }
  }
  for (let i = 0; i < c.records.length; i++) {
    failures.push(...(perRecord[i] as GateFailure[]), ...(perRecordResult[i] as GateFailure[]));
  }
  return failures;
}

function introducedContext(c: GateContext, r: TimelineRecord, target: string): boolean {
  if (target.startsWith('tmpdup|')) {
    const found = dupIndexOf(c).get(target);
    return !!found && found.stageId === r.stageId && found.pattern.kind === 'context' && found.pattern.createdAtStepKey === r.segment.stepKey;
  }
  const bar = target.indexOf('|');
  if (bar > 0) {
    const kind = target.slice(0, bar), id = target.slice(bar + 1);
    if (r.stage.smartObjects?.some(record => record.kind === kind && record.id === id && record.role === 'narration' && (record.context !== undefined || isContextGeneratorKind(kind)))) return true;
  }
  if (!target.startsWith('smart|')) return false;
  const join = c.joinOf(r.segment.stepKey);
  return !!join && !!c.model?.samples.some(sm => sm.nodes.get(join)?.context?.participants.some(part => part.kind === 'smart' && part.target === target && part.source !== target));
}

export function checkVisibility(c: GateContext): GateFailure[] {
  const failures: GateFailure[] = [];
  const model = c.model;
  const walkAt = walkIndex(model);
  const checkedSamples = model ? checkedSamplesOf(c, model) : [];
  const everUnowned = new Set<string>(), maxOwnerWalkIdx = new Map<string, number>();
  if (model) for (const sm of checkedSamples) for (const id of sm.sample.occIds) {
    const owner = sm.owner.get(id);
    if (!owner) {
      everUnowned.add(id);
      continue;
    }
    const oi = walkAt.get(owner.join) ?? -1, prev = maxOwnerWalkIdx.get(id);
    if (prev === undefined || oi > prev) maxOwnerWalkIdx.set(id, oi);
  }
  c.records.forEach((r, ri) => {
    if (!inJoinScope(c, r.segment.stepKey)) return;
    if (r.segment.visibility?.reveal?.length || r.segment.visibility?.hide?.length) failures.push(fail('visibility', 'SEGMENT_VISIBILITY', 'An incoming transition owns the complete scene change, ordinary steps own motion only', r));
    const bridge = r.segment.bridgeBefore;
    if (c.byKey.get(r.segment.stepKey)?.continues && (bridge?.visibility?.hide?.length || bridge?.visibility?.reveal?.some(target => !introducedContext(c, r, target)))) failures.push(fail('visibility', 'CHAIN_VISIBILITY', 'A continuous follower inherits the introduced working set without a transition', r));
    const startVisible = new Set(r.start.visible);
    const finishVisible = model ? null : new Set(r.finish.visible);
    for (const track of timelineRecordTracks(r)) for (const part of expand(c, r, track.target)) if ((!finishVisible || finishVisible.has(part)) && !startVisible.has(part)) failures.push(fail('visibility', 'MOVER_NOT_INTRODUCED', 'Every mover must be visible at the incoming transition finish before its motion', r, part));
    if (!model) return;
    const join = c.joinOf(r.segment.stepKey);
    const index = join !== undefined ? walkAt.get(join) ?? -1 : -1;
    const suspectOccs: { p: string; id: string }[] = [];
    for (const p of r.finish.visible) if (p.startsWith('occ|')) {
      const id = bare(p);
      if (everUnowned.has(id) || (index >= 0 && (maxOwnerWalkIdx.get(id) ?? -1) > index)) suspectOccs.push({ p, id });
    }
    if (!suspectOccs.length) return;
    const members = new Map<string, TimelineRecord[]>();
    for (const next of continuationChain(c, ri)) {
      const m = c.joinOf(next.segment.stepKey);
      if (m) pushTo(members, m, next);
    }
    for (const sm of checkedSamples) {
      if (!recordInSample(c, r, sm)) continue;
      const inspection = join ? sm.nodes.get(join) : undefined;
      const inspected = inspection?.join.verb === 'inspect' ? new Set(inspection.instances.flatMap(i => i.startParts)) : null;
      for (const { p, id } of suspectOccs) {
        if (!sm.sample.occIds.has(id) || inspected?.has(id)) continue;
        const owner = sm.owner.get(id);
        if (!owner) {
          failures.push(fail('visibility', 'REVEALED_NEVER_USED', 'Shown part has no introduction or use in the graph', r, p, undefined, { sample: sm.sample.label }));
          continue;
        }
        const chainRecords = members.get(owner.join);
        const ownerIndex = walkAt.get(owner.join) ?? -1;
        if (index >= 0 && ownerIndex > index && !(chainRecords && startsUnturned(chainRecords, p, target => targetInSample(c, target, sm)))) failures.push(fail('visibility', 'BEFORE_INTRODUCTION', 'A part is shown before its graph introduction', r, p, undefined, { sample: sm.sample.label }));
      }
    }
  });
  if (model) {
    const shown = new Set<string>();
    const shownBare = new Set<string>();
    const byJoin = new Map<string, TimelineRecord>();
    const dupIndex = dupIndexOf(c);
    const dupRecords: { r: TimelineRecord; dups: string[] }[] = [];
    for (const r of c.records) {
      let dups: string[] | null = null;
      for (const p of r.finish.visible) {
        shown.add(p);
        if (p.startsWith('occ|')) shownBare.add(bare(p));
        else if (dupIndex.has(p)) (dups ??= []).push(p);
      }
      if (dups) dupRecords.push({ r, dups });
      const j = c.joinOf(r.segment.stepKey);
      if (j && !byJoin.has(j)) byJoin.set(j, r);
    }
    let allScenes: ReturnType<typeof guideScenes>['states'] | null = null;
    for (const sm of checkedSamples) {
      let represented: Set<string> | null = null;
      for (const [part, owner] of sm.owner) {
        if ((c.onlyJoins && !c.onlyJoins.has(owner.join)) || (part.startsWith('occ|') ? shown.has(part) : shownBare.has(part))) continue;
        represented ??= representedIntroductions(c, sm, dupIndex, dupRecords, () => (allScenes ??= guideScenes(model).states));
        if (!represented.has(part)) failures.push(fail('visibility', 'INTRODUCTION_MISSING', 'An authored part is never shown', byJoin.get(owner.join), occ(part), undefined, { sample: sm.sample.label }));
      }
    }
  }
  return failures;
}

function representedIntroductions(c: GateContext, sm: SampleModel, dupIndex: Map<string, DupMatch>, dupRecords: readonly { r: TimelineRecord; dups: string[] }[], getScenes: () => ReturnType<typeof guideScenes>['states']): Set<string> {
  const out = new Set<string>();
  if (!c.model || !dupRecords.length || ![...sm.states?.values() ?? []].some(s => s.represented?.length)) return out;
  const scenesMap = getScenes().get(sm);
  for (const { r, dups } of dupRecords) {
    const represents = sm.states.get(r.segment.stepKey)?.active ? scenesMap?.get(r.segment.stepKey)?.represents : undefined;
    if (!represents?.size) continue;
    for (const target of dups) {
      const raw = represents.get(target);
      const found = raw?.length ? dupIndex.get(target) : undefined;
      if (found?.stageId !== r.stageId) continue;
      const witnessed = new Set(raw);
      for (const p of found.pattern.standsFor ?? []) if (witnessed.has(bare(p))) out.add(bare(p));
    }
  }
  return out;
}

export function checkCopy(c: GateContext): GateFailure[] {
  const project = c.model?.project;
  return validateCopy(c.doc, { ...c.copyPlayback, configurationWords: project?.space.axes.flatMap(a => a.values) ?? [], dimensionValues: dimensionValues(project?.space) })
    .map(offence => fail('copy', offence.rule, offence.message, c.recordByKey.get(offence.where.step ?? ''), offence.where.callout, offence.where.path));
}

export function gateGuide(raw: unknown, graph?: Graph, options: GateOptions = {}): GateReport {
  const doc = (raw ?? {}) as GuideDocument;
  const sequenceSha = sha256(JSON.stringify(raw) ?? 'null');
  let failures: GateFailure[] = [];
  if (doc.format !== 'monolith-sequence-doc-v2' || !doc.seq || !Array.isArray(doc.seq.steps)) failures = [fail('chapters', 'SEQUENCE_SHAPE', 'Expected a compiled monolith-sequence-doc-v2 guide')];
  else try {
    const c = gateContext(doc, graph, options);
    if (graph && (doc.dataset !== graph.dataset || (doc.seq.authority?.joinGraphRev !== undefined && doc.seq.authority.joinGraphRev !== graph.rev))) failures.push(fail('chapters', 'GRAPH_REV_MISMATCH', 'The compiled guide and its graph must name the same dataset and revision'));
    for (const rule of [checkCameras, checkFocusShown, checkCameraClear, checkMotion, checkTiming, checkChapters, checkOffsets, checkVisibility, checkCopy]) failures.push(...rule(c));
  } catch (error) { failures.push(fail('chapters', 'GATE_INPUT_INVALID', errMsg(error))); }
  const seenFindings = new Set<string>(), findings: GateFailure[] = [];
  for (const f of failures) {
    const k = JSON.stringify(f);
    if (!seenFindings.has(k)) {
      seenFindings.add(k);
      findings.push(f);
    }
  }
  failures = findings.filter(f => f.severity !== 'info');
  const status = findings.some(f => !f.severity || f.severity === 'error') ? 'fail' : findings.some(f => f.severity === 'unproven') ? 'unproven' : 'pass';
  const rules = Object.fromEntries(GATE_RULES.map(rule => {
    const n = failures.filter(f => f.rule === rule && f.severity !== 'unproven').length;
    const unproven = findings.filter(f => f.rule === rule && f.severity === 'unproven').length;
    const information = findings.filter(f => f.rule === rule && f.severity === 'info').length;
    return [rule, { ok: n === 0 && unproven === 0, status: n ? 'fail' : unproven ? 'unproven' : 'pass', failures: n, unproven, information }];
  })) as GateReport['rules'];
  return { ok: !failures.length, status, format: 'monolith-guide-gate-v1', sequenceSha, graphRev: graph?.rev ?? null, rules, failures, findings, support: options.support ?? [] };
}

export function supportFromProofRows(rows: ReturnType<typeof proofOf>, state: Pick<ReturnType<typeof proofQueue>, 'pending' | 'running'>): SupportEvidence[] {
  const pending = new Set(state.pending);
  return rows.flatMap(f => f.joins.map(j => ({
    join: j.join, sample: f.checkedAt, status: (j.status as string) === 'floating' ? 'proven' : j.status, identity: j.identity, motionKeys: j.motionKeys,
    ...(j.formerIdentity ? { formerIdentity: j.formerIdentity } : {}), ...(j.motionIncomplete ? { motionIncomplete: j.motionIncomplete } : {}), ...(j.collisions ? { collisions: j.collisions } : {}),
    ...(j.why ? { why: j.why } : j.status === 'pending' && pending.has(j.join) ? { why: state.running ? 'being proven' : 'queued to be proven' } : {}),
  })));
}
export function supportFromProofStore(project: Project, model: GraphModel, read = proofOf, queue = proofQueue): SupportEvidence[] {
  return withProofScope(() => {
    const state = queue(project.dataset);
    return supportFromProofRows(read(project, model, state.unchecked), state);
  });
}
function writtenSizePlayback(project: Project): GateOptions['sizePlayback'] {
  const files = sizeFiles(project);
  if (!fs.existsSync(files.recipe)) return null;
  try {
    return JSON.parse(fs.readFileSync(files.playback, 'utf8')) as GateOptions['sizePlayback'];
  } catch {
    return { families: {} };
  }
}
export async function gateCompiledGuide(doc: unknown, graph?: Graph, project?: Project, sizePlayback?: GateOptions['sizePlayback'], compiledCopy?: CopyCompilation, model?: GraphModel, support?: SupportEvidence[], scope?: GateScope): Promise<GateReport> {
  if (!graph) return gateGuide(doc);
  const p = project ?? await loadProject(graph.dataset), built = model ?? buildModel(p, graph);
  return gateGuide(doc, graph, { model: built, compiledCopy: compiledCopy ?? compileGraph(built), support: support ?? supportFromProofStore(p, built), sizePlayback: sizePlayback === undefined ? writtenSizePlayback(p) : sizePlayback, ...scope });
}

interface GateRatchet { added: GateFailure[]; carried: GateFailure[]; fixed: GateFailure[] }
const findingKey = (f: GateFailure): string => JSON.stringify([f.rule, f.code, f.severity ?? 'error', f.stage, f.step, f.part, f.field ?? null, f.sample ?? null, f.join ?? null]);
function scenes(doc: unknown, joinIds: readonly string[]): (f: GateFailure) => string | null {
  const seq = (doc as GuideDocument | null)?.seq;
  const records = new Map<string, TimelineRecord[]>();
  const memo = new Map<string, string | null>();
  try { if (seq) visitTimelineStages(seq, r => pushTo(records, r.segment.stepKey, r)); } catch {}
  const steps = seq?.steps ?? [], joinOf = joinMatcher(joinIds);
  const groups = new Map(((seq as { groups?: ({ id: string; parent?: string | null; members?: string[] } & Record<string, unknown>)[] } | undefined)?.groups ?? []).map(g => [g.id, g]));
  const roles = (seq as { roleGroup?: Record<string, string | null> } | undefined)?.roleGroup ?? {};
  const ownersOf = new Map<string, string[]>();
  const childrenOf = new Map<string, string[]>();
  const roleMembers = new Map<string, string[]>();
  for (const [part, g] of Object.entries(roles)) if (g) pushTo(roleMembers, g, part);
  for (const g of groups.values()) {
    for (const m of g.members ?? []) pushTo(ownersOf, m, g.id);
    if (g.parent) pushTo(childrenOf, g.parent, g.id);
  }
  const placement = [[...groups.values()].map(g => Object.fromEntries(Object.entries(g).filter(([k]) => k !== 'members'))).sort((a, b) => String(a['id']).localeCompare(String(b['id']))), Object.entries(roles).sort(([a], [b]) => a.localeCompare(b))];
  const descend = (id: string, out: Set<string>): Set<string> => {
    if (!out.has(id)) {
      out.add(id);
      for (const child of childrenOf.get(id) ?? []) descend(child, out);
    }
    return out;
  };
  const ownership = (scene: unknown): unknown => {
    const named = new Set<string>(), patterns = new Map<string, unknown>();
    const addName = (v: string): void => {
      named.add(v);
      const base = v.split('#')[0];
      if (base) named.add(base);
    };
    const walk = (v: unknown): void => {
      if (typeof v === 'string') addName(v);
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    walk(scene);
    let whole = false;
    for (const n of [...named]) {
      const found = narrationDuplicatePattern(seq, n);
      if (!found) continue;
      const copy = found.pattern;
      const source = copy.sourceTarget;
      const sourceKeys = new Set<string>();
      const selected: unknown[] = [];
      addName(source);
      if (source.startsWith('set|')) {
        const segments = found.stage?.segments ?? [];
        const created = segments.filter(sg => sg.stepKey === copy.createdAtStepKey);
        for (const sg of created.length ? created : segments) {
          for (const m of segmentSetMembers(sg, seq).get(source.slice(4)) ?? []) {
            addName(m);
            sourceKeys.add(m);
          }
          for (const set of (sg as { sets?: { id?: string }[] }).sets ?? []) if (String(set.id ?? '') === source.slice(4)) {
            const atoms = setEntryAtoms(seq, set, sg.stepKey);
            for (const a of atoms) addName(a);
            selected.push([sg.stepKey, set, atoms]);
          }
        }
      }
      if (source === 'stage-built') {
        whole = true;
        const last = steps.reduce((prior, st, i) => String(st.stageId ?? '') === found.stageId ? i : prior, -1);
        if (last >= 0 && seq) {
          let sampled: unknown = null;
          try {
            const state = sampleTimelineState(seq, last, 1);
            sampled = state ? [...state.visible ?? []].sort() : null;
          } catch {
            sampled = 'unreadable';
          }
          selected.push(['stage-built', sampled, (records.get(keyOf(at(steps, last))) ?? []).map(r => [r.bridgeStart, r.start, r.finish, r.segment])]);
        }
      }
      patterns.set(n, [copy, selected, [...sourceKeys].sort(), (records.get(copy.createdAtStepKey) ?? []).map(r => r.bridgeStart)]);
    }
    const sortedPatterns = [...patterns].sort(([a], [b]) => a.localeCompare(b));
    if (whole) return [placement, [...groups.values()].map(g => [g.id, [...g.members ?? []].sort()]).sort(), sortedPatterns];
    for (const n of [...named]) if (groups.has(n)) for (const g of descend(n, new Set())) for (const m of [...groups.get(g)?.members ?? [], ...roleMembers.get(g) ?? []]) named.add(m);
    const held = new Set<string>();
    const climb = (id: string | null | undefined): void => {
      for (let cur = id; cur && groups.has(cur) && !held.has(cur); cur = groups.get(cur)?.parent) held.add(cur);
    };
    for (const n of named) {
      if (groups.has(n)) {
        climb(n);
        descend(n, held);
      }
      for (const g of ownersOf.get(n) ?? []) climb(g);
      if (roles[n]) climb(roles[n]);
    }
    return [placement, [...held].sort().map(id => [id, [...groups.get(id)?.members ?? []].sort()]), sortedPatterns];
  };
  const stepScene = (index: number, camera: boolean): unknown => {
    const key = keyOf(at(steps, index)), list = records.get(key);
    if (!list) return null;
    const view = resolveStepViewDetails(steps, index, '0')?.view;
    const ground = view && !Array.isArray(view) ? view.ground ?? null : null;
    return [key, camera ? view ?? null : ground, list.map(r => [r.bridgeStart, r.start, r.finish, timelineRecordTracks(r), r.segment.bridgeBefore?.tracks ?? []])];
  };
  return f => {
    const camera = f.rule === 'cameras';
    const id = `${camera ? 'camera' : 'physical'}|${f.join ?? `step:${f.step ?? ''}`}`;
    return into(memo, id, () => {
      const mine = steps.flatMap((s, i) => (f.join ? joinOf(keyOf(s)) === f.join : keyOf(s) === f.step) && records.has(keyOf(s)) ? [i] : []);
      const played = mine.map(i => stepScene(i, camera));
      return mine.length ? sha256(canonicalText([ownership(played), played])) : null;
    });
  };
}
export function ratchetGate(candidate: { doc: unknown; report: GateReport }, served: { doc: unknown; report: GateReport }, joinIds: readonly string[] = []): GateRatchet {
  const sceneNow = scenes(candidate.doc, joinIds);
  const sceneServed = scenes(served.doc, joinIds);
  const left = new Map<string, GateFailure[]>();
  const added: GateFailure[] = [];
  const carried: GateFailure[] = [];
  for (const f of served.report.failures) pushTo(left, findingKey(f), f);
  for (const f of candidate.report.failures) {
    const list = left.get(findingKey(f));
    const physical = (f.sample !== undefined || f.join !== undefined) && f.severity !== 'unproven';
    if (list?.length && (!physical || (f.join === undefined && f.step === null) || (sceneNow(f) !== null && sceneNow(f) === sceneServed(f)))) {
      list.shift();
      carried.push(f);
    }
    else added.push(f);
  }
  return { added, carried, fixed: [...left.values()].flat() };
}
export function gateAgainstServed(candidate: { doc: unknown; compiledCopy: CopyCompilation; sizePlayback: GateOptions['sizePlayback'] }, served: { doc: unknown; sizePlayback: GateOptions['sizePlayback'] }, graph: Graph, project: Project, model: GraphModel, support?: SupportEvidence[], scope?: GateScope): GateRatchet & { report: GateReport; served: boolean } {
  const options = { model, support: support ?? supportFromProofStore(project, model), ...scope };
  const report = gateGuide(candidate.doc, graph, { ...options, compiledCopy: candidate.compiledCopy, sizePlayback: candidate.sizePlayback });
  const before = gateGuide(served.doc, graph, { ...options, sizePlayback: served.sizePlayback });
  const guide = !before.failures.some(f => f.code === 'SEQUENCE_SHAPE' || f.code === 'GATE_INPUT_INVALID');
  return { report, served: guide, ...ratchetGate({ doc: candidate.doc, report }, { doc: guide ? served.doc : null, report: { ...before, failures: guide ? before.failures.filter(f => f.code !== 'GRAPH_REV_MISMATCH') : [] } }, graph.joins.map(j => j.id)) };
}
export async function gateFile(sequenceFile: string, graphFile?: string): Promise<GateReport> {
  await ensureNodePluginsLoaded();
  const doc = JSON.parse(fs.readFileSync(sequenceFile, 'utf8')) as GuideDocument;
  const sibling = path.join(path.dirname(sequenceFile), '..', '_joins', String(doc.dataset), 'graph.json');
  const file = graphFile ?? (fs.existsSync(sibling) ? sibling : undefined);
  const graph = file ? readGraphFile(file) : undefined;
  if (!graph) return gateGuide(doc);
  const owner = guideOwnerRoot(sequenceFile);
  if (owner === BUILDER_ROOT) return gateCompiledGuide(doc, graph);
  await ensureNodePluginsLoaded({ builderRoot: owner });
  const mod = (name: string): string => pathToFileURL(path.join(owner, 'server', 'joins', name + '.ts')).href;
  const [projects, resolver, geometry, proof] = await Promise.all([
    import(mod('project')) as Promise<{ loadProject: typeof loadProject }>, import(mod('resolve')) as Promise<{ buildModel: typeof buildModel }>,
    import(mod('geometry')) as Promise<{ proofOf: typeof proofOf }>, import(mod('proof')) as Promise<{ proofQueue: typeof proofQueue }>,
  ]);
  const project = await projects.loadProject(graph.dataset, owner);
  const model = resolver.buildModel(project, graph);
  return gateGuide(doc, graph, { model, support: supportFromProofStore(project, model, geometry.proofOf, proof.proofQueue), sizePlayback: writtenSizePlayback(project) });
}
export function guideOwnerRoot(file: string): string {
  for (let dir = path.dirname(path.resolve(file)); ;) {
    if (fs.existsSync(builderFile(dir, 'registry'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return BUILDER_ROOT;
    dir = parent;
  }
}
