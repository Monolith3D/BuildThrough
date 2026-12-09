import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { meshFrameMatrix } from './placement.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { InputError, WrongTypeError } from '../server/errors.ts';
import { readText } from '../server/files.ts';
import { compareCodePoints, integerFrom, isFilled, isObject, jsonEquals, numberFrom, numberValueOf, show, storedText } from '../server/json_value.ts';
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

function roundValue(value: unknown, decimals: number): unknown {
  let number: number;
  try {
    number = numberFrom(value);
  } catch {
    return value;
  }
  return toFloat(roundHalfEven(number, decimals) + 0.0);
}

export function roundedMatrix(values: unknown): unknown {
  if (!Array.isArray(values) || values.length !== 16) return values;
  return values.map((value, index) => roundValue(value,
    ROTATION_INDEXES.has(index) ? ROTATION_DECIMALS : TRANSLATION_INDEXES.has(index) ? TRANSLATION_DECIMALS : CENTROID_DECIMALS));
}

export function roundedCentroid(values: unknown): unknown {
  if (!Array.isArray(values)) return values;
  return values.map(value => roundValue(value, CENTROID_DECIMALS));
}

function stableId(prefix: string, ...parts: unknown[]): string {
  const raw = parts.map(part => storedText(part)).join('\x1f');
  return prefix + crypto.createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 20);
}

export function fnv1a(value: string): string {
  let result = 0x811c9dc5;
  for (const byte of Buffer.from(value, 'utf8')) {
    result ^= byte;
    result = Math.imul(result, 0x01000193) >>> 0;
  }
  return result.toString(16).padStart(8, '0');
}

export function faceRanges(faces: readonly number[]): number[][] {
  const first = faces[0];
  if (first === undefined) return [];
  const ranges: number[][] = [];
  let start = first;
  let previous = start;
  for (const face of faces.slice(1)) {
    if (face === previous + 1) {
      previous = face;
      continue;
    }
    ranges.push([start, previous - start + 1]);
    start = previous = face;
  }
  ranges.push([start, previous - start + 1]);
  return ranges;
}

function readJson(target: string): unknown {
  return parse(readText(target));
}

function writeIndented(target: string, value: unknown): void {
  fs.writeFileSync(target, dumps(value, { indent: 2, ensureAscii: false }) + '\n', 'utf8');
}

function dictItems(value: unknown, what: string): [string, unknown][] {
  if (!isObject(value)) throw new WrongTypeError(`${what} is not an object`);
  return objectKeys(value).map(key => [key, value[key]]);
}

function iterated(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (isObject(value)) return objectKeys(value);
  if (typeof value === 'string') return [...value];
  throw new WrongTypeError('face group is not iterable');
}

function writeFaceGroups(outputDir: string, identities: unknown): Dict {
  const sourcePath = path.join(outputDir, 'face_groups.components.json');
  const source = fs.existsSync(sourcePath) ? readJson(sourcePath) : {};
  const components = isObject(source) ? source.components : {};
  const groups: Dict = {};
  const entries = isFilled(components) ? dictItems(components, 'face_groups.components.json components') : [];
  entries.sort((a, b) => compareCodePoints(a[0], b[0]));
  for (const [component, meshes] of entries) {
    const identity = isObject(identities) && Object.hasOwn(identities, component) ? identities[component] : null;
    const recorded = isObject(identity) ? identity.geomHash : null;
    const geomHash = storedText(isFilled(recorded) ? recorded : '');
    if (!geomHash) continue;
    const geometry = 'geo_' + geomHash;
    for (const meshRecord of Array.isArray(meshes) ? meshes : []) {
      if (!isObject(meshRecord)) throw new WrongTypeError('face group mesh record is not an object');
      const mesh = integerFrom(isFilled(meshRecord.mesh) ? meshRecord.mesh : 0);
      const faceLists = isFilled(meshRecord.groups) ? iterated(meshRecord.groups) : [];
      for (const faces of faceLists) {
        const unique = new Set<number>();
        for (const face of iterated(faces)) if ((typeof face === 'boolean' || Number.isInteger(face)) && numberValueOf(face) >= 0) unique.add(integerFrom(face));
        const normalized = [...unique].sort((a, b) => a - b);
        if (!normalized.length) continue;
        const groupId = 'fg_' + fnv1a(`${geometry}|${mesh}|${normalized.join(',')}`);
        setKey(groups, groupId, { geometry, mesh, ranges: faceRanges(normalized) });
      }
    }
  }
  const catalog = { format: 'monolith-face-groups-v1', groups };
  writeIndented(path.join(outputDir, 'face_groups.json'), catalog);
  return catalog;
}

function cleanLeaf(partPath: string, fallback: string): string {
  const leaf = (partPath || '').split('+').at(-1) || fallback;
  return trimText(leaf.replace(/(?::\p{Nd}+|#\p{Nd}+)(?=\n?$)/u, '')) || fallback;
}

export function manifestParts(manifest: unknown): Dict[] {
  if (!isObject(manifest)) return [];
  const out: Dict[] = [];
  for (const key of objectKeys(manifest)) {
    const entry = manifest[key];
    if (!isObject(entry)) continue;
    const parts = entry.parts;
    for (const part of isFilled(parts) ? iterated(parts) : []) if (isObject(part)) out.push(part);
  }
  return out;
}

function distance(a: unknown, b: unknown): number {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== 3 || b.length !== 3) return Infinity;
  return compensatedSum([0, 1, 2].map(index => (numberFrom(a[index]) - numberFrom(b[index])) ** 2)) ** 0.5;
}

function text(value: unknown): string {
  return storedText(isFilled(value) ? value : '');
}

function rowText(row: unknown, field: 'path' | 'comp'): string { return text(isObject(row) ? row[field] : null); }

function partSource(part: Dict): string {
  return text(isFilled(part.sourcePath) ? part.sourcePath : part.path);
}

function pushTo<T>(map: Map<string, T[]>, key: string, value: T): void {
  const rows = map.get(key);
  if (rows) rows.push(value);
  else map.set(key, [value]);
}

function oldIndexes(oldManifest: unknown): [Map<string, Dict[]>, Map<string, Dict[]>] {
  const exact = new Map<string, Dict[]>();
  const byGeom = new Map<string, Dict[]>();
  for (const part of manifestParts(oldManifest)) {
    const geomId = text(part.geomId);
    const sourcePath = partSource(part);
    if (geomId && isFilled(part.occId)) {
      pushTo(exact, JSON.stringify([sourcePath, geomId]), part);
      pushTo(byGeom, geomId, part);
    }
  }
  return [exact, byGeom];
}

export function pathSegments(value: unknown): string[] {
  return text(value).split('+').filter(segment => segment);
}

type Score = [number, number];

function compareScore(a: Score, b: Score): number {
  if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
  if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
  return 0;
}

function sameScore(a: Score, b: Score): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function minScore(scores: Score[]): Score {
  let best = at(scores, 0);
  for (const score of scores.slice(1)) if (compareScore(score, best) < 0) best = score;
  return best;
}

function pathAssignments(occurrences: Dict[], oldManifest: unknown, reservedOld: Set<string>, reservedNew: Set<string>, conflict: Conflict = () => false): Map<string, Dict> {
  const oldParts = manifestParts(oldManifest);
  const oldByPath = new Map<string, Dict[]>();
  const oldBySubpath = new Map<string, Dict[]>();
  for (const part of oldParts) {
    const occId = text(part.occId);
    const sourcePath = partSource(part);
    const segments = pathSegments(sourcePath);
    if (!occId || !segments.length || reservedOld.has(occId)) continue;
    pushTo(oldByPath, sourcePath, part);
    for (let start = 0; start < segments.length; start++) {
      for (let end = start + 1; end <= segments.length; end++) {
        if (start === 0 && end === segments.length) continue;
        pushTo(oldBySubpath, segments.slice(start, end).join('+'), part);
      }
    }
  }

  const oldRoots = new Set<string>();
  for (const part of oldParts) {
    const root = pathSegments(isFilled(part.sourcePath) ? part.sourcePath : part.path)[0];
    if (root !== undefined) oldRoots.add(root);
  }
  const newRoots = new Set<string>();
  for (const row of occurrences) {
    const root = pathSegments(rowText(row, 'path'))[0];
    if (root !== undefined) newRoots.add(root);
  }
  const renamedRoot = oldRoots.size === 1 && newRoots.size === 1 && [...oldRoots][0] !== [...newRoots][0];
  const newRoot = renamedRoot ? at([...newRoots], 0) : '';
  const oldByTail = new Map<string, Dict[]>();
  if (renamedRoot) {
    for (const part of oldParts) {
      const occId = text(part.occId);
      const segments = pathSegments(isFilled(part.sourcePath) ? part.sourcePath : part.path);
      if (occId && segments.length > 1 && !reservedOld.has(occId)) pushTo(oldByTail, segments.slice(1).join('+'), part);
    }
  }

  const under = new Map<string, number>();
  for (const occurrence of occurrences) {
    const segments = pathSegments(rowText(occurrence, 'path'));
    for (let end = 1; end < segments.length; end++) {
      const prefix = segments.slice(0, end).join('+');
      under.set(prefix, (under.get(prefix) ?? 0) + 1);
    }
  }
  const pairs: { score: Score; path: string; occId: string; part: Dict }[] = [];
  for (const occurrence of occurrences) {
    const occurrencePath = rowText(occurrence, 'path');
    const segments = pathSegments(occurrencePath);
    if (!segments.length || reservedNew.has(occurrencePath)) continue;
    const candidates = new Map<string, [number, Dict]>();
    const offer = (occId: string, delta: number, part: Dict): void => {
      if (conflict(occurrence, part)) return;
      const current = candidates.get(occId);
      if (current === undefined || delta < current[0]) candidates.set(occId, [delta, part]);
    };
    for (let start = 0; start < segments.length; start++) {
      for (let end = start + 1; end <= segments.length; end++) {
        if (end < segments.length && (under.get(segments.slice(0, end).join('+')) ?? 0) > 1) continue;
        const subpath = segments.slice(start, end).join('+');
        for (const part of oldByPath.get(subpath) ?? []) offer(storedText(part.occId), segments.length - (end - start), part);
      }
    }
    for (const part of oldBySubpath.get(occurrencePath) ?? []) {
      offer(storedText(part.occId), pathSegments(isFilled(part.sourcePath) ? part.sourcePath : part.path).length - segments.length, part);
    }
    if (renamedRoot && segments.length > 1 && segments[0] === newRoot) {
      for (const part of oldByTail.get(segments.slice(1).join('+')) ?? []) offer(storedText(part.occId), 2, part);
    }
    for (const [occId, [delta, part]] of candidates) {
      pairs.push({ score: [delta, roundHalfEven(distance(isObject(occurrence) ? occurrence.c : null, part.c), 9)], path: occurrencePath, occId, part });
    }
  }

  const byNew = new Map<string, Score[]>();
  const byOld = new Map<string, Score[]>();
  for (const pair of pairs) {
    pushTo(byNew, pair.path, pair.score);
    pushTo(byOld, pair.occId, pair.score);
  }
  const assignments = new Map<string, Dict>();
  pairs.sort((a, b) => compareScore(a.score, b.score) || compareCodePoints(a.path, b.path) || compareCodePoints(a.occId, b.occId));
  for (const pair of pairs) {
    const newScores = got(byNew, pair.path);
    const oldScores = got(byOld, pair.occId);
    const bestNew = minScore(newScores);
    const bestOld = minScore(oldScores);
    if (!sameScore(pair.score, bestNew) || !sameScore(pair.score, bestOld)) continue;
    if (newScores.filter(score => sameScore(score, bestNew)).length !== 1 || oldScores.filter(score => sameScore(score, bestOld)).length !== 1) continue;
    assignments.set(pair.path, pair.part);
  }
  return assignments;
}

interface ContainerRename { from: string; to: string; kept: number }
interface AmbiguousRename { from: string[]; to: string[]; parts: { path: string; candidates: string[] }[] }
interface ContainerMatches { assignments: Map<string, Dict>; renames: ContainerRename[]; ambiguous: AmbiguousRename[] }

const CONTAINER_EXPLAINS = 0.5;

function containerAssignments(occurrences: Dict[], oldManifest: unknown, reservedOld: Set<string>, reservedNew: Set<string>, conflict: Conflict = () => false): ContainerMatches {
  const allOld = manifestParts(oldManifest);
  const oldRoots = new Set(allOld.map(part => pathSegments(partSource(part))[0]).filter(root => root !== undefined));
  const newRoots = new Set(occurrences.map(row => pathSegments(rowText(row, 'path'))[0]).filter(root => root !== undefined));
  const newRoot = oldRoots.size === 1 && newRoots.size === 1 ? at([...newRoots], 0) : null;
  interface OldRow { part: Dict; occId: string; original: string[]; segments: string[] }
  let olds: OldRow[] = [];
  for (const part of allOld) {
    const occId = text(part.occId);
    const segments = pathSegments(partSource(part));
    if (!occId || reservedOld.has(occId) || segments.length < 3) continue;
    olds.push({ part, occId, original: segments, segments: newRoot === null ? segments : [newRoot, ...segments.slice(1)] });
  }
  interface NewRow { path: string; segments: string[]; occurrence: Dict }
  interface Pair { from: string; to: string; original: string; rows: [OldRow, NewRow][]; direct: [OldRow, NewRow][] }
  let news: NewRow[] = occurrences.map(row => ({ path: rowText(row, 'path'), segments: pathSegments(rowText(row, 'path')), occurrence: row }))
    .filter(row => row.segments.length >= 3 && !reservedNew.has(row.path));
  const span = (segments: string[], first: number, last: number): string =>
    JSON.stringify([segments.length, first, last, ...segments.slice(0, first), ...segments.slice(last + 1)]);
  const prefix = (segments: string[], depth: number): string => segments.slice(0, depth + 1).join('+');
  const assignments = new Map<string, Dict>();
  const renames: ContainerRename[] = [];
  let ambiguous: AmbiguousRename[] = [];
  for (;;) {
    const newBySpan = new Map<string, NewRow[]>();
    for (const row of news) {
      for (let first = 1; first < row.segments.length - 1; first++) {
        for (let last = first; last < row.segments.length - 1; last++) pushTo(newBySpan, span(row.segments, first, last), row);
      }
    }
    const pairs = new Map<string, Pair>();
    for (const old of olds) {
      for (let first = 1; first < old.segments.length - 1; first++) {
        for (let last = first; last < old.segments.length - 1; last++) {
          for (const row of newBySpan.get(span(old.segments, first, last)) ?? []) {
            if (row.segments[first] === old.segments[first] || row.segments[last] === old.segments[last]) continue;
            if (conflict(row.occurrence, old.part)) continue;
            const from = prefix(old.segments, first), to = prefix(row.segments, first);
            const key = JSON.stringify([from, to]);
            const pair = pairs.get(key) ?? { from, to, original: prefix(old.original, first), rows: [], direct: [] };
            pair.rows.push([old, row]);
            if (first === last) pair.direct.push([old, row]);
            pairs.set(key, pair);
          }
        }
      }
    }
    const beneath = (rows: { segments: string[] }[], container: string): number =>
      rows.filter(row => row.segments.join('+').startsWith(container + '+')).length;
    const explaining = [...pairs.values()].filter(pair =>
      pair.rows.length >= CONTAINER_EXPLAINS * Math.min(beneath(olds, pair.from), beneath(news, pair.to)));
    const byFrom = new Map<string, typeof explaining>(), byTo = new Map<string, typeof explaining>();
    for (const pair of explaining) {
      pushTo(byFrom, pair.from, pair);
      pushTo(byTo, pair.to, pair);
    }
    const accepted = explaining.filter(pair => got(byFrom, pair.from).length === 1 && got(byTo, pair.to).length === 1)
      .sort((a, b) => compareCodePoints(a.from, b.from));
    ambiguous = [];
    const refused = explaining.filter(pair => !accepted.includes(pair));
    const groups = new Map<string, Set<Pair>>();
    for (const candidate of refused) {
      const joined = refused.filter(other => other.from === candidate.from || other.to === candidate.to);
      const key = joined.map(other => JSON.stringify([other.from, other.to])).sort(compareCodePoints).join('|');
      groups.set(key, new Set(joined));
    }
    for (const group of groups.values()) {
      const parts = new Map<string, Set<string>>();
      for (const member of group) for (const [old, row] of member.rows) {
        const set = parts.get(row.path) ?? new Set<string>();
        set.add(old.occId);
        parts.set(row.path, set);
      }
      ambiguous.push({
        from: [...new Set([...group].map(member => member.original))].sort(compareCodePoints),
        to: [...new Set([...group].map(member => member.to))].sort(compareCodePoints),
        parts: [...parts.keys()].sort(compareCodePoints).map(key => ({ path: key, candidates: [...got(parts, key)].sort(compareCodePoints) })),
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
        kept += 1;
      }
      renames.push({ from: rename.original, to: rename.to, kept });
    }
    olds = olds.filter(old => !usedOld.has(old.occId)).map(old => {
      const rename = accepted.find(item => old.segments.join('+').startsWith(item.from + '+'));
      if (rename === undefined) return old;
      return { ...old, segments: [...pathSegments(rename.to), ...old.segments.slice(pathSegments(rename.from).length)] };
    });
    news = news.filter(row => !usedNew.has(row.path));
  }
  ambiguous.sort((a, b) => compareCodePoints(JSON.stringify(a.from), JSON.stringify(b.from)));
  return { assignments, renames, ambiguous };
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

export interface BrepSignature { volume: number; area: number; moments: [number, number, number]; chirality: number }

interface RenameEvidence { tier: string; oldPath: string; oldComp: string; comp: string; evidence: string }

const BREP_EPSILON = 1e-6;

export function brepAgreement(a: BrepSignature, b: BrepSignature): boolean | null {
  const close = (x: number, y: number): boolean => Math.abs(x - y) <= BREP_EPSILON * Math.max(Math.abs(x), Math.abs(y), 1e-12);
  const same = close(a.volume, b.volume) && close(a.area, b.area) && a.moments.every((value, axis) => close(value, b.moments[axis] ?? NaN));
  if (!same) return false;
  if (a.chirality === 0 || b.chirality === 0) return null;
  return a.chirality === b.chirality;
}

export function brepSignatures(contract: unknown): Map<string, BrepSignature> {
  const out = new Map<string, BrepSignature>();
  const components = isObject(contract) ? contract.components : null;
  for (const comp of isObject(components) ? objectKeys(components) : []) {
    const entry = (components as Dict)[comp];
    const brep = isObject(entry) ? entry.brep : null;
    if (!isObject(brep) || !Array.isArray(brep.moments)) continue;
    const moments = (brep.moments as unknown[]).map(value => numberValueOf(value));
    if (moments.length !== 3 || ![brep.volume, brep.area, brep.chirality].every(isNumber)) continue;
    out.set(comp, { volume: numberValueOf(brep.volume), area: numberValueOf(brep.area), moments: [moments[0] ?? NaN, moments[1] ?? NaN, moments[2] ?? NaN], chirality: numberValueOf(brep.chirality) });
  }
  return out;
}

interface FusionOccurrence { path: string; component: string }

export const CONFIRMATIONS_FILE = 'identity_confirmations.json';

interface Confirmations { carry: Map<string, string>; release: Set<string> }

export function confirmationsFrom(document: unknown): Confirmations {
  const carry = new Map<string, string>(), release = new Set<string>();
  for (const row of isObject(document) && Array.isArray(document.carry) ? (document.carry as unknown[]) : []) {
    if (isObject(row) && isFilled(row.path) && isFilled(row.occId)) carry.set(storedText(row.path), storedText(row.occId));
  }
  for (const row of isObject(document) && Array.isArray(document.release) ? (document.release as unknown[]) : []) {
    if (isObject(row) && isFilled(row.occId)) release.add(storedText(row.occId));
  }
  return { carry, release };
}

export const FUSION_PATHS_FILE = 'fusion_paths.json';

export function fusionPathsFromSidecar(occurrences: Dict[], sidecar: unknown): Map<string, FusionOccurrence> {
  const rows = new Map<string, string>();
  const repeated = new Set<string>();
  for (const row of isObject(sidecar) && Array.isArray(sidecar.occurrences) ? (sidecar.occurrences as unknown[]) : []) {
    if (!isObject(row) || !isFilled(row.path)) continue;
    if (rows.has(storedText(row.path))) repeated.add(storedText(row.path));
    rows.set(storedText(row.path), text(row.component));
  }
  for (const key of repeated) rows.delete(key);
  const out = new Map<string, FusionOccurrence>();
  for (const occurrence of occurrences) {
    const occurrencePath = rowText(occurrence, 'path');
    const below = pathSegments(occurrencePath).slice(1).join('+');
    const component = rows.get(below);
    if (below && component !== undefined) out.set(occurrencePath, { path: below, component });
  }
  return out;
}

export function oldFusionPaths(identity: unknown): Map<string, FusionOccurrence> {
  const out = new Map<string, FusionOccurrence>();
  const occurrences = isObject(identity) ? identity.occurrences : null;
  if (!isObject(occurrences)) return out;
  const count = new Map<string, number>();
  for (const occId of objectKeys(occurrences)) {
    const row = occurrences[occId];
    if (isObject(row) && isFilled(row.path)) count.set(storedText(row.path), (count.get(storedText(row.path)) ?? 0) + 1);
  }
  for (const occId of objectKeys(occurrences)) {
    const row = occurrences[occId];
    if (isObject(row) && isFilled(row.path) && count.get(storedText(row.path)) === 1) out.set(occId, { path: storedText(row.path), component: text(row.name) });
  }
  return out;
}

function fusionAssignments(occurrences: Dict[], options: BuildOptions, oldManifest: unknown, reservedOld: Set<string>, reservedNew: Set<string>, conflict: Conflict): Map<string, Dict> {
  const assignments = new Map<string, Dict>();
  const fusionPaths = options.fusionPaths, oldPaths = options.oldFusionPaths;
  if (!fusionPaths?.size || !oldPaths?.size) return assignments;
  const oldByPath = new Map<string, Dict[]>();
  for (const part of manifestParts(oldManifest)) {
    const occId = text(part.occId);
    const fusion = oldPaths.get(occId);
    if (occId && fusion && !reservedOld.has(occId)) pushTo(oldByPath, fusion.path, part);
  }
  const newByPath = new Map<string, Dict[]>();
  for (const occurrence of occurrences) {
    const occurrencePath = rowText(occurrence, 'path');
    const fusion = fusionPaths.get(occurrencePath);
    if (fusion && !reservedNew.has(occurrencePath)) pushTo(newByPath, fusion.path, occurrence);
  }
  for (const [fusionPath, rows] of newByPath) {
    const olds = oldByPath.get(fusionPath) ?? [];
    const row = rows[0], old = olds[0];
    if (rows.length !== 1 || olds.length !== 1 || row === undefined || old === undefined) continue;
    if (conflict(row, old)) continue;
    assignments.set(rowText(row, 'path'), old);
  }
  return assignments;
}

type Conflict = (occurrence: Dict, part: Dict) => boolean;

function componentConflict(options: BuildOptions, occurrence: Dict, part: Dict): boolean {
  const newer = options.fusionPaths?.get(rowText(occurrence, 'path'))?.component ?? '';
  const older = options.oldFusionPaths?.get(text(part.occId))?.component ?? '';
  return Boolean(newer && older && newer !== older);
}

function componentAgreement(options: BuildOptions, occurrence: Dict, part: Dict): boolean {
  const newer = options.fusionPaths?.get(rowText(occurrence, 'path'))?.component ?? '';
  const older = options.oldFusionPaths?.get(text(part.occId))?.component ?? '';
  return Boolean(newer && older && newer === older);
}

function plainComponent(comp: unknown): string {
  const name = trimText(text(comp));
  if (name.includes('__')) return '';
  const base = name.replace(/(?::\d+)+$/, '');
  return /[\p{L}\p{N}]/u.test(base) ? base : '';
}

function weakComponentConflict(occurrence: Dict, part: Dict): boolean {
  const newer = plainComponent(rowText(occurrence, 'comp')), older = plainComponent(part.comp);
  return Boolean(newer && older && newer !== older);
}

function geomHashOf(identities: unknown, comp: string): string {
  const identity = isObject(identities) && Object.hasOwn(identities, comp) ? identities[comp] : null;
  return text(isObject(identity) ? identity.geomHash : '');
}

export function buildManifest(datasetId: string, occurrences: Dict[], identities: unknown, compObjMap: unknown, options: BuildOptions = {}): [Dict, Dict] {
  const oldManifest = options.oldManifest ?? null;
  const remapDistanceMm = options.remapDistanceMm ?? 25.0;
  const [exact, byGeom] = oldIndexes(oldManifest);
  const orderedOccurrences = [...occurrences].sort((a, b) => compareCodePoints(rowText(a, 'path'), rowText(b, 'path')));
  const exactAssignments = new Map<string, Dict>();
  const reservedOld = new Set<string>();
  const confirmed = new Map<string, Dict>();
  const unapplied: { path: string; occId: string; reason: string }[] = [];
  const oldById = new Map(manifestParts(oldManifest).map(part => [text(part.occId), part]));
  const newByPath = new Map(orderedOccurrences.map(row => [rowText(row, 'path'), row]));
  const oldIdSet = new Set(oldById.keys());
  oldIdSet.delete('');
  const released = [...(options.releasedOccurrences ?? new Set<string>())].sort(compareCodePoints).filter(occId => oldById.has(occId));
  const unappliedReleases = [...(options.releasedOccurrences ?? new Set<string>())].sort(compareCodePoints).filter(occId => !oldById.has(occId))
    .map(occId => ({ occId, reason: 'the old occurrence is not in the project' }));
  for (const occId of released) reservedOld.add(occId);
  for (const [newPath, occId] of options.confirmedRenames ?? new Map<string, string>()) {
    const old = oldById.get(occId), row = newByPath.get(newPath);
    let reason = '';
    if (old === undefined) reason = 'the old occurrence is not in the project';
    else if (row === undefined) reason = 'the import has no occurrence at that path';
    else if (released.includes(occId)) reason = 'the old occurrence is released';
    else if (reservedOld.has(occId) || confirmed.has(newPath)) reason = 'another confirmation already carries one of them';
    else if (componentConflict(options, row, old)) reason = 'the occurrence sidecar shows a different component';
    if (reason || old === undefined) {
      unapplied.push({ path: newPath, occId, reason });
      continue;
    }
    confirmed.set(newPath, old);
    reservedOld.add(occId);
  }
  for (const occurrence of orderedOccurrences) {
    const comp = rowText(occurrence, 'comp');
    const occurrencePath = rowText(occurrence, 'path');
    const geomHash = geomHashOf(identities, comp);
    const geomId = geomHash ? 'geo_' + geomHash : '';
    if (confirmed.has(occurrencePath)) continue;
    for (const candidate of exact.get(JSON.stringify([occurrencePath, geomId])) ?? []) {
      const occId = text(candidate.occId);
      if (occId && !reservedOld.has(occId) && !componentConflict(options, occurrence, candidate)) {
        exactAssignments.set(occurrencePath, candidate);
        reservedOld.add(occId);
        break;
      }
    }
  }
  const conflict: Conflict = (occurrence, part) => componentConflict(options, occurrence, part);
  const candidates = new Map<string, Map<string, RenameEvidence>>();
  const geometryAgrees = (occurrence: Dict, part: Dict): boolean | null => {
    const comp = rowText(occurrence, 'comp');
    if (text(part.geomId) === 'geo_' + geomHashOf(identities, comp)) return true;
    const brep = options.brep?.get(comp), oldBrep = options.oldBrep?.get(text(part.comp));
    return brep !== undefined && oldBrep !== undefined ? brepAgreement(brep, oldBrep) : null;
  };
  const undecided = (occurrence: Dict, part: Dict): string => {
    const brep = options.brep?.get(rowText(occurrence, 'comp')), oldBrep = options.oldBrep?.get(text(part.comp));
    if (brep === undefined) return 'no B-rep signature for the new part';
    if (oldBrep === undefined) return 'no B-rep signature for the old part';
    return 'one B-rep shape whose handedness cannot be decided, so a mirrored part would read the same';
  };
  const pathGuard = (tier: string): Conflict => (occurrence, part) => {
    if (conflict(occurrence, part)) return true;
    if (componentAgreement(options, occurrence, part) || !weakComponentConflict(occurrence, part)) return false;
    const agrees = geometryAgrees(occurrence, part);
    if (agrees !== null) return !agrees;
    const occurrencePath = rowText(occurrence, 'path');
    const listed = candidates.get(occurrencePath) ?? new Map<string, RenameEvidence>();
    if (!listed.has(text(part.occId))) {
      listed.set(text(part.occId), { tier, oldPath: partSource(part), oldComp: text(part.comp), comp: rowText(occurrence, 'comp'),
        evidence: undecided(occurrence, part) });
    }
    candidates.set(occurrencePath, listed);
    return true;
  };
  const byFusion = fusionAssignments(orderedOccurrences, options, oldManifest, reservedOld, new Set([...confirmed.keys(), ...exactAssignments.keys()]), pathGuard('fusion path'));
  for (const part of byFusion.values()) reservedOld.add(storedText(part.occId));
  const byPath = pathAssignments(orderedOccurrences, oldManifest, reservedOld, new Set([...confirmed.keys(), ...exactAssignments.keys(), ...byFusion.keys()]), pathGuard('path'));
  for (const part of byPath.values()) reservedOld.add(storedText(part.occId));
  const containers = containerAssignments(orderedOccurrences, oldManifest, reservedOld,
    new Set([...confirmed.keys(), ...exactAssignments.keys(), ...byFusion.keys(), ...byPath.keys()]), pathGuard('renamed container'));
  const byContainer = containers.assignments;
  for (const part of byContainer.values()) reservedOld.add(storedText(part.occId));
  const usedOld = new Set<string>();
  const usedNew = new Set<string>();
  const parts: Dict[] = [];
  const objects = new Map<string, string>();
  const matches = { confirmed: 0, exact: 0, fusion: 0, path: 0, container: 0, geometry: 0, new: 0 };

  for (const occurrence of orderedOccurrences) {
    const comp = rowText(occurrence, 'comp');
    const occurrencePath = rowText(occurrence, 'path');
    const geomHash = geomHashOf(identities, comp);
    if (!geomHash) throw new InputError(`${occurrencePath}: component ${show(comp)} has no geometry hash`);
    const geomId = 'geo_' + geomHash;
    const componentId = 'cmp_' + geomHash;
    let old: Dict | null = null;
    const confirmedOld = confirmed.get(occurrencePath);
    const exactOld = confirmedOld ?? exactAssignments.get(occurrencePath);
    const fusionOld = exactOld === undefined ? byFusion.get(occurrencePath) : undefined;
    const pathOld = exactOld === undefined && fusionOld === undefined ? byPath.get(occurrencePath) : undefined;
    const containerOld = exactOld === undefined && fusionOld === undefined && pathOld === undefined ? byContainer.get(occurrencePath) : undefined;
    if (confirmedOld !== undefined) {
      old = confirmedOld;
      matches.confirmed += 1;
    } else if (exactOld !== undefined) {
      old = exactOld;
      matches.exact += 1;
    } else if (fusionOld !== undefined) {
      old = fusionOld;
      matches.fusion += 1;
    } else if (pathOld !== undefined) {
      old = pathOld;
      matches.path += 1;
    } else if (containerOld !== undefined) {
      old = containerOld;
      matches.container += 1;
    }
    if (old === null) {
      const centre = isObject(occurrence) ? occurrence.c : null;
      const candidates = (byGeom.get(geomId) ?? [])
        .filter(candidate => !usedOld.has(storedText(candidate.occId)) && !reservedOld.has(storedText(candidate.occId)) && !conflict(occurrence, candidate))
        .map(candidate => ({ candidate, distance: distance(centre, candidate.c), occId: storedText(candidate.occId) }));
      candidates.sort((a, b) => (a.distance !== b.distance ? (a.distance < b.distance ? -1 : 1) : compareCodePoints(a.occId, b.occId)));
      const first = candidates[0];
      if (first !== undefined && first.distance <= remapDistanceMm) {
        old = first.candidate;
        matches.geometry += 1;
      }
    }
    let occId: string;
    if (old !== null) {
      occId = storedText(old.occId);
      usedOld.add(occId);
    } else {
      occId = stableId('occ_', datasetId, geomId, occurrencePath);
      for (let generation = 1; oldIdSet.has(occId); generation++) occId = stableId('occ_', datasetId, geomId, occurrencePath, `generation ${generation}`);
      matches.new += 1;
    }
    if (usedNew.has(occId)) occId = stableId('occ_', datasetId, geomId, occurrencePath, usedNew.size);
    usedNew.add(occId);
    const segments = occurrencePath.split('+').filter(segment => segment);
    const part: Dict = {
      occId,
      geomId,
      componentId,
      name: cleanLeaf(occurrencePath, comp),
      comp,
      rel: segments.length > 1 ? segments.slice(1) : segments,
      path: occurrencePath,
      m: roundedMatrix(isObject(occurrence) && Object.hasOwn(occurrence, 'm') ? occurrence.m : null),
      c: roundedCentroid(isObject(occurrence) && Object.hasOwn(occurrence, 'c') ? occurrence.c : null),
    };
    parts.push(part);
    objects.set(comp, 'components/' + text(isObject(compObjMap) && Object.hasOwn(compObjMap, comp) ? compObjMap[comp] : null));
    if (isObject(occurrence) && Object.hasOwn(occurrence, 'meshFrame')) {
      part.meshFrame = deepCopy(occurrence.meshFrame);
      meshFrameMatrix(part);
    }
  }

  const keptNew = new Map(parts.map(part => [text(part.path), text(part.occId)]));
  const renameCandidates = [...candidates.keys()].sort(compareCodePoints).flatMap(newPath => {
    const id = keptNew.get(newPath) ?? '';
    if (usedOld.has(id)) return [];
    const open = [...got(candidates, newPath)].filter(([occId]) => !usedOld.has(occId)).sort(([a], [b]) => compareCodePoints(a, b));
    return open.length ? [{ path: newPath, newOccId: id, candidates: open.map(([occId, evidence]) => ({ occId, ...evidence })) }] : [];
  });
  const oldIds = new Set<string>();
  for (const part of manifestParts(oldManifest)) if (isFilled(part.occId)) oldIds.add(storedText(part.occId));
  const orphaned = [...oldIds].filter(occId => !usedOld.has(occId)).sort(compareCodePoints);
  const entryId = datasetId + ':1';
  const manifest = objectFrom([[entryId, {
    doc: datasetId,
    variant: datasetId,
    [OBJECTS_FIELD]: objectFrom([...objects.keys()].sort(compareCodePoints).map(comp => [comp, got(objects, comp)] as const)),
    parts,
  }] as const]);
  const report: Dict = {
    schemaVersion: 1,
    dataset: datasetId,
    parts: parts.length,
    geometries: new Set(parts.map(part => part.geomId)).size,
    matchedExact: matches.exact,
    ...(options.fusionPaths?.size ? { matchedByFusionPath: matches.fusion } : {}),
    matchedByPath: matches.path,
    ...(containers.renames.length ? { matchedByContainerRename: matches.container, containerRenames: containers.renames } : {}),
    ...(containers.ambiguous.length ? { ambiguousContainerRenames: containers.ambiguous } : {}),
    ...(confirmed.size ? { confirmedRenames: [...confirmed.keys()].sort(compareCodePoints).map(key => ({ path: key, occId: text(got(confirmed, key).occId) })) } : {}),
    ...(unapplied.length ? { unappliedConfirmations: unapplied } : {}),
    ...(released.length ? { releasedOccurrences: released.map(occId => ({ occId, path: partSource(got(oldById, occId)) })) } : {}),
    ...(unappliedReleases.length ? { unappliedReleases } : {}),
    ...(renameCandidates.length ? { renameCandidates } : {}),
    matchedByGeometry: matches.geometry,
    newOccurrences: matches.new,
    orphanedOccurrences: orphaned,
  };
  return [manifest, report];
}

export function writeProjectManifest(outputDir: string, datasetId: string, options: { oldManifestPath?: string | null } = {}): Dict {
  const occurrences = readJson(path.join(outputDir, 'occurrences.json')) as Dict[];
  const identities = readJson(path.join(outputDir, 'identities.json'));
  const compObjMap = readJson(path.join(outputDir, 'comp_obj_map.json'));
  let oldManifest: unknown = null;
  const oldPath = options.oldManifestPath ?? null;
  if (oldPath && fs.existsSync(oldPath)) oldManifest = readJson(oldPath);
  const fusionFile = path.join(outputDir, FUSION_PATHS_FILE);
  const fusionPaths = new Map<string, FusionOccurrence>();
  if (fs.existsSync(fusionFile)) {
    const stored = readJson(fusionFile);
    for (const key of isObject(stored) ? objectKeys(stored) : []) {
      const row = (stored as Dict)[key];
      if (isObject(row)) fusionPaths.set(key, { path: text(row.path), component: text(row.component) });
    }
  }
  const identityFile = oldPath ? path.join(path.dirname(oldPath), 'fusion_identity.json') : '';
  const oldPaths = identityFile && fs.existsSync(identityFile) ? oldFusionPaths(readJson(identityFile)) : new Map<string, FusionOccurrence>();
  const contractOf = (directory: string): unknown => {
    const target = path.join(directory, 'source_contract.json');
    return fs.existsSync(target) ? readJson(target) : null;
  };
  const brep = brepSignatures(contractOf(outputDir));
  const oldBrep = oldPath ? brepSignatures(contractOf(path.dirname(oldPath))) : new Map<string, BrepSignature>();
  const confirmationsFile = path.join(outputDir, CONFIRMATIONS_FILE);
  const decisions = fs.existsSync(confirmationsFile) ? confirmationsFrom(readJson(confirmationsFile)) : confirmationsFrom(null);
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
  const stored = entry[OBJECTS_FIELD];
  if (isObject(stored)) for (const comp of objectKeys(stored)) objects.set(comp, storedText(stored[comp]));
  const parts = entry.parts;
  for (const part of isFilled(parts) ? iterated(parts) : []) {
    if (isObject(part) && isFilled(part.obj) && isFilled(part.comp)) {
      const comp = storedText(part.comp);
      if (!objects.has(comp)) objects.set(comp, storedText(part.obj));
    }
  }
  return objects;
}

export function objectPathFor(part: unknown, objects: Map<string, string>): string {
  if (!isObject(part)) return '';
  const own = part.obj;
  if (isFilled(own)) return storedText(own);
  const comp = part.comp;
  return objects.get(isFilled(comp) ? storedText(comp) : '') ?? '';
}

export interface SlimCounts {
  parts: number;
  sourcePath: number;
  obj: number;
  rounded: number;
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
    const parts: unknown[] = [];
    for (const part of entry.parts as unknown[]) {
      if (!isObject(part)) {
        parts.push(part);
        continue;
      }
      counts.parts += 1;
      const trimmed = copyObject(part);
      if (Object.hasOwn(trimmed, 'sourcePath')) {
        const sourcePath = trimmed.sourcePath;
        delete trimmed.sourcePath;
        if (sourcePath !== null) {
          if (storedText(sourcePath) !== text(trimmed.path)) setKey(trimmed, 'sourcePath', sourcePath);
          else counts.sourcePath += 1;
        }
      }
      if (Object.hasOwn(trimmed, 'obj')) {
        const obj = trimmed.obj;
        delete trimmed.obj;
        if (obj !== null) counts.obj += 1;
      }
      const matrix = Object.hasOwn(trimmed, 'm') ? trimmed.m : null;
      const centroid = Object.hasOwn(trimmed, 'c') ? trimmed.c : null;
      setKey(trimmed, 'm', roundedMatrix(matrix));
      setKey(trimmed, 'c', roundedCentroid(centroid));
      if (!jsonEquals(trimmed.m, matrix) || !jsonEquals(trimmed.c, centroid)) counts.rounded += 1;
      parts.push(trimmed);
    }
    const rebuilt: [string, unknown][] = objectKeys(entry).filter(key => key !== 'parts' && key !== OBJECTS_FIELD).map(key => [key, entry[key]]);
    if (objects.size) rebuilt.push([OBJECTS_FIELD, objectFrom([...objects.keys()].sort(compareCodePoints).map(comp => [comp, got(objects, comp)] as const))]);
    rebuilt.push(['parts', parts]);
    slimmed.push([entryId, objectFrom(rebuilt)]);
  }
  return [objectFrom(slimmed), counts];
}

export function dumpManifest(document: unknown): string {
  return dumps(document, { ensureAscii: false, separators: MANIFEST_SEPARATORS });
}

function pathAsPosix(value: string): string {
  const slashed = value.replace(/\\/g, '/');
  const drive = /^[A-Za-z]:/.exec(slashed)?.[0] ?? '';
  const rest = slashed.slice(drive.length);
  const absolute = rest.startsWith('/');
  const joined = rest.split('/').filter(part => part !== '' && part !== '.').join('/');
  return drive + (absolute ? '/' : '') + (joined || (drive || absolute ? '' : '.'));
}

export function slimManifestFile(target: string, options: { check?: boolean } = {}): Dict {
  const existing = readText(target);
  const [document, counts] = slimManifest(parse(existing));
  const dumped = dumpManifest(document);
  const changed = dumped !== existing;
  if (changed && !options.check) fs.writeFileSync(target, dumped, 'utf8');
  return {
    path: pathAsPosix(target),
    before: Buffer.byteLength(existing, 'utf8'),
    after: Buffer.byteLength(dumped, 'utf8'),
    changed,
    ...counts,
  };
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
    process.stdout.write(`${storedText(report.path)}: ${before} -> ${storedText(report.after)} bytes `
      + `(-${saved}, ${toFixedHalfEven(100 * saved / before, 1)}%) ${state}; `
      + `parts ${storedText(report.parts)}, sourcePath ${storedText(report.sourcePath)}, `
      + `obj ${storedText(report.obj)}, rounded ${storedText(report.rounded)}\n`);
    stale += report.changed ? 1 : 0;
  }
  if (check && stale) {
    process.stderr.write(`${stale} manifest(s) not in the stored shape\n`);
    return 1;
  }
  return 0;
}

runCli(import.meta.url, main);
