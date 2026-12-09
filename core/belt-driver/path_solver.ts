import {at} from '../checked.js';

export type Vec2 = [number, number];

export interface PathNode {
  id: string;
  center_mm: Vec2;
  radius_mm: number;
  tensioner?: boolean;
}

interface TangentCandidate {
  signA: number;
  signB: number;
  branch: number;
  pointA: Vec2;
  pointB: Vec2;
}

interface TangentSelector {
  signA: number;
  signB: number;
  branch: number;
  fitErrorMm: number;
}

export type WrapDirection = 'ccw' | 'cw';

export interface ArcFit {
  direction: WrapDirection;
  fitErrorMm: number;
}

export interface Topology {
  tangents: TangentSelector[];
  arcsByNode: Record<string, ArcFit>;
}

export interface LinePrimitive {
  type: 'line';
  fromNode: string;
  toNode: string;
  start: Vec2;
  end: Vec2;
  length: number;
}

export interface ArcPrimitive {
  type: 'arc';
  center: Vec2;
  radius: number;
  start: Vec2;
  end: Vec2;
  startAngle: number;
  sweep: number;
  direction: WrapDirection;
  length: number;
  node?: string;
}

export type Primitive = LinePrimitive | ArcPrimitive;

export interface BeltPath<N extends PathNode = PathNode> {
  nodes: N[];
  tangents: TangentCandidate[];
  primitives: Primitive[];
  totalLength: number;
}

interface ObservedSpan {
  start_mm: Vec2;
  mid_mm?: Vec2;
  end_mm: Vec2;
}

interface ObservedArc {
  node: string;
  start_mm?: Vec2;
  mid_mm: Vec2;
  end_mm?: Vec2;
}

interface GroundTruth<N extends PathNode = PathNode> {
  nodes: N[];
  spans: ObservedSpan[];
  arcs: ObservedArc[];
}

export interface PathSample {
  point: Vec2;
  distanceAlong: number;
  primitiveIndex: number;
  t: number;
}

const TAU = Math.PI * 2;
const EPSILON = 1e-10;

const add = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]];
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const mul = (a: Vec2, scalar: number): Vec2 => [a[0] * scalar, a[1] * scalar];
const length = (a: Vec2): number => Math.hypot(a[0], a[1]);
export const distance = (a: Vec2, b: Vec2): number => length(sub(a, b));
const perpendicular = (a: Vec2): Vec2 => [-a[1], a[0]];
const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => add(a, mul(sub(b, a), t));
const wrapPositive = (angle: number): number => ((angle % TAU) + TAU) % TAU;

function tangentCandidates(nodeA: PathNode, nodeB: PathNode): TangentCandidate[] {
  const centerA = nodeA.center_mm;
  const centerB = nodeB.center_mm;
  const radiusA = nodeA.radius_mm;
  const radiusB = nodeB.radius_mm;
  const delta = sub(centerB, centerA);
  const centerDistance = length(delta);
  if (centerDistance < EPSILON) throw new Error(`Coincident path nodes: ${nodeA.id} and ${nodeB.id}`);

  if (radiusA === 0 && radiusB === 0) {
    return [{signA: 0, signB: 0, branch: 0, pointA: [...centerA], pointB: [...centerB]}];
  }

  const unit = mul(delta, 1 / centerDistance);
  const side = perpendicular(unit);
  const signsA = radiusA === 0 ? [0] : [-1, 1];
  const signsB = radiusB === 0 ? [0] : [-1, 1];
  const candidates: TangentCandidate[] = [];

  for (const signA of signsA) {
    for (const signB of signsB) {
      const projection = (signA * radiusA - signB * radiusB) / centerDistance;
      if (Math.abs(projection) > 1 + EPSILON) continue;
      const lateral = Math.sqrt(Math.max(0, 1 - projection * projection));
      for (const branch of [-1, 1]) {
        const normal = add(mul(unit, projection), mul(side, branch * lateral));
        candidates.push({
          signA,
          signB,
          branch,
          pointA: add(centerA, mul(normal, signA * radiusA)),
          pointB: add(centerB, mul(normal, signB * radiusB))
        });
      }
    }
  }
  return candidates;
}

function selectTangent(nodeA: PathNode, nodeB: PathNode, selector: TangentSelector): TangentCandidate {
  const candidate = tangentCandidates(nodeA, nodeB).find((entry) =>
    entry.signA === selector.signA &&
    entry.signB === selector.signB &&
    entry.branch === selector.branch
  );
  if (!candidate) throw new Error(`Tangent topology became invalid between ${nodeA.id} and ${nodeB.id}`);
  return candidate;
}

function fitTangent(nodeA: PathNode, nodeB: PathNode, observedSpan: ObservedSpan): TangentCandidate & {fitErrorMm: number} {
  let best: (TangentCandidate & {fitErrorMm: number}) | null = null;
  for (const candidate of tangentCandidates(nodeA, nodeB)) {
    const error = Math.max(
      distance(candidate.pointA, observedSpan.start_mm),
      distance(candidate.pointB, observedSpan.end_mm)
    );
    if (!best || error < best.fitErrorMm) best = {...candidate, fitErrorMm: error};
  }
  if (!best) throw new Error(`No common tangent exists between ${nodeA.id} and ${nodeB.id}`);
  return best;
}

function makeArc(center: Vec2, radius: number, start: Vec2, end: Vec2, direction: WrapDirection): ArcPrimitive {
  const startAngle = Math.atan2(start[1] - center[1], start[0] - center[0]);
  const endAngle = Math.atan2(end[1] - center[1], end[0] - center[0]);
  const sweep = direction === 'ccw'
    ? wrapPositive(endAngle - startAngle)
    : -wrapPositive(startAngle - endAngle);
  return {
    type: 'arc',
    center: [...center],
    radius,
    start: [...start],
    end: [...end],
    startAngle,
    sweep,
    direction,
    length: Math.abs(sweep) * radius
  };
}

export function samplePrimitive(primitive: Primitive, t: number): Vec2 {
  if (primitive.type === 'line') return lerp(primitive.start, primitive.end, t);
  const angle = primitive.startAngle + primitive.sweep * t;
  return add(primitive.center, [Math.cos(angle) * primitive.radius, Math.sin(angle) * primitive.radius]);
}

export function primitiveTangent(primitive: Primitive, t: number): Vec2 {
  if (primitive.type === 'line') {
    const delta = sub(primitive.end, primitive.start);
    return mul(delta, 1 / (length(delta) || 1));
  }
  const angle = primitive.startAngle + primitive.sweep * t;
  const sign = Math.sign(primitive.sweep);
  return [-Math.sin(angle) * sign, Math.cos(angle) * sign];
}

function fitArcDirection(node: PathNode, start: Vec2, end: Vec2, observedMid: Vec2): ArcFit {
  const ccw = makeArc(node.center_mm, node.radius_mm, start, end, 'ccw');
  const cw = makeArc(node.center_mm, node.radius_mm, start, end, 'cw');
  const ccwError = distance(samplePrimitive(ccw, 0.5), observedMid);
  const cwError = distance(samplePrimitive(cw, 0.5), observedMid);
  return ccwError <= cwError
    ? {direction: 'ccw', fitErrorMm: ccwError}
    : {direction: 'cw', fitErrorMm: cwError};
}

export function deriveTopology(groundTruth: GroundTruth): Topology {
  if (groundTruth.spans.length !== groundTruth.nodes.length - 1) {
    throw new Error('Ground truth must contain one observed tangent span per adjacent node pair');
  }
  const tangents = groundTruth.spans.map((span, index) => {
    const best = fitTangent(at(groundTruth.nodes, index), at(groundTruth.nodes, index + 1), span);
    return {signA: best.signA, signB: best.signB, branch: best.branch, fitErrorMm: best.fitErrorMm};
  });
  const provisional = tangents.map((selector, index) =>
    selectTangent(at(groundTruth.nodes, index), at(groundTruth.nodes, index + 1), selector)
  );
  const arcsByNode: Record<string, ArcFit> = {};
  for (const observedArc of groundTruth.arcs) {
    const nodeIndex = groundTruth.nodes.findIndex((node) => node.id === observedArc.node);
    if (nodeIndex <= 0 || nodeIndex >= groundTruth.nodes.length - 1) {
      throw new Error(`Arc references a non-interior node: ${observedArc.node}`);
    }
    const fitted = fitArcDirection(
      at(groundTruth.nodes, nodeIndex),
      at(provisional, nodeIndex - 1).pointB,
      at(provisional, nodeIndex).pointA,
      observedArc.mid_mm
    );
    arcsByNode[observedArc.node] = fitted;
  }
  return {tangents, arcsByNode};
}

export function buildPath<N extends PathNode>(nodes: N[], topology: Topology): BeltPath<N> {
  const tangents = topology.tangents.map((selector, index) =>
    selectTangent(at(nodes, index), at(nodes, index + 1), selector)
  );
  const primitives: Primitive[] = [];
  for (let index = 0; index < tangents.length; index += 1) {
    const tangent = at(tangents, index);
    const lineLength = distance(tangent.pointA, tangent.pointB);
    primitives.push({
      type: 'line',
      fromNode: at(nodes, index).id,
      toNode: at(nodes, index + 1).id,
      start: tangent.pointA,
      end: tangent.pointB,
      length: lineLength
    });
    const nodeIndex = index + 1;
    if (nodeIndex < nodes.length - 1 && at(nodes, nodeIndex).radius_mm > 0) {
      const node = at(nodes, nodeIndex);
      const arcTopology = topology.arcsByNode[node.id];
      if (!arcTopology) throw new Error(`Missing wrap direction for ${node.id}`);
      const arc = makeArc(
        node.center_mm,
        node.radius_mm,
        tangent.pointB,
        at(tangents, index + 1).pointA,
        arcTopology.direction
      );
      primitives.push(arc);
      arc.node = node.id;
    }
  }
  const totalLength = primitives.reduce((sum, primitive) => sum + primitive.length, 0);
  return {nodes, tangents, primitives, totalLength};
}

export function tangentFromWraps(nodeA: PathNode, nodeB: PathNode, wrapA: WrapDirection | null, wrapB: WrapDirection | null): TangentSelector {
  const found = new Map<string, TangentCandidate>();
  for (const candidate of tangentCandidates(nodeA, nodeB)) {
    const offset = sub(candidate.pointB, candidate.pointA);
    const span = length(offset);
    if (span < EPSILON) continue;
    const direction = mul(offset, 1 / span);
    if (!wrapAgrees(nodeA, candidate.pointA, wrapA, direction)) continue;
    if (!wrapAgrees(nodeB, candidate.pointB, wrapB, direction)) continue;
    const key = [...candidate.pointA, ...candidate.pointB].map(value => value.toFixed(9)).join(',');
    found.set(key, candidate);
  }
  if (found.size !== 1) {
    throw new Error(`Wrap senses ${String(wrapA)}/${String(wrapB)} between ${nodeA.id} and ${nodeB.id} name ${found.size} common tangents, not one`);
  }
  const only = at([...found.values()], 0);
  return {signA: only.signA, signB: only.signB, branch: only.branch, fitErrorMm: 0};
}

function wrapAgrees(node: PathNode, point: Vec2, wrap: WrapDirection | null, direction: Vec2): boolean {
  if (node.radius_mm === 0) return wrap === null;
  if (wrap === null) return false;
  const radial = sub(point, node.center_mm);
  const tangent = wrap === 'ccw' ? perpendicular(radial) : mul(perpendicular(radial), -1);
  return direction[0] * tangent[0] + direction[1] * tangent[1] > EPSILON;
}

export function buildLoopPath<N extends PathNode>(nodes: N[], topology: Topology): BeltPath<N> {
  const count = nodes.length;
  if (count < 3) throw new Error('A closed belt needs at least three nodes');
  if (topology.tangents.length !== count) throw new Error('A closed belt needs one tangent per node pair, seam included');
  const tangents = topology.tangents.map((selector, index) =>
    selectTangent(at(nodes, index), at(nodes, (index + 1) % count), selector)
  );
  const primitives: Primitive[] = [];
  for (let index = 0; index < count; index += 1) {
    const tangent = at(tangents, index);
    const next = (index + 1) % count;
    primitives.push({
      type: 'line',
      fromNode: at(nodes, index).id,
      toNode: at(nodes, next).id,
      start: tangent.pointA,
      end: tangent.pointB,
      length: distance(tangent.pointA, tangent.pointB)
    });
    const node = at(nodes, next);
    if (node.radius_mm > 0) {
      const arcTopology = topology.arcsByNode[node.id];
      if (!arcTopology) throw new Error(`Missing wrap direction for ${node.id}`);
      const arc = makeArc(node.center_mm, node.radius_mm, tangent.pointB, at(tangents, next).pointA, arcTopology.direction);
      arc.node = node.id;
      primitives.push(arc);
    }
  }
  const totalLength = primitives.reduce((sum, primitive) => sum + primitive.length, 0);
  return {nodes, tangents, primitives, totalLength};
}

export function samplePath(path: BeltPath, targetSpacingMm = 2): PathSample[] {
  const points: PathSample[] = [];
  let distanceAlong = 0;
  for (let primitiveIndex = 0; primitiveIndex < path.primitives.length; primitiveIndex += 1) {
    const primitive = at(path.primitives, primitiveIndex);
    const steps = Math.max(1, Math.ceil(primitive.length / targetSpacingMm));
    for (let step = primitiveIndex === 0 ? 0 : 1; step <= steps; step += 1) {
      const t = step / steps;
      const point = samplePrimitive(primitive, t);
      const previous = points[points.length - 1];
      if (previous) distanceAlong += distance(previous.point, point);
      points.push({point, distanceAlong, primitiveIndex, t});
    }
  }
  return points;
}

export interface GroundTruthValidation<N extends PathNode = PathNode> {
  path: BeltPath<N>;
  topology: Topology;
  sampleCount: number;
  maxDeviationMm: number;
  rmsDeviationMm: number;
  continuityMaxMm: number;
  tangentFitMaxMm: number;
  arcFitMaxMm: number;
}

export interface MeasuredGroundTruth<N extends PathNode = PathNode> extends GroundTruth<N> {
  spans: Required<ObservedSpan>[];
  arcs: Required<ObservedArc>[];
}

export function validateAgainstGroundTruth<N extends PathNode>(groundTruth: MeasuredGroundTruth<N>,
  topology: Topology = deriveTopology(groundTruth)): GroundTruthValidation<N> {
  const path = buildPath(groundTruth.nodes, topology);
  const generatedLines = path.primitives.filter((primitive) => primitive.type === 'line');
  const generatedArcs = path.primitives.filter((primitive) => primitive.type === 'arc');
  const deviations: number[] = [];
  const sampleTs = [0, 0.5, 1];

  groundTruth.spans.forEach((observed, index) => {
    [observed.start_mm, observed.mid_mm, observed.end_mm].forEach((point, sampleIndex) => {
      deviations.push(distance(point, samplePrimitive(at(generatedLines, index), at(sampleTs, sampleIndex))));
    });
  });
  groundTruth.arcs.forEach((observed, index) => {
    [observed.start_mm, observed.mid_mm, observed.end_mm].forEach((point, sampleIndex) => {
      deviations.push(distance(point, samplePrimitive(at(generatedArcs, index), at(sampleTs, sampleIndex))));
    });
  });

  let continuityMaxMm = 0;
  for (let index = 1; index < path.primitives.length; index += 1) {
    continuityMaxMm = Math.max(
      continuityMaxMm,
      distance(at(path.primitives, index - 1).end, at(path.primitives, index).start)
    );
  }
  const maxDeviationMm = Math.max(...deviations);
  const rmsDeviationMm = Math.sqrt(deviations.reduce((sum, value) => sum + value * value, 0) / deviations.length);
  return {
    path,
    topology,
    sampleCount: deviations.length,
    maxDeviationMm,
    rmsDeviationMm,
    continuityMaxMm,
    tangentFitMaxMm: Math.max(...topology.tangents.map((entry) => entry.fitErrorMm)),
    arcFitMaxMm: Math.max(...Object.values(topology.arcsByNode).map((entry) => entry.fitErrorMm))
  };
}

export interface OmittedNodePath<N extends PathNode> {
  path: BeltPath<N>;
  nodes: N[];
  topology: Topology;
  removedNode: N;
  directTangentFitMm: number;
}

export function buildPathWithoutNode<N extends PathNode>(nodes: N[], topology: Topology, nodeId: string): OmittedNodePath<N> {
  const removedIndex = nodes.findIndex((node) => node.id === nodeId);
  if (removedIndex <= 0 || removedIndex >= nodes.length - 1) {
    throw new Error('Only an interior path node can be omitted');
  }
  const previousNode = at(nodes, removedIndex - 1);
  const removedNode = at(nodes, removedIndex);
  const nextNode = at(nodes, removedIndex + 1);
  const incoming = selectTangent(previousNode, removedNode, at(topology.tangents, removedIndex - 1));
  const outgoing = selectTangent(removedNode, nextNode, at(topology.tangents, removedIndex));
  let direct: (TangentCandidate & {fitErrorMm: number}) | null = null;
  for (const candidate of tangentCandidates(previousNode, nextNode)) {
    const fitErrorMm = Math.max(
      distance(candidate.pointA, incoming.pointA),
      distance(candidate.pointB, outgoing.pointB)
    );
    if (!direct || fitErrorMm < direct.fitErrorMm) direct = {...candidate, fitErrorMm};
  }
  if (!direct) throw new Error('No direct tangent exists around the omitted node');

  const filteredNodes = nodes.filter((_node, index) => index !== removedIndex);
  const tangents: TangentSelector[] = [];
  for (let index = 0; index < filteredNodes.length - 1; index += 1) {
    if (index < removedIndex - 1) tangents.push({...at(topology.tangents, index)});
    else if (index === removedIndex - 1) {
      tangents.push({
        signA: direct.signA,
        signB: direct.signB,
        branch: direct.branch,
        fitErrorMm: direct.fitErrorMm
      });
    } else tangents.push({...at(topology.tangents, index + 1)});
  }
  const arcsByNode: Record<string, ArcFit> = {};
  for (const [id, value] of Object.entries(topology.arcsByNode)) {
    if (id !== nodeId) arcsByNode[id] = {...value};
  }
  const filteredTopology = {tangents, arcsByNode};
  return {
    path: buildPath(filteredNodes, filteredTopology),
    nodes: filteredNodes,
    topology: filteredTopology,
    removedNode,
    directTangentFitMm: direct.fitErrorMm
  };
}

export function pointAtDistance(path: BeltPath, requestedDistance: number): PathSample {
  const target = Math.max(0, Math.min(path.totalLength, requestedDistance));
  let accumulated = 0;
  for (let index = 0; index < path.primitives.length; index += 1) {
    const primitive = at(path.primitives, index);
    const end = accumulated + primitive.length;
    if (target <= end || index === path.primitives.length - 1) {
      const t = primitive.length > EPSILON ? (target - accumulated) / primitive.length : 0;
      return {
        point: samplePrimitive(primitive, Math.max(0, Math.min(1, t))),
        distanceAlong: target,
        primitiveIndex: index,
        t: Math.max(0, Math.min(1, t))
      };
    }
    accumulated = end;
  }
  throw new Error('Path has no primitives');
}

export function frameAtDistance(path: BeltPath, requestedDistance: number): PathSample & {tangent: Vec2; normal: Vec2} {
  const sample = pointAtDistance(path, requestedDistance);
  const tangent = primitiveTangent(at(path.primitives, sample.primitiveIndex), sample.t);
  return {...sample, tangent, normal: [-tangent[1], tangent[0]]};
}

export function samplePathPrefix(path: BeltPath, requestedDistance: number, targetSpacingMm = 2): PathSample[] {
  const limit = Math.max(0, Math.min(path.totalLength, requestedDistance));
  if (limit <= EPSILON) return [pointAtDistance(path, 0)];
  const points: PathSample[] = [];
  let accumulated = 0;
  for (let primitiveIndex = 0; primitiveIndex < path.primitives.length; primitiveIndex += 1) {
    const primitive = at(path.primitives, primitiveIndex);
    const remaining = limit - accumulated;
    if (remaining <= EPSILON) break;
    const taken = Math.min(primitive.length, remaining);
    const steps = Math.max(1, Math.ceil(taken / targetSpacingMm));
    for (let step = primitiveIndex === 0 ? 0 : 1; step <= steps; step += 1) {
      const localDistance = taken * (step / steps);
      const t = primitive.length > EPSILON ? localDistance / primitive.length : 0;
      points.push({
        point: samplePrimitive(primitive, t),
        distanceAlong: accumulated + localDistance,
        primitiveIndex,
        t
      });
    }
    accumulated += taken;
    if (taken < primitive.length - EPSILON) break;
  }
  return points;
}

function resamplePath(path: BeltPath, count: number, requestedDistance = path.totalLength): PathSample[] {
  const limit = Math.max(0, Math.min(path.totalLength, requestedDistance));
  const sampleCount = Math.max(2, Math.floor(count));
  return Array.from({length: sampleCount}, (_value, index) =>
    pointAtDistance(path, limit * (index / (sampleCount - 1)))
  );
}

export const SmartBeltSolver = {
  primitiveTangent,
  frameAtDistance,
  TAU,
  tangentCandidates,
  deriveTopology,
  buildPath,
  buildPathWithoutNode,
  pointAtDistance,
  samplePath,
  samplePathPrefix,
  resamplePath,
  samplePrimitive,
  validateAgainstGroundTruth,
  distance
};
