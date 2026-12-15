import * as THREE from 'three';
import { at } from '../checked.js';
import { printerGantrySelection } from '../printer-config.js';
import { activeBuild } from '../sequence.js';
import { MODEL_STATE } from '../state-model.js';
import { SmartBeltSolver as solver, sampleBeltAtDistance, stepBeltTeeth } from './path_solver.js';
import type { BeltPath, PathNode, Topology, Vec2 } from './path_solver.js';
import { GT2_PROFILE } from './xy_belt_data.js';
import {
  BaseBeltInstance, activeInBuild, baseMatrixOf, beltConfig, createInstalledBelt, localNormal, occurrenceMatrixMm,
  placeBeltEndMarker, registerBeltModel, updateBeltRibbon, updateBeltTeeth, wrapApex, type BeltDescriptor
} from './index.js';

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

interface ZStation { primitiveIndex: number; t: number; point: Vec2 }
export interface ZSample {
  point: Vec2;
  distanceAlong: number;
  primitiveIndex: number;
  t: number;
  foot?: boolean
}
export interface SlotLoop { psi: number; leg: number }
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
  primitiveIndex: number
}
interface ZTooth extends ZPointAt { index: number; materialDistance: number }
type ZPhase = 'thread' | 'clamp' | 'lower' | 'reset' | 'complete';
interface ZFrame {
  progress: number;
  threaded: number;
  closure: number;
  travel: number;
  phase: ZPhase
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
  foot?: boolean
}

const HALF_PI = Math.PI / 2;
const last = <T>(rows: readonly T[]): T => rows.at(-1) as T;
const clamp = (n: number, a: number, b: number): number => Math.min(b, Math.max(a, n));
const smooth = (t: number): number => t * t * (3 - 2 * t);
const bisect = (low: number, high: number, steps: number, below: (mid: number) => boolean): number => {
  for (let i = 0; i < steps; i++) {
    const mid = (low + high) / 2;
    if (below(mid)) low = mid; else high = mid;
  }
  return (low + high) / 2;
};
const projectOnSegment = (point: Vec2, start: Vec2, end: Vec2): number => {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const den = dx * dx + dy * dy;
  return den ? clamp(((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / den, 0, 1) : 0;
};

function createZBeltModel(overrides?: Readonly<Record<string, number>> | null): ZBeltModelApi {
  const spec: ZBeltSpec = Object.freeze(Object.assign({
    outerRadius: 6.74, innerRadius: 5.36, radius: 6.74, lowerY: -212.586887, upperY: 212.586887,
    sourceHalfSeparation: 54.791373, travel: 50, entryDrop: 50, width: 9,
    thickness: GT2_PROFILE.thicknessMm, backingDepth: GT2_PROFILE.backingDepthMm,
    toothDepth: GT2_PROFILE.toothDepthMm, toothPitch: GT2_PROFILE.pitchMm, toothPhase: 1,
    straightWindow: 20, lowerDropSearchMax: 1400, upperReturnDrop: 50,
    clampX: -6.74, clampEnd: 2, endGap: 4, sampleSpacing: 0.75, renderTolerance: 0.1,
    threadPhaseEnd: 0.68, clampPhaseEnd: 0.74, lowerPhaseEnd: 0.87
  }, overrides || {}));

  const nodes = (travel = 0, entryDrop = 0, lowerDrop = 0): PathNode[] => [
    { id: 'anchor', center_mm: [spec.clampX, -spec.clampEnd - entryDrop], radius_mm: 0 },
    { id: 'lower', center_mm: [0, spec.lowerY - lowerDrop], radius_mm: spec.outerRadius },
    { id: 'upper', center_mm: [0, spec.upperY + travel], radius_mm: spec.outerRadius },
    { id: 'return', center_mm: [spec.clampX, spec.clampEnd], radius_mm: 0 }
  ];

  const topology = solver.deriveTopology({
    nodes: nodes(0),
    spans: [
      { start_mm: [spec.clampX, -spec.clampEnd] as Vec2, end_mm: [spec.clampX, spec.lowerY] as Vec2 },
      { start_mm: [spec.outerRadius, spec.lowerY] as Vec2, end_mm: [spec.outerRadius, spec.upperY] as Vec2 },
      { start_mm: [spec.clampX, spec.upperY] as Vec2, end_mm: [spec.clampX, spec.clampEnd] as Vec2 }
    ],
    arcs: [
      { node: 'lower', mid_mm: [0, spec.lowerY - spec.outerRadius] },
      { node: 'upper', mid_mm: [0, spec.upperY + spec.outerRadius] }
    ]
  });

  const buildAt = (travel: number, entryDrop = 0, lowerDrop = 0): BeltPath => solver.buildPath(nodes(travel, entryDrop, lowerDrop), topology);

  function measure(points: readonly ZRow[]): ZSample[] {
    let length = 0;
    return points.map((point, index) => {
      if (index) length += solver.distance(at(points, index - 1).point, point.point);
      return { ...point, distanceAlong: length };
    });
  }

  function trimPath(path: BeltPath, station: { primitiveIndex: number; t: number }): BeltPath {
    const primitives = path.primitives.slice(0, station.primitiveIndex);
    if (station.t > 1e-10) {
      const primitive = at(path.primitives, station.primitiveIndex);
      const t = clamp(station.t, 0, 1);
      const end = solver.samplePrimitive(primitive, t);
      const length = primitive.length * t;
      primitives.push(primitive.type === 'line' ? { ...primitive, end, length } : { ...primitive, end, sweep: primitive.sweep * t, length });
    }
    return { ...path, primitives, totalLength: primitives.reduce((sum, primitive) => sum + primitive.length, 0) };
  }

  function referenceStation(threaded: number, entryDrop = 0, travel: number = spec.travel): ZStation {
    const path = buildAt(travel, entryDrop);
    const { primitiveIndex, t, point } = solver.pointAtDistance(path, clamp(threaded, 0, 1) * path.totalLength);
    return { primitiveIndex, t, point };
  }

  function sampledTrimmedPath(travel: number, entryDrop: number, lowerDrop: number, routeTarget: ZStation): { path: BeltPath; samples: ZSample[] } {
    const complete = buildAt(travel, entryDrop, lowerDrop);
    const primitive = at(complete.primitives, routeTarget.primitiveIndex);
    const station = { primitiveIndex: routeTarget.primitiveIndex, t: primitive.type === 'arc' ? routeTarget.t : projectOnSegment(routeTarget.point, primitive.start, primitive.end) };
    const path = trimPath(complete, station);
    return { path, samples: measure(solver.samplePath(path, spec.sampleSpacing)) };
  }

  function solveThreadingDrop(travel: number, entryDrop: number, routeTarget: ZStation, targetLength: number): number {
    const lengthAt = (drop: number): number => last(sampledTrimmedPath(travel, entryDrop, drop, routeTarget).samples).distanceAlong;
    if (lengthAt(spec.lowerDropSearchMax) < targetLength) throw new Error('The lower sag search range cannot store the material belt length.');
    return bisect(0, spec.lowerDropSearchMax, 42, mid => lengthAt(mid) < targetLength);
  }

  function appendSample(rows: ZRow[], point: Vec2, primitiveIndex: number, t: number): void {
    const previous = rows.at(-1);
    if (!previous || solver.distance(previous.point, point) >= 1e-10) rows.push({ point, primitiveIndex, t });
  }

  function appendLine(rows: ZRow[], start: Vec2, end: Vec2, primitiveIndex: number, t0 = 0, t1 = 1, length = solver.distance(start, end)): Vec2 {
    const steps = Math.max(1, Math.ceil(length / spec.sampleSpacing));
    for (let index = 0; index <= steps; index++) {
      const t = index / steps;
      appendSample(rows, [start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t], primitiveIndex, t0 + (t1 - t0) * t);
    }
    return end;
  }

  const arcSteps = (radius: number, sweep: number): number => Math.max(1, Math.ceil(Math.abs(sweep) * radius / spec.sampleSpacing));
  const chordedArcLength = (radius: number, sweep: number, steps: number): number => steps * 2 * radius * Math.sin(Math.abs(sweep) / (2 * steps));
  const slotHalfSpan = (loop: SlotLoop): number => 2 * spec.outerRadius * Math.sin(loop.psi) + loop.leg * Math.cos(loop.psi);
  const slotDepth = (loop: SlotLoop): number => 2 * spec.outerRadius * (1 - Math.cos(loop.psi)) + loop.leg * Math.sin(loop.psi);

  function slotExcess(loop: SlotLoop): number {
    const radius = spec.outerRadius, { psi, leg } = loop;
    if (psi <= 0) return 0;
    return 2 * chordedArcLength(radius, psi, arcSteps(radius, psi)) + chordedArcLength(radius, 2 * psi, arcSteps(radius, 2 * psi)) + 2 * leg - 2 * slotHalfSpan(loop);
  }

  function solveSlot(excess: number): SlotLoop | null {
    if (!(excess > 0)) return null;
    const closed = slotExcess({ psi: HALF_PI, leg: 0 });
    if (excess >= closed) return { psi: HALF_PI, leg: (excess - closed) / 2 };
    return { psi: bisect(0, HALF_PI, 40, mid => slotExcess({ psi: mid, leg: 0 }) < excess), leg: 0 };
  }

  function appendTurn(rows: ZRow[], from: Vec2, alphaFrom: number, alphaTo: number, right: boolean, primitiveIndex: number, t0: number, t1: number): Vec2 {
    const radius = spec.outerRadius, sign = right ? 1 : -1;
    const center: Vec2 = [from[0] + sign * radius * Math.cos(alphaFrom), from[1] - sign * radius * Math.sin(alphaFrom)];
    const steps = arcSteps(radius, alphaTo - alphaFrom);
    let point = from;
    for (let index = 1; index <= steps; index++) {
      const f = index / steps, alpha = alphaFrom + (alphaTo - alphaFrom) * f;
      point = [center[0] - sign * radius * Math.cos(alpha), center[1] + sign * radius * Math.sin(alpha)];
      appendSample(rows, point, primitiveIndex, t0 + (t1 - t0) * f);
    }
    return point;
  }

  const appendStraight = (rows: ZRow[], from: Vec2, alpha: number, length: number, primitiveIndex: number, t0: number, t1: number): Vec2 =>
    length > 0 ? appendLine(rows, from, [from[0] + Math.sin(alpha) * length, from[1] + Math.cos(alpha) * length], primitiveIndex, t0, t1, length) : from;

  function appendSlotLoop(rows: ZRow[], x: number, loop: SlotLoop, primitiveIndex: number): void {
    const { psi, leg } = loop;
    let point: Vec2 = [x, -slotHalfSpan(loop)];
    appendSample(rows, point, primitiveIndex, 0);
    point = appendTurn(rows, point, 0, psi, true, primitiveIndex, 0, 0.15);
    point = appendStraight(rows, point, psi, leg, primitiveIndex, 0.15, 0.35);
    point = appendTurn(rows, point, psi, -psi, false, primitiveIndex, 0.35, 0.65);
    point = appendStraight(rows, point, -psi, leg, primitiveIndex, 0.65, 0.85);
    appendTurn(rows, point, -psi, 0, true, primitiveIndex, 0.85, 1);
  }

  function samplePathWithMiddle(path: BeltPath, loop: SlotLoop | null): ZSample[] {
    const rows: ZRow[] = [], span = loop ? slotHalfSpan(loop) : spec.straightWindow / 2;
    const markFoot = () => {
      const row = rows.at(-1);
      if (row) row.foot = true;
    };
    for (let primitiveIndex = 0; primitiveIndex < path.primitives.length; primitiveIndex++) {
      const primitive = at(path.primitives, primitiveIndex);
      if (primitiveIndex === 2 && primitive.type === 'line' && primitive.start[1] < -span && primitive.end[1] > span) {
        const x = primitive.start[0];
        appendLine(rows, primitive.start, [x, -span], primitiveIndex, 0, 0.48);
        markFoot();
        if (loop) appendSlotLoop(rows, x, loop, primitiveIndex);
        else {
          const steps = Math.max(16, Math.ceil(spec.straightWindow / spec.sampleSpacing));
          for (let index = 0; index <= steps; index++) {
            const t = index / steps;
            appendSample(rows, [x, span * (2 * smooth(t) - 1)], primitiveIndex, t);
          }
        }
        markFoot();
        appendLine(rows, [x, span], primitive.end, primitiveIndex, 0.52, 1);
      } else {
        const steps = Math.max(1, Math.ceil(primitive.length / spec.sampleSpacing));
        for (let index = 0; index <= steps; index++) appendSample(rows, solver.samplePrimitive(primitive, index / steps), primitiveIndex, index / steps);
      }
    }
    return measure(rows);
  }

  const materialLength = last(measure(solver.samplePath(buildAt(spec.travel), spec.sampleSpacing))).distanceAlong;

  function solveMiddle(path: BeltPath): { samples: ZSample[]; loop: SlotLoop | null; amplitude: number; excess: number; baselineLength: number } {
    const baseline = samplePathWithMiddle(path, null);
    const baselineLength = last(baseline).distanceAlong;
    const excess = materialLength - baselineLength;
    if (excess < 1e-7) return { samples: baseline, loop: null, amplitude: 0, excess: Math.max(0, excess), baselineLength };
    const loop = solveSlot(excess);
    if (!loop) throw new Error('The Z belt slack loop has no solution.');
    return { samples: samplePathWithMiddle(path, loop), loop, amplitude: slotDepth(loop), excess, baselineLength };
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
    let baselineLength: number;
    let station: ZStation;
    let middleAmplitude = 0;
    let middleLoop: SlotLoop | null = null;
    let middleSlack = 0;

    if (threaded < 1 - 1e-9) {
      station = referenceStation(threaded, entryDrop, travel);
      lowerDrop = solveThreadingDrop(travel, entryDrop, station, materialLength);
      ({ path, samples } = sampledTrimmedPath(travel, entryDrop, lowerDrop, station));
      baselineLength = last(samples).distanceAlong;
    } else {
      const sagFactor = (1 - closure) * bendScale;
      lowerDrop = sagFactor > 1e-12 ? solveThreadingDrop(travel, entryDrop, referenceStation(1, entryDrop, travel), materialLength) * sagFactor : 0;
      path = buildAt(travel, entryDrop, lowerDrop);
      const middle = solveMiddle(path);
      samples = middle.samples;
      middleAmplitude = middle.amplitude;
      middleLoop = middle.loop;
      middleSlack = middle.excess;
      baselineLength = middle.baselineLength;
      station = referenceStation(1, entryDrop, travel);
    }

    let guide: ZSample[] | null = null;
    return {
      path, samples,
      get guideSamples() { return (guide ??= measure(solver.samplePath(buildAt(travel, entryDrop), 1.2))); },
      lowerDrop, lowerY: spec.lowerY - lowerDrop,
      middleAmplitude, middleLoop, middleSlack, amplitude: middleAmplitude, fullAmplitude: middleAmplitude,
      bendScale, entryDrop, threaded, closure, travel, station,
      endpoint: last(samples).point, materialLength, length: last(samples).distanceAlong,
      slack: middleSlack, baselineLength, separation: spec.upperY + travel - spec.lowerY
    };
  }

  function pointAt(samples: ZSample[], distance: number, path?: BeltPath): ZPointAt {
    const sampled = sampleBeltAtDistance(samples, distance);
    const { a, b, t, distanceAlong } = sampled;
    if (path) {
      const arc = path.primitives[b.primitiveIndex];
      if (arc?.type === 'arc' && (a.primitiveIndex === b.primitiveIndex || solver.distance(a.point, arc.start) < 1e-7)) {
        const from = a.primitiveIndex === b.primitiveIndex ? a.t : 0, u = from + (b.t - from) * t;
        const tangent = solver.primitiveTangent(arc, u);
        return { point: solver.samplePrimitive(arc, u), tangent, normal: [-tangent[1], tangent[0]], distanceAlong, primitiveIndex: b.primitiveIndex };
      }
    }
    return { point: sampled.point, tangent: sampled.tangent, normal: sampled.normal, distanceAlong, primitiveIndex: t < 0.5 ? a.primitiveIndex : b.primitiveIndex };
  }

  function prefix(samples: ZSample[], fraction: number): (ZSample | ZPointAt)[] {
    const end = clamp(fraction, 0, 1) * last(samples).distanceAlong;
    if (end <= 0) return [];
    return [...samples.filter(point => point.distanceAlong < end), pointAt(samples, end)];
  }

  const pointToSegmentDistance = (point: Vec2, start: Vec2, end: Vec2): number => {
    const t = projectOnSegment(point, start, end);
    return solver.distance(point, [start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t]);
  };

  function renderSamples(samples: ZSample[], tolerance: number = spec.renderTolerance): ZSample[] {
    tolerance = Math.max(0.001, tolerance);
    if (samples.length <= 2) return [...samples];
    const mandatory = new Set([0, samples.length - 1]);
    let footed = false;
    for (let i = 0; i < samples.length; i++) {
      if (i > 0 && at(samples, i).primitiveIndex !== at(samples, i - 1).primitiveIndex) {
        mandatory.add(i - 1);
        mandatory.add(i);
      }
      if (at(samples, i).foot) {
        mandatory.add(i);
        footed = true;
      }
    }
    if (!footed) {
      for (const targetY of [-spec.straightWindow / 2, spec.straightWindow / 2]) {
        let bestIndex = -1, bestError = Infinity;
        for (let i = 0; i < samples.length; i++) {
          if (at(samples, i).primitiveIndex !== 2) continue;
          const error = Math.abs(at(samples, i).point[1] - targetY);
          if (error < bestError) {
            bestError = error;
            bestIndex = i;
          }
        }
        if (bestIndex >= 0) mandatory.add(bestIndex);
      }
    }
    const anchors = [...mandatory].sort((a, b) => a - b), kept = new Set(anchors);
    for (let anchorIndex = 1; anchorIndex < anchors.length; anchorIndex++) {
      const stack: [number, number][] = [[at(anchors, anchorIndex - 1), at(anchors, anchorIndex)]];
      while (stack.length) {
        const [startIndex, endIndex] = stack.pop() as [number, number];
        let farthestIndex = -1, farthestDistance = tolerance;
        for (let i = startIndex + 1; i < endIndex; i++) {
          const distance = pointToSegmentDistance(at(samples, i).point, at(samples, startIndex).point, at(samples, endIndex).point);
          if (distance > farthestDistance) {
            farthestDistance = distance;
            farthestIndex = i;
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

  const teeth = (samples: ZSample[], visibleLength: number = last(samples).distanceAlong, path?: BeltPath): ZTooth[] =>
    stepBeltTeeth(samples, visibleLength, spec.toothPhase, spec.toothPitch, d => pointAt(samples, d, path));

  const threadProgress = (path: BeltPath, end: number): number => clamp((end / path.totalLength) * spec.threadPhaseEnd, 0, spec.threadPhaseEnd);
  const sumPrimitives = (path: BeltPath, count: number): number => path.primitives.slice(0, count).reduce((sum, primitive) => sum + primitive.length, 0);
  const progressThrough = (primitiveIndex: number, entryDrop = 0): number => {
    const path = buildAt(spec.travel, entryDrop);
    return threadProgress(path, sumPrimitives(path, primitiveIndex + 1));
  };
  const progressInto = (primitiveIndex: number, distanceInto: number, entryDrop = 0): number => {
    const path = buildAt(spec.travel, entryDrop);
    const start = sumPrimitives(path, primitiveIndex);
    return threadProgress(path, Math.min(start + Math.max(0, distanceInto), start + at(path.primitives, primitiveIndex).length));
  };
  const progressShortOf = (primitiveIndex: number, distanceBefore: number, entryDrop = 0): number => {
    const path = buildAt(spec.travel, entryDrop);
    const start = sumPrimitives(path, primitiveIndex);
    const len = at(path.primitives, primitiveIndex).length;
    return threadProgress(path, Math.min(start + Math.max(0, len - distanceBefore), start + len));
  };

  function frame(progress: number): ZFrame {
    progress = clamp(progress, 0, 1);
    const step = (a: number, b: number) => smooth(clamp((progress - a) / (b - a), 0, 1));
    const threaded = clamp(progress / spec.threadPhaseEnd, 0, 1);
    const closure = step(spec.threadPhaseEnd, spec.clampPhaseEnd);
    const travel = progress <= spec.clampPhaseEnd ? spec.travel
      : progress <= spec.lowerPhaseEnd ? spec.travel * (1 - step(spec.clampPhaseEnd, spec.lowerPhaseEnd))
        : spec.travel * step(spec.lowerPhaseEnd, 1);
    const phase: ZPhase = progress < spec.threadPhaseEnd ? 'thread'
      : progress <= spec.clampPhaseEnd ? 'clamp'
        : progress <= spec.lowerPhaseEnd ? 'lower'
          : progress < 1 ? 'reset' : 'complete';
    return { progress, threaded, closure, travel, phase };
  }

  return {
    spec, topology, nodes, pose, prefix, pointAt, teeth, renderSamples,
    progressThrough, progressInto, progressShortOf, frame, materialLength, referenceStation,
    solveSlot, slotExcess, slotHalfSpan, slotDepth,
    slotSamples: (x, loop) => {
      const rows: ZRow[] = [];
      appendSlotLoop(rows, x, loop, 2);
      return rows;
    },
    withSpec: specOverrides => createZBeltModel(specOverrides)
  };
}

export const ZBeltModel: ZBeltModelApi = createZBeltModel();

const RIBBON_CAPACITY = 512;
const Z_RIBBON_TOLERANCE_MM = 0.04;
const TOOTH_CAPACITY = 600;
const pathRow = (path: string) => String(path || '').split('+')[1]?.replace(/:\d+$/, '') || '';

export function resolveZBeltClampSeat<T>(
  candidates: Iterable<T>,
  options: { idOf: (item: T) => string; compOf: (item: T) => string | undefined; pathOf: (item: T) => string; container: string; components: ReadonlySet<string>; row: string | null | undefined; clampToBelt: readonly number[]; inCurrent: (item: T) => boolean; preferInCurrent?: boolean; matrixOf: (item: T) => readonly number[] }
): { item: T; matrix: THREE.Matrix4; source: 'row' | 'build' | 'superset' } | null {
  const prefix = options.container + ':', matched: Array<{ item: T; id: string; row: string }> = [];
  for (const item of candidates) {
    const comp = options.compOf(item), path = options.pathOf(item);
    if (comp && options.components.has(comp) && path.startsWith(prefix)) matched.push({ item, id: options.idOf(item), row: pathRow(path) });
  }
  if (!matched.length) return null;
  matched.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const { row, inCurrent, preferInCurrent = true } = options;
  let chosen = matched.find(c => c.row === row && inCurrent(c.item)) || matched.find(c => c.row === row);
  let source: 'row' | 'build' | 'superset' = 'row';
  if (!chosen && preferInCurrent) {
    chosen = matched.find(c => inCurrent(c.item));
    source = 'build';
  }
  if (!chosen) {
    chosen = at(matched, 0);
    source = 'superset';
  }
  const m = options.matrixOf(chosen.item);
  const matrix = new THREE.Matrix4().set(at(m, 0), at(m, 1), at(m, 2), at(m, 3), at(m, 4), at(m, 5), at(m, 6), at(m, 7), at(m, 8), at(m, 9), at(m, 10), at(m, 11), at(m, 12), at(m, 13), at(m, 14), at(m, 15))
    .multiply(new THREE.Matrix4().fromArray(options.clampToBelt));
  if (matrix.elements[6] < 0) matrix.multiply(new THREE.Matrix4().makeRotationX(Math.PI));
  return { item: chosen.item, matrix, source };
}

export function resolveBeltPlacement(descriptor: BeltDescriptor, vi: number): { matrix: THREE.Matrix4; anchor: string | null; source?: string } {
  const seat = descriptor.placement?.seat;
  if (!seat) return { matrix: baseMatrixOf(descriptor), anchor: null };
  const clamp = descriptor.clampSeat;
  if (!clamp) throw new Error('A Z belt descriptor requires placement.seat and clampSeat');
  if (!Array.isArray(clamp.clampToBelt) || clamp.clampToBelt.length !== 16) throw new Error('clampSeat.clampToBelt must be a 4x4 matrix');
  const cfg = beltConfig(descriptor);
  let row: string | null = null;
  try {
    row = printerGantrySelection({ ...cfg, family: cfg.family ?? cfg.type }).choices.find(c => c.station === seat.station && !c.corner)?.row || null;
  } catch {}
  const resolved = resolveZBeltClampSeat(MODEL_STATE.registry, {
    idOf: ([key]) => key, compOf: ([, e]) => e.comp, pathOf: ([, e]) => String(e.path || e.sourcePath || ''),
    container: seat.container, components: new Set(clamp.components || []), row, clampToBelt: clamp.clampToBelt,
    inCurrent: ([k, e]) => activeInBuild(k, e, vi), preferInCurrent: Boolean(activeBuild()), matrixOf: ([k]) => occurrenceMatrixMm(k)
  });
  if (!resolved) throw new Error('No Z-belt clamp occurrence in ' + seat.container);
  const [key, entry] = resolved.item;
  return { matrix: resolved.matrix, anchor: String(entry.occId || key.replace(/^occ\|/, '')), source: resolved.source };
}

export const beltModelFor = (descriptor: BeltDescriptor): ZBeltModelApi => descriptor.modelOverrides && Object.keys(descriptor.modelOverrides).length ? ZBeltModel.withSpec(descriptor.modelOverrides) : ZBeltModel;

export function resolveBeltState(descriptor: BeltDescriptor, stateId: string, api: ZBeltModelApi = beltModelFor(descriptor)): { progress: number; bend: number; entryDrop: number } {
  const state = descriptor.states?.[stateId];
  if (!state) throw new Error('Descriptor declares no belt state ' + stateId);
  const entryDrop = typeof state.entryDrop === 'number' ? state.entryDrop : 0;
  let progress: number;
  if (typeof state.progress === 'number') progress = state.progress;
  else if (Array.isArray(state.progressInto)) progress = api.progressInto(state.progressInto[0], state.progressInto[1], entryDrop);
  else if (Array.isArray(state.progressPastClamp)) progress = api.progressInto(state.progressPastClamp[0], state.progressPastClamp[1] - api.spec.lowerY, entryDrop);
  else if (Array.isArray(state.progressShortOf)) progress = api.progressShortOf(state.progressShortOf[0], state.progressShortOf[1], entryDrop);
  else if (Array.isArray(state.progressThrough)) progress = api.progressThrough(state.progressThrough[0], entryDrop);
  else if (typeof state.progressSpec === 'string') {
    const value = api.spec[state.progressSpec];
    if (typeof value !== 'number') throw new Error('Belt state ' + stateId + ' references unknown spec constant ' + state.progressSpec);
    progress = value;
  } else throw new Error('Belt state ' + stateId + ' declares no progress recipe');
  return { progress, bend: typeof state.bend === 'number' ? state.bend : 1, entryDrop };
}

const updateZRibbon = (geometry: THREE.BufferGeometry, samples: ZSample[], spec: ZBeltSpec, path?: BeltPath) =>
  updateBeltRibbon(geometry, samples, { halfWidth: spec.width / 2, outerOffset: spec.backingDepth, innerOffset: 0, inward: -1, overflowError: 'Belt sampling exceeded the fixed ribbon capacity', normalAt: i => localNormal(samples, i, path) });
const updateZTeeth = (teethMesh: THREE.InstancedMesh, api: ZBeltModelApi, pose: ZPose, rendered: ZSample[]) =>
  updateBeltTeeth(teethMesh, api.teeth(pose.samples, pose.materialLength, pose.path), { rendered, rootBase: api.spec.backingDepth, tip: api.spec.thickness, depth: api.spec.toothDepth, overflowError: 'GT2 tooth count exceeded the fixed instance capacity', normalAt: i => localNormal(rendered, i, pose.path) });

export function createInstalledZBelt(overrides: Record<string, number>, heightDeltaMm: number, toothMaterialId?: string): THREE.Mesh {
  if (!Number.isFinite(heightDeltaMm)) throw new RangeError('Z belt height must be finite');
  const api = ZBeltModel.withSpec({ ...overrides, upperY: (overrides.upperY ?? ZBeltModel.spec.upperY) + heightDeltaMm });
  const frame = api.frame(1);
  const pose = api.pose(frame.travel, 1, 0, frame.threaded, frame.closure);
  const samples = api.renderSamples(pose.samples, overrides.renderTolerance ?? Z_RIBBON_TOLERANCE_MM);
  const spec = api.spec;
  const { ribbon, geometry, teeth } = createInstalledBelt({ stationCount: samples.length, toothCount: Math.ceil(pose.materialLength / spec.toothPitch) + 1, toothDepth: spec.toothDepth, toothWidth: spec.width, withUv: false, toothMaterialId });
  updateZRibbon(geometry, samples, spec, pose.path);
  updateZTeeth(teeth, api, pose, samples);
  ribbon.userData.beltLengthMm = pose.materialLength;
  return ribbon;
}

class BeltInstance extends BaseBeltInstance<{ firstEnd: string; freeEnd: string; idler: string }> {
  private readonly descriptor: BeltDescriptor; private readonly api: ZBeltModelApi;
  private placementBuild: unknown = Symbol('unresolved'); placementSource: string | null = null;
  private lastPoseKey = ''; private currentPose: ZPose | null = null;
  constructor(descriptor: BeltDescriptor, vi: number, parent: THREE.Object3D) {
    const api = beltModelFor(descriptor), spec = api.spec;
    super(descriptor, vi, parent, { capacity: RIBBON_CAPACITY, toothCapacity: TOOTH_CAPACITY, toothDepth: spec.toothDepth, toothWidth: spec.width, withUv: false, markers: { firstEnd: 'first-end', freeEnd: 'free-end', idler: 'idler' } });
    this.descriptor = descriptor;
    this.api = api;
    this.updatePlacement();
  }
  private updatePlacement() {
    const { matrix, anchor, source } = resolveBeltPlacement(this.descriptor, this.vi);
    this.placementBuild = activeBuild();
    this.placementAnchor = anchor;
    this.placementSource = source ?? null;
    matrix.decompose(this.rig.root.position, this.rig.root.quaternion, this.rig.root.scale);
  }
  stateOrder() { return Object.keys(this.descriptor.states || {}); }
  apply(startState: string, endState: string, progress: number) {
    this.runApply('[builder] belt driver failed; hiding the procedural belt', () => {
      if (activeBuild() !== this.placementBuild) this.updatePlacement();
      const api = this.api;
      const from = resolveBeltState(this.descriptor, startState, api);
      const to = resolveBeltState(this.descriptor, endState, api);
      const mix = (a: number, b: number) => a + (b - a) * progress;
      const bend = mix(from.bend, to.bend);
      const entryDrop = mix(from.entryDrop, to.entryDrop);
      const frame = api.frame(mix(from.progress, to.progress));
      const poseKey = [frame.travel, frame.threaded, frame.closure, bend, entryDrop].map(v => v.toFixed(5)).join(':');
      if (poseKey === this.lastPoseKey) {
        if (this.currentPose) this.updateEndMarkers(this.currentPose);
        return;
      }
      this.lastPoseKey = poseKey;
      this.currentPose = api.pose(frame.travel, bend, entryDrop, frame.threaded, frame.closure);
      const rows = api.renderSamples(this.currentPose.samples, this.descriptor.modelOverrides?.renderTolerance ?? Z_RIBBON_TOLERANCE_MM);
      updateZRibbon(this.rig.ribbon.geometry, rows, api.spec, this.currentPose.path);
      updateZTeeth(this.rig.teethMesh, api, this.currentPose, rows);
      this.updateEndMarkers(this.currentPose);
    });
  }
  private updateEndMarkers(pose: ZPose) {
    const s = pose.samples;
    placeBeltEndMarker(this.rig.endMarkers.firstEnd, s.length ? at(s, 0).point : null);
    placeBeltEndMarker(this.rig.endMarkers.freeEnd, s.length ? at(s, s.length - 1).point : null);
    placeBeltEndMarker(this.rig.endMarkers.idler, wrapApex(pose.path, 'upper'));
  }
}

registerBeltModel('z-belt', {
  create: (descriptor, vi, parent) => new BeltInstance(descriptor, vi, parent),
});
