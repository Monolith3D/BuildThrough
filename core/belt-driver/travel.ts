import * as THREE from 'three';
import type { BuildProject } from '../build-projects.js';
import { PULLEY_RADIANS_PER_MM, toothedContactTravel, updateGT2Teeth, updateRoutedRibbon } from './index.js';
import { PATH_BELT_TOOTH_PHASE_MM, PATH_BELT_TOOTH_PITCH_MM } from './path_belt_model.js';
import { buildPath, frameAtDistance, samplePathPrefix, stepBeltTeeth, type PathNode, type Topology } from './path_solver.js';

export interface TravelBelt {
  mesh: THREE.Mesh;
  teeth: THREE.InstancedMesh;
  widthMm: number;
  route: { nodes: PathNode[]; topology: Topology };
  axes: Readonly<Record<string, readonly string[]>>;
  contacts: ReadonlyMap<string, string>;
}

export function travelBelt({ mesh, teeth, widthMm, route, axes, contacts }: TravelBelt, registry: BuildProject['registry']) {
  const local = mesh.quaternion.clone().invert(), axis = new THREE.Vector3(0, 0, 1).applyQuaternion(mesh.quaternion);
  const home = buildPath(route.nodes, route.topology);
  const hubs = new Map(toothedContactTravel(home, home.totalLength).flatMap(({ node, travel }) => {
    const key = contacts.get(node), pulley = key && registry.get(key), hub = pulley && pulley.meshes[0];
    if (!hub || !pulley) return [];
    const parts = [pulley, ...(pulley.turnsWith ?? []).map(id => registry.get(id))]
      .flatMap(entry => entry?.meshes ?? []).filter(part => part.visible)
      .map(part => ({ part, orientation: part.quaternion.clone(), offset: part.position.clone().sub(hub.position) }));
    return [[node, { travel, hub, parts }] as const];
  }));
  const turn = new THREE.Quaternion(), delta = new THREE.Vector3();
  return (x: number, y: number) => {
    delta.set(x, y, 0).applyQuaternion(local);
    const path = buildPath(route.nodes.map((node): PathNode => {
      const along = axes[node.id];
      if (!along) return node;
      const [u, v] = node.center_mm;
      return { ...node, center_mm: [u + (along.includes('x') ? delta.x : 0), v + (along.includes('y') ? delta.y : 0)] };
    }), route.topology);

    const samples = samplePathPrefix(path, path.totalLength, 0.5, Infinity);
    updateRoutedRibbon(mesh.geometry, samples, widthMm, 0, path);
    const rows = stepBeltTeeth(samples, path.totalLength, PATH_BELT_TOOTH_PHASE_MM, PATH_BELT_TOOTH_PITCH_MM, d => frameAtDistance(path, d));
    updateGT2Teeth(teeth, rows, samples, widthMm, 0, 'Moving belt exceeded tooth capacity', path);
    teeth.boundingSphere = teeth.boundingBox = null;

    for (const { node, travel, sweep } of toothedContactTravel(path, path.totalLength)) {
      const start = hubs.get(node);
      if (!start) continue;
      turn.setFromAxisAngle(axis, (travel - start.travel) * PULLEY_RADIANS_PER_MM * Math.sign(sweep));
      for (const { part, orientation, offset } of start.parts) {
        part.quaternion.copy(turn).multiply(orientation);
        if (part !== start.hub) part.position.copy(offset).applyQuaternion(turn).add(start.hub.position);
      }
    }
  };
}
