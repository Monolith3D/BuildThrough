// Runtime-checked narrowing of three objects for tests. Nothing here is used at runtime.
//
// A mesh's `material` is one material or an array of them, and a registry mesh
// may be an InstancedMesh. A test knows which one it built. These helpers say
// so and fail the test with a clear message when it is wrong.
import * as THREE from 'three';

/** The mesh's single material. */
export function oneMaterial(material: THREE.Material | THREE.Material[]): THREE.Material {
  if (Array.isArray(material)) throw new Error('expected one material, got ' + material.length);
  return material;
}

/** The mesh's material array (a multi-material mesh). */
export function materialList(material: THREE.Material | THREE.Material[]): THREE.Material[] {
  if (!Array.isArray(material)) throw new Error('expected a material array, got one material');
  return material;
}

/** The mesh's single material as a standard (PBR) material. */
export function standardMaterial(material: THREE.Material | THREE.Material[]): THREE.MeshStandardMaterial {
  const one = oneMaterial(material);
  if (!(one instanceof THREE.MeshStandardMaterial)) throw new Error('expected a MeshStandardMaterial, got ' + one.type);
  return one;
}

/** An instanced mesh. */
export function instanced(object: THREE.Object3D | null | undefined): THREE.InstancedMesh {
  if (!isInstanced(object)) throw new Error('expected an InstancedMesh');
  return object;
}

/** A mesh. */
export function mesh(object: THREE.Object3D | null | undefined): THREE.Mesh {
  if (!isMesh(object)) throw new Error('expected a Mesh');
  return object;
}

// instanceof narrows to the class with `any` type arguments. These predicates
// narrow to the default ones instead.
function isInstanced(object: THREE.Object3D | null | undefined): object is THREE.InstancedMesh {
  return object instanceof THREE.InstancedMesh;
}
function isMesh(object: THREE.Object3D | null | undefined): object is THREE.Mesh {
  return object instanceof THREE.Mesh;
}
