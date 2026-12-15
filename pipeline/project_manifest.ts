import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { meshFrameMatrix } from './placement.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { InputError, WrongTypeError } from '../server/errors.ts';
import { pathAsPosix, readText } from '../server/files.ts';
import { compareCodePoints, filledText, integerFrom, isFilled, isObject, jsonEquals, manifestParts, numberFrom, numberValueOf, show, storedText } from '../server/json_value.ts';
import { roundHalfEven, toFixedHalfEven } from '../server/rounding.ts';
import { copyObject, deepCopy, dumps, isNumber, objectFrom, objectKeys, parse, setKey, toFloat } from '../server/storage_json.ts';
import { trimText } from '../server/text.ts';
import { at, got } from '../server/checked.ts';
import { compensatedSum } from '../server/numeric.ts';

type Dict = Record<string, unknown>;
const ROTATION_DECIMALS = 10;
const TRANSLATION_DECIMALS = 9;
const CENTROID_DECIMALS = 6;
const ROTATION_INDEXES = new Set([0, 1, 2, 4, 5, 6, 8, 9, 10]);
const TRANSLATION_INDEXES = new Set([3, 7, 11]);
const OBJECTS_FIELD = 'objects';
const MANIFEST_SEPARATORS = [',', ': '] as const;
const CONTAINER_EXPLAINS = 0.5;
const BREP_EPSILON = 1e-6;

export { manifestParts };
export const CONFIRMATIONS_FILE = 'identity_confirmations.json';
export const FUSION_PATHS_FILE = 'fusion_paths.json';
export interface BrepSignature {
  volume: number;
  area: number;
  moments: [number, number, number];
  chirality: number
}
export interface BuildOptions {
  oldManifest?: unknown;
  remapDistanceMm?: number;
  fusionPaths?: Map<string, FusionOccurrence>;
  oldFusionPaths?: Map<string, FusionOccurrence>;
  brep?: Map<string, BrepSignature>;
  oldBrep?: Map<string, BrepSignature>;
  confirmedRenames?: Map<string, string>;
  releasedOccurrences?: Set<string>;
}
export interface SlimCounts {
  parts: number;
  sourcePath: number;
  obj: number;
  rounded: number
}
interface FusionOccurrence { path: string; component: string }
interface RenameEvidence {
  tier: string;
  oldPath: string;
  oldComp: string;
  comp: string;
  evidence: string
}
interface ContainerRename { from: string; to: string; kept: number }
interface AmbiguousRename { from: string[]; to: string[]; parts: { path: string; candidates: string[] }[] }
type Conflict = (occurrence: Dict, part: Dict) => boolean;
type Score = [number, number];

const roundValue = (value: unknown, decimals: number): unknown => {
  try {
    return toFloat(roundHalfEven(numberFrom(value), decimals) + 0.0);
  } catch {
    return value;
  }
};
export const roundedMatrix = (values: unknown): unknown => !Array.isArray(values) || values.length !== 16 ? values
  : values.map((v, i) => roundValue(v, ROTATION_INDEXES.has(i) ? ROTATION_DECIMALS : TRANSLATION_INDEXES.has(i) ? TRANSLATION_DECIMALS : CENTROID_DECIMALS));
export const roundedCentroid = (values: unknown): unknown => Array.isArray(values) ? values.map(v => roundValue(v, CENTROID_DECIMALS)) : values;
const stableId = (prefix: string, ...parts: unknown[]): string => prefix + crypto.createHash('sha256').update(parts.map(storedText).join('\x1f'), 'utf8').digest('hex').slice(0, 20);

export function fnv1a(value: string): string {
  let result = 0x811c9dc5;
  for (const byte of Buffer.from(value, 'utf8')) result = Math.imul(result ^ byte, 0x01000193) >>> 0;
  return result.toString(16).padStart(8, '0');
}

export function faceRanges(faces: readonly number[]): number[][] {
  const first = faces[0];
  if (first === undefined) return [];
  const ranges: number[][] = [];
  let start = first, prev = start;
  for (const face of faces.slice(1)) {
    if (face === prev + 1) {
      prev = face;
      continue;
    }
    ranges.push([start, prev - start + 1]);
    start = prev = face;
  }
  ranges.push([start, prev - start + 1]);
  return ranges;
}

const readJson = (target: string): unknown => parse(readText(target));
const readJsonIf = (target: string): unknown => (target && fs.existsSync(target) ? readJson(target) : null);
const writeIndented = (target: string, value: unknown): void => {
  fs.writeFileSync(target, dumps(value, { indent: 2, ensureAscii: false }) + '\n', 'utf8');
};
const iterated = (v: unknown): unknown[] => {
  if (Array.isArray(v)) return v;
  if (isObject(v)) return objectKeys(v);
  if (typeof v === 'string') return [...v];
  throw new WrongTypeError('face group is not iterable');
};
const geomHashOf = (identities: unknown, comp: string): string => {
  const id = isObject(identities) && Object.hasOwn(identities, comp) ? identities[comp] : null;
  return filledText(isObject(id) ? id.geomHash : '');
};
const cleanLeaf = (partPath: string, fallback: string): string => trimText(((partPath || '').split('+').at(-1) || fallback).replace(/(?::\p{Nd}+|#\p{Nd}+)(?=\n?$)/u, '')) || fallback;
const distance = (a: unknown, b: unknown): number =>
  Array.isArray(a) && Array.isArray(b) && a.length === 3 && b.length === 3 ? compensatedSum([0, 1, 2].map(i => (numberFrom(a[i]) - numberFrom(b[i])) ** 2)) ** 0.5 : Infinity;
const rowText = (row: unknown, field: 'path' | 'comp'): string => filledText(isObject(row) ? row[field] : null);
const partSource = (part: Dict): string => filledText(isFilled(part.sourcePath) ? part.sourcePath : part.path);
const pushTo = <T>(map: Map<string, T[]>, key: string, value: T): void => {
  const r = map.get(key);
  if (r) r.push(value);
  else map.set(key, [value]);
};
export const pathSegments = (value: unknown): string[] => filledText(value).split('+').filter(Boolean);
const singleRoot = (paths: Iterable<string>): string | null => {
  const roots = new Set<string>();
  for (const item of paths) {
    const r = pathSegments(item)[0];
    if (r !== undefined) roots.add(r);
  }
  return roots.size === 1 ? at([...roots], 0) : null;
};
const compareScore = (a: Score, b: Score): number => (a[0] !== b[0] ? (a[0] < b[0] ? -1 : 1) : a[1] !== b[1] ? (a[1] < b[1] ? -1 : 1) : 0);
const sameScore = (a: Score, b: Score): boolean => a[0] === b[0] && a[1] === b[1];
const minScore = (scores: Score[]): Score => scores.reduce((best, s) => (compareScore(s, best) < 0 ? s : best));

function writeFaceGroups(outputDir: string, identities: unknown): Dict {
  const source = readJsonIf(path.join(outputDir, 'face_groups.components.json')) ?? {};
  const components = isObject(source) ? source.components : {};
  const groups: Dict = {};
  if (isFilled(components) && !isObject(components)) throw new WrongTypeError('face_groups.components.json components is not an object');
  const entries = (isFilled(components) ? objectKeys(components as Dict).map(k => [k, (components as Dict)[k]] as [string, unknown]) : []).sort((a, b) => compareCodePoints(a[0], b[0]));
  for (const [component, meshes] of entries) {
    const geomHash = geomHashOf(identities, component);
    if (!geomHash) continue;
    const geometry = 'geo_' + geomHash;
    for (const meshRec of Array.isArray(meshes) ? meshes : []) {
      if (!isObject(meshRec)) throw new WrongTypeError('face group mesh record is not an object');
      const mesh = integerFrom(isFilled(meshRec.mesh) ? meshRec.mesh : 0);
      for (const faces of isFilled(meshRec.groups) ? iterated(meshRec.groups) : []) {
        const unique = new Set<number>();
        for (const f of iterated(faces)) if ((typeof f === 'boolean' || Number.isInteger(f)) && numberValueOf(f) >= 0) unique.add(integerFrom(f));
        const normalized = [...unique].sort((a, b) => a - b);
        if (normalized.length) setKey(groups, 'fg_' + fnv1a(`${geometry}|${mesh}|${normalized.join(',')}`), { geometry, mesh, ranges: faceRanges(normalized) });
      }
    }
  }
  const catalog = { format: 'monolith-face-groups-v1', groups };
  writeIndented(path.join(outputDir, 'face_groups.json'), catalog);
  return catalog;
}

function pathAssignments(occurrences: Dict[], oldManifest: unknown, reservedOld: Set<string>, reservedNew: Set<string>, conflict: Conflict = () => false): Map<string, Dict> {
  const oldParts = manifestParts(oldManifest);
  const oldByPath = new Map<string, Dict[]>();
  const oldBySubpath = new Map<string, Dict[]>();
  const oldByTail = new Map<string, Dict[]>();
  const oldRoot = singleRoot(oldParts.map(partSource));
  const newRoot = singleRoot(occurrences.map(r => rowText(r, 'path')));
  const renamedRoot = oldRoot !== null && newRoot !== null && oldRoot !== newRoot;
  for (const part of oldParts) {
    const occId = filledText(part.occId);
    const sourcePath = partSource(part);
    const segs = pathSegments(sourcePath);
    if (!occId || !segs.length || reservedOld.has(occId)) continue;
    pushTo(oldByPath, sourcePath, part);
    for (let s = 0; s < segs.length; s++) for (let e = s + 1; e <= segs.length; e++) if (s !== 0 || e !== segs.length) pushTo(oldBySubpath, segs.slice(s, e).join('+'), part);
    if (renamedRoot && segs.length > 1) pushTo(oldByTail, segs.slice(1).join('+'), part);
  }
  const under = new Map<string, number>();
  for (const occ of occurrences) {
    const segs = pathSegments(rowText(occ, 'path'));
    for (let e = 1; e < segs.length; e++) {
      const p = segs.slice(0, e).join('+');
      under.set(p, (under.get(p) ?? 0) + 1);
    }
  }
  const pairs: { score: Score; path: string; occId: string; part: Dict }[] = [];
  for (const occ of occurrences) {
    const occPath = rowText(occ, 'path'), segs = pathSegments(occPath);
    if (!segs.length || reservedNew.has(occPath)) continue;
    const candidates = new Map<string, [number, Dict]>();
    const offer = (occId: string, delta: number, part: Dict): void => {
      if (conflict(occ, part)) return;
      const cur = candidates.get(occId);
      if (cur === undefined || delta < cur[0]) candidates.set(occId, [delta, part]);
    };
    for (let s = 0; s < segs.length; s++) for (let e = s + 1; e <= segs.length; e++) {
      if (e < segs.length && (under.get(segs.slice(0, e).join('+')) ?? 0) > 1) continue;
      for (const p of oldByPath.get(segs.slice(s, e).join('+')) ?? []) offer(storedText(p.occId), segs.length - (e - s), p);
    }
    for (const p of oldBySubpath.get(occPath) ?? []) offer(storedText(p.occId), pathSegments(partSource(p)).length - segs.length, p);
    if (renamedRoot && segs.length > 1 && segs[0] === newRoot) for (const p of oldByTail.get(segs.slice(1).join('+')) ?? []) offer(storedText(p.occId), 2, p);
    for (const [occId, [delta, part]] of candidates) pairs.push({ score: [delta, roundHalfEven(distance(isObject(occ) ? occ.c : null, part.c), 9)], path: occPath, occId, part });
  }
  const byNew = new Map<string, Score[]>();
  const byOld = new Map<string, Score[]>();
  const assignments = new Map<string, Dict>();
  for (const pair of pairs) {
    pushTo(byNew, pair.path, pair.score);
    pushTo(byOld, pair.occId, pair.score);
  }
  pairs.sort((a, b) => compareScore(a.score, b.score) || compareCodePoints(a.path, b.path) || compareCodePoints(a.occId, b.occId));
  for (const pair of pairs) {
    const ns = got(byNew, pair.path);
    const os = got(byOld, pair.occId);
    const bn = minScore(ns);
    const bo = minScore(os);
    if (sameScore(pair.score, bn) && sameScore(pair.score, bo) && ns.filter(s => sameScore(s, bn)).length === 1 && os.filter(s => sameScore(s, bo)).length === 1) assignments.set(pair.path, pair.part);
  }
  return assignments;
}

function containerAssignments(occurrences: Dict[], oldManifest: unknown, reservedOld: Set<string>, reservedNew: Set<string>, conflict: Conflict = () => false) {
  const allOld = manifestParts(oldManifest);
  const newRoot = singleRoot(allOld.map(partSource)) !== null ? singleRoot(occurrences.map(r => rowText(r, 'path'))) : null;
  interface OldRow {
    part: Dict;
    occId: string;
    original: string[];
    segments: string[]
  }
  interface NewRow { path: string; segments: string[]; occurrence: Dict }
  interface Pair {
    from: string;
    to: string;
    original: string;
    rows: [OldRow, NewRow][];
    direct: [OldRow, NewRow][]
  }
  let olds: OldRow[] = allOld.flatMap(part => {
    const occId = filledText(part.occId), segs = pathSegments(partSource(part));
    return !occId || reservedOld.has(occId) || segs.length < 3 ? [] : [{ part, occId, original: segs, segments: newRoot === null ? segs : [newRoot, ...segs.slice(1)] }];
  });
  let news: NewRow[] = occurrences.map(row => ({ path: rowText(row, 'path'), segments: pathSegments(rowText(row, 'path')), occurrence: row }))
    .filter(r => r.segments.length >= 3 && !reservedNew.has(r.path));
  const span = (s: string[], first: number, last: number): string => JSON.stringify([s.length, first, last, ...s.slice(0, first), ...s.slice(last + 1)]);
  const prefix = (s: string[], depth: number): string => s.slice(0, depth + 1).join('+');
  const assignments = new Map<string, Dict>(), renames: ContainerRename[] = [];
  let ambiguous: AmbiguousRename[] = [];
  for (; ;) {
    const newBySpan = new Map<string, NewRow[]>();
    for (const r of news) for (let f = 1; f < r.segments.length - 1; f++) for (let l = f; l < r.segments.length - 1; l++) pushTo(newBySpan, span(r.segments, f, l), r);
    const pairs = new Map<string, Pair>();
    for (const old of olds) for (let f = 1; f < old.segments.length - 1; f++) for (let l = f; l < old.segments.length - 1; l++) {
      for (const row of newBySpan.get(span(old.segments, f, l)) ?? []) {
        if (row.segments[f] === old.segments[f] || row.segments[l] === old.segments[l] || conflict(row.occurrence, old.part)) continue;
        const from = prefix(old.segments, f);
        const to = prefix(row.segments, f);
        const key = JSON.stringify([from, to]);
        const pair = pairs.get(key) ?? { from, to, original: prefix(old.original, f), rows: [], direct: [] };
        pair.rows.push([old, row]);
        if (f === l) pair.direct.push([old, row]);
        pairs.set(key, pair);
      }
    }
    const beneath = (rows: { segments: string[] }[], c: string): number => rows.filter(r => r.segments.join('+').startsWith(c + '+')).length;
    const explaining = [...pairs.values()].filter(p => p.rows.length >= CONTAINER_EXPLAINS * Math.min(beneath(olds, p.from), beneath(news, p.to)));
    const byFrom = new Map<string, Pair[]>(), byTo = new Map<string, Pair[]>();
    for (const p of explaining) {
      pushTo(byFrom, p.from, p);
      pushTo(byTo, p.to, p);
    }
    const accepted = explaining.filter(p => got(byFrom, p.from).length === 1 && got(byTo, p.to).length === 1).sort((a, b) => compareCodePoints(a.from, b.from));
    ambiguous = [];
    const refused = explaining.filter(p => !accepted.includes(p));
    const groups = new Map<string, Set<Pair>>();
    for (const c of refused) {
      const joined = refused.filter(o => o.from === c.from || o.to === c.to);
      groups.set(joined.map(o => JSON.stringify([o.from, o.to])).sort(compareCodePoints).join('|'), new Set(joined));
    }
    for (const group of groups.values()) {
      const parts = new Map<string, Set<string>>();
      for (const member of group) for (const [old, row] of member.rows) {
        let s = parts.get(row.path);
        if (!s) parts.set(row.path, s = new Set());
        s.add(old.occId);
      }
      ambiguous.push({
        from: [...new Set([...group].map(m => m.original))].sort(compareCodePoints),
        to: [...new Set([...group].map(m => m.to))].sort(compareCodePoints),
        parts: [...parts.keys()].sort(compareCodePoints).map(k => ({ path: k, candidates: [...got(parts, k)].sort(compareCodePoints) })),
      });
    }
    if (!accepted.length) break;
    const usedOld = new Set<string>(), usedNew = new Set<string>();
    for (const rename of accepted) {
      let kept = 0;
      for (const [old, row] of rename.direct) {
        if (usedOld.has(old.occId) || usedNew.has(row.path)) continue;
        usedOld.add(old.occId);
        usedNew.add(row.path);
        assignments.set(row.path, old.part);
        kept++;
      }
      renames.push({ from: rename.original, to: rename.to, kept });
    }
    olds = olds.filter(old => !usedOld.has(old.occId)).map(old => {
      const rename = accepted.find(item => old.segments.join('+').startsWith(item.from + '+'));
      return rename === undefined ? old : { ...old, segments: [...pathSegments(rename.to), ...old.segments.slice(pathSegments(rename.from).length)] };
    });
    news = news.filter(r => !usedNew.has(r.path));
  }
  ambiguous.sort((a, b) => compareCodePoints(JSON.stringify(a.from), JSON.stringify(b.from)));
  return { assignments, renames, ambiguous };
}

export function brepAgreement(a: BrepSignature, b: BrepSignature): boolean | null {
  const close = (x: number, y: number): boolean => Math.abs(x - y) <= BREP_EPSILON * Math.max(Math.abs(x), Math.abs(y), 1e-12);
  if (!close(a.volume, b.volume) || !close(a.area, b.area) || !a.moments.every((v, axis) => close(v, b.moments[axis] ?? NaN))) return false;
  return a.chirality === 0 || b.chirality === 0 ? null : a.chirality === b.chirality;
}

export function brepSignatures(contract: unknown): Map<string, BrepSignature> {
  const out = new Map<string, BrepSignature>();
  const components = isObject(contract) && isObject(contract.components) ? contract.components : null;
  if (!components) return out;
  for (const comp of objectKeys(components)) {
    const entry = components[comp], brep = isObject(entry) ? entry.brep : null;
    if (!isObject(brep) || !Array.isArray(brep.moments)) continue;
    const moments = brep.moments.map(numberValueOf);
    if (moments.length === 3 && [brep.volume, brep.area, brep.chirality].every(isNumber)) {
      out.set(comp, { volume: numberValueOf(brep.volume), area: numberValueOf(brep.area), moments: [at(moments, 0), at(moments, 1), at(moments, 2)], chirality: numberValueOf(brep.chirality) });
    }
  }
  return out;
}

export function confirmationsFrom(document: unknown): { carry: Map<string, string>; release: Set<string> } {
  const carry = new Map<string, string>(), release = new Set<string>();
  for (const row of isObject(document) && Array.isArray(document.carry) ? document.carry : []) if (isObject(row) && isFilled(row.path) && isFilled(row.occId)) carry.set(storedText(row.path), storedText(row.occId));
  for (const row of isObject(document) && Array.isArray(document.release) ? document.release : []) if (isObject(row) && isFilled(row.occId)) release.add(storedText(row.occId));
  return { carry, release };
}

export function fusionPathsFromSidecar(occurrences: Dict[], sidecar: unknown): Map<string, FusionOccurrence> {
  const rows = new Map<string, string>(), repeated = new Set<string>();
  for (const row of isObject(sidecar) && Array.isArray(sidecar.occurrences) ? sidecar.occurrences : []) {
    if (!isObject(row) || !isFilled(row.path)) continue;
    const key = storedText(row.path);
    if (rows.has(key)) repeated.add(key);
    rows.set(key, filledText(row.component));
  }
  for (const key of repeated) rows.delete(key);
  const out = new Map<string, FusionOccurrence>();
  for (const occ of occurrences) {
    const occPath = rowText(occ, 'path');
    const below = pathSegments(occPath).slice(1).join('+');
    const comp = rows.get(below);
    if (below && comp !== undefined) out.set(occPath, { path: below, component: comp });
  }
  return out;
}

export function oldFusionPaths(identity: unknown): Map<string, FusionOccurrence> {
  const out = new Map<string, FusionOccurrence>();
  const occurrences = isObject(identity) && isObject(identity.occurrences) ? identity.occurrences : null;
  if (!occurrences) return out;
  const count = new Map<string, number>();
  for (const occId of objectKeys(occurrences)) {
    const row = occurrences[occId];
    if (isObject(row) && isFilled(row.path)) count.set(storedText(row.path), (count.get(storedText(row.path)) ?? 0) + 1);
  }
  for (const occId of objectKeys(occurrences)) {
    const row = occurrences[occId];
    if (isObject(row) && isFilled(row.path) && count.get(storedText(row.path)) === 1) out.set(occId, { path: storedText(row.path), component: filledText(row.name) });
  }
  return out;
}

function fusionAssignments(occurrences: Dict[], options: BuildOptions, oldManifest: unknown, reservedOld: Set<string>, reservedNew: Set<string>, conflict: Conflict): Map<string, Dict> {
  const assignments = new Map<string, Dict>();
  const fusionPaths = options.fusionPaths;
  const oldPaths = options.oldFusionPaths;
  if (!fusionPaths?.size || !oldPaths?.size) return assignments;
  const oldByPath = new Map<string, Dict[]>(), newByPath = new Map<string, Dict[]>();
  for (const part of manifestParts(oldManifest)) {
    const occId = filledText(part.occId), fusion = oldPaths.get(occId);
    if (occId && fusion && !reservedOld.has(occId)) pushTo(oldByPath, fusion.path, part);
  }
  for (const occ of occurrences) {
    const occPath = rowText(occ, 'path'), fusion = fusionPaths.get(occPath);
    if (fusion && !reservedNew.has(occPath)) pushTo(newByPath, fusion.path, occ);
  }
  for (const [fp, rows] of newByPath) {
    const olds = oldByPath.get(fp) ?? [];
    const [row] = rows;
    const [old] = olds;
    if (rows.length === 1 && olds.length === 1 && row !== undefined && old !== undefined && !conflict(row, old)) assignments.set(rowText(row, 'path'), old);
  }
  return assignments;
}

const fusionPair = (options: BuildOptions, occ: Dict, part: Dict): [string, string] =>
  [options.fusionPaths?.get(rowText(occ, 'path'))?.component ?? '', options.oldFusionPaths?.get(filledText(part.occId))?.component ?? ''];
const plainComponent = (comp: unknown): string => {
  const name = trimText(filledText(comp));
  if (name.includes('__')) return '';
  const base = name.replace(/(?::\d+)+$/, '');
  return /[\p{L}\p{N}]/u.test(base) ? base : '';
};

export function buildManifest(datasetId: string, occurrences: Dict[], identities: unknown, compObjMap: unknown, options: BuildOptions = {}): [Dict, Dict] {
  const oldManifest = options.oldManifest ?? null, remapDistanceMm = options.remapDistanceMm ?? 25.0;
  const exact = new Map<string, Dict[]>(), byGeom = new Map<string, Dict[]>();
  for (const part of manifestParts(oldManifest)) {
    const g = filledText(part.geomId);
    if (g && isFilled(part.occId)) {
      pushTo(exact, JSON.stringify([partSource(part), g]), part);
      pushTo(byGeom, g, part);
    }
  }
  const ordered = [...occurrences].sort((a, b) => compareCodePoints(rowText(a, 'path'), rowText(b, 'path')));
  const exactAssignments = new Map<string, Dict>(), confirmed = new Map<string, Dict>();
  const reservedOld = new Set<string>(), reservedNew = new Set<string>();
  const unapplied: { path: string; occId: string; reason: string }[] = [];
  const oldById = new Map(manifestParts(oldManifest).map(p => [filledText(p.occId), p]));
  const newByPath = new Map(ordered.map(r => [rowText(r, 'path'), r]));
  const oldIdSet = new Set(oldById.keys());
  oldIdSet.delete('');
  const conflict: Conflict = (occ, part) => {
    const [n, o] = fusionPair(options, occ, part);
    return Boolean(n && o && n !== o);
  };
  const released: string[] = [], unappliedReleases: { occId: string; reason: string }[] = [];
  for (const occId of [...(options.releasedOccurrences ?? new Set<string>())].sort(compareCodePoints)) {
    if (oldById.has(occId)) {
      released.push(occId);
      reservedOld.add(occId);
    }
    else unappliedReleases.push({ occId, reason: 'the old occurrence is not in the project' });
  }
  for (const [newPath, occId] of options.confirmedRenames ?? new Map<string, string>()) {
    const old = oldById.get(occId), row = newByPath.get(newPath);
    const reason = old === undefined ? 'the old occurrence is not in the project'
      : row === undefined ? 'the import has no occurrence at that path'
        : released.includes(occId) ? 'the old occurrence is released'
          : reservedOld.has(occId) || confirmed.has(newPath) ? 'another confirmation already carries one of them'
            : conflict(row, old) ? 'the occurrence sidecar shows a different component' : '';
    if (reason || old === undefined) {
      unapplied.push({ path: newPath, occId, reason });
      continue;
    }
    confirmed.set(newPath, old);
    reservedOld.add(occId);
    reservedNew.add(newPath);
  }
  for (const occ of ordered) {
    const comp = rowText(occ, 'comp');
    const occPath = rowText(occ, 'path');
    const g = geomHashOf(identities, comp);
    const geomId = g ? 'geo_' + g : '';
    if (confirmed.has(occPath)) continue;
    for (const c of exact.get(JSON.stringify([occPath, geomId])) ?? []) {
      const occId = filledText(c.occId);
      if (occId && !reservedOld.has(occId) && !conflict(occ, c)) {
        exactAssignments.set(occPath, c);
        reservedOld.add(occId);
        reservedNew.add(occPath);
        break;
      }
    }
  }
  const candidates = new Map<string, Map<string, RenameEvidence>>();
  const pathGuard = (tier: string): Conflict => (occ, part) => {
    if (conflict(occ, part)) return true;
    const [fn, fo] = fusionPair(options, occ, part);
    const wn = plainComponent(rowText(occ, 'comp')), wo = plainComponent(part.comp);
    if ((fn && fo && fn === fo) || !(wn && wo && wn !== wo)) return false;
    const comp = rowText(occ, 'comp');
    const brep = options.brep?.get(comp);
    const oldBrep = options.oldBrep?.get(filledText(part.comp));
    const agrees = filledText(part.geomId) === 'geo_' + geomHashOf(identities, comp) ? true : brep && oldBrep ? brepAgreement(brep, oldBrep) : null;
    if (agrees !== null) return !agrees;
    const occPath = rowText(occ, 'path');
    const listed = candidates.get(occPath) ?? new Map<string, RenameEvidence>();
    const occId = filledText(part.occId);
    if (!listed.has(occId)) {
      const evidence = !brep ? 'no B-rep signature for the new part' : !oldBrep ? 'no B-rep signature for the old part' : 'one B-rep shape whose handedness cannot be decided, so a mirrored part would read the same';
      listed.set(occId, { tier, oldPath: partSource(part), oldComp: filledText(part.comp), comp, evidence });
    }
    candidates.set(occPath, listed);
    return true;
  };
  const claim = (assigned: Map<string, Dict>): Map<string, Dict> => {
    for (const [p, part] of assigned) {
      reservedNew.add(p);
      reservedOld.add(storedText(part.occId));
    }
    return assigned;
  };
  const byFusion = claim(fusionAssignments(ordered, options, oldManifest, reservedOld, reservedNew, pathGuard('fusion path')));
  const byPath = claim(pathAssignments(ordered, oldManifest, reservedOld, reservedNew, pathGuard('path')));
  const containers = containerAssignments(ordered, oldManifest, reservedOld, reservedNew, pathGuard('renamed container'));
  const byContainer = claim(containers.assignments);
  const usedOld = new Set<string>();
  const usedNew = new Set<string>();
  const parts: Dict[] = [];
  const objects = new Map<string, string>();
  const matches = { confirmed: 0, exact: 0, fusion: 0, path: 0, container: 0, geometry: 0, new: 0 };
  const tiers: [keyof typeof matches, Map<string, Dict>][] = [['confirmed', confirmed], ['exact', exactAssignments], ['fusion', byFusion], ['path', byPath], ['container', byContainer]];

  for (const occ of ordered) {
    const comp = rowText(occ, 'comp');
    const occPath = rowText(occ, 'path');
    const geomHash = geomHashOf(identities, comp);
    if (!geomHash) throw new InputError(`${occPath}: component ${show(comp)} has no geometry hash`);
    const geomId = 'geo_' + geomHash, componentId = 'cmp_' + geomHash;
    let old: Dict | null = null;
    for (const [tier, map] of tiers) {
      const hit = map.get(occPath);
      if (hit !== undefined) {
        old = hit;
        matches[tier]++;
        break;
      }
    }
    if (old === null) {
      const centre = isObject(occ) ? occ.c : null;
      const geomCandidates = (byGeom.get(geomId) ?? [])
        .filter(c => !usedOld.has(storedText(c.occId)) && !reservedOld.has(storedText(c.occId)) && !conflict(occ, c))
        .map(candidate => ({ candidate, distance: distance(centre, candidate.c), occId: storedText(candidate.occId) }))
        .sort((a, b) => (a.distance !== b.distance ? (a.distance < b.distance ? -1 : 1) : compareCodePoints(a.occId, b.occId)));
      if (geomCandidates[0] !== undefined && geomCandidates[0].distance <= remapDistanceMm) {
        old = geomCandidates[0].candidate;
        matches.geometry++;
      }
    }
    let occId: string;
    if (old !== null) {
      occId = storedText(old.occId);
      usedOld.add(occId);
    }
    else {
      occId = stableId('occ_', datasetId, geomId, occPath);
      for (let gen = 1; oldIdSet.has(occId); gen++) occId = stableId('occ_', datasetId, geomId, occPath, `generation ${gen}`);
      matches.new++;
    }
    if (usedNew.has(occId)) occId = stableId('occ_', datasetId, geomId, occPath, usedNew.size);
    usedNew.add(occId);
    const segments = occPath.split('+').filter(Boolean);
    const part: Dict = {
      occId, geomId, componentId, name: cleanLeaf(occPath, comp), comp,
      rel: segments.length > 1 ? segments.slice(1) : segments, path: occPath,
      m: roundedMatrix(isObject(occ) && Object.hasOwn(occ, 'm') ? occ.m : null),
      c: roundedCentroid(isObject(occ) && Object.hasOwn(occ, 'c') ? occ.c : null),
    };
    parts.push(part);
    objects.set(comp, 'components/' + filledText(isObject(compObjMap) && Object.hasOwn(compObjMap, comp) ? compObjMap[comp] : null));
    if (isObject(occ) && Object.hasOwn(occ, 'meshFrame')) {
      part.meshFrame = deepCopy(occ.meshFrame);
      meshFrameMatrix(part);
    }
  }
  const keptNew = new Map(parts.map(p => [filledText(p.path), filledText(p.occId)]));
  const renameCandidates = [...candidates.keys()].sort(compareCodePoints).flatMap(newPath => {
    const id = keptNew.get(newPath) ?? '';
    if (usedOld.has(id)) return [];
    const open = [...got(candidates, newPath)].filter(([occId]) => !usedOld.has(occId)).sort(([a], [b]) => compareCodePoints(a, b));
    return open.length ? [{ path: newPath, newOccId: id, candidates: open.map(([occId, ev]) => ({ occId, ...ev })) }] : [];
  });
  const manifest = objectFrom([[datasetId + ':1', {
    doc: datasetId, variant: datasetId,
    [OBJECTS_FIELD]: objectFrom([...objects.keys()].sort(compareCodePoints).map(c => [c, got(objects, c)] as const)),
    parts,
  }] as const]);
  const report: Dict = {
    schemaVersion: 1, dataset: datasetId, parts: parts.length, geometries: new Set(parts.map(p => p.geomId)).size,
    matchedExact: matches.exact,
    ...(options.fusionPaths?.size ? { matchedByFusionPath: matches.fusion } : {}),
    matchedByPath: matches.path,
    ...(containers.renames.length ? { matchedByContainerRename: matches.container, containerRenames: containers.renames } : {}),
    ...(containers.ambiguous.length ? { ambiguousContainerRenames: containers.ambiguous } : {}),
    ...(confirmed.size ? { confirmedRenames: [...confirmed.keys()].sort(compareCodePoints).map(k => ({ path: k, occId: filledText(got(confirmed, k).occId) })) } : {}),
    ...(unapplied.length ? { unappliedConfirmations: unapplied } : {}),
    ...(released.length ? { releasedOccurrences: released.map(occId => ({ occId, path: partSource(got(oldById, occId)) })) } : {}),
    ...(unappliedReleases.length ? { unappliedReleases } : {}),
    ...(renameCandidates.length ? { renameCandidates } : {}),
    matchedByGeometry: matches.geometry, newOccurrences: matches.new,
    orphanedOccurrences: [...oldIdSet].filter(id => !usedOld.has(id)).sort(compareCodePoints),
  };
  return [manifest, report];
}

export function writeProjectManifest(outputDir: string, datasetId: string, options: { oldManifestPath?: string | null } = {}): Dict {
  const occurrences = readJson(path.join(outputDir, 'occurrences.json')) as Dict[];
  const identities = readJson(path.join(outputDir, 'identities.json'));
  const compObjMap = readJson(path.join(outputDir, 'comp_obj_map.json'));
  const oldPath = options.oldManifestPath ?? null;
  const oldManifest = readJsonIf(oldPath ?? '');
  const fusionPaths = new Map<string, FusionOccurrence>();
  const storedFusion = readJsonIf(path.join(outputDir, FUSION_PATHS_FILE));
  if (isObject(storedFusion)) for (const key of objectKeys(storedFusion)) {
    const row = storedFusion[key];
    if (isObject(row)) fusionPaths.set(key, { path: filledText(row.path), component: filledText(row.component) });
  }
  const oldPaths = oldPath ? oldFusionPaths(readJsonIf(path.join(path.dirname(oldPath), 'fusion_identity.json'))) : new Map<string, FusionOccurrence>();
  const brep = brepSignatures(readJsonIf(path.join(outputDir, 'source_contract.json')));
  const oldBrep = oldPath ? brepSignatures(readJsonIf(path.join(path.dirname(oldPath), 'source_contract.json'))) : new Map<string, BrepSignature>();
  const decisions = confirmationsFrom(readJsonIf(path.join(outputDir, CONFIRMATIONS_FILE)));
  const [manifest, report] = buildManifest(datasetId, occurrences, identities, compObjMap, {
    oldManifest, fusionPaths, oldFusionPaths: oldPaths, brep, oldBrep, confirmedRenames: decisions.carry, releasedOccurrences: decisions.release,
  });
  const faceGroups = writeFaceGroups(outputDir, identities);
  fs.writeFileSync(path.join(outputDir, 'manifest.json'), dumpManifest(manifest), 'utf8');
  writeIndented(path.join(outputDir, 'identity_report.json'), report);
  return { ...report, faceGroups: Object.keys(faceGroups.groups as Dict).length };
}

export function componentObjects(entry: unknown): Map<string, string> {
  const objects = new Map<string, string>();
  if (!isObject(entry)) return objects;
  if (isObject(entry[OBJECTS_FIELD])) for (const c of objectKeys(entry[OBJECTS_FIELD])) objects.set(c, storedText(entry[OBJECTS_FIELD][c]));
  for (const part of isFilled(entry.parts) ? iterated(entry.parts) : []) {
    if (isObject(part) && isFilled(part.obj) && isFilled(part.comp)) {
      const comp = storedText(part.comp);
      if (!objects.has(comp)) objects.set(comp, storedText(part.obj));
    }
  }
  return objects;
}

export function objectPathFor(part: unknown, objects: Map<string, string>): string {
  if (!isObject(part)) return '';
  return isFilled(part.obj) ? storedText(part.obj) : objects.get(isFilled(part.comp) ? storedText(part.comp) : '') ?? '';
}

export function slimManifest(document: unknown): [unknown, SlimCounts] {
  const counts: SlimCounts = { parts: 0, sourcePath: 0, obj: 0, rounded: 0 };
  if (!isObject(document)) return [document, counts];
  const slimmed: [string, unknown][] = [];
  for (const entryId of objectKeys(document)) {
    const entry = document[entryId];
    if (!isObject(entry) || !Array.isArray(entry.parts)) {
      slimmed.push([entryId, entry]);
      continue;
    }
    const objects = componentObjects(entry);
    const parts: unknown[] = (entry.parts as unknown[]).map((part): unknown => {
      if (!isObject(part)) return part;
      counts.parts++;
      const trimmed = copyObject(part);
      if (Object.hasOwn(trimmed, 'sourcePath')) {
        const sp = trimmed.sourcePath;
        delete trimmed.sourcePath;
        if (sp !== null) {
          if (storedText(sp) !== filledText(trimmed.path)) setKey(trimmed, 'sourcePath', sp);
          else counts.sourcePath++;
        }
      }
      if (Object.hasOwn(trimmed, 'obj')) {
        const obj = trimmed.obj;
        delete trimmed.obj;
        if (obj !== null) counts.obj++;
      }
      const m = Object.hasOwn(trimmed, 'm') ? trimmed.m : null;
      const c = Object.hasOwn(trimmed, 'c') ? trimmed.c : null;
      setKey(trimmed, 'm', roundedMatrix(m));
      setKey(trimmed, 'c', roundedCentroid(c));
      if (!jsonEquals(trimmed.m, m) || !jsonEquals(trimmed.c, c)) counts.rounded++;
      return trimmed;
    });
    const rebuilt: [string, unknown][] = objectKeys(entry).filter(k => k !== 'parts' && k !== OBJECTS_FIELD).map(k => [k, entry[k]]);
    if (objects.size) rebuilt.push([OBJECTS_FIELD, objectFrom([...objects.keys()].sort(compareCodePoints).map(c => [c, got(objects, c)] as const))]);
    rebuilt.push(['parts', parts]);
    slimmed.push([entryId, objectFrom(rebuilt)]);
  }
  return [objectFrom(slimmed), counts];
}

export const dumpManifest = (document: unknown): string => dumps(document, { ensureAscii: false, separators: MANIFEST_SEPARATORS });

export function slimManifestFile(target: string, options: { check?: boolean } = {}): Dict {
  const existing = readText(target);
  const [document, counts] = slimManifest(parse(existing));
  const dumped = dumpManifest(document);
  const changed = dumped !== existing;
  if (changed && !options.check) fs.writeFileSync(target, dumped, 'utf8');
  return { path: pathAsPosix(target), before: Buffer.byteLength(existing, 'utf8'), after: Buffer.byteLength(dumped, 'utf8'), changed, ...counts };
}

export function main(argv: string[]): number {
  const parser = new CliParser('project_manifest.ts', 'Migrate a project manifest to the stored shape.');
  parser.option('--slim', { action: 'append', default: [], help: 'manifest.json to rewrite in place (repeatable)' });
  parser.option('--check', { action: 'store_true', help: 'report without writing' });
  const args = parser.parse(argv);
  const names = args.slim as string[];
  const check = Boolean(args.check);
  if (!names.length) {
    process.stderr.write('usage: project_manifest.ts [-h] [--slim MANIFEST] [--check]\nproject_manifest.ts: error: nothing to do: pass --slim <manifest.json>\n');
    return 2;
  }
  let stale = 0;
  for (const name of names) {
    const report = slimManifestFile(name, { check });
    const before = numberValueOf(report.before);
    const saved = before - numberValueOf(report.after);
    const state = report.changed ? (check ? 'stale' : 'written') : 'current';
    process.stdout.write(`${storedText(report.path)}: ${before} -> ${storedText(report.after)} bytes (-${saved}, ${toFixedHalfEven(100 * saved / before, 1)}%) ${state}; parts ${storedText(report.parts)}, sourcePath ${storedText(report.sourcePath)}, obj ${storedText(report.obj)}, rounded ${storedText(report.rounded)}\n`);
    stale += report.changed ? 1 : 0;
  }
  if (check && stale) {
    process.stderr.write(`${stale} manifest(s) not in the stored shape\n`);
    return 1;
  }
  return 0;
}

runCli(import.meta.url, main);
