import * as THREE from 'three';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { MODEL_STATE } from './state-model.js';
import { onceDrawable } from './arrivals.js';
import { effectiveDimensionValues } from './dimensions.js';
import { effectiveMatrixMm } from './placement.js';
import type { BuilderRegistryEntry } from './state.js';
import { invalidate } from './instance.js';
import { recipeFamily, regionMove, sizeMovesAt, sizedScene, stretchCut } from './size-recipe.js';
import type { Box3, SizeRecipe, SizedRegions, SizedScene, Vec3 } from './size-recipe.js';
import { PARAMETRIC_SURFACE, onSizeDocuments, sizeDocuments, sizeDocumentsRead } from './size-documents.js';
import type { SizeDocuments } from './size-documents.js';
import { refreshTransparentEdges } from './transparent-material.js';

export { PARAMETRIC_SURFACE };

interface Original { geometry: THREE.BufferGeometry; seat: THREE.Vector3; hadSeat: boolean }
type Originals = Map<THREE.Mesh, Original>;
type Registry = Map<string, BuilderRegistryEntry>;
const originals: Originals = new Map();
let applied: string | null = null, moves: Vec3[] = [], movesOf = '';
let appliedDocs: SizeDocuments | null = null;
let shiftOf = new Map<string, [number, number, number]>();
const delta = new THREE.Vector3();

function reseat(mesh: THREE.Mesh, to: THREE.Vector3): void {
  const seat = mesh.userData.seat;
  if (!seat) { mesh.position.copy(to); mesh.userData.seat = to.clone(); return; }
  mesh.position.add(delta.subVectors(to, seat));
  seat.copy(to);
}

let changedHook: (() => void) | null = null;
let refresh: (() => void) | null = null;
let notice: ((text: string | null) => void) | null = (text) => {
  if (typeof document === 'undefined') return;
  let line = document.getElementById('parametric-notice');
  if (!text) { line?.remove(); return; }
  if (!line) {
    line = document.createElement('div');
    line.id = 'parametric-notice';
    line.setAttribute('role', 'status');
    line.style.cssText = 'position:fixed;left:50%;bottom:16px;transform:translateX(-50%);padding:6px 12px;border-radius:6px;background:rgba(20,20,20,0.82);color:#f2f2f2;font:13px/1.4 system-ui,sans-serif;z-index:50;pointer-events:none;max-width:70vw;text-align:center';
    document.body.appendChild(line);
  }
  line.textContent = text;
};

export function setParametricHooks(hooks: { changed?: () => void; refresh?: () => void; notice?: (text: string | null) => void }): void {
  if (hooks.changed) changedHook = hooks.changed;
  if (hooks.refresh) refresh = hooks.refresh;
  if (hooks.notice) notice = hooks.notice;
}

onSizeDocuments(() => { if (refresh) refresh(); else syncParametricScene(); });

function wantedSize(recipe: SizeRecipe): { family: string; size: Record<string, number>; key: string } | null {
  const config = CONFIGURATION_STATE.treeCfg || {};
  const family = recipeFamily(recipe, config);
  if (!family) return null;
  const values = effectiveDimensionValues(MATRIX_STATE.MAT, CONFIGURATION_STATE.cfgSize, config);
  const reference = recipe.families[family]?.size || {};
  const size: Record<string, number> = {};
  for (const id of Object.keys(reference)) size[id] = typeof values[id] === 'number' ? values[id] : reference[id] as number;
  if (Object.keys(reference).every(id => size[id] === reference[id])) return null;
  return { family, size, key: family + ' ' + Object.keys(size).map(id => size[id]).join(' ') };
}

function restOf(mesh: THREE.Mesh, store: Originals = originals): { seat: THREE.Vector3; quat: THREE.Quaternion; scale: THREE.Vector3 } {
  const was = store.get(mesh);
  const seat = was ? was.seat : (mesh.userData.seat ?? mesh.position);
  const quat = mesh.userData.baseQuat ?? mesh.quaternion;
  return { seat, quat, scale: mesh.scale };
}

function referenceBoxOf(key: string, registry: Registry | null | undefined = MODEL_STATE.registry, store: Originals = originals): Box3 | null {
  const entry = registry?.get(key);
  if (!entry || !entry.meshes?.length) return null;
  const box = new THREE.Box3(), part = new THREE.Box3(), m = new THREE.Matrix4();
  for (const mesh of entry.meshes) {
    const geometry = store.get(mesh)?.geometry ?? mesh.geometry;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    if (!geometry.boundingBox || geometry.boundingBox.isEmpty()) continue;
    const rest = restOf(mesh, store);
    m.compose(rest.seat, rest.quat, rest.scale);
    box.union(part.copy(geometry.boundingBox).applyMatrix4(m));
  }
  return box.isEmpty() ? null : { min: box.min.toArray(), max: box.max.toArray() };
}

function remember(mesh: THREE.Mesh, store: Originals = originals): void {
  if (store.has(mesh)) return;
  const seat = mesh.userData.seat;
  store.set(mesh, { geometry: mesh.geometry, seat: (seat ?? mesh.position).clone(), hadSeat: !!seat });
}

function stretchMeshes(meshes: readonly THREE.Mesh[], lo: Vec3, hi: Vec3, stretch: readonly boolean[], seatShift: Vec3, regions?: readonly (SizedRegions | null)[], store: Originals = originals): void {
  const worlds = meshes.map(mesh => {
    const rest = restOf(mesh, store);
    const geometry = store.get(mesh)?.geometry ?? mesh.geometry;
    const position = geometry.getAttribute('position');
    const world = new Float32Array(position.count * 3), v = new THREE.Vector3();
    for (let i = 0; i < position.count; i++) {
      v.fromBufferAttribute(position, i).multiply(rest.scale).applyQuaternion(rest.quat).add(rest.seat);
      world[i * 3] = v.x; world[i * 3 + 1] = v.y; world[i * 3 + 2] = v.z;
    }
    return { mesh, rest, geometry, world };
  });
  const cuts = [0, 1, 2].map(axis => {
    if (!stretch[axis] || regions?.[axis]) return null;
    const values: number[] = [];
    for (const w of worlds) for (let i = axis; i < w.world.length; i += 3) values.push(w.world[i] as number);
    return stretchCut(values);
  });
  for (const { mesh, rest, geometry, world } of worlds) {
    const seat = rest.seat.clone().add(new THREE.Vector3(...seatShift));
    const inverse = rest.quat.clone().invert();
    const local = new Float32Array(world.length), v = new THREE.Vector3();
    for (let i = 0; i < world.length; i += 3) {
      const p = [0, 1, 2].map(axis => {
        const x = world[i + axis] as number, cut = cuts[axis], declared = regions?.[axis];
        if (declared) return x + regionMove(declared, x);
        return x + ((cut !== null && cut !== undefined && x > cut ? hi[axis] : lo[axis]) ?? 0);
      });
      v.set(p[0] as number, p[1] as number, p[2] as number).sub(seat).applyQuaternion(inverse).divide(rest.scale);
      local[i] = v.x; local[i + 1] = v.y; local[i + 2] = v.z;
    }
    const next = geometry.clone();
    next.setAttribute('position', new THREE.BufferAttribute(local, 3));
    next.computeBoundingBox(); next.computeBoundingSphere();
    mesh.geometry = next;
    refreshTransparentEdges(mesh);
  }
}

function applyScene(scene: SizedScene, registry: Registry | null | undefined = MODEL_STATE.registry, store: Originals = originals): Map<string, [number, number, number]> {
  const next = new Map<string, [number, number, number]>();
  for (const [occId, part] of scene.parts) {
    const key = 'occ|' + occId, entry = registry?.get(key);
    if (!entry) continue;
    next.set(key, part.shift);
    const meshes = entry.meshes || [];
    meshes.forEach(mesh => remember(mesh, store));
    const were = meshes.map(mesh => store.get(mesh));
    if (part.stretch.some(Boolean)) onceDrawable(meshes, () => { if (meshes.every((mesh, i) => store.get(mesh) === were[i])) stretchMeshes(meshes, part.lo, part.hi, part.stretch, part.shift, part.regions, store); });
    meshes.forEach(mesh => { const was = store.get(mesh); if (was) reseat(mesh, was.seat.clone().add(new THREE.Vector3(...part.shift))); });
  }
  return next;
}

function restore(): void {
  originals.forEach((was, mesh) => {
    if (mesh.geometry !== was.geometry) {
      const sized = mesh.geometry;
      mesh.geometry = was.geometry;
      refreshTransparentEdges(mesh);
      sized.dispose();
    }
    reseat(mesh, was.seat);
    if (!was.hadSeat) delete mesh.userData.seat;
  });
  originals.clear();
  shiftOf = new Map();
  applied = null;
  appliedDocs = null;
  moves = [];
}

export function syncParametricScene(): boolean {
  if (!sizeDocumentsRead()) return false;
  const documents = sizeDocuments();
  if (appliedDocs && appliedDocs !== documents) { restore(); invalidate(); }
  if (!documents) return syncWithoutRecipe();
  if (unavailable) { unavailable = false; notice?.(null); }
  const { recipe, playback } = documents, want = MODEL_STATE.registry ? wantedSize(recipe) : null;
  if (applied === (want?.key ?? null)) return false;
  if (applied !== null) restore();
  const scene = want && sizedScene(recipe, CONFIGURATION_STATE.treeCfg || {}, want.size, id => referenceBoxOf('occ|' + id));
  if (scene) {
    shiftOf = applyScene(scene);
    applied = want.key;
    appliedDocs = documents;
    movesOf = want.family;
    const table = playback?.families[want.family];
    moves = table ? sizeMovesAt(table, want.size) : [];
  }
  invalidate();
  changedHook?.();
  return true;
}

export const sizeKey = (): string => applied ?? '';
export const sizeShift = (by: Record<string, number>): Vec3 | null => moves[by[movesOf] ?? -1] ?? null;

export const SIZE_UNAVAILABLE_NOTICE = 'This size cannot be shown yet. The guide shows its standard size.';
let unavailable = false;

function sizeChosen(): boolean {
  const declared = MATRIX_STATE.MAT && Array.isArray(MATRIX_STATE.MAT.dimensions) ? MATRIX_STATE.MAT.dimensions.filter(d => d && d.surface === PARAMETRIC_SURFACE) : [];
  if (!declared.length) return false;
  const values = effectiveDimensionValues(MATRIX_STATE.MAT, CONFIGURATION_STATE.cfgSize, CONFIGURATION_STATE.treeCfg || {});
  return declared.some(d => typeof values[d.id] === 'number' && values[d.id] !== d.default);
}

function syncWithoutRecipe(): boolean {
  const changed = applied !== null;
  if (changed) { restore(); invalidate(); changedHook?.(); }
  const want = sizeChosen();
  if (want !== unavailable) { unavailable = want; notice?.(want ? SIZE_UNAVAILABLE_NOTICE : null); }
  return changed;
}

export function sizedSpot(part: string, p: readonly number[]): number[] | null {
  const entry = MODEL_STATE.registry?.get(part);
  if (!entry || !Array.isArray(entry.m)) return null;
  let m: number[];
  try { m = effectiveMatrixMm(entry); } catch { return null; }
  const shift = shiftOf.get(part) || [0, 0, 0], out = [0, 1, 2].map(i => (m[i * 4] ?? 0) * (p[0] ?? 0) + (m[i * 4 + 1] ?? 0) * (p[1] ?? 0) + (m[i * 4 + 2] ?? 0) * (p[2] ?? 0) + (m[i * 4 + 3] ?? 0) + (shift[i] ?? 0));
  return out.every(Number.isFinite) ? out : null;
}

const memberSizes = new Map<string, { key: string; registry: Registry; store: Originals; scene: SizedScene }>();
export function sizeMemberScene(id: string, registry: Registry, recipe: SizeRecipe, config: Readonly<Record<string, unknown>>, size: Readonly<Record<string, number>>): SizedScene | null {
  const family = recipeFamily(recipe, config);
  if (!family) return null;
  const reference = recipe.families[family]?.size || {};
  const at: Record<string, number> = {};
  for (const dim of Object.keys(reference)) at[dim] = typeof size[dim] === 'number' && Number.isFinite(size[dim]) ? size[dim] : reference[dim] as number;
  const key = family + ' ' + Object.keys(at).map(dim => at[dim]).join(' ');
  const was = memberSizes.get(id);
  if (was && was.key === key && was.registry === registry) return was.scene;
  const store: Originals = was && was.registry === registry ? was.store : new Map<THREE.Mesh, Original>();
  store.forEach((original, mesh) => {
    if (mesh.geometry !== original.geometry) {
      const sized = mesh.geometry;
      mesh.geometry = original.geometry;
      refreshTransparentEdges(mesh);
      sized.dispose();
    }
    reseat(mesh, original.seat);
    if (!original.hadSeat) delete mesh.userData.seat;
  });
  store.clear();
  const scene = sizedScene(recipe, config, at, occ => referenceBoxOf('occ|' + occ, registry, store));
  if (!scene) { memberSizes.delete(id); return null; }
  if (!scene.reference) applyScene(scene, registry, store);
  memberSizes.set(id, { key, registry, store, scene });
  return scene;
}
