import * as THREE from 'three';
import { travelBelt, type TravelBelt } from './belt-driver/travel.js';
import type { Build, BuildProject } from './build-projects.js';
import { standsOf } from './build-scene.js';
import { travelOf } from './sizing.js';
import { occurrenceRegistryKey } from './util.js';

export interface PlanarTravel {
  x: readonly [minOffsetMm: number, maxOffsetMm: number];
  y: readonly [minOffsetMm: number, maxOffsetMm: number];
  carriage: string;
  beam: readonly THREE.Mesh[];
  belts?: readonly TravelBelt[];
}

export interface PlanarMotion {
  cell: THREE.Object3D;
  handles: THREE.Object3D[];
  offset: Readonly<THREE.Vector2>;
  move(x: number, y: number): boolean;
}

export function motionFor(build: Build, project: BuildProject, travel: PlanarTravel): PlanarMotion | null {
  const { cell, registry } = project;
  if (!cell?.visible) return null;
  const carriage = registry.get(occurrenceRegistryKey(travel.carriage))?.meshes.filter(mesh => mesh.visible) ?? [];
  const handles: THREE.Object3D[] = [...carriage], attached: THREE.Object3D[] = [];
  const { stands } = standsOf(build);
  const rides = new Set<string>();
  for (let count = -1; count !== rides.size;) {
    count = rides.size;
    for (const [id, { seat }] of stands) {
      if (seat && (rides.has(seat.project) || (seat.project === project.id && seat.part === travel.carriage))) rides.add(id);
    }
  }
  for (const { id, cell: other } of build.projects) if (rides.has(id) && other?.visible) {
    attached.push(other);
    other.traverseVisible(node => { if (node instanceof THREE.Mesh) handles.push(node); });
  }
  if (!handles.length) return null;

  const rest = (object: THREE.Object3D) => ({ object, at: object.position.clone() });
  const slider = carriage.map(rest), beam = travel.beam.filter(mesh => mesh.visible).map(rest), mounts = attached.map(rest);
  const belts = (travel.belts ?? []).filter(belt => belt.mesh.visible).map(belt => travelBelt(belt, registry));
  cell.updateMatrix();
  const basis = new THREE.Matrix3().setFromMatrix4(cell.matrix), delta = new THREE.Vector3(), offset = new THREE.Vector2();
  return {
    cell, handles, offset,
    move(x, y) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
      x = THREE.MathUtils.clamp(x, ...travel.x);
      y = THREE.MathUtils.clamp(y, ...travel.y);
      if (offset.x === x && offset.y === y) return false;
      offset.set(x, y);
      for (const { object, at } of beam) object.position.y = at.y + y;
      delta.set(x, y, 0);
      for (const { object, at } of slider) object.position.copy(at).add(delta);
      delta.applyMatrix3(basis);
      for (const { object, at } of mounts) object.position.copy(at).add(delta);
      for (const write of belts) write(x, y);
      return true;
    },
  };
}

export function configureMotions(build: Build): PlanarMotion[] {
  return build.projects.flatMap(project => {
    const travel = travelOf(project.id);
    return travel && motionFor(build, project, travel) || [];
  });
}
