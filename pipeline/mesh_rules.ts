import { isObject } from '../server/json_value.ts';
import { roundHalfEven } from '../server/rounding.ts';

type Dict = Record<string, unknown>;
export const PART_LIBRARY_FORMAT = 'monolith-part-library-v1';
export const DIAGONAL_DIVISOR = 6400;
export const CHORD_CAP_MM = 0.01;
export const MESH_METHOD = `calculator:surfaceTolerance=min(bodyDiameter/${DIAGONAL_DIVISOR},${CHORD_CAP_MM}mm),maxNormalDeviation=0deg`;
const UNNAMED = /^(source[ _]color[ _]|unmapped$|default$|material[_ ]?\d*$)/i;
export const isAppearanceName = (name: string): boolean => name !== '' && !UNNAMED.test(name);
const list = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const extrasOf = (node: unknown): Dict => isObject(node) && isObject(node.extras) ? node.extras : {};

export function chordToleranceMm(diagonalMm: number): number {
  const d = roundHalfEven(diagonalMm, 3);
  if (!(d > 0)) throw new Error('a body without a bounding box has no mesh tolerance');
  return Math.min(d / DIAGONAL_DIVISOR, CHORD_CAP_MM);
}

export const requiresPartLibrary = (row: unknown): boolean => isObject(row) && row.geometry === 'part-library';

export function partGlbProblems(doc: Dict, key: string): string[] {
  const out: string[] = [], extras = extrasOf(doc.asset);
  if (extras.meshMethod !== MESH_METHOD) out.push(`${key}: meshed by ${String(extras.meshMethod ?? 'an unknown method')}, not ${MESH_METHOD}`);
  if (extras.units !== 'cm' || extras.frame !== 'component') out.push(`${key}: not in cm in its component frame`);
  for (const m of list(doc.materials)) {
    const name = isObject(m) ? String(m.name ?? '') : '';
    if (!isAppearanceName(name)) out.push(`${key}: a face has no named appearance (${name || 'none'})`);
  }
  if (!list(isObject(list(doc.meshes)[0]) ? (list(doc.meshes)[0] as Dict).primitives : []).length) out.push(`${key}: no mesh`);
  if (!Array.isArray(extras.faces) || !extras.faces.length) out.push(`${key}: no B-rep face ranges`);
  return out;
}

export function bundleProblems(doc: Dict): string[] {
  const out: string[] = [], stamp = extrasOf(doc.asset).partLibrary;
  if (!isObject(stamp)) return ['the bundle was not built from a part library'];
  if (stamp.format !== PART_LIBRARY_FORMAT) out.push(`the bundle's part library format is ${String(stamp.format)}`);
  if (stamp.meshMethod !== MESH_METHOD) out.push(`the bundle was meshed by ${String(stamp.meshMethod)}, not ${MESH_METHOD}`);
  const meshes = list(doc.meshes);
  const wrong = meshes.filter(m => extrasOf(m).meshMethod !== MESH_METHOD).length;
  if (wrong) out.push(`${wrong} of ${meshes.length} meshes do not carry ${MESH_METHOD}`);
  const unnamed = list(doc.materials).map(m => isObject(m) ? String(m.name ?? '') : '').filter(n => !isAppearanceName(n));
  if (unnamed.length) out.push(`materials without an appearance name: ${[...new Set(unnamed)].slice(0, 6).join(', ')}`);
  return out;
}
