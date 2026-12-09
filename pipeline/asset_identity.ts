import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { at, f64At, i32At, numAt } from '../server/checked.ts';
import { det3, matmul, npRound } from '../server/numeric.ts';
import type { Mat, Vec3 } from '../server/numeric.ts';
import { compareCodePoints, compareJson, numberValueOf } from '../server/json_value.ts';
import { roundHalfEven, toFixedHalfEven } from '../server/rounding.ts';
import { dumps, objectKeys, parse, toFloat } from '../server/storage_json.ts';
import { loadObjMesh } from './obj_mesh_reader.ts';

type Dict = Record<string, unknown>;

const HERE = path.resolve(import.meta.dirname, '..');
const REBUILD = path.join(HERE, 'pipeline', '_work');
const COMP = path.join(REBUILD, 'components');

const NONRIGID_EPS = 1e-4;
const HASH_TOL = 4;

export function sani(value: string): string {
  return value.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

function head(text: string, count: number): string {
  const points = Array.from(text);
  return points.length <= count ? text : points.slice(0, count).join('');
}

function globBodies(directory: string, stem: string): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(directory);
  } catch {
    return [];
  }
  const prefix = (stem + '__b').toLowerCase();
  return names
    .filter(name => name.toLowerCase().startsWith(prefix) && name.toLowerCase().endsWith('.obj') && name.length >= prefix.length + 4)
    .map(name => path.join(directory, name))
    .sort(compareCodePoints);
}

function compBodies(comp: string, objmap: Dict, componentsDir: string | null = null): string[] {
  const objfn = objmap[comp];
  const directory = componentsDir ?? COMP;
  const paths: string[] = [];
  if (typeof objfn === 'string' && objfn) {
    const first = path.join(directory, objfn);
    if (fs.existsSync(first)) paths.push(first);
  }
  paths.push(...globBodies(directory, sani(comp)));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of paths) {
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

export interface Mesh { vertices: Float64Array; faces: Int32Array }

function compMesh(comp: string, objmap: Dict, componentsDir: string | null = null): Mesh | null {
  const parts: Mesh[] = [];
  for (const body of compBodies(comp, objmap, componentsDir)) {
    let mesh: Mesh;
    try {
      mesh = loadObjMesh(body);
    } catch {
      continue;
    }
    if (!mesh.vertices.length) continue;
    parts.push(mesh);
  }
  if (!parts.length) return null;
  const vertices = new Float64Array(parts.reduce((sum, part) => sum + part.vertices.length, 0));
  const faces = new Int32Array(parts.reduce((sum, part) => sum + part.faces.length, 0));
  let at = 0, faceAt = 0;
  for (const part of parts) {
    vertices.set(part.vertices, at);
    const base = at / 3;
    for (let index = 0; index < part.faces.length; index += 1) faces[faceAt + index] = i32At(part.faces, index) + base;
    at += part.vertices.length;
    faceAt += part.faces.length;
  }
  return { vertices, faces };
}

function meshAt(list: ArrayLike<number>, index: number): number {
  const value = list[index];
  if (value === undefined) throw new RangeError(`index ${index} out of range (length ${list.length})`);
  return value;
}

export function geomHash(verts: ArrayLike<number>, faces: ArrayLike<number>, tol = HASH_TOL): string {
  const count = verts.length / 3;
  const v = new Float64Array(verts.length);
  for (let index = 0; index < verts.length; index += 1) {
    const value = npRound(meshAt(verts, index), tol);
    v[index] = value === 0 ? 0 : value;
  }
  const order = Array.from({ length: count }, (_, index) => index);
  order.sort((a, b) => (f64At(v, a * 3) - f64At(v, b * 3)) || (f64At(v, a * 3 + 1) - f64At(v, b * 3 + 1)) || (f64At(v, a * 3 + 2) - f64At(v, b * 3 + 2)) || a - b);
  const inverse = new Int32Array(count);
  order.forEach((position, index) => { inverse[position] = index; });
  const sorted = new Float64Array(verts.length);
  order.forEach((position, index) => {
    sorted[index * 3] = f64At(v, position * 3);
    sorted[index * 3 + 1] = f64At(v, position * 3 + 1);
    sorted[index * 3 + 2] = f64At(v, position * 3 + 2);
  });
  const hash = crypto.createHash('sha1');
  hash.update(new Uint8Array(sorted.buffer));
  hash.update('|');
  const rows = faces.length / 3;
  if (rows) {
    const remapped = new Int32Array(faces.length);
    for (let row = 0; row < rows; row += 1) {
      const a = i32At(inverse, meshAt(faces, row * 3)), b = i32At(inverse, meshAt(faces, row * 3 + 1)), c = i32At(inverse, meshAt(faces, row * 3 + 2));
      const lo = Math.min(a, b, c), hi = Math.max(a, b, c);
      remapped[row * 3] = lo;
      remapped[row * 3 + 1] = a + b + c - lo - hi;
      remapped[row * 3 + 2] = hi;
    }
    const rowOrder = Array.from({ length: rows }, (_, index) => index);
    rowOrder.sort((x, y) => (i32At(remapped, x * 3) - i32At(remapped, y * 3)) || (i32At(remapped, x * 3 + 1) - i32At(remapped, y * 3 + 1)) || (i32At(remapped, x * 3 + 2) - i32At(remapped, y * 3 + 2)) || x - y);
    const canonical = new BigInt64Array(faces.length);
    rowOrder.forEach((position, index) => {
      canonical[index * 3] = BigInt(i32At(remapped, position * 3));
      canonical[index * 3 + 1] = BigInt(i32At(remapped, position * 3 + 1));
      canonical[index * 3 + 2] = BigInt(i32At(remapped, position * 3 + 2));
    });
    hash.update(new Uint8Array(canonical.buffer));
  }
  hash.update('|' + String(count));
  return hash.digest('hex').slice(0, 16);
}

export function computeIdentities(objmap: Dict | null = null, componentsDir: string | null = null): Dict {
  const map = objmap ?? readJson(path.join(REBUILD, 'comp_obj_map.json')) as Dict;
  const out: Dict = {};
  for (const comp of objectKeys(map)) {
    const bodies = compBodies(comp, map, componentsDir);
    const mesh = compMesh(comp, map, componentsDir);
    if (mesh === null) {
      out[comp] = { geomHash: null, vCount: 0, fCount: 0, bodyCount: bodies.length };
      continue;
    }
    out[comp] = {
      geomHash: geomHash(mesh.vertices, mesh.faces),
      vCount: mesh.vertices.length / 3,
      fCount: mesh.faces.length / 3,
      bodyCount: bodies.length,
    };
  }
  return out;
}

function nameCollisions(records: { name: unknown; geomHash?: unknown }[]): Dict[] {
  const byName = new Map<unknown, Set<unknown>>();
  for (const record of records) {
    let hashes = byName.get(record.name);
    if (hashes === undefined) {
      hashes = new Set();
      byName.set(record.name, hashes);
    }
    hashes.add(record.geomHash ?? null);
  }
  const out: Dict[] = [];
  for (const [name, hashes] of byName) {
    const real = [...hashes].filter(value => value) as string[];
    if (new Set(real).size > 1) out.push({ name, hashes: [...real].sort(compareCodePoints) });
  }
  return out;
}

function readJson(target: string): unknown {
  return parse(fs.readFileSync(target, 'utf8'));
}

export function detectAnomalies(occurrences: Dict[] | null = null, identities: Dict | null = null): Dict {
  const occ = occurrences ?? readJson(path.join(REBUILD, 'occurrences.json')) as Dict[];
  const ident = identities ?? computeIdentities();

  const byHash = new Map<string, Set<string>>();
  for (const comp of objectKeys(ident)) {
    const hash = (ident[comp] as Dict).geomHash;
    if (typeof hash === 'string' && hash) {
      let names = byHash.get(hash);
      if (names === undefined) {
        names = new Set();
        byHash.set(hash, names);
      }
      names.add(comp);
    }
  }
  const aliases = [...byHash].filter(([, names]) => names.size > 1)
    .map(([hash, names]) => ({ geomHash: hash, names: [...names].sort(compareCodePoints) }))
    .sort((a, b) => compareJson(a.names, b.names));

  const nameColl = nameCollisions(objectKeys(ident).map(comp => ({ name: comp, geomHash: (ident[comp] as Dict).geomHash })));

  const used = new Set(occ.map(row => row.comp as string));
  const missing = [...used].filter(comp => !((ident[comp] as Dict | undefined) ?? {}).geomHash).sort(compareCodePoints);

  const nonrigid: Dict[] = [], mirrors: Dict[] = [];
  for (const row of occ) {
    const m = (row.m as unknown[]).map(numberValueOf);
    const r0: Vec3 = [numAt(m, 0), numAt(m, 1), numAt(m, 2)], r1: Vec3 = [numAt(m, 4), numAt(m, 5), numAt(m, 6)], r2: Vec3 = [numAt(m, 8), numAt(m, 9), numAt(m, 10)];
    const r: Mat = [r0, r1, r2];
    const product = matmul(r, [[r0[0], r1[0], r2[0]], [r0[1], r1[1], r2[1]], [r0[2], r1[2], r2[2]]]);
    let err = 0;
    for (let i = 0; i < 3; i += 1) {
      const row = at(product, i);
      for (let j = 0; j < 3; j += 1) {
        const delta = Math.abs(numAt(row, j) - (i === j ? 1 : 0));
        if (delta > err || Number.isNaN(delta)) err = delta;
      }
    }
    if (err > NONRIGID_EPS) {
      nonrigid.push({ comp: row.comp, path: head(String(row.path), 100), err: toFloat(roundHalfEven(err, 6)) });
    } else {
      const det = det3(r);
      if (det < 0) mirrors.push({ comp: row.comp, path: head(String(row.path), 100), det: toFloat(roundHalfEven(det, 4)) });
    }
  }

  const seen = new Set<string>();
  const dups: string[] = [];
  for (const row of occ) {
    const route = String(row.path);
    if (seen.has(route)) dups.push(head(route, 120));
    seen.add(route);
  }

  const hard = { nameCollisions: nameColl, missingGeom: missing, nonRigid: nonrigid, mirrors, dupPaths: dups };
  const soft = { aliases };
  const openHard = nameColl.length + missing.length + nonrigid.length + mirrors.length + dups.length;
  return {
    counts: {
      occurrences: occ.length,
      components: objectKeys(ident).length,
      geometries: byHash.size,
      aliases: aliases.length,
      missingGeom: missing.length,
      nonRigid: nonrigid.length,
      mirrors: mirrors.length,
      dupPaths: dups.length,
      nameCollisions: nameColl.length,
    },
    hard,
    soft,
    open_hard: openHard,
    note_name_collisions: '0 here is structural: the export is name-keyed (one geomHash per name), so same-name/'
      + 'different-geometry collisions are invisible until the identity-aware source export '
      + '(stage 1) feeds name_collisions() per occurrence-identity.',
  };
}

function percent(format: string, ...values: (string | number)[]): string {
  let index = 0;
  return format.replace(/%(-?)(\d*)(?:\.(\d+))?([dfs])/g, (_match, left: string, width: string, precision: string, kind: string) => {
    const value = at(values, index++);
    let text = kind === 'd' ? String(Math.trunc(Number(value)))
      : kind === 'f' ? toFixedHalfEven(Number(value), Number(precision || 6))
        : String(value);
    const size = Number(width || 0);
    if (text.length < size) text = left ? text.padEnd(size) : text.padStart(size);
    return text;
  });
}

export function main(): number {
  const objmap = readJson(path.join(REBUILD, 'comp_obj_map.json')) as Dict;
  const occ = readJson(path.join(REBUILD, 'occurrences.json')) as Dict[];
  const ident = computeIdentities(objmap);
  const rep = detectAnomalies(occ, ident);
  const c = rep.counts as Record<'occurrences' | 'components' | 'geometries' | 'aliases' | 'missingGeom' | 'nonRigid' | 'mirrors' | 'dupPaths' | 'nameCollisions', number>;
  const hard = rep.hard as { missingGeom: string[]; nonRigid: Dict[]; mirrors: Dict[] };
  const lines: string[] = [];
  lines.push('=== ASSET IDENTITY + ANOMALY GATE (host-side, frozen export) ===');
  lines.push(percent('  occurrences        : %d', c.occurrences));
  lines.push(percent('  components (names)  : %d', c.components));
  lines.push(percent('  unique geometries  : %d  (by canonical mesh hash)', c.geometries));
  lines.push(percent('  aliases (soft)     : %d', c.aliases));
  for (const alias of (rep.soft as { aliases: { geomHash: string; names: string[] }[] }).aliases) {
    lines.push(percent('     alias %s  <-  %s', alias.geomHash, alias.names.join(' == ')));
  }
  lines.push('  --- HARD anomalies ---');
  lines.push(percent('  name-collisions    : %d   (%s)', c.nameCollisions, c.nameCollisions === 0 ? 'see note' : 'RESOLVE IN CAD'));
  lines.push(percent('  missing geometry   : %d', c.missingGeom));
  for (const missing of hard.missingGeom.slice(0, 10)) lines.push(percent('     missing: %s', missing));
  lines.push(percent('  non-rigid m        : %d', c.nonRigid));
  for (const row of hard.nonRigid.slice(0, 5)) {
    lines.push(percent('     %.6f  %-28s %s', numberValueOf(row.err), head(String(row.comp), 28), String(row.path)));
  }
  lines.push(percent('  mirrors (det<0)    : %d', c.mirrors));
  for (const row of hard.mirrors.slice(0, 5)) {
    lines.push(percent('     det=%.4f  %-28s %s', numberValueOf(row.det), head(String(row.comp), 28), String(row.path)));
  }
  lines.push(percent('  duplicate paths    : %d', c.dupPaths));
  const out = path.join(REBUILD, 'anomalies.json');
  fs.writeFileSync(out, dumps(rep, { indent: 2, ensureAscii: false }), 'utf8');
  lines.push('');
  lines.push(percent('  report -> %s', path.relative(HERE, out)));
  const green = rep.open_hard === 0;
  lines.push(percent('  >>> GATE 0 %s - open HARD anomalies: %d', green ? 'GREEN' : 'RED (do not swap)', rep.open_hard as number));
  lines.push(percent('      (note) %s', rep.note_name_collisions as string));
  process.stdout.write(lines.join('\n') + '\n');
  return green ? 0 : 1;
}

if (import.meta.main) process.exitCode = main();
