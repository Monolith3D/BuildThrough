import fs from 'node:fs';
import { CliParser, runCli } from '../server/cli_args.ts';
import { fma } from '../server/numeric.ts';
import { InputError } from '../server/errors.ts';
import { integerFrom, numberFrom, show } from '../server/json_value.ts';
import { toFixedHalfEven } from '../server/rounding.ts';
import { WHITESPACE, trimText } from '../server/text.ts';
import { at, f64At, got, i32At, numAt } from '../server/checked.ts';
import { geomHash } from './asset_identity.ts';

export interface ObjUnit {
  index: number;
  name: string;
  n_verts: number;
  n_tris: number;
  materials: string[];
  face_materials: (string | null)[];
  bbox: [number[], number[]];
  centroid: number[];
  verts: Float64Array;
  normals: Float64Array;
  tris: Int32Array;
  has_normals: boolean;
}

class Floats {
  data = new Float64Array(1 << 16);
  length = 0;
  push3(a: number, b: number, c: number): void {
    if (this.length + 3 > this.data.length) {
      const next = new Float64Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = a;
    this.data[this.length++] = b;
    this.data[this.length++] = c;
  }
}

class Ints {
  data = new Int32Array(1 << 12);
  length = 0;
  push(value: number): void {
    if (this.length + 1 > this.data.length) {
      const next = new Int32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = value;
  }
}

interface RawUnit {
  index: number;
  name: string;
  faces: Ints;
  normals: Ints;
  materialSlots: Ints;
  materials: string[];
}

function textAt(list: readonly string[], index: number): string {
  const value = list[index];
  if (value === undefined) throw new RangeError(`index ${index} out of range (length ${list.length})`);
  return value;
}

const SIMPLE_FLOAT = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const SIMPLE_INT = /^[+-]?\d+$/;

function toFloat(token: string): number {
  return SIMPLE_FLOAT.test(token) ? Number(token) : numberFrom(token);
}

function parseIndex(token: string, count: number): number {
  if (!token) throw new InputError('face token without index');
  const idx = SIMPLE_INT.test(token) ? Number(token) : integerFrom(token);
  if (idx > 0) return idx - 1;
  if (idx < 0) return count + idx;
  throw new InputError('OBJ indices are 1-based; got 0');
}

function parseFaceToken(token: string, vertexCount: number, normalCount: number): [number, number] {
  const bits = token.split('/');
  if (!bits.length || !bits[0]) throw new InputError('face token without vertex index');
  const v = parseIndex(bits[0], vertexCount);
  const n = bits.length >= 3 && bits[2] ? parseIndex(bits[2], normalCount) : -1;
  return [v, n];
}

const WHITE = new RegExp(WHITESPACE + '+');

function* readLines(target: string): Generator<string> {
  const handle = fs.openSync(target, 'r');
  try {
    const buffer = Buffer.alloc(1 << 24);
    let carry = '';
    let pendingCr = false;
    for (;;) {
      const read = fs.readSync(handle, buffer, 0, buffer.length, null);
      if (read <= 0) break;
      let cut = read;
      while (cut > 0 && buffer[cut - 1] !== 0x0a && buffer[cut - 1] !== 0x0d) cut -= 1;
      let text = carry;
      if (cut === 0) {
        carry = text + buffer.toString('utf8', 0, read);
        continue;
      }
      text += buffer.toString('utf8', 0, cut);
      carry = cut < read ? buffer.toString('utf8', cut, read) : '';
      let start = 0;
      if (pendingCr && text.startsWith('\n')) start = 1;
      pendingCr = false;
      for (let index = start; index < text.length; index += 1) {
        const code = text.charCodeAt(index);
        if (code === 0x0a || code === 0x0d) {
          yield text.slice(start, index);
          if (code === 0x0d) {
            if (index + 1 < text.length) {
              if (text.charCodeAt(index + 1) === 0x0a) index += 1;
            } else {
              pendingCr = true;
            }
          }
          start = index + 1;
        }
      }
      if (start < text.length) carry = text.slice(start) + carry;
    }
    if (carry) yield carry;
  } finally {
    fs.closeSync(handle);
  }
}

function finalizeUnit(unit: RawUnit, allVerts: Floats, allNormals: Floats, names: string[]): ObjUnit {
  const used = new Map<number, number>();
  const verts = new Floats();
  const normals = new Floats();
  const tris = new Int32Array(unit.faces.length);
  const faceMaterials: (string | null)[] = [];
  const vertCount = allVerts.length / 3;
  const normalCount = allNormals.length / 3;
  const LIMIT = 1 << 26;
  for (let corner = 0; corner < unit.faces.length; corner += 1) {
    const old = i32At(unit.faces.data, corner);
    const oldNormal = i32At(unit.normals.data, corner);
    if (old < 0 || old >= vertCount) throw new InputError(`unit ${show(unit.name)} references missing vertex ${old + 1}`);
    if (oldNormal !== -1 && (oldNormal < 0 || oldNormal >= normalCount)) {
      throw new InputError(`unit ${show(unit.name)} references missing normal ${oldNormal + 1}`);
    }
    const key = old * LIMIT + (oldNormal + 1);
    let position = used.get(key);
    if (position === undefined) {
      position = verts.length / 3;
      used.set(key, position);
      verts.push3(f64At(allVerts.data, old * 3), f64At(allVerts.data, old * 3 + 1), f64At(allVerts.data, old * 3 + 2));
      if (oldNormal !== -1) normals.push3(f64At(allNormals.data, oldNormal * 3), f64At(allNormals.data, oldNormal * 3 + 1), f64At(allNormals.data, oldNormal * 3 + 2));
    }
    tris[corner] = position;
    if (corner % 3 === 2) {
      const slot = i32At(unit.materialSlots.data, (corner - 2) / 3);
      faceMaterials.push(slot < 0 ? null : textAt(names, slot));
    }
  }
  const v = verts.data.slice(0, verts.length);
  const n = normals.length && normals.length === verts.length ? normals.data.slice(0, normals.length) : new Float64Array(0);
  const count = v.length / 3;
  let bbox: [number[], number[]] = [[0, 0, 0], [0, 0, 0]];
  let centroid = [0, 0, 0];
  if (count) {
    let loX = f64At(v, 0), loY = f64At(v, 1), loZ = f64At(v, 2);
    let hiX = loX, hiY = loY, hiZ = loZ, sumX = loX, sumY = loY, sumZ = loZ;
    for (let index = 3; index < v.length; index += 3) {
      const x = f64At(v, index), y = f64At(v, index + 1), z = f64At(v, index + 2);
      if (x < loX) loX = x;
      if (x > hiX) hiX = x;
      sumX = sumX + x;
      if (y < loY) loY = y;
      if (y > hiY) hiY = y;
      sumY = sumY + y;
      if (z < loZ) loZ = z;
      if (z > hiZ) hiZ = z;
      sumZ = sumZ + z;
    }
    bbox = [[loX, loY, loZ], [hiX, hiY, hiZ]];
    centroid = [sumX, sumY, sumZ].map(total => total / count);
  }
  return {
    index: unit.index,
    name: unit.name,
    n_verts: count,
    n_tris: tris.length / 3,
    materials: [...unit.materials],
    face_materials: faceMaterials,
    bbox,
    centroid,
    verts: v,
    normals: n,
    tris,
    has_normals: n.length > 0,
  };
}

export function split(objPath: string): ObjUnit[] {
  const verts = new Floats();
  const normals = new Floats();
  const units: ObjUnit[] = [];
  let current: RawUnit | null = null;
  let material: string | null = null;
  let nextIndex = 0;
  const names: string[] = [];
  const nameIndex = new Map<string, number>();
  let materialId = -1;
  const startUnit = (name: string): RawUnit => {
    if (current !== null && current.faces.length) units.push(finalizeUnit(current, verts, normals, names));
    const unit: RawUnit = { index: nextIndex, name: name || '_default', faces: new Ints(), normals: new Ints(), materialSlots: new Ints(), materials: [] };
    nextIndex += 1;
    current = unit;
    return unit;
  };
  let lineno = 0;
  for (const line of readLines(objPath)) {
    lineno += 1;
    const s = trimText(line);
    if (!s || s.startsWith('#')) continue;
    const parts = s.split(WHITE);
    const op = textAt(parts, 0);
    const args = parts.slice(1);
    try {
      if (op === 'v') {
        if (args.length < 3) throw new InputError('vertex has fewer than 3 coordinates');
        verts.push3(toFloat(textAt(args, 0)), toFloat(textAt(args, 1)), toFloat(textAt(args, 2)));
      } else if (op === 'vn') {
        if (args.length < 3) throw new InputError('normal has fewer than 3 coordinates');
        normals.push3(toFloat(textAt(args, 0)), toFloat(textAt(args, 1)), toFloat(textAt(args, 2)));
      } else if (op === 'o' || op === 'g') {
        startUnit(args.length ? args.join(' ') : '_default');
      } else if (op === 'usemtl') {
        material = args.length ? args.join(' ') : null;
        if (material === null) materialId = -1;
        else {
          let id = nameIndex.get(material);
          if (id === undefined) {
            id = names.length;
            nameIndex.set(material, id);
            names.push(material);
          }
          materialId = id;
        }
        const unit = current ?? startUnit('_default');
        if (material && (!unit.materials.length || unit.materials[unit.materials.length - 1] !== material)) unit.materials.push(material);
      } else if (op === 'f') {
        const unit: RawUnit = current ?? startUnit('_default');
        if (material && (!unit.materials.length || unit.materials[unit.materials.length - 1] !== material)) unit.materials.push(material);
        const vertexCount = verts.length / 3, normalCount = normals.length / 3;
        const indices: number[] = [], normalIndices: number[] = [];
        for (const token of args) {
          const [v, n] = parseFaceToken(token, vertexCount, normalCount);
          indices.push(v);
          normalIndices.push(n);
        }
        if (indices.length < 3) throw new InputError('face has fewer than 3 vertices');
        for (let i = 1; i < indices.length - 1; i += 1) {
          unit.faces.push(numAt(indices, 0)); unit.faces.push(numAt(indices, i)); unit.faces.push(numAt(indices, i + 1));
          unit.normals.push(numAt(normalIndices, 0)); unit.normals.push(numAt(normalIndices, i)); unit.normals.push(numAt(normalIndices, i + 1));
          unit.materialSlots.push(material ? materialId : -1);
        }
      }
    } catch (error) {
      throw new InputError(`${objPath}:${lineno}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const unit = current as RawUnit | null;
  if (unit !== null && unit.faces.length) units.push(finalizeUnit(unit, verts, normals, names));
  return units;
}

function likeAt(list: ArrayLike<number>, index: number): number {
  const value = list[index];
  if (value === undefined) throw new RangeError(`index ${index} out of range (length ${list.length})`);
  return value;
}

export function unbakeVertices(verts: ArrayLike<number>, m: readonly number[], scale = 1): Float64Array {
  const r00 = numAt(m, 0), r01 = numAt(m, 1), r02 = numAt(m, 2);
  const r10 = numAt(m, 4), r11 = numAt(m, 5), r12 = numAt(m, 6);
  const r20 = numAt(m, 8), r21 = numAt(m, 9), r22 = numAt(m, 10);
  const t0 = numAt(m, 3), t1 = numAt(m, 7), t2 = numAt(m, 11);
  const out = new Float64Array(verts.length);
  for (let index = 0; index < verts.length; index += 3) {
    const d0 = likeAt(verts, index) * scale - t0, d1 = likeAt(verts, index + 1) * scale - t1, d2 = likeAt(verts, index + 2) * scale - t2;
    out[index] = fma(d2, r20, fma(d1, r10, d0 * r00)) + 0;
    out[index + 1] = fma(d2, r21, fma(d1, r11, d0 * r01)) + 0;
    out[index + 2] = fma(d2, r22, fma(d1, r12, d0 * r02)) + 0;
  }
  return out;
}

export function unbake(unit: ObjUnit, m: readonly number[]): Float64Array {
  return unbakeVertices(unit.verts, m);
}

export function dedup(units: ObjUnit[], transforms: Map<number, number[]> | number[][] | null = null): Map<string, number[]> {
  const groups = new Map<string, number[]>();
  units.forEach((unit, position) => {
    const verts = transforms === null ? unit.verts
      : transforms instanceof Map ? unbake(unit, got(transforms, unit.index))
        : unbake(unit, at(transforms, position));
    const hash = geomHash(verts, unit.tris);
    const group = groups.get(hash);
    if (group === undefined) groups.set(hash, [unit.index]);
    else group.push(unit.index);
  });
  return new Map([...groups].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
}

function fmtVec(values: number[]): string {
  return values.map(value => toFixedHalfEven(value, 3)).join('x');
}

function countsText(counts: Map<string, number>): string {
  return '{' + [...counts].map(([name, count]) => `${show(name)}: ${count}`).join(', ') + '}';
}

export function summary(objPath: string): string {
  const units = split(objPath);
  const counts = new Map<string, number>();
  for (const unit of units) counts.set(unit.name, (counts.get(unit.name) ?? 0) + 1);
  const dupNames = new Map([...counts].filter(([, count]) => count > 1));
  const lines = [
    `OBJ: ${objPath}`,
    `units: ${units.length}`,
    `duplicate names: ${dupNames.size}` + (dupNames.size ? ` (${countsText(dupNames)})` : ''),
  ];
  for (const unit of units.slice(0, 20)) {
    const size = unit.bbox[1].map((value, axis) => value - numAt(unit.bbox[0], axis));
    const name = Array.from(unit.name).slice(0, 42).join('');
    const mats = unit.materials.join(',') || '-';
    lines.push(`  #${String(unit.index).padStart(3, '0')} ${name.padEnd(42)} tris=${String(unit.n_tris).padStart(5)} mats=${mats.padEnd(24)} size=${fmtVec(size)}`);
  }
  if (units.length > 20) lines.push(`  ... ${units.length - 20} more`);
  lines.push(`dedup groups: ${dedup(units).size}`);
  return lines.join('\n');
}

export function main(argv: string[]): number {
  const args = new CliParser('obj_master_split.ts', 'Split a master OBJ preserving group fidelity.')
    .positional('obj')
    .option('--summary', { action: 'store_true' })
    .parse(argv);
  const objPath = String(args.obj);
  const units = split(objPath);
  if (args.summary) process.stdout.write(summary(objPath) + '\n');
  else process.stdout.write(`${units.length} unit(s)\n`);
  return 0;
}

runCli(import.meta.url, main);
