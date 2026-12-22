import { descriptorFields } from './smart-descriptor.js';
import { cellSelected } from './matrix-selection-domain.js';
import * as THREE from 'three';
import { ISO } from './constants.js';
import { at } from './checked.js';
import { cartAtomsAt, cartIndex } from './carts.js';
import { groupMemberIndex, segmentSetMembers, smartObjectTarget, type SmartObjectRecord } from './stage-timeline.js';

type OrientationLinkTransform = 'identity' | 'mirror-yz';
export interface CameraView {
  r: number[];
  f?: number;
  z?: number;
  ground?: { face: string; reason?: string };
  projection?: 'orthographic'
}
interface StepCover { views?: Record<string, CameraView | number[]>; focus?: string[] }
interface ViewStep {
  key?: string;
  _k?: string;
  id?: string;
  stageId?: string;
  group?: string | undefined;
  stepGroup?: string;
  orientationLink?: { stepKey?: string; transform?: string } | null;
  views?: Record<string, CameraView | number[]>;
  focus?: string[];
  isStageThumbnail?: boolean;
  cover?: StepCover | null
}
interface ViewSegment {
  stepKey?: string;
  sets?: { id?: string; name?: string; members?: string[] }[];
  tracks?: { target?: string; set?: string; setName?: string }[];
  bridgeBefore?: { tracks?: { target?: string; set?: string; setName?: string }[] }
}
interface ViewSequence {
  steps?: ViewStep[];
  groups?: Array<{ id?: string; cfgExclude?: boolean }>;
  stageTimelines?: Record<string, { segments?: ViewSegment[]; smartObjects?: SmartObjectRecord[] }>
}

const focusCache = new WeakMap<object, { revision: number; descriptors: unknown; stepsLength: number; byStep: Map<number, ReadonlySet<string>>; byCover: Map<number, ReadonlySet<string>> }>();
const validStepIndex = (steps: ViewStep[] | null | undefined, i: number): steps is ViewStep[] => Array.isArray(steps) && Number.isInteger(i) && i >= 0 && i < steps.length;
const cleanFocus = (list: unknown): string[] => Array.isArray(list) ? [...new Set(list.filter((v): v is string => typeof v === 'string' && v.length > 0))] : [];
const coverOf = (step: ViewStep | null | undefined): StepCover | null => step?.cover && typeof step.cover === 'object' && !Array.isArray(step.cover) ? step.cover : null;
const stepStageKey = (step: ViewStep | null | undefined) => step && typeof step === 'object' ? String(step.stageId || step.group || step.stepGroup || '') : '';

export const hasExplicitStepView = (step: ViewStep | null | undefined) => !!(step?.views && typeof step.views === 'object' && Object.keys(step.views).some(k => step.views?.[k] != null));

export function normalizeOrientationLink(value: unknown): { stepKey: string; transform: OrientationLinkTransform } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const r = value as { stepKey?: string; transform?: string };
  const stepKey = typeof r.stepKey === 'string' ? r.stepKey.trim() : '';
  const transform = r.transform || 'mirror-yz';
  return stepKey && (transform === 'identity' || transform === 'mirror-yz') ? { stepKey, transform } : null;
}

export function mirrorViewAcrossYZ(value: CameraView | number[] | null | undefined, cameraDir: THREE.Vector3 = ISO): CameraView | null {
  const r = Array.isArray(value) ? value : value && Array.isArray(value.r) ? value.r : null;
  if (!r || r.length !== 4 || !r.every(Number.isFinite)) return null;
  const q0 = new THREE.Quaternion().fromArray(r);
  if (q0.lengthSq() < 1e-12) return null;
  q0.normalize();
  const f = cameraDir.clone().normalize(), right = new THREE.Vector3(0, 1, 0).cross(f);
  if (right.lengthSq() < 1e-8) right.set(1, 0, 0);
  right.normalize();
  const basis = new THREE.Matrix4().makeBasis(right, f.clone().cross(right).normalize(), f);
  const flip = new THREE.Matrix4().makeScale(-1, 1, 1);
  const screenRightMirror = basis.clone().multiply(flip).multiply(basis.clone().invert());
  const mirrored = screenRightMirror.multiply(new THREE.Matrix4().makeRotationFromQuaternion(q0)).multiply(flip);
  const q = new THREE.Quaternion().setFromRotationMatrix(mirrored).normalize();
  const rec = Array.isArray(value) ? null : value, ground = rec?.ground;
  const mirroredGround = ground ? { ...ground, face: ground.face === 'LEFT' ? 'RIGHT' : ground.face === 'RIGHT' ? 'LEFT' : ground.face } : undefined;
  const z = rec && typeof rec.z === 'number' && Number.isFinite(rec.z) && rec.z > 0 ? rec.z : 1;
  return { r: q.toArray(), f: rec?.f ? 1 : 0, z, ...(mirroredGround ? { ground: mirroredGround } : {}), ...(rec?.projection ? { projection: rec.projection } : {}) };
}

export function stepKey(step: ViewStep | null | undefined) {
  if (!step || typeof step !== 'object') return '';
  for (const k of [step.key, step._k, step.id]) if (typeof k === 'string' && k.trim()) return k.trim();
  return '';
}

function stepIndexByKey(steps: ViewStep[] | null | undefined, sourceKey: string) {
  if (!Array.isArray(steps) || !sourceKey) return -1;
  let found = -1;
  for (let i = 0; i < steps.length; i++) if (stepKey(steps[i]) === sourceKey) {
    if (found >= 0) return -1;
    found = i;
  }
  return found;
}

export function previousStepInStage(steps: ViewStep[] | null | undefined, stepIdx: number) {
  if (!validStepIndex(steps, stepIdx) || stepIdx === 0) return -1;
  const stage = stepStageKey(steps[stepIdx]);
  for (let i = stepIdx - 1; i >= 0; i--) if (stepStageKey(steps[i]) === stage) return i;
  return -1;
}

export const resolveStepView = (steps: ViewStep[] | null | undefined, stepIdx: number, variantId: string | number, visited = new Set<number>()): CameraView | number[] | null =>
  resolveStepViewDetails(steps, stepIdx, variantId, visited)?.view ?? null;

export function resolveStepViewDetails(steps: ViewStep[] | null | undefined, stepIdx: number, variantId: string | number, visited = new Set<number>()): { view: CameraView | number[]; kind: 'explicit' | 'inherited' | 'link:identity' | 'link:mirror-yz'; sourceIdx: number } | null {
  if (!validStepIndex(steps, stepIdx) || visited.has(stepIdx)) return null;
  const step = steps[stepIdx];
  if (!step) return null;
  const link = normalizeOrientationLink(step.orientationLink);
  if (!link) {
    if (step.views?.[variantId] != null) return { view: step.views[variantId], kind: 'explicit', sourceIdx: stepIdx };
    const prev = previousStepInStage(steps, stepIdx);
    if (prev < 0) return null;
    const resolved = resolveStepViewDetails(steps, prev, variantId, new Set([...visited, stepIdx]));
    return resolved ? { view: resolved.view, kind: 'inherited', sourceIdx: resolved.kind === 'inherited' ? resolved.sourceIdx : prev } : null;
  }
  const status = orientationLinkStatus(steps, stepIdx);
  if (!status.ok || status.sourceIdx < 0) return null;
  const source = steps[status.sourceIdx]?.views?.[variantId] ?? null;
  const exact = link.transform === 'identity';
  const view = exact ? source : mirrorViewAcrossYZ(source);
  return view == null ? null : { view, kind: exact ? 'link:identity' : 'link:mirror-yz', sourceIdx: status.sourceIdx };
}

export const coverOwnsFocus = (step: ViewStep | null | undefined) => !!(coverOf(step) && Object.prototype.hasOwnProperty.call(coverOf(step), 'focus'));

export function resolveCoverView(steps: ViewStep[] | null | undefined, stepIdx: number, variantId: string | number): CameraView | number[] | null {
  if (!validStepIndex(steps, stepIdx)) return null;
  return coverOf(steps[stepIdx])?.views?.[String(variantId)] ?? resolveStepView(steps, stepIdx, variantId);
}

export function resolveCoverFocus(steps: ViewStep[] | null | undefined, stepIdx: number): string[] {
  if (!validStepIndex(steps, stepIdx)) return [];
  const cover = coverOf(steps[stepIdx]);
  return cover && Object.prototype.hasOwnProperty.call(cover, 'focus') ? cleanFocus(cover.focus) : resolveStepFocus(steps, stepIdx);
}

export function resolveStepFocus(steps: ViewStep[] | null | undefined, stepIdx: number, cover = false): string[] {
  if (cover) return resolveCoverFocus(steps, stepIdx);
  if (!validStepIndex(steps, stepIdx)) return [];
  const step = steps[stepIdx];
  if (!step) return [];
  if (Object.prototype.hasOwnProperty.call(step, 'focus')) return cleanFocus(step.focus);
  const prev = previousStepInStage(steps, stepIdx);
  return prev < 0 ? [] : resolveStepFocus(steps, prev);
}

export function stepLocalSets(sequence: ViewSequence | null | undefined, stepIdx: number) {
  const key = stepKey(Array.isArray(sequence?.steps) ? sequence.steps[stepIdx] : undefined);
  if (!key) return [];
  const matches = Object.values(sequence?.stageTimelines || {}).flatMap(s => (s?.segments || []).filter(seg => seg?.stepKey === key));
  const segment = matches.length === 1 ? at(matches, 0) : null;
  if (!segment) return [];
  const members = segmentSetMembers(segment as Parameters<typeof segmentSetMembers>[0], sequence as Parameters<typeof segmentSetMembers>[1]);
  const names = new Map<string, string>();
  (segment.sets || []).forEach(s => { if (s?.id && s.name) names.set(String(s.id), String(s.name)); });
  [...(segment.tracks || []), ...(segment.bridgeBefore?.tracks || [])].forEach(t => {
    if (t?.set && t.setName && !names.has(String(t.set))) names.set(String(t.set), String(t.setName));
  });
  return [...members].map(([id, setMembers]) => ({ id, name: names.get(id) || id, members: [...setMembers] }));
}

export function focusOrigin(steps: ViewStep[] | null | undefined, stepIdx: number, cover = false): { kind: 'own' | 'inherited' | 'none'; sourceIdx: number } {
  if (!validStepIndex(steps, stepIdx)) return { kind: 'none', sourceIdx: -1 };
  if (cover && coverOwnsFocus(steps[stepIdx])) return { kind: 'own', sourceIdx: stepIdx };
  for (let cursor = stepIdx; cursor >= 0; cursor = previousStepInStage(steps, cursor))
    if (steps[cursor] && Object.prototype.hasOwnProperty.call(steps[cursor], 'focus')) return { kind: cursor === stepIdx ? 'own' : 'inherited', sourceIdx: cursor };
  return { kind: 'none', sourceIdx: -1 };
}

type FocusObject = Pick<SmartObjectRecord, 'kind' | 'id' | 'descriptor'>;

interface FocusDescriptor {
  extends?: string;
  focusTwinOf?: string;
  buildCells?: Record<string, Record<string, string>>;
}

export function focusReplacements(source: FocusObject, active: readonly FocusObject[], table: Record<string, FocusDescriptor>): string[] {
  if (!source.descriptor || active.some(r => r.descriptor === source.descriptor && smartObjectTarget(r) !== smartObjectTarget(source))) return [];
  const matches = active.filter(r => r.kind === source.kind && r.descriptor !== source.descriptor && descriptorFields(table, r.descriptor)?.focusTwinOf === source.descriptor);
  const twin = matches[0];
  if (matches.length !== 1 || !twin) return [];
  const original = descriptorFields(table, source.descriptor)?.buildCells;
  const replacement = descriptorFields(table, twin.descriptor)?.buildCells;
  const excludes = (a: FocusDescriptor['buildCells'], b: FocusDescriptor['buildCells']) => Object.entries(a ?? {}).some(([axis, marks]) => {
    const required = Object.keys(marks).filter(code => marks[code] === 'need');
    return required.length > 0 && required.every(code => !cellSelected(b?.[axis], code));
  });
  return excludes(original, replacement) || excludes(replacement, original) ? [smartObjectTarget(twin)] : [];
}

export function resolvedFocusSet(sequence: ViewSequence | null | undefined, stepIdx: number, revision = 0, cover = false, descriptors?: unknown): ReadonlySet<string> {
  if (!sequence || typeof sequence !== 'object') return new Set();
  const steps = Array.isArray(sequence.steps) ? sequence.steps : [];
  const rev = Number.isFinite(Number(revision)) ? Number(revision) : 0;
  let cache = focusCache.get(sequence);
  if (!cache || cache.revision !== rev || cache.descriptors !== descriptors || cache.stepsLength !== steps.length) {
    cache = { revision: rev, descriptors, stepsLength: steps.length, byStep: new Map(), byCover: new Map() };
    focusCache.set(sequence, cache);
  }
  const bucket = cover ? cache.byCover : cache.byStep;
  const index = Number.isInteger(stepIdx) ? stepIdx : -1;
  const known = bucket.get(index);
  if (known) return known;
  const resolved = new Set<string>();
  for (const value of resolveStepFocus(steps, index, cover)) {
    if (!value.startsWith('set|')) {
      resolved.add(value);
      continue;
    }
    const setId = value.slice(4);
    const local = stepLocalSets(sequence, index).find(s => s.id === setId);
    if (local) {
      local.members.forEach(m => resolved.add(m));
      continue;
    }
    const seq = sequence as Parameters<typeof cartIndex>[0];
    if (cartIndex(seq).has(setId)) {
      const atoms = groupMemberIndex(sequence as Parameters<typeof groupMemberIndex>[0]);
      cartAtomsAt(seq, setId, stepKey(steps[index])).flatMap(a => atoms.get(a) || [a]).forEach(m => resolved.add(m));
    }
  }
  const table = (descriptors as { descriptors?: Record<string, FocusDescriptor> } | null)?.descriptors;
  const records = sequence.stageTimelines?.[stepStageKey(steps[index])]?.smartObjects;
  if (table && records?.length && resolved.size) {
    const origin = focusOrigin(steps, index, cover);
    const key = stepKey(steps[origin.sourceIdx]);
    const active = records.filter(r => Object.hasOwn(r.stepStates, key));
    const sources = records.filter(r => resolved.has(smartObjectTarget(r)));
    for (const source of sources) {
      for (const twin of focusReplacements(source, active, table)) resolved.add(twin);
    }
  }
  bucket.set(index, resolved);
  return resolved;
}

export function orientationLinkStatus(steps: ViewStep[] | null | undefined, stepIdx: number) {
  const raw = validStepIndex(steps, stepIdx) ? steps[stepIdx]?.orientationLink : null;
  if (raw == null) return { linked: false, ok: true, sourceIdx: -1, link: null };
  const link = normalizeOrientationLink(raw);
  if (!link) return { linked: true, ok: false, sourceIdx: -1, link: null, reason: 'Invalid orientation link' };
  const sourceIdx = stepIndexByKey(steps, link.stepKey);
  if (sourceIdx < 0 || !Array.isArray(steps)) return { linked: true, ok: false, sourceIdx: -1, link, reason: 'Orientation link source is missing or ambiguous' };
  const seen = new Set([stepIdx]);
  for (let cursor = sourceIdx; cursor >= 0;) {
    if (seen.has(cursor)) return { linked: true, ok: false, sourceIdx, link, reason: 'Orientation link is circular' };
    seen.add(cursor);
    const nested = normalizeOrientationLink(steps[cursor]?.orientationLink);
    if (!nested) break;
    cursor = stepIndexByKey(steps, nested.stepKey);
    if (cursor < 0) return { linked: true, ok: false, sourceIdx, link, reason: 'Orientation link chain has a missing step' };
  }
  if (!hasExplicitStepView(steps[sourceIdx]) || normalizeOrientationLink(steps[sourceIdx]?.orientationLink)) return { linked: true, ok: false, sourceIdx, link, reason: 'Orientation link source has no explicit camera' };
  return { linked: true, ok: true, sourceIdx, link };
}
