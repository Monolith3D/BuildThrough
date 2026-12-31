import { at, must } from '../checked.js';
import { IDENTITY16, invertRigid, multiply, type Matrix16 } from '../matrix.js';
import { STEP_PREDEFINED_COLORS, enumOf, listOf, parseComplexParts, parseStepParameters, refOf, scanStepEntities, textOf } from './step-parse.js';
import type { StepArg } from './step-parse.js';

export { IDENTITY16, invertRigid, multiply } from '../matrix.js';

export interface StepLeaf {
  names: readonly string[];
  matrix: Matrix16;
  rank: number;
  definition: number;
}
export interface StepItemColor { rank: number; kind: 'solid' | 'face'; rgb: readonly [number, number, number] }
export interface StepStructure {
  leaves: StepLeaf[];
  unitMm: number;
  entities: number;
  colors: ReadonlyMap<number, readonly StepItemColor[]>;
  /** The solids of each name, by rank. A file may use a name twice. */
  solids: ReadonlyMap<string, readonly number[]>;
}

interface Entity {
  type: string;
  rank: number;
  args?: StepArg[];
  parts?: Map<string, StepArg[]>
}

const STYLE_CHAIN = ['PRESENTATION_STYLE_ASSIGNMENT', 'PRESENTATION_STYLE_BY_CONTEXT', 'SURFACE_STYLE_USAGE', 'SURFACE_SIDE_STYLE',
  'SURFACE_STYLE_FILL_AREA', 'FILL_AREA_STYLE', 'FILL_AREA_STYLE_COLOUR', 'SURFACE_STYLE_RENDERING', 'SURFACE_STYLE_RENDERING_WITH_PROPERTIES',
  'COLOUR_RGB', 'DRAUGHTING_PRE_DEFINED_COLOUR'];
const SOLIDS = ['MANIFOLD_SOLID_BREP', 'BREP_WITH_VOIDS', 'FACETED_BREP', 'SHELL_BASED_SURFACE_MODEL'];
const SHELLS = ['CLOSED_SHELL', 'OPEN_SHELL'];
const COORD = new Set(['CARTESIAN_POINT', 'DIRECTION']);
const WANT = new Set(['PRODUCT_DEFINITION',
  'PRODUCT_DEFINITION_SHAPE', 'SHAPE_DEFINITION_REPRESENTATION', 'NEXT_ASSEMBLY_USAGE_OCCURRENCE', 'CONTEXT_DEPENDENT_SHAPE_REPRESENTATION',
  'ITEM_DEFINED_TRANSFORMATION', 'AXIS2_PLACEMENT_3D',
  'STYLED_ITEM', 'OVER_RIDING_STYLED_ITEM', ...STYLE_CHAIN, ...SOLIDS, ...SHELLS, 'SHAPE_REPRESENTATION_RELATIONSHIP']);
const isShapeRepresentation = (type: string) => type.endsWith('SHAPE_REPRESENTATION') && type !== 'CONTEXT_DEPENDENT_SHAPE_REPRESENTATION';
const wanted = (type: string) => WANT.has(type) || isShapeRepresentation(type);
const COMPLEX = /REPRESENTATION_RELATIONSHIP|GLOBAL_UNIT_ASSIGNED_CONTEXT|LENGTH_UNIT/;

type Vec3 = [number, number, number];
interface ScannedStep {
  table: Map<number, Entity>;
  faceRanks: Map<number, number>;
  coordOf: (id: number | null) => Vec3 | null;
  entities: number;
}

function scanStructure(text: string): ScannedStep {
  const table = new Map<number, Entity>(), faceRanks = new Map<number, number>(), coordOffsets = new Map<number, number>(), coords = new Map<number, Vec3 | null>();
  let entities = 0;
  scanStepEntities(text, ({ id, rank, type, start, end }) => {
    if (!type) {
      const body = text.slice(start, end);
      if (COMPLEX.test(body)) {
        entities += 1;
        table.set(id, { type: '', rank, parts: parseComplexParts(body, 0) });
      }
      return;
    }
    entities += 1;
    if (COORD.has(type)) {
      coordOffsets.set(id, start);
      return;
    }
    if (wanted(type)) table.set(id, { type, rank, args: parseStepParameters(text, start)[0] });
    else if (type.includes('FACE')) faceRanks.set(id, rank);
  });
  const coordOf = (id: number | null): Vec3 | null => {
    if (id == null) return null;
    if (coords.has(id)) return coords.get(id) ?? null;
    const start = coordOffsets.get(id);
    if (start === undefined) return null;
    const list = parseStepParameters(text, start)[0][1];
    const value: Vec3 | null = Array.isArray(list) ? [Number(list[0]), Number(list[1]), Number(list[2])] : null;
    coords.set(id, value);
    return value;
  };
  return { table, faceRanks, coordOf, entities };
}

export function rowMajor(m: ArrayLike<number> | { elements: ArrayLike<number> }): number[] {
  const e = 'elements' in m ? m.elements : m;
  return [e[0] ?? NaN, e[4] ?? NaN, e[8] ?? NaN, e[12] ?? NaN, e[1] ?? NaN, e[5] ?? NaN, e[9] ?? NaN, e[13] ?? NaN, e[2] ?? NaN, e[6] ?? NaN, e[10] ?? NaN, e[14] ?? NaN, 0, 0, 0, 1];
}
export function toRowMajorClean(m: ArrayLike<number> | { elements: ArrayLike<number> }): number[] {
  return rowMajor(m).map(v => Math.abs(v) < 1e-12 ? 0 : v);
}

const SI_PREFIX: Readonly<Record<string, number>> = { MILLI: 1, CENTI: 10, DECI: 100, KILO: 1e6, MICRO: 1e-3 };

function lengthUnitMm(table: Map<number, Entity>): number {
  const lengthUnit = (id: number | null): number | null => {
    const unit = id != null ? table.get(id) : undefined;
    const parts = unit?.parts;
    if (!parts?.has('LENGTH_UNIT')) return null;
    const si = parts.get('SI_UNIT');
    if (si) {
      const prefix = enumOf(si[0]) ?? '';
      return prefix ? (SI_PREFIX[prefix] ?? null) : 1000;
    }
    const converted = parts.get('CONVERSION_BASED_UNIT');
    const label = textOf(converted?.[0]) ?? '';
    if (/INCH/i.test(label)) return 25.4;
    if (/FOOT/i.test(label)) return 304.8;
    return null;
  };
  for (const entity of table.values()) {
    for (const unit of listOf(entity.parts?.get('GLOBAL_UNIT_ASSIGNED_CONTEXT')?.[0])) {
      const mm = lengthUnit(refOf(unit));
      if (mm != null) return mm;
    }
  }
  return 1;
}

function placement(table: Map<number, Entity>, coordOf: (id: number | null) => Vec3 | null, id: number | null, unitMm: number): number[] {
  const entity = id != null ? table.get(id) : undefined;
  if (!entity || entity.type !== 'AXIS2_PLACEMENT_3D' || !entity.args) throw new Error('a placement is not an AXIS2_PLACEMENT_3D (#' + id + ')');
  const p = coordOf(refOf(entity.args[1])) || [0, 0, 0];
  const unit = (v: Vec3): Vec3 => {
    const l = Math.hypot(v[0], v[1], v[2]);
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const z = unit(coordOf(refOf(entity.args[2])) || [0, 0, 1]);
  let x = coordOf(refOf(entity.args[3])) || (Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]);
  const dot = x[0] * z[0] + x[1] * z[1] + x[2] * z[2];
  x = unit([x[0] - dot * z[0], x[1] - dot * z[1], x[2] - dot * z[2]]);
  const y: Vec3 = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return [x[0], y[0], z[0], p[0] * unitMm, x[1], y[1], z[1], p[1] * unitMm, x[2], y[2], z[2], p[2] * unitMm, 0, 0, 0, 1];
}

export function readStepStructure(text: string): StepStructure {
  const { table, faceRanks, coordOf, entities } = scanStructure(text);
  const unitMm = lengthUnitMm(table);
  const definitions = new Map<number, { rank: number }>();
  const definitionShape = new Map<number, number>();
  const representation = new Map<number, number>();
  for (const [id, entity] of table) if (entity.type === 'PRODUCT_DEFINITION') definitions.set(id, { rank: entity.rank });
  for (const [id, entity] of table) if (entity.type === 'PRODUCT_DEFINITION_SHAPE') definitionShape.set(id, refOf(entity.args?.[2]) ?? -1);
  for (const entity of table.values()) if (entity.type === 'SHAPE_DEFINITION_REPRESENTATION') {
    const defined = definitionShape.get(refOf(entity.args?.[0]) ?? -1);
    if (defined != null && definitions.has(defined)) representation.set(defined, refOf(entity.args?.[1]) ?? -1);
  }
  interface Usage {
    id: number;
    name: string;
    parent: number;
    child: number;
    matrix: number[]
  }
  const usages = new Map<number, Usage>();
  for (const [id, entity] of table) if (entity.type === 'NEXT_ASSEMBLY_USAGE_OCCURRENCE') {
    usages.set(id, { id, name: (textOf(entity.args?.[1]) ?? '') || (textOf(entity.args?.[0]) ?? ''), parent: refOf(entity.args?.[3]) ?? -1, child: refOf(entity.args?.[4]) ?? -1, matrix: [...IDENTITY16] });
  }
  for (const entity of table.values()) if (entity.type === 'CONTEXT_DEPENDENT_SHAPE_REPRESENTATION') {
    const usage = usages.get(definitionShape.get(refOf(entity.args?.[1]) ?? -1) ?? -1);
    if (!usage) continue;
    const relation = table.get(refOf(entity.args?.[0]) ?? -1)?.parts;
    const reps = relation?.get('REPRESENTATION_RELATIONSHIP');
    const withTransform = relation?.get('REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION');
    if (!reps || !withTransform) continue;
    const transform = table.get(refOf(withTransform[0]) ?? -1);
    if (!transform || transform.type !== 'ITEM_DEFINED_TRANSFORMATION' || !transform.args) continue;
    let from = refOf(transform.args[2]), to = refOf(transform.args[3]);
    if (refOf(reps[2]) !== representation.get(usage.child)) [from, to] = [to, from];
    usage.matrix = multiply(placement(table, coordOf, to, unitMm), invertRigid(placement(table, coordOf, from, unitMm)));
  }
  const children = new Map<number, Usage[]>(), used = new Set<number>();
  for (const usage of usages.values()) {
    let list = children.get(usage.parent);
    if (!list) {
      list = [];
      children.set(usage.parent, list);
    }
    list.push(usage);
    used.add(usage.child);
  }
  children.forEach(list => list.sort((a, b) => a.id - b.id));
  const leaves: StepLeaf[] = [];
  const walk = (definition: number, matrix: number[], names: string[], depth: number) => {
    if (depth > 64) throw new Error('the STEP assembly nests deeper than 64 levels');
    const kids = children.get(definition);
    if (!kids || !kids.length) {
      const rank = definitions.get(definition)?.rank;
      if (rank != null) leaves.push({ names, matrix, rank, definition });
      return;
    }
    kids.forEach(kid => walk(kid.child, multiply(matrix, kid.matrix), [...names, kid.name], depth + 1));
  };
  [...definitions.keys()].filter(id => !used.has(id)).sort((a, b) => a - b).forEach(root => walk(root, [...IDENTITY16], [], 0));
  const solids = new Map<string, number[]>();
  for (const { type, rank, args } of table.values()) {
    const name = SOLIDS.includes(type) ? textOf(args?.[0]) : null;
    if (name) solids.set(name, [...solids.get(name) ?? [], rank]);
  }
  return { leaves, unitMm, entities, colors: itemColors(table, faceRanks, representation), solids };
}

function itemColors(table: Map<number, Entity>, faceRanks: ReadonlyMap<number, number>, representation: ReadonlyMap<number, number>): Map<number, StepItemColor[]> {
  const refs = (value: StepArg | undefined): number[] => listOf(value).flatMap(v => {
    const r = refOf(v);
    return r == null ? [] : [r];
  });
  const colourOf = (id: number | null, depth = 0): [number, number, number] | null => {
    const entity = id != null ? table.get(id) : undefined;
    if (!entity?.args || depth > 12) return null;
    const args = entity.args;
    if (entity.type === 'COLOUR_RGB') {
      const rgb = [args[1], args[2], args[3]].map(Number);
      return rgb.every(v => Number.isFinite(v)) ? [at(rgb, 0), at(rgb, 1), at(rgb, 2)] : null;
    }
    if (entity.type === 'DRAUGHTING_PRE_DEFINED_COLOUR') {
      const named = STEP_PREDEFINED_COLORS[(textOf(args[0]) ?? '').toLowerCase()];
      return named ? [named[0], named[1], named[2]] : null;
    }
    for (const arg of args) {
      for (const ref of Array.isArray(arg) ? refs(arg) : [refOf(arg)]) {
        if (ref == null || !STYLE_CHAIN.includes(table.get(ref)?.type || '')) continue;
        const found = colourOf(ref, depth + 1);
        if (found) return found;
      }
    }
    return null;
  };
  const holder = new Map<number, number>();
  const owner = new Map<number, number>();
  const linked = new Map<number, number[]>();
  const link = (a: number, b: number) => {
    for (const [x, y] of [[a, b], [b, a]] as const) {
      const list = linked.get(x);
      if (list) list.push(y);
      else linked.set(x, [y]);
    }
  };
  const solidKind = new Set<number>(), faceKind = new Set<number>();
  for (const [id, entity] of table) {
    const args = entity.args;
    if (!args) continue;
    if (SHELLS.includes(entity.type)) refs(args[1]).forEach(face => {
      holder.set(face, id);
      faceKind.add(face);
    });
    else if (entity.type === 'SHELL_BASED_SURFACE_MODEL' || entity.type === 'BREP_WITH_VOIDS') {
      [refOf(args[1]), ...refs(args[1]), ...refs(args[2])].forEach(shell => {
        if (shell != null) holder.set(shell, id);
      });
      solidKind.add(id);
    }
    else if (SOLIDS.includes(entity.type)) {
      const shell = refOf(args[1]);
      if (shell != null) holder.set(shell, id);
      solidKind.add(id);
    }
    else if (isShapeRepresentation(entity.type)) refs(args[1]).forEach(item => owner.set(item, id));
    else if (entity.type === 'SHAPE_REPRESENTATION_RELATIONSHIP') {
      const a = refOf(args[2]);
      const b = refOf(args[3]);
      if (a != null && b != null) link(a, b);
    }
  }
  const definitionOf = new Map<number, number>();
  for (const [definition, rep] of representation) {
    const queue = [rep];
    while (queue.length) {
      const next = must(queue.pop(), 'a representation');
      if (definitionOf.has(next)) continue;
      definitionOf.set(next, definition);
      queue.push(...(linked.get(next) || []));
    }
  }
  const byItem = new Map<number, [number, number, number]>();
  for (const pass of ['STYLED_ITEM', 'OVER_RIDING_STYLED_ITEM']) for (const entity of table.values()) {
    if (entity.type !== pass || !entity.args) continue;
    const item = refOf(entity.args[2]);
    if (item == null || (!solidKind.has(item) && !faceKind.has(item))) continue;
    const colour = refs(entity.args[1]).map(style => colourOf(style)).find(Boolean);
    if (colour) byItem.set(item, colour);
  }
  const out = new Map<number, StepItemColor[]>();
  for (const kind of ['solid', 'face'] as const) byItem.forEach((rgb, item) => {
    if ((kind === 'solid') !== solidKind.has(item)) return;
    const solid = kind === 'solid' ? item : holder.get(holder.get(item) ?? -1);
    const definition = definitionOf.get(owner.get(solid ?? -1) ?? -1);
    const rank = table.get(item)?.rank ?? faceRanks.get(item);
    if (definition == null || rank == null) return;
    const list = out.get(definition);
    const color: StepItemColor = { rank, kind, rgb };
    if (list) list.push(color); else out.set(definition, [color]);
  });
  return out;
}
