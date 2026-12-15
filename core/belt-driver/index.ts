import * as THREE from 'three';
import { at } from '../checked.js';
import { SmartBeltSolver, type ArcPrimitive, type BeltPath, type Primitive } from './path_solver.js';
import { ZBeltModel, type ZBeltModelApi, type ZBeltSpec, type ZPose, type ZSample } from './z_belt_model.js';
import { GT2_PROFILE } from './xy_belt_data.js';
import { registerXYBeltData, variantKeyFor, xyBeltModelFor, xyBeltTeeth, type XYBeltModelApi, type XYPose } from './xy_belt_model.js';
import { PATH_BELT_MODEL, PATH_BELT_MAX_LENGTH_MM, PATH_BELT_SAMPLE_SPACING_MM, PATH_BELT_TOOTH_PITCH_MM, pathBeltFollowsCarriers, pathBeltPose, pathBeltTeeth, validatePathBeltDescriptor, type PathBeltDescriptor, type PathBeltPose } from './path_belt_model.js';
import type { BuilderRegistryEntry } from '../state.js';
import { registerSmartObjectDriver, type SmartObjectDrivenRotation, type SmartObjectInstance, type SmartObjectInstanceContext } from '../smart-objects.js';
import { effectiveMatrixMm } from '../placement.js';
import { activeBuild, inBuild, variantInBuild } from '../sequence.js';
import { printerGantrySelection } from '../printer-config.js';
import { CONFIGURATION_STATE } from '../state-configuration.js';
import { MATRIX_STATE } from '../state-matrix.js';
import { MODEL_STATE } from '../state-model.js';
import { inVar } from '../util.js';

type RibbonSample = { point: [number, number]; distanceAlong: number };
interface BeltStateSpec {
  progress?: number;
  progressInto?: [number, number];
  progressThrough?: [number];
  progressPastClamp?: [number, number];
  progressShortOf?: [number, number];
  progressSpec?: string;
  bend?: number;
  entryDrop?: number
}
interface BeltConfigValue<T> {
  axis: string;
  field?: string;
  values: Record<string, T>;
  default: T
}
interface BeltDescriptor {
  kind: string;
  model: string;
  label?: string;
  extends?: string;
  paths?: string;
  pulleyComponents?: string[];
  states?: Record<string, BeltStateSpec>;
  modelOverrides?: Record<string, number>;
  placement?: { baseTransform?: number[] | null; note?: string; seat?: { station: string; container: string } };
  clampSeat?: { components: string[]; clampToBelt: number[] };
  selection?: { family: BeltConfigValue<string>; platform: BeltConfigValue<string>; widthMm: BeltConfigValue<number>; frontNp: BeltConfigValue<boolean>; rearNp: BeltConfigValue<boolean> };
  appearance?: { body: string; teeth: string };
  buildCells?: Record<string, Record<string, string>>;
  provenance?: unknown;
}
interface SmartObjectDescriptorDocument { format: string; descriptors: Record<string, BeltDescriptor> }
export interface XYBeltSelection { family: string; variantKey: string; widthMm: number }

const RIBBON_CAPACITY = 512;
const Z_RIBBON_TOLERANCE_MM = 0.04;
const TOOTH_CAPACITY = 600;
const DESCRIPTOR_FORMAT = 'monolith-smart-objects-v1';
const IDENTITY16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const END_MARKER_MM = 10;
const TOOTH_LENGTH_MM = 1.05;
const TOOTH_ROOT_OVERLAP_MM = 0.05;
const END_MARKER_GEOMETRY = new THREE.BoxGeometry(END_MARKER_MM, END_MARKER_MM, END_MARKER_MM);
const BELT_BODY_FALLBACK = { color: 0x69747c, roughness: 0.82, metalness: 0.03, side: THREE.DoubleSide } as const;
const BELT_TOOTH_FALLBACK = { color: 0xc1c9ce, roughness: 0.78, metalness: 0.02 } as const;
const RIBBON_FACES = 4;
const RIBBON_STRIDE = RIBBON_FACES * 2;
const RIBBON_STATION_FLOATS = RIBBON_STRIDE * 3;
const RIBBON_STATION_UVS = RIBBON_STRIDE * 2;
const RIBBON_SEGMENT_INDICES = RIBBON_FACES * 6;
const REFERENCE_BELT_WIDTH_MM = 9;
const TOOTHED_NODE_RADIUS_MM = 6.05;
const TOOTHED_NODE_RADIUS_TOLERANCE_MM = 0.1;
const PULLEY_RADIANS_PER_MM = (Math.PI * 2) / 40;
const CONTACT_AXIS_TOLERANCE_MM = 0.05, CONTACT_AXIS_PARALLEL = 0.999;
const PATH_BELT_RIBBON_CAPACITY = Math.ceil(PATH_BELT_MAX_LENGTH_MM / PATH_BELT_SAMPLE_SPACING_MM) + 16;
const PATH_BELT_TOOTH_CAPACITY = Math.ceil(PATH_BELT_MAX_LENGTH_MM / PATH_BELT_TOOTH_PITCH_MM) + 8;
const _beltRotation = new THREE.Matrix4();
const _partAxis = new THREE.Vector3();
const _partOrigin = new THREE.Vector3();
const _contactDelta = new THREE.Vector3();
const _carrierNow = new THREE.Vector3();
const _carrierSeat = new THREE.Vector3();
const NO_CARRIERS: ReadonlyMap<string, [number, number]> = new Map();

function beltEndMarker(role: string): THREE.Mesh {
  const m = new THREE.Mesh(END_MARKER_GEOMETRY, new THREE.MeshBasicMaterial({ visible: false }));
  m.frustumCulled = false;
  m.userData.beltEnd = role;
  m.name = 'belt end - ' + role;
  return m;
}
function placeBeltEndMarker(marker: THREE.Mesh, point: [number, number] | number[] | null, z = 0) {
  marker.visible = !!point;
  if (point) marker.position.set(point[0], point[1], z);
}
const zNormalOf = (matrix: THREE.Matrix4) => new THREE.Vector3(0, 0, 1).applyMatrix4(_beltRotation.extractRotation(matrix)).normalize();
const baseMatrixOf = (descriptor: BeltDescriptor) => {
  const b = descriptor.placement?.baseTransform;
  return new THREE.Matrix4().fromArray(Array.isArray(b) && b.length === 16 ? b : IDENTITY16);
};
const activeInBuild = (key: string, entry: BuilderRegistryEntry, vi: number) => inVar(entry, vi) && variantInBuild(key, vi) && inBuild(key);

export function beltPlaneShiftMm(base: THREE.Matrix4, placement: THREE.Matrix4, referenceWidthMm: number, widthMm: number, planeCentreMm: number): number {
  const slack = (referenceWidthMm - widthMm) / 2;
  if (!Number.isFinite(slack) || Math.abs(slack) < 1e-9) return 0;
  const baseNormal = zNormalOf(base);
  const centre = new THREE.Vector3().setFromMatrixPosition(base).dot(baseNormal);
  if (Math.abs(Math.abs(centre) - Math.abs(planeCentreMm)) > 0.01) throw new Error('XY belt plane sits ' + centre.toFixed(3) + ' mm from the stack middle, not the measured ' + Math.abs(planeCentreMm) + ' mm');
  return -Math.sign(centre) * Math.sign(zNormalOf(placement).dot(baseNormal)) * slack;
}
function wrapApex(path: BeltPath, node: string): [number, number] | null {
  const arc = path.primitives.find((p): p is ArcPrimitive => p.type === 'arc' && p.node === node);
  if (!arc || !Array.isArray(arc.center) || typeof arc.radius !== 'number' || typeof arc.startAngle !== 'number' || typeof arc.sweep !== 'number') return null;
  const angle = arc.startAngle + arc.sweep / 2;
  return [arc.center[0] + Math.cos(angle) * arc.radius, arc.center[1] + Math.sin(angle) * arc.radius];
}

export function beltDescriptor(id: string): BeltDescriptor {
  const doc = MODEL_STATE.smartObjectDescriptors as SmartObjectDescriptorDocument | null | undefined;
  if (!doc || doc.format !== DESCRIPTOR_FORMAT) throw new Error('Project smart-object descriptors are not loaded');
  const own = doc.descriptors?.[id];
  if (!own) throw new Error('Unknown smart-object descriptor ' + id);
  let descriptor = own;
  if (typeof own.extends === 'string' && own.extends) {
    const base = doc.descriptors?.[own.extends];
    if (!base) throw new Error('Descriptor ' + id + ' extends unknown descriptor ' + own.extends);
    if (typeof base.extends === 'string' && base.extends) throw new Error('Descriptor inheritance is single-level: ' + own.extends + ' may not extend further');
    descriptor = { ...base, ...own };
  }
  if (descriptor.model !== 'z-belt' && descriptor.model !== 'xy-belt' && descriptor.model !== PATH_BELT_MODEL) throw new Error('Descriptor ' + id + ' targets unsupported belt model ' + descriptor.model);
  return descriptor;
}

function occurrenceMatrixMm(key: string): number[] {
  const entry = MODEL_STATE.registry.get(key);
  if (!entry || !Array.isArray(entry.m) || entry.m.length !== 16) throw new Error('Belt seat occurrence ' + key + ' has no registry matrix');
  return effectiveMatrixMm(entry);
}
export function beltConfig(descriptor: BeltDescriptor): Record<string, string> {
  const defaults: Record<string, string> = {};
  for (const axis of MATRIX_STATE.MAT?.axes || []) {
    const v = (axis.values || []).find(r => r.default) || axis.values?.[0];
    if (v?.code != null) defaults[axis.id] = String(v.code);
  }
  const build = activeBuild();
  const config: Record<string, string> = { ...defaults, ...(build ? {} : (CONFIGURATION_STATE.treeCfg || {})), ...((build?.config || {}) as Record<string, string>) };
  for (const [axis, marks] of Object.entries(descriptor.buildCells || {})) {
    const needed = Object.keys(marks).filter(code => marks[code] === 'need');
    if (needed.length && !needed.includes(config[axis] ?? '')) config[axis] = at(needed, 0);
  }
  return config;
}
function beltConfigValue<T>(spec: BeltConfigValue<T>, config: Record<string, string>): T {
  let code: string | undefined = config[spec.axis];
  if (spec.field !== undefined) {
    const direct = config[spec.field];
    if (direct != null) code = direct;
    else {
      const axis = (MATRIX_STATE.MAT?.axes || []).find(r => r.id === spec.axis);
      const pos = Array.isArray(axis?.codeFields) ? axis.codeFields.indexOf(spec.field) : -1;
      const parts = (axis?.values || []).find(r => r.code === code)?.codeParts;
      code = pos >= 0 && Array.isArray(parts) ? parts[pos] : undefined;
    }
  }
  if (code == null || !Object.hasOwn(spec.values, code)) return spec.default;
  const value = spec.values[code];
  if (value === undefined) throw new TypeError('belt config value ' + code + ' is missing');
  return value;
}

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

function localNormal(samples: readonly { point: [number, number]; primitiveIndex?: number; t?: number }[], index: number, path?: BeltPath): [number, number] {
  const sample = at(samples, index);
  const prim = sample.primitiveIndex === undefined ? undefined : path?.primitives[sample.primitiveIndex];
  if (prim?.type === 'arc' && sample.t !== undefined && SmartBeltSolver.distance(sample.point, SmartBeltSolver.samplePrimitive(prim, sample.t)) < 1e-7) {
    const t = SmartBeltSolver.primitiveTangent(prim, sample.t);
    return [-t[1], t[0]];
  }
  const a = at(samples, Math.max(0, index - 1)).point;
  const b = at(samples, Math.min(samples.length - 1, index + 1)).point;
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
}
const toothGeometry = (depth: number, width: number) => new THREE.BoxGeometry(depth, TOOTH_LENGTH_MM, width * 0.99);

function toothRootOffset(samples: readonly RibbonSample[], point: [number, number], normal: [number, number], distance: number, root: number, normalAt: (i: number) => [number, number]): number {
  const half = TOOTH_LENGTH_MM / 2, tan: [number, number] = [normal[1], -normal[0]];
  let low = 0, high = samples.length - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (at(samples, mid).distanceAlong < distance - TOOTH_LENGTH_MM) low = mid + 1;
    else high = mid;
  }
  const foot = (i: number): [number, number] => {
    const s = at(samples, i);
    const n = normalAt(i);
    const x = s.point[0] + n[0] * root - point[0];
    const y = s.point[1] + n[1] * root - point[1];
    return [x * tan[0] + y * tan[1], x * normal[0] + y * normal[1]];
  };
  let fitted = root;
  for (let i = Math.max(0, low - 1); i < samples.length - 1; i++) {
    const a = foot(i);
    const b = foot(i + 1);
    const dy = b[0] - a[0];
    if (Math.max(a[0], b[0]) >= -half && Math.min(a[0], b[0]) <= half) {
      if (Math.abs(dy) < 1e-10) fitted = Math.min(fitted, a[1], b[1]);
      else {
        const lo = Math.max(0, Math.min((-half - a[0]) / dy, (half - a[0]) / dy));
        const hi = Math.min(1, Math.max((-half - a[0]) / dy, (half - a[0]) / dy));
        fitted = Math.min(fitted, a[1] + (b[1] - a[1]) * lo, a[1] + (b[1] - a[1]) * hi);
      }
    }
    if (at(samples, i + 1).distanceAlong > distance + TOOTH_LENGTH_MM) break;
  }
  return fitted - TOOTH_ROOT_OVERLAP_MM;
}

function beltMaterials(descriptor?: BeltDescriptor, installed = false) {
  const body = new THREE.MeshStandardMaterial(BELT_BODY_FALLBACK);
  const tooth = new THREE.MeshStandardMaterial(BELT_TOOTH_FALLBACK);
  if (installed) {
    body.name = 'Rubber (Black)';
    body.userData.materialId = 'n:rubber-black';
    tooth.name = 'Belt Tooth Fabric';
    tooth.userData.materialId = 'n:gates-belt-face';
  } else {
    body.name = descriptor?.appearance?.body || 'Rubber - Soft';
    tooth.name = descriptor?.appearance?.teeth || 'Belt Tooth Face';
  }
  return { body, tooth };
}
function createRibbonGeometry(capacity: number, withUv: boolean, dynamic: boolean): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  const usage = dynamic ? THREE.DynamicDrawUsage : THREE.StaticDrawUsage;
  const indices: number[] = [];
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(capacity * RIBBON_STATION_FLOATS), 3).setUsage(usage));
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(capacity * RIBBON_STATION_FLOATS), 3).setUsage(usage));
  if (withUv) geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(capacity * RIBBON_STATION_UVS), 2).setUsage(usage));
  for (let i = 0; i < capacity - 1; i++) for (let face = 0; face < RIBBON_FACES; face++) {
    const a = i * RIBBON_STRIDE + face * 2;
    const b = (i + 1) * RIBBON_STRIDE + face * 2;
    indices.push(a, b, b + 1, a, b + 1, a + 1);
  }
  geometry.setIndex(indices);
  return geometry;
}

interface BeltRig<M extends Record<string, THREE.Mesh>> {
  root: THREE.Group;
  ribbon: THREE.Mesh;
  teethMesh: THREE.InstancedMesh;
  endMarkers: M;
  meshes: THREE.Mesh[];
  hide: () => void;
  dispose: () => void
}
function createBeltRig<R extends Record<string, string>>(
  descriptor: BeltDescriptor, parent: THREE.Object3D,
  options: { capacity: number; toothCapacity: number; toothDepth: number; toothWidth: number; withUv: boolean; markers: R }
): BeltRig<{ [K in keyof R]: THREE.Mesh }> {
  const root = new THREE.Group();
  parent.add(root);
  const { body, tooth } = beltMaterials(descriptor);
  const ribbon = new THREE.Mesh(createRibbonGeometry(options.capacity, options.withUv, true), body);
  ribbon.frustumCulled = false;
  ribbon.userData.noFrame = true;
  const teethMesh = new THREE.InstancedMesh(toothGeometry(options.toothDepth, options.toothWidth), tooth, options.toothCapacity);
  teethMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  teethMesh.frustumCulled = false;
  teethMesh.count = 0;
  ribbon.add(teethMesh);
  root.add(ribbon);
  const endMarkers = Object.fromEntries(Object.entries(options.markers).map(([k, role]) => {
    const m = beltEndMarker(role);
    root.add(m);
    return [k, m];
  })) as { [K in keyof R]: THREE.Mesh };
  const markerList = Object.values(endMarkers);
  return {
    root, ribbon, teethMesh, endMarkers, meshes: [ribbon, ...markerList],
    hide() {
      ribbon.visible = false;
      markerList.forEach(m => { m.visible = false; });
    },
    dispose() {
      root.parent?.remove(root);
      ribbon.geometry.dispose();
      body.dispose();
      teethMesh.geometry.dispose();
      tooth.dispose();
      teethMesh.dispose();
    }
  };
}
function createInstalledBelt(options: { stationCount: number; toothCount: number; toothDepth: number; toothWidth: number; withUv: boolean }) {
  const geometry = createRibbonGeometry(options.stationCount, options.withUv, false);
  const { body, tooth } = beltMaterials(undefined, true);
  const ribbon = new THREE.Mesh(geometry, body);
  const teeth = new THREE.InstancedMesh(toothGeometry(options.toothDepth, options.toothWidth), tooth, options.toothCount);
  teeth.frustumCulled = false;
  ribbon.add(teeth);
  return { ribbon, geometry, teeth };
}

interface RibbonUpdateSpec {
  halfWidth: number;
  outerOffset: number;
  innerOffset: number;
  inward: number;
  centreZ?: number;
  uvPitch?: number;
  overflowError: string;
  normalAt: (i: number) => [number, number]
}
function updateBeltRibbon(geometry: THREE.BufferGeometry, samples: readonly RibbonSample[], spec: RibbonUpdateSpec) {
  const posAttr = geometry.getAttribute('position') as THREE.BufferAttribute;
  const normAttr = geometry.getAttribute('normal') as THREE.BufferAttribute;
  const uvAttr = spec.uvPitch ? geometry.getAttribute('uv') as THREE.BufferAttribute : null;
  const positions = posAttr.array as Float32Array;
  const normals = normAttr.array as Float32Array;
  const uvs = uvAttr ? uvAttr.array as Float32Array : null;
  const capacity = positions.length / RIBBON_STATION_FLOATS;
  if (samples.length < 2) {
    geometry.setDrawRange(0, 0);
    return;
  }
  if (samples.length > capacity) throw new Error(spec.overflowError);
  const centreZ = spec.centreZ ?? 0;
  const low = centreZ - spec.halfWidth;
  const high = centreZ + spec.halfWidth;
  for (let i = 0; i < samples.length; i++) {
    const s = at(samples, i);
    const p = s.point;
    const n = spec.normalAt(i);
    const o = i * RIBBON_STATION_FLOATS;
    const ox = p[0] + n[0] * spec.outerOffset;
    const oy = p[1] + n[1] * spec.outerOffset;
    const ix = p[0] + n[0] * spec.innerOffset;
    const iy = p[1] + n[1] * spec.innerOffset;
    const fx = n[0] * spec.inward;
    const fy = n[1] * spec.inward;
    positions.set([ox, oy, low, ix, iy, low, ix, iy, low, ix, iy, high, ix, iy, high, ox, oy, high, ox, oy, high, ox, oy, low], o);
    normals.set([0, 0, -1, 0, 0, -1, fx, fy, 0, fx, fy, 0, 0, 0, 1, 0, 0, 1, -fx, -fy, 0, -fx, -fy, 0], o);
    if (uvs && spec.uvPitch) {
      const u = s.distanceAlong / spec.uvPitch;
      uvs.set([u, 0, u, 0.333, u, 0.333, u, 0.667, u, 0.667, u, 1, u, 1, u, 0], i * RIBBON_STATION_UVS);
    }
  }
  const last = (samples.length - 1) * RIBBON_STATION_FLOATS, end = samples.length * RIBBON_STATION_FLOATS;
  const finalPos = positions.slice(last, end);
  const finalNorm = normals.slice(last, end);
  const finalUvs = uvs ? uvs.slice((samples.length - 1) * RIBBON_STATION_UVS, samples.length * RIBBON_STATION_UVS) : null;
  for (let i = samples.length; i < capacity; i++) {
    positions.set(finalPos, i * RIBBON_STATION_FLOATS);
    normals.set(finalNorm, i * RIBBON_STATION_FLOATS);
    if (uvs && finalUvs) uvs.set(finalUvs, i * RIBBON_STATION_UVS);
  }
  posAttr.needsUpdate = true;
  normAttr.needsUpdate = true;
  if (uvAttr) uvAttr.needsUpdate = true;
  geometry.setDrawRange(0, (samples.length - 1) * RIBBON_SEGMENT_INDICES);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
}

interface ToothRow {
  index: number;
  point: [number, number];
  normal: [number, number];
  materialDistance: number
}
function updateBeltTeeth(teethMesh: THREE.InstancedMesh, rows: readonly ToothRow[], spec: { rendered: readonly RibbonSample[]; rootBase: number; tip: number; depth: number; scaleZ?: number; centreZ?: number; overflowError: string; normalAt: (i: number) => [number, number] }) {
  if (rows.length > teethMesh.instanceMatrix.count) throw new Error(spec.overflowError);
  const m = new THREE.Matrix4();
  const scale = new THREE.Vector3(1, 1, spec.scaleZ ?? 1);
  const centreZ = spec.centreZ ?? 0;
  for (const tooth of rows) {
    const root = toothRootOffset(spec.rendered, tooth.point, tooth.normal, tooth.materialDistance, spec.rootBase, spec.normalAt);
    const centre = (spec.tip + root) / 2;
    m.makeRotationZ(Math.atan2(tooth.normal[1], tooth.normal[0]));
    scale.x = (spec.tip - root) / spec.depth;
    m.scale(scale);
    m.setPosition(tooth.point[0] + tooth.normal[0] * centre, tooth.point[1] + tooth.normal[1] * centre, centreZ);
    teethMesh.setMatrixAt(tooth.index, m);
  }
  teethMesh.count = rows.length;
  teethMesh.instanceMatrix.needsUpdate = true;
}

const updateZRibbon = (geometry: THREE.BufferGeometry, samples: ZSample[], spec: ZBeltSpec, path?: BeltPath) =>
  updateBeltRibbon(geometry, samples, { halfWidth: spec.width / 2, outerOffset: spec.backingDepth, innerOffset: 0, inward: -1, overflowError: 'Belt sampling exceeded the fixed ribbon capacity', normalAt: i => localNormal(samples, i, path) });
const updateZTeeth = (teethMesh: THREE.InstancedMesh, api: ZBeltModelApi, pose: ZPose, rendered: ZSample[]) =>
  updateBeltTeeth(teethMesh, api.teeth(pose.samples, pose.materialLength, pose.path), { rendered, rootBase: api.spec.backingDepth, tip: api.spec.thickness, depth: api.spec.toothDepth, overflowError: 'GT2 tooth count exceeded the fixed instance capacity', normalAt: i => localNormal(rendered, i, pose.path) });

export function createInstalledZBelt(overrides: Record<string, number>, heightDeltaMm: number): THREE.Mesh {
  if (!Number.isFinite(heightDeltaMm)) throw new RangeError('Z belt height must be finite');
  const api = ZBeltModel.withSpec({ ...overrides, upperY: (overrides.upperY ?? ZBeltModel.spec.upperY) + heightDeltaMm });
  const frame = api.frame(1);
  const pose = api.pose(frame.travel, 1, 0, frame.threaded, frame.closure);
  const samples = api.renderSamples(pose.samples, overrides.renderTolerance ?? Z_RIBBON_TOLERANCE_MM);
  const spec = api.spec;
  const { ribbon, geometry, teeth } = createInstalledBelt({ stationCount: samples.length, toothCount: Math.ceil(pose.materialLength / spec.toothPitch) + 1, toothDepth: spec.toothDepth, toothWidth: spec.width, withUv: false });
  updateZRibbon(geometry, samples, spec, pose.path);
  updateZTeeth(teeth, api, pose, samples);
  ribbon.userData.beltLengthMm = pose.materialLength;
  return ribbon;
}

abstract class BaseBeltInstance<R extends Record<string, string>> implements SmartObjectInstance {
  meshes: THREE.Mesh[]; label?: string; placementAnchor: string | null = null;
  protected readonly vi: number; protected readonly rig: BeltRig<{ [K in keyof R]: THREE.Mesh }>; protected failed = false;
  hasFailed() { return this.failed; }
  constructor(descriptor: BeltDescriptor, vi: number, parent: THREE.Object3D, rigOptions: { capacity: number; toothCapacity: number; toothDepth: number; toothWidth: number; withUv: boolean; markers: R }) {
    this.vi = vi;
    if (typeof descriptor.label === 'string' && descriptor.label) this.label = descriptor.label;
    this.rig = createBeltRig(descriptor, parent, rigOptions);
    this.meshes = this.rig.meshes;
  }
  protected runApply(warnMsg: string, body: () => void) {
    if (this.failed) {
      this.rig.hide();
      return;
    }
    try {
      body();
    } catch (error) {
      this.failed = true;
      this.rig.hide();
      console.warn(warnMsg, error instanceof Error ? error.message : error);
    }
  }
  abstract stateOrder(): string[];
  abstract apply(startState: string, endState: string, progress: number): void;
  dispose() { this.rig.dispose(); }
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

export async function loadBeltDescriptorData(doc: unknown, base: string, readJson: (path: string) => Promise<unknown>): Promise<void> {
  const descriptors = (doc as SmartObjectDescriptorDocument | null | undefined)?.descriptors;
  if (!descriptors || typeof descriptors !== 'object') return;
  const root = base ? String(base).replace(/\/?$/, '/') : '';
  const paths = [...new Set(Object.values(descriptors).map(d => typeof d?.paths === 'string' ? d.paths.trim() : '').filter(Boolean))];
  await Promise.all(paths.map(async rel => {
    const url = rel.includes('/') ? rel : root + rel;
    const loaded = await readJson(url);
    registerXYBeltData(rel, loaded);
    if (url !== rel) registerXYBeltData(url, loaded);
  }));
}

const isToothedContact = (p: Primitive): p is ArcPrimitive & { node: string } =>
  p.type === 'arc' && typeof p.node === 'string' && !!p.node && typeof p.radius === 'number' && Math.abs(p.radius - TOOTHED_NODE_RADIUS_MM) <= TOOTHED_NODE_RADIUS_TOLERANCE_MM;

export function xyBeltSelectionFromConfig(descriptor: BeltDescriptor, config: Record<string, string>): XYBeltSelection {
  const spec = descriptor.selection;
  if (!spec) throw new Error('An XY belt descriptor requires selection');
  const family = beltConfigValue(spec.family, config);
  const platform = beltConfigValue(spec.platform, config);
  const widthMm = beltConfigValue(spec.widthMm, config);
  return { family, variantKey: variantKeyFor(family, { platform, frontNp: beltConfigValue(spec.frontNp, config), rearNp: beltConfigValue(spec.rearNp, config) }), widthMm };
}

function xyNormal(samples: readonly RibbonSample[], index: number, path?: BeltPath, reserveLengthMm = 0, teethSide = 1): [number, number] {
  const sample = at(samples, index);
  const n = path && sample.distanceAlong >= reserveLengthMm ? SmartBeltSolver.frameAtDistance(path, sample.distanceAlong - reserveLengthMm).normal : localNormal(samples, index);
  return [n[0] * teethSide, n[1] * teethSide];
}
function updateXYRibbon(geometry: THREE.BufferGeometry, samples: readonly RibbonSample[], widthMm: number, centreZ: number, path?: BeltPath, reserveLengthMm = 0, teethSide = 1) {
  const half = GT2_PROFILE.thicknessMm / 2, root = GT2_PROFILE.backingDepthMm - half;
  const teethOutward = teethSide > 0;
  updateBeltRibbon(geometry, samples, {
    halfWidth: widthMm / 2,
    outerOffset: teethOutward ? root : -half,
    innerOffset: teethOutward ? -half : root,
    inward: teethOutward ? -1 : 1,
    centreZ,
    uvPitch: GT2_PROFILE.pitchMm,
    overflowError: 'XY belt sampling exceeded the fixed ribbon capacity',
    normalAt: i => xyNormal(samples, i, path, reserveLengthMm, teethSide)
  });
}
function updateGT2Teeth(teethMesh: THREE.InstancedMesh, rows: readonly ToothRow[], rendered: readonly RibbonSample[], widthMm: number, centreZ: number, overflowError: string, path?: BeltPath, reserveLengthMm = 0, teethSide = 1) {
  const tip = GT2_PROFILE.thicknessMm / 2;
  updateBeltTeeth(teethMesh, rows, { rendered, rootBase: GT2_PROFILE.backingDepthMm - tip, tip, depth: GT2_PROFILE.toothDepthMm, scaleZ: widthMm / REFERENCE_BELT_WIDTH_MM, centreZ, overflowError, normalAt: i => xyNormal(rendered, i, path, reserveLengthMm, teethSide) });
}
function renderAnimatedXYBelt(ribbon: THREE.BufferGeometry, teeth: THREE.InstancedMesh, pose: XYPose, widthMm: number, centreZ: number) {
  const { samples, path, coilLengthMm, materialLengthMm } = pose, rendered: RibbonSample[] = [at(samples, 0)];
  for (let i = 1; i < samples.length; i++) {
    const a = at(samples, i - 1), b = at(samples, i);
    if (!a.reserve && (path.primitives[a.primitiveIndex]?.type === 'arc' || path.primitives[b.primitiveIndex]?.type === 'arc')) {
      const d = (a.distanceAlong + b.distanceAlong) / 2;
      rendered.push({ point: SmartBeltSolver.pointAtDistance(path, d - coilLengthMm).point, distanceAlong: d });
    }
    rendered.push(b);
  }
  updateXYRibbon(ribbon, rendered, widthMm, centreZ, path, coilLengthMm);
  updateGT2Teeth(teeth, xyBeltTeeth(samples, materialLengthMm, path, coilLengthMm), rendered, widthMm, centreZ, 'XY GT2 tooth count exceeded the fixed instance capacity', path, coilLengthMm);
}
export function createInstalledXYBelt(path: BeltPath, widthMm: number): THREE.Mesh {
  const samples = SmartBeltSolver.samplePathPrefix(path, path.totalLength, 0.5);
  const { ribbon, geometry, teeth } = createInstalledBelt({ stationCount: samples.length, toothCount: Math.ceil(path.totalLength / GT2_PROFILE.pitchMm) + 1, toothDepth: GT2_PROFILE.toothDepthMm, toothWidth: REFERENCE_BELT_WIDTH_MM, withUv: true });
  updateXYRibbon(geometry, samples, widthMm, 0, path);
  updateGT2Teeth(teeth, xyBeltTeeth(samples, path.totalLength, path), samples, widthMm, 0, 'XY GT2 tooth count exceeded the fixed instance capacity', path);
  return ribbon;
}

function resolveToothedContacts(path: BeltPath, placement: THREE.Matrix4, spinAxis: THREE.Vector3, vi: number, pulleyComponents?: readonly string[], planeZ = 0): Map<string, string> {
  const resolved = new Map<string, string>();
  const pulleys = new Set((pulleyComponents || []).map(n => String(n || '').trim()).filter(Boolean));
  if (!pulleys.size) return resolved;
  const centres: Array<{ node: string; centre: THREE.Vector3 }> = [];
  for (const p of path.primitives) if (isToothedContact(p) && Array.isArray(p.center) && !centres.some(e => e.node === p.node))
    centres.push({ node: String(p.node), centre: new THREE.Vector3(p.center[0], p.center[1], planeZ).applyMatrix4(placement) });
  if (!centres.length) return resolved;
  const best = new Map<string, { key: string; along: number }>();
  MODEL_STATE.registry.forEach((entry, key) => {
    const comp = String(entry.comp || '').replace(/__.*$/, '').trim();
    if (!comp || !pulleys.has(comp) || !Array.isArray(entry.m) || entry.m.length !== 16 || !activeInBuild(key, entry, vi)) return;
    let matrix: number[];
    try { matrix = effectiveMatrixMm(entry); } catch { return; }
    _partAxis.set(at(matrix, 0), at(matrix, 4), at(matrix, 8)).normalize();
    if (Math.abs(_partAxis.dot(spinAxis)) < CONTACT_AXIS_PARALLEL) return;
    _partOrigin.set(at(matrix, 3), at(matrix, 7), at(matrix, 11));
    for (const { node, centre } of centres) {
      _contactDelta.copy(centre).sub(_partOrigin);
      const along = _contactDelta.dot(_partAxis);
      if (along <= 0 || _contactDelta.addScaledVector(_partAxis, -along).length() > CONTACT_AXIS_TOLERANCE_MM) continue;
      const cur = best.get(node);
      if (!cur || along < cur.along || (along === cur.along && key < cur.key)) best.set(node, { key, along });
    }
  });
  best.forEach((v, node) => resolved.set(node, v.key));
  return resolved;
}
function toothedContactTravel(path: BeltPath, visibleDistance: number): Array<{ node: string; travel: number; sweep: number }> {
  const out: Array<{ node: string; travel: number; sweep: number }> = [];
  let distance = 0;
  for (const p of path.primitives) {
    const arcStart = distance;
    distance += p.length;
    if (isToothedContact(p)) out.push({ node: String(p.node), travel: Math.max(0, visibleDistance - arcStart), sweep: Number(p.sweep) || 0 });
  }
  return out;
}

abstract class RoutedBeltInstance extends BaseBeltInstance<{ start: string; front: string; node: string }> {
  protected readonly placementMatrix = new THREE.Matrix4(); protected readonly spinAxis = new THREE.Vector3(0, 0, 1);
  protected readonly drivenRows: SmartObjectDrivenRotation[] = []; protected readonly carriers: CarrierReader | null; protected lastKey = '';
  constructor(descriptor: BeltDescriptor, vi: number, parent: THREE.Object3D, carriers: CarrierReader | null, rig: { capacity: number; toothCapacity: number; toothDepth: number; toothWidth: number }) {
    super(descriptor, vi, parent, { ...rig, withUv: true, markers: { start: 'start', front: 'front', node: 'node' } });
    this.carriers = carriers;
  }
  protected setPlacement(placement: THREE.Matrix4) {
    placement.decompose(this.rig.root.position, this.rig.root.quaternion, this.rig.root.scale);
    this.placementMatrix.copy(placement);
    this.spinAxis.copy(zNormalOf(placement));
  }
  protected runDriven(warnMsg: string, body: () => void): readonly SmartObjectDrivenRotation[] {
    this.drivenRows.length = 0;
    try {
      body();
    } catch (error) {
      this.drivenRows.length = 0;
      console.warn(warnMsg, error instanceof Error ? error.message : error);
    }
    return this.drivenRows;
  }
  protected pushDriven(key: string, travel: number, sweep: number) {
    this.drivenRows.push({ key, vi: this.vi, axis: this.spinAxis, angle: travel * PULLEY_RADIANS_PER_MM * Math.sign(sweep) });
  }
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

const occurrenceSegment = (s: string) => s.trim().toLowerCase();
const segmentMatches = (segment: string, wanted: string) => {
  const own = occurrenceSegment(segment);
  return /:\d+$/.test(wanted) ? own === wanted : own.replace(/:\d+$/, '') === wanted;
};
export function carrierOccurrenceRoot(path: string | undefined, occurrence: string): string | null {
  if (!path) return null;
  const segments = path.split('+');
  const wanted = occurrence.split('+').map(occurrenceSegment);
  if (!wanted.length || wanted.some(s => !s)) return null;
  for (let i = 0; i + wanted.length <= segments.length; i++) if (wanted.every((s, o) => segmentMatches(at(segments, i + o), s))) return segments.slice(0, i + wanted.length).join('+');
  return null;
}
export function resolveCarrierEntries(name: string, occurrence: string, vi: number): BuilderRegistryEntry[] {
  const roots = new Map<string, BuilderRegistryEntry[]>();
  const last = occurrenceSegment(occurrence.split('+').pop() ?? '').replace(/:\d+$/, '');
  MODEL_STATE.registry?.forEach((entry, key) => {
    const path = entry.path || entry.sourcePath;
    if (!path || !path.toLowerCase().includes(last) || entry.narrationOnly || entry.smartObject || !activeInBuild(key, entry, vi)) return;
    const root = carrierOccurrenceRoot(path, occurrence);
    if (root === null) return;
    let list = roots.get(root);
    if (!list) roots.set(root, list = []);
    list.push(entry);
  });
  if (roots.size > 1) {
    const found = [...roots.keys()].sort();
    throw new Error(`Carrier ${name} names ${occurrence}, which matches ${found.length} occurrences (${found.join(', ')}): name it with the parent that tells them apart, as Parent+${occurrence}`);
  }
  return roots.values().next().value ?? [];
}
const median = (values: number[]): number => !values.length ? 0 : (values.sort((a, b) => a - b), (at(values, Math.floor((values.length - 1) / 2)) + at(values, Math.ceil((values.length - 1) / 2))) / 2);
function carrierKey(carriers: ReadonlyMap<string, [number, number]>): string {
  let key = '';
  carriers.forEach((o, n) => { key += ':' + n + '=' + o[0].toFixed(5) + ',' + o[1].toFixed(5); });
  return key;
}

class CarrierReader {
  private cache: { registry: unknown; size: number; build: unknown; entries: Map<string, BuilderRegistryEntry[]> } | null = null;
  private readonly offsets = new Map<string, [number, number]>();
  constructor(private readonly occurrences: Record<string, string>, private readonly vi: number) {}
  resolve(): Map<string, BuilderRegistryEntry[]> {
    const registry = MODEL_STATE.registry;
    const size = registry ? registry.size : 0;
    const build = activeBuild();
    const cached = this.cache;
    if (cached && cached.registry === registry && cached.size === size && cached.build === build) return cached.entries;
    const entries = new Map<string, BuilderRegistryEntry[]>();
    for (const [name, occ] of Object.entries(this.occurrences)) entries.set(name, resolveCarrierEntries(name, occ, this.vi));
    this.cache = { registry, size, build, entries };
    return entries;
  }
  read(root: THREE.Object3D, ribbon: THREE.Object3D): ReadonlyMap<string, [number, number]> {
    this.offsets.clear();
    root.updateWorldMatrix(true, false);
    const ribbonSeat = ribbon.userData.seat as { x: number; y: number; z: number } | undefined;
    const ownX = ribbonSeat ? ribbon.position.x - ribbonSeat.x : 0;
    const ownY = ribbonSeat ? ribbon.position.y - ribbonSeat.y : 0;
    const updated = new Set<THREE.Object3D>();
    this.resolve().forEach((entries, name) => {
      const xs: number[] = [], ys: number[] = [];
      for (const entry of entries) for (const mesh of entry.meshes) {
        if (!mesh.visible || !mesh.parent || (mesh.userData.cellVi != null && Number(mesh.userData.cellVi) !== this.vi)) continue;
        const seat = mesh.userData.seat as { x: number; y: number; z: number } | undefined;
        if (!seat) continue;
        if (!updated.has(mesh.parent)) {
          mesh.parent.updateWorldMatrix(true, false);
          updated.add(mesh.parent);
        }
        _carrierNow.copy(mesh.position);
        _carrierSeat.set(seat.x, seat.y, seat.z);
        mesh.parent.localToWorld(_carrierNow);
        mesh.parent.localToWorld(_carrierSeat);
        root.worldToLocal(_carrierNow);
        root.worldToLocal(_carrierSeat);
        xs.push(_carrierNow.x - _carrierSeat.x - ownX);
        ys.push(_carrierNow.y - _carrierSeat.y - ownY);
      }
      if (!xs.length) return;
      const dx = median(xs), dy = median(ys);
      if (Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9) this.offsets.set(name, [dx, dy]);
    });
    return this.offsets;
  }
}

class PathBeltInstance extends RoutedBeltInstance {
  private readonly spec: PathBeltDescriptor; private readonly carried: boolean;
  private currentPose: PathBeltPose | null = null; private restPose: PathBeltPose | null = null; private restKey = '';
  private contacts: { registry: unknown; build: unknown; map: Map<string, string> } | null = null;
  constructor(descriptor: BeltDescriptor, vi: number, parent: THREE.Object3D) {
    const spec = validatePathBeltDescriptor(descriptor, 'belt descriptor');
    const carried = pathBeltFollowsCarriers(spec);
    const carriers = carried ? new CarrierReader(Object.fromEntries(Object.entries(spec.carriers ?? {}).map(([n, c]) => [n, c.occurrence])), vi) : null;
    super(descriptor, vi, parent, carriers, { capacity: PATH_BELT_RIBBON_CAPACITY, toothCapacity: PATH_BELT_TOOTH_CAPACITY, toothDepth: GT2_PROFILE.toothDepthMm, toothWidth: REFERENCE_BELT_WIDTH_MM });
    this.spec = spec;
    this.carried = carried;
    this.carriers?.resolve();
    this.setPlacement(baseMatrixOf(descriptor));
  }
  stateOrder() { return Object.keys(this.spec.states); }
  followsCarriers() { return this.carried; }
  solvedPose(): PathBeltPose | null { return this.currentPose; }
  drivenRotations(): readonly SmartObjectDrivenRotation[] {
    const pose = this.currentPose, rest = this.restPose;
    if (this.failed || !this.carried || this.spec.topology !== 'open' || !pose || !rest) {
      this.drivenRows.length = 0;
      return this.drivenRows;
    }
    return this.runDriven('[builder] path belt driver could not resolve its pulley contacts', () => {
      const registry = MODEL_STATE.registry, build = activeBuild();
      if (!this.contacts || this.contacts.registry !== registry || this.contacts.build !== build)
        this.contacts = { registry, build, map: resolveToothedContacts(rest.geometry.path, this.placementMatrix, this.spinAxis, this.vi, this.spec.pulleyComponents, this.spec.plane.zMm) };
      const contacts = this.contacts.map;
      if (!contacts.size) return;
      const toMap = (p: PathBeltPose) => new Map(toothedContactTravel(p.geometry.path, p.routeMm).map(r => [r.node, r]));
      const carried = toMap(pose), seated = toMap(rest);
      contacts.forEach((key, node) => {
        const now = carried.get(node);
        const before = seated.get(node);
        this.pushDriven(key, (now?.travel ?? 0) - (before?.travel ?? 0), now?.sweep ?? before?.sweep ?? 0);
      });
    });
  }
  apply(startState: string, endState: string, progress: number) {
    this.runApply('[builder] path belt driver failed; hiding the belt', () => {
      const carriers = this.carriers ? this.carriers.read(this.rig.root, this.rig.ribbon) : NO_CARRIERS;
      const restKey = [startState, endState, progress.toFixed(5)].join(':');
      const key = restKey + carrierKey(carriers);
      if (key === this.lastKey) {
        if (this.currentPose) this.updateEndMarkers(this.currentPose);
        return;
      }
      this.lastKey = key;
      const pose = pathBeltPose(this.spec, startState, endState, progress, carriers);
      this.currentPose = pose;
      if (!carriers.size) {
        this.restPose = pose;
        this.restKey = restKey;
      }
      else if (restKey !== this.restKey) {
        this.restPose = pathBeltPose(this.spec, startState, endState, progress);
        this.restKey = restKey;
      }
      const centreZ = this.spec.plane.zMm;
      const widthMm = this.spec.plane.widthMm;
      const teethSide = this.spec.teethSide === 'right' ? -1 : 1;
      updateXYRibbon(this.rig.ribbon.geometry, pose.samples, widthMm, centreZ, pose.geometry.path, 0, teethSide);
      updateGT2Teeth(this.rig.teethMesh, pathBeltTeeth(pose, this.spec), pose.samples, widthMm, centreZ, 'Path belt tooth count exceeded the fixed instance capacity', pose.geometry.path, 0, teethSide);
      this.updateEndMarkers(pose);
    });
  }
  private updateEndMarkers(pose: PathBeltPose) {
    const s = pose.samples, z = this.spec.plane.zMm;
    placeBeltEndMarker(this.rig.endMarkers.start, s.length ? at(s, 0).point : null, z);
    placeBeltEndMarker(this.rig.endMarkers.front, this.spec.topology === 'open' && s.length ? at(s, s.length - 1).point : null, z);
    let moving: string | null = null, most = 0;
    for (const node of this.spec.nodes) {
      const solved = pose.geometry.nodes.find(i => i.id === node.id);
      if (!solved || node.radiusMm <= 0) continue;
      const carried = pose.carried.get(node.id) ?? [0, 0];
      const shift = Math.hypot(solved.center_mm[0] - carried[0] - node.centreMm[0], solved.center_mm[1] - carried[1] - node.centreMm[1]);
      if (shift > most) {
        most = shift;
        moving = node.id;
      }
    }
    placeBeltEndMarker(this.rig.endMarkers.node, moving ? wrapApex(pose.geometry.path, moving) : null, z);
  }
}

registerSmartObjectDriver('belt', {
  create(context: SmartObjectInstanceContext): SmartObjectInstance {
    const descriptor = beltDescriptor(context.record.descriptor);
    if (descriptor.model === 'xy-belt') return new XYBeltInstance(descriptor, context.vi, context.parent);
    if (descriptor.model === PATH_BELT_MODEL) return new PathBeltInstance(descriptor, context.vi, context.parent);
    return new BeltInstance(descriptor, context.vi, context.parent);
  }
});
