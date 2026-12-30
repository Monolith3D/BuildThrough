import { createHash } from 'node:crypto';
import { cyclicFaceHash } from './source_meshes.ts';
import { mul } from '../server/joins/vec.ts';
import { OperationError } from '../server/errors.ts';
import { accessorData, accessorValues, EXTENSION, meshOwners, nodeMatrix, positionGrid, readGlb } from './quantize_glb.ts';
import { isObject, numberValueOf } from '../server/json_value.ts';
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

export function faceAppearanceProblems(source: Dict, bundled: Dict, raw?: Buffer, packed?: Buffer): string[] {
  const groups = (doc: Dict, bin?: Buffer) => {
    const meshes = list(doc.meshes).filter(isObject), accessors = list(doc.accessors);
    const positionOf = (p: Dict) => isObject(p.attributes) && typeof p.attributes.POSITION === 'number' ? p.attributes.POSITION : null;
    const ids = [...new Set(meshes.flatMap(m => list(m.primitives).filter(isObject).map(positionOf)))].filter(i => i !== null).sort((a, b) => a - b);
    const quantize = !list(doc.extensionsRequired).includes(EXTENSION) && list(bundled.extensionsRequired).includes(EXTENSION);
    const owners = meshOwners(doc);
    return meshes.flatMap((mesh, index) => {
      const nodes = owners.get(index) ?? [], primitives = list(mesh.primitives).filter(isObject);
      const points = primitives.map(positionOf).map(i => bin && i !== null && accessors[i] ? accessorValues(accessorData(doc, bin, i)) : null);
      const grid = quantize && nodes.length && points.some(Boolean) ? positionGrid(points.filter(p => p !== null)) : null;
      const transforms = nodes.map(n => [n.name, grid ? mul(nodeMatrix(n), grid.dequantize) : nodeMatrix(n)]);
      const part = String(extrasOf(mesh).part ?? mesh.name ?? index);
      return primitives.map((row, group) => {
        const material = row.material === undefined ? null : list(doc.materials)[numberValueOf(row.material)];
        const position = positionOf(row), binding = row.indices ?? position, values = points[group];
        const accessor = binding === null ? null : accessors[numberValueOf(binding)];
        const count = isObject(accessor) ? numberValueOf(accessor.count) : 0;
        const indices = bin && isObject(accessor) && accessor.bufferView !== undefined
          ? cyclicFaceHash(row.indices === undefined ? Uint32Array.from({ length: count }, (_, i) => i) : accessorValues(accessorData(doc, bin, numberValueOf(row.indices)))) : '';
        const key = values
          ? createHash('sha256').update(JSON.stringify(transforms)).update(grid ? values.map(grid.encode) : values).digest('hex')
          : position === null ? null : ids.indexOf(position);
        return { part, index, group, indices, key, name: isObject(material) ? String(material.name ?? '') : '', faces: count / 3 };
      });
    });
  };
  const before = groups(source, raw), after = groups(bundled, packed), problems: string[] = [];
  for (const [i, expected] of before.entries()) {
    const actual = after[i];
    if (expected.name !== actual?.name || expected.part !== actual.part || expected.index !== actual.index || expected.group !== actual.group || expected.faces !== actual.faces) {
      problems.push(`${expected.part} mesh ${expected.index} group ${expected.group} faces 1-${expected.faces}: expected ${expected.name || 'no appearance'}, got ${actual?.name || 'no appearance'} on ${actual?.faces ?? 0} faces`);
    } else if (expected.indices !== actual.indices || expected.key !== actual.key) {
      problems.push(`${expected.part} mesh ${expected.index} group ${expected.group} faces 1-${expected.faces}: different faces carry ${expected.name}`);
    }
  }
  if (after.length > before.length) problems.push('unexpected face groups in the bundle');
  return problems;
}

export function requireSameAppearances(source: string, bundled: string): void {
  const [before, raw] = readGlb(source), [after, packed] = readGlb(bundled);
  const issues = faceAppearanceProblems(before, after, raw, packed);
  if (issues.length) throw new OperationError(issues.join('\n'));
}
