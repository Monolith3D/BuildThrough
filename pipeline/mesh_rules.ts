import { roundHalfEven } from '../server/rounding.ts';

type Dict = Record<string, unknown>;

export const PART_LIBRARY_FORMAT = 'monolith-part-library-v1';
export const DIAGONAL_DIVISOR = 6400;
export const CHORD_CAP_MM = 0.01;
export const MESH_METHOD = `calculator:surfaceTolerance=min(bodyDiameter/${DIAGONAL_DIVISOR},${CHORD_CAP_MM}mm),maxNormalDeviation=0deg`;
const GEOMETRY_PART_LIBRARY = 'part-library';
export function chordToleranceMm(diagonalMm: number): number {
  if (!(roundHalfEven(diagonalMm, 3) > 0)) throw new Error('a body without a bounding box has no mesh tolerance');
  return Math.min(roundHalfEven(diagonalMm, 3) / DIAGONAL_DIVISOR, CHORD_CAP_MM);
}

const UNNAMED = /^(source[ _]color[ _]|unmapped$|default$|material[_ ]?\d*$)/i;

const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export function requiresPartLibrary(row: unknown): boolean {
  return isDict(row) && row['geometry'] === GEOMETRY_PART_LIBRARY;
}

export function partGlbProblems(doc: Dict, key: string): string[] {
  const out: string[] = [];
  const asset = doc['asset'], assetExtras = isDict(asset) ? asset['extras'] : undefined;
  const extras = isDict(assetExtras) ? assetExtras : {};
  if (extras['meshMethod'] !== MESH_METHOD) out.push(`${key}: meshed by ${String(extras['meshMethod'] ?? 'an unknown method')}, not ${MESH_METHOD}`);
  if (extras['units'] !== 'cm' || extras['frame'] !== 'component') out.push(`${key}: not in cm in its component frame`);
  for (const m of list(doc['materials'])) {
    const name = isDict(m) ? String(m['name'] ?? '') : '';
    if (!name || UNNAMED.test(name)) out.push(`${key}: a face has no named appearance (${name || 'none'})`);
  }
  const prims = list(isDict(list(doc['meshes'])[0]) ? (list(doc['meshes'])[0] as Dict)['primitives'] : []);
  if (!prims.length) out.push(`${key}: no mesh`);
  if (!Array.isArray(extras['faces']) || !(extras['faces'] as unknown[]).length) out.push(`${key}: no B-rep face ranges`);
  return out;
}

export function bundleProblems(doc: Dict): string[] {
  const out: string[] = [];
  const asset = doc['asset'], assetExtras = isDict(asset) ? asset['extras'] : undefined;
  const extras = isDict(assetExtras) ? assetExtras : {};
  const library = extras['partLibrary'], stamp = isDict(library) ? library : null;
  if (!stamp) return ['the bundle was not built from a part library'];
  if (stamp['format'] !== PART_LIBRARY_FORMAT) out.push(`the bundle's part library format is ${String(stamp['format'])}`);
  if (stamp['meshMethod'] !== MESH_METHOD) out.push(`the bundle was meshed by ${String(stamp['meshMethod'])}, not ${MESH_METHOD}`);
  const meshes = list(doc['meshes']);
  let wrong = 0;
  for (const mesh of meshes) {
    const meshExtras = isDict(mesh) ? mesh['extras'] : undefined, e = isDict(meshExtras) ? meshExtras : {};
    if (e['meshMethod'] !== MESH_METHOD) wrong += 1;
  }
  if (wrong) out.push(`${wrong} of ${meshes.length} meshes do not carry ${MESH_METHOD}`);
  const unnamed = list(doc['materials']).map(m => (isDict(m) ? String(m['name'] ?? '') : '')).filter(n => !n || UNNAMED.test(n));
  if (unnamed.length) out.push(`materials without an appearance name: ${[...new Set(unnamed)].slice(0, 6).join(', ')}`);
  return out;
}
