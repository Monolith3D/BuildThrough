import * as THREE from 'three';
import type { BuildProject } from './build-projects.js';
import { regionMove, sizedBox, sizedScene, sizeRecipeProblems, stretchCut, type SizedPart, type SizedScene, type SizeRecipe } from './size-recipe.js';
import type { Drawing, Sizer } from './sizing.js';
import { refreshTransparentEdges } from './transparent-material.js';
import { occurrenceRegistryKey } from './util.js';

interface Row { mesh: THREE.Mesh; from: THREE.Vector3; to: THREE.Vector3; geometry: THREE.BufferGeometry; shape: THREE.BufferGeometry }

function stretch(rows: readonly Row[], { lo, hi, stretch: along, regions }: SizedPart): void {
  const v = new THREE.Vector3(), worlds = rows.map(({ mesh: { scale, quaternion, userData }, from, geometry }) => {
    const turn = userData.baseQuat ?? quaternion, position = geometry.getAttribute('position'), world = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i++) v.fromBufferAttribute(position, i).multiply(scale).applyQuaternion(turn).add(from).toArray(world, i * 3);
    return { scale, turn, world };
  });
  const cuts = ([0, 1, 2] as const).map(axis => {
    if (!along[axis] || regions[axis]) return null;
    const values: number[] = [];
    for (const { world } of worlds) for (let i: number = axis; i < world.length; i += 3) values.push(world[i] as number);
    return stretchCut(values);
  });
  worlds.forEach(({ scale, turn, world }, n) => {
    const row = rows[n] as Row, back = turn.clone().invert(), local = new Float32Array(world.length);
    for (let i = 0; i < world.length; i += 3) {
      const [x, y, z] = ([0, 1, 2] as const).map(axis => {
        const at = world[i + axis] as number, cut = cuts[axis], region = regions[axis];
        return region ? at + regionMove(region, at) : at + (cut != null && at > cut ? hi[axis] : lo[axis]);
      }) as [number, number, number];
      v.set(x, y, z).sub(row.to).applyQuaternion(back).divide(scale).toArray(local, i);
    }
    row.shape = row.geometry.clone();
    row.shape.setAttribute('position', new THREE.BufferAttribute(local, 3));
    row.shape.computeBoundingBox();
    row.shape.computeBoundingSphere();
  });
}

const by = new THREE.Vector3();
function put(mesh: THREE.Mesh, to: THREE.Vector3, shape: THREE.BufferGeometry): void {
  const seat = mesh.userData.seat as THREE.Vector3;
  mesh.position.add(by.subVectors(to, seat));
  seat.copy(to);
  if (mesh.geometry === shape) return;
  mesh.geometry = shape;
  refreshTransparentEdges(mesh);
}
const place = (rows: readonly Row[]): void => { for (const { mesh, to, shape } of rows) put(mesh, to, shape); };
function draw(scene: SizedScene, registry: BuildProject['registry']): Drawing {
  const moved = scene.named.flatMap(id => {
    const meshes = registry.get(occurrenceRegistryKey(id))?.meshes ?? [], part = scene.part(id) as SizedPart;
    const rows: Row[] = meshes.map(mesh => { const from = (mesh.userData.seat as THREE.Vector3).clone(), { geometry } = mesh; return { mesh, from, to: from.clone().add(new THREE.Vector3(...part.shift)), geometry, shape: geometry }; });
    if (part.stretch.some(Boolean) && rows.every(({ geometry }) => geometry.getAttribute('position')?.count && geometry.index?.count !== 0)) stretch(rows, part);
    return rows;
  });
  return {
    write() { place(moved); return JSON.stringify(scene.bounds); },
    undo() { for (const { mesh, from, geometry, shape } of moved) { put(mesh, from, geometry); if (shape !== geometry) shape.dispose(); } },
  };
}

export const recipeSizer: Sizer<SizeRecipe> = {
  surface: 'builder.parametric-scene', file: 'size_recipe.json', onPages: true, problems: sizeRecipeProblems,
  at(recipe, { build: { size }, project: { config, registry } }) {
    const scene = sizedScene(recipe, config, size);
    return scene && {
      key: scene.reference ? '' : JSON.stringify([scene.family, scene.size]), outline: scene.bounds,
      boxOf(part, asLoaded) { const sized = scene.part(part); return sized ? sizedBox(sized, asLoaded) : asLoaded; },
      draw: () => draw(scene, registry),
    };
  },
};
