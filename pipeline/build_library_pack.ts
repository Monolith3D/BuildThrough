import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { at, must } from '../server/checked.ts';
import { InputError } from '../server/errors.ts';
import { compareCodePoints, integerFrom, numberFrom, show } from '../server/json_value.ts';
import { STANDARD_COMPONENTS_ENV } from '../server/project_files.ts';
import { splitLines, splitWords } from '../server/text.ts';

export type Vec3 = [number, number, number];
export type Group = [string, Vec3[], Vec3[], number[]];
type Rows = [[number, number, number], [number, number, number], [number, number, number]];
interface PackPart { libraryKey: string; rotationRows: Rows; translationMm: Vec3; placementBoxMm: [Vec3, Vec3] }
interface PackSpec { format: string; pack: string; toleranceMm: number; parts: Record<string, PackPart> }
interface PackReport { pack: string; parts: { part: string; libraryKey: string; sourceSha256: string; triangles: number; boxErrorMm: number }[] }

const PACK_FORMAT = 'monolith-library-pack-v1';
const FLOAT = 5126, UINT32 = 5125, ARRAY_BUFFER = 34962, ELEMENT_ARRAY_BUFFER = 34963;

function itemAt<T>(list: readonly T[], index: number): T {
  const position = index < 0 ? list.length + index : index;
  if (position < 0 || position >= list.length) throw new RangeError('list index out of range');
  return at(list, position);
}

function readObj(target: string): [Vec3[], Vec3[], Map<string, [number, number][]>] {
  const name = path.basename(target);
  const positions: Vec3[] = [];
  const normals: Vec3[] = [];
  const groups = new Map<string, [number, number][]>();
  let current = '';
  for (const line of splitLines(fs.readFileSync(target, 'utf8'))) {
    const parts = splitWords(line);
    if (!parts.length) continue;
    const vector = (): Vec3 => [numberFrom(itemAt(parts, 1)), numberFrom(itemAt(parts, 2)), numberFrom(itemAt(parts, 3))];
    if (parts[0] === 'v') positions.push(vector());
    else if (parts[0] === 'vn') normals.push(vector());
    else if (parts[0] === 'usemtl') current = itemAt(parts, 1);
    else if (parts[0] === 'f') {
      if (parts.length !== 4) throw new InputError(`${name}: only triangles are expected, got a face of ${parts.length - 1}`);
      for (const corner of parts.slice(1)) {
        const fields = corner.split('/');
        if (fields.length !== 3 || !fields[2]) throw new InputError(`${name}: a face corner without a normal: ${corner}`);
        const list = groups.get(current) ?? [];
        if (!groups.has(current)) groups.set(current, list);
        list.push([integerFrom(fields[0]) - 1, integerFrom(fields[2]) - 1]);
      }
    }
  }
  return [positions, normals, groups];
}

export function objPartGroups(target: string, appearances: Map<string, string>): Group[] {
  const [positions, normals, groups] = readObj(target);
  const out: Group[] = [];
  for (const group of [...groups.keys()].sort(compareCodePoints)) {
    const appearance = appearances.get(group);
    if (appearance === undefined) throw new InputError(`${path.basename(target)}: group ${show(group)} is not a declared appearance of this part`);
    const remap = new Map<string, number>();
    const used: [number, number][] = [];
    const indices: number[] = [];
    for (const corner of groups.get(group) ?? []) {
      const key = `${corner[0]},${corner[1]}`;
      let index = remap.get(key);
      if (index === undefined) {
        index = remap.size;
        remap.set(key, index);
        used.push(corner);
      }
      indices.push(index);
    }
    const vertexPositions = used.map(([v]) => itemAt(positions, v));
    const vertexNormals = used.map(([, n]): Vec3 => {
      const [x, y, z] = itemAt(normals, n);
      const length = Math.sqrt(x * x + y * y + z * z) || 1.0;
      return [x / length, y / length, z / length];
    });
    out.push([appearance, vertexPositions, vertexNormals, indices]);
  }
  return out;
}

export function readPackSpec(file: string): PackSpec {
  const spec = JSON.parse(fs.readFileSync(file, 'utf8')) as PackSpec;
  if (spec.format !== PACK_FORMAT) throw new Error(`${file}: format must be ${PACK_FORMAT}`);
  if (!spec.parts || !Object.keys(spec.parts).length) throw new Error(`${file}: a pack lists at least one part`);
  for (const [part, row] of Object.entries(spec.parts)) {
    if (!row.libraryKey || row.libraryKey.startsWith('/') || row.libraryKey.split('/').includes('..')) throw new Error(`${file}: ${part} needs a library-relative libraryKey`);
    const det = determinant(row.rotationRows);
    if (Math.abs(Math.abs(det) - 1) > 1e-9 || row.rotationRows.some(r => r.some(v => ![-1, 0, 1].includes(v)))) throw new Error(`${file}: ${part} rotationRows must be a signed axis permutation`);
  }
  return spec;
}

function determinant(m: Rows): number {
  return m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
}

const apply = (m: Rows, v: Vec3): Vec3 => [
  m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
  m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
  m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
];

function designAppearances(design: string): Map<string, string> {
  const document = JSON.parse(execFileSync('unzip', ['-p', design, 'document.json'], { encoding: 'utf8', maxBuffer: 64 << 20 })) as { appearances?: { bodies?: Record<string, { name?: string }> } };
  const out = new Map<string, string>();
  for (const [body, look] of Object.entries(document.appearances?.bodies ?? {})) out.set(body.replace(/[^A-Za-z0-9]/g, '_'), String(look.name || 'Steel - Satin'));
  return out;
}

export function placedPartGroups(groups: Group[], row: PackPart): { groups: Group[]; boxErrorMm: number } {
  const placed: Group[] = groups.map(([appearance, positions, normals, indices]) => [
    appearance,
    positions.map(p => { const r = apply(row.rotationRows, p); return [r[0] + row.translationMm[0], r[1] + row.translationMm[1], r[2] + row.translationMm[2]] as Vec3; }),
    normals.map(n => apply(row.rotationRows, n)),
    indices,
  ]);
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const [, positions] of placed) for (const p of positions) for (let i = 0; i < 3; i++) { lo[i] = Math.min(must(lo[i], 'lo[i]'), must(p[i], 'p[i]')); hi[i] = Math.max(must(hi[i], 'hi[i]'), must(p[i], 'p[i]')); }
  const [wantLo, wantHi] = row.placementBoxMm;
  const boxErrorMm = Math.max(...[0, 1, 2].map(i => Math.max(Math.abs(must(lo[i], 'lo[i]') - must(wantLo[i], 'wantLo[i]')), Math.abs(must(hi[i], 'hi[i]') - must(wantHi[i], 'wantHi[i]')))));
  return { groups: placed, boxErrorMm };
}

function pad4(data: Buffer, fill: number): Buffer {
  const missing = (4 - (data.length % 4)) % 4;
  return missing ? Buffer.concat([data, Buffer.alloc(missing, fill)]) : data;
}

export function packGlb(parts: { part: string; extras: Record<string, unknown>; groups: Group[] }[], assetExtras: Record<string, unknown>): Buffer {
  const chunks: Buffer[] = [];
  let offset = 0;
  const bufferViews: Record<string, unknown>[] = [], accessors: Record<string, unknown>[] = [], meshes: Record<string, unknown>[] = [], nodes: Record<string, unknown>[] = [];
  const materials: Record<string, unknown>[] = [], materialIndex = new Map<string, number>();
  const view = (data: Buffer, target: number): number => {
    const padded = pad4(data, 0);
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: data.length, target });
    chunks.push(padded); offset += padded.length;
    return bufferViews.length - 1;
  };
  for (const { part, extras, groups } of parts) {
    const primitives: Record<string, unknown>[] = [];
    for (const [appearance, positions, normals, indices] of groups) {
      const pos = Buffer.alloc(positions.length * 12), nor = Buffer.alloc(normals.length * 12), idx = Buffer.alloc(indices.length * 4);
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      positions.forEach((p, i) => p.forEach((v, k) => { pos.writeFloatLE(v, i * 12 + k * 4); lo[k] = Math.min(must(lo[k], 'lo[k]'), Math.fround(v)); hi[k] = Math.max(must(hi[k], 'hi[k]'), Math.fround(v)); }));
      normals.forEach((n, i) => n.forEach((v, k) => nor.writeFloatLE(v, i * 12 + k * 4)));
      indices.forEach((v, i) => idx.writeUInt32LE(v, i * 4));
      accessors.push({ bufferView: view(pos, ARRAY_BUFFER), componentType: FLOAT, count: positions.length, type: 'VEC3', min: lo, max: hi });
      const position = accessors.length - 1;
      accessors.push({ bufferView: view(nor, ARRAY_BUFFER), componentType: FLOAT, count: normals.length, type: 'VEC3' });
      const normal = accessors.length - 1;
      accessors.push({ bufferView: view(idx, ELEMENT_ARRAY_BUFFER), componentType: UINT32, count: indices.length, type: 'SCALAR' });
      if (!materialIndex.has(appearance)) {
        materialIndex.set(appearance, materials.length);
        materials.push({ name: appearance, pbrMetallicRoughness: { metallicFactor: 1.0, roughnessFactor: 0.5 } });
      }
      primitives.push({ attributes: { POSITION: position, NORMAL: normal }, indices: accessors.length - 1, material: materialIndex.get(appearance), mode: 4 });
    }
    meshes.push({ name: part, primitives });
    nodes.push({ name: part, mesh: meshes.length - 1, extras: { part, ...extras } });
  }
  const binary = Buffer.concat(chunks);
  const gltf = {
    asset: { version: '2.0', generator: 'Builder pipeline/build_library_pack.ts', extras: assetExtras },
    scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes, meshes, materials, accessors, bufferViews,
    buffers: [{ byteLength: binary.length }],
  };
  const json = pad4(Buffer.from(JSON.stringify(gltf), 'utf8'), 0x20);
  const header = Buffer.alloc(12); header.writeUInt32LE(0x46546c67, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + json.length + 8 + binary.length, 8);
  const jsonHead = Buffer.alloc(8); jsonHead.writeUInt32LE(json.length, 0); jsonHead.writeUInt32LE(0x4e4f534a, 4);
  const binHead = Buffer.alloc(8); binHead.writeUInt32LE(binary.length, 0); binHead.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHead, json, binHead, binary]);
}

function buildPack(specFile: string, outFile: string, library: string, solidcraft = 'solidcraft-cli'): PackReport {
  const spec = readPackSpec(specFile);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'library-pack-'));
  const report: PackReport = { pack: spec.pack, parts: [] };
  const built: { part: string; extras: Record<string, unknown>; groups: Group[] }[] = [];
  try {
    for (const [part, row] of Object.entries(spec.parts)) {
      const design = path.join(library, row.libraryKey);
      if (!fs.existsSync(design)) throw new Error(`${part}: ${row.libraryKey} is not in the library at ${library}`);
      const sourceSha256 = crypto.createHash('sha256').update(fs.readFileSync(design)).digest('hex');
      const obj = path.join(work, `${built.length}.obj`);
      execFileSync(solidcraft, ['run', '--in', design, '--out', obj, '--quiet'], { stdio: ['ignore', 'ignore', 'pipe'] });
      const { groups, boxErrorMm } = placedPartGroups(objPartGroups(obj, designAppearances(design)), row);
      if (boxErrorMm > spec.toleranceMm) throw new Error(`${part}: ${row.libraryKey} placed is ${boxErrorMm.toFixed(3)} mm off its placement box (tolerance ${spec.toleranceMm} mm): the library design changed shape or origin`);
      const triangles = groups.reduce((sum, [, , , indices]) => sum + indices.length / 3, 0);
      built.push({ part, extras: { libraryKey: row.libraryKey, sourceSha256 }, groups });
      report.parts.push({ part, libraryKey: row.libraryKey, sourceSha256, triangles, boxErrorMm: Math.round(boxErrorMm * 1e4) / 1e4 });
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  const glb = packGlb(built, { pack: spec.pack, format: PACK_FORMAT, library: 'Standard Components', parts: report.parts.map(({ part, libraryKey, sourceSha256 }) => ({ part, libraryKey, sourceSha256 })) });
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, glb);
  fs.writeFileSync(outFile.replace(/\.glb$/, '') + '.json', JSON.stringify(report, null, 2) + '\n');
  return report;
}

function main(argv: string[]): number {
  const args = [...argv];
  const take = (flag: string): string | undefined => { const i = args.indexOf(flag); if (i < 0) return undefined; const value = args[i + 1]; args.splice(i, 2); return value; };
  const library = take('--library') ?? process.env[STANDARD_COMPONENTS_ENV];
  const solidcraft = take('--solidcraft') ?? 'solidcraft-cli';
  const [specFile, outFile] = args;
  if (!specFile || !outFile) { process.stderr.write('usage: node pipeline/build_library_pack.ts <pack.json> <out.glb> [--library <dir>] [--solidcraft <cli>]\n'); return 2; }
  if (!library) { process.stderr.write(`no standard component library: pass --library <dir> or set ${STANDARD_COMPONENTS_ENV}\n`); return 2; }
  const report = buildPack(specFile, outFile, library, solidcraft);
  for (const row of report.parts) process.stdout.write(`${row.part.padEnd(26)} ${row.libraryKey}  ${row.triangles} triangles, box ${row.boxErrorMm} mm\n`);
  process.stdout.write(`${outFile}: ${report.parts.length} parts\n`);
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = main(process.argv.slice(2));
