import zlib from 'node:zlib';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';
import * as THREE from 'three';
import { InputError } from '../server/errors.ts';
import { compareCodePoints, isObject } from '../server/json_value.ts';
import { at, must } from '../server/checked.ts';
import { cellSelected } from '../core/matrix-selection-domain.ts';
import { GEOMETRY_FILE_KEY, GEOMETRY_NODE_KEY } from '../core/geometry-format.ts';
import { COMPONENTS, accessorData, accessorValues, glbBytes, nodeMatrix, readGlbBytes } from './quantize_glb.ts';

type Dict = Record<string, unknown>;
const rows = (value: unknown): Dict[] => Array.isArray(value) ? value as Dict[] : [];
const numbers = (value: unknown): number[] => Array.isArray(value) ? value as number[] : [];
const MESHOPT = 'EXT_meshopt_compression';
const QUANTIZED = 'KHR_mesh_quantization';
const NOT_SPLIT = ['images', 'textures', 'skins', 'animations'];
await Promise.all([MeshoptEncoder.ready, MeshoptDecoder.ready]);

interface MatrixLike { axes?: readonly { id: string; values: readonly { code: string }[] }[]; rows?: readonly { kind?: string; occurrences?: readonly string[]; cells?: Readonly<Record<string, Readonly<Record<string, string>>>> }[] }

export function choicesOfParts(matrix: MatrixLike | null | undefined): (occurrence: string) => readonly string[] {
  const found = new Map<string, Set<string>>();
  for (const row of matrix?.rows ?? []) {
    if (row.kind === 'option') continue;
    const cells = (matrix?.axes ?? []).flatMap(({ id, values }) => {
      const open = values.map(({ code }) => code).filter(code => cellSelected(row.cells?.[id], code));
      return open.length === values.length ? [] : [id + '=' + open.join(',')];
    }).sort(compareCodePoints).join(' ');
    for (const id of row.occurrences ?? []) found.set(id, (found.get(id) ?? new Set()).add(cells));
  }
  return id => [...found.get(id) ?? ['']];
}

export function geometryGroups(parts: readonly { occurrence: string; mesh: string }[], matrix: MatrixLike | null | undefined): (mesh: string) => string {
  const choices = choicesOfParts(matrix), found = new Map<string, Set<string>>();
  for (const { occurrence, mesh } of parts) {
    const all = found.get(mesh) ?? new Set<string>();
    choices(occurrence).forEach(choice => all.add(choice));
    found.set(mesh, all);
  }
  return mesh => {
    const all = found.get(mesh);
    return !all ? 'by name' : all.has('') ? 'every build' : [...all].sort(compareCodePoints).join(' | ');
  };
}

interface Part { nodes: Dict[]; meshes: Dict[]; scenes: Dict[]; from: number[] }
function subset(document: Dict, keep: ReadonlySet<number>): Part {
  const all = rows(document.nodes), used = new Set(keep), parents = new Map(all.flatMap((node, index) => numbers(node.children).map(child => [child, index] as const)));
  for (const index of keep) for (let up = parents.get(index); up !== undefined; up = parents.get(up)) used.add(up);
  const from = [...used].sort((a, b) => a - b), to = new Map(from.map((index, i) => [index, i])), meshes: Dict[] = [];
  const children = (list: unknown): number[] => numbers(list).flatMap(index => to.get(index) ?? []);
  const nodes = from.map(index => {
    const { mesh, children: below, ...node } = at(all, index), kept = children(below);
    return { ...node, ...(kept.length ? { children: kept } : {}), ...(keep.has(index) && typeof mesh === 'number' ? { mesh: meshes.push(at(rows(document.meshes), mesh)) - 1 } : {}) };
  });
  return { nodes, meshes, scenes: [{ nodes: children(at(rows(document.scenes), Number(document.scene ?? 0)).nodes) }], from };
}

class Writer {
  readonly accessors: Dict[] = [];
  readonly views: Dict[] = [];
  private readonly parts: Buffer[] = [];
  private readonly known = new Map<string, number>();
  private size = 0;
  private unpacked = 0;
  private readonly packed: boolean;
  constructor(packed: boolean) { this.packed = packed; }
  add(accessor: Dict, bytes: Buffer, count: number, indices: boolean, key: string): number {
    const before = this.known.get(key);
    if (before !== undefined) return before;
    const width = bytes.length / count, stride = indices ? width : Math.ceil(width / 4) * 4, wide = Buffer.alloc(stride * count);
    for (let i = 0; i < count; i++) bytes.copy(wide, i * stride, i * width, (i + 1) * width);
    const data = this.packed ? Buffer.from(MeshoptEncoder.encodeGltfBuffer(wide, count, stride, indices ? 'TRIANGLES' : 'ATTRIBUTES')) : wide;
    const byteOffset = this.size, pad = (4 - data.length % 4) % 4;
    this.parts.push(data, Buffer.alloc(pad));
    this.size += data.length + pad;
    this.views.push(this.packed
      ? { buffer: 1, byteOffset: this.unpacked, byteLength: wide.length, ...(indices ? {} : { byteStride: stride }), extensions: { [MESHOPT]: { buffer: 0, byteOffset, byteLength: data.length, byteStride: stride, count, mode: indices ? 'TRIANGLES' : 'ATTRIBUTES' } } }
      : { buffer: 0, byteOffset, byteLength: wide.length, ...(indices ? {} : { byteStride: stride }) });
    this.unpacked += Math.ceil(wide.length / 4) * 4;
    const { byteOffset: _, ...rest } = accessor;
    this.known.set(key, this.accessors.length);
    return this.accessors.push({ ...rest, bufferView: this.views.length - 1, count }) - 1;
  }
  glb(document: Dict, part: Part): Buffer {
    const { scenes, nodes, meshes } = part, [extensionsUsed, extensionsRequired] = [document.extensionsUsed, document.extensionsRequired].map(names => [...new Set([...rows(names) as unknown as string[], ...(this.packed ? [MESHOPT] : [])])]), binary = Buffer.concat(this.parts);
    return glbBytes({
      asset: document.asset, ...(extensionsUsed?.length ? { extensionsUsed } : {}), ...(extensionsRequired?.length ? { extensionsRequired } : {}),
      scene: 0, scenes, nodes, meshes, materials: document.materials ?? [], accessors: this.accessors, bufferViews: this.views,
      buffers: [{ byteLength: binary.length }, ...(this.packed ? [{ byteLength: this.unpacked, extensions: { [MESHOPT]: { fallback: true } } }] : [])],
    }, binary);
  }
}

function outermost(points: Float64Array, matrices: readonly THREE.Matrix4[]): number[] {
  const kept = new Set<number>(), point = new THREE.Vector3(), box = new THREE.Box3(), centre = new THREE.Vector3();
  for (const matrix of matrices) {
    const low = [0, 0, 0], high = [0, 0, 0], least = [Infinity, Infinity, Infinity], most = [-Infinity, -Infinity, -Infinity], placed = new Float32Array(points.length);
    box.makeEmpty();
    for (let i = 0; i < points.length; i += 3) {
      point.fromArray(points, i).applyMatrix4(matrix).toArray(placed, i);
      for (let axis = 0; axis < 3; axis++) {
        const value = placed[i + axis] as number;
        if (value < (least[axis] as number)) { least[axis] = value; low[axis] = i / 3; }
        if (value > (most[axis] as number)) { most[axis] = value; high[axis] = i / 3; }
      }
      box.expandByPoint(point.fromArray(placed, i));
    }
    box.getCenter(centre);
    let far = 0, distance = -1;
    for (let i = 0; i < placed.length; i += 3) {
      const away = centre.distanceToSquared(point.fromArray(placed, i));
      if (away > distance) { distance = away; far = i / 3; }
    }
    [...low, ...high, far].forEach(index => kept.add(index));
  }
  return [...kept].sort((a, b) => a - b);
}

const scaleOf = (accessor: Dict): number => accessor.normalized !== true ? 1 : must(({ 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 } as Record<number, number>)[accessor.componentType as number], 'normalized component type');

function open(data: Buffer, label: string): { document: Dict; binary: Buffer; nodes: Dict[]; plain: boolean } {
  const [document, binary] = readGlbBytes(data, label), required = rows(document.extensionsRequired) as unknown as string[];
  const whole = ({ mode, targets, indices, attributes }: Dict): boolean => {
    const points = (attributes as Dict).POSITION, count = (accessor: unknown): number => Number(rows(document.accessors)[Number(accessor)]?.count ?? 0), corners = count(indices ?? points);
    return (mode ?? 4) === 4 && !targets && count(points) > 0 && corners > 0 && corners % 3 === 0;
  };
  const plain = rows(document.scenes).length > 0 && required.every(name => name === QUANTIZED) && !NOT_SPLIT.some(field => rows(document[field]).length) && !rows(document.accessors).some(accessor => accessor.sparse !== undefined)
    && rows(document.meshes).every(mesh => rows(mesh.primitives).every(whole));
  return { document, binary, nodes: rows(document.nodes), plain };
}
function rewrite(part: Part, nodes: readonly Dict[], write: (primitive: Dict, mesh: number) => Dict): Part {
  const source = part.from.flatMap((index, i) => part.nodes[i]?.mesh === undefined ? [] : [at(nodes, index).mesh as number]);
  return { ...part, meshes: part.meshes.map((mesh, i) => ({ ...mesh, primitives: rows(mesh.primitives).map(primitive => write(primitive, at(source, i))) })) };
}
const noted = (node: Dict, notes: Dict): Dict => ({ ...node, extras: { ...isObject(node.extras) ? node.extras : {}, ...notes } });

function pack(document: Dict, binary: Buffer, part: Part): Buffer {
  const writer = new Writer(true), copy = (index: unknown, indices: boolean): number => {
    const { bytes, rows: count } = accessorData(document, binary, index as number), accessor = at(rows(document.accessors), index as number);
    return indices && accessor.componentType === 5121 ? writer.add({ ...accessor, componentType: 5123 }, Buffer.from(Uint16Array.from(bytes).buffer), count, true, String(index))
      : writer.add(accessor, Buffer.from(bytes), count, indices, String(index));
  };
  const inOrder = (positions: number): number => {
    const count = Number(at(rows(document.accessors), positions).count);
    return writer.add({ componentType: 5125, type: 'SCALAR' }, Buffer.from(Uint32Array.from({ length: count }, (_, i) => i).buffer), count, true, 'in order ' + String(count));
  };
  const packed = rewrite(part, rows(document.nodes), primitive => {
    const attributes = primitive.attributes as Dict;
    return { ...primitive, indices: typeof primitive.indices === 'number' ? copy(primitive.indices, true) : inOrder(attributes.POSITION as number), attributes: Object.fromEntries(Object.entries(attributes).map(([name, index]) => [name, copy(index, false)])) };
  });
  return zlib.gzipSync(writer.glb(document, packed), { level: 9 });
}

export function packModel(data: Buffer, label: string): Buffer {
  const { document, binary, nodes, plain } = open(data, label);
  return !plain ? zlib.gzipSync(data, { level: 9 }) : pack(document, binary, subset(document, new Set(nodes.keys())));
}

export function splitGeometry(data: Buffer, label: string, groupOf: (mesh: string) => string, limit = Infinity): { index: Buffer; files: Buffer[] } {
  const { document, binary, nodes, plain } = open(data, label), meshes = rows(document.meshes);
  if (!plain) return { index: packModel(data, label), files: [] };
  const parents = new Map(nodes.flatMap((node, index) => numbers(node.children).map(child => [child, index] as const)));
  const placeOf = (index: number): THREE.Matrix4 => {
    const node = at(nodes, index), own = new THREE.Matrix4().set(...nodeMatrix(node).flat() as Parameters<THREE.Matrix4['set']>), up = parents.get(index);
    return up === undefined ? own : placeOf(up).multiply(own);
  };
  const groups = new Map<string, number[]>(), matrices = new Map<number, THREE.Matrix4[]>();
  nodes.forEach((node, index) => {
    if (typeof node.mesh !== 'number') return;
    const name = String(node.name ?? at(meshes, node.mesh).name ?? '').replace(/--\d+$/, ''), key = groupOf(name);
    groups.set(key, [...groups.get(key) ?? [], index]);
    matrices.set(node.mesh, [...matrices.get(node.mesh) ?? [], placeOf(index)]);
  });
  const files: Buffer[] = [], fileOf = new Map<number, number>();
  const write = (keep: readonly number[]): void => {
    const part = subset(document, new Set(keep)), half = Math.ceil(keep.length / 2);
    const bytes = pack(document, binary, { ...part, nodes: part.nodes.map((node, i) => node.mesh === undefined ? node : noted(node, { [GEOMETRY_NODE_KEY]: part.from[i] })) });
    if (bytes.length > limit && keep.length > 1) { write(keep.slice(0, half)); write(keep.slice(half)); return; }
    keep.forEach(index => fileOf.set(index, files.length));
    files.push(bytes);
  };
  [...groups].sort(([a], [b]) => compareCodePoints(a, b)).forEach(([, keep]) => { write(keep); });
  const all = subset(document, new Set(fileOf.keys())), writer = new Writer(false);
  const whole = rewrite({ ...all, nodes: all.nodes.map((node, i) => node.mesh === undefined ? node : noted(node, { [GEOMETRY_NODE_KEY]: all.from[i], [GEOMETRY_FILE_KEY]: fileOf.get(at(all.from, i)) })) }, nodes, (primitive, mesh) => {
    const attributes = primitive.attributes as Dict, at3 = attributes.POSITION as number, accessor = at(rows(document.accessors), at3), read = accessorData(document, binary, at3), scale = scaleOf(accessor), values = accessorValues(read);
    if (COMPONENTS[accessor.type as string] !== 3) throw new InputError(`${label}: a position has three numbers`);
    const kept = outermost(scale === 1 ? values : values.map(value => Math.max(value / scale, -1)), must(matrices.get(mesh), 'place of mesh'));
    const corners = Uint16Array.from({ length: Math.ceil(kept.length / 3) * 3 }, (_, i) => Math.min(i, kept.length - 1));
    const few = Object.fromEntries(Object.entries(attributes).map(([name, index]) => {
      const { bytes, rows: count } = accessorData(document, binary, index as number), full = Buffer.from(bytes), width = full.length / count;
      return [name, writer.add(at(rows(document.accessors), index as number), Buffer.concat(kept.map(row => full.subarray(row * width, (row + 1) * width))), kept.length, false, [name, index, at3, mesh].join(' '))];
    }));
    return { ...primitive, attributes: few, indices: writer.add({ componentType: 5123, type: 'SCALAR' }, Buffer.from(corners.buffer), corners.length, true, ['corners', at3, mesh].join(' ')) };
  });
  return { index: zlib.gzipSync(writer.glb(document, whole), { level: 9 }), files };
}

function unpacked(data: Buffer, label: string): { document: Dict; binary: Buffer } {
  const [document, binary] = readGlbBytes(zlib.gunzipSync(data), label), size = Number(rows(document.buffers)[1]?.byteLength ?? 0);
  if (!size) return { document, binary };
  const plain = Buffer.alloc(size);
  document.bufferViews = rows(document.bufferViews).map(({ extensions, ...view }) => {
    const { byteOffset, byteLength, byteStride, count, mode } = (extensions as Record<string, { byteOffset: number; byteLength: number; byteStride: number; count: number; mode: string }>)[MESHOPT] as { byteOffset: number; byteLength: number; byteStride: number; count: number; mode: string };
    MeshoptDecoder.decodeGltfBuffer(plain.subarray(view.byteOffset as number, (view.byteOffset as number) + count * byteStride), count, byteStride, binary.subarray(byteOffset, byteOffset + byteLength), mode);
    return view;
  });
  return { document, binary: plain };
}

export const isPacked = (data: Buffer): boolean => data[0] === 0x1f && data[1] === 0x8b;

export function joinGeometry(index: Buffer, files: readonly Buffer[], label: string): Buffer {
  const { document } = unpacked(index, label);
  if (!rows(document.nodes).some(({ extras }) => isObject(extras) && GEOMETRY_NODE_KEY in extras)) return zlib.gunzipSync(index);
  const accessors: Dict[] = [], bufferViews: Dict[] = [], binaries: Buffer[] = [], meshOf = new Map<number, Dict>(), meshes: Dict[] = [];
  let size = 0;
  for (const data of files) {
    const file = unpacked(data, label), view = bufferViews.length, first = accessors.length;
    bufferViews.push(...rows(file.document.bufferViews).map(row => ({ ...row, buffer: 0, byteOffset: Number(row.byteOffset ?? 0) + size })));
    accessors.push(...rows(file.document.accessors).map(row => ({ ...row, bufferView: Number(row.bufferView) + view })));
    for (const node of rows(file.document.nodes)) if (typeof node.mesh === 'number') {
      const mesh = at(rows(file.document.meshes), node.mesh);
      meshOf.set(Number((node.extras as Dict)[GEOMETRY_NODE_KEY]), { ...mesh, primitives: rows(mesh.primitives).map(primitive => ({ ...primitive, indices: Number(primitive.indices) + first, attributes: Object.fromEntries(Object.entries(primitive.attributes as Dict).map(([name, at3]) => [name, Number(at3) + first])) })) });
    }
    binaries.push(file.binary);
    size += file.binary.length;
  }
  const nodes = rows(document.nodes).map(({ mesh, extras, ...node }) => {
    const { [GEOMETRY_NODE_KEY]: key, [GEOMETRY_FILE_KEY]: _, ...own } = (extras ?? {}) as Dict;
    if (mesh !== undefined && !meshOf.has(Number(key))) throw new InputError(`${label}: a part of the index is in none of its files`);
    return { ...node, ...(Object.keys(own).length ? { extras: own } : {}), ...(mesh === undefined ? {} : { mesh: meshes.push(must(meshOf.get(Number(key)), 'mesh of the part')) - 1 }) };
  });
  return glbBytes({ ...document, nodes, meshes, accessors, bufferViews, buffers: [{ byteLength: size }] }, Buffer.concat(binaries));
}
