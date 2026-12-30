import fs from 'node:fs';
import { at, f64At, numAt } from '../server/checked.ts';
import { pathAsPosix } from '../server/files.ts';
import { GLB_MAGIC, GLTF_COMPONENTS, GLTF_WIDTHS, decodeGlbValues, encodeGlb, gltfNodeMatrix, readGlbChunks } from '../server/glb.ts';
import { mul } from '../server/joins/vec.ts';
import { rint, type Mat } from '../server/numeric.ts';
import { InputError, MissingKeyError } from '../server/errors.ts';
import { compareCodePoints, isFilled, storedText } from '../server/json_value.ts';
import { toFixedHalfEven } from '../server/rounding.ts';
import { JsonFloat, dumps, isNumber, numberValue, objectKeys, parseBytes, setKey, toFloat } from '../server/storage_json.ts';

type Dict = Record<string, unknown>;
export const EXTENSION = 'KHR_mesh_quantization';
export const BYTE = 5120;
export const UNSIGNED_BYTE = 5121;
export const SHORT = 5122;
export const UNSIGNED_SHORT = 5123;
export const UNSIGNED_INT = 5125;
export const FLOAT = 5126;
export const COMPONENTS = GLTF_WIDTHS;
export { gltfNodeMatrix as nodeMatrix } from '../server/glb.ts';

const POSITION_RANGE = 32767;
const NORMAL_RANGE = 127;
const DROPPED_ATTRIBUTES = ['TEXCOORD_0', 'TEXCOORD_1'] as const;
interface AccessorData {
  rows: number;
  cols: number;
  componentType: number;
  bytes: Buffer
}
interface Payload {
  values: Float64Array;
  rows: number;
  componentType: number;
  kind: string;
  normalized: boolean
}
interface QuantizeReport extends Dict {
  meshes: number;
  primitives: number;
  positions: number;
  normals: number;
  indices: number;
  droppedAttributes: number;
  maxDisplacementMm: number;
  maxNormalDegrees: number;
  skippedUnplacedMeshes: unknown[];
}

export function isGlb(target: string): boolean {
  try {
    const handle = fs.openSync(target, 'r'), head = Buffer.alloc(4);
    try {
      return fs.readSync(handle, head, 0, 4, 0) === 4 && head.readUInt32LE(0) === GLB_MAGIC;
    } finally {
      fs.closeSync(handle);
    }
  } catch { return false; }
}

export function readGlbBytes(data: Buffer, label: string): [Dict, Buffer] {
  const chunks = readGlbChunks(data, { label, useDeclaredLength: true, errorType: InputError });
  const lastBin = chunks.buffers.at(-1) ?? null;
  return [parseBytes(chunks.json) as Dict, lastBin ? Buffer.from(lastBin) : Buffer.alloc(0)];
}

export const readGlb = (target: string): [Dict, Buffer] => readGlbBytes(fs.readFileSync(target), pathAsPosix(target));
export const glbBytes = (document: Dict, binary: Buffer): Buffer => encodeGlb(dumps(document, { separators: [',', ':'], ensureAscii: false }), binary, { omitEmptyBin: true });
export const writeGlb = (target: string, document: Dict, binary: Buffer): number => {
  const data = glbBytes(document, binary);
  fs.writeFileSync(target, data);
  return data.length;
};

const list = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const dicts = (v: unknown): Dict[] => isFilled(v) ? (v as Dict[]) : [];
const isPresent = (v: unknown): boolean => v !== undefined && v !== null;
const clamp = (v: number, limit: number): number => Math.min(Math.max(v, -limit), limit);
const padTo4 = (len: number): number => (4 - len % 4) % 4;
const maxOf = (a: number, b: number): number => (b > a ? b : a);

function int(v: unknown): number {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (isNumber(v)) return Math.trunc(numberValue(v));
  if (typeof v === 'string' && /^\s*[+-]?\d+\s*$/.test(v)) return Number(v);
  throw new InputError(`not an integer: ${storedText(v)}`);
}
const itemSize = (ct: number): number => {
  const s = GLTF_COMPONENTS[ct];
  if (s === undefined) throw new MissingKeyError(ct);
  return s[0];
};
const components = (kind: string): number => {
  const c = COMPONENTS[kind];
  if (c === undefined) throw new MissingKeyError(kind);
  return c;
};
const remap = (map: Map<number, number>, key: number): number => {
  const t = map.get(key);
  if (t === undefined) throw new MissingKeyError(key);
  return t;
};

export function accessorData(document: Dict, binary: Buffer, index: number): AccessorData {
  const accessor = at(document.accessors as Dict[], index);
  const cols = components(String(accessor.type));
  const componentType = int(accessor.componentType);
  const count = int(accessor.count);
  const itemBytes = cols * itemSize(componentType);
  if (!Object.hasOwn(accessor, 'bufferView')) return { rows: count, cols, componentType, bytes: Buffer.alloc(count * itemBytes) };
  const view = at(document.bufferViews as Dict[], int(accessor.bufferView));
  const start = int(Object.hasOwn(view, 'byteOffset') ? view.byteOffset : 0) + int(Object.hasOwn(accessor, 'byteOffset') ? accessor.byteOffset : 0);
  const stride = int(isFilled(view.byteStride) ? view.byteStride : 0) || itemBytes;
  const available = Math.min(count * stride, binary.length - start);
  if (available < 0 || start > binary.length) throw new InputError('offset must be non-negative and no greater than buffer length');
  const rows = stride ? Math.min(count, Math.floor(available / stride)) : count;
  const out = Buffer.alloc(rows * itemBytes);
  for (let row = 0; row < rows; row++) binary.copy(out, row * itemBytes, start + row * stride, start + row * stride + Math.min(itemBytes, stride));
  return { rows, cols, componentType, bytes: out };
}
export const accessorValues = (data: AccessorData): Float64Array => decodeGlbValues(data.bytes, data.rows, data.cols, data.componentType);

function encodeValues(values: Float64Array, componentType: number): Buffer {
  const out = Buffer.alloc(values.length * itemSize(componentType));
  for (let i = 0; i < values.length; i++) {
    const v = f64At(values, i);
    if (componentType === BYTE) out.writeInt8(v, i);
    else if (componentType === SHORT) out.writeInt16LE(v, i * 2);
    else if (componentType === UNSIGNED_SHORT) out.writeUInt16LE(v, i * 2);
    else throw new InputError(`unsupported quantized component type ${componentType}`);
  }
  return out;
}

function accessorUsage(document: Dict): { kept: Set<number>; positions: Set<number>; indices: Set<number> } {
  const kept = new Set<number>();
  const positions = new Set<number>();
  const indices = new Set<number>();
  for (const mesh of dicts(document.meshes)) for (const prim of dicts(mesh.primitives)) {
    const attrs = isFilled(prim.attributes) ? prim.attributes as Dict : {};
    for (const k of objectKeys(attrs)) kept.add(int(attrs[k]));
    if (Object.hasOwn(attrs, 'POSITION')) positions.add(int(attrs.POSITION));
    if (isPresent(prim.indices)) {
      const idx = int(prim.indices);
      kept.add(idx);
      indices.add(idx);
    }
    for (const target of dicts(prim.targets)) for (const k of objectKeys(target)) kept.add(int(target[k]));
  }
  for (const skin of dicts(document.skins)) if (isPresent(skin.inverseBindMatrices)) kept.add(int(skin.inverseBindMatrices));
  for (const anim of dicts(document.animations)) for (const s of dicts(anim.samplers)) for (const k of ['input', 'output']) if (isPresent(s[k])) kept.add(int(s[k]));
  return { kept, positions, indices };
}

function setNodeMatrix(node: Dict, matrix: Mat): void {
  for (const k of ['matrix', 'translation', 'rotation', 'scale']) delete node[k];
  const values: (number | JsonFloat)[] = [];
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) values.push(toFloat(numAt(at(matrix, i), j)));
  setKey(node, 'matrix', values);
}

export function pointsBounds(...groups: Float64Array[]): [number[], number[]] {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (const values of groups) for (let i = 0; i < values.length; i++) {
    const v = f64At(values, i), a = i % 3;
    low[a] = Math.min(numAt(low, a), v);
    high[a] = Math.max(numAt(high, a), v);
  }
  return [low, high];
}

export function positionGrid(groups: Float64Array[]) {
  if (!groups.some(g => g.length)) throw new InputError('zero-size array to reduction operation minimum which has no identity');
  const [low, high] = pointsBounds(...groups);
  const centre = low.map((v, a) => (v + numAt(high, a)) / 2);
  const extent = Math.max(...low.map((v, a) => numAt(high, a) - v));
  const scale = extent > 0 ? extent / (2 * POSITION_RANGE) : 1;
  const dequantize: Mat = [[scale, 0, 0, numAt(centre, 0)], [0, scale, 0, numAt(centre, 1)], [0, 0, scale, numAt(centre, 2)], [0, 0, 0, 1]];
  return { centre, scale, dequantize, encode: (v: number, i: number) => clamp(rint((v - numAt(centre, i % 3)) / scale), POSITION_RANGE) + 0 };
}

export function meshOwners(document: Dict): Map<number, Dict[]> {
  const owners = new Map<number, Dict[]>();
  for (const node of dicts(document.nodes)) if (Object.hasOwn(node, 'mesh')) {
    const id = int(node.mesh), group = owners.get(id);
    if (group) group.push(node); else owners.set(id, [node]);
  }
  return owners;
}

function quantizeDocument(document: Dict, binary: Buffer): [Dict, Buffer, QuantizeReport] {
  const report: QuantizeReport = { meshes: 0, primitives: 0, positions: 0, normals: 0, indices: 0, droppedAttributes: 0, maxDisplacementMm: 0, maxNormalDegrees: 0, skippedUnplacedMeshes: [] };
  if (list(document.extensionsRequired).includes(EXTENSION)) {
    report.alreadyQuantized = true;
    return [document, binary, report];
  }
  const meshes = dicts(document.meshes);
  const nodesByMesh = meshOwners(document), payloads = new Map<number, Payload>();
  meshes.forEach((mesh, meshIndex) => {
    const primitives = dicts(mesh.primitives).filter(i => isFilled(i.attributes) && Object.hasOwn(i.attributes as Dict, 'POSITION'));
    if (!primitives.length) return;
    const owners = nodesByMesh.get(meshIndex) ?? [];
    if (!owners.length) {
      report.skippedUnplacedMeshes.push(isFilled(mesh.name) ? mesh.name : meshIndex);
      return;
    }
    const positions = primitives.map(i => accessorValues(accessorData(document, binary, int((i.attributes as Dict).POSITION))));
    const { centre, scale, dequantize, encode } = positionGrid(positions);
    primitives.forEach((primitive, pos) => {
      const source = at(positions, pos), attrs = primitive.attributes as Dict;
      if (!source.length) throw new InputError('zero-size array to reduction operation maximum which has no identity');
      const quantized = source.map(encode);
      for (const [i, v] of source.entries()) {
        const error = numAt(centre, i % 3) + f64At(quantized, i) * scale - v;
        report.maxDisplacementMm = maxOf(report.maxDisplacementMm, Math.abs(error));
      }
      payloads.set(int(attrs.POSITION), { values: quantized, rows: source.length / 3, componentType: SHORT, kind: 'VEC3', normalized: false });
      report.positions++;
      const normalIndex = Object.hasOwn(attrs, 'NORMAL') ? attrs.NORMAL : null;
      if (isPresent(normalIndex)) {
        const data = accessorData(document, binary, int(normalIndex));
        const normals = accessorValues(data);
        const encoded = new Float64Array(normals.length);
        let degrees = -Infinity, measurable = false;
        for (let r = 0; r < data.rows; r++) {
          const i = r * 3;
          const nx = f64At(normals, i);
          const ny = f64At(normals, i + 1);
          const nz = f64At(normals, i + 2);
          const len = Math.sqrt((nx * nx + ny * ny) + nz * nz);
          const ux = len > 0 ? nx / len : 0;
          const uy = len > 0 ? ny / len : 0;
          const uz = len > 0 ? nz / len : 0;
          const ex = clamp(rint(ux * NORMAL_RANGE), NORMAL_RANGE);
          const ey = clamp(rint(uy * NORMAL_RANGE), NORMAL_RANGE);
          const ez = clamp(rint(uz * NORMAL_RANGE), NORMAL_RANGE);
          encoded[i] = ex;
          encoded[i + 1] = ey;
          encoded[i + 2] = ez;
          if (!(len > 0)) continue;
          measurable = true;
          const dx = ex / NORMAL_RANGE;
          const dy = ey / NORMAL_RANGE;
          const dz = ez / NORMAL_RANGE;
          const dlen = Math.sqrt((dx * dx + dy * dy) + dz * dz);
          degrees = maxOf(degrees, Math.acos(clamp(dlen > 0 ? ((ux * (dx / dlen) + uy * (dy / dlen)) + uz * (dz / dlen)) : 0, 1)) * (180 / Math.PI));
        }
        if (measurable) report.maxNormalDegrees = maxOf(report.maxNormalDegrees, degrees);
        payloads.set(int(normalIndex), { values: encoded, rows: data.rows, componentType: BYTE, kind: 'VEC3', normalized: true });
        report.normals++;
      }
      for (const attr of DROPPED_ATTRIBUTES) if (Object.hasOwn(attrs, attr)) {
        delete attrs[attr];
        report.droppedAttributes++;
      }
      if (isPresent(primitive.indices)) {
        const indexId = int(primitive.indices);
        const data = accessorData(document, binary, indexId);
        const indices = accessorValues(data);
        let highest = 0;
        for (const v of indices) if (v > highest) highest = v;
        if (int(at(document.accessors as Dict[], indexId).componentType) === UNSIGNED_INT && highest < 65536) {
          payloads.set(indexId, { values: indices, rows: data.rows, componentType: UNSIGNED_SHORT, kind: 'SCALAR', normalized: false });
          report.indices++;
        }
      }
      report.primitives++;
    });
    for (const owner of owners) setNodeMatrix(owner, mul(gltfNodeMatrix(owner), dequantize));
    report.meshes++;
  });
  const [rewritten, blob] = rewriteBuffers(document, binary, payloads, accessorUsage(document));
  for (const field of ['extensionsUsed', 'extensionsRequired']) setKey(rewritten, field, [...new Set([...list(rewritten[field]).map(String), EXTENSION])].sort(compareCodePoints));
  return [rewritten, blob, report];
}

function columnExtreme(values: Float64Array, rows: number, cols: number, pick: (a: number, b: number) => boolean): (number | JsonFloat)[] {
  if (!rows) throw new InputError('zero-size array to reduction operation minimum which has no identity');
  return Array.from({ length: cols }, (_, col) => {
    let best = f64At(values, col);
    for (let r = 1; r < rows && !Number.isNaN(best); r++) {
      const v = f64At(values, r * cols + col);
      if (Number.isNaN(v) || pick(v, best)) best = v;
    }
    return toFloat(best);
  });
}

function rewriteBuffers(document: Dict, binary: Buffer, payloads: Map<number, Payload>, usage: { kept: Set<number>; positions: Set<number>; indices: Set<number> }): [Dict, Buffer] {
  const accessors = dicts(document.accessors);
  const views = dicts(document.bufferViews);
  const viewOwners = new Set<number>();
  accessors.forEach(a => { if (Object.hasOwn(a, 'bufferView')) viewOwners.add(int(a.bufferView)); });
  const chunks: Buffer[] = [];
  const newViews: Dict[] = [];
  const remappedViews = new Map<number, number>();
  let length = 0;
  const append = (payload: Buffer, stride: number | null = null, target: number | null = null): number => {
    const pad = padTo4(length);
    if (pad) {
      chunks.push(Buffer.alloc(pad));
      length += pad;
    }
    const view: Dict = { buffer: 0, byteOffset: length, byteLength: payload.length, ...(stride ? { byteStride: stride } : {}), ...(target !== null ? { target } : {}) };
    chunks.push(payload);
    length += payload.length;
    newViews.push(view);
    return newViews.length - 1;
  };
  views.forEach((v, i) => {
    if (viewOwners.has(i)) return;
    const start = int(Object.hasOwn(v, 'byteOffset') ? v.byteOffset : 0);
    remappedViews.set(i, append(binary.subarray(start, start + int(v.byteLength))));
  });
  const newAccessors: Dict[] = [], accessorRemap = new Map<number, number>();
  accessors.forEach((accessor, index) => {
    if (!usage.kept.has(index) && !payloads.has(index)) return;
    const record: Dict = { ...accessor }, payload = payloads.get(index);
    let rows: number;
    let componentType: number;
    let kind: string;
    let bytes: Buffer;
    let numbers: () => Float64Array;
    if (payload) {
      setKey(record, 'componentType', payload.componentType);
      setKey(record, 'type', payload.kind);
      setKey(record, 'count', payload.rows);
      if (payload.normalized) setKey(record, 'normalized', true); else delete record.normalized;
      ({ rows, componentType, kind } = payload);
      bytes = encodeValues(payload.values, componentType);
      numbers = () => Float64Array.from(payload.values, v => v + 0);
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
    const isIndex = usage.indices.has(index);
    let stride: number | null = null, body = bytes;
    if (!isIndex && itemBytes % 4) {
      stride = itemBytes + padTo4(itemBytes);
      body = Buffer.alloc(rows * stride);
      for (let r = 0; r < rows; r++) bytes.copy(body, r * stride, r * itemBytes, (r + 1) * itemBytes);
    }
    delete record.byteOffset;
    setKey(record, 'bufferView', append(body, stride, isIndex ? 34963 : 34962));
    if (usage.positions.has(index)) {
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
  for (const mesh of dicts(document.meshes)) for (const prim of dicts(mesh.primitives)) {
    const attrs = isFilled(prim.attributes) ? prim.attributes as Dict : {};
    const remapped: Dict = {};
    for (const name of objectKeys(attrs)) {
      const t = accessorRemap.get(int(attrs[name]));
      if (t !== undefined) remapped[name] = t;
    }
    setKey(prim, 'attributes', remapped);
    if (isPresent(prim.indices)) prim.indices = remap(accessorRemap, int(prim.indices));
  }
  for (const img of dicts(document.images)) if (Object.hasOwn(img, 'bufferView')) img.bufferView = remap(remappedViews, int(img.bufferView));
  setKey(document, 'accessors', newAccessors);
  setKey(document, 'bufferViews', newViews);
  setKey(document, 'buffers', [{ byteLength: length }]);
  return [document, Buffer.concat(chunks, length)];
}

export function quantizeFile(target: string, check = false): QuantizeReport {
  const [document, binary] = readGlb(target), before = fs.statSync(target).size;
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
    report.after = 12 + 8 + json + padTo4(json) + 8 + blob.length + padTo4(blob.length);
  } else report.after = writeGlb(target, quantized, blob);
  report.changed = true;
  return report;
}

export function main(argv: string[]): number {
  const check = argv.includes('--check');
  const files = argv.filter(i => i !== '--check');
  const usage = 'usage: quantize_glb.ts [-h] [--check] glb [glb ...]';
  if (argv.includes('-h') || argv.includes('--help')) {
    process.stdout.write(usage + '\n');
    return 0;
  }
  const unknown = files.filter(i => i.startsWith('-') && i !== '-');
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
    const r = quantizeFile(name, check);
    const before = r.before as number;
    const after = r.after as number;
    if (r.alreadyQuantized) {
      process.stdout.write(`${String(r.path)}: already quantized (${before} bytes)\n`);
      continue;
    }
    const saved = before - after;
    process.stdout.write(`${String(r.path)}: ${before} -> ${after} bytes (-${saved}, ${toFixedHalfEven(100 * saved / before, 1)}%) ${check ? 'would write' : 'written'}; meshes ${r.meshes}, positions ${r.positions}, normals ${r.normals}, indices ${r.indices}, dropped attributes ${r.droppedAttributes}; max vertex displacement ${toFixedHalfEven(r.maxDisplacementMm, 6)} mm, max normal error ${toFixedHalfEven(r.maxNormalDegrees, 3)} deg\n`);
    if (r.skippedUnplacedMeshes.length) process.stderr.write('  meshes no node draws (left unquantized): ' + r.skippedUnplacedMeshes.map(storedText).join(', ') + '\n');
    unquantized++;
  }
  if (check && unquantized) {
    process.stderr.write(`${unquantized} GLB(s) are not stored quantized - run pipeline/quantize_glb.ts on them\n`);
    return 1;
  }
  return 0;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
