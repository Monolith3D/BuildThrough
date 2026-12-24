// A small real GLB for tests that package or split a model: one named mesh per part.
import { encodeGlb } from '../server/glb.ts';

export function smallModel(names: readonly string[]): Buffer {
  const blocks: Buffer[] = [], views: object[] = [], accessors: object[] = [];
  let offset = 0;
  const add = (data: Buffer, accessor: object, view: object): number => {
    const padded = Buffer.concat([data, Buffer.alloc((4 - data.length % 4) % 4)]);
    views.push({ buffer: 0, byteOffset: offset, byteLength: data.length, ...view });
    blocks.push(padded);
    offset += padded.length;
    return accessors.push({ ...accessor, bufferView: views.length - 1 }) - 1;
  };
  const meshes = names.map((name, seed) => {
    const count = 60, points = Buffer.alloc(count * 8), normals = Buffer.alloc(count * 4), corners = Buffer.alloc(count * 2), low = [32767, 32767, 32767], high = [-32767, -32767, -32767];
    for (let i = 0; i < count; i++) {
      for (let axis = 0; axis < 3; axis++) {
        const value = Math.round(30000 * Math.sin((i + 1) * (axis + 2) + seed));
        points.writeInt16LE(value, i * 8 + axis * 2);
        low[axis] = Math.min(low[axis] as number, value);
        high[axis] = Math.max(high[axis] as number, value);
      }
      normals.writeInt8(127, i * 4 + i % 3);
      corners.writeUInt16LE((i * 7) % count, i * 2);
    }
    return { name, primitives: [{ mode: 4, material: seed % 2, indices: add(corners, { componentType: 5123, count, type: 'SCALAR' }, {}),
      attributes: { POSITION: add(points, { componentType: 5122, count, type: 'VEC3', min: low, max: high }, { byteStride: 8 }), NORMAL: add(normals, { componentType: 5120, normalized: true, count, type: 'VEC3' }, { byteStride: 4 }) } }] };
  });
  return encodeGlb({
    asset: { version: '2.0' }, extensionsUsed: ['KHR_mesh_quantization'], extensionsRequired: ['KHR_mesh_quantization'], scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name: 'world', children: names.map((_, i) => i + 1) }, ...names.map((name, mesh) => ({ name, mesh, matrix: [0.003, 0, 0, 0, 0, 0.002, 0.001, 0, 0, -0.001, 0.002, 0, mesh * 10, 1.5, -3, 1] }))],
    meshes, materials: [{ name: 'Steel', pbrMetallicRoughness: { metallicFactor: 0.9, roughnessFactor: 0.3 } }, { name: 'Plastic', pbrMetallicRoughness: { metallicFactor: 0 } }], accessors, bufferViews: views, buffers: [{ byteLength: offset }],
  }, Buffer.concat(blocks));
}
