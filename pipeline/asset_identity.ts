import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { at, f64At, i32At, numAt } from '../server/checked.ts';
import { det3, matmul, npRound, type Mat, type Vec3 } from '../server/numeric.ts';
import { compareCodePoints, compareJson, numberValueOf } from '../server/json_value.ts';
import { roundHalfEven } from '../server/rounding.ts';
import { objectKeys, toFloat } from '../server/storage_json.ts';
import { sani } from '../server/text.ts';
import { concatMeshes, globBodies, loadObjMesh } from './obj_mesh_reader.ts';

export interface Mesh { vertices: Float64Array; faces: Int32Array }

type Dict = Record<string, unknown>;
const NONRIGID_EPS = 1e-4;
const HASH_TOL = 4;

const head = (text: string, count: number): string => {
  const pts = Array.from(text);
  return pts.length <= count ? text : pts.slice(0, count).join('');
};

function compBodies(comp: string, objmap: Dict, dir: string): string[] {
  const objfn = objmap[comp];
  const first = typeof objfn === 'string' && objfn ? path.join(dir, objfn) : '';
  return [...new Set([...(first && fs.existsSync(first) ? [first] : []), ...globBodies(dir, sani(comp))])];
}

function compMesh(comp: string, objmap: Dict, componentsDir: string): Mesh | null {
  const parts: Mesh[] = [];
  for (const body of compBodies(comp, objmap, componentsDir)) {
    try {
      const m = loadObjMesh(body);
      if (m.vertices.length) parts.push(m);
    } catch {}
  }
  if (!parts.length) return null;
  const merged = concatMeshes(parts);
  return { vertices: merged.vertices, faces: merged.faces };
}

export function geomHash(verts: ArrayLike<number>, faces: ArrayLike<number>, tol = HASH_TOL): string {
  const count = verts.length / 3, v = new Float64Array(verts.length);
  for (let i = 0; i < verts.length; i++) {
    const val = npRound(at(verts, i), tol);
    v[i] = val === 0 ? 0 : val;
  }
  const order = Array.from({ length: count }, (_, i) => i).sort((a, b) =>
    (f64At(v, a * 3) - f64At(v, b * 3)) || (f64At(v, a * 3 + 1) - f64At(v, b * 3 + 1)) || (f64At(v, a * 3 + 2) - f64At(v, b * 3 + 2)) || a - b);
  const inverse = new Int32Array(count), sorted = new Float64Array(verts.length);
  order.forEach((p, i) => {
    inverse[p] = i;
    sorted[i * 3] = f64At(v, p * 3);
    sorted[i * 3 + 1] = f64At(v, p * 3 + 1);
    sorted[i * 3 + 2] = f64At(v, p * 3 + 2);
  });
  const hash = crypto.createHash('sha1').update(new Uint8Array(sorted.buffer)).update('|');
  const rows = faces.length / 3;
  if (rows) {
    const remapped = new Int32Array(faces.length);
    for (let r = 0; r < rows; r++) {
      const a = i32At(inverse, at(faces, r * 3));
      const b = i32At(inverse, at(faces, r * 3 + 1));
      const c = i32At(inverse, at(faces, r * 3 + 2));
      const lo = Math.min(a, b, c), hi = Math.max(a, b, c);
      remapped[r * 3] = lo;
      remapped[r * 3 + 1] = a + b + c - lo - hi;
      remapped[r * 3 + 2] = hi;
    }
    const rowOrder = Array.from({ length: rows }, (_, i) => i).sort((x, y) =>
      (i32At(remapped, x * 3) - i32At(remapped, y * 3)) || (i32At(remapped, x * 3 + 1) - i32At(remapped, y * 3 + 1)) || (i32At(remapped, x * 3 + 2) - i32At(remapped, y * 3 + 2)) || x - y);
    const canonical = new BigInt64Array(faces.length);
    rowOrder.forEach((p, i) => {
      canonical[i * 3] = BigInt(i32At(remapped, p * 3));
      canonical[i * 3 + 1] = BigInt(i32At(remapped, p * 3 + 1));
      canonical[i * 3 + 2] = BigInt(i32At(remapped, p * 3 + 2));
    });
    hash.update(new Uint8Array(canonical.buffer));
  }
  return hash.update('|' + String(count)).digest('hex').slice(0, 16);
}

export function computeIdentities(map: Dict, componentsDir: string): Dict {
  const out: Dict = {};
  for (const comp of objectKeys(map)) {
    const bodies = compBodies(comp, map, componentsDir);
    const mesh = compMesh(comp, map, componentsDir);
    out[comp] = mesh === null
      ? { geomHash: null, vCount: 0, fCount: 0, bodyCount: bodies.length }
      : { geomHash: geomHash(mesh.vertices, mesh.faces), vCount: mesh.vertices.length / 3, fCount: mesh.faces.length / 3, bodyCount: bodies.length };
  }
  return out;
}

export function detectAnomalies(occ: Dict[], ident: Dict): Dict {
  const byHash = new Map<string, Set<string>>(), byName = new Map<string, Set<unknown>>();
  for (const comp of objectKeys(ident)) {
    const hash = (ident[comp] as Dict).geomHash;
    let ns = byName.get(comp);
    if (!ns) byName.set(comp, ns = new Set());
    ns.add(hash ?? null);
    if (typeof hash === 'string' && hash) {
      let names = byHash.get(hash);
      if (!names) byHash.set(hash, names = new Set());
      names.add(comp);
    }
  }
  const aliases = [...byHash].filter(([, n]) => n.size > 1)
    .map(([geomHash, names]) => ({ geomHash, names: [...names].sort(compareCodePoints) }))
    .sort((a, b) => compareJson(a.names, b.names));
  const nameColl: Dict[] = [...byName].flatMap(([name, hs]) => {
    const real = [...hs].filter(Boolean) as string[];
    return new Set(real).size > 1 ? [{ name, hashes: [...real].sort(compareCodePoints) }] : [];
  });
  const missing = [...new Set(occ.map(row => row.comp as string))].filter(c => !((ident[c] as Dict | undefined) ?? {}).geomHash).sort(compareCodePoints);
  const nonrigid: Dict[] = [];
  const mirrors: Dict[] = [];
  const seen = new Set<string>();
  const dups: string[] = [];
  for (const row of occ) {
    const m = (row.m as unknown[]).map(numberValueOf);
    const r0: Vec3 = [numAt(m, 0), numAt(m, 1), numAt(m, 2)];
    const r1: Vec3 = [numAt(m, 4), numAt(m, 5), numAt(m, 6)];
    const r2: Vec3 = [numAt(m, 8), numAt(m, 9), numAt(m, 10)];
    const r: Mat = [r0, r1, r2];
    const product = matmul(r, [[r0[0], r1[0], r2[0]], [r0[1], r1[1], r2[1]], [r0[2], r1[2], r2[2]]]);
    let err = 0;
    for (let i = 0; i < 3; i++) {
      const pr = at(product, i);
      for (let j = 0; j < 3; j++) {
        const d = Math.abs(numAt(pr, j) - (i === j ? 1 : 0));
        if (d > err || Number.isNaN(d)) err = d;
      }
    }
    if (err > NONRIGID_EPS) nonrigid.push({ comp: row.comp, path: head(String(row.path), 100), err: toFloat(roundHalfEven(err, 6)) });
    else {
      const det = det3(r);
      if (det < 0) mirrors.push({ comp: row.comp, path: head(String(row.path), 100), det: toFloat(roundHalfEven(det, 4)) });
    }
    const route = String(row.path);
    if (seen.has(route)) dups.push(head(route, 120));
    seen.add(route);
  }
  const openHard = nameColl.length + missing.length + nonrigid.length + mirrors.length + dups.length;
  return {
    counts: { occurrences: occ.length, components: objectKeys(ident).length, geometries: byHash.size, aliases: aliases.length, missingGeom: missing.length, nonRigid: nonrigid.length, mirrors: mirrors.length, dupPaths: dups.length, nameCollisions: nameColl.length },
    hard: { nameCollisions: nameColl, missingGeom: missing, nonRigid: nonrigid, mirrors, dupPaths: dups },
    soft: { aliases },
    open_hard: openHard,
  };
}
