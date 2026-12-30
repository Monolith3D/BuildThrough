import { at } from '../checked.js';

export type Vec2 = [number, number];
export type WrapDirection = 'ccw' | 'cw';
export interface PathNode {
  id: string;
  center_mm: Vec2;
  radius_mm: number;
  tensioner?: boolean
}
interface TangentCandidate {
  signA: number;
  signB: number;
  branch: number;
  pointA: Vec2;
  pointB: Vec2
}
interface TangentSelector {
  signA: number;
  signB: number;
  branch: number;
  fitErrorMm: number
}
export interface ArcFit { direction: WrapDirection; fitErrorMm: number }
export interface Topology { tangents: TangentSelector[]; arcsByNode: Record<string, ArcFit> }
export interface LinePrimitive {
  type: 'line';
  fromNode: string;
  toNode: string;
  start: Vec2;
  end: Vec2;
  length: number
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
  node?: string
}
export type Primitive = LinePrimitive | ArcPrimitive;
export interface BeltPath<N extends PathNode = PathNode> {
  nodes: N[];
  tangents: TangentCandidate[];
  primitives: Primitive[];
  totalLength: number
}
interface ObservedSpan { start_mm: Vec2; mid_mm?: Vec2; end_mm: Vec2 }
interface ObservedArc {
  node: string;
  start_mm?: Vec2;
  mid_mm: Vec2;
  end_mm?: Vec2
}
interface GroundTruth<N extends PathNode = PathNode> { nodes: N[]; spans: ObservedSpan[]; arcs: ObservedArc[] }
export interface PathSample {
  point: Vec2;
  distanceAlong: number;
  primitiveIndex: number;
  t: number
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
  arcs: Required<ObservedArc>[]
}
export interface OmittedNodePath<N extends PathNode> {
  path: BeltPath<N>;
  nodes: N[];
  topology: Topology;
  removedNode: N;
  directTangentFitMm: number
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
const clamp = (value: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, value));

function tangentCandidates(nodeA: PathNode, nodeB: PathNode): TangentCandidate[] {
  const { center_mm: centerA, radius_mm: radiusA } = nodeA;
  const { center_mm: centerB, radius_mm: radiusB } = nodeB;
  const delta = sub(centerB, centerA), centerDistance = length(delta);
  if (centerDistance < EPSILON) throw new Error(`Coincident path nodes: ${nodeA.id} and ${nodeB.id}`);
  if (radiusA === 0 && radiusB === 0) return [{ signA: 0, signB: 0, branch: 0, pointA: [...centerA], pointB: [...centerB] }];
  const unit = mul(delta, 1 / centerDistance), side = perpendicular(unit);
  const candidates: TangentCandidate[] = [];
  for (const signA of radiusA === 0 ? [0] : [-1, 1]) {
    for (const signB of radiusB === 0 ? [0] : [-1, 1]) {
      const projection = (signA * radiusA - signB * radiusB) / centerDistance;
      if (Math.abs(projection) > 1 + EPSILON) continue;
      const lateral = Math.sqrt(Math.max(0, 1 - projection * projection));
      for (const branch of [-1, 1]) {
        const normal = add(mul(unit, projection), mul(side, branch * lateral));
        candidates.push({ signA, signB, branch, pointA: add(centerA, mul(normal, signA * radiusA)), pointB: add(centerB, mul(normal, signB * radiusB)) });
      }
    }
  }
  return candidates;
}

function selectTangent(nodeA: PathNode, nodeB: PathNode, selector: TangentSelector): TangentCandidate {
  const candidate = tangentCandidates(nodeA, nodeB).find(e => e.signA === selector.signA && e.signB === selector.signB && e.branch === selector.branch);
  if (!candidate) throw new Error(`Tangent topology became invalid between ${nodeA.id} and ${nodeB.id}`);
  return candidate;
}

function fitTangent(nodeA: PathNode, nodeB: PathNode, observedSpan: ObservedSpan, missingError = `No common tangent exists between ${nodeA.id} and ${nodeB.id}`): TangentCandidate & { fitErrorMm: number } {
  let best: (TangentCandidate & { fitErrorMm: number }) | null = null;
  for (const candidate of tangentCandidates(nodeA, nodeB)) {
    const error = Math.max(distance(candidate.pointA, observedSpan.start_mm), distance(candidate.pointB, observedSpan.end_mm));
    if (!best || error < best.fitErrorMm) best = { ...candidate, fitErrorMm: error };
  }
  if (!best) throw new Error(missingError);
  return best;
}

function makeArc(center: Vec2, radius: number, start: Vec2, end: Vec2, direction: WrapDirection): ArcPrimitive {
  const startAngle = Math.atan2(start[1] - center[1], start[0] - center[0]);
  const endAngle = Math.atan2(end[1] - center[1], end[0] - center[0]);
  const sweep = direction === 'ccw' ? wrapPositive(endAngle - startAngle) : -wrapPositive(startAngle - endAngle);
  return { type: 'arc', center: [...center], radius, start: [...start], end: [...end], startAngle, sweep, direction, length: Math.abs(sweep) * radius };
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
  const ccwError = distance(samplePrimitive(makeArc(node.center_mm, node.radius_mm, start, end, 'ccw'), 0.5), observedMid);
  const cwError = distance(samplePrimitive(makeArc(node.center_mm, node.radius_mm, start, end, 'cw'), 0.5), observedMid);
  return ccwError <= cwError ? { direction: 'ccw', fitErrorMm: ccwError } : { direction: 'cw', fitErrorMm: cwError };
}

export function deriveTopology(groundTruth: GroundTruth): Topology {
  if (groundTruth.spans.length !== groundTruth.nodes.length - 1) throw new Error('Ground truth must contain one observed tangent span per adjacent node pair');
  const fitted = groundTruth.spans.map((span, index) => fitTangent(at(groundTruth.nodes, index), at(groundTruth.nodes, index + 1), span));
  const tangents = fitted.map(({ signA, signB, branch, fitErrorMm }) => ({ signA, signB, branch, fitErrorMm }));
  const arcsByNode: Record<string, ArcFit> = {};
  for (const observedArc of groundTruth.arcs) {
    const nodeIndex = groundTruth.nodes.findIndex(node => node.id === observedArc.node);
    if (nodeIndex <= 0 || nodeIndex >= groundTruth.nodes.length - 1) throw new Error(`Arc references a non-interior node: ${observedArc.node}`);
    arcsByNode[observedArc.node] = fitArcDirection(at(groundTruth.nodes, nodeIndex), at(fitted, nodeIndex - 1).pointB, at(fitted, nodeIndex).pointA, observedArc.mid_mm);
  }
  return { tangents, arcsByNode };
}

function buildPathImpl<N extends PathNode>(nodes: N[], topology: Topology, closed: boolean): BeltPath<N> {
  const count = nodes.length;
  if (closed) {
    if (count < 3) throw new Error('A closed belt needs at least three nodes');
    if (topology.tangents.length !== count) throw new Error('A closed belt needs one tangent per node pair, seam included');
  }
  const tangents = topology.tangents.map((selector, index) => selectTangent(at(nodes, index), at(nodes, (index + 1) % count), selector));
  const primitives: Primitive[] = [];
  for (let index = 0; index < tangents.length; index += 1) {
    const tangent = at(tangents, index), next = (index + 1) % count;
    primitives.push({ type: 'line', fromNode: at(nodes, index).id, toNode: at(nodes, next).id, start: tangent.pointA, end: tangent.pointB, length: distance(tangent.pointA, tangent.pointB) });
    const nextNode = at(nodes, next);
    if ((closed || next < count - 1) && nextNode.radius_mm > 0) {
      const arcTopology = topology.arcsByNode[nextNode.id];
      if (!arcTopology) throw new Error(`Missing wrap direction for ${nextNode.id}`);
      const arc = makeArc(nextNode.center_mm, nextNode.radius_mm, tangent.pointB, at(tangents, next).pointA, arcTopology.direction);
      arc.node = nextNode.id;
      primitives.push(arc);
    }
  }
  return { nodes, tangents, primitives, totalLength: primitives.reduce((sum, primitive) => sum + primitive.length, 0) };
}

export const buildPath = <N extends PathNode>(nodes: N[], topology: Topology): BeltPath<N> => buildPathImpl(nodes, topology, false);
export const buildLoopPath = <N extends PathNode>(nodes: N[], topology: Topology): BeltPath<N> => buildPathImpl(nodes, topology, true);

function wrapAgrees(node: PathNode, point: Vec2, wrap: WrapDirection | null, direction: Vec2): boolean {
  if (node.radius_mm === 0) return wrap === null;
  if (wrap === null) return false;
  const radial = perpendicular(sub(point, node.center_mm));
  const sign = wrap === 'ccw' ? 1 : -1;
  return (direction[0] * radial[0] + direction[1] * radial[1]) * sign > EPSILON;
}

export function tangentFromWraps(nodeA: PathNode, nodeB: PathNode, wrapA: WrapDirection | null, wrapB: WrapDirection | null): TangentSelector {
  const found = new Map<string, TangentCandidate>();
  for (const candidate of tangentCandidates(nodeA, nodeB)) {
    const offset = sub(candidate.pointB, candidate.pointA), span = length(offset);
    if (span < EPSILON) continue;
    const direction = mul(offset, 1 / span);
    if (!wrapAgrees(nodeA, candidate.pointA, wrapA, direction) || !wrapAgrees(nodeB, candidate.pointB, wrapB, direction)) continue;
    found.set([...candidate.pointA, ...candidate.pointB].map(v => v.toFixed(9)).join(','), candidate);
  }
  if (found.size !== 1) throw new Error(`Wrap senses ${String(wrapA)}/${String(wrapB)} between ${nodeA.id} and ${nodeB.id} name ${found.size} common tangents, not one`);
  const { signA, signB, branch } = at([...found.values()], 0);
  return { signA, signB, branch, fitErrorMm: 0 };
}

export function samplePath(path: BeltPath, targetSpacingMm = 2): PathSample[] {
  const points: PathSample[] = [];
  let distanceAlong = 0;
  path.primitives.forEach((primitive, primitiveIndex) => {
    const steps = Math.max(1, Math.ceil(primitive.length / targetSpacingMm));
    for (let step = primitiveIndex === 0 ? 0 : 1; step <= steps; step += 1) {
      const t = step / steps;
      const point = samplePrimitive(primitive, t);
      const previous = points[points.length - 1];
      if (previous) distanceAlong += distance(previous.point, point);
      points.push({ point, distanceAlong, primitiveIndex, t });
    }
  });
  return points;
}

export function validateAgainstGroundTruth<N extends PathNode>(groundTruth: MeasuredGroundTruth<N>, topology: Topology = deriveTopology(groundTruth)): GroundTruthValidation<N> {
  const path = buildPath(groundTruth.nodes, topology);
  const deviations: number[] = [];
  const sampleTs = [0, 0.5, 1];
  for (const [observedList, generated] of [
    [groundTruth.spans, path.primitives.filter(p => p.type === 'line')],
    [groundTruth.arcs, path.primitives.filter(p => p.type === 'arc')]
  ] as [readonly Required<ObservedSpan>[], readonly Primitive[]][]) {
    observedList.forEach((observed, index) => {
      [observed.start_mm, observed.mid_mm, observed.end_mm].forEach((point, sampleIndex) => {
        deviations.push(distance(point, samplePrimitive(at(generated, index), at(sampleTs, sampleIndex))));
      });
    });
  }
  let continuityMaxMm = 0;
  for (let index = 1; index < path.primitives.length; index += 1) {
    continuityMaxMm = Math.max(continuityMaxMm, distance(at(path.primitives, index - 1).end, at(path.primitives, index).start));
  }
  return {
    path, topology, sampleCount: deviations.length, maxDeviationMm: Math.max(...deviations),
    rmsDeviationMm: Math.sqrt(deviations.reduce((sum, value) => sum + value * value, 0) / deviations.length),
    continuityMaxMm,
    tangentFitMaxMm: Math.max(...topology.tangents.map(e => e.fitErrorMm)),
    arcFitMaxMm: Math.max(...Object.values(topology.arcsByNode).map(e => e.fitErrorMm))
  };
}

export function buildPathWithoutNode<N extends PathNode>(nodes: N[], topology: Topology, nodeId: string): OmittedNodePath<N> {
  const removedIndex = nodes.findIndex(node => node.id === nodeId);
  if (removedIndex <= 0 || removedIndex >= nodes.length - 1) throw new Error('Only an interior path node can be omitted');
  const previousNode = at(nodes, removedIndex - 1);
  const removedNode = at(nodes, removedIndex);
  const nextNode = at(nodes, removedIndex + 1);
  const incoming = selectTangent(previousNode, removedNode, at(topology.tangents, removedIndex - 1));
  const outgoing = selectTangent(removedNode, nextNode, at(topology.tangents, removedIndex));
  const direct = fitTangent(previousNode, nextNode, { start_mm: incoming.pointA, end_mm: outgoing.pointB }, 'No direct tangent exists around the omitted node');
  const filteredNodes = nodes.filter((_node, index) => index !== removedIndex);
  const tangents: TangentSelector[] = [
    ...topology.tangents.slice(0, removedIndex - 1).map(t => ({ ...t })),
    { signA: direct.signA, signB: direct.signB, branch: direct.branch, fitErrorMm: direct.fitErrorMm },
    ...topology.tangents.slice(removedIndex + 1).map(t => ({ ...t }))
  ];
  const arcsByNode = Object.fromEntries(Object.entries(topology.arcsByNode).filter(([id]) => id !== nodeId).map(([id, value]) => [id, { ...value }]));
  const filteredTopology = { tangents, arcsByNode };
  return { path: buildPath(filteredNodes, filteredTopology), nodes: filteredNodes, topology: filteredTopology, removedNode, directTangentFitMm: direct.fitErrorMm };
}

export function pointAtDistance(path: BeltPath, requestedDistance: number): PathSample {
  const target = clamp(requestedDistance, 0, path.totalLength);
  let accumulated = 0;
  for (let index = 0; index < path.primitives.length; index += 1) {
    const primitive = at(path.primitives, index);
    const end = accumulated + primitive.length;
    if (target <= end || index === path.primitives.length - 1) {
      const t = clamp(primitive.length > EPSILON ? (target - accumulated) / primitive.length : 0, 0, 1);
      return { point: samplePrimitive(primitive, t), distanceAlong: target, primitiveIndex: index, t };
    }
    accumulated = end;
  }
  throw new Error('Path has no primitives');
}

export function frameAtDistance(path: BeltPath, requestedDistance: number): PathSample & { tangent: Vec2; normal: Vec2 } {
  const sample = pointAtDistance(path, requestedDistance);
  const tangent = primitiveTangent(at(path.primitives, sample.primitiveIndex), sample.t);
  return { ...sample, tangent, normal: perpendicular(tangent) };
}

export function samplePathPrefix(path: BeltPath, requestedDistance: number, targetSpacingMm = 2, straightSpacingMm = targetSpacingMm): PathSample[] {
  const limit = clamp(requestedDistance, 0, path.totalLength);
  if (limit <= EPSILON) return [pointAtDistance(path, 0)];
  const points: PathSample[] = [];
  let accumulated = 0;
  for (let primitiveIndex = 0; primitiveIndex < path.primitives.length; primitiveIndex += 1) {
    const primitive = at(path.primitives, primitiveIndex);
    const remaining = limit - accumulated;
    if (remaining <= EPSILON) break;
    const taken = Math.min(primitive.length, remaining);
    const steps = Math.max(1, Math.ceil(taken / (primitive.type === 'line' ? straightSpacingMm : targetSpacingMm)));
    for (let step = primitiveIndex === 0 ? 0 : 1; step <= steps; step += 1) {
      const localDistance = taken * (step / steps);
      const t = primitive.length > EPSILON ? localDistance / primitive.length : 0;
      points.push({ point: samplePrimitive(primitive, t), distanceAlong: accumulated + localDistance, primitiveIndex, t });
    }
    accumulated += taken;
    if (taken < primitive.length - EPSILON) break;
  }
  return points;
}

function resamplePath(path: BeltPath, count: number, requestedDistance = path.totalLength): PathSample[] {
  const limit = clamp(requestedDistance, 0, path.totalLength);
  const sampleCount = Math.max(2, Math.floor(count));
  return Array.from({ length: sampleCount }, (_value, index) => pointAtDistance(path, limit * (index / (sampleCount - 1))));
}

export function sampleBeltAtDistance<S extends { point: Vec2; distanceAlong: number }>(
  samples: readonly S[], requestedDistance: number
): { point: Vec2; tangent: Vec2; normal: Vec2; distanceAlong: number; a: S; b: S; t: number } {
  const distanceAlong = clamp(requestedDistance, 0, at(samples, samples.length - 1).distanceAlong);
  let low = 0, high = samples.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (at(samples, mid).distanceAlong < distanceAlong) low = mid + 1; else high = mid;
  }
  const a = at(samples, Math.max(0, low - 1)), b = at(samples, low);
  const t = b.distanceAlong === a.distanceAlong ? 0 : (distanceAlong - a.distanceAlong) / (b.distanceAlong - a.distanceAlong);
  const dx = b.point[0] - a.point[0];
  const dy = b.point[1] - a.point[1];
  const magnitude = Math.hypot(dx, dy) || 1;
  const tangent: Vec2 = [dx / magnitude, dy / magnitude];
  return { point: [a.point[0] + dx * t, a.point[1] + dy * t], tangent, normal: perpendicular(tangent), distanceAlong, a, b, t };
}

export function stepBeltTeeth<T extends object>(
  samples: readonly { distanceAlong: number }[], visibleLength: number | undefined, phase: number, pitch: number, atDistance: (distance: number) => T
): Array<T & { index: number; materialDistance: number }> {
  const total = at(samples, samples.length - 1).distanceAlong;
  const limit = clamp(visibleLength === undefined ? total : visibleLength, 0, total);
  const count = limit < phase ? 0 : Math.floor((limit - phase) / pitch) + 1;
  return Array.from({ length: count }, (_, index) => {
    const materialDistance = phase + index * pitch;
    return { index, materialDistance, ...atDistance(materialDistance) };
  });
}

export const SmartBeltSolver = {
  primitiveTangent, frameAtDistance, TAU, tangentCandidates, deriveTopology, buildPath, buildPathWithoutNode,
  pointAtDistance, samplePath, samplePathPrefix, resamplePath, samplePrimitive, validateAgainstGroundTruth, distance
};
