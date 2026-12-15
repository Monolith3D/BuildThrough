import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BufferAttribute, InterleavedBufferAttribute, Material } from 'three';
import type { SectionProfile } from '../core/frame-geometry.js';
import { parseMemberSpecs } from '../core/generated-member-specs.ts';
import { f32At, numAt } from '../server/checked.ts';
import { datasetRow } from '../server/dataset_documents.ts';
import { encodeGlb as packGlb, pad4 } from '../server/glb.ts';
import { folderName, projectFile, sourceFile, takeProjectsOption } from '../server/project_files.ts';

interface RegistryRow { lib?: string; derivedDir?: string }
interface CacheMesh {
  name: string;
  positions: Float32Array;
  normals: Float32Array | null;
  indices: Uint32Array;
  material: string
}

const BUILDER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MEMBER_CACHE_NAME = folderName('generatedMembers');

export function stubBuilderLocation(): void {
  if (!('location' in globalThis)) Object.assign(globalThis, { location: { search: '', pathname: '/builder.html' } });
}

function registryRow(project: string): Required<RegistryRow> {
  const row = datasetRow(BUILDER_ROOT, project) as RegistryRow | null;
  if (!row?.lib || !row.derivedDir) throw new Error(`generated_members_cache: ${project} is not a registered project with a library`);
  return row as Required<RegistryRow>;
}

export const memberCachePath = (project: string): string => projectFile(BUILDER_ROOT, project, registryRow(project), 'generatedMembers');

export function encodeGlb(meshes: CacheMesh[], extras: Record<string, unknown>): Uint8Array {
  const chunks: Buffer[] = [];
  const views: { buffer: number; byteOffset: number; byteLength: number; target: number }[] = [];
  const accessors: Record<string, unknown>[] = [];
  const materials: { name: string }[] = [];
  const materialIndex = new Map<string, number>();
  const gltfMeshes: Record<string, unknown>[] = [], nodes: { name: string; mesh: number }[] = [];
  let offset = 0;
  const push = (array: Float32Array | Uint32Array, target: number): number => {
    const raw = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
    const padded = pad4(raw, 0);
    views.push({ buffer: 0, byteOffset: offset, byteLength: raw.byteLength, target });
    chunks.push(padded);
    offset += padded.byteLength;
    return views.length - 1;
  };
  for (const mesh of meshes) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < mesh.positions.length; i += 3) for (let axis = 0; axis < 3; axis++) {
      const value = f32At(mesh.positions, i + axis);
      if (value < numAt(min, axis)) min[axis] = value;
      if (value > numAt(max, axis)) max[axis] = value;
    }
    const count = mesh.positions.length / 3;
    accessors.push({ bufferView: push(mesh.positions, 34962), componentType: 5126, count, type: 'VEC3', min, max });
    const attributes: { POSITION: number; NORMAL?: number } = { POSITION: accessors.length - 1 };
    if (mesh.normals) {
      accessors.push({ bufferView: push(mesh.normals, 34962), componentType: 5126, count, type: 'VEC3' });
      attributes.NORMAL = accessors.length - 1;
    }
    accessors.push({ bufferView: push(mesh.indices, 34963), componentType: 5125, count: mesh.indices.length, type: 'SCALAR' });
    if (!materialIndex.has(mesh.material)) {
      materialIndex.set(mesh.material, materials.length);
      materials.push({ name: mesh.material });
    }
    gltfMeshes.push({ name: mesh.name, primitives: [{ attributes, indices: accessors.length - 1, material: materialIndex.get(mesh.material) }] });
    nodes.push({ name: mesh.name, mesh: gltfMeshes.length - 1 });
  }
  return packGlb({
    asset: { version: '2.0', generator: 'Monolith Studio scripts/generated_members_cache.mjs', extras },
    scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes, meshes: gltfMeshes, materials, accessors, bufferViews: views, buffers: [{ byteLength: offset }],
  }, Buffer.concat(chunks));
}

export async function memberCacheBytes(project: string): Promise<{ bytes: Uint8Array; members: string[]; meshes: number }> {
  stubBuilderLocation();
  const row = registryRow(project);
  const [{ GLTFLoader }, { buildMeshLib }, { memberProfileIds, memberLibraryKey, overlayGeneratedMembers }, { profileFilePath }] = await Promise.all([
    import('three/addons/loaders/GLTFLoader.js'), import('../core/meshlib.js'), import('../core/generated-members.js'), import('../core/frame-geometry.js'),
  ]);
  const specsFile = projectFile(BUILDER_ROOT, project, row, 'members');
  const specs = fs.existsSync(specsFile) ? parseMemberSpecs(JSON.parse(fs.readFileSync(specsFile, 'utf8'))) : [];
  if (!specs.length) throw new Error(`generated_members_cache: ${project} has no generated members`);
  const raw = fs.readFileSync(sourceFile(BUILDER_ROOT, row.lib));
  const library = buildMeshLib((await new GLTFLoader().parseAsync(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength), '')).scene);
  const sections = Object.fromEntries(memberProfileIds(specs).map(id => [id, JSON.parse(fs.readFileSync(sourceFile(BUILDER_ROOT, profileFilePath(id)), 'utf8')) as SectionProfile]));
  const report = overlayGeneratedMembers(library, specs, sections);
  if (report.missing.length || report.fastenersMissing.length) throw new Error(`generated_members_cache: not every member draws whole: ${[...report.missing, ...report.fastenersMissing].join(', ')}`);
  const meshes: CacheMesh[] = [];
  for (const spec of specs) {
    const key = memberLibraryKey(spec);
    (library.get(key) ?? []).forEach((entry, index) => {
      const geometry = entry.geom;
      const position = geometry.getAttribute('position');
      const order = geometry.getIndex();
      const normal = geometry.getAttribute('normal') as BufferAttribute | InterleavedBufferAttribute | undefined;
      const count = position.count;
      const positions = new Float32Array(count * 3);
      const normals = normal ? new Float32Array(count * 3) : null;
      for (let i = 0; i < count; i++) {
        positions[i * 3] = position.getX(i);
        positions[i * 3 + 1] = position.getY(i);
        positions[i * 3 + 2] = position.getZ(i);
        if (normal && normals) {
          normals[i * 3] = normal.getX(i);
          normals[i * 3 + 1] = normal.getY(i);
          normals[i * 3 + 2] = normal.getZ(i);
        }
      }
      const indices = order ? Uint32Array.from({ length: order.count }, (_, i) => order.getX(i)) : Uint32Array.from({ length: count }, (_, i) => i);
      meshes.push({ name: `${key}--${index}`, positions, normals, indices, material: String((entry.mat as Material | null | undefined)?.name ?? '') });
    });
  }
  const members = specs.map(spec => spec.comp);
  return {
    bytes: encodeGlb(meshes, { format: 'monolith-generated-members-v1', project, members, note: 'Derived: node scripts/generated_members_cache.mjs. Component-local millimetres, one node per library entry.' }),
    members, meshes: meshes.length,
  };
}

async function main(argv: string[]): Promise<number> {
  const args = takeProjectsOption(argv);
  const at = args.indexOf('--project');
  const project = at >= 0 ? args[at + 1] : undefined;
  if (!project) throw new Error('generated_members_cache: pass --project <dataset>');
  const target = memberCachePath(project);
  const { bytes, members, meshes } = await memberCacheBytes(project);
  const current = fs.existsSync(target) ? fs.readFileSync(target) : null;
  const same = !!current && Buffer.compare(current, Buffer.from(bytes)) === 0;
  const where = path.relative(BUILDER_ROOT, target).replace(/\\/g, '/');
  if (args.includes('--check')) {
    console.log(same ? `generated member cache current: ${where}` : `generated member cache STALE: ${where} (run node scripts/generated_members_cache.ts)`);
    return same ? 0 : 1;
  }
  if (!same) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
  }
  console.log(`${same ? 'unchanged ' : 'wrote '}${where}: ${members.length} members, ${meshes} meshes, ${bytes.byteLength} bytes`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
