import * as THREE from 'three';

export class PartMesh extends THREE.Mesh { declare shown: boolean; }
Object.defineProperty(PartMesh.prototype, 'visible', {
  get(this: PartMesh) { return this.shown; },
  set(this: PartMesh, shown: boolean) {
    if (this.shown === shown) return;
    this.shown = shown;
    if (this.parent instanceof ModelGroup) this.parent.partsChanged();
  },
});

export class ModelGroup extends THREE.Group {
  private near: THREE.Object3D[] | null = null;
  private all: THREE.Object3D[] | null = null;
  partsChanged(): void { this.near = null; }
  override add(...objects: THREE.Object3D[]): this {
    this.partsChanged();
    return super.add(...objects);
  }
  override remove(...objects: THREE.Object3D[]): this {
    this.partsChanged();
    return super.remove(...objects);
  }
  guests(part: unknown, material: THREE.Material): THREE.Mesh[] {
    return this.nearby().filter((child): child is THREE.Mesh => child instanceof THREE.Mesh && !(child instanceof PartMesh) && child.userData.partKey === part && child.material === material);
  }
  private nearby(): THREE.Object3D[] {
    return this.near ??= (this.all ?? this.children).filter(child => child.visible || !(child instanceof PartMesh));
  }
  narrow(): void {
    this.all ??= this.children;
    this.children = this.nearby().filter(child => child.visible);
    narrowCells(this);
  }
  widen(): void {
    widenCells(this);
    if (this.all) this.children = this.all;
    this.all = null;
  }
  override updateMatrixWorld(force?: boolean): void {
    this.narrow();
    try { super.updateMatrixWorld(force); } finally { this.widen(); }
  }
}
export const narrowCells = ({ children }: THREE.Object3D): void => { for (const child of children) if (child instanceof ModelGroup) child.narrow(); };
export const widenCells = ({ children }: THREE.Object3D): void => { for (const child of children) if (child instanceof ModelGroup) child.widen(); };

const shared = new WeakSet<THREE.Material>(), owned = new WeakMap<THREE.Mesh, { from: THREE.Material; own: THREE.Material }>();
export function shareFinish<M extends THREE.Material>(material: M): M {
  shared.add(material);
  return material;
}
export const isSharedFinish = (material: THREE.Material): boolean => shared.has(material);

function wear(mesh: THREE.Mesh, was: THREE.Material, now: THREE.Material): void {
  if (mesh.material !== was) return;
  if (mesh.parent instanceof ModelGroup) for (const guest of mesh.parent.guests(mesh.userData.partKey, was)) guest.material = now;
  mesh.material = now;
}
export function takeOwnFinish(mesh: THREE.Mesh): void {
  const from = mesh.material;
  if (Array.isArray(from) || !shared.has(from)) return;
  let kept = owned.get(mesh);
  if (kept?.from !== from) {
    kept?.own.dispose();
    owned.set(mesh, kept = { from, own: from.clone() });
  }
  wear(mesh, from, kept.own);
}
export function returnToSharedFinish(mesh: THREE.Mesh): void {
  const kept = owned.get(mesh);
  if (kept && !kept.own.userData.hlTint && kept.own.opacity === kept.from.opacity) wear(mesh, kept.own, kept.from);
}
export function forgetOwnFinish(mesh: THREE.Mesh): void {
  const kept = owned.get(mesh);
  if (!kept) return;
  wear(mesh, kept.own, kept.from);
  owned.delete(mesh);
  kept.own.dispose();
}
