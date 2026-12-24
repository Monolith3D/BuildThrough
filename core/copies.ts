import * as THREE from 'three';
import type { BuildGuide, BuildPage, GuideCopy, PartState, Vec } from './guide.js';
import { dress } from './materials.js';
import { GUIDE_STATE } from './state-guide.js';
import { MODEL_STATE } from './state-model.js';

const MAX_COPY_MESHES = 2048;

export const COPY_PREFIX = 'tmpdup|';
export const isCopy = (key: string): boolean => key.startsWith(COPY_PREFIX);

let revision = 0;
export const copiesRevision = (): number => revision;
const disposeMaterial = (m: THREE.Material | THREE.Material[]) => (Array.isArray(m) ? m : [m]).forEach(i => i.dispose());

function removeCopies(): void {
  const copies = [...MODEL_STATE.registry].filter(([key]) => isCopy(key)), meshes = copies.flatMap(([, entry]) => entry.meshes);
  if (!copies.length) return;
  revision++;
  for (const mesh of meshes) {
    mesh.removeFromParent();
    disposeMaterial(mesh.material);
  }
  for (const [key] of copies) MODEL_STATE.registry.delete(key);
}

export function spotOfCopy(copy: GuideCopy, open: BuildGuide, index: number): Vec {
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

function drawCopy(copy: GuideCopy, open: BuildGuide, keys: readonly string[]): number {
  const target = COPY_PREFIX + copy.id, meshes: THREE.Mesh[] = [], lay = open.lays(copy.lay);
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
        mesh.visible = false;
        mesh.userData = { ...source.userData, partKey: target, narrationSourceKey: key, seat: mesh.position.clone(), baseQuat: mesh.quaternion.clone(), faceHighlightOverlays: [], faceAppearanceOverlays: [], spun: false };
        source.parent?.add(mesh);
        meshes.push(mesh);
      }
    }
  }
  dress(meshes);
  if (meshes.length) MODEL_STATE.registry.set(target, { meshes, name: copy.id, narrationOnly: true, narrationSourceKeys: [...keys] });
  revision++;
  return meshes.length;
}

let drawn: { open: BuildGuide | null; registry: typeof MODEL_STATE.registry | null; arrived: number | undefined; errors: string[] } = { open: null, registry: null, arrived: 0, errors: [] };

export function syncCopies(): readonly string[] {
  const { OPEN: open } = GUIDE_STATE, { registry } = MODEL_STATE, errors: string[] = [];
  if (drawn.open === open && drawn.registry === registry && drawn.arrived === MODEL_STATE.arrivals) return drawn.errors;
  removeCopies();
  let room = MAX_COPY_MESHES;
  if (open) for (const copy of open.guide.copies) {
    const keys = open.holds(COPY_PREFIX + copy.id) ? open.parts(copy.of) : [], count = keys.reduce((sum, key) => sum + (registry.get(key)?.meshes.length ?? 0) * copy.copies, 0);
    if (!keys.length) continue;
    if (count > room) { errors.push(`Copy ${copy.id} exceeds the ${MAX_COPY_MESHES} mesh safety limit`); continue; }
    const meshes = drawCopy(copy, open, keys);
    if (!meshes) errors.push(`Copy ${copy.id} has nothing to draw`);
    room -= meshes;
  }
  if (errors.length) console.warn('[builder] copies left out', errors);
  drawn = { open, registry, arrived: MODEL_STATE.arrivals, errors };
  return errors;
}

const copiesOn = ({ guide, page }: BuildPage): GuideCopy[] => guide.guide.copies.filter(copy => guide.guide.pages[copy.page] === page && guide.holds(COPY_PREFIX + copy.id));
export const copiedParts = (page: BuildPage): string[] => copiesOn(page).flatMap(copy => page.guide.parts(copy.of));
export const copiesStandFor = (page: BuildPage): string[] => [...new Set(copiesOn(page).flatMap(copy => copy.standsFor === undefined ? [] : page.guide.parts(copy.standsFor)))];
export function copyRows(page: BuildPage, nameOf: (key: string) => string): { count: string; name: string; keys: string[] }[] {
  return copiesOn(page).flatMap(copy => {
    const key = COPY_PREFIX + copy.id, name = /^(\d+)x\s+(.+)$/.exec(copy.name ?? '')?.[2] ?? (copy.name || nameOf(key));
    return name ? [{ count: copy.copies + 'x', name, keys: [key] }] : [];
  });
}
