import * as THREE from 'three';
import { GEOMETRY_FILE_KEY, GEOMETRY_NODE_KEY } from './geometry-format.ts';
import { bakeLibraryGeometry } from './meshlib.ts';

type Scene = THREE.Object3D;

function shapes(scene: Scene, visit: (geometry: THREE.BufferGeometry, key: string, name: string, file: number) => void): void {
  scene.updateMatrixWorld(true);
  const order = new Map<Scene, number>();
  scene.traverse(object => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    let node: Scene | null = mesh;
    while (node && node.userData[GEOMETRY_NODE_KEY] === undefined) node = node.parent;
    if (!node) return;
    const nth = order.get(node) ?? 0;
    order.set(node, nth + 1);
    visit(bakeLibraryGeometry(mesh, scene), String(node.userData[GEOMETRY_NODE_KEY]) + '/' + String(nth), mesh.name.replace(/--\d+$/, ''), Number(node.userData[GEOMETRY_FILE_KEY] ?? -1));
  });
}

export class GeometryFiles {
  readonly files: readonly string[]
  private readonly read: (path: string) => Promise<Scene>
  private readonly fileOf = new Map<string, Set<number>>();
  private readonly empty = new Map<string, THREE.BufferGeometry>();
  private readonly coming = new Map<string, Promise<void>>();
  private readonly here = new Set<string>();

  constructor(index: Scene, files: readonly string[], read: (path: string) => Promise<Scene>) {
    this.files = files
    this.read = read
    shapes(index, (geometry, key, name, file) => {
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      geometry.setIndex([]);
      this.empty.set(key, geometry);
      const of = this.fileOf.get(name) ?? new Set<number>();
      this.fileOf.set(name, of.add(file));
    });
  }
  missing(names: Iterable<string> = this.fileOf.keys()): string[] {
    const wanted = new Set([...names].flatMap(name => [...this.fileOf.get(name) ?? []]));
    return this.files.filter((file, i) => wanted.has(i) && !this.here.has(file));
  }
  load(file: string): Promise<void> {
    const started = this.coming.get(file);
    if (started) return started;
    const job = this.read(file).then(scene => {
      shapes(scene, (full, key) => {
        const geometry = this.empty.get(key);
        if (!geometry) throw new Error(file + ' holds a shape its index does not name. Reload the page.');
        geometry.dispose();
        geometry.setIndex(full.index);
        geometry.attributes = full.attributes;
        geometry.groups = full.groups;
      });
      this.here.add(file);
    });
    this.coming.set(file, job);
    job.catch(() => { this.coming.delete(file); });
    return job;
  }
}
