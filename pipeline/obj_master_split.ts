import fs from 'node:fs';
import { CliParser, runCli } from '../server/cli_args.ts';
import { fma } from '../server/numeric.ts';
import { InputError, errorText } from '../server/errors.ts';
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

class Growable<T extends Float64Array | Int32Array> {
  data: T; length = 0; private readonly make: (n: number) => T;
  constructor(make: (n: number) => T, initial: number) {
    this.make = make;
    this.data = make(initial);
  }
  private ensure(extra: number): void {
    if (this.length + extra > this.data.length) {
      const next = this.make(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
  }
  push(v: number): void {
    this.ensure(1);
    this.data[this.length++] = v;
  }
  push3(a: number, b: number, c: number): void {
    this.ensure(3);
    this.data[this.length++] = a;
    this.data[this.length++] = b;
    this.data[this.length++] = c;
  }
}
const floats = (): Growable<Float64Array> => new Growable(n => new Float64Array(n), 1 << 16);
const ints = (): Growable<Int32Array> => new Growable(n => new Int32Array(n), 1 << 12);

interface RawUnit {
  index: number;
  name: string;
  faces: Growable<Int32Array>;
  normals: Growable<Int32Array>;
  materialSlots: Growable<Int32Array>;
  materials: string[]
}
const SIMPLE_FLOAT = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const SIMPLE_INT = /^[+-]?\d+$/;
const WHITE = new RegExp(WHITESPACE + '+');
const toFloat = (token: string): number => (SIMPLE_FLOAT.test(token) ? Number(token) : numberFrom(token));

function parseIndex(token: string, count: number): number {
  if (!token) throw new InputError('face token without index');
  const idx = SIMPLE_INT.test(token) ? Number(token) : integerFrom(token);
  if (idx === 0) throw new InputError('OBJ indices are 1-based; got 0');
  return idx > 0 ? idx - 1 : count + idx;
}

function parseFaceToken(token: string, vertexCount: number, normalCount: number): [number, number] {
  const bits = token.split('/');
  if (!bits[0]) throw new InputError('face token without vertex index');
  return [parseIndex(bits[0], vertexCount), bits.length >= 3 && bits[2] ? parseIndex(bits[2], normalCount) : -1];
}

function* readLines(target: string): Generator<string> {
  const handle = fs.openSync(target, 'r');
  try {
    const buffer = Buffer.alloc(1 << 24);
    let carry = '', pendingCr = false;
    for (; ;) {
      const read = fs.readSync(handle, buffer, 0, buffer.length, null);
      if (read <= 0) break;
      let cut = read;
      while (cut > 0 && buffer[cut - 1] !== 0x0a && buffer[cut - 1] !== 0x0d) cut--;
      if (cut === 0) {
        carry += buffer.toString('utf8', 0, read);
        continue;
      }
      const text = carry + buffer.toString('utf8', 0, cut);
      carry = cut < read ? buffer.toString('utf8', cut, read) : '';
      let start = pendingCr && text.startsWith('\n') ? 1 : 0;
      pendingCr = false;
      for (let i = start; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code !== 0x0a && code !== 0x0d) continue;
        yield text.slice(start, i);
        if (code === 0x0d) {
          if (i + 1 < text.length) {
            if (text.charCodeAt(i + 1) === 0x0a) i++;
          }
          else pendingCr = true;
        }
        start = i + 1;
      }
      if (start < text.length) carry = text.slice(start) + carry;
    }
    if (carry) yield carry;
  } finally { fs.closeSync(handle); }
}

function finalizeUnit(unit: RawUnit, allVerts: Growable<Float64Array>, allNormals: Growable<Float64Array>, names: string[]): ObjUnit {
  const used = new Map<number, number>();
  const verts = floats();
  const normals = floats();
  const tris = new Int32Array(unit.faces.length), faceMaterials: (string | null)[] = [];
  const vertCount = allVerts.length / 3;
  const normalCount = allNormals.length / 3;
  const LIMIT = 1 << 26;
  for (let corner = 0; corner < unit.faces.length; corner++) {
    const old = i32At(unit.faces.data, corner);
    const oldNormal = i32At(unit.normals.data, corner);
    if (old < 0 || old >= vertCount) throw new InputError(`unit ${show(unit.name)} references missing vertex ${old + 1}`);
    if (oldNormal !== -1 && (oldNormal < 0 || oldNormal >= normalCount)) throw new InputError(`unit ${show(unit.name)} references missing normal ${oldNormal + 1}`);
    const key = old * LIMIT + (oldNormal + 1);
    let pos = used.get(key);
    if (pos === undefined) {
      used.set(key, pos = verts.length / 3);
      verts.push3(f64At(allVerts.data, old * 3), f64At(allVerts.data, old * 3 + 1), f64At(allVerts.data, old * 3 + 2));
      if (oldNormal !== -1) normals.push3(f64At(allNormals.data, oldNormal * 3), f64At(allNormals.data, oldNormal * 3 + 1), f64At(allNormals.data, oldNormal * 3 + 2));
    }
    tris[corner] = pos;
    if (corner % 3 === 2) {
      const slot = i32At(unit.materialSlots.data, (corner - 2) / 3);
      faceMaterials.push(slot < 0 ? null : at(names, slot));
    }
  }
  const v = verts.data.slice(0, verts.length);
  const n = normals.length && normals.length === verts.length ? normals.data.slice(0, normals.length) : new Float64Array(0);
  const count = v.length / 3;
  let bbox: [number[], number[]] = [[0, 0, 0], [0, 0, 0]], centroid = [0, 0, 0];
  if (count) {
    let loX = f64At(v, 0);
    let loY = f64At(v, 1);
    let loZ = f64At(v, 2);
    let hiX = loX;
    let hiY = loY;
    let hiZ = loZ;
    let sx = loX;
    let sy = loY;
    let sz = loZ;
    for (let i = 3; i < v.length; i += 3) {
      const x = f64At(v, i);
      const y = f64At(v, i + 1);
      const z = f64At(v, i + 2);
      if (x < loX) loX = x;
      if (x > hiX) hiX = x;
      sx += x;
      if (y < loY) loY = y;
      if (y > hiY) hiY = y;
      sy += y;
      if (z < loZ) loZ = z;
      if (z > hiZ) hiZ = z;
      sz += z;
    }
    bbox = [[loX, loY, loZ], [hiX, hiY, hiZ]];
    centroid = [sx / count, sy / count, sz / count];
  }
  return { index: unit.index, name: unit.name, n_verts: count, n_tris: tris.length / 3, materials: [...unit.materials], face_materials: faceMaterials, bbox, centroid, verts: v, normals: n, tris, has_normals: n.length > 0 };
}

export function split(objPath: string): ObjUnit[] {
  const verts = floats();
  const normals = floats();
  const units: ObjUnit[] = [];
  const names: string[] = [];
  const nameIndex = new Map<string, number>();
  let current: RawUnit | null = null;
  let material: string | null = null;
  let nextIndex = 0;
  let materialId = -1;
  let lineno = 0;
  const startUnit = (name: string): RawUnit => {
    if (current?.faces.length) units.push(finalizeUnit(current, verts, normals, names));
    return (current = { index: nextIndex++, name: name || '_default', faces: ints(), normals: ints(), materialSlots: ints(), materials: [] });
  };
  const recordMaterial = (unit: RawUnit): void => {
    if (material && unit.materials.at(-1) !== material) unit.materials.push(material);
  };
  for (const line of readLines(objPath)) {
    lineno++;
    const s = trimText(line);
    if (!s || s.startsWith('#')) continue;
    const [op = '', ...args] = s.split(WHITE);
    try {
      if (op === 'v' || op === 'vn') {
        if (args.length < 3) throw new InputError(`${op === 'v' ? 'vertex' : 'normal'} has fewer than 3 coordinates`);
        (op === 'v' ? verts : normals).push3(toFloat(at(args, 0)), toFloat(at(args, 1)), toFloat(at(args, 2)));
      } else if (op === 'o' || op === 'g') startUnit(args.length ? args.join(' ') : '_default');
      else if (op === 'usemtl') {
        material = args.length ? args.join(' ') : null;
        if (material === null) materialId = -1;
        else {
          let id = nameIndex.get(material);
          if (id === undefined) {
            nameIndex.set(material, id = names.length);
            names.push(material);
          }
          materialId = id;
        }
        recordMaterial(current ?? startUnit('_default'));
      } else if (op === 'f') {
        const unit = current ?? startUnit('_default');
        recordMaterial(unit);
        const pairs = args.map(tok => parseFaceToken(tok, verts.length / 3, normals.length / 3));
        if (pairs.length < 3) throw new InputError('face has fewer than 3 vertices');
        for (let i = 1; i < pairs.length - 1; i++) {
          const p0 = at(pairs, 0);
          const pi = at(pairs, i);
          const pn = at(pairs, i + 1);
          unit.faces.push3(p0[0], pi[0], pn[0]);
          unit.normals.push3(p0[1], pi[1], pn[1]);
          unit.materialSlots.push(material ? materialId : -1);
        }
      }
    } catch (e) { throw new InputError(`${objPath}:${lineno}: ${errorText(e)}`); }
  }
  const last = current as RawUnit | null;
  if (last?.faces.length) units.push(finalizeUnit(last, verts, normals, names));
  return units;
}

export function unbakeVertices(verts: ArrayLike<number>, m: readonly number[], scale = 1): Float64Array {
  const [r00, r01, r02, t0, r10, r11, r12, t1, r20, r21, r22, t2] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(i => numAt(m, i)) as [number, number, number, number, number, number, number, number, number, number, number, number];
  const out = new Float64Array(verts.length);
  for (let i = 0; i < verts.length; i += 3) {
    const d0 = at(verts, i) * scale - t0;
    const d1 = at(verts, i + 1) * scale - t1;
    const d2 = at(verts, i + 2) * scale - t2;
    out[i] = fma(d2, r20, fma(d1, r10, d0 * r00)) + 0;
    out[i + 1] = fma(d2, r21, fma(d1, r11, d0 * r01)) + 0;
    out[i + 2] = fma(d2, r22, fma(d1, r12, d0 * r02)) + 0;
  }
  return out;
}

export const unbake = (unit: ObjUnit, m: readonly number[]): Float64Array => unbakeVertices(unit.verts, m);

export function dedup(units: ObjUnit[], transforms: Map<number, number[]> | number[][] | null = null): Map<string, number[]> {
  const groups = new Map<string, number[]>();
  units.forEach((unit, pos) => {
    const verts = transforms === null ? unit.verts : unbake(unit, transforms instanceof Map ? got(transforms, unit.index) : at(transforms, pos));
    const hash = geomHash(verts, unit.tris), group = groups.get(hash);
    if (group) group.push(unit.index); else groups.set(hash, [unit.index]);
  });
  return new Map([...groups].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
}

export function summary(objPath: string): string {
  const units = split(objPath), counts = new Map<string, number>();
  for (const u of units) counts.set(u.name, (counts.get(u.name) ?? 0) + 1);
  const dupNames = [...counts].filter(([, c]) => c > 1);
  const lines = [
    `OBJ: ${objPath}`, `units: ${units.length}`,
    `duplicate names: ${dupNames.length}` + (dupNames.length ? ` ({${dupNames.map(([n, c]) => `${show(n)}: ${c}`).join(', ')}})` : ''),
    ...units.slice(0, 20).map(u => {
      const size = u.bbox[1].map((v, a) => toFixedHalfEven(v - numAt(u.bbox[0], a), 3)).join('x');
      return `  #${String(u.index).padStart(3, '0')} ${Array.from(u.name).slice(0, 42).join('').padEnd(42)} tris=${String(u.n_tris).padStart(5)} mats=${(u.materials.join(',') || '-').padEnd(24)} size=${size}`;
    }),
    ...(units.length > 20 ? [`  ... ${units.length - 20} more`] : []),
    `dedup groups: ${dedup(units).size}`,
  ];
  return lines.join('\n');
}

export function main(argv: string[]): number {
  const args = new CliParser('obj_master_split.ts', 'Split a master OBJ preserving group fidelity.').positional('obj').option('--summary', { action: 'store_true' }).parse(argv);
  const objPath = String(args.obj);
  process.stdout.write((args.summary ? summary(objPath) : `${split(objPath).length} unit(s)`) + '\n');
  return 0;
}

runCli(import.meta.url, main);
