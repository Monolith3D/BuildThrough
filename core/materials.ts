import * as THREE from 'three';
import type { BuilderMaterial } from '../types/studio-three-userdata.js';
import { openProject, partnerOf, type LoadedProject } from './build-projects.ts';
import { materialSigFromName } from './material-identity.ts';
import { SETTINGS_STATE } from './state-settings.ts';
import { LOOK_STATE } from './state.ts';
import { readableTransparentMaterial, syncTransparentEdges } from './transparent-material.ts';
import { geometryKeyOfEntry } from './util.ts';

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

export function dress(roots: readonly THREE.Object3D[]): void {
  const library = SETTINGS_STATE.MATERIAL_REFERENCE_DOC?.mats ?? {}, own = LOOK_STATE.LOOKDOC?.mats ?? {};
  for (const root of roots) root.traverse(object => {
    if (!(object instanceof THREE.Mesh) || object.userData.faceHighlightOverlay) return;
    const mesh = object as THREE.Mesh, project = projectOf(mesh), part = String(mesh.userData.narrationSourceKey || mesh.userData.partKey || '');
    for (const m of [mesh.material].flat() as Finish[]) {
      const id = materialId(m, part, project), made = m.userData.asLoaded ??= { color: m.color.toArray(), metal: m.metalness, rough: m.roughness, opacity: m.opacity };
      finish(m, { ...made, ...library[id] ?? own[id] });
    }
    syncTransparentEdges(mesh);
  });
}
