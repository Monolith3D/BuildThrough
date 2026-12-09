import { at } from '../checked.js';
import { SmartBeltSolver as solver } from './path_solver.js';
import type { BeltPath, GroundTruthValidation, LinePrimitive, OmittedNodePath, Primitive, Vec2 } from './path_solver.js';
import { GT2_PROFILE, readXYBeltData } from './xy_belt_data.js';
import type { XYBeltCarriers, XYBeltData, XYBeltNode, XYBeltVariant } from './xy_belt_data.js';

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

interface XYBeltOptions {
  platform?: string;
  frontNp?: boolean;
  rearNp?: boolean;
}

interface RearExtrusionEnvelope {
  relativeToNode: string;
  minMm: Vec2;
  maxMm: Vec2;
  pointMm: Vec2;
}

interface RearExtrusionContact extends RearExtrusionEnvelope {
  sourcePrimitiveIndex: number;
  incomingPrimitiveIndex: number;
  outgoingPrimitiveIndex: number;
}

interface XYPath extends BeltPath<XYBeltNode> {
  rearExtrusionContact?: RearExtrusionContact;
}

interface ContactedPath {
  path: XYPath;
  contact: RearExtrusionContact | null;
  blocked?: boolean;
}

interface ArcStop {
  node: string | undefined;
  tangentStart: number;
  tangentEnd: number;
  before: number;
  after: number;
  runInMm: number;
  runOutMm: number;
}

interface BuiltPath {
  path: XYPath;
  nodes: XYBeltNode[];
  tensionerNode: XYBeltNode | undefined;
  variantKey: string;
  omission?: OmittedNodePath<XYBeltNode>;
  insertionProgress?: number;
}

interface XYSample {
  point: Vec2;
  distanceAlong: number;
  pathDistanceAlong: number | null;
  primitiveIndex: number;
  t: number;
  reserve: boolean;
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
  rearExtrusionContact: RearExtrusionContact | null;
}

interface XYPointAt {
  point: Vec2;
  tangent: Vec2;
  normal: Vec2;
  distanceAlong: number;
}

interface XYTooth extends XYPointAt {
  index: number;
  materialDistance: number;
}

type XYTransitionMode = 'path-sweep' | 'tensioner-insert' | 'tensioner-sweep' | 'snap';

const SAMPLE_COUNT = 720;
const ARC_APPROACH_MM = 20;
const TOOTH_PITCH_MM = GT2_PROFILE.pitchMm;
const TOOTH_PHASE_MM = 1;
const COIL_INNER_RADIUS_MM = 6;
const COIL_PITCH_MM = 4;
const COIL_WINDING = -1;
const TENSIONER_INSERT_OFFSET_MM = 65;
const TENSIONER_INSERT_STATE_ID = 'tension_65';
const TENSIONER_INSERT_EPSILON_MM = 0.00001;

type XYCarrierOffsets = ReadonlyMap<string, Vec2>;
type XYCarry = ReadonlyMap<string, Vec2>;

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const clamp = (n: number, a: number, b: number): number => Math.min(b, Math.max(a, n));

const tensionerInsertState = (): XYState => ({
  id: TENSIONER_INSERT_STATE_ID,
  kind: 'tension',
  offsetMm: TENSIONER_INSERT_OFFSET_MM,
  title: 'Insert rear tensioner',
  short: `${TENSIONER_INSERT_OFFSET_MM} mm`,
  description: `Introduce the missing rear arc with its center ${TENSIONER_INSERT_OFFSET_MM} mm inboard from the final static reference.`
});

const RETIRED_STATE_IDS = new Map([['tension_75', TENSIONER_INSERT_STATE_ID]]);
const liveStateId = (stateId: string): string => RETIRED_STATE_IDS.get(stateId) || stateId;

const STATES: XYState[] = [
  {id: 'start', kind: 'start', title: 'Start at toolhead', short: 'Start', description: 'The leading belt end starts at the centered toolhead while the remaining fixed-length belt rests in a coil.'},
  {id: 'joint_in', kind: 'before', arcIndex: 0, title: 'Stop before XY joint', short: 'Joint in', description: 'Stop 20 mm before the first joint-idler tangent.'},
  {id: 'joint_out', kind: 'after', arcIndex: 0, title: 'Wrap XY joint', short: 'Joint out', description: 'Sweep along the joint idler and continue 20 mm onto its outgoing span.'},
  {id: 'front1_in', kind: 'before', arcIndex: 1, title: 'Stop before first front pulley', short: 'Front 1 in', description: 'Stop 20 mm before the first front pulley tangent.'},
  {id: 'front1_out', kind: 'after', arcIndex: 1, title: 'Wrap first front pulley', short: 'Front 1 out', description: 'Sweep around the first front pulley and continue to the midpoint of the short shared span.'},
  {id: 'front2_in', kind: 'before', arcIndex: 2, title: 'Stop before second front pulley', short: 'Front 2 in', description: 'Resume from the shared-span midpoint before the second front pulley.'},
  {id: 'front2_out', kind: 'after', arcIndex: 2, title: 'Wrap second front pulley', short: 'Front 2 out', description: 'Sweep the second front pulley and continue 20 mm onto the outgoing span.'},
  {id: 'rear1_in', kind: 'before', arcIndex: 3, title: 'Stop before rear wheel', short: 'Rear 1 in', description: 'Stop 20 mm before the first installed rear wheel.'},
  {id: 'rear1_out', kind: 'after', arcIndex: 3, title: 'Wrap rear wheel', short: 'Rear 1 out', description: 'Sweep the first rear bend and continue 20 mm. The tensioner remains absent.'},
  {id: 'rear2_in', kind: 'before', arcIndex: 4, title: 'Stop before second rear wheel', short: 'Rear 2 in', description: 'Stop 20 mm before the second fixed rear wheel on the no-tensioner path.'},
  {id: 'rear2_out', kind: 'after', arcIndex: 4, title: 'Wrap second rear wheel', short: 'Rear 2 out', description: 'Sweep the second fixed rear bend and continue 20 mm.'},
  {id: 'left_in', kind: 'before', arcIndex: 5, title: 'Stop before left XY joint', short: 'Left in', description: 'Stop 20 mm before the final joint idler.'},
  {id: 'left_out', kind: 'after', arcIndex: 5, title: 'Wrap left XY joint', short: 'Left out', description: 'Sweep the final joint idler and continue 20 mm onto the toolhead return.'},
  {id: 'clamp_end', kind: 'return', title: 'Seat second belt end', short: 'Clamp end', description: 'Place the straight return into the second toolhead clamp. Both rear tensioners remain omitted.'},
  tensionerInsertState(),
  {id: 'tension_17_5', kind: 'tension', offsetMm: 17.5, title: 'Move to pre-tension', short: '17.5 mm', description: 'Move the tensioner in X to 17.5 mm from the final reference and regenerate both adjacent tangents.'},
  {id: 'tension_final', kind: 'tension', offsetMm: 0, title: 'Final static reference', short: 'Final', description: 'Move the tensioner to the Builder static reference and consume the final coil reserve. This is the authoritative end geometry.'}
];
const REVIEW_STATES: XYState[] = [
  {id: 'joint_in_50', kind: 'before', arcIndex: 0, distanceMm: 50, title: 'Approach XY joint', short: 'Joint in', description: 'Start with the leading end 50 mm before the first XY-joint idler tangent.'},
  {id: 'joint_out', kind: 'after', arcIndex: 0, distanceMm: 20, title: 'Wrap XY joint', short: 'Joint out', description: 'Sweep the first XY-joint idler and continue 20 mm onto its outgoing span.'},
  {id: 'front_pair_out', kind: 'after', arcIndex: 2, distanceMm: 20, title: 'Wrap front pulley pair', short: 'Front pair', description: 'Continue through both front pulley bends and stop 20 mm onto the rearward span.'},
  {id: 'rear_in_75', kind: 'before', arcIndex: 3, distanceMm: 75, title: 'Approach first rear wheel', short: 'Rear in', description: 'Stop 75 mm before the first fixed rear wheel.'},
  {id: 'rear_span_mid', kind: 'between', fromArcIndex: 3, toArcIndex: 4, title: 'Wrap into rear span', short: 'Rear middle', description: 'Sweep the first rear wheel and continue to the midpoint of the span between the rear wheels.'},
  {id: 'left_approach_mid', kind: 'midway', fromArcIndex: 4, toArcIndex: 5, distanceMm: 20, title: 'Clear second rear wheel', short: 'Rear out', description: 'Sweep the second rear wheel and continue halfway toward the completed left-joint state.'},
  {id: 'left_out', kind: 'after', arcIndex: 5, distanceMm: 20, title: 'Wrap left XY joint', short: 'Left joint', description: 'Continue through the final XY-joint idler and stop 20 mm onto the toolhead return.'},
  {id: 'clamp_end', kind: 'return', title: 'Seat second belt end', short: 'Clamp end', description: 'Place the straight return into the second toolhead clamp. Both rear tensioners remain omitted.'},
  tensionerInsertState(),
  {id: 'tension_17_5', kind: 'tension', offsetMm: 17.5, title: 'Move to pre-tension', short: '17.5 mm', description: 'Move the tensioner in X to 17.5 mm from the final reference and regenerate both adjacent tangents.'},
  {id: 'tension_final', kind: 'tension', offsetMm: 0, title: 'Final static reference', short: 'Final', description: 'Move the tensioner to the Builder static reference and consume the final coil reserve. This is the authoritative end geometry.'}
];
const STATE_INDEX = new Map(STATES.map((state, index) => [state.id, index]));
const REVIEW_STATE_INDEX = new Map(REVIEW_STATES.map((state, index) => [state.id, index]));

function stateIndexOf(stateId: string): number {
  const index = STATE_INDEX.get(liveStateId(stateId));
  if (index === undefined) throw new Error(`Unknown XY belt state ${stateId}`);
  return index;
}

function reviewStateIndexOf(stateId: string): number {
  if (stateId === 'start') return -1;
  const index = REVIEW_STATE_INDEX.get(liveStateId(stateId));
  if (index === undefined) throw new Error('Unknown compact XY belt review state ' + stateId);
  return index;
}

export const XY_BELT_STATE_IDS = STATES.map((state) => state.id);
export const XY_BELT_REVIEW_STATE_IDS = REVIEW_STATES.map((state) => state.id);

export function variantKeyFor(family: string, options: XYBeltOptions): string {
  const platform = options.platform;
  const front = options.frontNp ? 'np' : 'ft';
  const rear = options.rearNp ? 'np' : 'ft';
  if (family === '2wd') return rear === 'np' ? `${platform}_ft_np` : 'ft_ft';
  return front === 'ft' && rear === 'ft' ? 'ft_ft' : `${platform}_${front}_${rear}`;
}

export function xyBeltPointAt(samples: {point: Vec2; distanceAlong: number}[], distance: number, path?: BeltPath, reserveLengthMm = 0): XYPointAt {
  distance = clamp(distance, 0, at(samples, samples.length - 1).distanceAlong);
  if (path && distance >= reserveLengthMm) {
    const frame = solver.frameAtDistance(path, distance - reserveLengthMm);
    return {...frame, distanceAlong: distance};
  }
  let low = 0;
  let high = samples.length - 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (at(samples, mid).distanceAlong < distance) low = mid + 1;
    else high = mid;
  }
  const a = at(samples, Math.max(0, low - 1));
  const b = at(samples, low);
  const t = b.distanceAlong === a.distanceAlong ? 0 : (distance - a.distanceAlong) / (b.distanceAlong - a.distanceAlong);
  const point = a.point.map((value, index) => value + (at(b.point, index) - value) * t) as Vec2;
  const dx = b.point[0] - a.point[0];
  const dy = b.point[1] - a.point[1];
  const magnitude = Math.hypot(dx, dy) || 1;
  const tangent: Vec2 = [dx / magnitude, dy / magnitude];
  return {
    point,
    tangent,
    normal: [-tangent[1], tangent[0]],
    distanceAlong: distance
  };
}

export function xyBeltTeeth(samples: {point: Vec2; distanceAlong: number}[], visibleLength?: number, path?: BeltPath, reserveLengthMm = 0): XYTooth[] {
  const total = at(samples, samples.length - 1).distanceAlong;
  const limit = clamp(visibleLength === undefined ? total : visibleLength, 0, total);
  const count = limit < TOOTH_PHASE_MM ? 0 : Math.floor((limit - TOOTH_PHASE_MM) / TOOTH_PITCH_MM) + 1;
  const rows: XYTooth[] = [];
  for (let index = 0; index < count; index += 1) {
    const materialDistance = TOOTH_PHASE_MM + index * TOOTH_PITCH_MM;
    rows.push({index, materialDistance, ...xyBeltPointAt(samples, materialDistance, path, reserveLengthMm)});
  }
  return rows;
}

export function createXYBeltModel(raw: unknown) {
  const data: XYBeltData = readXYBeltData(raw);
  const spec = Object.freeze({
    sampleCount: SAMPLE_COUNT,
    arcApproachMm: ARC_APPROACH_MM,
    toothPitchMm: TOOTH_PITCH_MM,
    toothPhaseMm: TOOTH_PHASE_MM,
    toothDepthMm: GT2_PROFILE.toothDepthMm,
    backingDepthMm: GT2_PROFILE.backingDepthMm,
    maxMaterialLengthMm: 1500,
    coilInnerRadiusMm: COIL_INNER_RADIUS_MM,
    coilPitchMm: COIL_PITCH_MM,
    coilWinding: COIL_WINDING,
    tensionerInsertOffsetMm: TENSIONER_INSERT_OFFSET_MM,
    tensionerInsertEpsilonMm: TENSIONER_INSERT_EPSILON_MM,
    thicknessMm: data.profile.thicknessMm,
    referenceWidthMm: data.profile.referenceWidthMm,
    supportedWidthsMm: data.profile.supportedWidthsMm.slice(),
    planeCentersZMm: data.pairedBeltTransform.planeCentersZMm.slice(),
    pairedRotationDeg: data.pairedBeltTransform.rotationDeg
  });
  const CARRIERS: XYBeltCarriers = data.carriers ?? {occurrences: {}, follows: {}};
  function carryFor(carriers: XYCarrierOffsets | undefined): XYCarry | undefined {
    if (!carriers || !carriers.size) return undefined;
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

function rearExtrusionContactEnvelopeFor(family: string, variantKey: string): RearExtrusionEnvelope | null {
  const row = data.rearExtrusionContact;
  if (!row) return null;
  const relativeToNode = row.relativeToNodeByFamily[family] as string;
  const referenceNode = groundTruthFor(family, variantKey).nodes.find((node) => node.id === relativeToNode);
  if (!referenceNode) throw new Error('Rear extrusion reference node is missing from ' + family + ':' + variantKey);
  const minMm: Vec2 = [row.minXmm, referenceNode.center_mm[1] + row.minYOffsetMm];
  const maxMm: Vec2 = [row.maxXmm, referenceNode.center_mm[1] + row.maxYOffsetMm];
  const cornerRecipe = row.cornerByFamily[family] as [string, string];
  const pointMm: Vec2 = [cornerRecipe[0] === 'maxX' ? maxMm[0] : minMm[0], cornerRecipe[1] === 'maxY' ? maxMm[1] : minMm[1]];
  return {relativeToNode, minMm, maxMm, pointMm};
}

function lineRectangleInteriorInterval(start: Vec2, end: Vec2, bounds: {minMm: Vec2; maxMm: Vec2}): [number, number] | null {
  const epsilon = 1e-9;
  let enter = 0;
  let exit = 1;
  for (let axis = 0; axis < 2; axis += 1) {
    const origin = at(start, axis);
    const delta = at(end, axis) - origin;
    const minimum = at(bounds.minMm, axis);
    const maximum = at(bounds.maxMm, axis);
    if (Math.abs(delta) < epsilon) {
      if (origin <= minimum || origin >= maximum) return null;
      continue;
    }
    const first = (minimum - origin) / delta;
    const second = (maximum - origin) / delta;
    enter = Math.max(enter, Math.min(first, second));
    exit = Math.min(exit, Math.max(first, second));
    if (exit - enter <= epsilon) return null;
  }
  enter = Math.max(0, enter);
  exit = Math.min(1, exit);
  if (exit - enter <= epsilon) return null;
  const midpoint: Vec2 = [lerp(start[0], end[0], (enter + exit) / 2), lerp(start[1], end[1], (enter + exit) / 2)];
  if (midpoint[0] <= bounds.minMm[0] || midpoint[0] >= bounds.maxMm[0] || midpoint[1] <= bounds.minMm[1] || midpoint[1] >= bounds.maxMm[1]) return null;
  return [enter, exit];
}

function linePrimitive(start: Vec2, end: Vec2, fromNode: string, toNode: string): LinePrimitive {
  return {type: 'line', fromNode, toNode, start: [...start], end: [...end], length: solver.distance(start, end)};
}

function pathWithRearExtrusionContact(family: string, variantKey: string, path: XYPath): ContactedPath {
  const envelope = rearExtrusionContactEnvelopeFor(family, variantKey);
  if (!envelope) return {path, contact: null};
  const intersectingLineCount = path.primitives.filter((primitive) => primitive.type === 'line' && lineRectangleInteriorInterval(primitive.start, primitive.end, envelope)).length;
  if (intersectingLineCount > 1) return {path, contact: null, blocked: true};
  const primitives: Primitive[] = [];
  let contact: RearExtrusionContact | null = null;
  for (let sourcePrimitiveIndex = 0; sourcePrimitiveIndex < path.primitives.length; sourcePrimitiveIndex += 1) {
    const primitive = at(path.primitives, sourcePrimitiveIndex);
    const intersects = primitive.type === 'line' && lineRectangleInteriorInterval(primitive.start, primitive.end, envelope);
    if (!intersects || primitive.type !== 'line') {
      primitives.push({...primitive});
      continue;
    }
    const contactNode = 'rear_extrusion_contact';
    const incomingIndex = primitives.length;
    primitives.push(linePrimitive(primitive.start, envelope.pointMm, primitive.fromNode, contactNode));
    const outgoingIndex = primitives.length;
    primitives.push(linePrimitive(envelope.pointMm, primitive.end, contactNode, primitive.toNode));
    contact = {
      relativeToNode: envelope.relativeToNode,
      pointMm: [...envelope.pointMm],
      minMm: [...envelope.minMm],
      maxMm: [...envelope.maxMm],
      sourcePrimitiveIndex,
      incomingPrimitiveIndex: incomingIndex,
      outgoingPrimitiveIndex: outgoingIndex
    };
  }
  if (!contact) return {path, contact: null};
  const totalLength = primitives.reduce((sum, primitive) => sum + primitive.length, 0);
  return {path: {...path, primitives, totalLength, rearExtrusionContact: contact}, contact};
}

const variantValidationCache = new Map<string, GroundTruthValidation<XYBeltNode>>();

function groundTruthFor(family: string, variantKey: string): XYBeltVariant {
  const groundTruth = data.families[family] && data.families[family].variants[variantKey];
  if (!groundTruth) throw new Error(`Missing ${family} Fusion variant ${variantKey}`);
  return groundTruth;
}

function validationFor(family: string, variantKey: string): GroundTruthValidation<XYBeltNode> {
  const cacheKey = `${family}:${variantKey}`;
  if (!variantValidationCache.has(cacheKey)) {
    const validation = solver.validateAgainstGroundTruth(groundTruthFor(family, variantKey));
    if (validation.maxDeviationMm > 0.001 || validation.continuityMaxMm > 1e-8) {
      throw new Error(`${cacheKey} does not reproduce the Fusion centerline`);
    }
    variantValidationCache.set(cacheKey, validation);
  }
  return variantValidationCache.get(cacheKey) as GroundTruthValidation<XYBeltNode>;
}

function validateAllVariants(): boolean {
  for (const family of Object.keys(data.families)) {
    for (const variantKey of Object.keys((data.families[family] as {variants: object}).variants)) validationFor(family, variantKey);
  }
  return true;
}

function cloneVariantNodes(family: string, variantKey: string, tensionOffsetMm = 0, carry?: XYCarry): XYBeltNode[] {
  return groundTruthFor(family, variantKey).nodes.map((node) => {
    const copy: XYBeltNode = {...node, center_mm: [...node.center_mm]};
    if (copy.tensioner && tensionOffsetMm > 0) {
      copy.center_mm[0] -= Math.sign(copy.center_mm[0]) * tensionOffsetMm;
    }
    const shift = carry?.get(copy.id);
    if (shift) copy.center_mm = [copy.center_mm[0] + shift[0], copy.center_mm[1] + shift[1]];
    return copy;
  });
}

function solveTensionPath(family: string, variantKey: string, tensionOffsetMm: number, carry?: XYCarry): BuiltPath {
  const validation = validationFor(family, variantKey);
  const nodes = cloneVariantNodes(family, variantKey, tensionOffsetMm, carry);
  const tensionerNode = nodes.find((node) => node.tensioner);
  return {
    path: solver.buildPath(nodes, validation.topology),
    nodes,
    tensionerNode,
    variantKey
  };
}

function solveTensionerInsertionPath(family: string, variantKey: string, requestedProgress: number, carry?: XYCarry): BuiltPath & {tensionerNode: XYBeltNode; insertionProgress: number} {
  const progress = clamp(requestedProgress, 0, 1);
  const validation = validationFor(family, variantKey);
  const nodes = cloneVariantNodes(family, variantKey, TENSIONER_INSERT_OFFSET_MM, carry);
  const tensionerIndex = nodes.findIndex((node) => node.tensioner);
  const tensionerNode = at(nodes, tensionerIndex);
  const fullRadius = tensionerNode.radius_mm;
  const omitted = solver.buildPathWithoutNode(
    nodes,
    validation.topology,
    tensionerNode.id
  );
  const previousNode = at(nodes, tensionerIndex - 1);
  const nextNode = at(nodes, tensionerIndex + 1);
  const direct = omitted.path.primitives.find((primitive): primitive is LinePrimitive =>
    primitive.type === 'line' &&
    primitive.fromNode === previousNode.id &&
    primitive.toNode === nextNode.id
  );
  if (!direct) throw new Error(`Missing direct tensioner insertion span for ${family}`);
  const dx = direct.end[0] - direct.start[0];
  const dy = direct.end[1] - direct.start[1];
  const denominator = dx * dx + dy * dy;
  const finalCenter: Vec2 = [...tensionerNode.center_mm];
  const projection = clamp(
    ((finalCenter[0] - direct.start[0]) * dx + (finalCenter[1] - direct.start[1]) * dy) / denominator,
    0,
    1
  );
  const seedCenter: Vec2 = [
    direct.start[0] + dx * projection,
    direct.start[1] + dy * projection
  ];
  tensionerNode.center_mm = [
    lerp(seedCenter[0], finalCenter[0], progress),
    lerp(seedCenter[1], finalCenter[1], progress)
  ];
  tensionerNode.radius_mm = Math.max(
    TENSIONER_INSERT_EPSILON_MM,
    fullRadius * progress
  );
  return {
    path: solver.buildPath(nodes, validation.topology),
    nodes,
    tensionerNode,
    variantKey,
    insertionProgress: progress
  };
}

const pathCache = new Map<string, BuiltPath>();

function cachedPath(family: string, variantKey: string, tensionOffsetMm: number, omitTensioner: boolean, carry?: XYCarry): BuiltPath {
  const cacheKey = [family, variantKey, tensionOffsetMm, omitTensioner ? 1 : 0].join(':');
  const cached = carry ? undefined : pathCache.get(cacheKey);
  if (cached) return cached;
  const validation = validationFor(family, variantKey);
  const nodes = cloneVariantNodes(family, variantKey, tensionOffsetMm, carry);
  let value: BuiltPath;
  if (omitTensioner) {
    const tensioner = nodes.find((node) => node.tensioner) as XYBeltNode;
    const omitted = solver.buildPathWithoutNode(nodes, validation.topology, tensioner.id);
    value = {path: omitted.path, nodes: omitted.nodes, tensionerNode: tensioner, omission: omitted, variantKey};
  } else {
    value = {path: solver.buildPath(nodes, validation.topology), nodes, tensionerNode: nodes.find((node) => node.tensioner), variantKey};
  }
  if (!carry) pathCache.set(cacheKey, value);
  return value;
}

function arcStops(path: BeltPath): ArcStop[] {
  const stops: ArcStop[] = [];
  let distanceAlong = 0;
  for (let index = 0; index < path.primitives.length; index += 1) {
    const primitive = at(path.primitives, index);
    const tangentStart = distanceAlong;
    distanceAlong += primitive.length;
    if (primitive.type !== 'arc') continue;
    const incoming = path.primitives[index - 1];
    const outgoing = path.primitives[index + 1];
    const runInMm = incoming && incoming.type === 'line'
      ? Math.min(ARC_APPROACH_MM, incoming.length / 2)
      : 0;
    const runOutMm = outgoing && outgoing.type === 'line'
      ? Math.min(ARC_APPROACH_MM, outgoing.length / 2)
      : 0;
    stops.push({
      node: primitive.node,
      tangentStart,
      tangentEnd: distanceAlong,
      before: tangentStart - runInMm,
      after: distanceAlong + runOutMm,
      runInMm,
      runOutMm
    });
  }
  return stops;
}

function spiralArcLength(theta: number): number {
  const growth = COIL_PITCH_MM / (Math.PI * 2);
  const u0 = COIL_INNER_RADIUS_MM / growth;
  const u = u0 + theta;
  const primitive = (value: number): number => value * Math.sqrt(value * value + 1) + Math.asinh(value);
  return growth / 2 * (primitive(u) - primitive(u0));
}

function thetaForSpiralLength(lengthMm: number): number {
  if (lengthMm <= 0) return 0;
  const growth = COIL_PITCH_MM / (Math.PI * 2);
  let theta = Math.max(0, (Math.sqrt(COIL_INNER_RADIUS_MM * COIL_INNER_RADIUS_MM + 2 * growth * lengthMm) - COIL_INNER_RADIUS_MM) / growth);
  for (let iteration = 0; iteration < 7; iteration += 1) {
    const radius = COIL_INNER_RADIUS_MM + growth * theta;
    const derivative = Math.sqrt(radius * radius + growth * growth);
    theta = Math.max(0, theta - (spiralArcLength(theta) - lengthMm) / derivative);
  }
  return theta;
}

function samplePathAtDistance(path: BeltPath, distanceAlong: number, visibleDistance: number):
  {point: Vec2; primitiveIndex: number; t: number; pathDistanceAlong: number} {
  const targetDistance = Math.max(0, Math.min(visibleDistance, distanceAlong));
  let traversed = 0;
  for (let primitiveIndex = 0; primitiveIndex < path.primitives.length; primitiveIndex += 1) {
    const primitive = at(path.primitives, primitiveIndex);
    const primitiveEnd = traversed + primitive.length;
    if (targetDistance <= primitiveEnd + 1e-9 || primitiveIndex === path.primitives.length - 1) {
      const t = primitive.length
        ? Math.max(0, Math.min(1, (targetDistance - traversed) / primitive.length))
        : 0;
      return {
        point: solver.samplePrimitive(primitive, t),
        primitiveIndex,
        t,
        pathDistanceAlong: targetDistance
      };
    }
    traversed = primitiveEnd;
  }
  throw new Error('Could not sample the routed belt path');
}

function makeCoilSampler(path: BeltPath, reserveLengthMm: number): (materialDistance: number) => Vec2 {
  const growth = COIL_PITCH_MM / (Math.PI * 2);
  const thetaMax = thetaForSpiralLength(reserveLengthMm);
  const radiusMax = COIL_INNER_RADIUS_MM + growth * thetaMax;
  const rawExit: Vec2 = [
    radiusMax * Math.cos(thetaMax),
    COIL_WINDING * radiusMax * Math.sin(thetaMax)
  ];
  const exitDerivative: Vec2 = [
    growth * Math.cos(thetaMax) - radiusMax * Math.sin(thetaMax),
    COIL_WINDING * (
      growth * Math.sin(thetaMax) + radiusMax * Math.cos(thetaMax)
    )
  ];
  const firstPrimitive = at(path.primitives, 0);
  const routeAngle = Math.atan2(
    firstPrimitive.end[1] - firstPrimitive.start[1],
    firstPrimitive.end[0] - firstPrimitive.start[0]
  );
  const rotation = routeAngle - Math.atan2(exitDerivative[1], exitDerivative[0]);
  const cosRotation = Math.cos(rotation);
  const sinRotation = Math.sin(rotation);
  const rotate = (point: Vec2): Vec2 => [
    point[0] * cosRotation - point[1] * sinRotation,
    point[0] * sinRotation + point[1] * cosRotation
  ];
  const rotatedExit = rotate(rawExit);
  const translation: Vec2 = [
    firstPrimitive.start[0] - rotatedExit[0],
    firstPrimitive.start[1] - rotatedExit[1]
  ];
  return (materialDistance: number): Vec2 => {
    const theta = thetaForSpiralLength(Math.max(0, Math.min(reserveLengthMm, materialDistance)));
    const radius = COIL_INNER_RADIUS_MM + growth * theta;
    const rotated = rotate([
      radius * Math.cos(theta),
      COIL_WINDING * radius * Math.sin(theta)
    ]);
    return [rotated[0] + translation[0], rotated[1] + translation[1]];
  };
}

function materialSamples(target: XYTarget & {materialLengthMm: number}): XYSample[] {
  const materialLengthMm = target.materialLengthMm;
  const reserveLengthMm = Math.max(0, materialLengthMm - target.visibleDistance);
  const coilSampler = reserveLengthMm > 1e-8
    ? makeCoilSampler(target.path, reserveLengthMm)
    : null;
  const samples: XYSample[] = [];
  for (let index = 0; index < SAMPLE_COUNT; index += 1) {
    const materialDistance = materialLengthMm * index / (SAMPLE_COUNT - 1);
    if (coilSampler && materialDistance < reserveLengthMm) {
      samples.push({
        point: coilSampler(materialDistance),
        distanceAlong: materialDistance,
        pathDistanceAlong: null,
        primitiveIndex: -1,
        t: 0,
        reserve: true
      });
      continue;
    }
    const routed = samplePathAtDistance(
      target.path,
      materialDistance - reserveLengthMm,
      target.visibleDistance
    );
    samples.push({
      ...routed,
      distanceAlong: materialDistance,
      reserve: false
    });
  }
  return samples;
}

function materializeTarget(family: string, variantKey: string, target: XYTarget): XYPose {
  if (target.materialLengthMm === undefined || target.materialLengthMm === null) {
    target.materialLengthMm = cachedPath(family, variantKey, 0, false).path.totalLength;
  }
  target.coilLengthMm = Math.max(0, target.materialLengthMm - target.visibleDistance);
  const contact = target.path.rearExtrusionContact;
  target.rearExtrusionContact = contact ? {...contact, pointMm: [...contact.pointMm], minMm: [...contact.minMm], maxMm: [...contact.maxMm]} : null;
  target.samples = materialSamples(target as XYTarget & {materialLengthMm: number});
  return target as XYPose;
}

function targetFor(family: string, variantKey: string, stateId: string, carry?: XYCarry): XYPose {
  const state = at(STATES, stateIndexOf(stateId));
  if (state.kind === 'tension') {
    const built = cachedPath(family, variantKey, state.offsetMm as number, false, carry);
    return materializeTarget(family, variantKey, {
      path: built.path,
      nodes: built.nodes,
      visibleDistance: built.path.totalLength,
      activeNode: (built.tensionerNode as XYBeltNode).id,
      tensionerVisible: true,
      tensionerOffsetMm: state.offsetMm,
      variantKey: built.variantKey
    });
  }
  const built = cachedPath(family, variantKey, 0, true, carry);
  const stops = arcStops(built.path);
  let visibleDistance = 24;
  let activeNode: string | null | undefined = null;
  if (state.kind === 'before') {
    visibleDistance = (stops[state.arcIndex as number] as ArcStop).before;
    activeNode = (stops[state.arcIndex as number] as ArcStop).node;
  } else if (state.kind === 'after') {
    visibleDistance = (stops[state.arcIndex as number] as ArcStop).after;
    activeNode = (stops[state.arcIndex as number] as ArcStop).node;
  } else if (state.kind === 'return') {
    visibleDistance = built.path.totalLength;
  }
  visibleDistance = Math.max(8, Math.min(built.path.totalLength, visibleDistance));
  return materializeTarget(family, variantKey, {
    path: built.path,
    nodes: built.nodes,
    visibleDistance,
    activeNode,
    arcStop: state.arcIndex === undefined ? null : at(stops, state.arcIndex),
    boundaryKind: state.kind,
    tensionerVisible: false,
    tensionerOffsetMm: null,
    variantKey: built.variantKey
  });
}

function isThreadingState(index: number): boolean { return index >= 0 && index <= stateIndexOf('clamp_end'); }
function isTensionState(index: number): boolean { return !!STATES[index] && STATES[index].kind === 'tension'; }

function transitionModeFor(fromIndex: number, toIndex: number): XYTransitionMode {
  if (isThreadingState(fromIndex) && isThreadingState(toIndex)) return 'path-sweep';
  const insertPair = [stateIndexOf('clamp_end'), stateIndexOf(TENSIONER_INSERT_STATE_ID)];
  if ((fromIndex === insertPair[0] && toIndex === insertPair[1]) || (fromIndex === insertPair[1] && toIndex === insertPair[0])) return 'tensioner-insert';
  if (isTensionState(fromIndex) && isTensionState(toIndex)) return 'tensioner-sweep';
  return 'snap';
}

function poseFor(family: string, variantKey: string, fromStateId: string, toStateId: string, progress: number, carriers?: XYCarrierOffsets): XYPose {
  const carry = carryFor(carriers);
  const fromIndex = stateIndexOf(fromStateId);
  const toIndex = stateIndexOf(toStateId);
  const t = clamp(progress, 0, 1);
  if (fromIndex === toIndex || t >= 1) return targetFor(family, variantKey, toStateId, carry);
  if (t <= 0) return targetFor(family, variantKey, fromStateId, carry);
  const mode = transitionModeFor(fromIndex, toIndex);
  const target = targetFor(family, variantKey, toStateId, carry);
  if (mode === 'path-sweep') {
    const from = targetFor(family, variantKey, fromStateId, carry);
    const visibleDistance = lerp(from.visibleDistance, target.visibleDistance, t);
    return materializeTarget(family, variantKey, {...target, visibleDistance, samples: null});
  }
  if (mode === 'tensioner-sweep') {
    const from = targetFor(family, variantKey, fromStateId, carry);
    const tensionerOffsetMm = lerp(from.tensionerOffsetMm as number, target.tensionerOffsetMm as number, t);
    const built = solveTensionPath(family, variantKey, tensionerOffsetMm, carry);
    return materializeTarget(family, variantKey, {
      ...target,
      path: built.path,
      nodes: built.nodes,
      visibleDistance: built.path.totalLength,
      activeNode: (built.tensionerNode as XYBeltNode).id,
      tensionerOffsetMm,
      variantKey: built.variantKey,
      samples: null
    });
  }
  if (mode === 'tensioner-insert') {
    const forward = toIndex > fromIndex;
    const insertionProgress = forward ? t : 1 - t;
    const built = solveTensionerInsertionPath(family, variantKey, insertionProgress, carry);
    return materializeTarget(family, variantKey, {
      ...target,
      path: built.path,
      nodes: built.nodes,
      visibleDistance: built.path.totalLength,
      activeNode: built.tensionerNode.id,
      tensionerVisible: insertionProgress > 0.000001,
      tensionerOffsetMm: TENSIONER_INSERT_OFFSET_MM,
      insertionProgress,
      variantKey: built.variantKey,
      samples: null
    });
  }
  return target;
}

function reviewTargetFor(family: string, variantKey: string, stateId: string, carry?: XYCarry): XYPose {
  if (stateId === 'start') {
    const omitted = cachedPath(family, variantKey, 0, true, carry);
    const contacted = pathWithRearExtrusionContact(family, variantKey, omitted.path);
    return materializeTarget(family, variantKey, {
      path: contacted.path,
      nodes: omitted.nodes,
      visibleDistance: 24,
      activeNode: null,
      arcStop: null,
      boundaryKind: 'start',
      tensionerVisible: false,
      tensionerOffsetMm: null,
      variantKey: omitted.variantKey
    });
  }
  const state = at(REVIEW_STATES, reviewStateIndexOf(stateId));
  if (state.kind === 'tension') return targetFor(family, variantKey, stateId, carry);
  const omitted = cachedPath(family, variantKey, 0, true, carry);
  const contacted = pathWithRearExtrusionContact(family, variantKey, omitted.path);
  const built = {...omitted, path: contacted.path};
  const stops = arcStops(built.path);
  const stop = (index: number | undefined): ArcStop => stops[index as number] as ArcStop;
  let visibleDistance: number;
  let activeNode: string | null | undefined = null;
  let arcStop: ArcStop | null = null;
  if (state.kind === 'before') {
    visibleDistance = stop(state.arcIndex).tangentStart - (state.distanceMm as number);
    activeNode = stop(state.arcIndex).node;
    arcStop = {...stop(state.arcIndex), before: visibleDistance, runInMm: state.distanceMm as number};
  } else if (state.kind === 'after') {
    visibleDistance = stop(state.arcIndex).tangentEnd + (state.distanceMm as number);
    activeNode = stop(state.arcIndex).node;
    arcStop = {...stop(state.arcIndex), after: visibleDistance, runOutMm: state.distanceMm as number};
  } else if (state.kind === 'between') {
    visibleDistance = (stop(state.fromArcIndex).tangentEnd + stop(state.toArcIndex).tangentStart) / 2;
    activeNode = stop(state.fromArcIndex).node;
  } else if (state.kind === 'midway') {
    const fromDistance = stop(state.fromArcIndex).tangentEnd + (state.distanceMm as number);
    const toDistance = stop(state.toArcIndex).tangentEnd + (state.distanceMm as number);
    visibleDistance = (fromDistance + toDistance) / 2;
    activeNode = stop(state.fromArcIndex).node;
  } else if (state.kind === 'return') {
    visibleDistance = built.path.totalLength;
  } else {
    throw new Error('Unsupported compact XY belt review state kind ' + state.kind);
  }
  visibleDistance = Math.max(8, Math.min(built.path.totalLength, visibleDistance));
  return materializeTarget(family, variantKey, {
    path: built.path,
    nodes: built.nodes,
    visibleDistance,
    activeNode,
    arcStop,
    boundaryKind: state.kind,
    tensionerVisible: false,
    tensionerOffsetMm: null,
    variantKey: built.variantKey
  });
}

function reviewIsThreadingState(index: number): boolean {
  return index >= -1 && index <= reviewStateIndexOf('clamp_end');
}

function reviewIsTensionState(index: number): boolean {
  return !!REVIEW_STATES[index] && REVIEW_STATES[index].kind === 'tension';
}

function reviewTransitionModeFor(fromIndex: number, toIndex: number): XYTransitionMode {
  if (reviewIsThreadingState(fromIndex) && reviewIsThreadingState(toIndex)) return 'path-sweep';
  const insertPair = [reviewStateIndexOf('clamp_end'), reviewStateIndexOf(TENSIONER_INSERT_STATE_ID)];
  if ((fromIndex === insertPair[0] && toIndex === insertPair[1]) || (fromIndex === insertPair[1] && toIndex === insertPair[0])) return 'tensioner-insert';
  if (reviewIsTensionState(fromIndex) && reviewIsTensionState(toIndex)) return 'tensioner-sweep';
  return 'snap';
}

function reviewPoseFor(family: string, variantKey: string, fromStateId: string, toStateId: string, progress: number, carriers?: XYCarrierOffsets): XYPose {
  const carry = carryFor(carriers);
  const fromIndex = reviewStateIndexOf(fromStateId);
  const toIndex = reviewStateIndexOf(toStateId);
  const t = clamp(progress, 0, 1);
  if (fromIndex === toIndex || t >= 1) return reviewTargetFor(family, variantKey, toStateId, carry);
  if (t <= 0) return reviewTargetFor(family, variantKey, fromStateId, carry);
  const mode = reviewTransitionModeFor(fromIndex, toIndex);
  const target = reviewTargetFor(family, variantKey, toStateId, carry);
  if (mode === 'path-sweep') {
    const from = reviewTargetFor(family, variantKey, fromStateId, carry);
    const visibleDistance = lerp(from.visibleDistance, target.visibleDistance, t);
    return materializeTarget(family, variantKey, {...target, visibleDistance, samples: null});
  }
  if (mode === 'tensioner-sweep') {
    const from = reviewTargetFor(family, variantKey, fromStateId, carry);
    const tensionerOffsetMm = lerp(from.tensionerOffsetMm as number, target.tensionerOffsetMm as number, t);
    const built = solveTensionPath(family, variantKey, tensionerOffsetMm, carry);
    const contacted = pathWithRearExtrusionContact(family, variantKey, built.path);
    return materializeTarget(family, variantKey, {
      ...target,
      path: contacted.path,
      nodes: built.nodes,
      visibleDistance: contacted.path.totalLength,
      activeNode: (built.tensionerNode as XYBeltNode).id,
      tensionerOffsetMm,
      variantKey: built.variantKey,
      samples: null
    });
  }
  if (mode === 'tensioner-insert') {
    const forward = toIndex > fromIndex;
    const insertionProgress = forward ? t : 1 - t;
    const built = solveTensionerInsertionPath(family, variantKey, insertionProgress, carry);
    const contacted = pathWithRearExtrusionContact(family, variantKey, built.path);
    if (contacted.blocked) {
      const held = reviewTargetFor(family, variantKey, 'clamp_end', carry);
      return {...held, insertionProgress, tensionerVisible: false};
    }
    return materializeTarget(family, variantKey, {
      ...target,
      path: contacted.path,
      nodes: built.nodes,
      visibleDistance: contacted.path.totalLength,
      activeNode: built.tensionerNode.id,
      tensionerVisible: insertionProgress > 0.000001,
      tensionerOffsetMm: TENSIONER_INSERT_OFFSET_MM,
      insertionProgress,
      variantKey: built.variantKey,
      samples: null
    });
  }
  return target;
}

  return {
    spec,
    states: STATES,
    stateIds: XY_BELT_STATE_IDS,
    stateIndexOf,
    reviewStates: REVIEW_STATES,
    reviewStateIds: XY_BELT_REVIEW_STATE_IDS,
    reviewStateIndexOf,
    variantKeyFor,
    rearExtrusionContactEnvelopeFor,
    pathWithRearExtrusionContact,
    validateAllVariants,
    validationFor,
    groundTruthFor,
    cloneVariantNodes,
    cachedPath,
    arcStops,
    solveTensionPath,
    solveTensionerInsertionPath,
    materializeTarget,
    materialSamples,
    targetFor,
    pointAt: xyBeltPointAt,
    teeth: xyBeltTeeth,
    transitionModeFor,
    poseFor,
    reviewTargetFor,
    reviewTransitionModeFor,
    reviewPoseFor,
    carriers: CARRIERS,
    toothPitchMm: TOOTH_PITCH_MM
  };
}

export type XYBeltModelApi = ReturnType<typeof createXYBeltModel>;

const modelsByPath = new Map<string, XYBeltModelApi>();

export function registerXYBeltData(key: string, raw: unknown): XYBeltModelApi {
  const model = createXYBeltModel(raw);
  if (key) modelsByPath.set(key, model);
  return model;
}

export function xyBeltModelFor(key: string | undefined): XYBeltModelApi | null {
  return key ? modelsByPath.get(key) ?? null : null;
}
