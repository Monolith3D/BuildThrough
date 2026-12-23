import fs from 'node:fs';
import path from 'node:path';
import { InputError } from './errors.ts';
import { isFilled, manifestParts, storedText } from './json_value.ts';
import { JsonFloat, dumps, parseBytes, type JsonValue } from './storage_json.ts';
import { DIRECTIONAL_MINIMUM_MM, DIRECTIONAL_RADIUS_RATIO, SCREW_AXIS_MIN_SCORE, componentBaseName, extentsOf, headDirection, leadingRadius, partAxis, screwAxisCandidate, trailingEnd, type GeometryCatalog, type LocalMesh } from './studio_geometry_meshes.ts';
import { got } from './checked.ts';
import { datasetDocument } from './dataset_documents.ts';

export const ASSEMBLY_FACTS_FORMAT = 'monolith-assembly-facts-v1';
export const FASTENER_FACTS_FORMAT = 'monolith-fastener-facts-v1';
export const DIRECTIONAL_FACTS_FORMAT = 'monolith-directional-facts-v1';
const CONNECTIONS_FORMAT = 'monolith-connections-v1';

export type JsonRecord = { [key: string]: JsonValue };
export const isRecord = (value: unknown): value is JsonRecord => !!value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof JsonFloat);
export interface FastenerFact { axis: number[]; score: number; head: number[] | null }
interface DirectionalEntry { axis: number[]; trailing: number[] | null; leadingRadius?: number }

export const partFactsDir = (root: string, dataset: string): string => datasetDocument(root, dataset, 'joins');
export const factsFileOf = (root: string, dataset: string): string => path.join(partFactsDir(root, dataset), 'facts.json');
export const directionalFileOf = (root: string, dataset: string): string => path.join(partFactsDir(root, dataset), 'directional.json');

const unit = (v: readonly number[]): number[] | null => {
  const n = Math.hypot(...v);
  return n > 1e-12 && v.every(Number.isFinite) ? v.map(x => x / n) : null;
};
const plainNum = (value: unknown): number => value instanceof JsonFloat ? value.value : Number(value);
const round6 = (value: number): number => Math.round(value * 1e6) / 1e6 + 0;
const rounded = (v: readonly number[]): number[] => v.map(round6);

export function fastenerFact(vertices: Float64Array): FastenerFact | null {
  const measured = partAxis(vertices), local = ((measured?.local as unknown[] | undefined) ?? []).map(plainNum), axis = unit(local);
  if (measured === null || axis === null) return null;
  const head = headDirection(vertices, axis);
  return { axis: rounded(local), score: round6(plainNum(measured.score)), head: head && rounded(head) };
}

function directionalEntry(vertices: Float64Array): DirectionalEntry | null {
  const round = screwAxisCandidate(vertices);
  if (!round || plainNum(round.score) < SCREW_AXIS_MIN_SCORE) return null;
  const axis = (round.local as unknown[]).map(plainNum), trailing = trailingEnd(vertices, axis), leading = trailing && leadingRadius(vertices, axis);
  return { axis: rounded(axis), trailing: trailing && rounded(trailing), ...(leading !== null ? { leadingRadius: round6(leading) } : {}) };
}

export type SaidKind = 'fastener' | 'press-in' | 'neither';
interface KnownParts { manifest: unknown; facts: unknown; directional: unknown }
interface PartFactsOptions {
  dataset: string;
  factsDir: string;
  known: { manifestFile: string; factsDir: string };
  libraryFasteners?: ReadonlySet<string>;
  say?: (component: string) => SaidKind | null;
}
export interface WrittenPartFacts {
  factsFile: string;
  directionalFile: string;
  fasteners: number;
  directional: number;
  unmeasured: string[];
  unsaid: string[]
}

function readKnown(file: string, parse: (bytes: Buffer) => unknown = parseBytes): unknown {
  if (!fs.existsSync(file)) return null;
  try { return parse(fs.readFileSync(file)); }
  catch (error) { throw new InputError(`cannot read ${file}: ${error instanceof Error ? error.message : String(error)}`); }
}
const recordAt = (value: unknown, ...keys: string[]): JsonRecord => {
  let at: unknown = value;
  for (const key of keys) at = isRecord(at) ? at[key] : null;
  return isRecord(at) ? at : {};
};
const shortName = (component: string): string => component.split('__')[0] || component;
export const partNames = (component: string): string[] => [component, shortName(component)];
export function namesToSay(parts: GeometryCatalog['parts']): Map<string, string[]> {
  const shapes = new Map<string, Set<string>>(), names = new Map<string, Map<string, string>>();
  for (const part of parts) {
    const geomId = storedText(part.geomId), component = storedText(part.comp), short = shortName(component), shown = names.get(geomId) ?? new Map<string, string>(), first = shown.get(short);
    shapes.set(short, (shapes.get(short) ?? new Set()).add(geomId));
    names.set(geomId, shown.set(short, first !== undefined && first < component ? first : component));
  }
  return new Map([...names].map(([geomId, shown]) => [geomId, [...shown].map(([short, component]) => got(shapes, short).size > 1 ? component : short)]));
}
const isHeadless = (fact: unknown): boolean => typeof fact === 'object' && fact !== null && 'head' in fact && fact.head === null;
const roundAcross = (bounds: LocalMesh['bounds']): boolean => {
  const [a, b, c] = extentsOf(bounds) as [number, number, number], same = (x: number, y: number): boolean => Math.abs(x - y) <= 0.02 * Math.max(x, y);
  return same(a, b) || same(b, c) || same(a, c);
};

function readPartFacts(catalog: Pick<GeometryCatalog, 'entries' | 'parts'>, known: KnownParts, options: PartFactsOptions) {
  const priorFasteners = recordAt(known.facts, 'parts', 'fasteners', 'geometries'), priorDirectional = recordAt(known.directional, 'geometries');
  const geometryOf = new Map(manifestParts(known.manifest).map(part => [storedText(part.occId), storedText(part.geomId)]));
  const partsOf = new Map<string, { names: Set<string>; were: Set<string> }>();
  for (const part of catalog.parts) {
    const geomId = storedText(part.geomId), row = partsOf.get(geomId) ?? { names: new Set<string>(), were: new Set<string>() }, was = geometryOf.get(storedText(part.occId));
    row.names.add(storedText(part.comp));
    if (was !== undefined) row.were.add(was);
    partsOf.set(geomId, row);
  }
  const fasteners: Record<string, unknown> = {}, directional: Record<string, unknown> = {}, unmeasured: string[] = [], unsaid: string[] = [], sayable = namesToSay(catalog.parts);
  for (const geomId of [...partsOf.keys()].sort()) {
    const { names: found, were } = got(partsOf, geomId), names = [...found].sort(), { vertices, bounds } = got(catalog.entries, geomId);
    const said = names.map(name => options.say?.(name) ?? null).find(kind => kind !== null) ?? null;
    const isNew = known.facts === null || !were.size, kind = said ?? (isNew && names.some(name => options.libraryFasteners?.has(name)) ? 'fastener' : null);
    const kept = (entries: JsonRecord): boolean => said === null && [geomId, ...were].some(id => id in entries);
    const factOf = <T>(entries: JsonRecord, measure: () => T): T | JsonValue => entries[geomId] ?? (said === null && geomId in entries ? null : measure());
    const fastens = kind === 'fastener' || kept(priorFasteners), fact = fastens ? factOf(priorFasteners, () => fastenerFact(vertices)) : null;
    const insert = isHeadless(fact) && (kind === 'fastener' || ![geomId, ...were].some(id => isRecord(priorFasteners[id]))), pressesIn = kind === 'press-in' || kept(priorDirectional);
    const turned = pressesIn || insert ? factOf(priorDirectional, () => directionalEntry(vertices)) as DirectionalEntry | null : null;
    if (fastens) fasteners[geomId] = fact;
    if (pressesIn || turned?.trailing) directional[geomId] = turned;
    if (fastens ? !fact : pressesIn && !turned) unmeasured.push(...got(sayable, geomId));
    if ((isNew || options.say) && kind === null && !fastens && !pressesIn && roundAcross(bounds) && directionalEntry(vertices)) unsaid.push(...got(sayable, geomId));
  }
  return { fasteners, directional, unmeasured: unmeasured.sort(), unsaid: unsaid.sort() };
}

export function libraryFasteners(importMetaFile: string): ReadonlySet<string> {
  const materials = recordAt(readKnown(importMetaFile), 'product_materials');
  return new Set(Object.keys(materials).filter(comp => recordAt(materials, comp)['library_kind'] === 'fastener'));
}

export function writePartFacts(catalog: Pick<GeometryCatalog, 'entries' | 'parts'>, options: PartFactsOptions): WrittenPartFacts {
  const { dataset, factsDir, known: at } = options;
  const known = { manifest: readKnown(at.manifestFile), facts: readKnown(path.join(at.factsDir, 'facts.json')), directional: readKnown(path.join(at.factsDir, 'directional.json'), bytes => JSON.parse(bytes.toString('utf8'))) };
  const read = readPartFacts(catalog, known, options), parts = recordAt(known.facts, 'parts'), connections = recordAt(known.facts, 'connections');
  const factsFile = path.join(factsDir, 'facts.json'), directionalFile = path.join(factsDir, 'directional.json');
  fs.mkdirSync(factsDir, { recursive: true });
  fs.writeFileSync(factsFile, dumps({
    format: ASSEMBLY_FACTS_FORMAT, dataset,
    connections: Object.keys(connections).length ? connections : { format: CONNECTIONS_FORMAT, dataset, rules: {}, connections: [] },
    parts: { seats: parts['seats'] ?? null, smartObjects: parts['smartObjects'] ?? null, fasteners: { format: FASTENER_FACTS_FORMAT, geometries: read.fasteners } },
  }, { indent: 2, ensureAscii: false }) + '\n');
  fs.writeFileSync(directionalFile, JSON.stringify({ format: DIRECTIONAL_FACTS_FORMAT, ratio: DIRECTIONAL_RADIUS_RATIO, minimumMm: DIRECTIONAL_MINIMUM_MM, geometries: read.directional }, null, 2) + '\n');
  return { factsFile, directionalFile, fasteners: Object.keys(read.fasteners).length, directional: Object.keys(read.directional).length, unmeasured: read.unmeasured, unsaid: read.unsaid };
}

export function partFactsLines(dataset: string, facts: Omit<WrittenPartFacts, 'factsFile' | 'directionalFile'>): string[] {
  return [
    `part facts: ${facts.fasteners} fasteners, ${facts.directional} parts that go in one end first`,
    ...(facts.unmeasured.length ? [`kept, but their shape shows no axis: ${facts.unmeasured.join(', ')}`] : []),
    ...(facts.unsaid.length ? [`round parts the project says nothing about: ${facts.unsaid.join(', ')}`, `  say it with: node scripts/part_facts.ts ${dataset} --fastener "<part>" (or --press-in for a bearing or bushing)`] : []),
  ];
}

export const DEFLECTION_FORMAT = 'monolith-part-deflection-v1', DEFLECTION_FILE = 'part_deflection.json';
export type Deflection = 'flexure' | 'spring';
export type DeflectionPartner = string | { pattern: string; maxMm: number };
export const deflectionPattern = (partner: DeflectionPartner): string => typeof partner === 'string' ? partner : partner.pattern;
export interface DeflectionFact { kind: Deflection; into: readonly DeflectionPartner[] | null; maxMm?: number }
export interface DeflectionDeclaration {
  component: string;
  deflects: Deflection;
  into: readonly DeflectionPartner[] | null;
  reason: string;
  maxMm?: number
}
export const deflectionPathFor = (manifestPath: string): string => path.join(path.dirname(manifestPath), DEFLECTION_FILE);

export function readDeflections(bytes: Uint8Array | null | undefined): Map<string, DeflectionDeclaration> {
  const out = new Map<string, DeflectionDeclaration>();
  if (!bytes) return out;
  const doc = parseBytes(bytes);
  if (!isRecord(doc) || doc['format'] !== DEFLECTION_FORMAT || !Array.isArray(doc['parts'])) throw new Error(`${DEFLECTION_FILE} is not a ${DEFLECTION_FORMAT} document with a parts list`);
  for (const entry of doc['parts']) {
    const rec = isRecord(entry) ? entry : null;
    const component = rec && isFilled(rec['component']) ? storedText(rec['component']) : '';
    const deflects = rec?.['deflects'];
    const reason = rec?.['reason'];
    const into = rec?.['into'];
    const maxMm = rec?.['maxMm'];
    if (maxMm !== undefined && (typeof maxMm !== 'number' || !Number.isFinite(maxMm) || maxMm <= 0)) throw new Error(`${DEFLECTION_FILE} maxMm must be a finite positive number`);
    const partners = Array.isArray(into) && into.length && into.every(p => typeof p === 'string' ? !!p : isRecord(p) && typeof p['pattern'] === 'string' && !!p['pattern'].trim() && typeof p['maxMm'] === 'number' && Number.isFinite(p['maxMm']) && p['maxMm'] > 0) ? [...into] as DeflectionPartner[] : null;
    if (!component || (deflects !== 'flexure' && deflects !== 'spring') || typeof reason !== 'string' || !reason.trim() || (into !== undefined && partners === null)) {
      throw new Error(`${DEFLECTION_FILE} entries name a component, deflects 'flexure' or 'spring', the components it deflects into (a list, optional) and a reason`);
    }
    if (out.has(component)) throw new Error(`${DEFLECTION_FILE} declares ${component} twice`);
    out.set(component, { component, deflects, into: partners?.every(p => typeof p === 'string') ? [...new Set(partners)].sort() : partners, reason, ...(maxMm !== undefined ? { maxMm } : {}) });
  }
  return out;
}

export function deflectionFact(names: readonly string[], declared: ReadonlyMap<string, DeflectionDeclaration>): DeflectionFact | null {
  for (const name of names) {
    const found = declared.get(componentBaseName(name));
    if (found !== undefined) return { kind: found.deflects, into: found.into, ...(found.maxMm !== undefined ? { maxMm: found.maxMm } : {}) };
  }
  return null;
}
export function deflectionMaxMm(fact: DeflectionFact, other: string): number | undefined {
  const bounds = fact.into?.flatMap(p => typeof p !== 'string' && p.pattern === componentBaseName(other) ? [p.maxMm] : []) ?? [];
  return bounds.length ? Math.min(...bounds) : fact.maxMm;
}
