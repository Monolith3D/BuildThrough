import fs from 'node:fs';
import { at, f64At, numAt } from '../server/checked.ts';
import { fma, rint } from '../server/numeric.ts';
import type { Mat } from '../server/numeric.ts';
import { InputError, MissingKeyError } from '../server/errors.ts';
import { compareCodePoints, isFilled, storedText } from '../server/json_value.ts';
import { toFixedHalfEven } from '../server/rounding.ts';
import { JsonFloat, dumps, isNumber, numberValue, objectKeys, parseBytes, setKey, toFloat } from '../server/storage_json.ts';

type Dict = Record<string, unknown>;

export const EXTENSION = 'KHR_mesh_quantization';
const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;

export const BYTE = 5120, UNSIGNED_BYTE = 5121, SHORT = 5122, UNSIGNED_SHORT = 5123, UNSIGNED_INT = 5125, FLOAT = 5126;
const ITEM_SIZE: Record<number, number> = { [BYTE]: 1, [UNSIGNED_BYTE]: 1, [SHORT]: 2, [UNSIGNED_SHORT]: 2, [UNSIGNED_INT]: 4, [FLOAT]: 4 };
export const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
export const POSITION_RANGE = 32767;
export const NORMAL_RANGE = 127;
const DROPPED_ATTRIBUTES = ['TEXCOORD_0', 'TEXCOORD_1'] as const;

interface AccessorData { rows: number; cols: number; componentType: number; bytes: Buffer }

export function isGlb(target: string): boolean {
  try {
    const handle = fs.openSync(target, 'r');
    try {
      const head = Buffer.alloc(4);
      if (fs.readSync(handle, head, 0, 4, 0) < 4) return false;
      return head.readUInt32LE(0) === GLB_MAGIC;
    } finally {
      fs.closeSync(handle);
    }
  } catch {
    return false;
  }
}

export function readGlbBytes(data: Buffer, label: string): [Dict, Buffer] {
  if (data.length < 12) throw new InputError(`unpack_from requires a buffer of at least 12 bytes for unpacking 12 bytes at offset 0 (actual buffer size is ${data.length})`);
  const magic = data.readUInt32LE(0), length = data.readUInt32LE(8);
  if (magic !== GLB_MAGIC) throw new InputError(`${label}: not a binary glTF`);
  let document: Dict | null = null;
  let binary = Buffer.alloc(0);
  let offset = 12;
  while (offset < length) {
    if (offset + 8 > data.length) throw new InputError(`unpack_from requires a buffer of at least ${offset + 8} bytes for unpacking 8 bytes at offset ${offset} (actual buffer size is ${data.length})`);
    const chunkLength = data.readUInt32LE(offset), chunkType = data.readUInt32LE(offset + 4);
    const body = data.subarray(offset + 8, offset + 8 + chunkLength);
    if (chunkType === JSON_CHUNK) document = parseBytes(body) as Dict;
    else if (chunkType === BIN_CHUNK) binary = Buffer.from(body);
    offset += 8 + chunkLength;
  }
  if (document === null) throw new InputError(`${label}: binary glTF has no JSON chunk`);
  return [document, binary];
}

export function readGlb(target: string): [Dict, Buffer] {
  return readGlbBytes(fs.readFileSync(target), pathAsPosix(target));
}

function pad(buffer: Buffer, fill: number): Buffer {
  const extra = (4 - buffer.length % 4) % 4;
  return extra ? Buffer.concat([buffer, Buffer.alloc(extra, fill)]) : buffer;
}

export function glbBytes(document: Dict, binary: Buffer): Buffer {
  const json = pad(Buffer.from(dumps(document, { separators: [',', ':'], ensureAscii: false }), 'utf8'), 0x20);
  const blob = pad(binary, 0);
  const total = 12 + 8 + json.length + (blob.length ? 8 + blob.length : 0);
  const header = Buffer.alloc(20);
  header.writeUInt32LE(GLB_MAGIC, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  header.writeUInt32LE(json.length, 12);
  header.writeUInt32LE(JSON_CHUNK, 16);
  const parts = [header, json];
  if (blob.length) {
    const binHeader = Buffer.alloc(8);
    binHeader.writeUInt32LE(blob.length, 0);
    binHeader.writeUInt32LE(BIN_CHUNK, 4);
    parts.push(binHeader, blob);
  }
  return Buffer.concat(parts);
}

export function writeGlb(target: string, document: Dict, binary: Buffer): number {
  const data = glbBytes(document, binary);
  fs.writeFileSync(target, data);
  return data.length;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function dicts(value: unknown): Dict[] {
  return isFilled(value) ? (value as Dict[]) : [];
}

function int(value: unknown): number {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (isNumber(value)) return Math.trunc(numberValue(value));
  if (typeof value === 'string' && /^\s*[+-]?\d+\s*$/.test(value)) return Number(value);
  throw new InputError(`not an integer: ${storedText(value)}`);
}

function has(object: Dict, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function itemSize(componentType: number): number {
  const size = ITEM_SIZE[componentType];
  if (size === undefined) throw new MissingKeyError(componentType);
  return size;
}

function components(kind: string): number {
  const count = COMPONENTS[kind];
  if (count === undefined) throw new MissingKeyError(kind);
  return count;
}

export function accessorData(document: Dict, binary: Buffer, index: number): AccessorData {
  const accessor = at(document.accessors as Dict[], index);
  const cols = components(String(accessor.type));
  const componentType = int(accessor.componentType);
  const size = itemSize(componentType);
  const count = int(accessor.count);
  const itemBytes = cols * size;
  if (!has(accessor, 'bufferView')) return { rows: count, cols, componentType, bytes: Buffer.alloc(count * itemBytes) };
  const view = at(document.bufferViews as Dict[], int(accessor.bufferView));
  const start = int(has(view, 'byteOffset') ? view.byteOffset : 0) + int(has(accessor, 'byteOffset') ? accessor.byteOffset : 0);
  const stride = int(isFilled(view.byteStride) ? view.byteStride : 0) || itemBytes;
  const available = Math.min(count * stride, binary.length - start);
  if (available < 0 || start > binary.length) throw new InputError('offset must be non-negative and no greater than buffer length');
  const rows = stride ? Math.min(count, Math.floor(available / stride)) : count;
  const out = Buffer.alloc(rows * itemBytes);
  for (let row = 0; row < rows; row++) binary.copy(out, row * itemBytes, start + row * stride, start + row * stride + Math.min(itemBytes, stride));
  return { rows, cols, componentType, bytes: out };
}

export function accessorValues(data: AccessorData): Float64Array {
  const total = data.rows * data.cols;
  const out = new Float64Array(total);
  const bytes = data.bytes;
  for (let index = 0; index < total; index++) {
    switch (data.componentType) {
      case BYTE: out[index] = bytes.readInt8(index); break;
      case UNSIGNED_BYTE: out[index] = bytes.readUInt8(index); break;
      case SHORT: out[index] = bytes.readInt16LE(index * 2); break;
      case UNSIGNED_SHORT: out[index] = bytes.readUInt16LE(index * 2); break;
      case UNSIGNED_INT: out[index] = bytes.readUInt32LE(index * 4); break;
      default: out[index] = bytes.readFloatLE(index * 4);
    }
  }
  return out;
}

function encodeValues(values: Float64Array, componentType: number): Buffer {
  const size = itemSize(componentType);
  const out = Buffer.alloc(values.length * size);
  for (let index = 0; index < values.length; index++) {
    const value = f64At(values, index);
    switch (componentType) {
      case BYTE: out.writeInt8(value, index); break;
      case SHORT: out.writeInt16LE(value, index * 2); break;
      case UNSIGNED_SHORT: out.writeUInt16LE(value, index * 2); break;
      default: throw new InputError(`unsupported quantized component type ${componentType}`);
    }
  }
  return out;
}

function referencedAccessors(document: Dict): Set<number> {
  const referenced = new Set<number>();
  for (const mesh of dicts(document.meshes)) {
    for (const primitive of dicts(mesh.primitives)) {
      const attributes = isFilled(primitive.attributes) ? primitive.attributes as Dict : {};
      for (const key of objectKeys(attributes)) referenced.add(int(attributes[key]));
      if (primitive.indices !== undefined && primitive.indices !== null) referenced.add(int(primitive.indices));
      for (const target of dicts(primitive.targets)) for (const key of objectKeys(target)) referenced.add(int(target[key]));
    }
  }
  for (const skin of dicts(document.skins)) {
    if (skin.inverseBindMatrices !== undefined && skin.inverseBindMatrices !== null) referenced.add(int(skin.inverseBindMatrices));
  }
  for (const animation of dicts(document.animations)) {
    for (const sampler of dicts(animation.samplers)) {
      for (const key of ['input', 'output']) if (sampler[key] !== undefined && sampler[key] !== null) referenced.add(int(sampler[key]));
    }
  }
  return referenced;
}

function gemm4(a: Mat, b: Mat): Mat {
  return a.map(row => [0, 1, 2, 3].map(j => {
    let sum = numAt(row, 0) * numAt(at(b, 0), j);
    for (let k = 1; k < 4; k++) sum = fma(numAt(row, k), numAt(at(b, k), j), sum);
    return 0 + sum;
  }));
}

type Row4 = [number, number, number, number];

function eye(): [Row4, Row4, Row4, Row4] {
  return [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
}

function floats(value: unknown): number[] {
  return list(value).map(item => {
    if (isNumber(item)) return numberValue(item);
    if (typeof item === 'boolean') return item ? 1 : 0;
    return Number(item);
  });
}

export function nodeMatrix(node: Dict): Mat {
  if (has(node, 'matrix')) {
    const values = floats(node.matrix);
    return [0, 1, 2, 3].map(i => [0, 1, 2, 3].map(j => values[j * 4 + i] ?? NaN));
  }
  let matrix: Mat = eye();
  if (has(node, 'scale')) {
    const scale = floats(node.scale);
    const sx = scale[0] ?? NaN, sy = scale[1] ?? NaN, sz = scale[2] ?? NaN;
    matrix = gemm4([[sx, 0, 0, 0], [0, sy, 0, 0], [0, 0, sz, 0], [0, 0, 0, 1]], matrix);
  }
  if (has(node, 'rotation')) {
    const rotation = floats(node.rotation);
    const x = rotation[0] ?? NaN, y = rotation[1] ?? NaN, z = rotation[2] ?? NaN, w = rotation[3] ?? NaN;
    const full = eye();
    full[0] = [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 0];
    full[1] = [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 0];
    full[2] = [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), 0];
    matrix = gemm4(full, matrix);
  }
  if (has(node, 'translation')) {
    const translation = floats(node.translation);
    const full = eye();
    full[0][3] = translation[0] ?? NaN;
    full[1][3] = translation[1] ?? NaN;
    full[2][3] = translation[2] ?? NaN;
    matrix = gemm4(full, matrix);
  }
  return matrix;
}

function setNodeMatrix(node: Dict, matrix: Mat): void {
  for (const key of ['matrix', 'translation', 'rotation', 'scale']) delete node[key];
  const values: (number | JsonFloat)[] = [];
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) values.push(toFloat(numAt(at(matrix, i), j)));
  setKey(node, 'matrix', values);
}

function dequantization(centre: number[], scale: number): Mat {
  return [
    [scale, 0, 0, numAt(centre, 0)],
    [0, scale, 0, numAt(centre, 1)],
    [0, 0, scale, numAt(centre, 2)],
    [0, 0, 0, 1],
  ];
}

function maxOf(a: number, b: number): number {
  return b > a ? b : a;
}

interface Payload { values: Float64Array; rows: number; componentType: number; kind: string; normalized: boolean }

interface QuantizeReport extends Dict {
  meshes: number; primitives: number; positions: number; normals: number; indices: number;
  droppedAttributes: number; maxDisplacementMm: number; maxNormalDegrees: number; skippedUnplacedMeshes: unknown[];
}

function rowNorms(values: Float64Array, rows: number): Float64Array {
  const out = new Float64Array(rows);
  for (let row = 0; row < rows; row++) {
    const x = f64At(values, row * 3), y = f64At(values, row * 3 + 1), z = f64At(values, row * 3 + 2);
    out[row] = Math.sqrt((x * x + y * y) + z * z);
  }
  return out;
}

function quantizeDocument(document: Dict, binary: Buffer): [Dict, Buffer, QuantizeReport] {
  const report: QuantizeReport = {
    meshes: 0, primitives: 0, positions: 0, normals: 0,
    indices: 0, droppedAttributes: 0, maxDisplacementMm: 0,
    maxNormalDegrees: 0, skippedUnplacedMeshes: [],
  };
  if (list(document.extensionsRequired).includes(EXTENSION)) {
    report.alreadyQuantized = true;
    return [document, binary, report];
  }
  const meshes = dicts(document.meshes);
  const nodes = dicts(document.nodes);
  const nodesByMesh = new Map<number, number[]>();
  nodes.forEach((node, index) => {
    if (!has(node, 'mesh')) return;
    const mesh = int(node.mesh);
    const owners = nodesByMesh.get(mesh) ?? [];
    owners.push(index);
    nodesByMesh.set(mesh, owners);
  });
  const payloads = new Map<number, Payload>();

  meshes.forEach((mesh, meshIndex) => {
    const primitives = dicts(mesh.primitives).filter(item => isFilled(item.attributes) && has(item.attributes as Dict, 'POSITION'));
    if (!primitives.length) return;
    const owners = nodesByMesh.get(meshIndex) ?? [];
    if (!owners.length) {
      report.skippedUnplacedMeshes.push(isFilled(mesh.name) ? mesh.name : meshIndex);
      return;
    }
    const positions = primitives.map(item => {
      const data = accessorData(document, binary, int((item.attributes as Dict).POSITION));
      return { rows: data.rows, values: accessorValues(data) };
    });
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    let totalRows = 0;
    for (const { rows, values } of positions) {
      totalRows += rows;
      for (let row = 0; row < rows; row++) {
        for (let axis = 0; axis < 3; axis++) {
          const value = f64At(values, row * 3 + axis);
          if (value < numAt(low, axis) || Number.isNaN(value)) low[axis] = value;
          if (value > numAt(high, axis) || Number.isNaN(value)) high[axis] = value;
        }
      }
    }
    if (!totalRows) throw new InputError('zero-size array to reduction operation minimum which has no identity');
    const centre = [0, 1, 2].map(axis => (numAt(low, axis) + numAt(high, axis)) / 2.0);
    let extent = -Infinity;
    for (let axis = 0; axis < 3; axis++) extent = maxOf(extent, numAt(high, axis) - numAt(low, axis));
    const scale = extent > 0 ? extent / (2.0 * POSITION_RANGE) : 1.0;
    primitives.forEach((primitive, position) => {
      const source = at(positions, position);
      const attributes = primitive.attributes as Dict;
      const quantized = new Float64Array(source.values.length);
      let displacement = -Infinity;
      for (let index = 0; index < source.values.length; index++) {
        const value = f64At(source.values, index);
        const c = numAt(centre, index % 3);
        const q = Math.min(Math.max(rint((value - c) / scale), -POSITION_RANGE), POSITION_RANGE);
        quantized[index] = q;
        displacement = maxOf(displacement, Math.abs((c + q * scale) - value));
      }
      if (!source.values.length) throw new InputError('zero-size array to reduction operation maximum which has no identity');
      report.maxDisplacementMm = maxOf(report.maxDisplacementMm, displacement);
      payloads.set(int(attributes.POSITION), { values: quantized, rows: source.rows, componentType: SHORT, kind: 'VEC3', normalized: false });
      report.positions += 1;
      const normalIndex = has(attributes, 'NORMAL') ? attributes.NORMAL : null;
      if (normalIndex !== null && normalIndex !== undefined) {
        const data = accessorData(document, binary, int(normalIndex));
        const normals = accessorValues(data);
        const lengths = rowNorms(normals, data.rows);
        const unit = new Float64Array(normals.length);
        const encoded = new Float64Array(normals.length);
        const decoded = new Float64Array(normals.length);
        for (let index = 0; index < normals.length; index++) {
          const length = f64At(lengths, Math.floor(index / 3));
          const u = length > 0 ? f64At(normals, index) / length : 0;
          unit[index] = u;
          const e = Math.min(Math.max(rint(u * NORMAL_RANGE), -NORMAL_RANGE), NORMAL_RANGE);
          encoded[index] = e;
          decoded[index] = e / NORMAL_RANGE;
        }
        const decodedLengths = rowNorms(decoded, data.rows);
        for (let index = 0; index < decoded.length; index++) {
          const length = f64At(decodedLengths, Math.floor(index / 3));
          decoded[index] = length > 0 ? f64At(decoded, index) / length : 0;
        }
        let degrees = -Infinity, measurable = false;
        for (let row = 0; row < data.rows; row++) {
          if (!(f64At(lengths, row) > 0)) continue;
          measurable = true;
          const i = row * 3;
          const cosine = Math.min(Math.max((f64At(unit, i) * f64At(decoded, i) + f64At(unit, i + 1) * f64At(decoded, i + 1)) + f64At(unit, i + 2) * f64At(decoded, i + 2), -1.0), 1.0);
          degrees = maxOf(degrees, Math.acos(cosine) * (180.0 / Math.PI));
        }
        if (measurable) report.maxNormalDegrees = maxOf(report.maxNormalDegrees, degrees);
        payloads.set(int(normalIndex), { values: encoded, rows: data.rows, componentType: BYTE, kind: 'VEC3', normalized: true });
        report.normals += 1;
      }
      for (const attribute of DROPPED_ATTRIBUTES) {
        if (has(attributes, attribute)) {
          delete attributes[attribute];
          report.droppedAttributes += 1;
        }
      }
      const indexAccessor = primitive.indices;
      if (indexAccessor !== undefined && indexAccessor !== null) {
        const data = accessorData(document, binary, int(indexAccessor));
        const indices = accessorValues(data);
        let highest = 0;
        for (const value of indices) if (value > highest) highest = value;
        if (int(at(document.accessors as Dict[], int(indexAccessor)).componentType) === UNSIGNED_INT && highest < 65536) {
          payloads.set(int(indexAccessor), { values: indices, rows: data.rows, componentType: UNSIGNED_SHORT, kind: 'SCALAR', normalized: false });
          report.indices += 1;
        }
      }
      report.primitives += 1;
    });
    const dequantize = dequantization(centre, scale);
    for (const owner of owners) {
      const node = at(nodes, owner);
      setNodeMatrix(node, gemm4(nodeMatrix(node), dequantize));
    }
    report.meshes += 1;
  });

  const kept = referencedAccessors(document);
  const [rewritten, blob] = rewriteBuffers(document, binary, payloads, kept);
  setKey(rewritten, 'extensionsUsed', [...new Set([...list(rewritten.extensionsUsed).map(String), EXTENSION])].sort(compareCodePoints));
  setKey(rewritten, 'extensionsRequired', [...new Set([...list(rewritten.extensionsRequired).map(String), EXTENSION])].sort(compareCodePoints));
  return [rewritten, blob, report];
}

function primitiveRoles(document: Dict): [Set<number>, Set<number>] {
  const positions = new Set<number>(), indices = new Set<number>();
  for (const mesh of dicts(document.meshes)) {
    for (const primitive of dicts(mesh.primitives)) {
      const attributes = isFilled(primitive.attributes) ? primitive.attributes as Dict : {};
      if (has(attributes, 'POSITION')) positions.add(int(attributes.POSITION));
      if (primitive.indices !== undefined && primitive.indices !== null) indices.add(int(primitive.indices));
    }
  }
  return [positions, indices];
}

function columnExtreme(values: Float64Array, rows: number, cols: number, pick: (a: number, b: number) => boolean): (number | JsonFloat)[] {
  if (!rows) throw new InputError('zero-size array to reduction operation minimum which has no identity');
  const out: (number | JsonFloat)[] = [];
  for (let col = 0; col < cols; col++) {
    let best = f64At(values, col);
    for (let row = 1; row < rows; row++) {
      const value = f64At(values, row * cols + col);
      if (Number.isNaN(best)) break;
      if (Number.isNaN(value) || pick(value, best)) best = value;
    }
    out.push(toFloat(best));
  }
  return out;
}

function rewriteBuffers(document: Dict, binary: Buffer, payloads: Map<number, Payload>, kept: Set<number>): [Dict, Buffer] {
  const accessors = dicts(document.accessors);
  const views = dicts(document.bufferViews);
  const [positionAccessors, indexAccessors] = primitiveRoles(document);
  const viewOwners = new Set<number>();
  accessors.forEach(accessor => { if (has(accessor, 'bufferView')) viewOwners.add(int(accessor.bufferView)); });

  const chunks: Buffer[] = [];
  let length = 0;
  const newViews: Dict[] = [];
  const remappedViews = new Map<number, number>();
  const append = (payload: Buffer, stride: number | null = null, target: number | null = null): number => {
    const padding = (4 - length % 4) % 4;
    if (padding) { chunks.push(Buffer.alloc(padding)); length += padding; }
    const view: Dict = { buffer: 0, byteOffset: length, byteLength: payload.length };
    if (stride) view.byteStride = stride;
    if (target !== null) view.target = target;
    chunks.push(payload);
    length += payload.length;
    newViews.push(view);
    return newViews.length - 1;
  };

  views.forEach((view, viewIndex) => {
    if (viewOwners.has(viewIndex)) return;
    const start = int(has(view, 'byteOffset') ? view.byteOffset : 0);
    remappedViews.set(viewIndex, append(binary.subarray(start, start + int(view.byteLength))));
  });

  const newAccessors: Dict[] = [];
  const accessorRemap = new Map<number, number>();
  accessors.forEach((accessor, index) => {
    if (!kept.has(index) && !payloads.has(index)) return;
    const record: Dict = { ...accessor };
    let rows: number, componentType: number, kind: string, bytes: Buffer, numbers: () => Float64Array;
    const payload = payloads.get(index);
    if (payload) {
      setKey(record, 'componentType', payload.componentType);
      setKey(record, 'type', payload.kind);
      setKey(record, 'count', payload.rows);
      if (payload.normalized) setKey(record, 'normalized', true);
      else delete record.normalized;
      rows = payload.rows;
      componentType = payload.componentType;
      kind = payload.kind;
      bytes = encodeValues(payload.values, componentType);
      numbers = () => Float64Array.from(payload.values, value => value + 0);
    } else {
      const data = accessorData(document, binary, index);
      rows = data.rows;
      componentType = int(accessor.componentType);
      kind = String(accessor.type);
      bytes = data.bytes;
      numbers = () => accessorValues(data);
    }
    const cols = components(kind);
    const itemBytes = cols * itemSize(componentType);
    const isIndex = indexAccessors.has(index);
    let stride: number | null = null;
    let body = bytes;
    if (!isIndex && itemBytes % 4) {
      stride = itemBytes + (4 - itemBytes % 4) % 4;
      body = Buffer.alloc(rows * stride);
      for (let row = 0; row < rows; row++) bytes.copy(body, row * stride, row * itemBytes, (row + 1) * itemBytes);
    }
    delete record.byteOffset;
    setKey(record, 'bufferView', append(body, stride, isIndex ? 34963 : 34962));
    if (positionAccessors.has(index)) {
      const values = numbers();
      setKey(record, 'min', columnExtreme(values, rows, cols, (a, b) => a < b));
      setKey(record, 'max', columnExtreme(values, rows, cols, (a, b) => a > b));
    } else {
      delete record.min;
      delete record.max;
    }
    accessorRemap.set(index, newAccessors.length);
    newAccessors.push(record);
  });

  for (const mesh of dicts(document.meshes)) {
    for (const primitive of dicts(mesh.primitives)) {
      const attributes = isFilled(primitive.attributes) ? primitive.attributes as Dict : {};
      const remapped: Dict = {};
      for (const name of objectKeys(attributes)) {
        const target = accessorRemap.get(int(attributes[name]));
        if (target !== undefined) remapped[name] = target;
      }
      setKey(primitive, 'attributes', remapped);
      if (primitive.indices !== undefined && primitive.indices !== null) {
        const target = accessorRemap.get(int(primitive.indices));
        if (target === undefined) throw new MissingKeyError(int(primitive.indices));
        primitive.indices = target;
      }
    }
  }
  for (const image of dicts(document.images)) {
    if (has(image, 'bufferView')) {
      const target = remappedViews.get(int(image.bufferView));
      if (target === undefined) throw new MissingKeyError(int(image.bufferView));
      image.bufferView = target;
    }
  }
  setKey(document, 'accessors', newAccessors);
  setKey(document, 'bufferViews', newViews);
  setKey(document, 'buffers', [{ byteLength: length }]);
  return [document, Buffer.concat(chunks, length)];
}

function pathAsPosix(value: string): string {
  const text = value.replace(/\\/g, '/');
  const drive = /^[A-Za-z]:/.exec(text)?.[0] ?? '';
  const rest = text.slice(drive.length);
  const absolute = rest.startsWith('/');
  const parts = rest.split('/').filter(part => part !== '' && part !== '.');
  const joined = parts.join('/');
  return drive + (absolute ? '/' : '') + (joined || (drive || absolute ? '' : '.'));
}

export function quantizeFile(target: string, check = false): QuantizeReport {
  const [document, binary] = readGlb(target);
  const before = fs.statSync(target).size;
  const [quantized, blob, report] = quantizeDocument(document, binary);
  report.path = pathAsPosix(target);
  report.before = before;
  if (report.alreadyQuantized) {
    report.after = before;
    report.changed = false;
    return report;
  }
  if (check) {
    const json = Buffer.byteLength(dumps(quantized, { separators: [',', ':'], ensureAscii: false }), 'utf8');
    report.after = 12 + 8 + json + (4 - json % 4) % 4 + 8 + blob.length + (4 - blob.length % 4) % 4;
  } else {
    report.after = writeGlb(target, quantized, blob);
  }
  report.changed = true;
  return report;
}

export function main(argv: string[]): number {
  const check = argv.includes('--check');
  const files = argv.filter(item => item !== '--check');
  const usage = 'usage: quantize_glb.ts [-h] [--check] glb [glb ...]';
  if (argv.includes('-h') || argv.includes('--help')) {
    process.stdout.write(usage + '\n');
    return 0;
  }
  const unknown = files.filter(item => item.startsWith('-') && item !== '-');
  if (unknown.length) {
    process.stderr.write(`${usage}\nquantize_glb.ts: error: unknown arguments: ${unknown.join(' ')}\n`);
    return 2;
  }
  if (!files.length) {
    process.stderr.write(`${usage}\nquantize_glb.ts: error: missing required arguments: glb\n`);
    return 2;
  }
  let unquantized = 0;
  for (const name of files) {
    const report = quantizeFile(name, check);
    const before = report.before as number, after = report.after as number;
    if (report.alreadyQuantized) {
      process.stdout.write(`${String(report.path)}: already quantized (${before} bytes)\n`);
      continue;
    }
    const saved = before - after;
    process.stdout.write(
      `${String(report.path)}: ${before} -> ${after} bytes `
      + `(-${saved}, ${toFixedHalfEven(100 * saved / before, 1)}%) `
      + `${check ? 'would write' : 'written'}; `
      + `meshes ${report.meshes}, positions ${report.positions}, `
      + `normals ${report.normals}, indices ${report.indices}, `
      + `dropped attributes ${report.droppedAttributes}; `
      + `max vertex displacement ${toFixedHalfEven(report.maxDisplacementMm, 6)} mm, `
      + `max normal error ${toFixedHalfEven(report.maxNormalDegrees, 3)} deg\n`,
    );
    if (report.skippedUnplacedMeshes.length) {
      process.stderr.write('  meshes no node draws (left unquantized): ' + report.skippedUnplacedMeshes.map(storedText).join(', ') + '\n');
    }
    unquantized += 1;
  }
  if (check && unquantized) {
    process.stderr.write(`${unquantized} GLB(s) are not stored quantized - run pipeline/quantize_glb.ts on them\n`);
    return 1;
  }
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
