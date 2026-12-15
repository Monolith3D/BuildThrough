import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { at, must } from '../server/checked.ts';
import { InputError } from '../server/errors.ts';
import { sha256File } from '../server/files.ts';
import { encodeGlb, pad4 } from '../server/glb.ts';
import { compareCodePoints, integerFrom, numberFrom, show } from '../server/json_value.ts';
import { det3 } from '../server/numeric.ts';
import { STANDARD_COMPONENTS_ENV } from '../server/project_files.ts';
import { splitLines, splitWords } from '../server/text.ts';

export type Vec3 = [number, number, number];
export type Group = [string, Vec3[], Vec3[], number[]];
type Rows = [Vec3, Vec3, Vec3];
interface PackPart {
  libraryKey: string;
  rotationRows: Rows;
  translationMm: Vec3;
  placementBoxMm: [Vec3, Vec3]
}
interface PackSpec {
  format: string;
  pack: string;
  toleranceMm: number;
  parts: Record<string, PackPart>
}
interface PackReport {
  pack: string;
  parts: { part: string; libraryKey: string; sourceSha256: string; triangles: number; boxErrorMm: number }[]
}

const PACK_FORMAT = 'monolith-library-pack-v1';
const FLOAT = 5126;
const UINT32 = 5125;
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;

function readObj(target: string): [Vec3[], Vec3[], Map<string, [number, number][]>] {
  const name = path.basename(target);
  const positions: Vec3[] = [];
  const normals: Vec3[] = [];
  const groups = new Map<string, [number, number][]>();
  let current = '';
  for (const line of splitLines(fs.readFileSync(target, 'utf8'))) {
    const parts = splitWords(line), op = parts[0];
    if (!op) continue;
    if (op === 'v' || op === 'vn') (op === 'v' ? positions : normals).push([numberFrom(at(parts, 1)), numberFrom(at(parts, 2)), numberFrom(at(parts, 3))]);
    else if (op === 'usemtl') current = at(parts, 1);
    else if (op === 'f') {
      if (parts.length !== 4) throw new InputError(`${name}: only triangles are expected, got a face of ${parts.length - 1}`);
      let list = groups.get(current);
      if (!list) groups.set(current, list = []);
      for (let i = 1; i < 4; i++) {
        const corner = at(parts, i), fields = corner.split('/');
        if (fields.length !== 3 || !fields[2]) throw new InputError(`${name}: a face corner without a normal: ${corner}`);
        list.push([integerFrom(fields[0]) - 1, integerFrom(fields[2]) - 1]);
      }
    }
  }
  return [positions, normals, groups];
}

export function objPartGroups(target: string, appearances: Map<string, string>): Group[] {
  const [positions, normals, groups] = readObj(target);
  return [...groups.keys()].sort(compareCodePoints).map(group => {
    const appearance = appearances.get(group);
    if (appearance === undefined) throw new InputError(`${path.basename(target)}: group ${show(group)} is not a declared appearance of this part`);
    const remap = new Map<string, number>();
    const used: [number, number][] = [];
    const indices: number[] = [];
    for (const corner of groups.get(group) ?? []) {
      const key = `${corner[0]},${corner[1]}`;
      let index = remap.get(key);
      if (index === undefined) {
        remap.set(key, index = remap.size);
        used.push(corner);
      }
      indices.push(index);
    }
    const vertexPositions = used.map(([v]) => at(positions, v < 0 ? positions.length + v : v));
    const vertexNormals = used.map(([, n]): Vec3 => {
      const [x, y, z] = at(normals, n < 0 ? normals.length + n : n);
      const len = Math.hypot(x, y, z) || 1;
      return [x / len, y / len, z / len];
    });
    return [appearance, vertexPositions, vertexNormals, indices];
  });
}

export function readPackSpec(file: string): PackSpec {
  const spec = JSON.parse(fs.readFileSync(file, 'utf8')) as PackSpec;
  if (spec.format !== PACK_FORMAT) throw new Error(`${file}: format must be ${PACK_FORMAT}`);
  if (!spec.parts || !Object.keys(spec.parts).length) throw new Error(`${file}: a pack lists at least one part`);
  for (const [part, row] of Object.entries(spec.parts)) {
    if (!row.libraryKey || row.libraryKey.startsWith('/') || row.libraryKey.split('/').includes('..')) throw new Error(`${file}: ${part} needs a library-relative libraryKey`);
    if (Math.abs(Math.abs(det3(row.rotationRows)) - 1) > 1e-9 || row.rotationRows.some(r => r.some(v => ![-1, 0, 1].includes(v)))) throw new Error(`${file}: ${part} rotationRows must be a signed axis permutation`);
  }
  return spec;
}

const apply = (m: Rows, v: Vec3): Vec3 => [
  m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
  m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
  m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
];

const designAppearances = (design: string): Map<string, string> => {
  const doc = JSON.parse(execFileSync('unzip', ['-p', design, 'document.json'], { encoding: 'utf8', maxBuffer: 64 << 20 })) as { appearances?: { bodies?: Record<string, { name?: string }> } };
  return new Map(Object.entries(doc.appearances?.bodies ?? {}).map(([body, look]) => [body.replace(/[^A-Za-z0-9]/g, '_'), String(look.name || 'Steel - Satin')]));
};

export function placedPartGroups(groups: Group[], row: PackPart): { groups: Group[]; boxErrorMm: number } {
  const placed: Group[] = groups.map(([appearance, positions, normals, indices]) => [
    appearance,
    positions.map(p => {
      const r = apply(row.rotationRows, p);
      return [r[0] + row.translationMm[0], r[1] + row.translationMm[1], r[2] + row.translationMm[2]] as Vec3;
    }),
    normals.map(n => apply(row.rotationRows, n)),
    indices,
  ]);
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const [, positions] of placed) for (const p of positions) for (let i = 0; i < 3; i++) {
    lo[i] = Math.min(must(lo[i], 'lo[i]'), must(p[i], 'p[i]'));
    hi[i] = Math.max(must(hi[i], 'hi[i]'), must(p[i], 'p[i]'));
  }
  const [wantLo, wantHi] = row.placementBoxMm;
  return { groups: placed, boxErrorMm: Math.max(...[0, 1, 2].map(i => Math.max(Math.abs(must(lo[i], 'lo[i]') - must(wantLo[i], 'wantLo[i]')), Math.abs(must(hi[i], 'hi[i]') - must(wantHi[i], 'wantHi[i]'))))) };
}

export function packGlb(parts: { part: string; extras: Record<string, unknown>; groups: Group[] }[], assetExtras: Record<string, unknown>): Buffer {
  const chunks: Buffer[] = [];
  const bufferViews: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];
  const meshes: Record<string, unknown>[] = [];
  const nodes: Record<string, unknown>[] = [];
  const materials: Record<string, unknown>[] = [];
  const materialIndex = new Map<string, number>();
  let offset = 0;
  const addAccessor = (data: Buffer, target: number, componentType: number, count: number, type: string, extra?: Record<string, unknown>): number => {
    const padded = pad4(data, 0);
    bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: data.length, target });
    chunks.push(padded);
    offset += padded.length;
    accessors.push({ bufferView: bufferViews.length - 1, componentType, count, type, ...extra });
    return accessors.length - 1;
  };
  for (const { part, extras, groups } of parts) {
    const primitives = groups.map(([appearance, positions, normals, indices]) => {
      const pos = Buffer.alloc(positions.length * 12);
      const nor = Buffer.alloc(normals.length * 12);
      const idx = Buffer.alloc(indices.length * 4);
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      positions.forEach((p, i) => p.forEach((v, k) => {
        pos.writeFloatLE(v, i * 12 + k * 4);
        lo[k] = Math.min(must(lo[k], 'lo[k]'), Math.fround(v));
        hi[k] = Math.max(must(hi[k], 'hi[k]'), Math.fround(v));
      }));
      normals.forEach((n, i) => n.forEach((v, k) => nor.writeFloatLE(v, i * 12 + k * 4)));
      indices.forEach((v, i) => idx.writeUInt32LE(v, i * 4));
      let mat = materialIndex.get(appearance);
      if (mat === undefined) {
        materialIndex.set(appearance, mat = materials.length);
        materials.push({ name: appearance, pbrMetallicRoughness: { metallicFactor: 1.0, roughnessFactor: 0.5 } });
      }
      return {
        attributes: { POSITION: addAccessor(pos, ARRAY_BUFFER, FLOAT, positions.length, 'VEC3', { min: lo, max: hi }), NORMAL: addAccessor(nor, ARRAY_BUFFER, FLOAT, normals.length, 'VEC3') },
        indices: addAccessor(idx, ELEMENT_ARRAY_BUFFER, UINT32, indices.length, 'SCALAR'), material: mat, mode: 4,
      };
    });
    meshes.push({ name: part, primitives });
    nodes.push({ name: part, mesh: meshes.length - 1, extras: { part, ...extras } });
  }
  const binary = Buffer.concat(chunks);
  return encodeGlb({
    asset: { version: '2.0', generator: 'Builder pipeline/build_library_pack.ts', extras: assetExtras },
    scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes, meshes, materials, accessors, bufferViews, buffers: [{ byteLength: binary.length }],
  }, binary);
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
      const sourceSha256 = sha256File(design);
      const obj = path.join(work, `${built.length}.obj`);
      execFileSync(solidcraft, ['run', '--in', design, '--out', obj, '--quiet'], { stdio: ['ignore', 'ignore', 'pipe'] });
      const { groups, boxErrorMm } = placedPartGroups(objPartGroups(obj, designAppearances(design)), row);
      if (boxErrorMm > spec.toleranceMm) throw new Error(`${part}: ${row.libraryKey} placed is ${boxErrorMm.toFixed(3)} mm off its placement box (tolerance ${spec.toleranceMm} mm): the library design changed shape or origin`);
      built.push({ part, extras: { libraryKey: row.libraryKey, sourceSha256 }, groups });
      report.parts.push({ part, libraryKey: row.libraryKey, sourceSha256, triangles: groups.reduce((s, [, , , idx]) => s + idx.length / 3, 0), boxErrorMm: Math.round(boxErrorMm * 1e4) / 1e4 });
    }
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, packGlb(built, { pack: spec.pack, format: PACK_FORMAT, library: 'Standard Components', parts: report.parts.map(({ part, libraryKey, sourceSha256 }) => ({ part, libraryKey, sourceSha256 })) }));
  fs.writeFileSync(outFile.replace(/\.glb$/, '') + '.json', JSON.stringify(report, null, 2) + '\n');
  return report;
}

function main(argv: string[]): number {
  const args = [...argv];
  const take = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    return i < 0 ? undefined : args.splice(i, 2)[1];
  };
  const library = take('--library') ?? process.env[STANDARD_COMPONENTS_ENV];
  const solidcraft = take('--solidcraft') ?? 'solidcraft-cli';
  const [specFile, outFile] = args;
  if (!specFile || !outFile) {
    process.stderr.write('usage: node pipeline/build_library_pack.ts <pack.json> <out.glb> [--library <dir>] [--solidcraft <cli>]\n');
    return 2;
  }
  if (!library) {
    process.stderr.write(`no standard component library: pass --library <dir> or set ${STANDARD_COMPONENTS_ENV}\n`);
    return 2;
  }
  const report = buildPack(specFile, outFile, library, solidcraft);
  for (const row of report.parts) process.stdout.write(`${row.part.padEnd(26)} ${row.libraryKey}  ${row.triangles} triangles, box ${row.boxErrorMm} mm\n`);
  process.stdout.write(`${outFile}: ${report.parts.length} parts\n`);
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = main(process.argv.slice(2));
