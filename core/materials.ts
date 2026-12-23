import * as THREE from 'three';
import type { BuilderMaterial } from '../types/studio-three-userdata.js';
import { openProject, partnerOf, type LoadedProject } from './build-projects.js';
import { materialSigFromName } from './material-identity.js';
import { isSharedFinish, returnToSharedFinish, shareFinish } from './part-mesh.js';
import { SETTINGS_STATE } from './state-settings.js';
import { LOOK_STATE } from './state.js';
import { readableTransparentMaterial, syncTransparentEdges } from './transparent-material.js';
import { geometryKeyOfEntry } from './util.js';

export interface MaterialValues {
  color: number[];
  metal: number;
  rough: number;
  opacity?: number
}
type Finish = BuilderMaterial<THREE.MeshStandardMaterial>;

const libraryId = (value: unknown): string => typeof value === 'string' && /^n:[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) ? value : '';
function materialId({ name, userData }: Finish, part: string, project: LoadedProject | null): string {
  const named = materialSigFromName(name), authored = project?.geometryAppearances[geometryKeyOfEntry(project.registry.get(part), part)]?.slots?.[named];
  return libraryId(authored) || libraryId(userData.materialId) || project?.materialBindings?.[named] || named;
}
function projectOf(object: THREE.Object3D | null): LoadedProject | null {
  const id = object?.userData.project as string | undefined;
  return id ? partnerOf(id) : object ? projectOf(object.parent) : openProject();
}

function finish(m: Finish, { color, metal, rough, opacity }: MaterialValues): void {
  const { transparent, side } = m;
  m.color.fromArray(color);
  m.metalness = metal;
  m.roughness = rough;
  m.opacity = opacity ?? 1;
  m.transparent = m.opacity < 0.999;
  m.depthWrite = !m.transparent;
  readableTransparentMaterial(m);
  m.userData.baseColor = [m.color.r, m.color.g, m.color.b];
  m.userData.baseOpacity = m.opacity;
  if (m.transparent !== transparent || m.side !== side) m.needsUpdate = true;
}

const finishes = new WeakMap<Finish, Map<string, Finish>>(), madeFrom = new WeakMap<Finish, Finish>();
function sharedFinish(loaded: Finish, id: string): Finish {
  const made = finishes.get(loaded) ?? new Map<string, Finish>(), known = made.get(id);
  if (known) return known;
  const finished = shareFinish(loaded.clone() as Finish);
  finishes.set(loaded, made.set(id, finished));
  madeFrom.set(finished, loaded);
  return finished;
}

export function dress(roots: readonly THREE.Object3D[]): void {
  const library = SETTINGS_STATE.MATERIAL_REFERENCE_DOC?.mats ?? {}, own = LOOK_STATE.LOOKDOC?.mats ?? {}, done = new Set<Finish>();
  for (const root of roots) root.traverse(object => {
    if (!(object instanceof THREE.Mesh) || object.userData.faceHighlightOverlay) return;
    const mesh = object as THREE.Mesh, project = projectOf(mesh), part = String(mesh.userData.narrationSourceKey || mesh.userData.partKey || '');
    returnToSharedFinish(mesh, true);
    const worn = ([mesh.material].flat() as Finish[]).map(m => {
      const loaded = madeFrom.get(m) ?? m, id = materialId(loaded, part, project), together = isSharedFinish(loaded), finished = together ? sharedFinish(loaded, id) : m;
      if (done.has(finished)) return finished;
      if (together) done.add(finished);
      const made = finished.userData.asLoaded ??= { color: finished.color.toArray(), metal: finished.metalness, rough: finished.roughness, opacity: finished.opacity };
      finish(finished, { ...made, ...library[id] ?? own[id] });
      return finished;
    });
    if (!Array.isArray(mesh.material)) mesh.material = worn[0] as Finish;
    syncTransparentEdges(mesh);
  });
}
