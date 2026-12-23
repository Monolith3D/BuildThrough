import * as THREE from 'three';
import { SURFACES_STATE } from './state-surfaces.js';
import { GUIDE_STATE } from './state-guide.js';
import { MODEL_STATE } from './state-model.js';
import { at } from './checked.js';
import { joinOrCollectMaterials, leaveMaterialBuckets } from './materials.js';
import type { BuildPage } from './guide.js';
import type { BuilderRegistryEntry } from './state.js';

export interface FaceGroup {
  geometry: string;
  mesh: number;
  faces?: number[];
  ranges?: Array<number | [number, number]>;
  appearance?: string
}
export interface FaceGroupCatalog { format: string; groups: Record<string, FaceGroup> }
interface RawFaceHighlight {
  target?: unknown;
  geometry?: unknown;
  group?: unknown;
  mesh?: unknown;
  color?: unknown;
  faces?: unknown;
  through?: unknown
}
interface FaceHighlightRecord {
  target: string;
  geometry: string;
  mesh: number;
  color: string;
  group?: string;
  faces?: number[];
  through?: true
}
type ResolvedFaceGroup = { id: string; geometry: string; mesh: number; faces: number[]; ranges: Array<number | [number, number]>; appearance?: string };

const DEFAULT_FACE_HIGHLIGHT_COLOR = '#ff2d20';
const FACE_GROUP_FORMAT = 'monolith-face-groups-v1';
const APPEARANCE_SIG_RE = /^n:[a-z0-9]+(?:-[a-z0-9]+)*$/;
const THROUGH_RENDER_ORDER = 1_000_000;
const activeOverlayMeshes = new Set<THREE.Mesh>();

const nonNegInt = (v: unknown) => Number.isInteger(Number(v)) && Number(v) >= 0 ? Number(v) : 0;
const normalizedFaces = (value: unknown): number[] => [...new Set((Array.isArray(value) ? value : []).map(Number).filter(f => Number.isInteger(f) && f >= 0))].sort((a, b) => a - b);
const faceGroupMeshKey = (mesh: THREE.Mesh | null | undefined) => {
  const idx = mesh?.userData?.geometryMeshIndex;
  return typeof idx === 'number' && Number.isInteger(idx) && idx >= 0 ? idx : 0;
};

function expandedFaceRanges(value: unknown) {
  const faces: number[] = [];
  for (const r of Array.isArray(value) ? value : []) {
    if (!Array.isArray(r) || r.length !== 2) continue;
    const start = Number(r[0]), count = Number(r[1]);
    if (Number.isInteger(start) && start >= 0 && Number.isInteger(count) && count >= 1) for (let f = start; f < start + count; f++) faces.push(f);
  }
  return normalizedFaces(faces);
}

function validCatalog(catalog: unknown): FaceGroupCatalog | null {
  if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) return null;
  const c = catalog as { format?: unknown; groups?: unknown };
  return c.format === FACE_GROUP_FORMAT && c.groups && typeof c.groups === 'object' && !Array.isArray(c.groups) ? c as FaceGroupCatalog : null;
}

export function resolveFaceGroup(record: unknown, own: unknown = GUIDE_STATE.GUIDE?.faceGroups): ResolvedFaceGroup | null {
  if (!record || typeof record !== 'object') return null;
  const c = record as RawFaceHighlight;
  if (Array.isArray(c.faces) && c.faces.length) return { id: '', geometry: String(c.geometry || ''), mesh: nonNegInt(c.mesh), faces: normalizedFaces(c.faces), ranges: [] };
  const id = String(c.group || '').trim();
  const group = id && (validCatalog(own)?.groups[id] || validCatalog(MODEL_STATE.FACE_GROUPS)?.groups[id]);
  if (!group || typeof group !== 'object') return null;
  const geometry = String(group.geometry || '').trim();
  const faces = Array.isArray(group.faces) ? normalizedFaces(group.faces) : expandedFaceRanges(group.ranges);
  if (!geometry || !faces.length) return null;
  const appearance = typeof group.appearance === 'string' && group.appearance.trim() ? group.appearance.trim() : undefined;
  return { id, geometry, mesh: nonNegInt(group.mesh), faces, ranges: [], ...(appearance ? { appearance } : {}) };
}

export function normalizeFaceHighlight(record: unknown): FaceHighlightRecord | null {
  if (!record || typeof record !== 'object') return null;
  const c = record as RawFaceHighlight;
  const target = String(c.target || '').trim();
  const geometry = String(c.geometry || '').trim();
  const group = String(c.group || '').trim();
  const faces = normalizedFaces(c.faces);
  if (!target || !geometry || (!group && !faces.length)) return null;
  const color = /^#[0-9a-f]{6}$/i.test(String(c.color || '')) ? String(c.color).toLowerCase() : DEFAULT_FACE_HIGHLIGHT_COLOR;
  const tail = { color, ...(c.through === true ? { through: true as const } : {}) };
  return group ? { target, geometry, mesh: nonNegInt(c.mesh), group, ...tail } : { target, geometry, mesh: nonNegInt(c.mesh), faces, ...tail };
}

function overlayGeometry(source: THREE.BufferGeometry | null | undefined, faces: number[]): THREE.BufferGeometry | null {
  const pos = source?.attributes?.position;
  if (!source || !pos) return null;
  const count = Math.floor((source.index ? source.index.count : pos.count) / 3);
  const values: number[] = [];
  for (const face of faces) {
    if (face < 0 || face >= count) continue;
    for (let corner = 0; corner < 3; corner++) {
      const idx = source.index ? source.index.getX(face * 3 + corner) : face * 3 + corner;
      values.push(pos.getX(idx), pos.getY(idx), pos.getZ(idx));
    }
  }
  if (!values.length) return null;
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(values, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function disposeMeshOverlays(mesh: THREE.Mesh, field: 'faceHighlightOverlays' | 'faceAppearanceOverlays') {
  const raw = mesh?.userData?.[field], list = Array.isArray(raw) ? raw : [];
  for (const overlay of list) {
    mesh.remove(overlay);
    overlay.geometry?.dispose?.();
    const m = overlay.material;
    (Array.isArray(m) ? m : [m]).forEach(item => item?.dispose?.());
  }
  if (mesh?.userData) mesh.userData[field] = [];
}

export function clearFaceHighlights(): void {
  for (const mesh of [...activeOverlayMeshes]) {
    disposeMeshOverlays(mesh, 'faceHighlightOverlays');
    activeOverlayMeshes.delete(mesh);
  }
}

function highlightMeshes(target: string, entry: BuilderRegistryEntry, registry: Map<string, BuilderRegistryEntry>) {
  const meshes = [...(entry.meshes || [])];
  registry.forEach(copy => {
    if (copy.narrationSourceKeys?.includes(target))
      for (const mesh of copy.meshes || []) if (mesh.userData?.narrationSourceKey === target && !mesh.userData.narrationOwnedGeometry) meshes.push(mesh);
  });
  return meshes;
}

export function syncFaceHighlights(page: BuildPage | null) {
  clearFaceHighlights();
  if (SURFACES_STATE.configOn) return [];
  const applied: { target: string; mesh: THREE.Mesh; group: string; faces: number }[] = [], registry = MODEL_STATE.registry;
  for (const record of (page?.marks ?? []).flatMap(mark => mark.faces).flatMap(face => normalizeFaceHighlight(face) ?? [])) {
    const entry = registry.get(record.target);
    if (!entry || String(entry.geomId || '') !== record.geometry) continue;
    const group = resolveFaceGroup(record);
    if (!group || group.geometry !== record.geometry) continue;
    for (const mesh of highlightMeshes(record.target, entry, registry)) {
      if (faceGroupMeshKey(mesh) !== group.mesh) continue;
      const geometry = overlayGeometry(mesh.geometry, group.faces);
      if (!geometry) continue;
      const overlay = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
        color: record.color, side: THREE.DoubleSide, ...(record.through ? { transparent: true, opacity: 1 } : {}),
        depthTest: !record.through, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      }));
      overlay.name = 'Step face highlight';
      overlay.renderOrder = record.through ? THROUGH_RENDER_ORDER : 20;
      overlay.userData.faceHighlightOverlay = true;
      mesh.add(overlay);
      (mesh.userData.faceHighlightOverlays ??= []).push(overlay);
      activeOverlayMeshes.add(mesh);
      applied.push({ target: record.target, mesh, group: group.id, faces: group.faces.length });
    }
  }
  return applied;
}

export function faceAppearanceGroups(): Array<ResolvedFaceGroup & { appearance: string }> {
  const out: Array<ResolvedFaceGroup & { appearance: string }> = [], seen = new Set<string>();
  for (const catalog of [validCatalog(MODEL_STATE.FACE_GROUPS), validCatalog(GUIDE_STATE.GUIDE?.faceGroups)]) {
    if (!catalog) continue;
    for (const [id, group] of Object.entries(catalog.groups)) {
      if (!group || typeof group !== 'object' || seen.has(id)) continue;
      const appearance = String(group.appearance || '').trim();
      if (!APPEARANCE_SIG_RE.test(appearance)) continue;
      const resolved = resolveFaceGroup({ group: id }, catalog);
      if (resolved) {
        seen.add(id);
        out.push({ ...resolved, appearance });
      }
    }
  }
  return out;
}

function drawFinishes(mesh: THREE.Mesh, groups: readonly (ResolvedFaceGroup & { appearance: string })[]): void {
  for (const group of groups) {
    const geometry = faceGroupMeshKey(mesh) === group.mesh ? overlayGeometry(mesh.geometry, group.faces) : null;
    if (!geometry) continue;
    const name = group.appearance.slice(2).split('-').map(w => w ? at(w, 0).toUpperCase() + w.slice(1) : w).join(' ');
    const overlay = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ name, color: new THREE.Color(0.92, 0.92, 0.93), metalness: 1, roughness: 0.05, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
    overlay.name = 'Face appearance ' + group.appearance;
    overlay.renderOrder = 5;
    overlay.userData.faceAppearanceOverlay = true;
    overlay.userData.faceGroup = group.id;
    mesh.add(overlay);
    (mesh.userData.faceAppearanceOverlays ??= []).push(overlay);
  }
}

export function syncFaceAppearances(): void {
  const byGeometry = new Map<string, Array<ResolvedFaceGroup & { appearance: string }>>(), entries = [...MODEL_STATE.registry.values()], finishes = (): THREE.Object3D[] => entries.flatMap(({ meshes }) => meshes.flatMap(mesh => (mesh.userData.faceAppearanceOverlays ?? []) as THREE.Object3D[]));
  for (const group of faceAppearanceGroups()) byGeometry.set(group.geometry, [...byGeometry.get(group.geometry) ?? [], group]);
  leaveMaterialBuckets(finishes());
  for (const { meshes, geomId } of entries) for (const mesh of meshes) {
    disposeMeshOverlays(mesh, 'faceAppearanceOverlays');
    drawFinishes(mesh, byGeometry.get(String(geomId || '')) ?? []);
  }
  if (MODEL_STATE.matBuckets?.length) joinOrCollectMaterials(finishes());
}
