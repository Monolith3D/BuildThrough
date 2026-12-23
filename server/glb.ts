import { at, got, must } from './checked.ts';
import { mul } from './joins/vec.ts';
import { identity4 } from './numeric.ts';
import type { Mat } from './numeric.ts';
import { isNumber, numberValue } from './storage_json.ts';

type Dict = Record<string, unknown>;

export interface GlbGeometry {
  name: string;
  vertices: Float64Array;
  faces: Int32Array | Float64Array;
}

export interface GlbNode {
  name: string;
  matrix: number[][];
  geometry: string | null;
}

export interface GlbScene {
  geometry: Map<string, GlbGeometry>;
  nodes: GlbNode[];
}

export interface GlbChunks {
  version: number;
  length: number;
  json: Uint8Array;
  buffers: Uint8Array[];
}

export interface ReadGlbChunksOptions {
  label?: string;
  requireVersion?: number;
  useDeclaredLength?: boolean;
  errorType?: new (message: string) => Error;
}

export const GLB_MAGIC = 0x46546c67;
export const GLB_JSON_CHUNK = 0x4e4f534a;
export const GLB_BIN_CHUNK = 0x004e4942;

export const GLTF_COMPONENTS: Record<number, [number, (view: DataView, offset: number) => number]> = {
  5120: [1, (view, offset) => view.getInt8(offset)],
  5121: [1, (view, offset) => view.getUint8(offset)],
  5122: [2, (view, offset) => view.getInt16(offset, true)],
  5123: [2, (view, offset) => view.getUint16(offset, true)],
  5125: [4, (view, offset) => view.getUint32(offset, true)],
  5126: [4, (view, offset) => view.getFloat32(offset, true)],
};
export const GLTF_WIDTHS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

function list(value: unknown): Dict[] {
  return Array.isArray(value) ? value as Dict[] : [];
}

function orNaN(value: number | undefined): number {
  return value === undefined ? NaN : value;
}

function floats(value: unknown): number[] {
  return Array.isArray(value) ? value.map(item => isNumber(item) ? numberValue(item) : typeof item === 'boolean' ? (item ? 1 : 0) : Number(item)) : [];
}

export function pad4(data: Buffer, fill = 0): Buffer {
  const missing = (4 - (data.length % 4)) % 4;
  return missing ? Buffer.concat([data, Buffer.alloc(missing, fill)]) : data;
}

export function readGlbChunks(data: Uint8Array, options: ReadGlbChunksOptions = {}): GlbChunks {
  const Fail = options.errorType ?? Error;
  const prefix = options.label ? `${options.label}: ` : '';
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.byteLength < 12) {
    throw new Fail(options.useDeclaredLength
      ? `unpack_from requires a buffer of at least 12 bytes for unpacking 12 bytes at offset 0 (actual buffer size is ${data.byteLength})`
      : `${prefix}not a binary glTF file`);
  }
  const magic = view.getUint32(0, true);
  const version = view.getUint32(4, true);
  const totalLength = view.getUint32(8, true);
  if (magic !== GLB_MAGIC || (!options.useDeclaredLength && data.byteLength < 20)) {
    throw new Fail(options.requireVersion !== undefined ? `${prefix}expected a GLB v${options.requireVersion} file` : `${prefix}not a binary glTF file`);
  }
  if (options.requireVersion !== undefined && version !== options.requireVersion) {
    throw new Fail(`${prefix}expected a GLB v${options.requireVersion} file`);
  }
  let offset = 12;
  let json: Uint8Array | null = null;
  const buffers: Uint8Array[] = [];
  const limit = options.useDeclaredLength ? totalLength : data.byteLength;
  while (options.useDeclaredLength ? offset < limit : offset + 8 <= limit) {
    if (offset + 8 > data.byteLength) {
      throw new Fail(`unpack_from requires a buffer of at least ${offset + 8} bytes for unpacking 8 bytes at offset ${offset} (actual buffer size is ${data.byteLength})`);
    }
    const chunkLength = view.getUint32(offset, true);
    const kind = view.getUint32(offset + 4, true);
    const chunk = data.subarray(offset + 8, offset + 8 + chunkLength);
    if (kind === GLB_JSON_CHUNK) json = chunk;
    else if (kind === GLB_BIN_CHUNK) buffers.push(chunk);
    offset += 8 + chunkLength;
  }
  if (json === null) throw new Fail(`${prefix}binary glTF has no JSON chunk`);
  return { version, length: totalLength, json, buffers };
}

export function encodeGlb(json: Buffer | string | Dict, binary: Buffer, options: { omitEmptyBin?: boolean } = {}): Buffer {
  const jsonBytes = Buffer.isBuffer(json) ? json : Buffer.from(typeof json === 'string' ? json : JSON.stringify(json), 'utf8');
  const paddedJson = pad4(jsonBytes, 0x20);
  const paddedBin = pad4(binary, 0);
  const withBin = paddedBin.length > 0 || !options.omitEmptyBin;
  const total = 12 + 8 + paddedJson.length + (withBin ? 8 + paddedBin.length : 0);
  const header = Buffer.alloc(20);
  header.writeUInt32LE(GLB_MAGIC, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  header.writeUInt32LE(paddedJson.length, 12);
  header.writeUInt32LE(GLB_JSON_CHUNK, 16);
  if (!withBin) return Buffer.concat([header, paddedJson]);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(paddedBin.length, 0);
  binHeader.writeUInt32LE(GLB_BIN_CHUNK, 4);
  return Buffer.concat([header, paddedJson, binHeader, paddedBin]);
}

export function uniqueName(start: string, taken: { has(name: string): boolean; readonly size: number }, counts: Map<string, number>): string {
  if (start.length > 0 && !taken.has(start)) return start;
  let increment = counts.get(start) ?? 0;
  let formatter = (value: number): string => `geometry_${value}`;
  if (start.length > 0) {
    formatter = (value: number): string => `${start}_${value}`;
    const cut = start.lastIndexOf('_');
    if (cut >= 0 && increment === 0 && /^\s*[+-]?\d+\s*$/.test(start.slice(cut + 1))) {
      increment = Number.parseInt(start.slice(cut + 1), 10);
      const head = start.slice(0, cut);
      formatter = (value: number): string => `${head}_${value}`;
    }
  }
  for (let index = increment + 1; index < 2 + increment + taken.size; index += 1) {
    const name = formatter(index);
    if (!taken.has(name)) {
      counts.set(start, index);
      return name;
    }
  }
  throw new Error('Unable to establish unique name!');
}

export function decodeGlbValues(bytes: Uint8Array, count: number, width: number, componentType: number, byteOffset = 0, byteStride?: number): Float64Array {
  const [size, read] = must(GLTF_COMPONENTS[componentType], 'accessor component type');
  const stride = byteStride ?? size * width;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const values = new Float64Array(count * width);
  for (let item = 0; item < count; item += 1) {
    for (let component = 0; component < width; component += 1) {
      values[item * width + component] = read(view, byteOffset + item * stride + component * size);
    }
  }
  return values;
}

export function readGlbAccessor(header: Dict, buffers: Uint8Array[], index: number): { values: Float64Array; width: number; count: number; componentType: number } {
  const accessor = at(list(header.accessors), index);
  const count = accessor.count as number;
  const width = orNaN(GLTF_WIDTHS[accessor.type as string]);
  const componentType = accessor.componentType as number;
  if (accessor.bufferView === undefined) {
    must(GLTF_COMPONENTS[componentType], 'accessor component type');
    return { values: new Float64Array(count * width), width, count, componentType };
  }
  const bufferView = at(list(header.bufferViews), accessor.bufferView as number);
  const buffer = at(buffers, bufferView.buffer as number);
  const viewStart = (bufferView.byteOffset as number | undefined) ?? 0;
  const viewSlice = buffer.subarray(viewStart, viewStart + (bufferView.byteLength as number));
  const start = (accessor.byteOffset as number | undefined) ?? 0;
  const stride = bufferView.byteStride as number | undefined;
  return { values: decodeGlbValues(viewSlice, count, width, componentType, start, stride), width, count, componentType };
}

export function gltfNodeMatrix(node: Dict): Mat {
  if (Object.hasOwn(node, 'matrix') && Array.isArray(node.matrix)) {
    const values = floats(node.matrix);
    return [0, 1, 2, 3].map(row => [0, 1, 2, 3].map(column => orNaN(values[column * 4 + row])));
  }
  let matrix = identity4();
  if (Object.hasOwn(node, 'translation') && Array.isArray(node.translation)) {
    const translation = floats(node.translation);
    matrix = mul(matrix, [[1, 0, 0, orNaN(translation[0])], [0, 1, 0, orNaN(translation[1])], [0, 0, 1, orNaN(translation[2])], [0, 0, 0, 1]]);
  }
  if (Object.hasOwn(node, 'rotation') && Array.isArray(node.rotation)) {
    const rotation = floats(node.rotation);
    const x = orNaN(rotation[0]);
    const y = orNaN(rotation[1]);
    const z = orNaN(rotation[2]);
    const w = orNaN(rotation[3]);
    const n = x * x + y * y + z * z + w * w;
    const s = n > 0 ? 2 / n : 0;
    matrix = mul(matrix, [
      [1 - s * (y * y + z * z), s * (x * y - z * w), s * (x * z + y * w), 0],
      [s * (x * y + z * w), 1 - s * (x * x + z * z), s * (y * z - x * w), 0],
      [s * (x * z - y * w), s * (y * z + x * w), 1 - s * (x * x + y * y), 0],
      [0, 0, 0, 1],
    ]);
  }
  if (Object.hasOwn(node, 'scale') && Array.isArray(node.scale)) {
    const scale = floats(node.scale);
    matrix = mul(matrix, [[orNaN(scale[0]), 0, 0, 0], [0, orNaN(scale[1]), 0, 0], [0, 0, orNaN(scale[2]), 0], [0, 0, 0, 1]]);
  }
  return matrix;
}

export function readGlb(data: Uint8Array): GlbScene {
  const { json, buffers } = readGlbChunks(data);
  const header = JSON.parse(new TextDecoder().decode(json)) as Dict;

  const geometry = new Map<string, GlbGeometry>();
  const meshPrimitives = new Map<number, string[]>();
  const meshCounts = new Map<string, number>();
  list(header.meshes).forEach((mesh, meshIndex) => {
    for (const primitive of list(mesh.primitives)) {
      const name = uniqueName(typeof mesh.name === 'string' ? mesh.name : 'GLTF', geometry, meshCounts);
      const mode = (primitive.mode as number | undefined) ?? 4;
      if (mode !== 4) throw new Error(`glTF primitive mode ${mode} is not supported by the geometry catalog`);
      const attributes = primitive.attributes as Dict;
      const positions = readGlbAccessor(header, buffers, attributes.POSITION as number);
      let faces: Float64Array;
      if (primitive.indices !== undefined) faces = readGlbAccessor(header, buffers, primitive.indices as number).values;
      else faces = Float64Array.from({ length: positions.values.length / 3 }, (_value, index) => index);
      geometry.set(name, { name, vertices: positions.values, faces });
      const names = meshPrimitives.get(meshIndex) ?? [];
      names.push(name);
      meshPrimitives.set(meshIndex, names);
    }
  });

  const nodes = list(header.nodes);
  const nameIndex = new Map<string, number>();
  const nodeCounts = new Map<string, number>();
  nodes.forEach((node, index) => {
    nameIndex.set(uniqueName(typeof node.name === 'string' ? node.name : String(index), nameIndex, nodeCounts), index);
  });
  const names = new Map<number | 'world', string>();
  for (const [name, index] of nameIndex) names.set(index, name);
  names.set('world', 'world');

  const order: string[] = [];
  const seen = new Set<string>();
  const parent = new Map<string, string>();
  const edgeMatrix = new Map<string, number[][]>();
  const geometryOf = new Map<string, string | null>();
  const touch = (name: string): void => {
    if (!seen.has(name)) {
      seen.add(name);
      order.push(name);
      geometryOf.set(name, null);
    }
  };
  const queue: [number | 'world', number][] = [];
  const scenes = list(header.scenes);
  const sceneIndex = (header.scene as number | undefined) ?? 0;
  if (scenes.length) for (const root of (scenes[sceneIndex]?.nodes as number[] | undefined) ?? []) queue.push(['world', root]);
  const consumed = new Set<string>();
  for (let edge = queue.pop(); edge !== undefined; edge = queue.pop()) {
    const [from, to] = edge;
    const key = `${from}>${to}`;
    if (consumed.has(key)) continue;
    consumed.add(key);
    const child = at(nodes, to);
    if (Array.isArray(child.children)) for (const index of child.children as number[]) queue.push([to, index]);
    if (child.camera !== undefined) continue;
    const fromName = got(names, from);
    const toName = got(names, to);
    const primitives = child.mesh !== undefined ? meshPrimitives.get(child.mesh as number) ?? [] : [];
    if (primitives.length > 1) throw new Error('glTF meshes with several primitives are not supported by the geometry catalog');
    touch(fromName);
    touch(toName);
    if (fromName !== toName) parent.set(toName, fromName);
    edgeMatrix.set(toName, gltfNodeMatrix(child));
    if (primitives.length === 1) geometryOf.set(toName, at(primitives, 0));
  }
  const world = (name: string): number[][] => {
    const chain: string[] = [];
    let current: string | undefined = name;
    const guard = new Set<string>();
    while (current !== undefined && current !== 'world' && !guard.has(current)) {
      guard.add(current);
      chain.unshift(current);
      current = parent.get(current);
    }
    return chain.reduce((matrix, item) => mul(matrix, got(edgeMatrix, item)), identity4());
  };
  return { geometry, nodes: order.map(name => ({ name, matrix: world(name), geometry: geometryOf.get(name) ?? null })) };
}
