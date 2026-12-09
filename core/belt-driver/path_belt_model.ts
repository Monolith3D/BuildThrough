import { at } from '../checked.js';
import { buildLoopPath, buildPath, frameAtDistance, samplePath, samplePathPrefix, tangentFromWraps } from './path_solver.js';
import type { ArcFit, BeltPath, PathNode, PathSample, Topology, Vec2, WrapDirection } from './path_solver.js';

export const PATH_BELT_MODEL = 'path-belt';
export const HOLD_LENGTH = 'hold-length';
const PATH_BELT_LENGTH_TOLERANCE_MM = 0.01;
export const PATH_BELT_SAMPLE_SPACING_MM = 1;
export const PATH_BELT_MAX_LENGTH_MM = 2000;
export const PATH_BELT_TOOTH_PITCH_MM = 2;
const PATH_BELT_TOOTH_PHASE_MM = 1;
const COMMON_RADIUS_MAX_MM = 25;
const MIN_EFFECTIVE_RADIUS_MM = 0.5;

type PathBeltTopology = 'open' | 'closed';
type PathBeltCommonRadius = number | typeof HOLD_LENGTH;

type PathBeltAxis = 'x' | 'y';
const PATH_BELT_AXES: readonly PathBeltAxis[] = ['x', 'y'];

interface PathBeltFollow {
  carrier: string;
  axes: PathBeltAxis[];
}

interface PathBeltCarrierSpec {
  occurrence: string;
}

export type PathBeltCarrierOffsets = ReadonlyMap<string, Vec2>;

interface PathBeltNodeSpec {
  id: string;
  centreMm: Vec2;
  radiusMm: number;
  wrap?: WrapDirection;
  follows?: PathBeltFollow;
}

interface PathBeltState {
  routeMm?: number;
  offsets?: Record<string, Vec2>;
  radiiMm?: Record<string, number>;
  commonRadiusMm?: PathBeltCommonRadius;
}

export interface PathBeltDescriptor {
  kind: 'belt';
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
const FIELD_SETS = {
  root: new Set(['kind', 'model', 'label', 'topology', 'teethSide', 'plane', 'materialLengthMm', 'nodes', 'commonRadius', 'carriers', 'pulleyComponents', 'states', 'placement', 'appearance', 'buildCells', 'provenance', 'stateNotes', 'selection', 'modelOverrides', 'extends']),
  node: new Set(['id', 'centreMm', 'radiusMm', 'wrap', 'follows']),
  follows: new Set(['carrier', 'axes']),
  carrier: new Set(['occurrence']),
  state: new Set(['routeMm', 'offsets', 'radiiMm', 'commonRadiusMm']),
};

function strict(value: Record<string, unknown>, allowed: ReadonlySet<string>, label: string): void {
  const bad = Object.keys(value).filter(key => !allowed.has(key));
  if (bad.length) throw new PathBeltError(`${label} has unsupported fields: ${bad.sort().join(', ')}`);
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PathBeltError(`${label} must be an object`);
  return value as Record<string, unknown>;
}

export function validatePathBeltDescriptor(value: unknown, label = 'descriptor'): PathBeltDescriptor {
  const root = record(value, label);
  strict(root, FIELD_SETS.root, label);
  if (root.model !== PATH_BELT_MODEL) throw new PathBeltError(`${label}.model must be ${PATH_BELT_MODEL}`);
  if (root.kind !== 'belt') throw new PathBeltError(`${label}.kind must be belt`);
  if (root.extends !== undefined) throw new PathBeltError(`${label}.extends is not supported: a path belt is self-contained`);
  if (root.topology !== 'open' && root.topology !== 'closed') throw new PathBeltError(`${label}.topology must be open or closed`);
  const closed = root.topology === 'closed';
  if (root.teethSide !== undefined && root.teethSide !== 'left' && root.teethSide !== 'right') throw new PathBeltError(`${label}.teethSide must be left or right`);
  const plane = record(root.plane, `${label}.plane`);
  strict(plane, new Set(['zMm', 'widthMm']), `${label}.plane`);
  if (!isFiniteNumber(plane.zMm)) throw new PathBeltError(`${label}.plane.zMm must be a finite number`);
  if (!isFiniteNumber(plane.widthMm) || plane.widthMm <= 0) throw new PathBeltError(`${label}.plane.widthMm must be > 0`);
  if (root.materialLengthMm !== undefined && (!isFiniteNumber(root.materialLengthMm) || root.materialLengthMm <= 0)) {
    throw new PathBeltError(`${label}.materialLengthMm must be a positive number`);
  }
  if (closed && root.materialLengthMm === undefined) throw new PathBeltError(`${label}.materialLengthMm is required for a closed belt`);
  let carriers: Record<string, PathBeltCarrierSpec> | undefined;
  if (root.carriers !== undefined) {
    const declared = record(root.carriers, `${label}.carriers`);
    if (!Object.keys(declared).length) throw new PathBeltError(`${label}.carriers must declare at least one carrier`);
    carriers = {};
    for (const [name, raw] of Object.entries(declared)) {
      const where = `${label}.carriers.${name}`;
      const carrier = record(raw, where);
      strict(carrier, FIELD_SETS.carrier, where);
      if (typeof carrier.occurrence !== 'string' || !carrier.occurrence.trim()) throw new PathBeltError(`${where}.occurrence must name the assembly or part the nodes follow`);
      const segments = carrier.occurrence.split('+').map(segment => segment.trim());
      if (segments.some(segment => !segment)) throw new PathBeltError(`${where}.occurrence is a run of occurrence names joined by +, with no empty name`);
      carriers[name] = { occurrence: segments.join('+') };
    }
  }
  if (!Array.isArray(root.nodes)) throw new PathBeltError(`${label}.nodes must be a list`);
  if (root.nodes.length < (closed ? 3 : 2)) throw new PathBeltError(`${label}.nodes needs at least ${closed ? 3 : 2} nodes`);
  const ids = new Set<string>();
  const nodes: PathBeltNodeSpec[] = root.nodes.map((raw, index) => {
    const node = record(raw, `${label}.nodes[${index}]`);
    strict(node, FIELD_SETS.node, `${label}.nodes[${index}]`);
    if (typeof node.id !== 'string' || !node.id.trim()) throw new PathBeltError(`${label}.nodes[${index}].id must be a non-empty string`);
    if (ids.has(node.id)) throw new PathBeltError(`${label}.nodes repeats id ${node.id}`);
    ids.add(node.id);
    if (!isVec2(node.centreMm)) throw new PathBeltError(`${label}.nodes[${index}].centreMm must be [x, y] in millimetres`);
    if (!isFiniteNumber(node.radiusMm) || node.radiusMm < 0) throw new PathBeltError(`${label}.nodes[${index}].radiusMm must be >= 0`);
    if (node.radiusMm === 0) {
      if (node.wrap !== undefined) throw new PathBeltError(`${label}.nodes[${index}] is a fixed point and takes no wrap`);
    } else if (node.wrap !== 'ccw' && node.wrap !== 'cw') {
      throw new PathBeltError(`${label}.nodes[${index}] wraps a pulley and must name its wrap, ccw or cw`);
    }
    let follows: PathBeltFollow | undefined;
    if (node.follows !== undefined) {
      const where = `${label}.nodes[${index}].follows`;
      const binding = record(node.follows, where);
      strict(binding, FIELD_SETS.follows, where);
      if (typeof binding.carrier !== 'string' || !carriers || !Object.hasOwn(carriers, binding.carrier)) {
        throw new PathBeltError(`${where}.carrier must name a carrier the descriptor declares in carriers`);
      }
      let axes: PathBeltAxis[] = [...PATH_BELT_AXES];
      if (binding.axes !== undefined) {
        if (!Array.isArray(binding.axes) || !binding.axes.length || binding.axes.some(axis => !PATH_BELT_AXES.includes(axis as PathBeltAxis))) {
          throw new PathBeltError(`${where}.axes must be a non-empty list of x and y (the belt plane's own axes)`);
        }
        if (new Set(binding.axes).size !== binding.axes.length) throw new PathBeltError(`${where}.axes must not repeat an axis`);
        axes = PATH_BELT_AXES.filter(axis => (binding.axes as unknown[]).includes(axis));
      }
      follows = { carrier: binding.carrier, axes };
    }
    return {
      id: node.id,
      centreMm: [node.centreMm[0], node.centreMm[1]],
      radiusMm: node.radiusMm,
      ...(node.wrap !== undefined ? { wrap: node.wrap } : {}),
      ...(follows ? { follows } : {})
    };
  });
  if (carriers) {
    const used = new Set(nodes.flatMap(node => node.follows ? [node.follows.carrier] : []));
    const idle = Object.keys(carriers).filter(name => !used.has(name));
    if (idle.length) throw new PathBeltError(`${label}.carriers declares ${idle.sort().join(', ')}, which no node follows`);
  }
  if (!closed) {
    for (const end of [nodes[0], nodes[nodes.length - 1]]) {
      if (end && end.radiusMm !== 0) throw new PathBeltError(`An open belt ends on fixed points; ${end.id} has a radius`);
    }
  }
  const byId = new Map(nodes.map(node => [node.id, node]));
  let commonRadius: { nodes: string[] } | undefined;
  if (root.commonRadius !== undefined) {
    const common = record(root.commonRadius, `${label}.commonRadius`);
    strict(common, new Set(['nodes']), `${label}.commonRadius`);
    if (!Array.isArray(common.nodes) || !common.nodes.length) throw new PathBeltError(`${label}.commonRadius.nodes must be a non-empty list`);
    const names = common.nodes.map((id, index) => {
      if (typeof id !== 'string') throw new PathBeltError(`${label}.commonRadius.nodes[${index}] names no node`);
      const node = byId.get(id);
      if (!node) throw new PathBeltError(`${label}.commonRadius.nodes[${index}] names no node`);
      if (node.radiusMm <= 0) throw new PathBeltError(`${label}.commonRadius.nodes[${index}] ${id} is a fixed point, not a pulley`);
      return id;
    });
    if (new Set(names).size !== names.length) throw new PathBeltError(`${label}.commonRadius.nodes must not repeat a node`);
    commonRadius = { nodes: names };
  }
  const states = record(root.states, `${label}.states`);
  if (!Object.keys(states).length) throw new PathBeltError(`${label}.states must declare at least one state`);
  const normalizedStates: Record<string, PathBeltState> = {};
  for (const [name, raw] of Object.entries(states)) {
    const where = `${label}.states.${name}`;
    const state = record(raw, where);
    strict(state, FIELD_SETS.state, where);
    const out: PathBeltState = {};
    if (state.routeMm !== undefined) {
      if (closed) throw new PathBeltError(`${where}.routeMm does not apply to a closed belt, which is always whole`);
      if (!isFiniteNumber(state.routeMm) || state.routeMm < 0) throw new PathBeltError(`${where}.routeMm must be >= 0`);
      out.routeMm = state.routeMm;
    }
    if (state.offsets !== undefined) {
      const offsets = record(state.offsets, `${where}.offsets`);
      out.offsets = {};
      for (const [id, offset] of Object.entries(offsets)) {
        if (!byId.has(id)) throw new PathBeltError(`${where}.offsets names unknown node ${id}`);
        if (!isVec2(offset)) throw new PathBeltError(`${where}.offsets.${id} must be [dx, dy] in millimetres`);
        out.offsets[id] = [offset[0], offset[1]];
      }
    }
    if (state.radiiMm !== undefined) {
      const radii = record(state.radiiMm, `${where}.radiiMm`);
      out.radiiMm = {};
      for (const [id, radius] of Object.entries(radii)) {
        const node = byId.get(id);
        if (!node || node.radiusMm <= 0) throw new PathBeltError(`${where}.radiiMm names ${id}, which is not a pulley`);
        if (commonRadius?.nodes.includes(id)) throw new PathBeltError(`${where}.radiiMm sets ${id}, which the common radius owns`);
        if (!isFiniteNumber(radius) || radius <= 0) throw new PathBeltError(`${where}.radiiMm.${id} must be > 0`);
        out.radiiMm[id] = radius;
      }
    }
    if (state.commonRadiusMm !== undefined) {
      if (!commonRadius) throw new PathBeltError(`${where}.commonRadiusMm needs a commonRadius group`);
      if (state.commonRadiusMm === HOLD_LENGTH) {
        if (root.materialLengthMm === undefined) throw new PathBeltError(`${where} holds the length, which needs materialLengthMm`);
      } else if (!isFiniteNumber(state.commonRadiusMm)) {
        throw new PathBeltError(`${where}.commonRadiusMm must be a number or ${HOLD_LENGTH}`);
      } else if (closed) {
        throw new PathBeltError(`${where}.commonRadiusMm on a closed belt must be ${HOLD_LENGTH}: a loop's length is fixed by its material`);
      }
      out.commonRadiusMm = state.commonRadiusMm;
    } else if (commonRadius && closed) {
      throw new PathBeltError(`${where} must declare commonRadiusMm: ${HOLD_LENGTH} (the loop's common radius is solved, never guessed)`);
    }
    normalizedStates[name] = out;
  }
  let pulleyComponents: string[] | undefined;
  if (root.pulleyComponents !== undefined) {
    if (!Array.isArray(root.pulleyComponents) || root.pulleyComponents.some((item: unknown) => typeof item !== 'string' || !item.trim())) {
      throw new PathBeltError(`${label}.pulleyComponents must be a list of non-empty component names`);
    }
    pulleyComponents = (root.pulleyComponents as string[]).map(item => item.trim());
  }
  return {
    kind: 'belt',
    model: PATH_BELT_MODEL,
    ...(typeof root.label === 'string' ? { label: root.label } : {}),
    topology: root.topology,
    ...(root.teethSide !== undefined ? {teethSide: root.teethSide} : {}),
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

function baseRadius(descriptor: PathBeltDescriptor, id: string): number {
  return at(descriptor.nodes.filter(node => node.id === id), 0).radiusMm;
}

interface ResolvedState {
  routeMm: number | null;
  offsets: Map<string, Vec2>;
  explicitRadii: Map<string, number>;
  common: PathBeltCommonRadius;
}

function resolveState(descriptor: PathBeltDescriptor, name: string): ResolvedState {
  const state = descriptor.states[name];
  if (!state) throw new PathBeltError(`Path belt declares no state ${name}`);
  return {
    routeMm: state.routeMm ?? null,
    offsets: new Map(Object.entries(state.offsets ?? {})),
    explicitRadii: new Map(Object.entries(state.radiiMm ?? {})),
    common: state.commonRadiusMm ?? 0
  };
}

interface PathBeltGeometry {
  nodes: PathNode[];
  topology: Topology;
  path: BeltPath;
  commonRadiusMm: number;
  loopLengthMm: number;
  lengthErrorMm: number | null;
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
    let radius = explicit ?? node.radiusMm;
    if (explicit === undefined && group.has(node.id)) radius += commonRadiusMm;
    if (!(radius >= 0)) throw new PathBeltError(`Node ${node.id} would take a negative radius (${radius.toFixed(3)} mm)`);
    return {id: node.id, center_mm: [node.centreMm[0] + offset[0], node.centreMm[1] + offset[1]], radius_mm: radius};
  });
  const count = nodes.length;
  const closed = descriptor.topology === 'closed';
  const spans = closed ? count : count - 1;
  const tangents = Array.from({length: spans}, (_value, index) => {
    const next = (index + 1) % count;
    return tangentFromWraps(at(nodes, index), at(nodes, next), at(descriptor.nodes, index).wrap ?? null, at(descriptor.nodes, next).wrap ?? null);
  });
  const arcsByNode: Record<string, ArcFit> = {};
  descriptor.nodes.forEach(node => {
    if (node.wrap) arcsByNode[node.id] = {direction: node.wrap, fitErrorMm: 0};
  });
  const topology: Topology = {tangents, arcsByNode};
  const path = closed ? buildLoopPath(nodes, topology) : buildPath(nodes, topology);
  if (path.totalLength > PATH_BELT_MAX_LENGTH_MM) throw new PathBeltError(`Belt route is ${path.totalLength.toFixed(1)} mm, past the ${PATH_BELT_MAX_LENGTH_MM} mm limit`);
  const lengthErrorMm = closed && descriptor.materialLengthMm !== undefined ? path.totalLength - descriptor.materialLengthMm : null;
  return {nodes, topology, path, commonRadiusMm, loopLengthMm: path.totalLength, lengthErrorMm};
}

function holdCommonRadius(descriptor: PathBeltDescriptor, input: { offsets: Map<string, Vec2>; explicitRadii: Map<string, number>; routeMm: number | null }): number {
  const target = descriptor.materialLengthMm;
  const group = descriptor.commonRadius?.nodes ?? [];
  if (target === undefined || !group.length) throw new PathBeltError('Holding the length needs materialLengthMm and a commonRadius group');
  const smallest = Math.min(...group.map(id => baseRadius(descriptor, id)));
  const lowest = MIN_EFFECTIVE_RADIUS_MM - smallest;
  const loopError = (addition: number): number => {
    try {
      return solveGeometry(descriptor, input, addition).path.totalLength - target;
    } catch {
      return Number.NaN;
    }
  };
  let low = lowest, high = COMMON_RADIUS_MAX_MM;
  const atLow = loopError(low), atHigh = loopError(high);
  if (!Number.isFinite(atLow) || !Number.isFinite(atHigh) || atLow > 0 || atHigh < 0) {
    throw new PathBeltError(`The ${target.toFixed(3)} mm material cannot hold this loop: the common radius would need to leave ${MIN_EFFECTIVE_RADIUS_MM} mm to ${COMMON_RADIUS_MAX_MM} mm`);
  }
  for (let step = 0; step < 200 && high - low > 1e-12; step += 1) {
    const middle = (low + high) / 2;
    const error = loopError(middle);
    if (!Number.isFinite(error)) throw new PathBeltError(`The loop could not be solved at a common radius of ${middle.toFixed(4)} mm`);
    if (error <= 0) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

export interface PathBeltPose {
  geometry: PathBeltGeometry;
  samples: PathSample[];
  routeMm: number;
  totalLength: number;
  carried: Map<string, Vec2>;
}

export function pathBeltFollowsCarriers(descriptor: PathBeltDescriptor): boolean {
  return descriptor.nodes.some(node => !!node.follows);
}

function carriedOffsets(descriptor: PathBeltDescriptor, carriers: PathBeltCarrierOffsets | undefined): Map<string, Vec2> {
  const carried = new Map<string, Vec2>();
  if (!carriers || !carriers.size) return carried;
  for (const node of descriptor.nodes) {
    const follows = node.follows;
    const offset = follows ? carriers.get(follows.carrier) : undefined;
    if (!follows || !offset) continue;
    if (!isVec2(offset)) throw new PathBeltError(`Carrier ${follows.carrier} has no finite displacement`);
    const dx = follows.axes.includes('x') ? offset[0] : 0, dy = follows.axes.includes('y') ? offset[1] : 0;
    if (dx !== 0 || dy !== 0) carried.set(node.id, [dx, dy]);
  }
  return carried;
}

export function pathBeltPose(descriptor: PathBeltDescriptor, startState: string, endState: string, progress: number, carriers?: PathBeltCarrierOffsets): PathBeltPose {
  const from = resolveState(descriptor, startState), to = resolveState(descriptor, endState);
  const u = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  const mix = (a: number, b: number) => a + (b - a) * u;
  const offsetIds = new Set([...from.offsets.keys(), ...to.offsets.keys()]);
  const offsets = new Map<string, Vec2>();
  offsetIds.forEach(id => {
    const a = from.offsets.get(id) ?? [0, 0], b = to.offsets.get(id) ?? [0, 0];
    offsets.set(id, [mix(a[0], b[0]), mix(a[1], b[1])]);
  });
  const carried = carriedOffsets(descriptor, carriers);
  carried.forEach((shift, id) => {
    const own = offsets.get(id) ?? [0, 0];
    offsets.set(id, [own[0] + shift[0], own[1] + shift[1]]);
  });
  const explicitIds = new Set([...from.explicitRadii.keys(), ...to.explicitRadii.keys()]);
  const explicitRadii = new Map<string, number>();
  explicitIds.forEach(id => {
    const a = from.explicitRadii.get(id) ?? baseRadius(descriptor, id), b = to.explicitRadii.get(id) ?? baseRadius(descriptor, id);
    explicitRadii.set(id, mix(a, b));
  });
  let routeMm: number | null;
  if (from.routeMm === null && to.routeMm === null) routeMm = null;
  else if (from.routeMm === null || to.routeMm === null) routeMm = u <= 0 ? from.routeMm : u >= 1 ? to.routeMm : null;
  else routeMm = mix(from.routeMm, to.routeMm);
  const input = {offsets, explicitRadii, routeMm};
  const common = from.common !== HOLD_LENGTH && to.common !== HOLD_LENGTH
    ? mix(from.common, to.common)
    : HOLD_LENGTH;
  const commonRadiusMm = common === HOLD_LENGTH ? holdCommonRadius(descriptor, input) : common;
  const geometry = solveGeometry(descriptor, input, commonRadiusMm);
  if (descriptor.topology === 'closed' && descriptor.materialLengthMm !== undefined
    && Math.abs(geometry.lengthErrorMm ?? 0) > PATH_BELT_LENGTH_TOLERANCE_MM) {
    throw new PathBeltError(`The loop is ${geometry.loopLengthMm.toFixed(4)} mm, not the ${descriptor.materialLengthMm} mm material, at this state`);
  }
  const total = geometry.path.totalLength;
  const route = descriptor.topology === 'closed' ? total : Math.max(0, Math.min(total, routeMm ?? total));
  const samples = descriptor.topology === 'closed'
    ? samplePath(geometry.path, PATH_BELT_SAMPLE_SPACING_MM)
    : samplePathPrefix(geometry.path, route, PATH_BELT_SAMPLE_SPACING_MM);
  return {geometry, samples, routeMm: route, totalLength: total, carried};
}

export function assertPathBeltSolvable(descriptor: PathBeltDescriptor): void {
  for (const name of Object.keys(descriptor.states)) {
    try {
      pathBeltPose(descriptor, name, name, 1);
    } catch (error) {
      throw new PathBeltError(`State ${name} does not solve: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

export interface PathBeltTooth { index: number; point: Vec2; normal: Vec2; materialDistance: number }

export function pathBeltTeeth(pose: PathBeltPose, descriptor: PathBeltDescriptor): PathBeltTooth[] {
  const path = pose.geometry.path;
  const total = pose.totalLength;
  const closed = descriptor.topology === 'closed';
  const count = closed ? Math.max(1, Math.round(total / PATH_BELT_TOOTH_PITCH_MM)) : null;
  const spacing = closed ? total / (count as number) : PATH_BELT_TOOTH_PITCH_MM;
  const teeth: PathBeltTooth[] = [];
  const wrapped = (distance: number) => closed ? ((distance % total) + total) % total : distance;
  const limit = closed ? (count as number) : Math.floor((pose.routeMm - PATH_BELT_TOOTH_PHASE_MM) / spacing) + 1;
  for (let index = 0; index < limit; index += 1) {
    const materialDistance = closed ? index * spacing + PATH_BELT_TOOTH_PHASE_MM : PATH_BELT_TOOTH_PHASE_MM + index * spacing;
    if (!closed && materialDistance > pose.routeMm) break;
    const frame = frameAtDistance(path, wrapped(materialDistance));
    const side = descriptor.teethSide === 'right' ? -1 : 1;
    teeth.push({index, point: frame.point, normal: [frame.normal[0] * side, frame.normal[1] * side], materialDistance: wrapped(materialDistance)});
  }
  return teeth;
}
