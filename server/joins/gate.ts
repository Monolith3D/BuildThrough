import { buildOverrideTokenMatches, selectBuildOverrideToken } from '../../core/build-lanes.js';
import type { BuildConfig, BuildMatrix } from '../../core/build-lanes.js';
import { isCheckedSample } from './project.ts';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { visitTimelineStages, groupMemberIndex, segmentSetMembers, timelineRecordTracks, narrationDuplicatePattern, sampleTimelineState } from '../../core/stage-timeline.js';
import type { TimelineSequence, TimelineRecord, TimelineState, TimelineStep } from '../../core/stage-timeline.js';
import { setEntryAtoms } from '../../core/carts.js';
import type { CameraView } from '../../core/view-link.js';
import { at, must } from '../checked.ts';
import { builderFile } from '../project_files.ts';
import { canonicalText } from '../storage_json.ts';
import type { Graph } from './model.ts';
import { continues, heldInHand, literalOf, withRest } from './model.ts';
import { loadProject, BUILDER_ROOT } from './project.ts';
import type { Project } from './project.ts';
import { buildModel, structure } from './resolve.ts';
import { resolveMechanics } from './vars.ts';
import type { GraphModel, SampleModel } from './resolve.ts';
import { proofOf, withProofScope, physicalIdentities, physicalIssues, acceptedBy } from './geometry.ts';
import type { Said } from './geometry.ts';
import { readGraphFile } from './store.ts';
import { proofQueue } from './proof.ts';
import { compileGraph, configurationWords, sizeNeutralNames } from './compile.ts';
import { add, sub, dot, cross, unit, len } from './vec.ts';
import { sizeFiles } from './sizes.ts';
import { CAMERA_CLEAR_MM } from './framing.ts';
import { cameraInside } from './camera_check.ts';
import type { Vec3 } from './vec.ts';
import { configuredCopyPlayback, validateCopy } from './copy.ts';
import type { CopyCompilation, CopyContext } from './copy.ts';
import { resultPatternsAt } from './invariants.ts';
import { guideScenes, stepJoin } from './guide.ts';
import { benchUp, fromBelowBench } from '../frames/propose_cameras.ts';
import type { GizmoFace } from '../../core/gizmo-views.ts';
import { coverViewName } from '../../core/gizmo-views.ts';
const { resolveCoverView, resolveStepFocus, resolveStepViewDetails } = await import('../../core/view-link.js');

interface GuideDocument { format: string; dataset: string; seq: TimelineSequence & { authority?: { version: 1; authoring: 'sequence'; joinGraphRev?: number } } }
type Quat = [number, number, number, number];
export const GATE_RULES = ['cameras', 'motion', 'timing', 'chapters', 'offsets', 'visibility', 'copy'] as const;
type GateRule = typeof GATE_RULES[number];
export interface GateFailure {
  rule: GateRule
  code: string
  message: string
  stage: string | null
  step: string | null
  part: string | null
  partName?: string
  field?: string
  sample?: string
  join?: string
  severity?: 'error' | 'info' | 'unproven'
  proofStatus?: string
  identity?: string
  accepted?: Said
}
interface GateReport {
  ok: boolean
  format: 'monolith-guide-gate-v1'
  sequenceSha: string
  graphRev: number | null
  status: 'pass' | 'fail' | 'unproven'
  rules: Record<GateRule, { ok: boolean; status: 'pass' | 'fail' | 'unproven'; failures: number; unproven: number; information: number }>
  failures: GateFailure[]
  findings: GateFailure[]
  support: SupportEvidence[]
}
interface SupportEvidence { join: string; sample: string; status: string; identity?: string; formerIdentity?: string; motionKeys?: string[]; motionIncomplete?: string; collisions?: import('./geometry.ts').JoinProof['collisions']; why?: string }
interface GateOptions {
  model?: GraphModel
  compiledCopy?: CopyCompilation
  support?: SupportEvidence[]
  sizePlayback?: { graphRev?: number; families?: Record<string, { grid?: Record<string, number[]>; moves?: unknown[]; copies?: Record<string, Record<string, unknown>> }> } | null | undefined
}
interface GateContext {
  doc: GuideDocument
  seq: TimelineSequence
  graph: Graph | undefined
  model: GraphModel | undefined
  copyPlayback?: Pick<CopyContext, 'playbackSamples' | 'playbackSteps'> | undefined
  support: SupportEvidence[]
  records: TimelineRecord[]
  steps: TimelineStep[]
  byKey: Map<string, TimelineStep>
  members: Map<string, string[]>
  parents: Map<string, string>
  joinOf: (step: string) => string | undefined
  sizePlayback: GateOptions['sizePlayback']
}
const keyOf = (s: TimelineStep): string => String(s.key ?? s.id ?? s._k ?? '');
const occ = (s: string): string => s.startsWith('occ|') ? s : `occ|${s}`;
const bare = (s: string): string => s.replace(/^occ\|/, '');
const near = (a: number[], b: number[], tolerance = 0.001): boolean => a.length === b.length && a.every((v, i) => Math.abs(v - (b[i] ?? Infinity)) <= tolerance);
const fail = (rule: GateRule, code: string, message: string, record?: TimelineRecord, part?: string, field?: string): GateFailure => ({ rule, code, message, stage: record?.stageId ?? null, step: record?.segment.stepKey ?? null, part: part ?? null, ...(field ? { field } : {}) });

function joinMatcher(joinIds: readonly string[]): (step: string) => string | undefined {
  const ids = [...joinIds].sort((a, b) => b.length - a.length);
  return step => ids.find(id => step === `js_${id}` || step.startsWith(`js_${id}_`));
}
export function gateContext(raw: unknown, graph?: Graph, options: GateOptions = {}): GateContext {
  const doc = raw as GuideDocument, seq = doc.seq;
  const steps = seq.steps, records: TimelineRecord[] = [];
  visitTimelineStages(seq, r => records.push(r));
  return { doc, seq, graph, model: options.model, copyPlayback: options.compiledCopy ? configuredCopyPlayback({ doc, steps: options.compiledCopy.steps }) : undefined, support: options.support ?? [], records, steps, byKey: new Map(steps.map(s => [keyOf(s), s])), members: groupMemberIndex(seq), parents: new Map((seq.groups ?? []).map(g => [g.id, g.parent ?? ''])),
    joinOf: joinMatcher((graph?.joins ?? []).map(j => j.id)), sizePlayback: options.sizePlayback };
}

function expand(c: GateContext, record: TimelineRecord, token: string): string[] {
  if (token.startsWith('set|')) return segmentSetMembers(record.segment, c.seq).get(token.slice(4)) ?? [];
  return c.members.get(token) ?? [token];
}
const scopeIndexes = new WeakMap<object, Map<string, string[]>>();
const scopeMatrices = new WeakMap<GraphModel, BuildMatrix>();
const scopeConfigs = new WeakMap<SampleModel, BuildConfig>();
const rootTarget = (part: string): string => part.split('#')[0] ?? part;
function poseScopes(poses: Record<string, number[]>, part: string): string[] {
  let index = scopeIndexes.get(poses);
  if (!index) {
    index = new Map();
    for (const target of Object.keys(poses)) {
      const at = target.indexOf('#build:');
      if (at < 0) continue;
      const root = target.slice(0, at), tokens = index.get(root) ?? [];
      tokens.push(target.slice(at + 1)); index.set(root, tokens);
    }
    scopeIndexes.set(poses, index);
  }
  return index.get(part) ?? [];
}
function scopeInputs(c: GateContext, sm: SampleModel): { matrix: BuildMatrix | null; config: BuildConfig } {
  let matrix = c.model ? scopeMatrices.get(c.model) : undefined;
  if (!matrix && c.model) {
    matrix = { axes: c.model.project.space.axes.map(axis => ({ id: axis.id, values: axis.values.map(code => ({ code })) })), rows: [], sections: [] } as unknown as BuildMatrix;
    scopeMatrices.set(c.model, matrix);
  }
  let config = scopeConfigs.get(sm);
  if (!config) { config = Object.fromEntries(Object.entries(sm.sample.params).map(([axis, value]) => [axis, String(value)])); scopeConfigs.set(sm, config); }
  return { matrix: matrix ?? null, config };
}
function targetInSample(c: GateContext, target: string, sm: SampleModel): boolean {
  const at = target.indexOf('#build:');
  if (at < 0) return true;
  const { matrix, config } = scopeInputs(c, sm);
  return buildOverrideTokenMatches(matrix, target.slice(at + 1), config);
}
const admittedRows = new WeakMap<GateContext, { known: Set<string>; samples: Map<string, Set<string>> }>();
function recordInSample(c: GateContext, r: TimelineRecord, sm: SampleModel): boolean {
  if (!c.copyPlayback?.playbackSamples) return true;
  let index = admittedRows.get(c);
  if (!index) { index = { known: new Set(c.copyPlayback.playbackSteps ?? []), samples: new Map(c.copyPlayback.playbackSamples.map(s => [s.sample, new Set(s.steps)])) }; admittedRows.set(c, index); }
  return !index.known.has(r.segment.stepKey) || !!index.samples.get(sm.sample.label)?.has(r.segment.stepKey);
}
function effective(c: GateContext, state: TimelineState, part: string, sm?: SampleModel): Vec3 {
  let out: Vec3 = [0, 0, 0], at = part;
  const seen = new Set<string>();
  while (at && !seen.has(at)) {
    seen.add(at);
    let selected = at;
    if (sm && !at.includes('#build:')) {
      const tokens = poseScopes(state.pose, at);
      if (tokens.length) {
        const { matrix, config } = scopeInputs(c, sm);
        const token = selectBuildOverrideToken(matrix, config, tokens);
        if (typeof token === 'string') selected = at + '#' + token;
      }
    }
    const v = state.pose[selected] ?? state.pose[at];
    if (v?.length === 3) out = add(out, v as Vec3);
    at = at === part ? c.seq.roleGroup?.[rootTarget(part)] ?? '' : c.parents.get(at) ?? '';
  }
  return out;
}

const ISO: Vec3 = [-0.5, Math.SQRT1_2, 0.5];
const RIGHT = unit(cross([0, 1, 0], ISO)), UP = unit(cross(ISO, RIGHT));
const IDENTITY: Quat = [0, 0, 0, 1];
const GROUND_UP: Record<string, Vec3> = { BOTTOM: [0, 1, 0], TOP: [0, -1, 0], FRONT: [0, 0, -1], BACK: [0, 0, 1], LEFT: [1, 0, 0], RIGHT: [-1, 0, 0] };
const qUnit = (q: number[]): Quat => q.map(v => v / Math.hypot(...q)) as Quat;
function qMul(a: Quat, b: Quat): Quat {
  const [x, y, z, w] = a, [i, j, k, l] = b;
  return [x*l+w*i+y*k-z*j, y*l+w*j+z*i-x*k, z*l+w*k+x*j-y*i, w*l-x*i-y*j-z*k];
}
function qAxis(axis: Vec3, angle: number): Quat { const s = Math.sin(angle / 2); return [axis[0]*s, axis[1]*s, axis[2]*s, Math.cos(angle/2)]; }
function rotate(q: Quat, v: Vec3): Vec3 { const t = cross(q.slice(0, 3) as Vec3, v).map(x => 2*x) as Vec3; return add(add(v, t.map(x => x*q[3]) as Vec3), cross(q.slice(0, 3) as Vec3, t)); }
const tilt = (q: Quat, up: Vec3): number | null => { const v = rotate(q, up), p = sub(v, ISO.map(x => x*dot(v, ISO)) as Vec3); return len(p) < 0.05 ? null : Math.atan2(dot(p, RIGHT), dot(p, UP))*180/Math.PI; };
function snap(direction: Vec3, vertical: Vec3 = [0,1,0]): Quat {
  const d = unit(direction), w = 1 + dot(d, ISO);
  let q = w < 1e-8 ? qUnit([-d[1], d[0], 0, 0]) : qUnit([...cross(d, ISO), w]);
  let t = tilt(q, vertical);
  if (t === null) {
    let best = -Infinity;
    for (const a of [[1,0,0],[-1,0,0],[0,0,1],[0,0,-1]] as Vec3[]) {
      const v = rotate(q, a), p = sub(v, ISO.map(x => x*dot(v, ISO)) as Vec3), score = dot(p, UP)/len(p);
      if (score > best) { best = score; t = Math.atan2(dot(p, RIGHT), dot(p, UP))*180/Math.PI; }
    }
  }
  q = qUnit(qMul(qAxis(ISO, (t ?? 0)*Math.PI/180), q));
  return q;
}
let callable: Quat[] | null = null;
export function gizmoViews(): Quat[] {
  if (callable) return callable;
  const seeds: Quat[] = [IDENTITY];
  for (const x of [-1,0,1]) for (const y of [-1,0,1]) for (const z of [-1,0,1]) {
    if (!x && !y && !z) continue;
    const d = unit([x,y,z]);
    const theta = Number((Math.atan2(d[0],d[2])*180/Math.PI).toFixed(1))*Math.PI/180;
    const phi = Math.max(0.5, Math.min(179.5, Number((Math.acos(d[1])*180/Math.PI).toFixed(1))))*Math.PI/180;
    const direction: Vec3=[Math.sin(phi)*Math.sin(theta),Math.cos(phi),Math.sin(phi)*Math.cos(theta)];
    for(const vertical of Object.values(GROUND_UP)) seeds.push(snap(direction,vertical));
  }
  const rotations = [IDENTITY], seen = new Set<string>();
  const hash = (q: Quat): string => { const sign = (q.find(x => Math.abs(x)>1e-6) ?? 1)<0 ? -1 : 1; return q.map(x => Math.round(x*sign*1e5)).join(','); };
  seen.add(hash(IDENTITY));
  for (let i=0;i<rotations.length;i++) for (const a of [RIGHT,UP,ISO]) {
    const q=qUnit(qMul(qAxis(a,Math.PI/2),rotations[i] as Quat)), k=hash(q);
    if (!seen.has(k)) { seen.add(k); rotations.push(q); }
    if (rotations.length > 24) throw new Error('Gizmo quarter-turn group exceeded 24 rotations');
  }
  callable = seeds.flatMap(q => rotations.map(r => qUnit(qMul(r,q))));
  return callable;
}
export function viewOf(c: GateContext, index: number, variant: string): CameraView | null {
  const value = resolveStepViewDetails(c.steps, index, variant)?.view;
  if (value) return Array.isArray(value) ? { r: value } : value;
  if (index < 0 || c.steps.slice(0, index + 1).some(s => s.stageId === c.steps[index]?.stageId && (s.orientationLink || s.views?.[variant]))) return null;
  return { r: [...IDENTITY], f: 0, z: 1 };
}
function groundReason(c: GateContext, r: TimelineRecord, face: string): string | null {
  if (!c.graph) return null;
  const graph = resolveMechanics(c.graph).graph;
  const byId = new Map(graph.joins.map(j => [j.id, j]));
  const chapterOf = structure(graph).chapterOf;
  const own = c.joinOf(r.segment.stepKey) ?? '';
  let join = byId.get(own);
  for (const seen = new Set<string>(); join && !seen.has(join.id); ) {
    seen.add(join.id);
    if (join.rests === null) return null;
    if (heldInHand(join.rests)) return join.id === own && join.rests.reason.trim() ? join.rests.reason : null;
    if (join.rests) return literalOf(join.rests.face) === face && join.rests.reason.trim() ? join.rests.reason : null;
    const cont = continues(join), next = cont ? byId.get(cont) : undefined;
    join = next && (chapterOf.get(next.id) ?? null) === (chapterOf.get(join.id) ?? null) ? next : undefined;
  }
  return null;
}

function checkCameraClear(c: GateContext): GateFailure[] {
  if (!c.model) return [];
  const failures: GateFailure[] = [];
  const seen = new Set<string>();
  for (const hit of [...cameraInside(c.doc, c.model, false, undefined, c.copyPlayback), ...cameraInside(c.doc, c.model, true, undefined, c.copyPlayback)]) {
    if (seen.has(hit.step)) continue;
    seen.add(hit.step);
    const r = c.records.find(x => x.segment.stepKey === hit.step);
    failures.push({ ...fail('cameras', 'CAMERA_INSIDE_PART', `The camera stands inside ${hit.part}, or within ${CAMERA_CLEAR_MM} mm of it, when the step's view fits its focus: the reader sees a flat fill (a zoom of ${hit.clearZoom.toFixed(3)} keeps it clear)`, r, hit.part), sample: hit.sample });
  }
  return failures;
}

export function checkFocusShown(c: GateContext): GateFailure[] {
  const failures: GateFailure[] = [];
  for (const r of c.records) {
    const step = c.byKey.get(r.segment.stepKey) as (TimelineStep & { focus?: string[] }) | undefined;
    const carried = !step?.focus && !step?.continues;
    const focus = (step?.focus ?? (carried ? resolveStepFocus(c.steps, c.steps.findIndex(s => keyOf(s) === r.segment.stepKey)) : [])).map(String);
    if (!focus.length) continue;
    const shown = new Set([...r.start.visible, ...r.finish.visible]);
    const parts = (k: string): string[] => k.startsWith('set|') ? expand(c, r, k) : c.members.get(k) ?? (k.startsWith('occ|') || k.startsWith('tmpdup|') ? [k] : []);
    if (focus.some(k => !parts(k).length)) continue;
    if (!focus.some(k => parts(k).some(p => shown.has(p)))) failures.push({ ...fail('cameras', 'FOCUS_HIDDEN', `The step ${carried ? 'carries on an aim at' : 'frames'} ${focus.slice(0, 3).join(', ')}, none of which it shows: the reader looks at empty space`, r, focus[0]), ...(carried ? { severity: 'info' as const } : {}) });
  }
  return failures;
}

function viewQuat(v: { r: number[]; f?: number | boolean }): Quat { let q=qUnit(v.r); if(v.f) q=qMul(q,qAxis([0,1,0],Math.PI)); return q; }
function isGizmoTurn(q: Quat): boolean { return gizmoViews().some(p=>2*Math.acos(Math.min(1,Math.abs(p.reduce((sum,x,i)=>sum+x*at(q,i),0))))*180/Math.PI<=0.51); }
export function checkCameras(c: GateContext): GateFailure[] {
  const failures: GateFailure[]=[];
  const frame=new Set<string>();
  const extrusion=/(?:^|[^0-9A-Za-z])(?:[A-Za-z][A-Za-z0-9]*-)?(?:15|20|30|40|45|60|80){2}[-_ ]\d{2,4}(?:mm)?(?:$|[^0-9A-Za-z])/i;
  for(const p of c.model?.project.occ.values() ?? []) if(extrusion.test(p.name)) frame.add(occ(p.occId));
  for(const g of c.seq.groups ?? []) if(extrusion.test(g.name ?? '')) for(const p of c.members.get(g.id) ?? []) frame.add(p);
  const variants=[...new Set(c.steps.flatMap(s=>Object.keys(s.views ?? {})))]; if(!variants.length) variants.push('0');
  const coversSeen=new Set<string>();
  c.steps.forEach((s,index)=>{
    if(!s.isStageThumbnail) return;
    const record=c.records.find(r=>r.segment.stepKey===keyOf(s));
    for(const variant of variants){
      const raw=resolveCoverView(c.steps,index,variant), view=raw ? Array.isArray(raw) ? { r: raw } : raw : { r: [...IDENTITY] };
      if(!coverViewName(view)) failures.push({...fail('cameras','COVER_NOT_SQUARE','The stage tile is not seen square: its view is no face or face-and-top-or-bottom-edge cell rolled 0 or 180 degrees',record,undefined,`cover.views.${variant}`),step:keyOf(s)});
    }
  });
  for(const r of c.records) for(const variant of variants) {
    const index=c.steps.findIndex(s=>keyOf(s)===r.segment.stepKey), v=viewOf(c,index,variant);
    if(!v || !Array.isArray(v.r) || v.r.length!==4 || !v.r.every((n: unknown)=>typeof n==='number'&&Number.isFinite(n)) || Math.abs(Math.hypot(...v.r)-1)>0.001) {
      failures.push(fail('cameras','VIEW_MISSING_OR_INVALID',`Step has no effective unit view for variant ${variant}`,r,undefined,`views.${variant}`)); continue;
    }
    const q=viewQuat(v);
    if(!isGizmoTurn(q)) failures.push(fail('cameras','VIEW_NOT_GIZMO','The effective view is outside cube, home, tip, spin and roll states',r,undefined,`views.${variant}`));
    const cover=coversSeen.has(`${index}|${variant}`) ? undefined : c.steps[index]?.cover?.views?.[variant], coverView=cover ? Array.isArray(cover) ? { r: cover } : cover : null;
    coversSeen.add(`${index}|${variant}`);
    if(coverView && Array.isArray(coverView.r) && coverView.r.length===4 && !isGizmoTurn(viewQuat(coverView))) failures.push(fail('cameras','VIEW_NOT_GIZMO','The cover view is outside cube, home, tip, spin and roll states',r,undefined,`cover.views.${variant}`));
    if(v.ground && !GROUND_UP[v.ground.face]) { failures.push(fail('cameras','GROUND_FACE_INVALID','The declared ground is not a gizmo face',r)); continue; }
    const benchAt=v.ground && benchUp(v.ground.face as GizmoFace);
    if(benchAt && fromBelowBench(v.r,v.f?[-benchAt[0],benchAt[1],-benchAt[2]]:benchAt)) failures.push(fail('cameras','VIEW_BELOW_BENCH',`The view looks at work resting on its ${v.ground?.face} face from below the bench`,r,undefined,`views.${variant}`));
    if(v.ground && !v.ground.reason?.trim() && !groundReason(c,r,v.ground.face)) failures.push(fail('cameras','GROUND_REASON_MISSING','A ground declared at a camera change needs its physical reason',r,undefined,`views.${variant}.ground.reason`));
    const t=tilt(q,must(GROUND_UP[v.ground?.face ?? 'BOTTOM'],'ground up'));
    const framePresent=!frame.size || r.finish.visible.some(k=>frame.has(k));
    if((v.ground || framePresent) && t!==null && Math.abs(t)>1) failures.push(fail('cameras',v.ground?'GROUND_VIEW_INVALID':'VIEW_TILTED',`Screen up differs from ${v.ground?.face ?? 'model up'} by ${Math.abs(t).toFixed(2)} degrees`,r,undefined,`views.${variant}`));
  }
  return failures;
}

export function checkMotion(c: GateContext): GateFailure[] {
  if (!c.graph || !c.model) return [];
  const failures: GateFailure[] = [], model = c.model;
  const joins = [...new Set(c.records.map(r => c.joinOf(r.segment.stepKey)).filter((j): j is string => !!j))];
  for (const join of joins) for (const sm of model.samples) for (const problem of (sm.problems ?? []).filter(p => p.code === 'ARRIVAL_FROM_LEADING_SIDE' && p.join === join)) {
    const record = c.records.find(r => c.joinOf(r.segment.stepKey) === join);
    failures.push({ ...fail('motion', 'ARRIVAL_FROM_LEADING_SIDE', problem.message, record, problem.subject), join, sample: sm.sample.label, ...(sm.problems.some(p=>p.code==='ENTRY_SIDE_UNPROVEN'&&p.join===join&&p.subject===problem.subject)?{severity:'unproven' as const}:{}) });
  }
  const identities = new Map<SampleModel, (join: string) => string>();
  for (const join of joins) for (const sm of model.samples.filter(s => isCheckedSample(model.project, s.sample) && s.nodes.get(join)?.exists)) {
    const record = c.records.find(r => c.joinOf(r.segment.stepKey) === join);
    const evidence = c.support.find(p => p.join === join && p.sample === sm.sample.label);
    let identityOf = identities.get(sm);
    if (!identityOf) identities.set(sm, identityOf = physicalIdentities(model, sm));
    const identity = identityOf(join);
    if (!evidence || evidence.identity !== identity) {
      failures.push({ ...fail('motion', 'MOTION_UNPROVEN', 'No current physical identity establishes clearance for this configured operation', record), join, sample: sm.sample.label, severity: 'unproven', proofStatus: evidence?.status ?? 'pending' });
    }
    if (!evidence) continue;
    const issues = physicalIssues([{ family: sm.sample.family, checkedAt: evidence.sample, joins: [{ join, identity: evidence.identity ?? '', ...(evidence.formerIdentity ? { formerIdentity: evidence.formerIdentity } : {}), motionKeys: evidence.motionKeys ?? [], status: evidence.status as import('./geometry.ts').JoinProof['status'],
      ...(evidence.motionIncomplete ? { motionIncomplete: evidence.motionIncomplete } : {}), ...(evidence.collisions ? { collisions: evidence.collisions } : {}), ...(evidence.why ? { why: evidence.why } : {}) }] }]);
    for (const issue of issues) {
      const accepted = evidence.identity === identity ? acceptedBy(model, issue) : null;
      failures.push({ ...fail('motion', issue.code === 'SWEEP_COLLISION' ? 'MOTION_COLLISION' : 'MOTION_UNPROVEN', issue.message, record, issue.parts[0]), join, sample: issue.sample, identity: issue.identity, proofStatus: evidence.status,
        ...(accepted ? { severity: 'info', accepted } : issue.code === 'CAD_GEOMETRY_GAP' ? { severity: 'unproven' } : {}) });
    }
  }
  return failures;
}

export function checkTiming(c: GateContext): GateFailure[] {
  const failures: GateFailure[]=[];
  for(const r of c.records) {
    const join=c.joinOf(r.segment.stepKey);
    const scheduled=(t:import('../../core/stage-timeline.js').TimelineTrack):boolean=>{
      if(!c.model||!join||t.durationMs!==500)return false;
      return c.model.samples.some(sm=>targetInSample(c,t.target,sm)&&[...(sm.states?.values()??[])].some(state=>state.plan.some(beat=>beat.moves.some(move=>
        move.at!==undefined && move.at*500===t.startMs && move.ops.some(op=>op.join===join && op.movers.some(p=>expand(c,r,t.target).map(rootTarget).includes(occ(p))) && !!op.phases[move.phase])
      ))));
    };
    const derivedSpan=Math.max(500,...r.segment.tracks.map(t=>t.startMs+t.durationMs));
    const scheduledSpan=r.segment.durationMs===derivedSpan && r.segment.tracks.some(t=>t.startMs>0) && r.segment.tracks.every(t=>t.startMs===0?t.durationMs===500:scheduled(t));
    for(const [field,s] of [['segment',r.segment],['bridgeBefore',r.segment.bridgeBefore]] as const) {
      if(!s) continue;
      const opening = field==='bridgeBefore' && r.stageIndex===0;
      if(s.durationMs!==500 && !(opening && s.durationMs===0) && !(field==='segment'&&scheduledSpan)) failures.push(fail('timing','SEGMENT_DURATION','Motion uses the 500 ms baseline, with a zero-duration stage entry',r,undefined,field+'.durationMs'));
      if(field==='bridgeBefore' && s.tracks?.length) failures.push(fail('timing','BRIDGE_MOTION','Bridge motion must be represented by a step',r,undefined,field+'.tracks'));
      for(const t of s.tracks ?? []) {
        if((t.durationMs!==500 || t.startMs!==0) && !(field==='segment'&&scheduled(t))) failures.push(fail('timing','TRACK_TIMING','Every track lasts 500 ms and starts at zero or its checked concurrent train slot',r,t.target,field+'.tracks'));
        if(t.behaviors?.staggerMs!==undefined && t.behaviors.staggerMs!==500) failures.push(fail('timing','STAGGER_TIMING','Track order uses the 500 ms stagger',r,t.target));
      }
      const behavior='behaviors' in s?s.behaviors:undefined;
      if(behavior?.staggerMs!==undefined && behavior.staggerMs!==500) failures.push(fail('timing','STAGGER_TIMING','Segment stagger is 500 ms',r));
    }
  }
  return failures;
}

export function checkChapters(c: GateContext): GateFailure[] {
  const failures: GateFailure[]=[];
  const order=c.seq.stageOrder ?? [], opened=new Set<string>(), labels=new Set<string>();
  let previous=''; const walked:string[]=[];
  for(const s of c.steps) if(s.stageId!==previous) {
    const stage=s.stageId ?? '';
    if(opened.has(stage)) failures.push(fail('chapters','STAGE_REOPENED','A chapter is opened more than once',c.records.find(r=>r.segment.stepKey===keyOf(s))));
    opened.add(stage); walked.push(stage); previous=stage;
  }
  if(!nearStrings(order,walked)) failures.push(fail('chapters','STAGE_ORDER','Stage order differs from the order of the step chapters'));
  for(const id of order) {
    const label=c.seq.stageTimelines?.[id]?.label;
    if(!label || labels.has(label)) failures.push({...fail('chapters','CHAPTER_DUPLICATE','Every stage has one distinct chapter label'),stage:id});
    labels.add(label ?? '');
  }
  if(c.graph) {
    const st=structure(c.graph), declared:string[]=[];
    const branchLabel=(id:string):string=> {
      const model=c.model;
      if(!model) return c.graph?.joins.find(j=>j.id===id)?.name ?? id;
      const labels=model.samples.map(s=>s.nodes.get(id)?.label ?? '').filter(Boolean);
      if(!labels.length) return c.graph?.joins.find(j=>j.id===id)?.name ?? id;
      const names=[...new Set(sizeNeutralNames(model.project.space,labels,configurationWords(model.project)).values())];
      return names.length>2?`${names.slice(0,2).join(', ')} and more`:names.join(' and ');
    };
    for(const id of st.walk) {
      const j=must(withRest(c.graph).joins.find(j=>j.id===id),'walk join');
      if(!stepJoin({graph:c.graph},j.id)) continue;
      const chapter=st.chapterOf.get(id) ?? branchLabel(st.chainStart.get(id) ?? id);
      if(!declared.includes(chapter)) declared.push(chapter);
    }
    const actual=order.map(id=>c.seq.stageTimelines?.[id]?.label ?? '');
    if(!nearStrings(declared,actual)) {
      const mismatch=actual.findIndex((name,i)=>name!==declared[i]), stage=order[mismatch<0?order.length-1:mismatch];
      failures.push({...fail('chapters','DECLARED_CHAPTERS',`Compiled chapters ${JSON.stringify(actual)} differ from declared chapters ${JSON.stringify(declared)}`,c.records.find(r=>r.stageId===stage)),stage:stage ?? null});
    }
  }
  const segmentKeys=c.records.map(r=>r.segment.stepKey);
  if(!nearStrings(segmentKeys,c.steps.map(keyOf))) failures.push(fail('chapters','STEP_TIMELINE_ORDER','Every step has exactly one segment in chapter order'));
  return failures;
}
const nearStrings=(a:readonly string[],b:readonly string[]):boolean=>JSON.stringify(a)===JSON.stringify(b);

const startsUnturned=(records:readonly TimelineRecord[],part:string,accept:(target:string)=>boolean=()=>true):boolean=>{
  const turn=records.flatMap(next=>timelineRecordTracks(next)).find(t=>t.channel==='rotation' && rootTarget(t.target)===part && accept(t.target) && Array.isArray(t.from));
  return !turn || (turn.from as number[]).slice(0,3).every(v=>Math.abs(v)<=1e-6);
};
export function checkOffsets(c: GateContext): GateFailure[] {
  const failures:GateFailure[]=[];
  let previous:TimelineRecord|undefined;
  for(const r of c.records) {
    const tracks=[...timelineRecordTracks(r),...(r.segment.bridgeBefore?.tracks ?? [])];
    const moved=new Set(tracks.flatMap(t=>expand(c,r,t.target)));
    const priorVisible=new Set(previous?.finish.visible ?? []), finished=new Set(r.finish.visible);
    if(previous?.stageId===r.stageId) for(const part of r.start.visible.filter(p=>priorVisible.has(p)&&p.startsWith('occ|'))) {
      const lanes = new Set([part, ...poseScopes(previous.finish.pose, part).map(token => part + '#' + token), ...poseScopes(r.start.pose, part).map(token => part + '#' + token)]);
      for (const lane of lanes) if(!near(effective(c,previous.finish,lane),effective(c,r.start,lane)) && !moved.has(lane) && !moved.has(part)) failures.push(fail('offsets','PART_JUMP','A shown part changes offset between steps without a track',r,lane));
    }
    for(const t of tracks.filter(t=>t.channel==='translation')) for(const part of expand(c,r,t.target)) {
      const preceding=tracks.filter(p=>p!==t&&p.channel==='translation'&&p.target===t.target&&p.startMs+p.durationMs<=t.startMs).sort((a,b)=>(b.startMs+b.durationMs)-(a.startMs+a.durationMs))[0];
      if(preceding && Array.isArray(t.from) && (!Array.isArray(preceding.to)||!near(preceding.to as number[],t.from as number[]))) failures.push(fail('offsets','TRACK_START_JUMP','A scheduled leg jumps away from the preceding leg',r,part));
      else if(!preceding && previous?.stageId===r.stageId && priorVisible.has(rootTarget(part)) && Array.isArray(t.from) && !near(effective(c,previous.finish,part),t.from as number[])) failures.push(fail('offsets','TRACK_START_JUMP','A shown part jumps to the start of its next track',r,part));
    }
    const model=c.model;
    const join0=c.joinOf(r.segment.stepKey);
    if(model && join0 && r.segment.stepKey===`js_${join0}`) {
      for(const sm of model.samples.filter(s=>recordInSample(c,r,s))) {
        if(!sm.nodes.get(join0)?.exists || !sm.posesBefore || !sm.sample?.occIds || !sm.initialPose) continue;
        const before=sm.posesBefore.get(join0);
        const own=new Set(timelineRecordTracks(r).filter(t=>targetInSample(c,t.target,sm)).flatMap(t=>expand(c,r,t.target)).map(rootTarget));
        for(const part of r.start.visible) {
          if(!part.startsWith('occ|') || own.has(part) || !sm.sample.occIds.has(bare(part))) continue;
          const checked=before?.get(bare(part)) ?? sm.initialPose(bare(part));
          if(near(effective(c,r.start,part,sm),checked)) continue;
          const later=c.records.slice(c.records.indexOf(r)+1);
          const chain=new Set<TimelineRecord>();
          for(const next of later) { if(next.stageId!==r.stageId || !c.byKey.get(next.segment.stepKey)?.continues) break; chain.add(next); }
          const found=later.filter(next=>next.stageId===r.stageId && (c.joinOf(next.segment.stepKey)===join0 || chain.has(next)))
            .flatMap(next=>timelineRecordTracks(next).map(t=>({t,join:c.joinOf(next.segment.stepKey)}))).find(({t})=>t.channel==='translation' && rootTarget(t.target)===part && targetInSample(c,t.target,sm) && Array.isArray(t.from));
          const future=found?.t, owner:string=found?.join ?? join0;
          const queued=future && (owner===join0 || startsUnturned([...chain].filter(next=>c.joinOf(next.segment.stepKey)===owner),part,target=>targetInSample(c,target,sm))) && (sm.operations.get(owner) ?? []).some(op=>!op.copy && op.kind!=='actuate' && op.movers.includes(bare(part))
            && near(op.stack?.unstaged ?? op.start.offset,future.from as number[]) && near(effective(c,r.start,part,sm),op.stack?.unstaged ?? op.start.offset));
          if(queued) continue;
          if(!near(effective(c,r.start,part,sm),checked)) failures.push({...fail('offsets','PART_NOT_WHERE_CHECKED','A shown part stands where no check had it when its step starts: only a step moves a part',r,part),sample:sm.sample.label});
        }
      }
    }
    const index=c.records.indexOf(r), next=c.records[index+1];
    const completed=!(next?.stageId===r.stageId && c.byKey.get(next.segment.stepKey)?.continues);
    if(model && completed) for(const sm of model.samples.filter(s=>isCheckedSample(model.project, s.sample) && recordInSample(c,r,s))) {
      const join=c.joinOf(r.segment.stepKey), node=join?sm.nodes.get(join):null;
      if(!node) continue;
      for(const pattern of resultPatternsAt(model,sm,join ?? '',r.segment.stepKey)) {
        const parts=pattern.parts.map(occ).filter(p=>finished.has(p));
        const base=parts[0]; if(!base) continue;
        const checked=(p:string):Vec3=>pattern.offsets?.get(bare(p)) ?? sm.initialPose(bare(p));
        for(const p of parts.slice(1)) {
          const expected=pattern.offsets?sub(checked(p),checked(base)):[0,0,0];
          if(!near(sub(effective(c,r.finish,p,sm),effective(c,r.finish,base,sm)),expected)) failures.push({...fail('offsets','RESULT_SPLIT','Parts of one result end apart from their declared relative poses',r,p),sample:sm.sample.label});
        }
      }
    }
    previous=r;
  }
  return failures;
}

function introducedContext(c:GateContext,r:TimelineRecord,target:string):boolean{
  if(target.startsWith('tmpdup|')){
    const found=narrationDuplicatePattern(c.seq,target);
    return !!found&&found.stageId===r.stageId&&found.pattern.kind==='context'&&found.pattern.createdAtStepKey===r.segment.stepKey;
  }
  if(target.startsWith('frame-context|'))return !!r.stage.smartObjects?.some(record=>record.kind==='frame-context'&&record.role==='narration'&&target===`frame-context|${record.id}`);
  if(!target.startsWith('smart|'))return false;
  const join=c.joinOf(r.segment.stepKey);
  return !!join&&!!c.model?.samples.some(sm=>sm.nodes.get(join)?.context?.participants.some(part=>part.kind==='smart'&&part.target===target&&part.source!==target));
}

export function checkVisibility(c: GateContext): GateFailure[] {
  const failures:GateFailure[]=[];
  for(const r of c.records) {
    if(r.segment.visibility?.reveal?.length || r.segment.visibility?.hide?.length) failures.push(fail('visibility','SEGMENT_VISIBILITY','An incoming transition owns the complete scene change, ordinary steps own motion only',r));
    const bridge=r.segment.bridgeBefore;
    if(c.byKey.get(r.segment.stepKey)?.continues && (bridge?.visibility?.hide?.length || bridge?.visibility?.reveal?.some(target=>!introducedContext(c,r,target)))) failures.push(fail('visibility','CHAIN_VISIBILITY','A continuous follower inherits the introduced working set without a transition',r));
    for(const track of timelineRecordTracks(r)) for(const part of expand(c,r,track.target)) {
      if(!c.model && !r.finish.visible.includes(part)) continue;
      if(!r.start.visible.includes(part)) failures.push(fail('visibility','MOVER_NOT_INTRODUCED','Every mover must be visible at the incoming transition finish before its motion',r,part));
    }
    const model=c.model;
    if(model) {
      const join=c.joinOf(r.segment.stepKey), index=model.walk.indexOf(join ?? '');
      const members=new Map<string,TimelineRecord[]>();
      for(const next of c.records.slice(c.records.indexOf(r)+1)) {
        if(next.stageId!==r.stageId || !c.byKey.get(next.segment.stepKey)?.continues) break;
        const member=c.joinOf(next.segment.stepKey); if(member) members.set(member,[...(members.get(member) ?? []),next]);
      }
      const startsUnturnedIn=(records:readonly TimelineRecord[]|undefined,part:string,sm:SampleModel):boolean=>!!records && startsUnturned(records,part,target=>targetInSample(c,target,sm));
      for(const sm of model.samples.filter(s=>isCheckedSample(model.project, s.sample) && recordInSample(c,r,s))) {
        const inspection=join?sm.nodes.get(join):undefined;
        const inspected=new Set(inspection?.join.verb==='inspect'?inspection.instances.flatMap(i=>i.startParts):[]);
        for(const p of r.finish.visible.filter(p=>p.startsWith('occ|')&&sm.sample.occIds.has(bare(p)))) {
          if(inspected.has(bare(p))) continue;
          const owner=sm.owner.get(bare(p));
          if(!owner) { failures.push({...fail('visibility','REVEALED_NEVER_USED','Shown part has no introduction or use in the graph',r,p),sample:sm.sample.label}); continue; }
          if(index>=0 && model.walk.indexOf(owner.join)>index && !startsUnturnedIn(members.get(owner.join),p,sm)) failures.push({...fail('visibility','BEFORE_INTRODUCTION','A part is shown before its graph introduction',r,p),sample:sm.sample.label});
        }
      }
    }
  }
  const model=c.model;
  if(model) {
    const shown=new Set(c.records.flatMap(r=>r.finish.visible));
    for(const sm of model.samples.filter(s=>isCheckedSample(model.project, s.sample))) {
      const represented=representedIntroductions(c,sm);
      for(const [part,owner] of sm.owner) {
        if(shown.has(occ(part)) || represented.has(part)) continue;
        const record=c.records.find(r=>c.joinOf(r.segment.stepKey)===owner.join);
        failures.push({...fail('visibility','INTRODUCTION_MISSING','An authored part is never shown',record,occ(part)),sample:sm.sample.label});
      }
    }
  }
  return failures;
}

function representedIntroductions(c: GateContext, sm: SampleModel): Set<string> {
  const out=new Set<string>();
  if(!c.model || ![...(sm.states?.values() ?? [])].some(state=>state.represented?.length)) return out;
  const scenes=guideScenes(c.model).states.get(sm);
  for(const r of c.records) {
    const represents=sm.states.get(r.segment.stepKey)?.active ? scenes?.get(r.segment.stepKey)?.represents : undefined;
    if(!represents?.size) continue;
    for(const target of r.finish.visible) {
      const found=narrationDuplicatePattern(c.seq,target), witnessed=new Set(represents.get(target) ?? []);
      if(found?.stageId!==r.stageId) continue;
      for(const p of found.pattern.standsFor ?? []) if(witnessed.has(bare(p))) out.add(bare(p));
    }
  }
  return out;
}

export function checkCopy(c: GateContext): GateFailure[] {
  const project = c.model?.project;
  const dimensions = new Set<number>();
  for (const d of project?.space.dimensions ?? []) for (let n = d.min; d.step > 0 && n <= d.max; n += d.step) dimensions.add(n);
  return validateCopy(c.doc, {
    ...c.copyPlayback,
    configurationWords: project?.space.axes.flatMap(a => a.values) ?? [],
    dimensionValues: [...dimensions],
  }).map(offence => {
    const record = c.records.find(r => r.segment.stepKey === offence.where.step);
    return fail('copy', offence.rule, offence.message, record, offence.where.callout, offence.where.path);
  });
}

export function gateGuide(raw: unknown, graph?: Graph, options: GateOptions = {}): GateReport {
  const doc = (raw ?? {}) as GuideDocument;
  const sequenceSha=crypto.createHash('sha256').update(JSON.stringify(raw) ?? 'null').digest('hex');
  let failures:GateFailure[]=[];
  if(doc.format!=='monolith-sequence-doc-v2' || !doc.seq || !Array.isArray(doc.seq.steps)) failures=[fail('chapters','SEQUENCE_SHAPE','Expected a compiled monolith-sequence-doc-v2 guide')];
  else {
    try {
      const c=gateContext(doc,graph,options);
      if(graph && (doc.dataset!==graph.dataset || (doc.seq.authority?.joinGraphRev!==undefined && doc.seq.authority.joinGraphRev!==graph.rev))) failures.push(fail('chapters','GRAPH_REV_MISMATCH','The compiled guide and its graph must name the same dataset and revision'));
      const rules=[checkCameras,checkFocusShown,checkCameraClear,checkMotion,checkTiming,checkChapters,checkOffsets,checkVisibility,checkCopy];
      for(const rule of rules) for(const found of rule(c)) failures.push(found);
    } catch(error) {
      failures.push(fail('chapters','GATE_INPUT_INVALID',error instanceof Error?error.message:String(error)));
    }
  }
  const findings=[...new Map(failures.map(f=>[JSON.stringify(f),f])).values()];
  failures=findings.filter(f=>f.severity!=='info');
  const status=findings.some(f=>!f.severity || f.severity==='error')?'fail':findings.some(f=>f.severity==='unproven')?'unproven':'pass';
  const rules=Object.fromEntries(GATE_RULES.map(rule=>{
    const n=failures.filter(f=>f.rule===rule&&f.severity!=='unproven').length, unproven=findings.filter(f=>f.rule===rule&&f.severity==='unproven').length, information=findings.filter(f=>f.rule===rule&&f.severity==='info').length;
    return [rule,{ok:n===0&&unproven===0,status:n?'fail':unproven?'unproven':'pass',failures:n,unproven,information}];
  })) as GateReport['rules'];
  return {ok:!failures.length,status,format:'monolith-guide-gate-v1',sequenceSha,graphRev:graph?.rev ?? null,rules,failures,findings,support:options.support ?? []};
}

export function supportFromProofStore(project: Project, model: GraphModel, read = proofOf, queue = proofQueue): SupportEvidence[] {
  return withProofScope(() => {
    const state=queue(project.dataset);
    return read(project,model,state.unchecked).flatMap(f=>f.joins.map(j=>{
      const row:SupportEvidence={join:j.join,sample:f.checkedAt,status:(j.status as string)==='floating'?'proven':j.status,identity:j.identity,...(j.formerIdentity?{formerIdentity:j.formerIdentity}:{}),motionKeys:j.motionKeys,...(j.motionIncomplete?{motionIncomplete:j.motionIncomplete}:{}),...(j.collisions?{collisions:j.collisions}:{})};
      if(j.why) row.why=j.why;
      else if(j.status==='pending'&&state.pending.includes(j.join)) row.why=state.running?'being proven':'queued to be proven';
      return row;
    }));
  });
}
function writtenSizePlayback(project: Project): GateOptions['sizePlayback'] {
  const files=sizeFiles(project);
  if(!fs.existsSync(files.recipe)) return null;
  try { return JSON.parse(fs.readFileSync(files.playback,'utf8')) as GateOptions['sizePlayback']; } catch { return { families: {} }; }
}
export async function gateCompiledGuide(doc: unknown, graph?: Graph, project?: Project, sizePlayback?: GateOptions['sizePlayback'], compiledCopy?: CopyCompilation): Promise<GateReport> {
  if(!graph) return gateGuide(doc);
  const p=project ?? await loadProject(graph.dataset), model=buildModel(p,graph);
  return gateGuide(doc,graph,{model,compiledCopy:compiledCopy ?? compileGraph(model),support:supportFromProofStore(p,model),sizePlayback:sizePlayback===undefined?writtenSizePlayback(p):sizePlayback});
}

interface GateRatchet { added: GateFailure[]; carried: GateFailure[]; fixed: GateFailure[] }
const findingKey=(f:GateFailure):string=>JSON.stringify([f.rule,f.code,f.severity ?? 'error',f.stage,f.step,f.part,f.field ?? null,f.sample ?? null,f.join ?? null]);
function scenes(doc: unknown, joinIds: readonly string[]): (f: GateFailure) => string | null {
  const seq=(doc as GuideDocument | null)?.seq, records=new Map<string,TimelineRecord[]>(), memo=new Map<string,string | null>();
  try { if(seq) visitTimelineStages(seq,r=>{ const list=records.get(r.segment.stepKey); if(list) list.push(r); else records.set(r.segment.stepKey,[r]); }); } catch { /* an unreadable guide has no scene to match */ }
  const steps=seq?.steps ?? [];
  const joinOf=joinMatcher(joinIds);
  const groups=new Map(((seq as { groups?: ({ id: string; parent?: string | null; members?: string[] } & Record<string, unknown>)[] } | undefined)?.groups ?? []).map(g=>[g.id,g]));
  const roles=(seq as { roleGroup?: Record<string, string | null> } | undefined)?.roleGroup ?? {};
  const ownersOf=new Map<string,string[]>(), childrenOf=new Map<string,string[]>(), roleMembers=new Map<string,string[]>();
  for(const [part,g] of Object.entries(roles)) if(g) { const list=roleMembers.get(g); if(list) list.push(part); else roleMembers.set(g,[part]); }
  const placement=[[...groups.values()].map(g=>Object.fromEntries(Object.entries(g).filter(([k])=>k!=='members'))).sort((a,b)=>String(a['id']).localeCompare(String(b['id']))),Object.entries(roles).sort(([a],[b])=>a.localeCompare(b))];
  for(const g of groups.values()) {
    for(const m of g.members ?? []) { const list=ownersOf.get(m); if(list) list.push(g.id); else ownersOf.set(m,[g.id]); }
    if(g.parent) { const list=childrenOf.get(g.parent); if(list) list.push(g.id); else childrenOf.set(g.parent,[g.id]); }
  }
  const ownership=(scene:unknown):unknown=>{
    const named=new Set<string>();
    const add=(v:string):void=>{ named.add(v); const base=v.split('#')[0]; if(base) named.add(base); };
    const walk=(v:unknown):void=>{ if(typeof v==='string') add(v); else if(Array.isArray(v)) v.forEach(walk); else if(v && typeof v==='object') Object.values(v).forEach(walk); };
    walk(scene);
    const patterns=new Map<string,unknown>();
    let whole=false;
    for(const n of [...named]) {
      const found=narrationDuplicatePattern(seq,n);
      if(!found) continue;
      const copy=found.pattern, source=copy.sourceTarget, sourceKeys=new Set<string>(), selected:unknown[]=[];
      add(source);
      if(source.startsWith('set|')) {
        const segments=found.stage?.segments ?? [], created=segments.filter(sg=>sg.stepKey===copy.createdAtStepKey);
        for(const sg of created.length?created:segments) {
          for(const m of segmentSetMembers(sg,seq).get(source.slice(4)) ?? []) { add(m); sourceKeys.add(m); }
          for(const set of (sg as { sets?: { id?: string }[] }).sets ?? []) if(String(set.id ?? '')===source.slice(4)) {
            const atoms=setEntryAtoms(seq,set,sg.stepKey);
            for(const a of atoms) add(a);
            selected.push([sg.stepKey,set,atoms]);
          }
        }
      }
      if(source==='stage-built') {
        whole=true;
        const last=steps.reduce((prior,st,i)=>String(st.stageId ?? '')===found.stageId?i:prior,-1);
        if(last>=0 && seq) {
          let sampled:unknown=null;
          try { const state=sampleTimelineState(seq,last,1); sampled=state ? [...state.visible ?? []].sort() : null; } catch { sampled='unreadable'; }
          selected.push(['stage-built',sampled,(records.get(keyOf(at(steps,last))) ?? []).map(r=>[r.bridgeStart,r.start,r.finish,r.segment])]);
        }
      }
      patterns.set(n,[copy,selected,[...sourceKeys].sort(),(records.get(copy.createdAtStepKey) ?? []).map(r=>r.bridgeStart)]);
    }
    if(whole) return [placement,[...groups.values()].map(g=>[g.id,[...g.members ?? []].sort()]).sort(),[...patterns].sort(([a],[b])=>a.localeCompare(b))];
    const family=(id:string,out:Set<string>):Set<string>=>{ if(!out.has(id)) { out.add(id); for(const child of childrenOf.get(id) ?? []) family(child,out); } return out; };
    for(const n of [...named]) if(groups.has(n)) for(const g of family(n,new Set())) for(const m of [...groups.get(g)?.members ?? [],...roleMembers.get(g) ?? []]) named.add(m);
    const held=new Set<string>();
    const climb=(id:string|null|undefined):void=>{ for(let at=id; at && groups.has(at) && !held.has(at); at=groups.get(at)?.parent) held.add(at); };
    const descend=(id:string):void=>{ for(const child of childrenOf.get(id) ?? []) if(!held.has(child)) { held.add(child); descend(child); } };
    for(const n of named) {
      if(groups.has(n)) { climb(n); descend(n); }
      for(const g of ownersOf.get(n) ?? []) climb(g);
      if(roles[n]) climb(roles[n]);
    }
    return [placement,[...held].sort().map(id=>[id,[...groups.get(id)?.members ?? []].sort()]),[...patterns].sort(([a],[b])=>a.localeCompare(b))];
  };
  const stepScene=(index:number,camera:boolean):unknown=>{
    const key=keyOf(at(steps,index)), list=records.get(key);
    if(!list) return null;
    const view=resolveStepViewDetails(steps,index,'0')?.view, ground=view && !Array.isArray(view) ? view.ground ?? null : null;
    return [key,camera?view ?? null:ground,list.map(r=>[r.bridgeStart,r.start,r.finish,timelineRecordTracks(r),r.segment.bridgeBefore?.tracks ?? []])];
  };
  return f=>{
    const camera=f.rule==='cameras', id=`${camera?'camera':'physical'}|${f.join ?? `step:${f.step ?? ''}`}`;
    if(!memo.has(id)) {
      const mine=steps.flatMap((s,i)=>(f.join ? joinOf(keyOf(s))===f.join : keyOf(s)===f.step) && records.has(keyOf(s)) ? [i] : []);
      const played=mine.map(i=>stepScene(i,camera));
      memo.set(id,mine.length?crypto.createHash('sha256').update(canonicalText([ownership(played),played])).digest('hex'):null);
    }
    return memo.get(id) ?? null;
  };
}
export function ratchetGate(candidate: { doc: unknown; report: GateReport }, served: { doc: unknown; report: GateReport }, joinIds: readonly string[] = []): GateRatchet {
  const sceneNow=scenes(candidate.doc,joinIds), sceneServed=scenes(served.doc,joinIds);
  const left=new Map<string,GateFailure[]>();
  for(const f of served.report.failures) { const k=findingKey(f), list=left.get(k); if(list) list.push(f); else left.set(k,[f]); }
  const added:GateFailure[]=[], carried:GateFailure[]=[];
  for(const f of candidate.report.failures) {
    const list=left.get(findingKey(f));
    const physical=(f.sample!==undefined || f.join!==undefined) && f.severity!=='unproven';
    const same=!!list?.length && (!physical || (f.join===undefined && f.step===null) || (sceneNow(f)!==null && sceneNow(f)===sceneServed(f)));
    if(same && list) { list.shift(); carried.push(f); } else added.push(f);
  }
  return { added, carried, fixed: [...left.values()].flat() };
}
export function gateAgainstServed(candidate: { doc: unknown; compiledCopy: CopyCompilation; sizePlayback: GateOptions['sizePlayback'] }, served: { doc: unknown; sizePlayback: GateOptions['sizePlayback'] }, graph: Graph, project: Project, model: GraphModel): GateRatchet & { report: GateReport; served: boolean } {
  const options={model,support:supportFromProofStore(project,model)};
  const report=gateGuide(candidate.doc,graph,{...options,compiledCopy:candidate.compiledCopy,sizePlayback:candidate.sizePlayback});
  const before=gateGuide(served.doc,graph,{...options,sizePlayback:served.sizePlayback});
  const guide=!before.failures.some(f=>f.code==='SEQUENCE_SHAPE'||f.code==='GATE_INPUT_INVALID');
  const failures=guide?before.failures.filter(f=>f.code!=='GRAPH_REV_MISMATCH'):[];
  return {report,served:guide,...ratchetGate({doc:candidate.doc,report},{doc:guide?served.doc:null,report:{...before,failures}},graph.joins.map(j=>j.id))};
}
export async function gateFile(sequenceFile: string, graphFile?: string): Promise<GateReport> {
  const doc=JSON.parse(fs.readFileSync(sequenceFile,'utf8')) as GuideDocument;
  const sibling=path.join(path.dirname(sequenceFile),'..','_joins',String(doc.dataset),'graph.json');
  const file=graphFile ?? (fs.existsSync(sibling)?sibling:undefined);
  const graph=file?readGraphFile(file):undefined;
  if(!graph) return gateGuide(doc);
  const owner=guideOwnerRoot(sequenceFile);
  if(owner===BUILDER_ROOT) return gateCompiledGuide(doc,graph);
  const moduleAt=(name:string):string=>pathToFileURL(path.join(owner,'server','joins',name+'.ts')).href;
  const [projects,resolver,geometry,proof]=await Promise.all([
    import(moduleAt('project')) as Promise<{loadProject:typeof loadProject}>,
    import(moduleAt('resolve')) as Promise<{buildModel:typeof buildModel}>,
    import(moduleAt('geometry')) as Promise<{proofOf:typeof proofOf}>,
    import(moduleAt('proof')) as Promise<{proofQueue:typeof proofQueue}>,
  ]);
  const project=await projects.loadProject(graph.dataset,owner), model=resolver.buildModel(project,graph);
  return gateGuide(doc,graph,{model,support:supportFromProofStore(project,model,geometry.proofOf,proof.proofQueue),sizePlayback:writtenSizePlayback(project)});
}

export function guideOwnerRoot(file: string): string {
  let dir=path.dirname(path.resolve(file));
  for(;;) {
    if(fs.existsSync(builderFile(dir,'registry'))) return dir;
    const parent=path.dirname(dir); if(parent===dir) return BUILDER_ROOT;
    dir=parent;
  }
}
