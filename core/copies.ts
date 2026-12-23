import * as THREE from 'three';
import { at, must } from './checked.js';
import { effectiveDimensionValues } from './dimensions.js';
import type { BuildGuide, BuildPage, Guide, GuideCopy, PartState, Vec } from './guide.js';
import { joinSourceMaterialBuckets, leaveMaterialBuckets } from './materials.js';
import { contextGeneratorByKind } from './project-plugins.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { GUIDE_STATE } from './state-guide.js';
import { MATRIX_STATE } from './state-matrix.js';
import { MODEL_STATE } from './state-model.js';

interface GeometryWindow { min: readonly number[]; max: readonly number[] }
const WINDOW_EPS = 1e-7, MAX_COPY_MESHES = 2048;

export function geometryWindow(source: THREE.BufferGeometry, placement: THREE.Matrix4, box: GeometryWindow): THREE.BufferGeometry {
  if (!source.hasAttribute('position')) return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([], 3));
  const attributes = Object.entries(source.attributes);
  const position = source.getAttribute('position');
  const index = source.getIndex();
  const output = new Map(attributes.map(([name]) => [name, [] as number[]]));
  type Vertex = { point: number[]; values: number[][] };
  const vertex = (i: number): Vertex => ({
    point: new THREE.Vector3(position.getX(i), position.getY(i), position.getZ(i)).applyMatrix4(placement).toArray(),
    values: attributes.map(([, a]) => Array.from({ length: a.itemSize }, (_, c) => a.getComponent(i, c))),
  });
  const mix = (a: Vertex, b: Vertex, t: number): Vertex => ({ point: a.point.map((n, i) => n + ((b.point[i] ?? 0) - n) * t), values: a.values.map((v, k) => v.map((n, i) => n + ((b.values[k]?.[i] ?? 0) - n) * t)) });
  const geometry = new THREE.BufferGeometry(), triangles: { points: THREE.Vector3[]; material: number }[] = [];
  let count = 0;
  for (const group of source.groups.length ? source.groups : [{ start: 0, count: index?.count ?? position.count, materialIndex: 0 }]) {
    const start = count;
    for (let i = group.start; i < group.start + group.count; i += 3) {
      let polygon = [0, 1, 2].map(k => vertex(index ? index.getX(i + k) : i + k));
      triangles.push({ points: polygon.map(v => new THREE.Vector3().fromArray(v.point)), material: group.materialIndex ?? 0 });
      for (let axis = 0; axis < 3 && polygon.length; axis++) for (const side of [0, 1]) {
        const plane = (side ? box.max : box.min)[axis] ?? 0;
        const inside = (p: Vertex) => side ? (p.point[axis] ?? 0) <= plane : (p.point[axis] ?? 0) >= plane;
        const clipped: Vertex[] = [];
        for (let k = 0; k < polygon.length; k++) {
          const a = must(polygon[k], 'required scene asset value');
          const b = must(polygon[(k + 1) % polygon.length], 'required scene asset value');
          const aIn = inside(a);
          const bIn = inside(b);
          if (aIn) clipped.push(a);
          if (aIn !== bIn) clipped.push(mix(a, b, (plane - (a.point[axis] ?? 0)) / ((b.point[axis] ?? 0) - (a.point[axis] ?? 0))));
        }
        polygon = clipped;
      }
      for (let k = 1; k < polygon.length - 1; k++) for (const v of [must(polygon[0], 'v'), must(polygon[k], 'v'), must(polygon[k + 1], 'v')]) {
        attributes.forEach(([name], idx) => must(output.get(name), 'v').push(...must(v.values[idx], 'v')));
        count++;
      }
    }
    if (count > start) geometry.addGroup(start, count - start, group.materialIndex);
  }
  const inverse = placement.clone().invert();
  const normalMatrix = new THREE.Matrix3().setFromMatrix4(placement).transpose();
  const bounds = new THREE.Box3();
  for (const t of triangles) for (const p of t.points) bounds.expandByPoint(p);
  type SectionEdge = { a: THREE.Vector3; b: THREE.Vector3; material: number };
  for (let axis = 0; axis < 3; axis++) for (const side of [0, 1]) {
    const plane = at(side ? box.max : box.min, axis);
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    const normal = new THREE.Vector3().setComponent(axis, 1);
    if (plane <= bounds.min.getComponent(axis) + WINDOW_EPS || plane >= bounds.max.getComponent(axis) - WINDOW_EPS) continue;
    const edges: SectionEdge[] = [], splits = [at(box.min, u), at(box.max, u)];
    for (const triangle of triangles) {
      const hits: THREE.Vector3[] = [];
      for (let k = 0; k < 3; k++) {
        const a = at(triangle.points, k);
        const b = at(triangle.points, (k + 1) % 3);
        const da = a.getComponent(axis) - plane;
        const db = b.getComponent(axis) - plane;
        if (Math.abs(da) <= WINDOW_EPS && !hits.some(p => p.distanceToSquared(a) < WINDOW_EPS ** 2)) hits.push(a.clone());
        if (da * db < 0) {
          const p = a.clone().lerp(b, da / (da - db));
          if (!hits.some(q => q.distanceToSquared(p) < WINDOW_EPS ** 2)) hits.push(p);
        }
      }
      if (hits.length !== 2) continue;
      const n = at(triangle.points, 1).clone().sub(at(triangle.points, 0)).cross(at(triangle.points, 2).clone().sub(at(triangle.points, 0)));
      const tangent = normal.clone().cross(n);
      let [a, b] = [at(hits, 0), at(hits, 1)];
      if (b.clone().sub(a).dot(tangent) < 0) [a, b] = [b, a];
      const du = b.getComponent(u) - a.getComponent(u);
      if (Math.abs(du) < WINDOW_EPS) continue;
      edges.push({ a, b, material: triangle.material });
      splits.push(a.getComponent(u), b.getComponent(u));
      const dv = b.getComponent(v) - a.getComponent(v);
      if (Math.abs(dv) > WINDOW_EPS) for (const limit of [at(box.min, v), at(box.max, v)]) {
        const t = (limit - a.getComponent(v)) / dv;
        if (t > 0 && t < 1) splits.push(a.getComponent(u) + du * t);
      }
    }
    const us = [...new Set(splits.filter(x => x >= at(box.min, u) && x <= at(box.max, u)))].sort((a, b) => a - b);
    const val = (e: SectionEdge, x: number) => e.a.getComponent(v) + (e.b.getComponent(v) - e.a.getComponent(v)) * (x - e.a.getComponent(u)) / (e.b.getComponent(u) - e.a.getComponent(u));
    for (let i = 1; i < us.length; i++) {
      const lo = at(us, i - 1), hi = at(us, i);
      if (hi - lo < WINDOW_EPS) continue;
      const mid = (lo + hi) / 2;
      const cross = edges.filter(e => mid > Math.min(e.a.getComponent(u), e.b.getComponent(u)) && mid < Math.max(e.a.getComponent(u), e.b.getComponent(u))).sort((a, b) => val(a, mid) - val(b, mid));
      if (cross.reduce((s, e) => s + Math.sign(e.b.getComponent(u) - e.a.getComponent(u)), 0)) continue;
      let winding = 0, lower: SectionEdge | undefined;
      for (const edge of cross) {
        const was = winding;
        winding += Math.sign(edge.b.getComponent(u) - edge.a.getComponent(u));
        if (!was && winding) lower = edge;
        if (!was || winding || !lower || Math.min(val(edge, mid), at(box.max, v)) - Math.max(val(lower, mid), at(box.min, v)) < WINDOW_EPS) continue;
        const pt = (x: number, y: number) => new THREE.Vector3().setComponent(axis, plane).setComponent(u, x).setComponent(v, y);
        const a = pt(lo, Math.max(val(lower, lo), at(box.min, v)));
        const b = pt(hi, Math.max(val(lower, hi), at(box.min, v)));
        const c = pt(hi, Math.min(val(edge, hi), at(box.max, v)));
        const d = pt(lo, Math.min(val(edge, lo), at(box.max, v)));
        const start = count;
        const localNormal = normal.clone().multiplyScalar(side ? 1 : -1).applyMatrix3(normalMatrix).normalize();
        for (const point of side ? [a, b, c, a, c, d] : [a, c, b, a, d, c]) {
          const local = point.clone().applyMatrix4(inverse);
          for (const [name, attr] of attributes) {
            let values: number[];
            if (name === 'position') values = local.toArray();
            else if (name === 'normal') values = localNormal.toArray();
            else values = Array.from({ length: attr.itemSize }, (_, k) => attr.getComponent(0, k));
            must(output.get(name), 'window attribute').push(...values);
          }
          count++;
        }
        geometry.addGroup(start, count - start, lower.material);
      }
    }
  }
  attributes.forEach(([name, a]) => geometry.setAttribute(name, new THREE.Float32BufferAttribute(must(output.get(name), 'v'), a.itemSize)));
  if (geometry.hasAttribute('normal')) geometry.normalizeNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

export const COPY_PREFIX = 'tmpdup|';
export const isCopy = (key: string): boolean => key.startsWith(COPY_PREFIX);

let revision = 0;
export const copiesRevision = (): number => revision;
const disposeMaterial = (m: THREE.Material | THREE.Material[]) => (Array.isArray(m) ? m : [m]).forEach(i => i.dispose());

function removeCopies(): void {
  const copies = [...MODEL_STATE.registry].filter(([key]) => isCopy(key)), meshes = copies.flatMap(([, entry]) => entry.meshes);
  if (!copies.length) return;
  revision++;
  leaveMaterialBuckets(meshes);
  for (const mesh of meshes) {
    mesh.removeFromParent();
    disposeMaterial(mesh.material);
    if (mesh.userData.narrationOwnedGeometry) mesh.geometry.dispose();
  }
  for (const [key] of copies) MODEL_STATE.registry.delete(key);
}

const buildConfig = (): Record<string, string> => ({ ...CONFIGURATION_STATE.treeCfg, ...MODEL_STATE.BUILD?.config });
function windowOf({ clip }: GuideCopy, guide: Guide, config = buildConfig()): GeometryWindow | null | undefined {
  if (!clip) return undefined;
  const owner = guide.drawn.find(object => object.key === clip);
  return owner && contextGeneratorByKind(owner.kind)?.clipWindow(owner.context, config, effectiveDimensionValues(MATRIX_STATE.MAT, CONFIGURATION_STATE.cfgSize, buildConfig())) || null;
}
export function copyFits(key: string, guide = GUIDE_STATE.GUIDE, config?: Record<string, string>): boolean {
  const copy = guide?.copies.find(({ id }) => COPY_PREFIX + id === key);
  return !!guide && !!copy && windowOf(copy, guide, config) !== null;
}

function spotOfCopy(copy: GuideCopy, open: BuildGuide, index: number): Vec {
  const { offset, columns, rowOffset, slot } = copy, [along, across] = open.copyShift(copy), plus = (v: Vec, shift: readonly number[] | null | undefined): Vec => shift ? v.map((n, i) => n + (shift[i] ?? 0)) as Vec : v, o = plus(offset, along), r = plus(rowOffset ?? [0, 0, 0], across);
  const place = columns ? (slot ?? 1) + index - 1 : index, col = columns ? place % columns : index, row = columns ? Math.floor(place / columns) : 0;
  return [o[0] * col + r[0] * row, o[1] * col + r[1] * row, o[2] * col + r[2] * row];
}

function placed(mesh: THREE.Mesh, { at: from, turn, about }: PartState) {
  const seat = mesh.userData.seat || mesh.position, position = new THREE.Vector3(seat.x, seat.y, seat.z), rotation = new THREE.Quaternion();
  if (turn) {
    const pivot = new THREE.Vector3(...about);
    rotation.set(...turn).normalize();
    position.sub(pivot).applyQuaternion(rotation).add(pivot);
  }
  position.add(new THREE.Vector3(...from));
  return { position, quaternion: rotation.multiply(mesh.userData.baseQuat instanceof THREE.Quaternion ? mesh.userData.baseQuat : mesh.quaternion) };
}

function drawCopy(copy: GuideCopy, open: BuildGuide, keys: readonly string[], looks: [THREE.Material, THREE.Material][]): number {
  const target = COPY_PREFIX + copy.id, meshes: THREE.Mesh[] = [], lay = open.lays(copy.lay), window = windowOf(copy, open.guide);
  for (const key of keys) {
    const entry = MODEL_STATE.registry.get(key), state = lay(key);
    for (const source of entry?.meshes ?? []) {
      const spots = copy.destinations?.filter(d => d.source === key).flatMap(d => { const seat = MODEL_STATE.registry.get(d.target)?.meshes[0]; return seat ? [placed(seat, state)] : []; })
        ?? Array.from({ length: copy.copies }, (_, i) => { const spot = placed(source, state); spot.position.add(new THREE.Vector3(...spotOfCopy(copy, open, i + 1))); return spot; });
      for (const { position, quaternion } of spots) {
        const mesh = source.clone(false);
        mesh.material = Array.isArray(source.material) ? source.material.map(m => m.clone()) : source.material.clone();
        mesh.position.copy(position);
        mesh.quaternion.copy(quaternion);
        if (window) {
          mesh.geometry = geometryWindow(source.geometry, new THREE.Matrix4().compose(mesh.position, mesh.quaternion, mesh.scale), window);
          if (!mesh.geometry.getAttribute('position').count) { mesh.geometry.dispose(); disposeMaterial(mesh.material); continue; }
        }
        const own = Array.isArray(source.material) ? source.material : [source.material], materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        looks.push(...own.map((m, k): [THREE.Material, THREE.Material] => [m, materials[k] as THREE.Material]));
        mesh.visible = false;
        mesh.userData = { ...source.userData, partKey: target, narrationSourceKey: key, ...(window ? { narrationOwnedGeometry: true } : {}), seat: mesh.position.clone(), baseQuat: mesh.quaternion.clone(), faceHighlightOverlays: [], faceAppearanceOverlays: [], spun: false };
        source.parent?.add(mesh);
        meshes.push(mesh);
      }
    }
  }
  if (meshes.length) MODEL_STATE.registry.set(target, { meshes, name: copy.id, narrationOnly: true, narrationSourceKeys: [...keys] });
  revision++;
  return meshes.length;
}

let drawn: { open: BuildGuide | null; registry: typeof MODEL_STATE.registry | null; arrived: number | undefined; errors: string[] } = { open: null, registry: null, arrived: 0, errors: [] };

export function syncCopies(): readonly string[] {
  const { OPEN: open } = GUIDE_STATE, { registry } = MODEL_STATE, errors: string[] = [], looks: [THREE.Material, THREE.Material][] = [];
  if (drawn.open === open && drawn.registry === registry && drawn.arrived === MODEL_STATE.arrivals) return drawn.errors;
  removeCopies();
  let room = MAX_COPY_MESHES;
  if (open) for (const copy of open.guide.copies) {
    const keys = open.holds(COPY_PREFIX + copy.id) ? open.parts(copy.of) : [], count = keys.reduce((sum, key) => sum + (registry.get(key)?.meshes.length ?? 0) * copy.copies, 0);
    if (!keys.length) continue;
    if (count > room) { errors.push(`Copy ${copy.id} exceeds the ${MAX_COPY_MESHES} mesh safety limit`); continue; }
    const meshes = drawCopy(copy, open, keys, looks);
    if (!meshes) errors.push(`Copy ${copy.id} has nothing to draw`);
    room -= meshes;
  }
  joinSourceMaterialBuckets(looks);
  if (errors.length) console.warn('[builder] copies left out', errors);
  drawn = { open, registry, arrived: MODEL_STATE.arrivals, errors };
  return errors;
}

const copiesOn = ({ guide, page }: BuildPage): GuideCopy[] => guide.guide.copies.filter(copy => guide.guide.pages[copy.page] === page && guide.parts(copy.of).length > 0);
export const copiedParts = (page: BuildPage): string[] => copiesOn(page).flatMap(copy => page.guide.parts(copy.of));
export const copiesStandFor = (page: BuildPage): string[] => [...new Set(copiesOn(page).flatMap(copy => copy.standsFor === undefined ? [] : page.guide.parts(copy.standsFor)))];
export function copyRows(page: BuildPage, nameOf: (key: string) => string): { count: string; name: string; keys: string[] }[] {
  return copiesOn(page).flatMap(copy => {
    const key = COPY_PREFIX + copy.id, name = page.guide.holds(key) ? /^(\d+)x\s+(.+)$/.exec(copy.name ?? '')?.[2] ?? (copy.name || nameOf(key)) : '';
    return name ? [{ count: copy.copies + 'x', name, keys: [key] }] : [];
  });
}
