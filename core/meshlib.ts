import * as THREE from 'three';
import { ORIENT_STATE, ST } from './state.js';
import { MODEL_STATE } from './state-model.js';
import { FLIPY } from './constants.js';
import { at } from './checked.js';

export interface MeshLibraryEntry { geom: THREE.BufferGeometry; mat: THREE.Material; meshIndex: number }
export type MeshLibrary = Map<string, MeshLibraryEntry[]>;
export type FitSource = number[] | { pts: number[] } | THREE.Box3;

export function centerCells() {
  const box = new THREE.Box3(), root = MODEL_STATE.cells[0]?.root;
  root?.updateWorldMatrix(true, true);
  root?.traverse(object => { if ((object as THREE.Mesh).isMesh && !MODEL_STATE.registry.get(String(object.userData.partKey || ''))?.narrationOnly) box.expandByObject(object); });
  if (!box.isEmpty()) root?.position.sub(box.getCenter(new THREE.Vector3()));
}

const IDENTITY_MATRIX = new THREE.Matrix4();
const bakedGeometries = new WeakMap<THREE.BufferGeometry, Map<string, THREE.BufferGeometry>>();
type AnyAttribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;

function denormalizeScale(array: ArrayLike<number>): number {
  if (array instanceof Int8Array) return 1 / 127;
  if (array instanceof Uint8Array) return 1 / 255;
  if (array instanceof Int16Array) return 1 / 32767;
  if (array instanceof Uint16Array) return 1 / 65535;
  return 1;
}

function plainFloatAttribute(attribute: AnyAttribute | undefined): boolean {
  if (!attribute) return true;
  if ((attribute as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute) return false;
  return !attribute.normalized && (attribute as THREE.BufferAttribute).array instanceof Float32Array;
}

export function float32Attribute(attribute: AnyAttribute): THREE.BufferAttribute {
  const itemSize = attribute.itemSize, count = attribute.count;
  const values = new Float32Array(count * itemSize);
  const interleaved = (attribute as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute
    ? (attribute as THREE.InterleavedBufferAttribute) : null;
  const source = (interleaved ? interleaved.data.array : (attribute as THREE.BufferAttribute).array) as ArrayLike<number>;
  const stride = interleaved ? interleaved.data.stride : itemSize;
  const offset = interleaved ? interleaved.offset : 0;
  const scale = attribute.normalized ? denormalizeScale(source) : 1;
  for (let index = 0; index < count; index++) {
    const from = index * stride + offset, to = index * itemSize;
    for (let component = 0; component < itemSize; component++) {
      const value = at(source, from + component) * scale;
      values[to + component] = scale !== 1 && value < -1 ? -1 : value;
    }
  }
  return new THREE.BufferAttribute(values, itemSize);
}

export function bakeLibraryGeometry(mesh: THREE.Mesh, root: THREE.Object3D): THREE.BufferGeometry {
  const geometry = mesh.geometry;
  const matrix = new THREE.Matrix4().copy(root.matrixWorld).invert().multiply(mesh.matrixWorld);
  const attributes = geometry.attributes as Record<string, AnyAttribute>;
  const encoded = Object.keys(attributes).some(name => !plainFloatAttribute(attributes[name]));
  if (!encoded && matrix.equals(IDENTITY_MATRIX)) return geometry;
  const key = matrix.elements.join(',');
  let cache = bakedGeometries.get(geometry);
  if (!cache) {
    cache = new Map();
    bakedGeometries.set(geometry, cache);
  }
  const cached = cache.get(key);
  if (cached) return cached;
  const baked = new THREE.BufferGeometry();
  baked.name = geometry.name;
  if (geometry.index) baked.setIndex(geometry.index);
  Object.entries(attributes).forEach(([name, attribute]) => baked.setAttribute(name, float32Attribute(attribute)));
  geometry.groups.forEach(group => baked.addGroup(group.start, group.count, group.materialIndex));
  baked.applyMatrix4(matrix);
  cache.set(key, baked);
  return baked;
}

export function buildMeshLib(libScene: THREE.Object3D, wanted: (name: string) => boolean = () => true) {
  const lib: MeshLibrary = new Map();
  libScene.updateMatrixWorld(true);
  libScene.traverse(o => {
    if (!(o instanceof THREE.Mesh) || !o.geometry) return;
    const base = (o.name || '').replace(/--\d+$/, '');
    if (!wanted(base)) return;
    const meshes = lib.get(base) || [];
    if (!lib.has(base)) lib.set(base, meshes);
    meshes.push({ geom: bakeLibraryGeometry(o as THREE.Mesh, libScene), mat: o.material as THREE.Material, meshIndex: meshes.length });
  });
  return lib;
}

export function geometryBox(geometry: THREE.BufferGeometry): THREE.Box3 | null {
  if (!geometry.boundingBox && geometry.getAttribute('position')?.count) geometry.computeBoundingBox();
  return geometry.boundingBox;
}

export const restTurn = ({ quaternion, userData }: THREE.Mesh): THREE.Quaternion => userData.baseQuat ?? userData.drivenRotation?.made ?? quaternion;
export const seatMatrix = (mesh: THREE.Mesh): THREE.Matrix4 => new THREE.Matrix4().compose(mesh.userData.seat ?? mesh.position, restTurn(mesh), mesh.scale);
export const seatedCorners = (meshes: readonly THREE.Mesh[]): [number, number, number][] => meshes.flatMap(mesh => {
  const box = mesh.geometry && geometryBox(mesh.geometry);
  if (!box) return [];
  const at = seatMatrix(mesh);
  return [box.min.x, box.max.x].flatMap(x => [box.min.y, box.max.y].flatMap(y => [box.min.z, box.max.z].map(z => new THREE.Vector3(x, y, z).applyMatrix4(at).toArray())));
});

export function putBack(mesh: THREE.Mesh): void {
  const { seat, drivenRotation } = mesh.userData;
  if (seat) mesh.position.copy(seat);
  mesh.quaternion.copy(restTurn(mesh));
  if (drivenRotation) drivenRotation.live = false;
  mesh.userData.spun = false;
}
export function initSpin(m: THREE.Mesh) {
  m.userData.baseQuat = restTurn(m).clone();
  const box = geometryBox(m.geometry);
  if (box) m.userData.spinOffset = box.getCenter(new THREE.Vector3()).multiply(m.scale).applyQuaternion(m.userData.baseQuat);
}

export function srcPts(src: FitSource): number[] {
  if (Array.isArray(src)) return src;
  if ('pts' in src) return src.pts;
  if (src.isBox3 && !src.isEmpty()) {
    const p: number[] = [];
    for (let ci = 0; ci < 8; ci++) p.push(ci & 1 ? src.max.x : src.min.x, ci & 2 ? src.max.y : src.min.y, ci & 4 ? src.max.z : src.min.z);
    return p;
  }
  return [];
}

export function setCellWorld() {
  const cell = MODEL_STATE.cells[0]?.group;
  if (!cell) return;
  const pq = ST.pivot.quaternion;
  cell.quaternion.copy(pq).invert().multiply(ORIENT_STATE.orientR).multiply(pq);
  if (ORIENT_STATE.flipped) cell.quaternion.multiply(FLIPY);
}
