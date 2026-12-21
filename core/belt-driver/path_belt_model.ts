import { at } from '../checked.js';
import { isRecord } from '../doc-check.js';
import { buildLoopPath, buildPath, frameAtDistance, samplePath, samplePathPrefix, tangentFromWraps } from './path_solver.js';
import type { ArcFit, BeltPath, PathNode, PathSample, Topology, Vec2, WrapDirection } from './path_solver.js';

export const PATH_BELT_MODEL = 'path-belt';
export const HOLD_LENGTH = 'hold-length';
const PATH_BELT_LENGTH_TOLERANCE_MM = 0.01;
export const PATH_BELT_SAMPLE_SPACING_MM = 1;
export const PATH_BELT_MAX_LENGTH_MM = 2000;
export const PATH_BELT_TOOTH_PITCH_MM = 2;
export const PATH_BELT_PROFILE = Object.freeze({
  thicknessMm: 1.38,
  backingDepthMm: 0.63,
  toothDepthMm: 0.75,
  pitchMm: PATH_BELT_TOOTH_PITCH_MM,
  pitchLineOffsetMm: 0.254,
});
const PATH_BELT_TOOTH_PHASE_MM = 1;
const COMMON_RADIUS_MAX_MM = 25;
const MIN_EFFECTIVE_RADIUS_MM = 0.5;

type PathBeltTopology = 'open' | 'closed';
type PathBeltCommonRadius = number | typeof HOLD_LENGTH;

type PathBeltAxis = 'x' | 'y';
const PATH_BELT_AXES: readonly PathBeltAxis[] = ['x', 'y'];

interface PathBeltFollow { carrier: string; axes: PathBeltAxis[] }
interface PathBeltCarrierSpec { occurrence: string }
export type PathBeltCarrierOffsets = ReadonlyMap<string, Vec2>;
interface PathBeltNodeSpec {
  id: string;
  centreMm: Vec2;
  radiusMm: number;
  wrap?: WrapDirection;
  follows?: PathBeltFollow
}
interface PathBeltState {
  routeMm?: number;
  offsets?: Record<string, Vec2>;
  radiiMm?: Record<string, number>;
  commonRadiusMm?: PathBeltCommonRadius
}

export interface PathBeltDescriptor {
  kind: 'belt';
  focusTwinOf?: string;
  model: typeof PATH_BELT_MODEL;
  label?: string;
  topology: PathBeltTopology;
  teethSide?: 'left' | 'right';
  plane: { zMm: number; widthMm: number };
  materialLengthMm?: number;
  nodes: PathBeltNodeSpec[];
  commonRadius?: { nodes: string[] };
  carriers?: Record<string, PathBeltCarrierSpec>;
  pulleyComponents?: string[];
  states: Record<string, PathBeltState>;
  placement?: { baseTransform?: number[] | null };
}

export class PathBeltError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathBeltError';
  }
}

const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isVec2 = (value: unknown): value is Vec2 => Array.isArray(value) && value.length === 2 && value.every(isFiniteNumber);
function fail(message: string): never { throw new PathBeltError(message); }
function check(condition: boolean, message: string): asserts condition { if (!condition) fail(message); }
const FIELD_SETS = {
  root: new Set(['kind', 'model', 'label', 'topology', 'teethSide', 'plane', 'materialLengthMm', 'nodes', 'commonRadius', 'carriers', 'pulleyComponents', 'states', 'placement', 'appearance', 'buildCells', 'focusTwinOf', 'provenance', 'stateNotes', 'selection', 'modelOverrides', 'extends']),
  plane: new Set(['zMm', 'widthMm']),
  node: new Set(['id', 'centreMm', 'radiusMm', 'wrap', 'follows']),
  follows: new Set(['carrier', 'axes']),
  carrier: new Set(['occurrence']),
  commonRadius: new Set(['nodes']),
  state: new Set(['routeMm', 'offsets', 'radiiMm', 'commonRadiusMm']),
};

function strictRecord(value: unknown, allowed: ReadonlySet<string>, label: string): Record<string, unknown> {
  if (!isRecord(value)) fail(`${label} must be an object`);
  const bad = Object.keys(value).filter(key => !allowed.has(key));
  if (bad.length) fail(`${label} has unsupported fields: ${bad.sort().join(', ')}`);
  return value;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) fail(`${label} must be an object`);
  return value;
}

export function validatePathBeltDescriptor(value: unknown, label = 'descriptor'): PathBeltDescriptor {
  const root = strictRecord(value, FIELD_SETS.root, label);
  check(root.model === PATH_BELT_MODEL, `${label}.model must be ${PATH_BELT_MODEL}`);
  check(root.kind === 'belt', `${label}.kind must be belt`);
  check(root.focusTwinOf === undefined || (typeof root.focusTwinOf === 'string' && !!root.focusTwinOf.trim()), `${label}.focusTwinOf must name a descriptor`);
  check(root.extends === undefined, `${label}.extends is not supported: a path belt is self-contained`);
  check(root.topology === 'open' || root.topology === 'closed', `${label}.topology must be open or closed`);
  const closed = root.topology === 'closed';
  check(root.teethSide === undefined || root.teethSide === 'left' || root.teethSide === 'right', `${label}.teethSide must be left or right`);
  const plane = strictRecord(root.plane, FIELD_SETS.plane, `${label}.plane`);
  check(isFiniteNumber(plane.zMm), `${label}.plane.zMm must be a finite number`);
  check(isFiniteNumber(plane.widthMm) && plane.widthMm > 0, `${label}.plane.widthMm must be > 0`);
  check(root.materialLengthMm === undefined || (isFiniteNumber(root.materialLengthMm) && root.materialLengthMm > 0), `${label}.materialLengthMm must be a positive number`);
  check(!closed || root.materialLengthMm !== undefined, `${label}.materialLengthMm is required for a closed belt`);

  let carriers: Record<string, PathBeltCarrierSpec> | undefined;
  if (root.carriers !== undefined) {
    const declared = record(root.carriers, `${label}.carriers`);
    check(Object.keys(declared).length > 0, `${label}.carriers must declare at least one carrier`);
    carriers = {};
    for (const [name, raw] of Object.entries(declared)) {
      const where = `${label}.carriers.${name}`;
      const carrier = strictRecord(raw, FIELD_SETS.carrier, where);
      check(typeof carrier.occurrence === 'string' && !!carrier.occurrence.trim(), `${where}.occurrence must name the assembly or part the nodes follow`);
      const segments = carrier.occurrence.split('+').map(segment => segment.trim());
      check(!segments.some(segment => !segment), `${where}.occurrence is a run of occurrence names joined by +, with no empty name`);
      carriers[name] = { occurrence: segments.join('+') };
    }
  }

  if (!Array.isArray(root.nodes)) fail(`${label}.nodes must be a list`);
  check(root.nodes.length >= (closed ? 3 : 2), `${label}.nodes needs at least ${closed ? 3 : 2} nodes`);
  const ids = new Set<string>();
  const nodes: PathBeltNodeSpec[] = root.nodes.map((raw, index) => {
    const where = `${label}.nodes[${index}]`;
    const node = strictRecord(raw, FIELD_SETS.node, where);
    check(typeof node.id === 'string' && !!node.id.trim(), `${where}.id must be a non-empty string`);
    const id = node.id;
    check(!ids.has(id), `${label}.nodes repeats id ${id}`);
    ids.add(id);
    check(isVec2(node.centreMm), `${where}.centreMm must be [x, y] in millimetres`);
    check(isFiniteNumber(node.radiusMm) && node.radiusMm >= 0, `${where}.radiusMm must be >= 0`);
    const radiusMm = node.radiusMm, centre = node.centreMm;
    if (radiusMm === 0) check(node.wrap === undefined, `${where} is a fixed point and takes no wrap`);
    else check(node.wrap === 'ccw' || node.wrap === 'cw', `${where} wraps a pulley and must name its wrap, ccw or cw`);
    let follows: PathBeltFollow | undefined;
    if (node.follows !== undefined) {
      const fWhere = `${where}.follows`;
      const binding = strictRecord(node.follows, FIELD_SETS.follows, fWhere);
      check(typeof binding.carrier === 'string' && !!carriers && Object.hasOwn(carriers, binding.carrier), `${fWhere}.carrier must name a carrier the descriptor declares in carriers`);
      let axes: PathBeltAxis[] = [...PATH_BELT_AXES];
      if (binding.axes !== undefined) {
        check(Array.isArray(binding.axes) && binding.axes.length > 0 && !binding.axes.some(axis => !PATH_BELT_AXES.includes(axis as PathBeltAxis)),
          `${fWhere}.axes must be a non-empty list of x and y (the belt plane's own axes)`);
        const rawAxes = binding.axes;
        check(new Set(rawAxes).size === rawAxes.length, `${fWhere}.axes must not repeat an axis`);
        axes = PATH_BELT_AXES.filter(axis => rawAxes.includes(axis));
      }
      follows = { carrier: binding.carrier, axes };
    }
    return {
      id, centreMm: [centre[0], centre[1]], radiusMm,
      ...(node.wrap !== undefined ? { wrap: node.wrap } : {}),
      ...(follows ? { follows } : {})
    };
  });
  if (carriers) {
    const used = new Set(nodes.flatMap(node => node.follows ? [node.follows.carrier] : []));
    const idle = Object.keys(carriers).filter(name => !used.has(name));
    check(!idle.length, `${label}.carriers declares ${idle.sort().join(', ')}, which no node follows`);
  }
  if (!closed) {
    for (const end of [nodes[0], nodes[nodes.length - 1]]) {
      check(!end || end.radiusMm === 0, `An open belt ends on fixed points; ${end?.id ?? ''} has a radius`);
    }
  }
  const byId = new Map(nodes.map(node => [node.id, node]));
  let commonRadius: { nodes: string[] } | undefined;
  if (root.commonRadius !== undefined) {
    const common = strictRecord(root.commonRadius, FIELD_SETS.commonRadius, `${label}.commonRadius`);
    if (!Array.isArray(common.nodes) || !common.nodes.length) fail(`${label}.commonRadius.nodes must be a non-empty list`);
    const names = (common.nodes as unknown[]).map((id, index) => {
      const node = typeof id === 'string' ? byId.get(id) : undefined;
      if (!node) fail(`${label}.commonRadius.nodes[${index}] names no node`);
      check(node.radiusMm > 0, `${label}.commonRadius.nodes[${index}] ${String(id)} is a fixed point, not a pulley`);
      return id as string;
    });
    check(new Set(names).size === names.length, `${label}.commonRadius.nodes must not repeat a node`);
    commonRadius = { nodes: names };
  }
  const states = record(root.states, `${label}.states`);
  check(Object.keys(states).length > 0, `${label}.states must declare at least one state`);
  const normalizedStates: Record<string, PathBeltState> = {};
  for (const [name, raw] of Object.entries(states)) {
    const where = `${label}.states.${name}`;
    const state = strictRecord(raw, FIELD_SETS.state, where);
    const out: PathBeltState = {};
    if (state.routeMm !== undefined) {
      check(!closed, `${where}.routeMm does not apply to a closed belt, which is always whole`);
      check(isFiniteNumber(state.routeMm) && state.routeMm >= 0, `${where}.routeMm must be >= 0`);
      out.routeMm = state.routeMm;
    }
    if (state.offsets !== undefined) {
      out.offsets = {};
      for (const [id, offset] of Object.entries(record(state.offsets, `${where}.offsets`))) {
        check(byId.has(id), `${where}.offsets names unknown node ${id}`);
        check(isVec2(offset), `${where}.offsets.${id} must be [dx, dy] in millimetres`);
        out.offsets[id] = [offset[0], offset[1]];
      }
    }
    if (state.radiiMm !== undefined) {
      out.radiiMm = {};
      for (const [id, radius] of Object.entries(record(state.radiiMm, `${where}.radiiMm`))) {
        const node = byId.get(id);
        check(!!node && node.radiusMm > 0, `${where}.radiiMm names ${id}, which is not a pulley`);
        check(!commonRadius?.nodes.includes(id), `${where}.radiiMm sets ${id}, which the common radius owns`);
        check(isFiniteNumber(radius) && radius > 0, `${where}.radiiMm.${id} must be > 0`);
        out.radiiMm[id] = radius;
      }
    }
    if (state.commonRadiusMm !== undefined) {
      check(!!commonRadius, `${where}.commonRadiusMm needs a commonRadius group`);
      if (state.commonRadiusMm === HOLD_LENGTH) check(root.materialLengthMm !== undefined, `${where} holds the length, which needs materialLengthMm`);
      else if (!isFiniteNumber(state.commonRadiusMm)) fail(`${where}.commonRadiusMm must be a number or ${HOLD_LENGTH}`);
      else if (closed) fail(`${where}.commonRadiusMm on a closed belt must be ${HOLD_LENGTH}: a loop's length is fixed by its material`);
      out.commonRadiusMm = state.commonRadiusMm;
    } else if (commonRadius && closed) {
      fail(`${where} must declare commonRadiusMm: ${HOLD_LENGTH} (the loop's common radius is solved, never guessed)`);
    }
    normalizedStates[name] = out;
  }
  let pulleyComponents: string[] | undefined;
  if (root.pulleyComponents !== undefined) {
    if (!Array.isArray(root.pulleyComponents) || root.pulleyComponents.some((item: unknown) => typeof item !== 'string' || !item.trim())) {
      fail(`${label}.pulleyComponents must be a list of non-empty component names`);
    }
    pulleyComponents = (root.pulleyComponents as string[]).map(item => item.trim());
  }
  return {
    kind: 'belt', model: PATH_BELT_MODEL,
    ...(root.focusTwinOf !== undefined ? { focusTwinOf: root.focusTwinOf } : {}),
    ...(typeof root.label === 'string' ? { label: root.label } : {}),
    topology: root.topology,
    ...(root.teethSide !== undefined ? { teethSide: root.teethSide } : {}),
    plane: { zMm: plane.zMm, widthMm: plane.widthMm },
    ...(root.materialLengthMm !== undefined ? { materialLengthMm: root.materialLengthMm } : {}),
    nodes,
    ...(commonRadius ? { commonRadius } : {}),
    ...(carriers ? { carriers } : {}),
    ...(pulleyComponents ? { pulleyComponents } : {}),
    states: normalizedStates,
    ...(root.placement !== undefined ? { placement: root.placement as { baseTransform?: number[] | null } } : {})
  };
}

const baseRadius = (descriptor: PathBeltDescriptor, id: string): number => at(descriptor.nodes.filter(node => node.id === id), 0).radiusMm;

interface ResolvedState {
  routeMm: number | null;
  offsets: Map<string, Vec2>;
  explicitRadii: Map<string, number>;
  common: PathBeltCommonRadius
}
interface PathBeltGeometry {
  nodes: PathNode[];
  topology: Topology;
  path: BeltPath;
  commonRadiusMm: number;
  loopLengthMm: number;
  lengthErrorMm: number | null
}

function resolveState(descriptor: PathBeltDescriptor, name: string): ResolvedState {
  const state = descriptor.states[name];
  if (!state) fail(`Path belt declares no state ${name}`);
  return {
    routeMm: state.routeMm ?? null,
    offsets: new Map(Object.entries(state.offsets ?? {})),
    explicitRadii: new Map(Object.entries(state.radiiMm ?? {})),
    common: state.commonRadiusMm ?? 0
  };
}

function solveGeometry(
  descriptor: PathBeltDescriptor,
  input: { offsets: Map<string, Vec2>; explicitRadii: Map<string, number>; routeMm: number | null },
  commonRadiusMm: number
): PathBeltGeometry {
  const group = new Set(descriptor.commonRadius?.nodes ?? []);
  const nodes: PathNode[] = descriptor.nodes.map(node => {
    const offset = input.offsets.get(node.id) ?? [0, 0];
    const explicit = input.explicitRadii.get(node.id);
    const radius = (explicit ?? node.radiusMm) + (explicit === undefined && group.has(node.id) ? commonRadiusMm : 0);
    check(radius >= 0, `Node ${node.id} would take a negative radius (${radius.toFixed(3)} mm)`);
    return { id: node.id, center_mm: [node.centreMm[0] + offset[0], node.centreMm[1] + offset[1]], radius_mm: radius };
  });
  const count = nodes.length, closed = descriptor.topology === 'closed';
  const tangents = Array.from({ length: closed ? count : count - 1 }, (_value, index) => {
    const next = (index + 1) % count;
    return tangentFromWraps(at(nodes, index), at(nodes, next), at(descriptor.nodes, index).wrap ?? null, at(descriptor.nodes, next).wrap ?? null);
  });
  const arcsByNode: Record<string, ArcFit> = {};
  descriptor.nodes.forEach(node => {
    if (node.wrap) arcsByNode[node.id] = { direction: node.wrap, fitErrorMm: 0 };
  });
  const topology: Topology = { tangents, arcsByNode };
  const path = closed ? buildLoopPath(nodes, topology) : buildPath(nodes, topology);
  check(path.totalLength <= PATH_BELT_MAX_LENGTH_MM, `Belt route is ${path.totalLength.toFixed(1)} mm, past the ${PATH_BELT_MAX_LENGTH_MM} mm limit`);
  const lengthErrorMm = closed && descriptor.materialLengthMm !== undefined ? path.totalLength - descriptor.materialLengthMm : null;
  return { nodes, topology, path, commonRadiusMm, loopLengthMm: path.totalLength, lengthErrorMm };
}

function holdCommonRadius(descriptor: PathBeltDescriptor, input: { offsets: Map<string, Vec2>; explicitRadii: Map<string, number>; routeMm: number | null }): number {
  const target = descriptor.materialLengthMm, group = descriptor.commonRadius?.nodes ?? [];
  if (target === undefined || !group.length) fail('Holding the length needs materialLengthMm and a commonRadius group');
  const loopError = (addition: number): number => {
    try { return solveGeometry(descriptor, input, addition).path.totalLength - target; }
    catch { return Number.NaN; }
  };
  let low = MIN_EFFECTIVE_RADIUS_MM - Math.min(...group.map(id => baseRadius(descriptor, id)));
  let high = COMMON_RADIUS_MAX_MM;
  const atLow = loopError(low), atHigh = loopError(high);
  if (!Number.isFinite(atLow) || !Number.isFinite(atHigh) || atLow > 0 || atHigh < 0) {
    fail(`The ${target.toFixed(3)} mm material cannot hold this loop: the common radius would need to leave ${MIN_EFFECTIVE_RADIUS_MM} mm to ${COMMON_RADIUS_MAX_MM} mm`);
  }
  for (let step = 0; step < 200 && high - low > 1e-12; step += 1) {
    const middle = (low + high) / 2, error = loopError(middle);
    if (!Number.isFinite(error)) fail(`The loop could not be solved at a common radius of ${middle.toFixed(4)} mm`);
    if (error <= 0) low = middle; else high = middle;
  }
  return (low + high) / 2;
}

export interface PathBeltPose {
  geometry: PathBeltGeometry;
  samples: PathSample[];
  routeMm: number;
  totalLength: number;
  carried: Map<string, Vec2>
}
export const pathBeltFollowsCarriers = (descriptor: PathBeltDescriptor): boolean => descriptor.nodes.some(node => !!node.follows);

function carriedOffsets(descriptor: PathBeltDescriptor, carriers: PathBeltCarrierOffsets | undefined): Map<string, Vec2> {
  const carried = new Map<string, Vec2>();
  if (!carriers?.size) return carried;
  for (const node of descriptor.nodes) {
    const follows = node.follows, offset = follows ? carriers.get(follows.carrier) : undefined;
    if (!follows || !offset) continue;
    check(isVec2(offset), `Carrier ${follows.carrier} has no finite displacement`);
    const dx = follows.axes.includes('x') ? offset[0] : 0;
    const dy = follows.axes.includes('y') ? offset[1] : 0;
    if (dx !== 0 || dy !== 0) carried.set(node.id, [dx, dy]);
  }
  return carried;
}

export function pathBeltPose(descriptor: PathBeltDescriptor, startState: string, endState: string, progress: number, carriers?: PathBeltCarrierOffsets): PathBeltPose {
  const from = resolveState(descriptor, startState);
  const to = resolveState(descriptor, endState);
  const u = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  const mix = (a: number, b: number) => a + (b - a) * u;
  const offsets = new Map<string, Vec2>();
  new Set([...from.offsets.keys(), ...to.offsets.keys()]).forEach(id => {
    const a = from.offsets.get(id) ?? [0, 0], b = to.offsets.get(id) ?? [0, 0];
    offsets.set(id, [mix(a[0], b[0]), mix(a[1], b[1])]);
  });
  const carried = carriedOffsets(descriptor, carriers);
  carried.forEach((shift, id) => {
    const own = offsets.get(id) ?? [0, 0];
    offsets.set(id, [own[0] + shift[0], own[1] + shift[1]]);
  });
  const explicitRadii = new Map<string, number>();
  new Set([...from.explicitRadii.keys(), ...to.explicitRadii.keys()]).forEach(id => {
    const base = baseRadius(descriptor, id);
    explicitRadii.set(id, mix(from.explicitRadii.get(id) ?? base, to.explicitRadii.get(id) ?? base));
  });
  const routeMm = from.routeMm === null && to.routeMm === null ? null
    : from.routeMm === null || to.routeMm === null ? (u <= 0 ? from.routeMm : u >= 1 ? to.routeMm : null)
      : mix(from.routeMm, to.routeMm);
  const input = { offsets, explicitRadii, routeMm };
  const common = from.common !== HOLD_LENGTH && to.common !== HOLD_LENGTH ? mix(from.common, to.common) : HOLD_LENGTH;
  const geometry = solveGeometry(descriptor, input, common === HOLD_LENGTH ? holdCommonRadius(descriptor, input) : common);
  if (descriptor.topology === 'closed' && descriptor.materialLengthMm !== undefined && Math.abs(geometry.lengthErrorMm ?? 0) > PATH_BELT_LENGTH_TOLERANCE_MM) {
    fail(`The loop is ${geometry.loopLengthMm.toFixed(4)} mm, not the ${descriptor.materialLengthMm} mm material, at this state`);
  }
  const total = geometry.path.totalLength, closed = descriptor.topology === 'closed';
  const route = closed ? total : Math.max(0, Math.min(total, routeMm ?? total));
  const samples = closed ? samplePath(geometry.path, PATH_BELT_SAMPLE_SPACING_MM) : samplePathPrefix(geometry.path, route, PATH_BELT_SAMPLE_SPACING_MM);
  return { geometry, samples, routeMm: route, totalLength: total, carried };
}

export function assertPathBeltSolvable(descriptor: PathBeltDescriptor): void {
  for (const name of Object.keys(descriptor.states)) {
    try { pathBeltPose(descriptor, name, name, 1); }
    catch (error) {
      fail(`State ${name} does not solve: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

interface PathBeltTooth {
  index: number;
  point: Vec2;
  normal: Vec2;
  materialDistance: number
}

export function pathBeltTeeth(pose: PathBeltPose, descriptor: PathBeltDescriptor): PathBeltTooth[] {
  const path = pose.geometry.path;
  const total = pose.totalLength;
  const closed = descriptor.topology === 'closed';
  const count = closed ? Math.max(1, Math.round(total / PATH_BELT_TOOTH_PITCH_MM)) : null;
  const spacing = closed ? total / (count as number) : PATH_BELT_TOOTH_PITCH_MM;
  const side = descriptor.teethSide === 'right' ? -1 : 1, teeth: PathBeltTooth[] = [];
  const wrapped = (distance: number) => closed ? ((distance % total) + total) % total : distance;
  const limit = closed ? (count as number) : Math.floor((pose.routeMm - PATH_BELT_TOOTH_PHASE_MM) / spacing) + 1;
  for (let index = 0; index < limit; index += 1) {
    const materialDistance = PATH_BELT_TOOTH_PHASE_MM + index * spacing;
    if (!closed && materialDistance > pose.routeMm) break;
    const wrappedDistance = wrapped(materialDistance);
    const frame = frameAtDistance(path, wrappedDistance);
    teeth.push({ index, point: frame.point, normal: [frame.normal[0] * side, frame.normal[1] * side], materialDistance: wrappedDistance });
  }
  return teeth;
}
