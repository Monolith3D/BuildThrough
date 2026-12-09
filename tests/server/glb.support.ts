// A minimal binary glTF writer for server tests: one node and one mesh per
// object, float positions and uint32 indices.
import { numAt } from '../../server/checked.ts';

type Dict = Record<string, unknown>;
type Vec = number[];

export interface Mesh { vertices: Vec[]; faces: number[][] }

/** trimesh.creation.box(extents): the 8 corners and 12 triangles around the origin. */
export function box(extents: [number, number, number]): Mesh {
  const [x, y, z] = [extents[0] / 2, extents[1] / 2, extents[2] / 2];
  const vertices: Vec[] = [[-x, -y, -z], [-x, -y, z], [-x, y, -z], [-x, y, z], [x, -y, -z], [x, -y, z], [x, y, -z], [x, y, z]];
  const faces = [[1, 3, 0], [4, 1, 0], [0, 3, 2], [2, 4, 0], [1, 7, 3], [5, 1, 4], [5, 7, 1], [3, 7, 2], [6, 4, 2], [2, 7, 6], [6, 5, 4], [7, 5, 6]];
  return { vertices, faces };
}

/** A minimal binary glTF: one node and one mesh per object, float positions, uint32 indices. */
export function writeGlb(objects: [string, Mesh][]): Buffer {
  const chunks: Buffer[] = [];
  const accessors: Dict[] = [], bufferViews: Dict[] = [], meshes: Dict[] = [], nodes: Dict[] = [];
  let offset = 0;
  for (const [name, mesh] of objects) {
    const positions = Buffer.from(Float32Array.from(mesh.vertices.flat()).buffer);
    const indices = Buffer.from(Uint32Array.from(mesh.faces.flat()).buffer);
    for (const [data, target] of [[positions, 34962], [indices, 34963]] as const) {
      bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: data.length, target });
      chunks.push(data);
      offset += data.length;
    }
    const low = [0, 1, 2].map(axis => Math.min(...mesh.vertices.map(vertex => Math.fround(numAt(vertex, axis)))));
    const high = [0, 1, 2].map(axis => Math.max(...mesh.vertices.map(vertex => Math.fround(numAt(vertex, axis)))));
    accessors.push({ bufferView: bufferViews.length - 2, componentType: 5126, count: mesh.vertices.length, type: 'VEC3', min: low, max: high });
    accessors.push({ bufferView: bufferViews.length - 1, componentType: 5125, count: mesh.faces.length * 3, type: 'SCALAR' });
    meshes.push({ name, primitives: [{ attributes: { POSITION: accessors.length - 2 }, indices: accessors.length - 1, mode: 4 }] });
    nodes.push({ name, mesh: meshes.length - 1 });
  }
  const binary = Buffer.concat(chunks);
  const json = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: nodes.map((_node, index) => index) }], nodes, meshes, accessors, bufferViews, buffers: [{ byteLength: binary.length }] }));
  const pad = (data: Buffer, fill: number): Buffer => Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4, fill)]);
  const jsonChunk = pad(json, 0x20), binChunk = pad(binary, 0);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binChunk.length, 8);
  const chunkHeader = (length: number, kind: number): Buffer => {
    const data = Buffer.alloc(8);
    data.writeUInt32LE(length, 0);
    data.writeUInt32LE(kind, 4);
    return data;
  };
  return Buffer.concat([header, chunkHeader(jsonChunk.length, 0x4e4f534a), jsonChunk, chunkHeader(binChunk.length, 0x004e4942), binChunk]);
}

/** A binary glTF with explicit nodes: several nodes may place one mesh, each with its own column-major matrix. */
export function writeGlbScene(meshes: [string, Mesh][], placements: { name: string; mesh: string; matrix?: number[] }[]): Buffer {
  const glb = writeGlb(meshes);
  const jsonLength = glb.readUInt32LE(12);
  const document = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8')) as Dict & { nodes: Dict[]; meshes: Dict[]; scenes: Dict[] };
  const meshIndex = new Map(document.meshes.map((mesh, index) => [String(mesh.name), index]));
  document.nodes = placements.map(item => ({ name: item.name, mesh: meshIndex.get(item.mesh), ...(item.matrix ? { matrix: item.matrix } : {}) }));
  document.scenes = [{ nodes: document.nodes.map((_node, index) => index) }];
  const binary = glb.subarray(20 + jsonLength + 8);
  const json = Buffer.from(JSON.stringify(document));
  const pad = (data: Buffer, fill: number): Buffer => Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4, fill)]);
  const jsonChunk = pad(json, 0x20);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binary.length, 8);
  const chunkHeader = (length: number, kind: number): Buffer => {
    const data = Buffer.alloc(8);
    data.writeUInt32LE(length, 0);
    data.writeUInt32LE(kind, 4);
    return data;
  };
  return Buffer.concat([header, chunkHeader(jsonChunk.length, 0x4e4f534a), jsonChunk, chunkHeader(binary.length, 0x004e4942), binary]);
}
