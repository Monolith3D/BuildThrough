import * as THREE from 'three';
import { onceDrawable } from './arrivals.js';

export const CLEAR_OPACITY_FLOOR = 0.22;
const clearTint = new THREE.Color(0x96bec8), edgeTint = new THREE.Color(0xe2f1f5);
const edgesByGeometry = new WeakMap<THREE.BufferGeometry, THREE.EdgesGeometry>();
const overlays = new WeakMap<THREE.Mesh, THREE.LineSegments<THREE.EdgesGeometry, THREE.LineBasicMaterial>>();
const originalSides = new WeakMap<THREE.Material, THREE.Side>();

function edgeGeometry(source: THREE.BufferGeometry): THREE.EdgesGeometry {
  const cached = edgesByGeometry.get(source);
  if (cached) return cached;
  const geometry = new THREE.EdgesGeometry(source, 30);
  edgesByGeometry.set(source, geometry);
  const dispose = () => {
    geometry.dispose();
    edgesByGeometry.delete(source);
    source.removeEventListener('dispose', dispose);
  };
  source.addEventListener('dispose', dispose);
  return geometry;
}

export function refreshTransparentEdges(mesh: THREE.Mesh): void {
  onceDrawable([mesh], () => {
    const edges = overlays.get(mesh);
    if (edges) edges.geometry = edgeGeometry(mesh.geometry);
  });
}

export function readableTransparentMaterial(material: THREE.MeshStandardMaterial): void {
  if (material.opacity >= 0.999) {
    const side = originalSides.get(material);
    if (side !== undefined) {
      material.side = side;
      originalSides.delete(material);
    }
    return;
  }
  if (!originalSides.has(material)) originalSides.set(material, material.side);
  material.opacity = Math.max(CLEAR_OPACITY_FLOOR, material.opacity);
  material.color.lerp(clearTint, 0.35);
  material.side = THREE.DoubleSide;
  material.transparent = true;
  material.depthWrite = false;
}

export function syncTransparentEdges(mesh: THREE.Mesh): void {
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  const transparent = materials.some(m => Number(m.userData.baseOpacity ?? m.opacity) < 0.999);
  let edges = overlays.get(mesh);
  if (!transparent) {
    if (edges) {
      mesh.remove(edges);
      edges.material.dispose();
      overlays.delete(mesh);
    }
    return;
  }
  if (!edges) {
    edges = new THREE.LineSegments(new THREE.EdgesGeometry(), new THREE.LineBasicMaterial({ color: edgeTint, transparent: true, opacity: 0.6, depthWrite: false, toneMapped: false }));
    edges.name = 'transparent-feature-edges';
    edges.raycast = () => {};
    mesh.add(edges);
    overlays.set(mesh, edges);
  }
  refreshTransparentEdges(mesh);
}

export function fadeTransparentEdges(mesh: THREE.Mesh, alpha: number): void {
  const edges = overlays.get(mesh);
  if (edges) edges.material.opacity = 0.6 * alpha;
}
