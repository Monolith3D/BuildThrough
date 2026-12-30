import { geomHash } from '../server/geometry_hash.ts';
import fs from 'node:fs';
import path from 'node:path';
import { numAt } from '../server/checked.ts';
import { invertRigid, multiply } from '../core/matrix.ts';
import { rowsOf } from '../server/joins/vec.ts';
import { det3 } from '../server/numeric.ts';
import { compareCodePoints, compareJson, numberValueOf } from '../server/json_value.ts';
import { roundHalfEven } from '../server/rounding.ts';
import { objectKeys, toFloat } from '../server/storage_json.ts';
import { sani } from '../server/text.ts';
import { concatMeshes, globBodies, loadObjMesh } from './obj_mesh_reader.ts';

export { geomHash };
export interface Mesh { vertices: Float64Array; faces: Int32Array }

type Dict = Record<string, unknown>;
const NONRIGID_EPS = 1e-4;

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
    const turned = multiply(m, invertRigid(m));
    const err = Math.max(...[0, 1, 2].flatMap(i => [0, 1, 2].map(j => Math.abs(numAt(turned, i * 4 + j) - (i === j ? 1 : 0)))));
    if (err > NONRIGID_EPS) nonrigid.push({ comp: row.comp, path: head(String(row.path), 100), err: toFloat(roundHalfEven(err, 6)) });
    else {
      const det = det3(rowsOf(m));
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
