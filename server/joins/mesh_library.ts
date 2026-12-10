import fs from 'node:fs';
import { readGlb } from '../glb.ts';
import { manifestParts } from '../../core/manifest.ts';
import { manifestObjects, objectMesh } from '../studio_geometry_meshes.ts';
import type { Project } from './project.ts';
import { sourceFile } from '../project_files.ts';

type V = [number, number, number];
export interface Mesh { tris: Float64Array; min: V; max: V }
export type GeometryMeshes = (geomId: string) => Mesh | null;

const byFile = new Map<string, { stamp: number; geometry: WeakRef<GeometryMeshes> }>();

function meshOf(vertices: Float64Array, faces: Int32Array): Mesh {
  const tris = new Float64Array(faces.length * 3);
  const min: V = [Infinity, Infinity, Infinity], max: V = [-Infinity, -Infinity, -Infinity];
  faces.forEach((vi, k) => {
    for (const a of [0, 1, 2] as const) {
      const v = vertices[vi * 3 + a] ?? 0;
      tris[k * 3 + a] = v;
      min[a] = Math.min(min[a], v);
      max[a] = Math.max(max[a], v);
    }
  });
  return { tris, min, max };
}

export function geometryMeshes(project: Pick<Project, 'root'>, manifestFile: string, glbFile: string): GeometryMeshes | null {
  const manifestPath = sourceFile(project.root, manifestFile), glbPath = sourceFile(project.root, glbFile);
  if (!fs.existsSync(manifestPath) || !fs.existsSync(glbPath)) return null;
  const stamp = fs.statSync(glbPath).mtimeMs + fs.statSync(manifestPath).mtimeMs;
  const known = byFile.get(glbPath), reused = known?.geometry.deref();
  if (known?.stamp === stamp && reused) return reused;
  const manifestBytes = fs.readFileSync(manifestPath), glbBytes = fs.readFileSync(glbPath);
  const manifest: unknown = JSON.parse(manifestBytes.toString('utf8'));
  const scene = readGlb(new Uint8Array(glbBytes));
  const objects = manifestObjects(manifest), meshes = new Map<string, Mesh | null>();
  const meshFor = (comp: string): Mesh | null => {
    if (meshes.has(comp)) return meshes.get(comp) ?? null;
    const object = objects.get(comp);
    let mesh: Mesh | null = null;
    if (object) {
      try { const [vertices, faces] = objectMesh(scene, object); mesh = meshOf(vertices, faces); } catch { mesh = null; }
    }
    meshes.set(comp, mesh);
    return mesh;
  };
  const compOfGeometry = new Map<string, string>();
  for (const part of manifestParts(manifest)) {
    const comp = String(part['comp'] ?? part['name'] ?? ''), geomId = String(part['geomId'] ?? '');
    if (geomId && !compOfGeometry.has(geomId)) compOfGeometry.set(geomId, comp);
  }
  const geometry: GeometryMeshes = geomId => { const comp = compOfGeometry.get(geomId); return comp === undefined ? null : meshFor(comp); };
  byFile.set(glbPath, { stamp, geometry: new WeakRef(geometry) });
  return geometry;
}
