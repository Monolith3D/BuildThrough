import * as THREE from 'three';
import { at } from '../checked.js';
import { activeBuild } from '../sequence.js';
import type { SmartObjectDrivenRotation } from '../smart-objects.js';
import { SmartBeltSolver as solver, sampleBeltAtDistance, stepBeltTeeth, type BeltPath, type GroundTruthValidation, type LinePrimitive, type OmittedNodePath, type Primitive, type Vec2 } from './path_solver.js';
import { GT2_PROFILE, readXYBeltData, type XYBeltCarriers, type XYBeltData, type XYBeltNode, type XYBeltVariant } from './xy_belt_data.js';
import {
  CarrierReader, NO_CARRIERS, REFERENCE_BELT_WIDTH_MM, RoutedBeltInstance, baseMatrixOf, beltConfig, beltConfigValue, carrierKey,
  createInstalledBelt, createRibbonGeometry, placeBeltEndMarker, registerBeltModel, resolveToothedContacts, toothedContactTravel,
  updateGT2Teeth, updateRoutedRibbon, wrapApex, zNormalOf, type BeltDescriptor, type RibbonSample
} from './index.js';

type XYStateKind = 'start' | 'before' | 'after' | 'between' | 'midway' | 'return' | 'tension';
interface XYState {
  id: string;
  kind: XYStateKind;
  title: string;
  short: string;
  description: string;
  arcIndex?: number;
  offsetMm?: number;
  distanceMm?: number;
  fromArcIndex?: number;
  toArcIndex?: number;
}
interface XYBeltOptions { platform?: string; frontNp?: boolean; rearNp?: boolean }
interface RearExtrusionEnvelope {
  relativeToNode: string;
  minMm: Vec2;
  maxMm: Vec2;
  pointMm: Vec2
}
interface RearExtrusionContact extends RearExtrusionEnvelope {
  sourcePrimitiveIndex: number;
  incomingPrimitiveIndex: number;
  outgoingPrimitiveIndex: number
}
interface XYPath extends BeltPath<XYBeltNode> { rearExtrusionContact?: RearExtrusionContact }
interface ContactedPath { path: XYPath; contact: RearExtrusionContact | null; blocked?: boolean }
interface ArcStop {
  node: string | undefined;
  tangentStart: number;
  tangentEnd: number;
  before: number;
  after: number;
  runInMm: number;
  runOutMm: number
}
interface BuiltPath {
  path: XYPath;
  nodes: XYBeltNode[];
  tensionerNode: XYBeltNode | undefined;
  variantKey: string;
  omission?: OmittedNodePath<XYBeltNode>;
  insertionProgress?: number
}
interface XYSample {
  point: Vec2;
  distanceAlong: number;
  pathDistanceAlong: number | null;
  primitiveIndex: number;
  t: number;
  reserve: boolean
}
interface XYTarget {
  path: XYPath;
  nodes: XYBeltNode[];
  visibleDistance: number;
  activeNode: string | null | undefined;
  arcStop?: ArcStop | null;
  boundaryKind?: XYStateKind;
  tensionerVisible: boolean;
  tensionerOffsetMm: number | null | undefined;
  insertionProgress?: number;
  variantKey: string;
  samples?: XYSample[] | null;
  materialLengthMm?: number;
  coilLengthMm?: number;
  rearExtrusionContact?: RearExtrusionContact | null;
}
export interface XYPose extends XYTarget {
  samples: XYSample[];
  materialLengthMm: number;
  coilLengthMm: number;
  rearExtrusionContact: RearExtrusionContact | null
}
interface XYPointAt {
  point: Vec2;
  tangent: Vec2;
  normal: Vec2;
  distanceAlong: number
}
interface XYTooth extends XYPointAt { index: number; materialDistance: number }
type XYTransitionMode = 'path-sweep' | 'tensioner-insert' | 'tensioner-sweep' | 'snap';
type XYCarrierOffsets = ReadonlyMap<string, Vec2>;
type XYCarry = ReadonlyMap<string, Vec2>;

const SAMPLE_COUNT = 720;
const ARC_APPROACH_MM = 20;
const TOOTH_PITCH_MM = GT2_PROFILE.pitchMm;
const TOOTH_PHASE_MM = 1;
const COIL_INNER_RADIUS_MM = 6;
const COIL_PITCH_MM = 4;
const COIL_GROWTH = COIL_PITCH_MM / (Math.PI * 2);
const COIL_WINDING = -1;
const TENSIONER_INSERT_OFFSET_MM = 65;
const TENSIONER_INSERT_STATE_ID = 'tension_65';
const TENSIONER_INSERT_EPSILON_MM = 0.00001;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));
const coilPoint = (theta: number): Vec2 => {
  const r = COIL_INNER_RADIUS_MM + COIL_GROWTH * theta;
  return [r * Math.cos(theta), COIL_WINDING * r * Math.sin(theta)];
};
const RETIRED_STATE_IDS = new Map([['tension_75', TENSIONER_INSERT_STATE_ID]]);
const liveStateId = (stateId: string) => RETIRED_STATE_IDS.get(stateId) || stateId;

type StateSpec = readonly [string, XYStateKind, Partial<Pick<XYState, 'arcIndex' | 'offsetMm' | 'distanceMm' | 'fromArcIndex' | 'toArcIndex'>>, string, string, string];
const makeStates = (rows: readonly StateSpec[]): XYState[] => rows.map(([id, kind, extra, title, short, description]) => ({ id, kind, ...extra, title, short, description }));

const TAIL_STATES = makeStates([
  ['clamp_end', 'return', {}, 'Seat second belt end', 'Clamp end', 'Place the straight return into the second toolhead clamp. Both rear tensioners remain omitted.'],
  [TENSIONER_INSERT_STATE_ID, 'tension', { offsetMm: TENSIONER_INSERT_OFFSET_MM }, 'Insert rear tensioner', `${TENSIONER_INSERT_OFFSET_MM} mm`, `Introduce the missing rear arc with its center ${TENSIONER_INSERT_OFFSET_MM} mm inboard from the final static reference.`],
  ['tension_17_5', 'tension', { offsetMm: 17.5 }, 'Move to pre-tension', '17.5 mm', 'Move the tensioner in X to 17.5 mm from the final reference and regenerate both adjacent tangents.'],
  ['tension_final', 'tension', { offsetMm: 0 }, 'Final static reference', 'Final', 'Move the tensioner to the Builder static reference and consume the final coil reserve. This is the authoritative end geometry.']
]);
const STATES: XYState[] = [...makeStates([
  ['start', 'start', {}, 'Start at toolhead', 'Start', 'The leading belt end starts at the centered toolhead while the remaining fixed-length belt rests in a coil.'],
  ['joint_in', 'before', { arcIndex: 0 }, 'Stop before XY joint', 'Joint in', 'Stop 20 mm before the first joint-idler tangent.'],
  ['joint_out', 'after', { arcIndex: 0 }, 'Wrap XY joint', 'Joint out', 'Sweep along the joint idler and continue 20 mm onto its outgoing span.'],
  ['front1_in', 'before', { arcIndex: 1 }, 'Stop before first front pulley', 'Front 1 in', 'Stop 20 mm before the first front pulley tangent.'],
  ['front1_out', 'after', { arcIndex: 1 }, 'Wrap first front pulley', 'Front 1 out', 'Sweep around the first front pulley and continue to the midpoint of the short shared span.'],
  ['front2_in', 'before', { arcIndex: 2 }, 'Stop before second front pulley', 'Front 2 in', 'Resume from the shared-span midpoint before the second front pulley.'],
  ['front2_out', 'after', { arcIndex: 2 }, 'Wrap second front pulley', 'Front 2 out', 'Sweep the second front pulley and continue 20 mm onto the outgoing span.'],
  ['rear1_in', 'before', { arcIndex: 3 }, 'Stop before rear wheel', 'Rear 1 in', 'Stop 20 mm before the first installed rear wheel.'],
  ['rear1_out', 'after', { arcIndex: 3 }, 'Wrap rear wheel', 'Rear 1 out', 'Sweep the first rear bend and continue 20 mm. The tensioner remains absent.'],
  ['rear2_in', 'before', { arcIndex: 4 }, 'Stop before second rear wheel', 'Rear 2 in', 'Stop 20 mm before the second fixed rear wheel on the no-tensioner path.'],
  ['rear2_out', 'after', { arcIndex: 4 }, 'Wrap second rear wheel', 'Rear 2 out', 'Sweep the second fixed rear bend and continue 20 mm.'],
  ['left_in', 'before', { arcIndex: 5 }, 'Stop before left XY joint', 'Left in', 'Stop 20 mm before the final joint idler.'],
  ['left_out', 'after', { arcIndex: 5 }, 'Wrap left XY joint', 'Left out', 'Sweep the final joint idler and continue 20 mm onto the toolhead return.']
]), ...TAIL_STATES];
const REVIEW_STATES: XYState[] = [...makeStates([
  ['joint_in_50', 'before', { arcIndex: 0, distanceMm: 50 }, 'Approach XY joint', 'Joint in', 'Start with the leading end 50 mm before the first XY-joint idler tangent.'],
  ['joint_out', 'after', { arcIndex: 0, distanceMm: 20 }, 'Wrap XY joint', 'Joint out', 'Sweep the first XY-joint idler and continue 20 mm onto its outgoing span.'],
  ['front_pair_out', 'after', { arcIndex: 2, distanceMm: 20 }, 'Wrap front pulley pair', 'Front pair', 'Continue through both front pulley bends and stop 20 mm onto the rearward span.'],
  ['rear_in_75', 'before', { arcIndex: 3, distanceMm: 75 }, 'Approach first rear wheel', 'Rear in', 'Stop 75 mm before the first fixed rear wheel.'],
  ['rear_span_mid', 'between', { fromArcIndex: 3, toArcIndex: 4 }, 'Wrap into rear span', 'Rear middle', 'Sweep the first rear wheel and continue to the midpoint of the span between the rear wheels.'],
  ['left_approach_mid', 'midway', { fromArcIndex: 4, toArcIndex: 5, distanceMm: 20 }, 'Clear second rear wheel', 'Rear out', 'Sweep the second rear wheel and continue halfway toward the completed left-joint state.'],
  ['left_out', 'after', { arcIndex: 5, distanceMm: 20 }, 'Wrap left XY joint', 'Left joint', 'Continue through the final XY-joint idler and stop 20 mm onto the toolhead return.']
]), ...TAIL_STATES];

const STATE_INDEX = new Map(STATES.map((s, i) => [s.id, i]));
const REVIEW_STATE_INDEX = new Map(REVIEW_STATES.map((s, i) => [s.id, i]));
const stateIndexOf = (stateId: string) => {
  const i = STATE_INDEX.get(liveStateId(stateId));
  if (i === undefined) throw new Error(`Unknown XY belt state ${stateId}`);
  return i;
};
const reviewStateIndexOf = (stateId: string) => {
  if (stateId === 'start') return -1;
  const i = REVIEW_STATE_INDEX.get(liveStateId(stateId));
  if (i === undefined) throw new Error('Unknown compact XY belt review state ' + stateId);
  return i;
};

export const XY_BELT_STATE_IDS = STATES.map(s => s.id);
export const XY_BELT_REVIEW_STATE_IDS = REVIEW_STATES.map(s => s.id);

export function variantKeyFor(family: string, options: XYBeltOptions): string {
  const front = options.frontNp ? 'np' : 'ft', rear = options.rearNp ? 'np' : 'ft';
  if (family === '2wd') return rear === 'np' ? `${options.platform}_ft_np` : 'ft_ft';
  return front === 'ft' && rear === 'ft' ? 'ft_ft' : `${options.platform}_${front}_${rear}`;
}
export function xyBeltPointAt(samples: { point: Vec2; distanceAlong: number }[], distance: number, path?: BeltPath, reserveLengthMm = 0): XYPointAt {
  const clamped = clamp(distance, 0, at(samples, samples.length - 1).distanceAlong);
  if (path && clamped >= reserveLengthMm) return { ...solver.frameAtDistance(path, clamped - reserveLengthMm), distanceAlong: clamped };
  const { point, tangent, normal, distanceAlong } = sampleBeltAtDistance(samples, clamped);
  return { point, tangent, normal, distanceAlong };
}
export const xyBeltTeeth = (samples: { point: Vec2; distanceAlong: number }[], visibleLength?: number, path?: BeltPath, reserveLengthMm = 0): XYTooth[] =>
  stepBeltTeeth(samples, visibleLength, TOOTH_PHASE_MM, TOOTH_PITCH_MM, d => xyBeltPointAt(samples, d, path, reserveLengthMm));

function spiralArcLength(theta: number): number {
  const u0 = COIL_INNER_RADIUS_MM / COIL_GROWTH;
  const u = u0 + theta;
  const prim = (v: number) => v * Math.sqrt(v * v + 1) + Math.asinh(v);
  return COIL_GROWTH / 2 * (prim(u) - prim(u0));
}
function thetaForSpiralLength(lengthMm: number): number {
  if (lengthMm <= 0) return 0;
  let theta = Math.max(0, (Math.sqrt(COIL_INNER_RADIUS_MM * COIL_INNER_RADIUS_MM + 2 * COIL_GROWTH * lengthMm) - COIL_INNER_RADIUS_MM) / COIL_GROWTH);
  for (let i = 0; i < 7; i++) theta = Math.max(0, theta - (spiralArcLength(theta) - lengthMm) / Math.hypot(COIL_INNER_RADIUS_MM + COIL_GROWTH * theta, COIL_GROWTH));
  return theta;
}
function makeCoilSampler(path: BeltPath, reserveLengthMm: number): (materialDistance: number) => Vec2 {
  const thetaMax = thetaForSpiralLength(reserveLengthMm);
  const rMax = COIL_INNER_RADIUS_MM + COIL_GROWTH * thetaMax;
  const ex = COIL_GROWTH * Math.cos(thetaMax) - rMax * Math.sin(thetaMax);
  const ey = COIL_WINDING * (COIL_GROWTH * Math.sin(thetaMax) + rMax * Math.cos(thetaMax));
  const first = at(path.primitives, 0);
  const rot = Math.atan2(first.end[1] - first.start[1], first.end[0] - first.start[0]) - Math.atan2(ey, ex);
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);
  const rotate = (p: Vec2): Vec2 => [p[0] * cosR - p[1] * sinR, p[0] * sinR + p[1] * cosR];
  const exitPt = rotate(coilPoint(thetaMax));
  const tx = first.start[0] - exitPt[0];
  const ty = first.start[1] - exitPt[1];
  return d => {
    const r = rotate(coilPoint(thetaForSpiralLength(clamp(d, 0, reserveLengthMm))));
    return [r[0] + tx, r[1] + ty];
  };
}
function lineRectangleInteriorInterval(start: Vec2, end: Vec2, bounds: { minMm: Vec2; maxMm: Vec2 }): [number, number] | null {
  const eps = 1e-9;
  let enter = 0, exit = 1;
  for (let axis = 0; axis < 2; axis++) {
    const o = at(start, axis);
    const d = at(end, axis) - o;
    const lo = at(bounds.minMm, axis);
    const hi = at(bounds.maxMm, axis);
    if (Math.abs(d) < eps) {
      if (o <= lo || o >= hi) return null;
      continue;
    }
    const a = (lo - o) / d, b = (hi - o) / d;
    enter = Math.max(enter, Math.min(a, b));
    exit = Math.min(exit, Math.max(a, b));
    if (exit - enter <= eps) return null;
  }
  enter = Math.max(0, enter);
  exit = Math.min(1, exit);
  if (exit - enter <= eps) return null;
  const mid = (enter + exit) / 2;
  const mx = lerp(start[0], end[0], mid);
  const my = lerp(start[1], end[1], mid);
  return mx > bounds.minMm[0] && mx < bounds.maxMm[0] && my > bounds.minMm[1] && my < bounds.maxMm[1] ? [enter, exit] : null;
}
const linePrimitive = (start: Vec2, end: Vec2, fromNode: string, toNode: string): LinePrimitive =>
  ({ type: 'line', fromNode, toNode, start: [...start], end: [...end], length: solver.distance(start, end) });

function arcStops(path: BeltPath): ArcStop[] {
  const stops: ArcStop[] = [];
  let distanceAlong = 0;
  for (let i = 0; i < path.primitives.length; i++) {
    const p = at(path.primitives, i), tangentStart = distanceAlong;
    distanceAlong += p.length;
    if (p.type !== 'arc') continue;
    const prev = path.primitives[i - 1], next = path.primitives[i + 1];
    const runInMm = prev?.type === 'line' ? Math.min(ARC_APPROACH_MM, prev.length / 2) : 0;
    const runOutMm = next?.type === 'line' ? Math.min(ARC_APPROACH_MM, next.length / 2) : 0;
    stops.push({ node: p.node, tangentStart, tangentEnd: distanceAlong, before: tangentStart - runInMm, after: distanceAlong + runOutMm, runInMm, runOutMm });
  }
  return stops;
}

function materialSamples(target: XYTarget & { materialLengthMm: number }): XYSample[] {
  const { materialLengthMm, visibleDistance, path } = target;
  const reserve = Math.max(0, materialLengthMm - visibleDistance);
  const coil = reserve > 1e-8 ? makeCoilSampler(path, reserve) : null, samples: XYSample[] = [];
  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const distanceAlong = materialLengthMm * i / (SAMPLE_COUNT - 1);
    if (coil && distanceAlong < reserve) samples.push({ point: coil(distanceAlong), distanceAlong, pathDistanceAlong: null, primitiveIndex: -1, t: 0, reserve: true });
    else {
      const pathDistanceAlong = clamp(distanceAlong - reserve, 0, visibleDistance);
      const { point, primitiveIndex, t } = solver.pointAtDistance(path, pathDistanceAlong);
      samples.push({ point, primitiveIndex, t, pathDistanceAlong, distanceAlong, reserve: false });
    }
  }
  return samples;
}

export function createXYBeltModel(raw: unknown) {
  const data: XYBeltData = readXYBeltData(raw);
  const spec = Object.freeze({
    sampleCount: SAMPLE_COUNT, arcApproachMm: ARC_APPROACH_MM, toothPitchMm: TOOTH_PITCH_MM, toothPhaseMm: TOOTH_PHASE_MM,
    toothDepthMm: GT2_PROFILE.toothDepthMm, backingDepthMm: GT2_PROFILE.backingDepthMm, maxMaterialLengthMm: 1500,
    coilInnerRadiusMm: COIL_INNER_RADIUS_MM, coilPitchMm: COIL_PITCH_MM, coilWinding: COIL_WINDING,
    tensionerInsertOffsetMm: TENSIONER_INSERT_OFFSET_MM, tensionerInsertEpsilonMm: TENSIONER_INSERT_EPSILON_MM,
    thicknessMm: data.profile.thicknessMm, referenceWidthMm: data.profile.referenceWidthMm,
    supportedWidthsMm: data.profile.supportedWidthsMm.slice(), planeCentersZMm: data.pairedBeltTransform.planeCentersZMm.slice(),
    pairedRotationDeg: data.pairedBeltTransform.rotationDeg
  });
  const CARRIERS: XYBeltCarriers = data.carriers ?? { occurrences: {}, follows: {} };
  const variantValidationCache = new Map<string, GroundTruthValidation<XYBeltNode>>();
  const pathCache = new Map<string, BuiltPath>();

  function carryFor(carriers: XYCarrierOffsets | undefined): XYCarry | undefined {
    if (!carriers?.size) return undefined;
    const carry = new Map<string, Vec2>();
    for (const [node, follow] of Object.entries(CARRIERS.follows)) {
      const offset = carriers.get(follow.carrier);
      if (!offset) continue;
      if (!offset.every(Number.isFinite)) throw new Error(`Carrier ${follow.carrier} has no finite displacement`);
      const dx = follow.axes.includes('x') ? offset[0] : 0, dy = follow.axes.includes('y') ? offset[1] : 0;
      if (dx !== 0 || dy !== 0) carry.set(node, [dx, dy]);
    }
    return carry.size ? carry : undefined;
  }
  const groundTruthFor = (family: string, variantKey: string): XYBeltVariant => {
    const gt = data.families[family]?.variants[variantKey];
    if (!gt) throw new Error(`Missing ${family} Fusion variant ${variantKey}`);
    return gt;
  };
  function validationFor(family: string, variantKey: string): GroundTruthValidation<XYBeltNode> {
    const cacheKey = `${family}:${variantKey}`;
    let v = variantValidationCache.get(cacheKey);
    if (!v) {
      v = solver.validateAgainstGroundTruth(groundTruthFor(family, variantKey));
      if (v.maxDeviationMm > 0.001 || v.continuityMaxMm > 1e-8) throw new Error(`${cacheKey} does not reproduce the Fusion centerline`);
      variantValidationCache.set(cacheKey, v);
    }
    return v;
  }
  const validateAllVariants = (): boolean => {
    for (const [family, fam] of Object.entries(data.families)) for (const variantKey of Object.keys(fam.variants)) validationFor(family, variantKey);
    return true;
  };
  function rearExtrusionContactEnvelopeFor(family: string, variantKey: string): RearExtrusionEnvelope | null {
    const row = data.rearExtrusionContact;
    if (!row) return null;
    const relativeToNode = row.relativeToNodeByFamily[family] as string;
    const ref = groundTruthFor(family, variantKey).nodes.find(n => n.id === relativeToNode);
    if (!ref) throw new Error('Rear extrusion reference node is missing from ' + family + ':' + variantKey);
    const minMm: Vec2 = [row.minXmm, ref.center_mm[1] + row.minYOffsetMm];
    const maxMm: Vec2 = [row.maxXmm, ref.center_mm[1] + row.maxYOffsetMm];
    const [cx, cy] = row.cornerByFamily[family] as [string, string];
    return { relativeToNode, minMm, maxMm, pointMm: [cx === 'maxX' ? maxMm[0] : minMm[0], cy === 'maxY' ? maxMm[1] : minMm[1]] };
  }
  function pathWithRearExtrusionContact(family: string, variantKey: string, path: XYPath): ContactedPath {
    const env = rearExtrusionContactEnvelopeFor(family, variantKey);
    if (!env) return { path, contact: null };
    const hits = path.primitives.flatMap((p, i) => p.type === 'line' && lineRectangleInteriorInterval(p.start, p.end, env) ? [i] : []);
    if (hits.length > 1) return { path, contact: null, blocked: true };
    if (!hits.length) return { path, contact: null };
    const hitIndex = at(hits, 0), primitives: Primitive[] = [];
    let contact: RearExtrusionContact | null = null;
    path.primitives.forEach((p, idx) => {
      if (idx !== hitIndex || p.type !== 'line') {
        primitives.push({ ...p });
        return;
      }
      const incomingPrimitiveIndex = primitives.length;
      primitives.push(linePrimitive(p.start, env.pointMm, p.fromNode, 'rear_extrusion_contact'));
      const outgoingPrimitiveIndex = primitives.length;
      primitives.push(linePrimitive(env.pointMm, p.end, 'rear_extrusion_contact', p.toNode));
      contact = { relativeToNode: env.relativeToNode, pointMm: [...env.pointMm], minMm: [...env.minMm], maxMm: [...env.maxMm], sourcePrimitiveIndex: idx, incomingPrimitiveIndex, outgoingPrimitiveIndex };
    });
    const totalLength = primitives.reduce((sum, p) => sum + p.length, 0);
    return { path: { ...path, primitives, totalLength, rearExtrusionContact: contact as unknown as RearExtrusionContact }, contact };
  }
  function cloneVariantNodes(family: string, variantKey: string, tensionOffsetMm = 0, carry?: XYCarry): XYBeltNode[] {
    return groundTruthFor(family, variantKey).nodes.map(node => {
      const copy: XYBeltNode = { ...node, center_mm: [...node.center_mm] };
      if (copy.tensioner && tensionOffsetMm > 0) copy.center_mm[0] -= Math.sign(copy.center_mm[0]) * tensionOffsetMm;
      const shift = carry?.get(copy.id);
      if (shift) copy.center_mm = [copy.center_mm[0] + shift[0], copy.center_mm[1] + shift[1]];
      return copy;
    });
  }
  function buildVariantPath(family: string, variantKey: string, tensionOffsetMm: number, omitTensioner: boolean, carry?: XYCarry): BuiltPath {
    const validation = validationFor(family, variantKey);
    const nodes = cloneVariantNodes(family, variantKey, tensionOffsetMm, carry);
    const tensionerNode = nodes.find(n => n.tensioner);
    if (omitTensioner) {
      const omitted = solver.buildPathWithoutNode(nodes, validation.topology, (tensionerNode as XYBeltNode).id);
      return { path: omitted.path, nodes: omitted.nodes, tensionerNode, omission: omitted, variantKey };
    }
    return { path: solver.buildPath(nodes, validation.topology), nodes, tensionerNode, variantKey };
  }
  const solveTensionPath = (family: string, variantKey: string, tensionOffsetMm: number, carry?: XYCarry): BuiltPath => buildVariantPath(family, variantKey, tensionOffsetMm, false, carry);
  function solveTensionerInsertionPath(family: string, variantKey: string, requestedProgress: number, carry?: XYCarry): BuiltPath & { tensionerNode: XYBeltNode; insertionProgress: number } {
    const progress = clamp(requestedProgress, 0, 1);
    const validation = validationFor(family, variantKey);
    const nodes = cloneVariantNodes(family, variantKey, TENSIONER_INSERT_OFFSET_MM, carry);
    const ti = nodes.findIndex(n => n.tensioner);
    const tn = at(nodes, ti);
    const omitted = solver.buildPathWithoutNode(nodes, validation.topology, tn.id);
    const prevId = at(nodes, ti - 1).id, nextId = at(nodes, ti + 1).id;
    const direct = omitted.path.primitives.find((p): p is LinePrimitive => p.type === 'line' && p.fromNode === prevId && p.toNode === nextId);
    if (!direct) throw new Error(`Missing direct tensioner insertion span for ${family}`);
    const dx = direct.end[0] - direct.start[0];
    const dy = direct.end[1] - direct.start[1];
    const fc: Vec2 = [...tn.center_mm];
    const proj = clamp(((fc[0] - direct.start[0]) * dx + (fc[1] - direct.start[1]) * dy) / (dx * dx + dy * dy), 0, 1);
    tn.center_mm = [lerp(direct.start[0] + dx * proj, fc[0], progress), lerp(direct.start[1] + dy * proj, fc[1], progress)];
    tn.radius_mm = Math.max(TENSIONER_INSERT_EPSILON_MM, tn.radius_mm * progress);
    return { path: solver.buildPath(nodes, validation.topology), nodes, tensionerNode: tn, variantKey, insertionProgress: progress };
  }
  function cachedPath(family: string, variantKey: string, tensionOffsetMm: number, omitTensioner: boolean, carry?: XYCarry): BuiltPath {
    const key = [family, variantKey, tensionOffsetMm, omitTensioner ? 1 : 0].join(':');
    const hit = carry ? undefined : pathCache.get(key);
    if (hit) return hit;
    const value = buildVariantPath(family, variantKey, tensionOffsetMm, omitTensioner, carry);
    if (!carry) pathCache.set(key, value);
    return value;
  }
  function materializeTarget(family: string, variantKey: string, target: XYTarget): XYPose {
    target.materialLengthMm ??= cachedPath(family, variantKey, 0, false).path.totalLength;
    target.coilLengthMm = Math.max(0, target.materialLengthMm - target.visibleDistance);
    const c = target.path.rearExtrusionContact;
    target.rearExtrusionContact = c ? { ...c, pointMm: [...c.pointMm], minMm: [...c.minMm], maxMm: [...c.maxMm] } : null;
    target.samples = materialSamples(target as XYTarget & { materialLengthMm: number });
    return target as XYPose;
  }

  function resolveStateTarget(family: string, variantKey: string, state: XYState, review: boolean, carry?: XYCarry): XYPose {
    if (state.kind === 'tension') {
      const built = cachedPath(family, variantKey, state.offsetMm as number, false, carry);
      return materializeTarget(family, variantKey, { path: built.path, nodes: built.nodes, visibleDistance: built.path.totalLength, activeNode: (built.tensionerNode as XYBeltNode).id, tensionerVisible: true, tensionerOffsetMm: state.offsetMm, variantKey: built.variantKey });
    }
    const omitted = cachedPath(family, variantKey, 0, true, carry);
    const path = review ? pathWithRearExtrusionContact(family, variantKey, omitted.path).path : omitted.path;
    const stops = arcStops(path);
    const stop = (index: number | undefined) => at(stops, index as number);
    let visibleDistance = 24;
    let activeNode: string | null | undefined = null;
    let arcStop: ArcStop | null = null;
    if (state.kind === 'before' || state.kind === 'after') {
      const s = stop(state.arcIndex), isBefore = state.kind === 'before';
      visibleDistance = review ? (isBefore ? s.tangentStart - (state.distanceMm as number) : s.tangentEnd + (state.distanceMm as number)) : (isBefore ? s.before : s.after);
      activeNode = s.node;
      arcStop = review ? (isBefore ? { ...s, before: visibleDistance, runInMm: state.distanceMm as number } : { ...s, after: visibleDistance, runOutMm: state.distanceMm as number }) : s;
    } else if (state.kind === 'between' || state.kind === 'midway') {
      const a = stop(state.fromArcIndex), b = stop(state.toArcIndex);
      visibleDistance = state.kind === 'between' ? (a.tangentEnd + b.tangentStart) / 2 : (a.tangentEnd + b.tangentEnd) / 2 + (state.distanceMm as number);
      activeNode = a.node;
    } else if (state.kind === 'return') visibleDistance = path.totalLength;
    else if (state.kind !== 'start') throw new Error('Unsupported compact XY belt review state kind ' + String(state.kind));
    if (!review || state.kind !== 'start') visibleDistance = clamp(visibleDistance, 8, path.totalLength);
    return materializeTarget(family, variantKey, { path, nodes: omitted.nodes, visibleDistance, activeNode, arcStop, boundaryKind: state.kind, tensionerVisible: false, tensionerOffsetMm: null, variantKey: omitted.variantKey });
  }
  const targetFor = (family: string, variantKey: string, stateId: string, carry?: XYCarry): XYPose => resolveStateTarget(family, variantKey, at(STATES, stateIndexOf(stateId)), false, carry);
  const reviewTargetFor = (family: string, variantKey: string, stateId: string, carry?: XYCarry): XYPose => resolveStateTarget(family, variantKey, stateId === 'start' ? at(STATES, 0) : at(REVIEW_STATES, reviewStateIndexOf(stateId)), true, carry);

  function transitionMode(fromIndex: number, toIndex: number, indexOf: (id: string) => number, states: readonly XYState[], minThread: number): XYTransitionMode {
    const clampIdx = indexOf('clamp_end');
    const insertIdx = indexOf(TENSIONER_INSERT_STATE_ID);
    if (fromIndex >= minThread && fromIndex <= clampIdx && toIndex >= minThread && toIndex <= clampIdx) return 'path-sweep';
    if ((fromIndex === clampIdx && toIndex === insertIdx) || (fromIndex === insertIdx && toIndex === clampIdx)) return 'tensioner-insert';
    return states[fromIndex]?.kind === 'tension' && states[toIndex]?.kind === 'tension' ? 'tensioner-sweep' : 'snap';
  }
  const transitionModeFor = (a: number, b: number): XYTransitionMode => transitionMode(a, b, stateIndexOf, STATES, 0);
  const reviewTransitionModeFor = (a: number, b: number): XYTransitionMode => transitionMode(a, b, reviewStateIndexOf, REVIEW_STATES, -1);

  function resolveTransitionPose(
    family: string, variantKey: string, fromStateId: string, toStateId: string, progress: number, carriers: XYCarrierOffsets | undefined,
    options: { indexOf: (id: string) => number; targetOf: (f: string, v: string, s: string, c?: XYCarry) => XYPose; modeOf: (a: number, b: number) => XYTransitionMode; withContact: boolean }
  ): XYPose {
    const carry = carryFor(carriers);
    const fromIndex = options.indexOf(fromStateId);
    const toIndex = options.indexOf(toStateId);
    const t = clamp(progress, 0, 1);
    if (fromIndex === toIndex || t >= 1) return options.targetOf(family, variantKey, toStateId, carry);
    if (t <= 0) return options.targetOf(family, variantKey, fromStateId, carry);
    const mode = options.modeOf(fromIndex, toIndex);
    const target = options.targetOf(family, variantKey, toStateId, carry);
    if (mode === 'path-sweep') {
      const from = options.targetOf(family, variantKey, fromStateId, carry);
      return materializeTarget(family, variantKey, { ...target, visibleDistance: lerp(from.visibleDistance, target.visibleDistance, t), samples: null });
    }
    if (mode === 'tensioner-sweep') {
      const from = options.targetOf(family, variantKey, fromStateId, carry);
      const tensionerOffsetMm = lerp(from.tensionerOffsetMm as number, target.tensionerOffsetMm as number, t);
      const built = solveTensionPath(family, variantKey, tensionerOffsetMm, carry);
      const path = options.withContact ? pathWithRearExtrusionContact(family, variantKey, built.path).path : built.path;
      return materializeTarget(family, variantKey, { ...target, path, nodes: built.nodes, visibleDistance: path.totalLength, activeNode: (built.tensionerNode as XYBeltNode).id, tensionerOffsetMm, variantKey: built.variantKey, samples: null });
    }
    if (mode === 'tensioner-insert') {
      const insertionProgress = toIndex > fromIndex ? t : 1 - t;
      const built = solveTensionerInsertionPath(family, variantKey, insertionProgress, carry);
      let path = built.path;
      if (options.withContact) {
        const contacted = pathWithRearExtrusionContact(family, variantKey, built.path);
        if (contacted.blocked) return { ...options.targetOf(family, variantKey, 'clamp_end', carry), insertionProgress, tensionerVisible: false };
        path = contacted.path;
      }
      return materializeTarget(family, variantKey, { ...target, path, nodes: built.nodes, visibleDistance: path.totalLength, activeNode: built.tensionerNode.id, tensionerVisible: insertionProgress > 0.000001, tensionerOffsetMm: TENSIONER_INSERT_OFFSET_MM, insertionProgress, variantKey: built.variantKey, samples: null });
    }
    return target;
  }
  const poseFor = (f: string, v: string, a: string, b: string, p: number, c?: XYCarrierOffsets): XYPose => resolveTransitionPose(f, v, a, b, p, c, { indexOf: stateIndexOf, targetOf: targetFor, modeOf: transitionModeFor, withContact: false });
  const reviewPoseFor = (f: string, v: string, a: string, b: string, p: number, c?: XYCarrierOffsets): XYPose => resolveTransitionPose(f, v, a, b, p, c, { indexOf: reviewStateIndexOf, targetOf: reviewTargetFor, modeOf: reviewTransitionModeFor, withContact: true });

  return {
    spec, states: STATES, stateIds: XY_BELT_STATE_IDS, stateIndexOf, reviewStates: REVIEW_STATES, reviewStateIds: XY_BELT_REVIEW_STATE_IDS, reviewStateIndexOf,
    variantKeyFor, rearExtrusionContactEnvelopeFor, pathWithRearExtrusionContact, validateAllVariants, validationFor, groundTruthFor, cloneVariantNodes,
    cachedPath, arcStops, solveTensionPath, solveTensionerInsertionPath, materializeTarget, materialSamples, targetFor, pointAt: xyBeltPointAt, teeth: xyBeltTeeth,
    transitionModeFor, poseFor, reviewTargetFor, reviewTransitionModeFor, reviewPoseFor, carriers: CARRIERS, toothPitchMm: TOOTH_PITCH_MM
  };
}

export type XYBeltModelApi = ReturnType<typeof createXYBeltModel>;
const modelsByPath = new Map<string, XYBeltModelApi>();
export function registerXYBeltData(key: string, raw: unknown): XYBeltModelApi {
  const m = createXYBeltModel(raw);
  if (key) modelsByPath.set(key, m);
  return m;
}
export const xyBeltModelFor = (key: string | undefined): XYBeltModelApi | null => key ? modelsByPath.get(key) ?? null : null;

export interface XYBeltSelection { family: string; variantKey: string; widthMm: number }

export function beltPlaneShiftMm(base: THREE.Matrix4, placement: THREE.Matrix4, referenceWidthMm: number, widthMm: number, planeCentreMm: number): number {
  const slack = (referenceWidthMm - widthMm) / 2;
  if (!Number.isFinite(slack) || Math.abs(slack) < 1e-9) return 0;
  const baseNormal = zNormalOf(base);
  const centre = new THREE.Vector3().setFromMatrixPosition(base).dot(baseNormal);
  if (Math.abs(Math.abs(centre) - Math.abs(planeCentreMm)) > 0.01) throw new Error('XY belt plane sits ' + centre.toFixed(3) + ' mm from the stack middle, not the measured ' + Math.abs(planeCentreMm) + ' mm');
  return -Math.sign(centre) * Math.sign(zNormalOf(placement).dot(baseNormal)) * slack;
}

export function xyBeltSelectionFromConfig(descriptor: BeltDescriptor, config: Record<string, string>): XYBeltSelection {
  const spec = descriptor.selection;
  if (!spec) throw new Error('An XY belt descriptor requires selection');
  const family = beltConfigValue(spec.family, config);
  const platform = beltConfigValue(spec.platform, config);
  const widthMm = beltConfigValue(spec.widthMm, config);
  return { family, variantKey: variantKeyFor(family, { platform, frontNp: beltConfigValue(spec.frontNp, config), rearNp: beltConfigValue(spec.rearNp, config) }), widthMm };
}

function renderAnimatedXYBelt(ribbon: THREE.BufferGeometry, teeth: THREE.InstancedMesh, pose: XYPose, widthMm: number, centreZ: number) {
  const { samples, path, coilLengthMm, materialLengthMm } = pose, rendered: RibbonSample[] = [at(samples, 0)];
  for (let i = 1; i < samples.length; i++) {
    const a = at(samples, i - 1), b = at(samples, i);
    if (!a.reserve && (path.primitives[a.primitiveIndex]?.type === 'arc' || path.primitives[b.primitiveIndex]?.type === 'arc')) {
      const d = (a.distanceAlong + b.distanceAlong) / 2;
      rendered.push({ point: solver.pointAtDistance(path, d - coilLengthMm).point, distanceAlong: d });
    }
    rendered.push(b);
  }
  updateRoutedRibbon(ribbon, rendered, widthMm, centreZ, path, coilLengthMm);
  updateGT2Teeth(teeth, xyBeltTeeth(samples, materialLengthMm, path, coilLengthMm), rendered, widthMm, centreZ, 'XY GT2 tooth count exceeded the fixed instance capacity', path, coilLengthMm);
}

export function createInstalledXYBelt(path: BeltPath, widthMm: number, toothMaterialId?: string): THREE.Mesh {
  const samples = solver.samplePathPrefix(path, path.totalLength, 0.5);
  const { ribbon, geometry, teeth } = createInstalledBelt({ stationCount: samples.length, toothCount: Math.ceil(path.totalLength / GT2_PROFILE.pitchMm) + 1, toothDepth: GT2_PROFILE.toothDepthMm, toothWidth: REFERENCE_BELT_WIDTH_MM, withUv: true, toothMaterialId });
  updateRoutedRibbon(geometry, samples, widthMm, 0, path);
  updateGT2Teeth(teeth, xyBeltTeeth(samples, path.totalLength, path), samples, widthMm, 0, 'XY GT2 tooth count exceeded the fixed instance capacity', path);
  return ribbon;
}

class XYBeltInstance extends RoutedBeltInstance {
  private readonly descriptor: BeltDescriptor; private readonly api: XYBeltModelApi; private readonly capacity: number; private readonly toothCapacity: number;
  private selectionBuild: unknown = Symbol('unresolved'); private selection: XYBeltSelection | null = null; private planeShiftMm = 0;
  private baseMatrix: THREE.Matrix4; private currentTarget: XYPose | null = null; private contacts: Map<string, string> | null = null;
  constructor(descriptor: BeltDescriptor, vi: number, parent: THREE.Object3D) {
    const api = xyBeltModelFor(descriptor.paths);
    if (!api) throw new Error('XY belt paths are not loaded for ' + (descriptor.paths || 'descriptor'));
    const capacity = 2 * (Number(api.spec.sampleCount) || 720) - 1;
    const toothCapacity = Math.ceil(Number(api.spec.maxMaterialLengthMm || 1500) / (Number(api.spec.toothPitchMm) || 2)) + 8;
    super(descriptor, vi, parent, Object.keys(api.carriers.occurrences).length ? new CarrierReader(api.carriers.occurrences, vi) : null, { capacity, toothCapacity, toothDepth: Number(api.spec.toothDepthMm), toothWidth: Number(api.spec.referenceWidthMm) || 9 });
    this.descriptor = descriptor;
    this.api = api;
    this.capacity = capacity;
    this.toothCapacity = toothCapacity;
    this.baseMatrix = baseMatrixOf(descriptor);
    this.resolveSelection();
  }
  private resolveSelection() {
    this.selectionBuild = activeBuild();
    this.selection = xyBeltSelectionFromConfig(this.descriptor, beltConfig(this.descriptor));
    const placement = this.baseMatrix.clone();
    if (this.selection.family === 'awd') placement.multiply(new THREE.Matrix4().makeRotationY(Math.PI));
    this.setPlacement(placement);
    const planeCentres = this.api.spec.planeCentersZMm;
    this.planeShiftMm = beltPlaneShiftMm(this.baseMatrix, placement, Number(this.api.spec.referenceWidthMm) || 9, this.selection.widthMm, Array.isArray(planeCentres) ? Math.max(...planeCentres.map(v => Math.abs(Number(v)))) : 6.5);
    this.lastKey = '';
    this.contacts = null;
    this.drivenRows.length = 0;
  }
  private resolveContacts(path: BeltPath) {
    return resolveToothedContacts(path, this.placementMatrix, this.spinAxis, this.vi, this.descriptor.pulleyComponents);
  }
  drivenRotations(): readonly SmartObjectDrivenRotation[] {
    const target = this.currentTarget;
    if (this.failed || !target) {
      this.drivenRows.length = 0;
      return this.drivenRows;
    }
    return this.runDriven('[builder] XY belt driver could not resolve its pulley contacts', () => {
      const contacts = (this.contacts ??= this.resolveContacts(target.path));
      if (!contacts.size) return;
      for (const { node, travel, sweep } of toothedContactTravel(target.path, target.visibleDistance)) {
        const key = contacts.get(node);
        if (key) this.pushDriven(key, travel, sweep);
      }
    });
  }
  stateOrder() { return this.api.reviewStateIds; }
  followsCarriers() { return !!this.carriers; }
  apply(startState: string, endState: string, progress: number) {
    this.runApply('[builder] XY belt driver failed; hiding the procedural belt', () => {
      if (activeBuild() !== this.selectionBuild) this.resolveSelection();
      const selection = this.selection;
      if (!selection) return;
      const carriers = this.carriers ? this.carriers.read(this.rig.root, this.rig.ribbon) : NO_CARRIERS;
      const key = [selection.family, selection.variantKey, selection.widthMm, startState, endState, progress.toFixed(5)].join(':') + carrierKey(carriers);
      if (key === this.lastKey) {
        if (this.currentTarget) this.updateEndMarkers(this.currentTarget);
        return;
      }
      this.lastKey = key;
      if (carriers.size && !this.contacts) this.contacts = this.resolveContacts(this.api.reviewPoseFor(selection.family, selection.variantKey, startState, endState, progress).path);
      const target = this.api.reviewPoseFor(selection.family, selection.variantKey, startState, endState, progress, carriers.size ? carriers : undefined);
      this.currentTarget = target;
      renderAnimatedXYBelt(this.rig.ribbon.geometry, this.rig.teethMesh, target, selection.widthMm, this.planeShiftMm);
      this.updateEndMarkers(target);
    });
  }
  private updateEndMarkers(target: XYPose) {
    const s = target.samples;
    let front: [number, number] | null = null;
    for (let i = s.length - 1; i >= 0; i--) {
      const row = at(s, i);
      if (!row.reserve && row.pathDistanceAlong != null) {
        front = row.point;
        break;
      }
    }
    placeBeltEndMarker(this.rig.endMarkers.start, s.length ? at(s, 0).point : null, this.planeShiftMm);
    placeBeltEndMarker(this.rig.endMarkers.front, front, this.planeShiftMm);
    placeBeltEndMarker(this.rig.endMarkers.node, target.activeNode ? wrapApex(target.path, target.activeNode) : null, this.planeShiftMm);
  }
  previewObject() {
    if (this.failed) return null;
    if (activeBuild() !== this.selectionBuild) this.resolveSelection();
    const selection = this.selection;
    if (!selection) return null;
    const pose = this.api.poseFor(selection.family, selection.variantKey, 'start', 'start', 0);
    const geometry = createRibbonGeometry(this.capacity, true, false);
    const body = (this.rig.ribbon.material as THREE.Material).clone();
    const tooth = (this.rig.teethMesh.material as THREE.Material).clone();
    const ribbon = new THREE.Mesh(geometry, body);
    const clonedToothGeometry = this.rig.teethMesh.geometry.clone();
    const teeth = new THREE.InstancedMesh(clonedToothGeometry, tooth, this.toothCapacity);
    teeth.count = 0;
    renderAnimatedXYBelt(geometry, teeth, pose, selection.widthMm, 0);
    ribbon.add(teeth);
    return { object: ribbon, geometries: [geometry, clonedToothGeometry], materials: [body, tooth] };
  }
}

registerBeltModel('xy-belt', {
  create: (descriptor, vi, parent) => new XYBeltInstance(descriptor, vi, parent),
  async loadData(descriptors, root, readJson) {
    const paths = [...new Set(Object.values(descriptors).map(d => typeof d?.paths === 'string' ? d.paths.trim() : '').filter(Boolean))];
    await Promise.all(paths.map(async rel => {
      const url = rel.includes('/') ? rel : root + rel;
      const loaded = await readJson(url);
      registerXYBeltData(rel, loaded);
      if (url !== rel) registerXYBeltData(url, loaded);
    }));
  },
});
