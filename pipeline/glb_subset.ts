import fs from 'node:fs';
import { must } from '../server/checked.ts';

type Json = Record<string, unknown>;
type Node = Json & { mesh?: number; children?: number[]; name?: string };
type Mesh = Json & { name?: string; primitives: (Json & { attributes: Record<string, number>; indices?: number; targets?: Record<string, number>[] })[] };
type Accessor = Json & { bufferView?: number; sparse?: Json };
type View = Json & { buffer: number; byteOffset?: number; byteLength: number };

export function readGlbParts(file: string): { gltf: Json; binary: Buffer } {
  const data = fs.readFileSync(file);
  if (data.readUInt32LE(0) !== 0x46546c67) throw new Error(`${file}: not a GLB`);
  const jsonLength = data.readUInt32LE(12);
  const gltf = JSON.parse(data.subarray(20, 20 + jsonLength).toString('utf8')) as Json;
  const binStart = 20 + jsonLength;
  const binary = binStart + 8 <= data.length ? data.subarray(binStart + 8, binStart + 8 + data.readUInt32LE(binStart)) : Buffer.alloc(0);
  return { gltf, binary };
}

const pad4 = (data: Buffer, fill: number): Buffer => { const missing = (4 - (data.length % 4)) % 4; return missing ? Buffer.concat([data, Buffer.alloc(missing, fill)]) : data; };

export function writeGlb(gltf: Json, binary: Buffer): Buffer {
  const json = pad4(Buffer.from(JSON.stringify(gltf), 'utf8'), 0x20);
  const bin = pad4(binary, 0);
  const header = Buffer.alloc(12); header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
  const jh = Buffer.alloc(8); jh.writeUInt32LE(json.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
  const bh = Buffer.alloc(8); bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jh, json, bh, bin]);
}

export function subsetGlb(file: string, keep: (meshName: string) => boolean): { glb: Buffer; meshes: [number, number]; bytes: [number, number] } {
  const { gltf, binary } = readGlbParts(file);
  const nodes = (gltf['nodes'] ?? []) as Node[], meshes = (gltf['meshes'] ?? []) as Mesh[];
  const accessors = (gltf['accessors'] ?? []) as Accessor[], views = (gltf['bufferViews'] ?? []) as View[];
  if (((gltf['buffers'] ?? []) as Json[]).length > 1) throw new Error(`${file}: more than one buffer is not handled`);
  const keptMesh = meshes.map(mesh => keep(String(mesh.name ?? '')));
  const roots = new Set(((gltf['scenes'] ?? []) as { nodes?: number[] }[]).flatMap(scene => scene.nodes ?? []));
  const keptNode = new Map<number, boolean>();
  const visit = (i: number): boolean => {
    if (keptNode.has(i)) return must(keptNode.get(i), 'keptNode.get(i)');
    const node = must(nodes[i], 'nodes[i]');
    const children = (node.children ?? []).map(visit);
    const own = node.mesh !== undefined ? must(keptMesh[node.mesh], 'keptMesh[node.mesh]') : false;
    const result = own || children.some(Boolean) || (roots.has(i) && node.mesh === undefined);
    keptNode.set(i, result);
    return result;
  };
  nodes.forEach((_, i) => visit(i));
  const nodeMap = new Map<number, number>(), meshMap = new Map<number, number>(), accessorMap = new Map<number, number>(), viewMap = new Map<number, number>();
  const outViews: View[] = [], outAccessors: Accessor[] = [], outMeshes: Mesh[] = [], outNodes: Node[] = [];
  const chunks: Buffer[] = []; let offset = 0;
  const mapView = (i: number): number => {
    if (viewMap.has(i)) return must(viewMap.get(i), 'viewMap.get(i)');
    const view = must(views[i], 'views[i]');
    const start = view.byteOffset ?? 0;
    const bytes = pad4(Buffer.from(binary.subarray(start, start + view.byteLength)), 0);
    outViews.push({ ...view, byteOffset: offset });
    chunks.push(bytes); offset += bytes.length;
    viewMap.set(i, outViews.length - 1);
    return outViews.length - 1;
  };
  const mapAccessor = (i: number): number => {
    if (accessorMap.has(i)) return must(accessorMap.get(i), 'accessorMap.get(i)');
    const accessor = { ...must(accessors[i], 'accessors[i]') };
    if (accessor.bufferView !== undefined) accessor.bufferView = mapView(accessor.bufferView);
    if (accessor.sparse) throw new Error(`${file}: sparse accessors are not handled`);
    outAccessors.push(accessor);
    accessorMap.set(i, outAccessors.length - 1);
    return outAccessors.length - 1;
  };
  meshes.forEach((mesh, i) => {
    if (!keptMesh[i]) return;
    outMeshes.push({
      ...mesh,
      primitives: mesh.primitives.map(primitive => ({
        ...primitive,
        attributes: Object.fromEntries(Object.entries(primitive.attributes).map(([name, index]) => [name, mapAccessor(index)])),
        ...(primitive.indices !== undefined ? { indices: mapAccessor(primitive.indices) } : {}),
        ...(primitive.targets ? { targets: primitive.targets.map(target => Object.fromEntries(Object.entries(target).map(([name, index]) => [name, mapAccessor(index)]))) } : {}),
      })),
    });
    meshMap.set(i, outMeshes.length - 1);
  });
  nodes.forEach((node, i) => { if (keptNode.get(i)) { nodeMap.set(i, outNodes.length); outNodes.push({ ...node }); } });
  for (const node of outNodes) {
    if (node.mesh !== undefined) { if (meshMap.has(node.mesh)) node.mesh = must(meshMap.get(node.mesh), 'meshMap.get(node.mesh)'); else delete node.mesh; }
    if (node.children) node.children = node.children.filter(child => nodeMap.has(child)).map(child => must(nodeMap.get(child), 'nodeMap.get(child)'));
  }
  const out: Json = {
    ...gltf, nodes: outNodes, meshes: outMeshes, accessors: outAccessors, bufferViews: outViews,
    scenes: ((gltf['scenes'] ?? []) as { nodes?: number[] }[]).map(scene => ({ ...scene, nodes: (scene.nodes ?? []).filter(n => nodeMap.has(n)).map(n => must(nodeMap.get(n), 'nodeMap.get(n)')) })),
    buffers: [{ ...(((gltf['buffers'] ?? []) as Json[])[0] ?? {}), byteLength: offset }],
  };
  const glb = writeGlb(out, Buffer.concat(chunks));
  return { glb, meshes: [meshes.length, outMeshes.length], bytes: [fs.statSync(file).size, glb.length] };
}
