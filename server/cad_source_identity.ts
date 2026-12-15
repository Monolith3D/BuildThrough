import fs from 'node:fs';
import path from 'node:path';

export interface CadSourceIdentity {
  station: string;
  row: string;
  path: string;
  stepPath?: string;
  corner?: string;
  version?: number;
  sha256?: string
}
export const NATIVE_LIBRARY_INDEX = 'native-library-sources.json';
export interface NativeCadLibrarySource {
  qualified: true;
  lineage: string;
  version: number;
  componentId: string;
  station: string;
  row: string;
  sha256: string;
  bodies: { bodyIndex: number; bodyToken: string; fingerprint: string }[];
}

const record = (v: unknown): Record<string, unknown> | null => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
const bodyKey = (b: Record<string, unknown>, captured: boolean): string => JSON.stringify(captured ? [b.bodyIndex, b.bodyToken, b.fingerprint] : [b.token, b.geomFingerprint]);
const ownerKey = (s: Record<string, unknown>): string => JSON.stringify([s.lineage, s.libraryVersion, s.componentId]);
const isValidLibrarySource = (s: Record<string, unknown> | null): s is Record<string, unknown> =>
  s?.qualified === true && typeof s.lineage === 'string' && !!s.lineage && typeof s.componentId === 'string' && !!s.componentId
  && Number.isSafeInteger(s.version) && Number(s.version) > 0 && typeof s.station === 'string' && /^native_[A-Za-z0-9_-]+$/.test(s.station)
  && typeof s.row === 'string' && s.row.length > 0 && typeof s.sha256 === 'string' && /^[a-f0-9]{64}$/.test(s.sha256)
  && Array.isArray(s.bodies) && s.bodies.length > 0;

export const hasConfiguredCadSources = (identity: unknown): boolean => {
  const sources = record(identity)?.sources;
  return Array.isArray(sources) && sources.some(v => record(v)?.importer === 'fusion_sync/configured-v1');
};
export const nativeCadLibraryIndexPath = (identity: unknown, sourceRoot: string): string | null => hasConfiguredCadSources(identity) ? path.join(sourceRoot, NATIVE_LIBRARY_INDEX) : null;

export function readNativeCadLibrarySources(file: string | null): NativeCadLibrarySource[] {
  if (file === null || !fs.existsSync(file)) return [];
  try {
    const index = record(JSON.parse(fs.readFileSync(file, 'utf8')));
    if (index?.schema !== 'studio-native-cad-library-sources-v1' || !Array.isArray(index.sources)) return [];
    return index.sources.filter((value): value is NativeCadLibrarySource => {
      const s = record(value);
      return isValidLibrarySource(s) && (s.bodies as unknown[]).every(b => {
        const body = record(b);
        return body !== null && Number.isSafeInteger(body.bodyIndex) && Number(body.bodyIndex) >= 0 && typeof body.bodyToken === 'string' && body.bodyToken.length > 0 && typeof body.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(body.fingerprint);
      });
    });
  } catch { return []; }
}

export function cadSourceOccurrences(identity: unknown, libraries: readonly NativeCadLibrarySource[] = []): Record<string, CadSourceIdentity> {
  const doc = record(identity), result = new Map<string, CadSourceIdentity>();
  for (const [id, value] of Object.entries(record(doc?.occurrences) ?? {})) {
    const s = record(value);
    if (s && typeof s.station === 'string' && s.station && typeof s.row === 'string' && s.row && typeof s.path === 'string' && s.path) {
      result.set(id, { station: s.station, row: s.row, path: s.path, ...(typeof s.stepPath === 'string' ? { stepPath: s.stepPath } : {}), ...(typeof s.corner === 'string' ? { corner: s.corner } : {}) });
    }
  }
  for (const [id, keys] of Object.entries(record(record(doc?.printerIdentity)?.capture) ?? {})) {
    if (result.has(id) || !Array.isArray(keys) || typeof keys[0] !== 'string') continue;
    const [station, row, corner, ...parts] = keys[0].split('|');
    const sourcePath = parts.join('|');
    if (station && row && corner !== undefined && sourcePath) result.set(id, { station, row, path: sourcePath, corner });
  }
  if (!libraries.length || !hasConfiguredCadSources(identity)) return Object.fromEntries(result);
  const sources = (doc?.sources as unknown[]).map(record).filter((row): row is Record<string, unknown> => row !== null && row.importer === 'fusion_sync/configured-v1');
  const rowNames = new Map<string, Set<string>>();
  for (const s of sources) if (typeof s.station === 'string' && typeof s.row === 'string') {
    const r = rowNames.get(s.station) ?? new Set<string>();
    r.add(s.row);
    rowNames.set(s.station, r);
  }
  const captures = new Map<string, Map<string, Record<string, unknown>[]>>();
  for (const s of sources) {
    if (typeof s.station !== 'string' || !Array.isArray(s.parts)) continue;
    const grouped = new Map<string, Record<string, unknown>[]>();
    for (const value of s.parts) {
      const body = record(record(value)?.source);
      if (!body || typeof body.path !== 'string') continue;
      const runtimePath = (rowNames.get(s.station)?.size ?? 0) > 1 ? s.station + '+' + body.path : body.path;
      const bodies = grouped.get(runtimePath) ?? [];
      bodies.push(body);
      grouped.set(runtimePath, bodies);
    }
    for (const [runtimePath, bodies] of grouped) {
      const candidates = captures.get(runtimePath) ?? new Map<string, Record<string, unknown>[]>();
      const unique = [...new Map(bodies.map(b => [bodyKey(b, true), b])).values()];
      candidates.set(JSON.stringify(unique.map(b => [ownerKey(b), bodyKey(b, true)]).sort()), unique);
      captures.set(runtimePath, candidates);
    }
  }
  const available = new Map<string, NativeCadLibrarySource>(), ambiguous = new Set<string>();
  for (const s of libraries) {
    if (!isValidLibrarySource(s as unknown as Record<string, unknown>)) continue;
    const key = JSON.stringify([s.lineage, s.version, s.componentId]);
    if (ambiguous.has(key)) continue;
    if (available.has(key) && JSON.stringify(available.get(key)) !== JSON.stringify(s)) {
      available.delete(key);
      ambiguous.add(key);
      continue;
    }
    available.set(key, s);
  }
  const components = record(doc?.components) ?? {};
  for (const [id, value] of Object.entries(record(doc?.occurrences) ?? {})) {
    if (result.has(id)) continue;
    const occ = record(value);
    if (!occ || typeof occ.path !== 'string' || typeof occ.componentId !== 'string') continue;
    const candidates = captures.get(occ.path);
    const bodies = candidates?.size === 1 ? [...candidates.values()][0] : undefined;
    const first = bodies?.[0];
    if (!first || !bodies || bodies.some(b => ownerKey(b) !== ownerKey(first))) continue;
    const comp = record(components[occ.componentId]);
    const renderBodies = Array.isArray(comp?.bodies) ? comp.bodies.map(record) : null;
    if (!renderBodies?.every(b => b !== null)) continue;
    if (JSON.stringify(renderBodies.map(b => bodyKey(b, false)).sort()) !== JSON.stringify(bodies.map(b => JSON.stringify([b.bodyToken, b.fingerprint])).sort())) continue;
    const library = available.get(ownerKey(first));
    if (!library || JSON.stringify(bodies.map(b => bodyKey(b, true)).sort()) !== JSON.stringify(library.bodies.map(b => bodyKey(b as unknown as Record<string, unknown>, true)).sort())) continue;
    result.set(id, { station: library.station, row: library.row, path: 'qualified-native-component', version: library.version, sha256: library.sha256 });
  }
  return Object.fromEntries(result);
}
