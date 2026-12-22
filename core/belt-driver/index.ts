import * as THREE from 'three';
import { at } from '../checked.js';
import { SmartBeltSolver, type ArcPrimitive, type BeltPath, type Primitive } from './path_solver.js';
import { PATH_BELT_MODEL, PATH_BELT_MAX_LENGTH_MM, PATH_BELT_PROFILE, PATH_BELT_SAMPLE_SPACING_MM, PATH_BELT_TOOTH_PITCH_MM, pathBeltFollowsCarriers, pathBeltPose, pathBeltTeeth, validatePathBeltDescriptor, type PathBeltDescriptor, type PathBeltPose } from './path_belt_model.js';
import type { BuilderRegistryEntry } from '../state.js';
import { registerSmartObjectDriver, type SmartObjectDrivenRotation, type SmartObjectInstance, type SmartObjectInstanceContext } from '../smart-objects.js';
import { effectiveMatrixMm } from '../placement.js';
import { activeBuild, inBuild, variantInBuild } from '../sequence.js';
import { CONFIGURATION_STATE } from '../state-configuration.js';
import { cellSelected } from '../matrix-selection-domain.js';
import { MATRIX_STATE } from '../state-matrix.js';
import { MODEL_STATE } from '../state-model.js';
import { inVar } from '../util.js';

export type RibbonSample = { point: [number, number]; distanceAlong: number };
export interface BeltStateSpec {
  progress?: number;
  progressInto?: [number, number];
  progressThrough?: [number];
  progressPastClamp?: [number, number];
  progressShortOf?: [number, number];
  progressSpec?: string;
  bend?: number;
  entryDrop?: number
}
export interface BeltConfigValue<T> {
  axis: string;
  field?: string;
  values: Record<string, T>;
  default: T
}
export interface BeltDescriptor {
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
  provenance?: unknown;
}
export interface SmartObjectDescriptorDocument { format: string; descriptors: Record<string, BeltDescriptor> }
export interface BeltModelPlugin {
  create(descriptor: BeltDescriptor, vi: number, parent: THREE.Object3D): SmartObjectInstance;
  loadData?: (descriptors: Record<string, BeltDescriptor>, root: string, readJson: (path: string) => Promise<unknown>) => Promise<void>;
}
export interface ToothRow {
  index: number;
  point: [number, number];
  normal: [number, number];
  materialDistance: number
}
export interface BeltRig<M extends Record<string, THREE.Mesh>> {
  root: THREE.Group;
  ribbon: THREE.Mesh;
  teethMesh: THREE.InstancedMesh;
  endMarkers: M;
  meshes: THREE.Mesh[];
  hide: () => void;
  dispose: () => void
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
export const REFERENCE_BELT_WIDTH_MM = 9;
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
export const NO_CARRIERS: ReadonlyMap<string, [number, number]> = new Map();

const BELT_MODELS = new Map<string, BeltModelPlugin>();
export function registerBeltModel(model: string, plugin: BeltModelPlugin): void { BELT_MODELS.set(model, plugin); }
export { DESCRIPTOR_FORMAT };

function beltEndMarker(role: string): THREE.Mesh {
  const m = new THREE.Mesh(END_MARKER_GEOMETRY, new THREE.MeshBasicMaterial({ visible: false }));
  m.frustumCulled = false;
  m.userData.beltEnd = role;
  m.name = 'belt end - ' + role;
  return m;
}
export function placeBeltEndMarker(marker: THREE.Mesh, point: [number, number] | number[] | null, z = 0) {
  marker.visible = !!point;
  if (point) marker.position.set(point[0], point[1], z);
}
export const zNormalOf = (matrix: THREE.Matrix4) => new THREE.Vector3(0, 0, 1).applyMatrix4(_beltRotation.extractRotation(matrix)).normalize();
export const baseMatrixOf = (descriptor: BeltDescriptor) => {
  const b = descriptor.placement?.baseTransform;
  return new THREE.Matrix4().fromArray(Array.isArray(b) && b.length === 16 ? b : IDENTITY16);
};
export const activeInBuild = (key: string, entry: BuilderRegistryEntry, vi: number) => inVar(entry, vi) && variantInBuild(key, vi) && inBuild(key);

export function wrapApex(path: BeltPath, node: string): [number, number] | null {
  const arc = path.primitives.find((p): p is ArcPrimitive => p.type === 'arc' && p.node === node);
  if (!arc || !Array.isArray(arc.center) || typeof arc.radius !== 'number' || typeof arc.startAngle !== 'number' || typeof arc.sweep !== 'number') return null;
  const angle = arc.startAngle + arc.sweep / 2;
  return [arc.center[0] + Math.cos(angle) * arc.radius, arc.center[1] + Math.sin(angle) * arc.radius];
}

const descriptorIds = new WeakMap<BeltDescriptor, string>();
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
  if (descriptor.model !== PATH_BELT_MODEL && !BELT_MODELS.has(descriptor.model)) throw new Error('Descriptor ' + id + ' targets unsupported belt model ' + descriptor.model);
  descriptorIds.set(descriptor, id);
  return descriptor;
}

export function occurrenceMatrixMm(key: string): number[] {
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
  const id = descriptorIds.get(descriptor) ?? '';
  const missing = (MATRIX_STATE.MAT?.rows ?? []).filter(row => row.kind !== 'option' && row.smartObjects?.includes(id))
    .map(row => Object.entries(row.cells ?? {}).filter(([axis, marks]) => !cellSelected(marks, config[axis])));
  for (const [axis, marks] of missing.sort((a, b) => a.length - b.length)[0] ?? []) {
    const fits = MATRIX_STATE.MAT?.axes?.find(a => a.id === axis)?.values?.find(v => cellSelected(marks, String(v.code)));
    if (fits) config[axis] = String(fits.code);
  }
  return config;
}
export function beltConfigValue<T>(spec: BeltConfigValue<T>, config: Record<string, string>): T {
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

export function localNormal(samples: readonly { point: [number, number]; primitiveIndex?: number; t?: number }[], index: number, path?: BeltPath): [number, number] {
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

function beltMaterials(descriptor?: BeltDescriptor, installed = false, toothMaterialId?: string) {
  const body = new THREE.MeshStandardMaterial(BELT_BODY_FALLBACK);
  const tooth = new THREE.MeshStandardMaterial(BELT_TOOTH_FALLBACK);
  if (installed) {
    body.name = 'Rubber (Black)';
    body.userData.materialId = 'n:rubber-black';
    tooth.name = 'Belt Tooth Fabric';
    if (toothMaterialId) tooth.userData.materialId = toothMaterialId;
  } else {
    body.name = descriptor?.appearance?.body || 'Rubber - Soft';
    tooth.name = descriptor?.appearance?.teeth || 'Belt Tooth Face';
  }
  return { body, tooth };
}
export function createRibbonGeometry(capacity: number, withUv: boolean, dynamic: boolean): THREE.BufferGeometry {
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

export function createBeltRig<R extends Record<string, string>>(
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
export function createInstalledBelt(options: { stationCount: number; toothCount: number; toothDepth: number; toothWidth: number; withUv: boolean; toothMaterialId?: string | undefined }) {
  const geometry = createRibbonGeometry(options.stationCount, options.withUv, false);
  const { body, tooth } = beltMaterials(undefined, true, options.toothMaterialId);
  const ribbon = new THREE.Mesh(geometry, body);
  const teeth = new THREE.InstancedMesh(toothGeometry(options.toothDepth, options.toothWidth), tooth, options.toothCount);
  teeth.frustumCulled = false;
  ribbon.add(teeth);
  return { ribbon, geometry, teeth };
}

export function updateBeltRibbon(geometry: THREE.BufferGeometry, samples: readonly RibbonSample[], spec: RibbonUpdateSpec) {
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

export function updateBeltTeeth(teethMesh: THREE.InstancedMesh, rows: readonly ToothRow[], spec: { rendered: readonly RibbonSample[]; rootBase: number; tip: number; depth: number; scaleZ?: number; centreZ?: number; overflowError: string; normalAt: (i: number) => [number, number] }) {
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

export abstract class BaseBeltInstance<R extends Record<string, string>> implements SmartObjectInstance {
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

export async function loadBeltDescriptorData(doc: unknown, base: string, readJson: (path: string) => Promise<unknown>): Promise<void> {
  const descriptors = (doc as SmartObjectDescriptorDocument | null | undefined)?.descriptors;
  if (!descriptors || typeof descriptors !== 'object') return;
  const root = base ? String(base).replace(/\/?$/, '/') : '';
  await Promise.all([...BELT_MODELS.values()].flatMap(plugin => plugin.loadData ? [plugin.loadData(descriptors, root, readJson)] : []));
}

const isToothedContact = (p: Primitive): p is ArcPrimitive & { node: string } =>
  p.type === 'arc' && typeof p.node === 'string' && !!p.node && typeof p.radius === 'number' && Math.abs(p.radius - TOOTHED_NODE_RADIUS_MM) <= TOOTHED_NODE_RADIUS_TOLERANCE_MM;

function routedNormal(samples: readonly RibbonSample[], index: number, path?: BeltPath, reserveLengthMm = 0, teethSide = 1): [number, number] {
  const sample = at(samples, index);
  const n = path && sample.distanceAlong >= reserveLengthMm ? SmartBeltSolver.frameAtDistance(path, sample.distanceAlong - reserveLengthMm).normal : localNormal(samples, index);
  return [n[0] * teethSide, n[1] * teethSide];
}
export function updateRoutedRibbon(geometry: THREE.BufferGeometry, samples: readonly RibbonSample[], widthMm: number, centreZ: number, path?: BeltPath, reserveLengthMm = 0, teethSide = 1) {
  const half = PATH_BELT_PROFILE.thicknessMm / 2, root = PATH_BELT_PROFILE.backingDepthMm - half;
  const teethOutward = teethSide > 0;
  updateBeltRibbon(geometry, samples, {
    halfWidth: widthMm / 2,
    outerOffset: teethOutward ? root : -half,
    innerOffset: teethOutward ? -half : root,
    inward: teethOutward ? -1 : 1,
    centreZ,
    uvPitch: PATH_BELT_PROFILE.pitchMm,
    overflowError: 'Belt sampling exceeded the fixed ribbon capacity',
    normalAt: i => routedNormal(samples, i, path, reserveLengthMm, teethSide)
  });
}
export function updateGT2Teeth(teethMesh: THREE.InstancedMesh, rows: readonly ToothRow[], rendered: readonly RibbonSample[], widthMm: number, centreZ: number, overflowError: string, path?: BeltPath, reserveLengthMm = 0, teethSide = 1) {
  const tip = PATH_BELT_PROFILE.thicknessMm / 2;
  updateBeltTeeth(teethMesh, rows, { rendered, rootBase: PATH_BELT_PROFILE.backingDepthMm - tip, tip, depth: PATH_BELT_PROFILE.toothDepthMm, scaleZ: widthMm / REFERENCE_BELT_WIDTH_MM, centreZ, overflowError, normalAt: i => routedNormal(rendered, i, path, reserveLengthMm, teethSide) });
}

export function resolveToothedContacts(path: BeltPath, placement: THREE.Matrix4, spinAxis: THREE.Vector3, vi: number, pulleyComponents?: readonly string[], planeZ = 0): Map<string, string> {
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
export function toothedContactTravel(path: BeltPath, visibleDistance: number): Array<{ node: string; travel: number; sweep: number }> {
  const out: Array<{ node: string; travel: number; sweep: number }> = [];
  let distance = 0;
  for (const p of path.primitives) {
    const arcStart = distance;
    distance += p.length;
    if (isToothedContact(p)) out.push({ node: String(p.node), travel: Math.max(0, visibleDistance - arcStart), sweep: Number(p.sweep) || 0 });
  }
  return out;
}

export abstract class RoutedBeltInstance extends BaseBeltInstance<{ start: string; front: string; node: string }> {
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
export function carrierKey(carriers: ReadonlyMap<string, [number, number]>): string {
  let key = '';
  carriers.forEach((o, n) => { key += ':' + n + '=' + o[0].toFixed(5) + ',' + o[1].toFixed(5); });
  return key;
}

export class CarrierReader {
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
    super(descriptor, vi, parent, carriers, { capacity: PATH_BELT_RIBBON_CAPACITY, toothCapacity: PATH_BELT_TOOTH_CAPACITY, toothDepth: PATH_BELT_PROFILE.toothDepthMm, toothWidth: REFERENCE_BELT_WIDTH_MM });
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
      updateRoutedRibbon(this.rig.ribbon.geometry, pose.samples, widthMm, centreZ, pose.geometry.path, 0, teethSide);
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
    if (descriptor.model === PATH_BELT_MODEL) return new PathBeltInstance(descriptor, context.vi, context.parent);
    const plugin = BELT_MODELS.get(descriptor.model);
    if (plugin) return plugin.create(descriptor, context.vi, context.parent);
    throw new Error('Descriptor ' + context.record.descriptor + ' targets unsupported belt model ' + descriptor.model);
  }
});
