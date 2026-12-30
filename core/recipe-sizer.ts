import * as THREE from 'three';
import type { BuildProject } from './build-projects.ts';
import { geometryBox, restTurn, type MeshLibrary } from './meshlib.ts';
import { recipeShapes, regionMove, sizedBox, sizedScene, sizeRecipeProblems, stretchCut, type SizedPart, type SizedScene, type SizeRecipe } from './size-recipe.ts';
import type { Drawing, Sizer } from './sizing.ts';
import { refreshTransparentEdges } from './transparent-material.ts';
import { occurrenceRegistryKey } from './util.ts';

interface Row { mesh: THREE.Mesh; from: THREE.Vector3; to: THREE.Vector3; geometry: THREE.BufferGeometry; shape: THREE.BufferGeometry; ends?: THREE.BufferGeometry }
export const sizeShapes = new Map<string, MeshLibrary>();

function stretch(rows: readonly Row[], { lo, hi, stretch: along, regions }: SizedPart): void {
  const v = new THREE.Vector3(), worlds = rows.map(({ mesh, from, geometry }) => {
    const { scale } = mesh, turn = restTurn(mesh), position = geometry.getAttribute('position'), world = new Float32Array(position.count * 3);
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
const middleOf = (mesh: THREE.Mesh, shapes: readonly THREE.BufferGeometry[]): THREE.Vector3 =>
  shapes.reduce((box, shape) => box.union(geometryBox(shape) ?? box), new THREE.Box3()).getCenter(new THREE.Vector3()).multiply(mesh.scale).applyQuaternion(restTurn(mesh));
function draw(scene: SizedScene, registry: BuildProject['registry'], shapes: MeshLibrary | undefined): Drawing {
  const moved = scene.named.flatMap(id => {
    const meshes = registry.get(occurrenceRegistryKey(id))?.meshes ?? [], [first] = meshes, part = scene.part(id) as SizedPart, by = new THREE.Vector3(...part.shift);
    const named = shapes?.get(part.shape ?? ''), own = first && named?.length === meshes.length ? named.map(({ geom }) => geom) : null;
    if (first && own) by.add(middleOf(first, meshes.map(({ geometry }) => geometry))).sub(middleOf(first, own));
    const rows: Row[] = meshes.map(mesh => { const from = (mesh.userData.seat as THREE.Vector3).clone(), { geometry } = mesh; return { mesh, from, to: from.clone().add(by), geometry, shape: geometry }; });
    if (part.stretch.some(Boolean) && rows.every(({ geometry }) => geometry.getAttribute('position')?.count && geometry.index?.count !== 0)) stretch(rows, part);
    return own ? own.map((shape, i): Row => { const row = rows[i] as Row; return { ...row, shape, ends: row.shape }; }) : rows;
  });
  return {
    write() { for (const { mesh, to, shape, ends } of moved) { put(mesh, to, shape); mesh.userData.ends = ends; } return JSON.stringify(scene.bounds); },
    undo() { for (const { mesh, from, geometry, shape, ends = shape } of moved) { put(mesh, from, geometry); delete mesh.userData.ends; if (ends !== geometry) ends.dispose(); } },
  };
}

export const recipeSizer: Sizer<SizeRecipe> = {
  file: 'size_recipe.json', onPages: true, shapes: recipeShapes, problems: sizeRecipeProblems,
  at(recipe, { build: { size }, project: { id, config, registry } }) {
    const scene = sizedScene(recipe, config, size);
    return scene && {
      key: scene.reference ? '' : JSON.stringify([scene.family, scene.size]), outline: scene.bounds,
      boxOf(part, asLoaded) { const sized = scene.part(part); return sized ? sizedBox(sized, asLoaded) : asLoaded; },
      shapeOf: part => scene.part(part)?.shape ?? null,
      draw: () => draw(scene, registry, sizeShapes.get(id)),
    };
  },
};
