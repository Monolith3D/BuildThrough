import fs from 'node:fs';
import { readGlb } from '../glb.ts';
import { componentObjects } from '../../pipeline/project_manifest.ts';
import { manifestParts } from '../json_value.ts';
import { objectMesh } from '../studio_geometry_meshes.ts';
import type { Guide } from '../../core/guide.ts';
import type { CameraRig } from '../frames/camera_path.ts';
import type { Project } from './project.ts';
import { sourceFile } from '../project_files.ts';
import { into } from './util.ts';

type V = [number, number, number];
export interface Mesh { tris: Float64Array; min: V; max: V }
export type GeometryMeshes = (geomId: string) => Mesh | null;
const byFile = new Map<string, { stamp: number; geometry: WeakRef<GeometryMeshes> }>();

function meshOf(vertices: Float64Array, faces: Int32Array): Mesh {
  const tris = new Float64Array(faces.length * 3);
  const min: V = [Infinity, Infinity, Infinity];
  const max: V = [-Infinity, -Infinity, -Infinity];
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
  const manifestPath = sourceFile(project.root, manifestFile);
  const glbPath = sourceFile(project.root, glbFile);
  if (!fs.existsSync(manifestPath) || !fs.existsSync(glbPath)) return null;
  const stamp = fs.statSync(glbPath).mtimeMs + fs.statSync(manifestPath).mtimeMs;
  const known = byFile.get(glbPath);
  const reused = known?.geometry.deref();
  if (known?.stamp === stamp && reused) return reused;
  const manifest: unknown = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const scene = readGlb(new Uint8Array(fs.readFileSync(glbPath)));
  const objects = componentObjects(manifest);
  const meshes = new Map<string, Mesh | null>();
  const compOfGeometry = new Map<string, string>();
  const meshFor = (comp: string): Mesh | null => into(meshes, comp, () => {
    const object = objects.get(comp);
    if (!object) return null;
    try {
      const [v, f] = objectMesh(scene, object);
      return meshOf(v, f);
    } catch { return null; }
  });
  for (const part of manifestParts(manifest)) {
    const comp = String(part['comp'] ?? part['name'] ?? '');
    const geomId = String(part['geomId'] ?? '');
    if (geomId && !compOfGeometry.has(geomId)) compOfGeometry.set(geomId, comp);
  }
  const geometry: GeometryMeshes = geomId => {
    const comp = compOfGeometry.get(geomId);
    return comp === undefined ? null : meshFor(comp);
  };
  byFile.set(glbPath, { stamp, geometry: new WeakRef(geometry) });
  return geometry;
}

export interface PlaybackRig {
  rig: CameraRig;
  library: GeometryMeshes | null;
  rigCode: (code: string) => string | null;
  rigCodes: (codes: readonly string[]) => string[];
  close: () => void
}

export async function openPlaybackRig(project: Pick<Project, 'dataset' | 'root'>, guide: Guide, opts: { requireLib?: boolean; requireLibrary?: boolean } = {}): Promise<PlaybackRig | null> {
  const { matrixFileOf, registryRow, BUILDER_ROOT } = await import('./project.ts');
  const row = registryRow(project.dataset, project.root);
  if (!row.manifest || ((opts.requireLib || opts.requireLibrary) && !row.lib)) return null;
  const { configCode, parseConfigCode } = await import('../../core/build-lanes.js');
  const matrix = JSON.parse(fs.readFileSync(matrixFileOf(row, project.root), 'utf8')) as Parameters<typeof configCode>[0];
  const rigCode = (code: string): string | null => {
    const parsed = parseConfigCode(matrix, code);
    return parsed ? configCode(matrix, parsed) : null;
  };
  const rigCodes = (codes: readonly string[]): string[] => [...new Set(codes.map(rigCode).filter((c): c is string => !!c))];
  const library = row.lib ? geometryMeshes(project, row.manifest, row.lib) : null;
  if (opts.requireLibrary && !library) return null;
  const pathTool = await import('../frames/camera_path.ts');
  const rig = await pathTool.cameraRig(BUILDER_ROOT, project.root, project.dataset, guide);
  return { rig, library, rigCode, rigCodes, close: () => { rig.close(); } };
}
