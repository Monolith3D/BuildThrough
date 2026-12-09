import { at } from '../checked.js';
import { SmartBeltSolver as solver } from './path_solver.js';
import type { BeltPath, PathNode, Primitive, Topology, Vec2 } from './path_solver.js';
import { GT2_PROFILE } from './xy_belt_data.js';

export interface ZBeltSpec {
  readonly outerRadius: number;
  readonly innerRadius: number;
  readonly radius: number;
  readonly lowerY: number;
  readonly upperY: number;
  readonly sourceHalfSeparation: number;
  readonly travel: number;
  readonly entryDrop: number;
  readonly width: number;
  readonly thickness: number;
  readonly backingDepth: number;
  readonly toothDepth: number;
  readonly toothPitch: number;
  readonly toothPhase: number;
  readonly straightWindow: number;
  readonly lowerDropSearchMax: number;
  readonly upperReturnDrop: number;
  readonly clampX: number;
  readonly clampEnd: number;
  readonly endGap: number;
  readonly sampleSpacing: number;
  readonly renderTolerance: number;
  readonly threadPhaseEnd: number;
  readonly clampPhaseEnd: number;
  readonly lowerPhaseEnd: number;
  readonly [key: string]: number;
}

interface ZStation {
  primitiveIndex: number;
  t: number;
  point: Vec2;
}

export interface ZSample {
  point: Vec2;
  distanceAlong: number;
  primitiveIndex: number;
  t: number;
  foot?: boolean;
}

export interface SlotLoop {
  psi: number;
  leg: number;
}

export interface ZPose {
  path: BeltPath;
  samples: ZSample[];
  readonly guideSamples: ZSample[];
  lowerDrop: number;
  lowerY: number;
  middleAmplitude: number;
  middleLoop: SlotLoop | null;
  middleSlack: number;
  amplitude: number;
  fullAmplitude: number;
  bendScale: number;
  entryDrop: number;
  threaded: number;
  closure: number;
  travel: number;
  station: ZStation;
  endpoint: Vec2;
  materialLength: number;
  length: number;
  slack: number;
  baselineLength: number;
  separation: number;
}

interface ZPointAt {
  point: Vec2;
  tangent: Vec2;
  normal: Vec2;
  distanceAlong: number;
  primitiveIndex: number;
}

interface ZTooth extends ZPointAt {
  index: number;
  materialDistance: number;
}

type ZPhase = 'thread' | 'clamp' | 'lower' | 'reset' | 'complete';

interface ZFrame {
  progress: number;
  threaded: number;
  closure: number;
  travel: number;
  phase: ZPhase;
}

export interface ZBeltModelApi {
  spec: ZBeltSpec;
  topology: Topology;
  nodes(travel?: number, entryDrop?: number, lowerDrop?: number): PathNode[];
  pose(travel?: number, bendScale?: number, entryDrop?: number, threaded?: number, closure?: number): ZPose;
  prefix(samples: ZSample[], fraction: number): (ZSample | ZPointAt)[];
  pointAt(samples: ZSample[], distance: number, path?: BeltPath): ZPointAt;
  teeth(samples: ZSample[], visibleLength?: number, path?: BeltPath): ZTooth[];
  renderSamples(samples: ZSample[], tolerance?: number): ZSample[];
  progressThrough(primitiveIndex: number, entryDrop?: number): number;
  progressInto(primitiveIndex: number, distanceInto: number, entryDrop?: number): number;
  progressShortOf(primitiveIndex: number, distanceBefore: number, entryDrop?: number): number;
  frame(progress: number): ZFrame;
  materialLength: number;
  referenceStation(threaded: number, entryDrop?: number, travel?: number): ZStation;
  solveSlot(excess: number): SlotLoop | null;
  slotExcess(loop: SlotLoop): number;
  slotHalfSpan(loop: SlotLoop): number;
  slotDepth(loop: SlotLoop): number;
  slotSamples(x: number, loop: SlotLoop): ZRow[];
  withSpec(overrides: Readonly<Record<string, number>>): ZBeltModelApi;
}

interface ZRow {
  point: Vec2;
  primitiveIndex: number;
  t: number;
  foot?: boolean;
}

const last = <T>(rows: readonly T[]): T => rows.at(-1) as T;

function createZBeltModel(overrides?: Readonly<Record<string, number>> | null): ZBeltModelApi {
  const spec: ZBeltSpec = Object.freeze(Object.assign({
    outerRadius: 6.74,
    innerRadius: 5.36,
    radius: 6.74,
    lowerY: -212.586887,
    upperY: 212.586887,
    sourceHalfSeparation: 54.791373,
    travel: 50,
    entryDrop: 50,
    width: 9,
    thickness: GT2_PROFILE.thicknessMm,
    backingDepth: GT2_PROFILE.backingDepthMm,
    toothDepth: GT2_PROFILE.toothDepthMm,
    toothPitch: GT2_PROFILE.pitchMm,
    toothPhase: 1,
    straightWindow: 20,
    lowerDropSearchMax: 1400,
    upperReturnDrop: 50,
    clampX: -6.74,
    clampEnd: 2,
    endGap: 4,
    sampleSpacing: 0.75,
    renderTolerance: 0.1,
    threadPhaseEnd: 0.68,
    clampPhaseEnd: 0.74,
    lowerPhaseEnd: 0.87
  }, overrides || {}));

  const clamp = (n: number, a: number, b: number): number => Math.min(b, Math.max(a, n));
  const smooth = (t: number): number => t * t * (3 - 2 * t);

  function nodes(travel = 0, entryDrop = 0, lowerDrop = 0): PathNode[] {
    return [
      { id: 'anchor', center_mm: [spec.clampX, -spec.clampEnd - entryDrop], radius_mm: 0 },
      { id: 'lower', center_mm: [0, spec.lowerY - lowerDrop], radius_mm: spec.outerRadius },
      { id: 'upper', center_mm: [0, spec.upperY + travel], radius_mm: spec.outerRadius },
      { id: 'return', center_mm: [spec.clampX, spec.clampEnd], radius_mm: 0 }
    ];
  }

  const baseNodes = nodes(0);
  const observations = [
    { start_mm: [spec.clampX, -spec.clampEnd] as Vec2, end_mm: [spec.clampX, spec.lowerY] as Vec2 },
    { start_mm: [spec.outerRadius, spec.lowerY] as Vec2, end_mm: [spec.outerRadius, spec.upperY] as Vec2 },
    { start_mm: [spec.clampX, spec.upperY] as Vec2, end_mm: [spec.clampX, spec.clampEnd] as Vec2 }
  ];
  const topology = solver.deriveTopology({
    nodes: baseNodes,
    spans: observations,
    arcs: [
      { node: 'lower', mid_mm: [0, spec.lowerY - spec.outerRadius] },
      { node: 'upper', mid_mm: [0, spec.upperY + spec.outerRadius] }
    ]
  });

  function measure(points: readonly ZRow[]): ZSample[] {
    let length = 0;
    return points.map((point, index) => {
      if (index) length += solver.distance(at(points, index - 1).point, point.point);
      return { ...point, distanceAlong: length };
    });
  }

  function trimPrimitive(primitive: Primitive, t: number): Primitive {
    t = clamp(t, 0, 1);
    const end = solver.samplePrimitive(primitive, t);
    if (primitive.type === 'line') {
      return { ...primitive, end, length: primitive.length * t };
    }
    return {
      ...primitive,
      end,
      sweep: primitive.sweep * t,
      length: primitive.length * t
    };
  }

  function trimPath(path: BeltPath, station: { primitiveIndex: number; t: number }): BeltPath {
    const primitives = path.primitives.slice(0, station.primitiveIndex);
    if (station.t > 1e-10) primitives.push(trimPrimitive(at(path.primitives, station.primitiveIndex), station.t));
    return {
      ...path,
      primitives,
      totalLength: primitives.reduce((sum, primitive) => sum + primitive.length, 0)
    };
  }

  function referenceStation(threaded: number, entryDrop = 0, travel: number = spec.travel): ZStation {
    const path = solver.buildPath(nodes(travel, entryDrop, 0), topology);
    const target = clamp(threaded, 0, 1) * path.totalLength;
    let traversed = 0;
    for (let primitiveIndex = 0; primitiveIndex < path.primitives.length; primitiveIndex++) {
      const primitive = at(path.primitives, primitiveIndex);
      if (target <= traversed + primitive.length || primitiveIndex === path.primitives.length - 1) {
        const t = primitive.length ? clamp((target - traversed) / primitive.length, 0, 1) : 0;
        return {
          primitiveIndex,
          t,
          point: solver.samplePrimitive(primitive, t)
        };
      }
      traversed += primitive.length;
    }
    const primitiveIndex = path.primitives.length - 1;
    return { primitiveIndex, t: 1, point: [...at(path.primitives, primitiveIndex).end] };
  }

  function stationForPath(path: BeltPath, routeTarget: ZStation): { primitiveIndex: number; t: number } {
    const primitive = at(path.primitives, routeTarget.primitiveIndex);
    if (primitive.type === 'arc') return { primitiveIndex: routeTarget.primitiveIndex, t: routeTarget.t };
    const dx = primitive.end[0] - primitive.start[0];
    const dy = primitive.end[1] - primitive.start[1];
    const denominator = dx * dx + dy * dy || 1;
    const t = ((routeTarget.point[0] - primitive.start[0]) * dx + (routeTarget.point[1] - primitive.start[1]) * dy) / denominator;
    return { primitiveIndex: routeTarget.primitiveIndex, t: clamp(t, 0, 1) };
  }

  function sampledTrimmedPath(travel: number, entryDrop: number, lowerDrop: number, routeTarget: ZStation): { path: BeltPath; samples: ZSample[] } {
    const complete = solver.buildPath(nodes(travel, entryDrop, lowerDrop), topology);
    const path = trimPath(complete, stationForPath(complete, routeTarget));
    return { path, samples: measure(solver.samplePath(path, spec.sampleSpacing)) };
  }

  function solveThreadingDrop(travel: number, entryDrop: number, routeTarget: ZStation, targetLength: number): number {
    let low = 0;
    let high = spec.lowerDropSearchMax;
    const lengthAt = (drop: number): number => last(sampledTrimmedPath(travel, entryDrop, drop, routeTarget).samples).distanceAlong;
    if (lengthAt(high) < targetLength) throw new Error('The lower sag search range cannot store the material belt length.');
    for (let index = 0; index < 42; index++) {
      const mid = (low + high) / 2;
      if (lengthAt(mid) < targetLength) low = mid;
      else high = mid;
    }
    return (low + high) / 2;
  }

  function appendSample(rows: ZRow[], point: Vec2, primitiveIndex: number, t: number): void {
    const previous = rows.at(-1);
    if (previous && solver.distance(previous.point, point) < 1e-10) return;
    rows.push({ point, primitiveIndex, t });
  }

  function markFoot(rows: ZRow[]): void {
    const row = rows.at(-1);
    if (row) row.foot = true;
  }

  function appendLine(rows: ZRow[], start: Vec2, end: Vec2, primitiveIndex: number, t0 = 0, t1 = 1): void {
    const length = solver.distance(start, end);
    const steps = Math.max(1, Math.ceil(length / spec.sampleSpacing));
    for (let index = 0; index <= steps; index++) {
      const t = index / steps;
      appendSample(rows, [
        start[0] + (end[0] - start[0]) * t,
        start[1] + (end[1] - start[1]) * t
      ], primitiveIndex, t0 + (t1 - t0) * t);
    }
  }

  function cubicPoint(start: Vec2, control1: Vec2, control2: Vec2, end: Vec2, t: number): Vec2 {
    const u = 1 - t;
    const a = u * u * u;
    const b = 3 * u * u * t;
    const c = 3 * u * t * t;
    const d = t * t * t;
    return [
      a * start[0] + b * control1[0] + c * control2[0] + d * end[0],
      a * start[1] + b * control1[1] + c * control2[1] + d * end[1]
    ];
  }

  function appendMiddleCurve(rows: ZRow[], x: number, amplitude: number, primitiveIndex: number): void {
    const half = spec.straightWindow / 2;
    const start: Vec2 = [x, -half];
    const end: Vec2 = [x, half];
    const control1: Vec2 = [x + amplitude, -half];
    const control2: Vec2 = [x + amplitude, half];
    const estimate = spec.straightWindow + amplitude * 2;
    const steps = Math.max(16, Math.ceil(estimate / spec.sampleSpacing));
    for (let index = 0; index <= steps; index++) {
      const t = index / steps;
      appendSample(rows, cubicPoint(start, control1, control2, end, t), primitiveIndex, t);
    }
  }

  const HALF_PI = Math.PI / 2;

  function arcSteps(radius: number, sweep: number): number {
    return Math.max(1, Math.ceil(Math.abs(sweep) * radius / spec.sampleSpacing));
  }

  function chordedArcLength(radius: number, sweep: number, steps: number): number {
    return steps * 2 * radius * Math.sin(Math.abs(sweep) / (2 * steps));
  }

  function slotHalfSpan(loop: SlotLoop): number {
    const radius = spec.outerRadius;
    return 2 * radius * Math.sin(loop.psi) + loop.leg * Math.cos(loop.psi);
  }

  function slotDepth(loop: SlotLoop): number {
    const radius = spec.outerRadius;
    return 2 * radius * (1 - Math.cos(loop.psi)) + loop.leg * Math.sin(loop.psi);
  }

  function slotExcess(loop: SlotLoop): number {
    const radius = spec.outerRadius, psi = loop.psi, leg = loop.leg;
    if (psi <= 0) return 0;
    const foot = chordedArcLength(radius, psi, arcSteps(radius, psi));
    const tip = chordedArcLength(radius, 2 * psi, arcSteps(radius, 2 * psi));
    return 2 * foot + tip + 2 * leg - 2 * slotHalfSpan({ psi, leg });
  }

  function solveSlot(excess: number): SlotLoop | null {
    if (!(excess > 0)) return null;
    const closed = slotExcess({ psi: HALF_PI, leg: 0 });
    if (excess >= closed) return { psi: HALF_PI, leg: (excess - closed) / 2 };
    let low = 0, high = HALF_PI;
    for (let index = 0; index < 40; index++) {
      const mid = (low + high) / 2;
      if (slotExcess({ psi: mid, leg: 0 }) < excess) low = mid;
      else high = mid;
    }
    return { psi: (low + high) / 2, leg: 0 };
  }

  function appendTurn(rows: ZRow[], from: Vec2, alphaFrom: number, alphaTo: number, right: boolean,
    primitiveIndex: number, t0: number, t1: number): Vec2 {
    const radius = spec.outerRadius;
    const sign = right ? 1 : -1;
    const center: Vec2 = [from[0] + sign * radius * Math.cos(alphaFrom), from[1] - sign * radius * Math.sin(alphaFrom)];
    const steps = arcSteps(radius, alphaTo - alphaFrom);
    let point = from;
    for (let index = 1; index <= steps; index++) {
      const alpha = alphaFrom + (alphaTo - alphaFrom) * (index / steps);
      point = [center[0] - sign * radius * Math.cos(alpha), center[1] + sign * radius * Math.sin(alpha)];
      appendSample(rows, point, primitiveIndex, t0 + (t1 - t0) * (index / steps));
    }
    return point;
  }

  function appendStraight(rows: ZRow[], from: Vec2, alpha: number, length: number,
    primitiveIndex: number, t0: number, t1: number): Vec2 {
    if (!(length > 0)) return from;
    const steps = Math.max(1, Math.ceil(length / spec.sampleSpacing));
    let point = from;
    for (let index = 1; index <= steps; index++) {
      const along = length * (index / steps);
      point = [from[0] + Math.sin(alpha) * along, from[1] + Math.cos(alpha) * along];
      appendSample(rows, point, primitiveIndex, t0 + (t1 - t0) * (index / steps));
    }
    return point;
  }

  function appendSlotLoop(rows: ZRow[], x: number, loop: SlotLoop, primitiveIndex: number): void {
    const psi = loop.psi, leg = loop.leg, span = slotHalfSpan(loop);
    let point: Vec2 = [x, -span];
    appendSample(rows, point, primitiveIndex, 0);
    point = appendTurn(rows, point, 0, psi, true, primitiveIndex, 0, 0.15);
    point = appendStraight(rows, point, psi, leg, primitiveIndex, 0.15, 0.35);
    point = appendTurn(rows, point, psi, -psi, false, primitiveIndex, 0.35, 0.65);
    point = appendStraight(rows, point, -psi, leg, primitiveIndex, 0.65, 0.85);
    appendTurn(rows, point, -psi, 0, true, primitiveIndex, 0.85, 1);
  }

  function samplePathWithMiddle(path: BeltPath, loop: SlotLoop | null): ZSample[] {
    const rows: ZRow[] = [];
    const span = loop ? slotHalfSpan(loop) : spec.straightWindow / 2;
    for (let primitiveIndex = 0; primitiveIndex < path.primitives.length; primitiveIndex++) {
      const primitive = at(path.primitives, primitiveIndex);
      if (primitiveIndex === 2 && primitive.type === 'line' && primitive.start[1] < -span && primitive.end[1] > span) {
        const x = primitive.start[0];
        appendLine(rows, primitive.start, [x, -span], primitiveIndex, 0, 0.48);
        markFoot(rows);
        if (loop) appendSlotLoop(rows, x, loop, primitiveIndex);
        else appendMiddleCurve(rows, x, 0, primitiveIndex);
        markFoot(rows);
        appendLine(rows, [x, span], primitive.end, primitiveIndex, 0.52, 1);
      } else {
        const steps = Math.max(1, Math.ceil(primitive.length / spec.sampleSpacing));
        for (let index = 0; index <= steps; index++) {
          const t = index / steps;
          appendSample(rows, solver.samplePrimitive(primitive, t), primitiveIndex, t);
        }
      }
    }
    return measure(rows);
  }

  const tautPath = solver.buildPath(nodes(spec.travel, 0, 0), topology);
  const materialLength = last(measure(solver.samplePath(tautPath, spec.sampleSpacing))).distanceAlong;

  function solveMiddle(path: BeltPath): { samples: ZSample[]; loop: SlotLoop | null; amplitude: number; excess: number; baselineLength: number } {
    const baseline = samplePathWithMiddle(path, null);
    const baselineLength = last(baseline).distanceAlong;
    const excess = materialLength - baselineLength;
    if (excess < 1e-7) {
      return { samples: baseline, loop: null, amplitude: 0, excess: Math.max(0, excess), baselineLength };
    }
    const loop = solveSlot(excess);
    if (!loop) throw new Error('The Z belt slack loop has no solution.');
    return {
      samples: samplePathWithMiddle(path, loop),
      loop,
      amplitude: slotDepth(loop),
      excess,
      baselineLength
    };
  }

  function fullLowerDrop(travel = 0, entryDrop = 0): number {
    return solveThreadingDrop(travel, entryDrop, referenceStation(1, entryDrop, travel), materialLength);
  }

  function pose(travel = 0, bendScale = 1, entryDrop = 0, threaded = 1, closure = 1): ZPose {
    travel = clamp(travel, 0, spec.travel);
    bendScale = clamp(bendScale, 0, 1);
    entryDrop = clamp(entryDrop, 0, spec.entryDrop);
    threaded = clamp(threaded, 0.0001, 1);
    closure = clamp(closure, 0, 1);

    let path: BeltPath;
    let samples: ZSample[];
    let lowerDrop: number;
    let middleAmplitude = 0;
    let middleLoop: SlotLoop | null = null;
    let middleSlack = 0;
    let baselineLength: number;
    let station: ZStation;

    if (threaded < 1 - 1e-9) {
      station = referenceStation(threaded, entryDrop, travel);
      lowerDrop = solveThreadingDrop(travel, entryDrop, station, materialLength);
      const routed = sampledTrimmedPath(travel, entryDrop, lowerDrop, station);
      path = routed.path;
      samples = routed.samples;
      baselineLength = last(samples).distanceAlong;
    } else {
      const sagFactor = (1 - closure) * bendScale;
      lowerDrop = sagFactor > 1e-12 ? fullLowerDrop(travel, entryDrop) * sagFactor : 0;
      path = solver.buildPath(nodes(travel, entryDrop, lowerDrop), topology);
      const middle = solveMiddle(path);
      samples = middle.samples;
      middleAmplitude = middle.amplitude;
      middleLoop = middle.loop;
      middleSlack = middle.excess;
      baselineLength = middle.baselineLength;
      station = referenceStation(1, entryDrop, travel);
    }

    const length = last(samples).distanceAlong;
    let guide: ZSample[] | null = null;
    const guideSamples = (): ZSample[] => {
      if (!guide) guide = measure(solver.samplePath(solver.buildPath(nodes(travel, entryDrop, 0), topology), 1.2));
      return guide;
    };
    return {
      path,
      samples,
      get guideSamples() { return guideSamples(); },
      lowerDrop,
      lowerY: spec.lowerY - lowerDrop,
      middleAmplitude,
      middleLoop,
      middleSlack,
      amplitude: middleAmplitude,
      fullAmplitude: middleAmplitude,
      bendScale,
      entryDrop,
      threaded,
      closure,
      travel,
      station,
      endpoint: last(samples).point,
      materialLength,
      length,
      slack: middleSlack,
      baselineLength,
      separation: spec.upperY + travel - spec.lowerY
    };
  }

  function pointAt(samples: ZSample[], distance: number, path?: BeltPath): ZPointAt {
    distance = clamp(distance, 0, last(samples).distanceAlong);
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
    if (path) {
      const arc = path.primitives[b.primitiveIndex];
      if (arc?.type === 'arc' && (a.primitiveIndex === b.primitiveIndex || solver.distance(a.point, arc.start) < 1e-7)) {
        const from = a.primitiveIndex === b.primitiveIndex ? a.t : 0;
        const u = from + (b.t - from) * t;
        const tangent = solver.primitiveTangent(arc, u);
        return {point: solver.samplePrimitive(arc, u), tangent, normal: [-tangent[1], tangent[0]], distanceAlong: distance, primitiveIndex: b.primitiveIndex};
      }
    }
    const point = a.point.map((value, index) => value + (at(b.point, index) - value) * t) as Vec2;
    const dx = b.point[0] - a.point[0];
    const dy = b.point[1] - a.point[1];
    const magnitude = Math.hypot(dx, dy) || 1;
    const tangent: Vec2 = [dx / magnitude, dy / magnitude];
    return {
      point,
      tangent,
      normal: [-tangent[1], tangent[0]],
      distanceAlong: distance,
      primitiveIndex: t < 0.5 ? a.primitiveIndex : b.primitiveIndex
    };
  }

  function prefix(samples: ZSample[], fraction: number): (ZSample | ZPointAt)[] {
    const end = clamp(fraction, 0, 1) * last(samples).distanceAlong;
    if (end <= 0) return [];
    const visible: (ZSample | ZPointAt)[] = samples.filter(point => point.distanceAlong < end);
    visible.push(pointAt(samples, end));
    return visible;
  }

  function pointToSegmentDistance(point: Vec2, start: Vec2, end: Vec2): number {
    const dx = end[0] - start[0];
    const dy = end[1] - start[1];
    const denominator = dx * dx + dy * dy;
    if (!denominator) return solver.distance(point, start);
    const t = clamp(((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / denominator, 0, 1);
    return solver.distance(point, [start[0] + dx * t, start[1] + dy * t]);
  }

  function renderSamples(samples: ZSample[], tolerance: number = spec.renderTolerance): ZSample[] {
    tolerance = Math.max(0.001, tolerance);
    if (samples.length <= 2) return [...samples];
    const mandatory = new Set([0, samples.length - 1]);
    for (let index = 1; index < samples.length; index++) {
      if (at(samples, index).primitiveIndex !== at(samples, index - 1).primitiveIndex) {
        mandatory.add(index - 1);
        mandatory.add(index);
      }
    }
    let footed = false;
    for (let index = 0; index < samples.length; index++) {
      if (at(samples, index).foot) { mandatory.add(index); footed = true; }
    }
    if (!footed) {
      for (const targetY of [-spec.straightWindow / 2, spec.straightWindow / 2]) {
        let bestIndex = -1;
        let bestError = Infinity;
        for (let index = 0; index < samples.length; index++) {
          if (at(samples, index).primitiveIndex !== 2) continue;
          const error = Math.abs(at(samples, index).point[1] - targetY);
          if (error < bestError) {
            bestError = error;
            bestIndex = index;
          }
        }
        if (bestIndex >= 0) mandatory.add(bestIndex);
      }
    }

    const anchors = [...mandatory].sort((a, b) => a - b);
    const kept = new Set(anchors);
    for (let anchorIndex = 1; anchorIndex < anchors.length; anchorIndex++) {
      const stack: [number, number][] = [[at(anchors, anchorIndex - 1), at(anchors, anchorIndex)]];
      while (stack.length) {
        const [startIndex, endIndex] = stack.pop() as [number, number];
        let farthestIndex = -1;
        let farthestDistance = tolerance;
        for (let index = startIndex + 1; index < endIndex; index++) {
          const distance = pointToSegmentDistance(at(samples, index).point, at(samples, startIndex).point, at(samples, endIndex).point);
          if (distance > farthestDistance) {
            farthestDistance = distance;
            farthestIndex = index;
          }
        }
        if (farthestIndex >= 0) {
          kept.add(farthestIndex);
          stack.push([startIndex, farthestIndex], [farthestIndex, endIndex]);
        }
      }
    }
    return [...kept].sort((a, b) => a - b).map(index => at(samples, index));
  }

  function teeth(samples: ZSample[], visibleLength: number = last(samples).distanceAlong, path?: BeltPath): ZTooth[] {
    const limit = clamp(visibleLength, 0, last(samples).distanceAlong);
    const count = limit < spec.toothPhase ? 0 : Math.floor((limit - spec.toothPhase) / spec.toothPitch) + 1;
    const rows: ZTooth[] = [];
    for (let index = 0; index < count; index++) {
      const materialDistance = spec.toothPhase + index * spec.toothPitch;
      rows.push({ index, materialDistance, ...pointAt(samples, materialDistance, path) });
    }
    return rows;
  }

  function progressThrough(primitiveIndex: number, entryDrop = 0): number {
    const path = solver.buildPath(nodes(spec.travel, entryDrop, 0), topology);
    const end = path.primitives.slice(0, primitiveIndex + 1).reduce((sum, primitive) => sum + primitive.length, 0);
    return clamp((end / path.totalLength) * spec.threadPhaseEnd, 0, spec.threadPhaseEnd);
  }

  function progressInto(primitiveIndex: number, distanceInto: number, entryDrop = 0): number {
    const path = solver.buildPath(nodes(spec.travel, entryDrop, 0), topology);
    const start = path.primitives.slice(0, primitiveIndex).reduce((sum, primitive) => sum + primitive.length, 0);
    const end = Math.min(start + Math.max(0, distanceInto), start + at(path.primitives, primitiveIndex).length);
    return clamp((end / path.totalLength) * spec.threadPhaseEnd, 0, spec.threadPhaseEnd);
  }

  function progressShortOf(primitiveIndex: number, distanceBefore: number, entryDrop = 0): number {
    const path = solver.buildPath(nodes(spec.travel, entryDrop, 0), topology);
    return progressInto(primitiveIndex, at(path.primitives, primitiveIndex).length - distanceBefore, entryDrop);
  }

  function frame(progress: number): ZFrame {
    progress = clamp(progress, 0, 1);
    const threaded = clamp(progress / spec.threadPhaseEnd, 0, 1);
    const closure = smooth(clamp((progress - spec.threadPhaseEnd) / (spec.clampPhaseEnd - spec.threadPhaseEnd), 0, 1));
    let travel: number;
    if (progress <= spec.clampPhaseEnd) {
      travel = spec.travel;
    } else if (progress <= spec.lowerPhaseEnd) {
      const lowering = smooth(clamp((progress - spec.clampPhaseEnd) / (spec.lowerPhaseEnd - spec.clampPhaseEnd), 0, 1));
      travel = spec.travel * (1 - lowering);
    } else {
      const resetting = smooth(clamp((progress - spec.lowerPhaseEnd) / (1 - spec.lowerPhaseEnd), 0, 1));
      travel = spec.travel * resetting;
    }
    return {
      progress,
      threaded,
      closure,
      travel,
      phase: progress < spec.threadPhaseEnd
        ? 'thread'
        : progress <= spec.clampPhaseEnd
          ? 'clamp'
          : progress <= spec.lowerPhaseEnd
            ? 'lower'
            : progress < 1
              ? 'reset'
              : 'complete'
    };
  }

  return {
    spec,
    topology,
    nodes,
    pose,
    prefix,
    pointAt,
    teeth,
    renderSamples,
    progressThrough,
    progressInto,
    progressShortOf,
    frame,
    materialLength,
    referenceStation,
    solveSlot,
    slotExcess,
    slotHalfSpan,
    slotDepth,
    slotSamples: (x, loop) => { const rows: ZRow[] = []; appendSlotLoop(rows, x, loop, 2); return rows; },
    withSpec: (specOverrides) => createZBeltModel(specOverrides)
  };
}

export const ZBeltModel: ZBeltModelApi = createZBeltModel();
