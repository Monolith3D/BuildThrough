import fs from 'node:fs';
import path from 'node:path';
import { at, numAt } from '../server/checked.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { mul, rowsOf } from '../server/joins/vec.ts';
import { identity4, type Mat } from '../server/numeric.ts';
import { OperationError } from '../server/errors.ts';
import { numberValueOf, show, storedText } from '../server/json_value.ts';
import { roundHalfEven, toFixedHalfEven } from '../server/rounding.ts';
import { dumps, toFloat } from '../server/storage_json.ts';
import { isAppearanceName } from './mesh_rules.ts';
import { freshKernel, isCompound, labelEntry, locationValues, progress, shapeTypeName, type Oc } from './step_kernel.ts';
import type { TDF_Label, TopLoc_Location, TopoDS_Shape } from '../core/step-assembly/occt-types.ts';
import { STEP_PREDEFINED_COLORS, decodeStepString, listOf, numberOf, parseComplexParts, parseStepParameters, refOf, scanStepEntities, textOf, type StepArg } from '../core/step-assembly/step-parse.ts';

export { decodeStepString };

type Dict = Record<string, unknown>;
export type Rgb = [number, number, number];
export interface Colour { rgb: Rgb; finish: string }
interface StepEntity {
  id: number;
  rank: number;
  type: string;
  start: number
}

class StepFile {
  readonly text: string;
  readonly entities = new Map<number, StepEntity>();
  readonly byRank: StepEntity[] = [];
  private readonly argCache = new Map<number, StepArg[]>();
  private readonly partCache = new Map<number, Map<string, StepArg[]>>();
  constructor(bytes: Uint8Array) {
    this.text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
    scanStepEntities(this.text, ({ id, rank, type, start }) => {
      const entity = { id, rank, type, start };
      this.entities.set(id, entity);
      this.byRank.push(entity);
    });
  }
  get(id: number | null | undefined): StepEntity | undefined {
    return id == null ? undefined : this.entities.get(id);
  }
  args(entity: StepEntity): StepArg[] {
    let cached = this.argCache.get(entity.id);
    if (!cached) this.argCache.set(entity.id, cached = entity.type ? parseStepParameters(this.text, entity.start, decodeStepString)[0] : []);
    return cached;
  }
  parts(entity: StepEntity): Map<string, StepArg[]> {
    let cached = this.partCache.get(entity.id);
    if (!cached) this.partCache.set(entity.id, cached = entity.type ? new Map<string, StepArg[]>() : parseComplexParts(this.text, entity.start, decodeStepString));
    return cached;
  }
  types(entity: StepEntity): string[] { return entity.type ? [entity.type] : [...this.parts(entity).keys()]; }
}

interface ShapeNode {
  key: string;
  shape: TopoDS_Shape;
  compound: boolean;
  children: ShapeChild[]
}
interface ShapeChild {
  key: string;
  node: ShapeNode;
  location: TopLoc_Location;
  shape: TopoDS_Shape
}
interface XLabel {
  entry: string;
  name: string;
  productId: string;
  shape: TopoDS_Shape;
  location: TopLoc_Location | null;
  referred: XLabel | null;
  components: XLabel[];
  assembly: boolean;
  surf: Colour | null;
  node: ShapeNode;
  child: ShapeChild | null;
  nextComponentTag: number;
}
export interface StepDocument {
  oc: Oc;
  file: StepFile;
  free: XLabel[];
  topLevel: XLabel[];
  bodyColours: BodyColours[]
}
export interface BodyColours {
  body: TopoDS_Shape | null;
  surf: Colour | null;
  faces: { face: TopoDS_Shape; surf: Colour }[]
}

export const UNNAMED = 'unnamed';
const PRODUCT_DEFINITIONS = new Set(['PRODUCT_DEFINITION', 'PRODUCT_DEFINITION_WITH_ASSOCIATED_DOCUMENTS']);
const SHAPE_REPRESENTATIONS = new Set([
  'SHAPE_REPRESENTATION', 'ADVANCED_BREP_SHAPE_REPRESENTATION', 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION',
  'FACETED_BREP_SHAPE_REPRESENTATION', 'GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION',
  'GEOMETRICALLY_BOUNDED_WIREFRAME_SHAPE_REPRESENTATION', 'EDGE_BASED_WIREFRAME_SHAPE_REPRESENTATION',
  'SHELL_BASED_WIREFRAME_SHAPE_REPRESENTATION', 'CSG_SHAPE_REPRESENTATION', 'TESSELLATED_SHAPE_REPRESENTATION',
]);
const STYLED_ITEMS = new Set(['STYLED_ITEM', 'OVER_RIDING_STYLED_ITEM', 'CONTEXT_DEPENDENT_OVER_RIDING_STYLED_ITEM']);
const SHAPE_ITEMS = new Set(['MANIFOLD_SOLID_BREP', 'BREP_WITH_VOIDS', 'FACETED_BREP', 'SHELL_BASED_SURFACE_MODEL', 'MAPPED_ITEM', 'GEOMETRIC_CURVE_SET', 'GEOMETRIC_SET', 'FACE_BASED_SURFACE_MODEL', 'SOLID_REPLICA']);
const FACE_ITEMS = new Set(['ADVANCED_FACE', 'FACE_SURFACE']);
const BODY_ITEMS = new Set(['MANIFOLD_SOLID_BREP', 'BREP_WITH_VOIDS', 'SHELL_BASED_SURFACE_MODEL']);
const SAME_FINISH_SPAN = 0.06;

const hasUsefulChar = (text: string): boolean => {
  for (let i = text.length - 1; i >= 0; i--) {
    const c = text.charCodeAt(i);
    if (c > 0x20 && c < 0x7f) return true;
  }
  return false;
};
const pickName = (fallback: string | null, ...preferred: (string | null)[]): string => preferred.find(v => v !== null && hasUsefulChar(v)) ?? fallback ?? '';
const refEntity = (file: StepFile, arg: StepArg | undefined, ...types: string[]): StepEntity | null => {
  const entity = file.get(refOf(arg));
  return entity && (!types.length || types.includes(entity.type)) ? entity : null;
};

export async function readDocument(stepPath: string): Promise<StepDocument> {
  const bytes = fs.readFileSync(stepPath);
  const file = new StepFile(bytes);
  const oc = await freshKernel();
  const staged = '/import.step';
  oc.FS.writeFile(staged, bytes);
  const reader = new oc.STEPControl_Reader();
  let status: unknown;
  try { status = reader.ReadFile(staged); } finally { oc.FS.unlink(staged); }
  if (status !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) throw new OperationError(`STEP read failed for ${path.normalize(stepPath)}: IFSelect_ReturnStatus.${storedText(status)}`);
  reader.TransferRoots(progress(oc));
  const rootCount = reader.NbShapes();
  if (rootCount <= 0) throw new OperationError(`STEP transfer failed for ${path.normalize(stepPath)}`);
  const roots = Array.from({ length: rootCount }, (_, i) => reader.Shape(i + 1));
  const model = reader.StepModel();

  const scratch = new oc.TDocStd_Document(new oc.TCollection_ExtendedString('step-import', false));
  const tool = oc.XCAFDoc_DocumentTool.ShapeTool(scratch.Main());
  const nodes = new Map<string, ShapeNode>(), childByKey = new Map<string, ShapeChild>();
  const nodeOf = (label: TDF_Label): ShapeNode => {
    const key = labelEntry(label);
    let node = nodes.get(key);
    if (node) return node;
    const shape = oc.XCAFDoc_ShapeTool.GetShape(label);
    nodes.set(key, node = { key, shape, compound: isCompound(oc, shape), children: [] });
    if (oc.XCAFDoc_ShapeTool.IsAssembly(label)) {
      for (let tag = 1; tag <= label.NbChildren(); tag += 1) {
        const child = label.FindChild(tag, false);
        if (!oc.XCAFDoc_ShapeTool.IsComponent(child)) continue;
        const referred = new oc.TDF_Label();
        oc.XCAFDoc_ShapeTool.GetReferredShape(child, referred);
        const childRecord: ShapeChild = { key: labelEntry(child), node: nodeOf(referred), location: oc.XCAFDoc_ShapeTool.GetLocation(child), shape: oc.XCAFDoc_ShapeTool.GetShape(child) };
        node.children.push(childRecord);
        if (!childByKey.has(childRecord.key)) childByKey.set(childRecord.key, childRecord);
      }
    }
    return node;
  };
  const rootNodes = roots.map(root => {
    if (!root.Location().IsIdentity()) throw new OperationError(`located STEP root shapes are not supported: ${path.normalize(stepPath)}`);
    return nodeOf(tool.AddShape(root, true, false));
  });
  const nodeOfShape = (shape: TopoDS_Shape): ShapeNode | null => {
    if (shape.IsNull() || !shape.Location().IsIdentity()) return null;
    const label = tool.FindShape(shape, false);
    return label.IsNull() ? null : nodes.get(labelEntry(label)) ?? null;
  };
  const childOfShape = (shape: TopoDS_Shape): ShapeChild | null => {
    if (shape.IsNull()) return null;
    const label = new oc.TDF_Label();
    return tool.Search(shape, label, false, true, false) && oc.XCAFDoc_ShapeTool.IsComponent(label) ? childByKey.get(labelEntry(label)) ?? null : null;
  };

  const results = new Map<number, TopoDS_Shape | null>();
  const resultOf = (entity: StepEntity): TopoDS_Shape | null => {
    if (results.has(entity.id)) return results.get(entity.id) ?? null;
    let shape: TopoDS_Shape | null = null;
    try {
      if (reader.TransferEntity(model.Value(entity.rank), progress(oc))) {
        const c = reader.Shape(reader.NbShapes());
        shape = c.IsNull() ? null : c;
      }
    } catch {
      shape = null;
    }
    results.set(entity.id, shape);
    return shape;
  };

  const productShapes = new Set<string>(), definitionShapeTargets = new Set<number>();
  for (const entity of file.byRank) {
    if (entity.type === 'PRODUCT_DEFINITION_SHAPE') {
      const target = refOf(file.args(entity)[2]);
      if (target !== null) definitionShapeTargets.add(target);
    }
    else if (PRODUCT_DEFINITIONS.has(entity.type) || SHAPE_REPRESENTATIONS.has(entity.type)) {
      const shape = resultOf(entity);
      const node = shape ? nodeOfShape(shape) : null;
      if (node) productShapes.add(node.key);
    }
  }

  const topLevel: XLabel[] = [];
  const shapeLabel = new Map<string, XLabel>();
  const simpleLabel = new Map<string, XLabel>();
  const componentOf = new Map<string, XLabel>();
  const xcafMap = new Map<string, XLabel>();
  const bindXcaf = (key: string, label: XLabel): void => { if (!xcafMap.has(key)) xcafMap.set(key, label); };
  const newTopLevel = (node: ShapeNode, name: string, assembly: boolean): XLabel => {
    const label: XLabel = { entry: `0:1:1:${topLevel.length + 1}`, name, productId: '', shape: node.shape, location: null, referred: null, components: [], assembly, surf: null, node, child: null, nextComponentTag: 1 };
    topLevel.push(label);
    return label;
  };
  const addShape = (node: ShapeNode): XLabel => {
    const bound = shapeLabel.get('N:' + node.key);
    if (bound) return bound;
    let label: XLabel;
    if (!(node.compound && node.children.some(child => productShapes.has(child.node.key)))) {
      label = simpleLabel.get(node.key) ?? (simpleLabel.set(node.key, newTopLevel(node, shapeTypeName(node.shape), false)).get(node.key) as XLabel);
      bindXcaf('N:' + node.key, label);
    } else {
      label = newTopLevel(node, '', true);
      for (const child of node.children) {
        const sub = addShape(child.node);
        const component: XLabel = { entry: `${label.entry}:${label.nextComponentTag++}`, name: `=>[${sub.entry}]`, productId: '', shape: child.shape, location: child.location, referred: sub, components: [], assembly: false, surf: null, node: child.node, child, nextComponentTag: 1 };
        bindXcaf(child.location.IsIdentity() ? 'N:' + child.node.key : 'C:' + child.key, component);
        label.components.push(component);
        if (!shapeLabel.has('C:' + child.key)) shapeLabel.set('C:' + child.key, component);
        if (!componentOf.has(child.key)) componentOf.set(child.key, component);
      }
    }
    shapeLabel.set('N:' + node.key, label);
    return label;
  };
  for (const node of rootNodes) addShape(node);
  const referenced = new Set<XLabel>();
  for (const label of topLevel) for (const component of label.components) if (component.referred) referenced.add(component.referred);
  const free = topLevel.filter(label => !referenced.has(label));

  const lookupShape = (shape: TopoDS_Shape | null, map: Map<string, XLabel>, fallback?: Map<string, XLabel>): XLabel | null => {
    if (!shape) return null;
    if (shape.Location().IsIdentity()) {
      const node = nodeOfShape(shape);
      return node ? map.get('N:' + node.key) ?? null : null;
    }
    const child = childOfShape(shape);
    return child ? map.get('C:' + child.key) ?? fallback?.get(child.key) ?? null : null;
  };
  const labelOfShape = (shape: TopoDS_Shape | null): XLabel | null => lookupShape(shape, shapeLabel, componentOf);
  let name = '';
  for (const entity of file.byRank) {
    if (entity.type === 'NEXT_ASSEMBLY_USAGE_OCCURRENCE') {
      const [id, occName, desc] = file.args(entity).slice(0, 3).map(textOf);
      if (definitionShapeTargets.has(entity.id)) name = pickName(id ?? null, desc ?? null, occName ?? null);
      const label = labelOfShape(resultOf(entity));
      if (label) label.name = name;
    } else if (PRODUCT_DEFINITIONS.has(entity.type)) {
      const formation = refEntity(file, file.args(entity)[2]);
      const product = formation?.type.startsWith('PRODUCT_DEFINITION_FORMATION') ? refEntity(file, file.args(formation)[2], 'PRODUCT') : null;
      const [id, productName] = product ? [textOf(file.args(product)[0]), textOf(file.args(product)[1])] : [null, null];
      name = product ? pickName(id, productName) : '';
      const label = labelOfShape(resultOf(entity));
      if (label) {
        label.name = name;
        label.productId = id ?? '';
      }
    }
  }
  return { oc, file, free, topLevel, bodyColours: readColors(file, resultOf, labelOfShape, shape => lookupShape(shape, xcafMap), nodeOfShape, shapeLabel) };
}

interface StyleColours {
  surf: StepEntity | null;
  render: StepEntity | null;
  component: boolean;
  contextSr: number | null
}

function styleColours(file: StepFile, style: StepEntity): StyleColours {
  const out: StyleColours = { surf: null, render: null, component: false, contextSr: null };
  for (const psaArg of listOf(file.args(style)[1])) {
    const psa = refEntity(file, psaArg, 'PRESENTATION_STYLE_ASSIGNMENT', 'PRESENTATION_STYLE_BY_CONTEXT');
    if (!psa) continue;
    const psaArgs = file.args(psa);
    out.component = true;
    if (psa.type === 'PRESENTATION_STYLE_BY_CONTEXT' && out.contextSr === null) {
      const context = refEntity(file, psaArgs[1]);
      if (context && SHAPE_REPRESENTATIONS.has(context.type)) out.contextSr = context.id;
    }
    for (const selectArg of listOf(psaArgs[0])) {
      const select = refEntity(file, selectArg, 'SURFACE_STYLE_USAGE');
      const side = select ? refEntity(file, file.args(select)[1], 'SURFACE_SIDE_STYLE') : null;
      if (!side) continue;
      const elements = listOf(file.args(side)[1]);
      for (const elementArg of elements) {
        const element = refEntity(file, elementArg);
        if (!element) continue;
        if (element.type === 'SURFACE_STYLE_FILL_AREA') {
          const area = refEntity(file, file.args(element)[0], 'FILL_AREA_STYLE');
          for (const fillArg of area ? listOf(file.args(area)[1]) : []) {
            const fill = refEntity(file, fillArg, 'FILL_AREA_STYLE_COLOUR');
            if (fill && (out.surf === null || elements.length === 1)) out.surf = refEntity(file, file.args(fill)[1]);
          }
        } else if (element.type === 'SURFACE_STYLE_RENDERING' || element.type === 'SURFACE_STYLE_RENDERING_WITH_PROPERTIES') out.render = refEntity(file, file.args(element)[1]);
      }
    }
  }
  return out;
}

const srgbToLinear = (value: number): number => Math.fround(value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4));

function finishNames(file: StepFile): Set<string> {
  const spans = new Map<string, [number, number][]>();
  for (const entity of file.byRank) if (entity.type === 'COLOUR_RGB') {
    const args = file.args(entity), name = textOf(args[0])?.trim() ?? '';
    spans.set(name, [1, 2, 3].map((n, i) => {
      const v = numberOf(args[n]) ?? 0, [lo, hi] = spans.get(name)?.[i] ?? [v, v];
      return [Math.min(lo, v), Math.max(hi, v)];
    }));
  }
  return new Set([...spans].filter(([name, span]) => isAppearanceName(name) && !/\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*\)$/.test(name) && span.every(([lo, hi]) => hi - lo <= SAME_FINISH_SPAN)).map(([name]) => name));
}

function decodeColour(file: StepFile, colour: StepEntity, finishes: ReadonlySet<string>): Colour {
  if (file.types(colour).includes('COLOUR_RGB')) {
    const args = colour.type ? file.args(colour) : file.parts(colour).get('COLOUR_RGB') ?? [], name = textOf(args[0])?.trim() ?? '';
    let [r, g, b] = [numberOf(args[1]) ?? 0, numberOf(args[2]) ?? 0, numberOf(args[3]) ?? 0];
    if (r > 1 || g > 1 || b > 1) {
      const norm = Math.max(r, g, b);
      [r, g, b] = [r / norm, g / norm, b / norm];
    }
    return { rgb: [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)], finish: finishes.has(name) ? name : '' };
  }
  const named = STEP_PREDEFINED_COLORS[textOf(file.args(colour)[0]) ?? ''];
  return { rgb: named ? [named[0], named[1], named[2]] : [1, 1, 0], finish: '' };
}

function readColors(
  file: StepFile, resultOf: (entity: StepEntity) => TopoDS_Shape | null, labelOfShape: (shape: TopoDS_Shape | null) => XLabel | null,
  xcafLabelOf: (shape: TopoDS_Shape | null) => XLabel | null, nodeOfShape: (shape: TopoDS_Shape) => ShapeNode | null, shapeLabel: Map<string, XLabel>,
): BodyColours[] {
  const styles: StepEntity[] = [], finishes = finishNames(file);
  const seen = new Set<number>();
  const invisible = new Set<number>();
  const srUsage = new Map<number, StepEntity | null>();
  const owners = new Map<number, number>();
  const bodies = new Map<number, BodyColours>();
  const add = (entity: StepEntity | undefined): void => {
    if (entity && STYLED_ITEMS.has(entity.type) && !seen.has(entity.id)) {
      seen.add(entity.id);
      styles.push(entity);
    }
  };
  for (const entity of file.byRank) {
    if (entity.type === 'MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION' || entity.type === 'DRAUGHTING_MODEL' || SHAPE_REPRESENTATIONS.has(entity.type)) {
      for (const item of listOf(file.args(entity)[1])) add(file.get(refOf(item)));
    }
    else if (entity.type === 'STYLED_ITEM') add(entity);
    else if (entity.type === 'INVISIBILITY') for (const item of listOf(file.args(entity)[0])) {
      const id = refOf(item);
      if (id !== null) invisible.add(id);
    }
    else if (entity.type === 'SHAPE_DEFINITION_REPRESENTATION') {
      const srId = refOf(file.args(entity)[1]);
      if (srId === null || srUsage.has(srId)) continue;
      const pds = refEntity(file, file.args(entity)[0], 'PRODUCT_DEFINITION_SHAPE');
      const usage = pds ? refEntity(file, file.args(pds)[2]) : null;
      if (usage?.type === 'SPECIFIED_HIGHER_USAGE_OCCURRENCE') srUsage.set(srId, null);
      else if (usage?.type === 'NEXT_ASSEMBLY_USAGE_OCCURRENCE') srUsage.set(srId, usage);
    } else if (BODY_ITEMS.has(entity.type)) {
      const shells = entity.type === 'SHELL_BASED_SURFACE_MODEL' ? listOf(file.args(entity)[1]) : [file.args(entity)[1]];
      for (const shell of shells) for (const face of listOf(file.args(file.get(refOf(shell)) ?? entity)[1])) owners.set(refOf(face) ?? -1, entity.id);
    }
  }
  const bodyOf = (id: number): BodyColours => bodies.get(id) ?? (bodies.set(id, { body: resultOf(file.get(id) as StepEntity), surf: null, faces: [] }).get(id) as BodyColours);
  for (const style of styles) {
    const colours = styleColours(file, style);
    if (!colours.surf && !colours.render && !invisible.has(style.id)) continue;
    const item = refEntity(file, file.args(style)[2]);
    if (item && FACE_ITEMS.has(item.type)) {
      const colour = colours.render ?? colours.surf;
      const face = colour ? resultOf(item) : null;
      const owner = owners.get(item.id);
      if (colour && face && owner !== undefined) bodyOf(owner).faces.push({ face, surf: decodeColour(file, colour, finishes) });
      continue;
    }
    if (!item || !SHAPE_ITEMS.has(item.type)) continue;
    let shape: TopoDS_Shape | null = resultOf(item);
    if (colours.component && colours.contextSr !== null) {
      const usage = srUsage.get(colours.contextSr) ?? null;
      if (usage === null) continue;
      const component = labelOfShape(resultOf(usage));
      if (component) shape = component.shape;
    }
    const colour = shape ? (colours.render ?? colours.surf) : null;
    if (!shape || !colour) continue;
    const surf = decodeColour(file, colour, finishes), target = xcafLabelOf(shape);
    if (target) {
      target.surf = surf;
      continue;
    }
    const node = nodeOfShape(shape);
    const assembly = node ? shapeLabel.get('N:' + node.key) : undefined;
    if (node && assembly?.assembly) for (const child of node.children) {
      const c = xcafLabelOf(child.shape);
      if (c) c.surf = surf;
    }
    else if (BODY_ITEMS.has(item.type)) bodyOf(item.id).surf = surf;
  }
  return [...bodies.values()].filter(entry => entry.body !== null);
}

export const children = (label: XLabel): XLabel[] => (label.assembly ? label.components : []);

function labelMatrix(label: XLabel): Mat {
  return rowsOf([...locationValues(label.location ?? label.shape.Location()), 0, 0, 0, 1]);
}

export function occurrenceColour(label: XLabel): { rgb: number[]; finish: string } | null {
  const product = label.referred ?? label;
  const located = label !== product && label.location !== null && !label.location.IsIdentity();
  const surf = located ? label.surf ?? product.surf : product.surf;
  return surf && { rgb: surf.rgb.map(value => roundHalfEven(value, 6)), finish: surf.finish };
}

export function bbox(oc: Oc, shape: TopoDS_Shape, world: Mat): [number[], number[]] | null {
  if (shape.IsNull()) return null;
  const trsf = new oc.gp_Trsf();
  const r = (i: number, j: number) => numAt(at(world, i), j);
  trsf.SetValues(r(0, 0), r(0, 1), r(0, 2), r(0, 3), r(1, 0), r(1, 1), r(1, 2), r(1, 3), r(2, 0), r(2, 1), r(2, 2), r(2, 3));
  const location = new oc.TopLoc_Location(trsf);
  const moved = shape.Moved(location, true);
  const box = new oc.Bnd_Box();
  try {
    oc.BRepBndLib.AddOptimal(moved, box, false, false);
    return box.IsVoid() ? null : [[box.GetXMin(), box.GetYMin(), box.GetZMin()], [box.GetXMax(), box.GetYMax(), box.GetZMax()]];
  } finally {
    box.delete();
    moved.delete();
    location.delete();
    trsf.delete();
  }
}

const cell = (m: Mat, r: number, c: number): number => numAt(at(m, r), c);
const floats = (values: number[]): unknown[] => values.map(toFloat);
const builderM = (world: Mat): number[] => world.flatMap((row, r) => row.map((v, c) => roundHalfEven(r < 3 && c === 3 ? v / 10.0 : v, 10)));

interface WalkedLabel {
  label: XLabel;
  product: XLabel;
  instanceName: string;
  productName: string;
  base: string;
  route: string[];
  kids: XLabel[];
  isLeaf: boolean
}

export function walkLabels<T>(roots: readonly XLabel[], initial: T, visit: (node: WalkedLabel, parentState: T) => T | false): void {
  const step = (label: XLabel, parentState: T, parentPath: string[], siblingCounts: Map<string, number>): void => {
    const product = label.referred ?? label;
    const instanceName = label.name || '';
    const productName = product.name || '';
    const base = instanceName || productName || UNNAMED, count = (siblingCounts.get(base) ?? 0) + 1;
    siblingCounts.set(base, count);
    const segment = /:\d+$/.test(base) ? (count === 1 ? base : `${base}#${count}`) : `${base}:${count}`;
    const kids = children(product), route = [...parentPath, segment];
    const nextState = visit({ label, product, instanceName, productName, base, route, kids, isLeaf: kids.length === 0 }, parentState);
    if (nextState === false || !kids.length) return;
    const childCounts = new Map<string, number>();
    for (const child of kids) step(child, nextState, route, childCounts);
  };
  const rootCounts = new Map<string, number>();
  for (const root of roots) step(root, initial, [], rootCounts);
}

export function extractDocument(document: StepDocument, stem: string): Dict {
  const { oc } = document;
  const occurrences: Dict[] = [];
  const stats = new Map<string, number>();
  const boundsCache = new Map<string, [number[], number[]] | null>();
  const bump = (key: string): void => { stats.set(key, (stats.get(key) ?? 0) + 1); };
  walkLabels(document.free, identity4(), ({ label, product, instanceName, productName, base, route, isLeaf }, parentWorld) => {
    bump(instanceName ? 'named_instance' : 'synthesized_from_product');
    const world = mul(parentWorld, labelMatrix(label));
    const shape = product.shape;
    const rgb = occurrenceColour(label)?.rgb;
    const rec: Dict = { path: route.join('+'), name: base, comp: productName || base, product_entry: product.entry, m: floats(builderM(world)), color: rgb ? floats(rgb) : null, is_leaf: isLeaf, depth: route.length, c: null, bbox: null };
    if (isLeaf && !shape.IsNull()) {
      const key = [product.entry, ...[0, 1, 2].flatMap(r => [0, 1, 2].map(c => {
        const v = cell(world, r, c);
        return v === 0 ? 0 : v;
      }))].join('|');
      if (!boundsCache.has(key)) boundsCache.set(key, bbox(oc, shape, world.map((row, r) => row.map((v, c) => (r < 3 && c === 3 ? 0 : v)))));
      const bounds = boundsCache.get(key) ?? null;
      if (bounds === null) {
        bump('void_leaf');
        return false;
      }
      const t = [cell(world, 0, 3), cell(world, 1, 3), cell(world, 2, 3)];
      const mn = bounds[0].map((v, i) => v + numAt(t, i));
      const mx = bounds[1].map((v, i) => v + numAt(t, i));
      rec.c = floats([0, 1, 2].map(i => roundHalfEven((numAt(mn, i) + numAt(mx, i)) / 2.0, 4)));
      rec.bbox = [floats(mn.map(v => roundHalfEven(v, 4))), floats(mx.map(v => roundHalfEven(v, 4)))];
    }
    occurrences.push(rec);
    return world;
  });
  const leaves = occurrences.filter(row => row.is_leaf === true);
  return {
    doc: stem, occurrences,
    stats: {
      total: occurrences.length, leaves: leaves.length, unique_comps: new Set(leaves.map(row => row.comp)).size,
      max_depth: occurrences.reduce((max, row) => Math.max(max, row.depth as number), 0),
      naming: Object.fromEntries([...stats.keys()].sort().map(key => [key, stats.get(key)])),
    },
  };
}

export function pathStem(stepPath: string): string {
  const name = path.basename(stepPath.replace(/[\\/]+$/, ''));
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

export const extract = async (stepPath: string): Promise<Dict> => extractDocument(await readDocument(stepPath), pathStem(stepPath));

export function validatePayload(payload: Dict): string[] {
  const errors: string[] = [];
  const occ = (payload.occurrences ?? []) as Dict[];
  const paths = occ.map(row => row.path);
  if (paths.length !== new Set(paths).size) errors.push('duplicate paths');
  const byPath = new Set(paths.map(String));
  for (const row of occ) {
    const route = String(row.path ?? '');
    if (!route || route.split('+').some(s => !s)) errors.push(`empty path segment: ${show(route)}`);
    if (!Array.isArray(row.m) || row.m.length !== 16 || !row.m.every(v => Number.isFinite(numberValueOf(v)))) errors.push(`bad matrix: ${route}`);
    if (Number(row.depth ?? 0) > 1 && !byPath.has(route.split('+').slice(0, -1).join('+'))) errors.push(`missing parent for ${route}`);
  }
  return errors;
}

export function summary(payload: Dict): string {
  const stats = payload.stats as Dict;
  const leaves = (payload.occurrences as Dict[]).filter(row => row.is_leaf === true);
  const colorCount = leaves.filter(row => row.color !== null && row.color !== undefined).length;
  const naming = Object.entries(stats.naming as Dict).map(([key, value]) => `'${key}': ${storedText(value)}`).join(', ');
  return [
    `doc: ${storedText(payload.doc)}`,
    `occurrences: ${storedText(stats.total)}  leaves: ${storedText(stats.leaves)}  unique comps: ${storedText(stats.unique_comps)}  max depth: ${storedText(stats.max_depth)}`,
    `color coverage: ${colorCount}/${Math.max(1, leaves.length)} (${toFixedHalfEven(100.0 * colorCount / Math.max(1, leaves.length), 1)}%)`,
    `naming: {${naming}}`, 'first leaf paths:', ...leaves.slice(0, 10).map(row => `  - ${storedText(row.path)}`),
  ].join('\n');
}

export async function main(argv: string[]): Promise<number> {
  const args = new CliParser('step_structure_extract.ts', 'Extract XCAF STEP assembly structure.')
    .positional('step').option('--out').option('--summary', { action: 'store_true' })
    .parse(argv.map(token => (token === '-o' ? '--out' : token)));
  const payload = await extract(String(args.step));
  const errors = validatePayload(payload);
  if (errors.length) {
    process.stderr.write(errors.join('\n') + '\n');
    return 1;
  }
  if (args.out) fs.writeFileSync(String(args.out), dumps(payload, { indent: 2, ensureAscii: false }), 'utf8');
  if (args.summary || !args.out) process.stdout.write(summary(payload) + '\n');
  return 0;
}

runCli(import.meta.url, main);
