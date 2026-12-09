import { at, got, must, numAt } from './checked.ts';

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

const COMPONENT: Record<number, [number, (view: DataView, offset: number) => number]> = {
  5120: [1, (view, offset) => view.getInt8(offset)],
  5121: [1, (view, offset) => view.getUint8(offset)],
  5122: [2, (view, offset) => view.getInt16(offset, true)],
  5123: [2, (view, offset) => view.getUint16(offset, true)],
  5125: [4, (view, offset) => view.getUint32(offset, true)],
  5126: [4, (view, offset) => view.getFloat32(offset, true)],
};
const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

function list(value: unknown): Dict[] {
  return Array.isArray(value) ? value as Dict[] : [];
}

function orNaN(value: number | undefined): number {
  return value === undefined ? NaN : value;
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

function readAccessor(header: Dict, buffers: Uint8Array[], index: number): { values: Float64Array; width: number } {
  const accessor = at(list(header.accessors), index);
  const count = accessor.count as number;
  const width = orNaN(WIDTH[accessor.type as string]);
  const [size, read] = must(COMPONENT[accessor.componentType as number], 'accessor component type');
  const values = new Float64Array(count * width);
  if (accessor.bufferView === undefined) return { values, width };
  const bufferView = at(list(header.bufferViews), accessor.bufferView as number);
  const buffer = at(buffers, bufferView.buffer as number);
  const viewStart = (bufferView.byteOffset as number | undefined) ?? 0;
  const view = new DataView(buffer.buffer, buffer.byteOffset + viewStart, bufferView.byteLength as number);
  const start = (accessor.byteOffset as number | undefined) ?? 0;
  const stride = (bufferView.byteStride as number | undefined) ?? size * width;
  for (let item = 0; item < count; item += 1) {
    for (let component = 0; component < width; component += 1) values[item * width + component] = read(view, start + item * stride + component * size);
  }
  return { values, width };
}

function columnMajor(values: readonly number[]): number[][] {
  return [0, 1, 2, 3].map(row => [0, 1, 2, 3].map(column => orNaN(values[column * 4 + row])));
}

function multiply(a: number[][], b: number[][]): number[][] {
  return a.map(row => [0, 1, 2, 3].map(column => row.reduce((sum, value, k) => sum + value * numAt(at(b, k), column), 0)));
}

function trsMatrix(node: Dict): number[][] {
  let matrix = Array.isArray(node.matrix) ? columnMajor(node.matrix as number[]) : [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  if (Array.isArray(node.translation)) {
    const translation = node.translation as number[];
    const x = orNaN(translation[0]), y = orNaN(translation[1]), z = orNaN(translation[2]);
    matrix = multiply(matrix, [[1, 0, 0, x], [0, 1, 0, y], [0, 0, 1, z], [0, 0, 0, 1]]);
  }
  if (Array.isArray(node.rotation)) {
    const rotation = node.rotation as number[];
    const x = orNaN(rotation[0]), y = orNaN(rotation[1]), z = orNaN(rotation[2]), w = orNaN(rotation[3]);
    const n = x * x + y * y + z * z + w * w;
    const s = n > 0 ? 2 / n : 0;
    matrix = multiply(matrix, [
      [1 - s * (y * y + z * z), s * (x * y - z * w), s * (x * z + y * w), 0],
      [s * (x * y + z * w), 1 - s * (x * x + z * z), s * (y * z - x * w), 0],
      [s * (x * z - y * w), s * (y * z + x * w), 1 - s * (x * x + y * y), 0],
      [0, 0, 0, 1],
    ]);
  }
  if (Array.isArray(node.scale)) {
    const scale = node.scale as number[];
    const x = orNaN(scale[0]), y = orNaN(scale[1]), z = orNaN(scale[2]);
    matrix = multiply(matrix, [[x, 0, 0, 0], [0, y, 0, 0], [0, 0, z, 0], [0, 0, 0, 1]]);
  }
  return matrix;
}

export function readGlb(data: Uint8Array): GlbScene {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) throw new Error('not a binary glTF file');
  let offset = 12;
  let header: Dict | null = null;
  const buffers: Uint8Array[] = [];
  while (offset + 8 <= data.byteLength) {
    const length = view.getUint32(offset, true);
    const kind = view.getUint32(offset + 4, true);
    const chunk = data.subarray(offset + 8, offset + 8 + length);
    if (kind === 0x4e4f534a) header = JSON.parse(new TextDecoder().decode(chunk)) as Dict;
    else if (kind === 0x004e4942) buffers.push(chunk);
    offset += 8 + length;
  }
  if (header === null) throw new Error('binary glTF has no JSON chunk');

  const geometry = new Map<string, GlbGeometry>();
  const meshPrimitives = new Map<number, string[]>();
  const meshCounts = new Map<string, number>();
  list(header.meshes).forEach((mesh, meshIndex) => {
    for (const primitive of list(mesh.primitives)) {
      const name = uniqueName(typeof mesh.name === 'string' ? mesh.name : 'GLTF', geometry, meshCounts);
      const mode = (primitive.mode as number | undefined) ?? 4;
      if (mode !== 4) throw new Error(`glTF primitive mode ${mode} is not supported by the geometry catalog`);
      const attributes = primitive.attributes as Dict;
      const positions = readAccessor(header, buffers, attributes.POSITION as number);
      let faces: Float64Array;
      if (primitive.indices !== undefined) faces = readAccessor(header, buffers, primitive.indices as number).values;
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
    edgeMatrix.set(toName, trsMatrix(child));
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
    return chain.reduce((matrix, item) => multiply(matrix, got(edgeMatrix, item)), [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]);
  };
  return { geometry, nodes: order.map(name => ({ name, matrix: world(name), geometry: geometryOf.get(name) ?? null })) };
}
