import * as THREE from 'three';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { MODEL_STATE } from './state-model.js';
import { SEQUENCE_STATE, setSequence } from './state-sequence.js';
import { effectiveDimensionValues } from './dimensions.js';
import { effectiveMatrixMm } from './placement.js';
import { hydrateTimelineRuntime, setTimelinePivotResolver, sizeTableStages } from './stage-timeline.js';
import type { PivotFrame, TimelineSequence } from './stage-timeline.js';
import type { BuilderRegistryEntry } from './state.js';
import { invalidate } from './instance.js';
import { extrusionMesh } from './frame-geometry.js';
import type { SectionProfile } from './frame-geometry.js';
import { recipeFamily, regionMove, sizeMovesAt, sizedScene, stretchCut } from './size-recipe.js';
import type { Box3, SizePlaybackDoc, SizeRecipe, SizedRegions, SizedScene, Vec3 } from './size-recipe.js';
import { PARAMETRIC_SURFACE, onSizeDocuments, sizeDocuments, sizeDocumentsRead } from './size-documents.js';
import type { SizeDocuments } from './size-documents.js';
import { syncNarrationDuplicateRegistry } from './narration-duplicates.js';
import { refreshTransparentEdges } from './transparent-material.js';

export { PARAMETRIC_SURFACE };

interface Original { geometry: THREE.BufferGeometry; seat: THREE.Vector3; hadSeat: boolean }
type Originals = Map<THREE.Mesh, Original>;
type Registry = Map<string, BuilderRegistryEntry>;
const originals: Originals = new Map();
const pointOriginals: { owner: Record<string, unknown>; key: string; value: unknown }[] = [];
let applied: string | null = null;
let appliedSeq: TimelineSequence | null = null;
let appliedBinding = '';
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

function memberGeometry(section: SectionProfile, lengthMm: number, matrix: readonly number[], mesh: THREE.Mesh, seat: THREE.Vector3, store: Originals = originals): THREE.BufferGeometry {
  const data = extrusionMesh(section, lengthMm);
  const rest = restOf(mesh, store);
  const place = new THREE.Matrix4().fromArray(matrix);
  const toLocal = new THREE.Matrix4().compose(seat, rest.quat, rest.scale).invert().multiply(place);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  geometry.setIndex(new THREE.BufferAttribute(data.indices, 1));
  if (Array.isArray(mesh.material)) data.groups.forEach(group => geometry.addGroup(group.start, group.count, group.material === 'cutEnd' ? 1 : 0));
  geometry.applyMatrix4(toLocal);
  geometry.computeBoundingBox(); geometry.computeBoundingSphere();
  return geometry;
}

const emptyGeometry = new THREE.BufferGeometry();

function applyScene(scene: SizedScene, sections: Map<string, SectionProfile>, registry: Registry | null | undefined = MODEL_STATE.registry, store: Originals = originals): Map<string, [number, number, number]> {
  const next = new Map<string, [number, number, number]>();
  for (const [occId, part] of scene.parts) {
    const key = 'occ|' + occId, entry = registry?.get(key);
    if (!entry) continue;
    next.set(key, part.shift);
    const meshes = entry.meshes || [];
    meshes.forEach(mesh => remember(mesh, store));
    if (part.stretch.some(Boolean)) stretchMeshes(meshes, part.lo, part.hi, part.stretch, part.shift, part.regions, store);
    meshes.forEach(mesh => { const was = store.get(mesh); if (was) reseat(mesh, was.seat.clone().add(new THREE.Vector3(...part.shift))); });
  }
  for (const [occId, member] of scene.members) {
    const key = 'occ|' + occId, entry = registry?.get(key);
    if (!entry) continue;
    next.set(key, member.shift);
    const meshes = entry.meshes || [];
    meshes.forEach(mesh => remember(mesh, store));
    const section = sections.get(member.profile);
    const ref = referenceBoxOf(key, registry, store);
    if (section) {
      meshes.forEach((mesh, index) => {
        const was = store.get(mesh);
        if (!was) return;
        const seat = was.seat.clone().add(new THREE.Vector3(...member.shift));
        mesh.geometry = index === 0 ? memberGeometry(section, member.lengthMm, member.matrix, mesh, seat, store) : emptyGeometry;
        refreshTransparentEdges(mesh);
      });
    } else if (ref) {
      const lo = member.box.min.map((v, i) => v - (ref.min[i] as number)) as Vec3, hi = member.box.max.map((v, i) => v - (ref.max[i] as number)) as Vec3;
      stretchMeshes(meshes, lo, hi, [0, 1, 2].map(i => Math.abs((lo[i] as number) - (hi[i] as number)) > 1e-6), member.shift, undefined, store);
    }
    meshes.forEach(mesh => { const was = store.get(mesh); if (was) reseat(mesh, was.seat.clone().add(new THREE.Vector3(...member.shift))); });
  }
  return next;
}

function applyPlayback(seq: TimelineSequence, playback: SizePlaybackDoc, family: string, size: Record<string, number>): boolean {
  const fam = playback.families[family];
  const bound = sizeTableStages(seq, playback.graphRev);
  if (!fam || !bound.size) return false;
  const moves = sizeMovesAt(fam, size);
  const move = (owner: Record<string, unknown>, key: string, index: number | undefined): void => {
    const by = index === undefined ? undefined : moves[index];
    const value = owner[key];
    if (!by || !Array.isArray(value)) return;
    pointOriginals.push({ owner, key, value });
    owner[key] = value.map((v: number, i: number) => Math.round(((v ?? 0) + (by[i] ?? 0)) * 1e4) / 1e4);
  };
  const stages = (seq as unknown as { stageTimelines?: Record<string, { initial?: { pose?: Record<string, unknown>; rotationPivot?: Record<string, unknown> }; segments?: { tracks?: Record<string, unknown>[]; bridgeBefore?: { tracks?: Record<string, unknown>[] } }[]; narrationDuplicates?: Record<string, unknown>[] }> }).stageTimelines || {};
  for (const [stageId, stage] of Object.entries(stages)) {
    if (!bound.has(stageId)) continue;
    const copies = fam.copies?.[stageId];
    if (copies) for (const pattern of stage.narrationDuplicates || []) {
      const entry = copies[String(pattern['id'])];
      if (!entry) continue;
      move(pattern, 'offset', entry.offset); move(pattern, 'rowOffset', entry.rowOffset);
    }
    const poses = fam.poses[stageId], pivots = fam.pivots[stageId];
    if (poses && stage.initial?.pose) for (const [target, index] of Object.entries(poses)) move(stage.initial.pose, target, index);
    if (pivots && stage.initial?.rotationPivot) for (const [target, index] of Object.entries(pivots)) move(stage.initial.rotationPivot, target, index);
    for (const segment of stage.segments || []) for (const track of [...(segment.tracks || []), ...(segment.bridgeBefore?.tracks || [])]) {
      const entry = fam.tracks[String(track['id'])];
      if (!entry) continue;
      move(track, 'from', entry.from); move(track, 'to', entry.to); move(track, 'pivot', entry.pivot);
      const frame = track['pivotFrame'];
      if (frame && typeof frame === 'object' && !Array.isArray(frame)) move(frame as Record<string, unknown>, 'point', entry.pivotPoint);
    }
  }
  return true;
}

function restorePoints(): void {
  for (let k = pointOriginals.length - 1; k >= 0; k--) { const p = pointOriginals[k]; if (p) p.owner[p.key] = p.value; }
  pointOriginals.length = 0;
}

function rehydrate(seq: TimelineSequence | null): void {
  if (!seq) return;
  hydrateTimelineRuntime(seq);
  setSequence('seqRev', (SEQUENCE_STATE.seqRev || 0) + 1);
}

function restore(): void {
  originals.forEach((was, mesh) => {
    if (mesh.geometry !== was.geometry) {
      const sized = mesh.geometry;
      mesh.geometry = was.geometry;
      refreshTransparentEdges(mesh);
      if (sized !== emptyGeometry) sized.dispose();
    }
    reseat(mesh, was.seat);
    if (!was.hadSeat) delete mesh.userData.seat;
  });
  originals.clear();
  const hadPoints = pointOriginals.length > 0;
  restorePoints();
  if (hadPoints && appliedSeq === SEQUENCE_STATE.SEQ) rehydrate(appliedSeq);
  if (SEQUENCE_STATE.SEQ) syncNarrationDuplicateRegistry(SEQUENCE_STATE.SEQ);
  shiftOf = new Map();
  applied = null;
  appliedSeq = null;
  appliedBinding = '';
  appliedDocs = null;
}

export function syncParametricScene(): boolean {
  if (!sizeDocumentsRead()) return false;
  const documents = sizeDocuments();
  if (appliedDocs && appliedDocs !== documents) { restore(); invalidate(); }
  if (!documents) return syncWithoutRecipe();
  if (unavailable) { unavailable = false; notice?.(null); }
  const { recipe, playback, sections } = documents;
  const want = MODEL_STATE.registry ? wantedSize(recipe) : null;
  const seq = SEQUENCE_STATE.SEQ;
  if (!want) {
    if (applied === null) return false;
    restore(); invalidate(); changedHook?.();
    return true;
  }
  const binding = seq && playback ? [...sizeTableStages(seq, playback.graphRev)].sort().join('\u0000') : '';
  let rebound = false;
  if (applied === want.key && appliedSeq === seq && appliedBinding === binding) return false;
  if (applied !== want.key) {
    if (applied !== null) restore();
    const scene = sizedScene(recipe, CONFIGURATION_STATE.treeCfg || {}, want.size, id => referenceBoxOf('occ|' + id));
    if (!scene) return false;
    shiftOf = applyScene(scene, sections);
    applied = want.key;
    appliedDocs = documents;
  } else if (appliedSeq && appliedSeq !== seq) {
    pointOriginals.length = 0;
  } else if (appliedSeq === seq && pointOriginals.length) {
    restorePoints();
    rebound = true;
  }
  appliedSeq = null;
  appliedBinding = binding;
  if (seq && playback && applyPlayback(seq, playback, want.family, want.size)) { appliedSeq = seq; rehydrate(seq); }
  else {
    appliedSeq = seq;
    if (rebound && seq) rehydrate(seq);
  }
  if (seq) syncNarrationDuplicateRegistry(seq);
  invalidate();
  changedHook?.();
  return true;
}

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

function resolvePivot(frame: PivotFrame): number[] | null {
  const entry = MODEL_STATE.registry?.get(frame.target);
  if (!entry || !Array.isArray(entry.m)) return null;
  let m: number[];
  try { m = effectiveMatrixMm(entry); } catch { return null; }
  const p = frame.point, shift = shiftOf.get(frame.target) || [0, 0, 0];
  const out = [0, 1, 2].map(i => (m[i * 4] ?? 0) * (p[0] ?? 0) + (m[i * 4 + 1] ?? 0) * (p[1] ?? 0) + (m[i * 4 + 2] ?? 0) * (p[2] ?? 0) + (m[i * 4 + 3] ?? 0) + (shift[i] ?? 0));
  return out.every(Number.isFinite) ? out : null;
}
setTimelinePivotResolver(resolvePivot);

export const parametricSceneTesting = { resolvePivot, shifts: () => shiftOf, restore, referenceBoxOf, applied: () => applied };

const contributorSizes = new Map<string, { key: string; registry: Registry; store: Originals; scene: SizedScene }>();
export function sizeContributorScene(id: string, registry: Registry, recipe: SizeRecipe, config: Readonly<Record<string, unknown>>, size: Readonly<Record<string, number>>, sections: Map<string, SectionProfile>): SizedScene | null {
  const family = recipeFamily(recipe, config);
  if (!family) return null;
  const reference = recipe.families[family]?.size || {};
  const at: Record<string, number> = {};
  for (const dim of Object.keys(reference)) at[dim] = typeof size[dim] === 'number' && Number.isFinite(size[dim]) ? size[dim] : reference[dim] as number;
  const key = family + ' ' + Object.keys(at).map(dim => at[dim]).join(' ');
  const was = contributorSizes.get(id);
  if (was && was.key === key && was.registry === registry) return was.scene;
  const store: Originals = was && was.registry === registry ? was.store : new Map<THREE.Mesh, Original>();
  store.forEach((original, mesh) => {
    if (mesh.geometry !== original.geometry) {
      const sized = mesh.geometry;
      mesh.geometry = original.geometry;
      refreshTransparentEdges(mesh);
      if (sized !== emptyGeometry) sized.dispose();
    }
    reseat(mesh, original.seat);
    if (!original.hadSeat) delete mesh.userData.seat;
  });
  store.clear();
  const scene = sizedScene(recipe, config, at, occ => referenceBoxOf('occ|' + occ, registry, store));
  if (!scene) { contributorSizes.delete(id); return null; }
  if (!scene.reference) applyScene(scene, sections, registry, store);
  contributorSizes.set(id, { key, registry, store, scene });
  return scene;
}
