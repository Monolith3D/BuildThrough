import fs from 'node:fs';
import path from 'node:path';
import { at, numAt } from '../server/checked.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { matmul } from '../server/numeric.ts';
import type { Mat } from '../server/numeric.ts';
import { OperationError } from '../server/errors.ts';
import { numberValueOf, show, storedText } from '../server/json_value.ts';
import { roundHalfEven, toFixedHalfEven } from '../server/rounding.ts';
import { dumps, toFloat } from '../server/storage_json.ts';
import { freshKernel, isCompound, labelEntry, locationValues, progress, shapeTypeName } from './step_kernel.ts';
import type { Oc } from './step_kernel.ts';
import type { TDF_Label, TopLoc_Location, TopoDS_Shape } from '../core/step-assembly/occt-types.js';
import { StepFile, listOf, numberOf, refOf, textOf } from './step_text.ts';
import type { StepEntity } from './step_text.ts';

type Dict = Record<string, unknown>;
export type Rgb = [number, number, number];

interface ShapeNode {
  key: string;
  shape: TopoDS_Shape;
  compound: boolean;
  children: ShapeChild[];
}
interface ShapeChild {
  key: string;
  node: ShapeNode;
  location: TopLoc_Location;
  shape: TopoDS_Shape;
}

export interface XLabel {
  entry: string;
  name: string;
  productId: string;
  shape: TopoDS_Shape;
  location: TopLoc_Location | null;
  referred: XLabel | null;
  components: XLabel[];
  assembly: boolean;
  surf: Rgb | null;
  node: ShapeNode;
  child: ShapeChild | null;
  nextComponentTag: number;
}

export interface StepDocument {
  oc: Oc;
  file: StepFile;
  free: XLabel[];
  topLevel: XLabel[];
  bodyColours: BodyColours[];
}
export interface BodyColours { body: TopoDS_Shape | null; surf: Rgb | null; faces: { face: TopoDS_Shape; surf: Rgb }[] }

const PRODUCT_DEFINITIONS = new Set(['PRODUCT_DEFINITION', 'PRODUCT_DEFINITION_WITH_ASSOCIATED_DOCUMENTS']);
const SHAPE_REPRESENTATIONS = new Set([
  'SHAPE_REPRESENTATION', 'ADVANCED_BREP_SHAPE_REPRESENTATION', 'MANIFOLD_SURFACE_SHAPE_REPRESENTATION',
  'FACETED_BREP_SHAPE_REPRESENTATION', 'GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION',
  'GEOMETRICALLY_BOUNDED_WIREFRAME_SHAPE_REPRESENTATION', 'EDGE_BASED_WIREFRAME_SHAPE_REPRESENTATION',
  'SHELL_BASED_WIREFRAME_SHAPE_REPRESENTATION', 'CSG_SHAPE_REPRESENTATION', 'TESSELLATED_SHAPE_REPRESENTATION',
]);
const STYLED_ITEMS = new Set(['STYLED_ITEM', 'OVER_RIDING_STYLED_ITEM', 'CONTEXT_DEPENDENT_OVER_RIDING_STYLED_ITEM']);
const SHAPE_ITEMS = new Set(['MANIFOLD_SOLID_BREP', 'BREP_WITH_VOIDS', 'FACETED_BREP', 'SHELL_BASED_SURFACE_MODEL',
  'MAPPED_ITEM', 'GEOMETRIC_CURVE_SET', 'GEOMETRIC_SET', 'FACE_BASED_SURFACE_MODEL', 'SOLID_REPLICA']);
const PREDEFINED: Readonly<Record<string, Rgb>> = {
  red: [1, 0, 0], green: [0, 1, 0], blue: [0, 0, 1], yellow: [1, 1, 0],
  magenta: [1, 0, 1], cyan: [0, 1, 1], black: [0, 0, 0], white: [1, 1, 1],
};

function usefulLength(text: string): number {
  for (let index = text.length - 1; index >= 0; index -= 1) {
    const code = text.charCodeAt(index);
    if (code > 0x20 && code < 0x7f) return index + 1;
  }
  return 0;
}

export async function readDocument(stepPath: string): Promise<StepDocument> {
  const bytes = fs.readFileSync(stepPath);
  const file = new StepFile(bytes);
  const oc = await freshKernel();
  const staged = '/monolith-import.step';
  oc.FS.writeFile(staged, bytes);
  const reader = new oc.STEPControl_Reader();
  let status: unknown;
  try {
    status = reader.ReadFile(staged);
  } finally {
    oc.FS.unlink(staged);
  }
  if (status !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) {
    throw new OperationError(`STEP read failed for ${path.normalize(stepPath)}: IFSelect_ReturnStatus.${storedText(status)}`);
  }
  reader.TransferRoots(progress(oc));
  const rootCount = reader.NbShapes();
  if (rootCount <= 0) throw new OperationError(`STEP transfer failed for ${path.normalize(stepPath)}`);
  const roots: TopoDS_Shape[] = [];
  for (let index = 1; index <= rootCount; index += 1) roots.push(reader.Shape(index));
  const model = reader.StepModel();

  const scratch = new oc.TDocStd_Document(new oc.TCollection_ExtendedString('monolith-import', false));
  const tool = oc.XCAFDoc_DocumentTool.ShapeTool(scratch.Main());
  const nodes = new Map<string, ShapeNode>();
  const nodeOf = (label: TDF_Label): ShapeNode => {
    const key = labelEntry(label);
    let node = nodes.get(key);
    if (node) return node;
    const shape = oc.XCAFDoc_ShapeTool.GetShape(label);
    node = { key, shape, compound: isCompound(oc, shape), children: [] };
    nodes.set(key, node);
    if (oc.XCAFDoc_ShapeTool.IsAssembly(label)) {
      for (let tag = 1; tag <= label.NbChildren(); tag += 1) {
        const child = label.FindChild(tag, false);
        if (!oc.XCAFDoc_ShapeTool.IsComponent(child)) continue;
        const referred = new oc.TDF_Label();
        oc.XCAFDoc_ShapeTool.GetReferredShape(child, referred);
        node.children.push({
          key: labelEntry(child), node: nodeOf(referred),
          location: oc.XCAFDoc_ShapeTool.GetLocation(child), shape: oc.XCAFDoc_ShapeTool.GetShape(child),
        });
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
    if (!tool.Search(shape, label, false, true, false) || !oc.XCAFDoc_ShapeTool.IsComponent(label)) return null;
    const key = labelEntry(label);
    for (const node of nodes.values()) for (const child of node.children) if (child.key === key) return child;
    return null;
  };

  const results = new Map<number, TopoDS_Shape | null>();
  const resultOf = (entity: StepEntity): TopoDS_Shape | null => {
    if (results.has(entity.id)) return results.get(entity.id) ?? null;
    let shape: TopoDS_Shape | null = null;
    try {
      if (reader.TransferEntity(model.Value(entity.rank), progress(oc))) {
        const candidate = reader.Shape(reader.NbShapes());
        shape = candidate.IsNull() ? null : candidate;
      }
    } catch {
      shape = null;
    }
    results.set(entity.id, shape);
    return shape;
  };

  const productShapes = new Set<string>();
  const definitionNode = new Map<number, ShapeNode>();
  for (const entity of file.byRank) {
    const isDefinition = PRODUCT_DEFINITIONS.has(entity.type);
    if (!isDefinition && !SHAPE_REPRESENTATIONS.has(entity.type)) continue;
    const shape = resultOf(entity);
    const node = shape ? nodeOfShape(shape) : null;
    if (!node) continue;
    productShapes.add(node.key);
    if (isDefinition) definitionNode.set(entity.id, node);
  }

  const topLevel: XLabel[] = [];
  const shapeLabel = new Map<string, XLabel>();
  const simpleLabel = new Map<string, XLabel>();
  const componentOf = new Map<string, XLabel>();
  const newTopLevel = (node: ShapeNode, name: string, assembly: boolean): XLabel => {
    const label: XLabel = {
      entry: `0:1:1:${topLevel.length + 1}`, name, productId: '', shape: node.shape, location: null, referred: null,
      components: [], assembly, surf: null, node, child: null, nextComponentTag: 1,
    };
    topLevel.push(label);
    return label;
  };
  const xcafMap = new Map<string, XLabel>();
  const bindXcaf = (key: string, label: XLabel): void => { if (!xcafMap.has(key)) xcafMap.set(key, label); };
  const addSimple = (node: ShapeNode): XLabel => {
    let label = simpleLabel.get(node.key);
    if (!label) {
      label = newTopLevel(node, shapeTypeName(node.shape), false);
      simpleLabel.set(node.key, label);
    }
    bindXcaf('N:' + node.key, label);
    return label;
  };
  const addShape = (node: ShapeNode): XLabel => {
    const bound = shapeLabel.get('N:' + node.key);
    if (bound) return bound;
    let label: XLabel;
    const assembly = node.compound && node.children.some(child => productShapes.has(child.node.key));
    if (!assembly) {
      label = addSimple(node);
    } else {
      label = newTopLevel(node, '', true);
      for (const child of node.children) {
        const sub = addShape(child.node);
        const component: XLabel = {
          entry: `${label.entry}:${label.nextComponentTag}`, name: `=>[${sub.entry}]`, productId: '', shape: child.shape,
          location: child.location, referred: sub, components: [], assembly: false, surf: null, node: child.node,
          child, nextComponentTag: 1,
        };
        bindXcaf(child.location.IsIdentity() ? 'N:' + child.node.key : 'C:' + child.key, component);
        label.nextComponentTag += 1;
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

  const labelOfShape = (shape: TopoDS_Shape | null): XLabel | null => {
    if (!shape) return null;
    if (shape.Location().IsIdentity()) {
      const node = nodeOfShape(shape);
      return node ? shapeLabel.get('N:' + node.key) ?? null : null;
    }
    const child = childOfShape(shape);
    return child ? shapeLabel.get('C:' + child.key) ?? componentOf.get(child.key) ?? null : null;
  };
  let name = '';
  for (const entity of file.byRank) {
    if (entity.type === 'NEXT_ASSEMBLY_USAGE_OCCURRENCE') {
      const args = file.args(entity);
      const [id, occurrenceName, description] = [textOf(args[0]), textOf(args[1]), textOf(args[2])];
      if (sharedByDefinitionShape(file, entity.id)) {
        if (description !== null && usefulLength(description) > 0) name = description;
        else if (occurrenceName !== null && usefulLength(occurrenceName) > 0) name = occurrenceName;
        else if (id !== null) name = id;
        else name = '';
      }
      const label = labelOfShape(resultOf(entity));
      if (label) label.name = name;
    } else if (PRODUCT_DEFINITIONS.has(entity.type)) {
      const formation = file.get(refOf(file.args(entity)[2]));
      const product = formation && formation.type.startsWith('PRODUCT_DEFINITION_FORMATION') ? file.get(refOf(file.args(formation)[2])) : undefined;
      let productId = '';
      if (!product || product.type !== 'PRODUCT') name = '';
      else {
        const args = file.args(product);
        const [id, productName] = [textOf(args[0]), textOf(args[1])];
        productId = id ?? '';
        if (productName !== null && usefulLength(productName) > 0) name = productName;
        else if (id !== null) name = id;
        else name = '';
      }
      const label = labelOfShape(resultOf(entity));
      if (label) {
        label.name = name;
        label.productId = productId;
      }
    }
  }

  const xcafLabelOf = (shape: TopoDS_Shape | null): XLabel | null => {
    if (!shape) return null;
    if (shape.Location().IsIdentity()) {
      const node = nodeOfShape(shape);
      return node ? xcafMap.get('N:' + node.key) ?? null : null;
    }
    const child = childOfShape(shape);
    return child ? xcafMap.get('C:' + child.key) ?? null : null;
  };
  const bodyColours = readColors(file, resultOf, labelOfShape, xcafLabelOf, nodeOfShape, shapeLabel);
  return { oc, file, free, topLevel, bodyColours };
}

function sharedByDefinitionShape(file: StepFile, id: number): boolean {
  let cache = definitionShapeTargets.get(file);
  if (!cache) {
    cache = new Set();
    for (const entity of file.byRank) {
      if (entity.type !== 'PRODUCT_DEFINITION_SHAPE') continue;
      const target = refOf(file.args(entity)[2]);
      if (target !== null) cache.add(target);
    }
    definitionShapeTargets.set(file, cache);
  }
  return cache.has(id);
}
const definitionShapeTargets = new WeakMap<StepFile, Set<number>>();

interface StyleColours { surf: StepEntity | null; render: StepEntity | null; component: boolean; contextSr: number | null }

function styleColours(file: StepFile, style: StepEntity): StyleColours {
  const out: StyleColours = { surf: null, render: null, component: false, contextSr: null };
  for (const psaArg of listOf(file.args(style)[1])) {
    const psa = file.get(refOf(psaArg));
    if (!psa || (psa.type !== 'PRESENTATION_STYLE_ASSIGNMENT' && psa.type !== 'PRESENTATION_STYLE_BY_CONTEXT')) continue;
    const psaArgs = file.args(psa);
    const selects = listOf(psaArgs[0]);
    out.component = true;
    if (psa.type === 'PRESENTATION_STYLE_BY_CONTEXT' && out.contextSr === null) {
      const context = file.get(refOf(psaArgs[1]));
      if (context && SHAPE_REPRESENTATIONS.has(context.type)) out.contextSr = context.id;
    }
    for (const selectArg of selects) {
      const select = file.get(refOf(selectArg));
      if (!select || select.type !== 'SURFACE_STYLE_USAGE') continue;
      const side = file.get(refOf(file.args(select)[1]));
      if (!side || side.type !== 'SURFACE_SIDE_STYLE') continue;
      const elements = listOf(file.args(side)[1]);
      for (const elementArg of elements) {
        const element = file.get(refOf(elementArg));
        if (!element) continue;
        if (element.type === 'SURFACE_STYLE_FILL_AREA') {
          const area = file.get(refOf(file.args(element)[0]));
          if (!area || area.type !== 'FILL_AREA_STYLE') continue;
          for (const fillArg of listOf(file.args(area)[1])) {
            const fill = file.get(refOf(fillArg));
            if (!fill || fill.type !== 'FILL_AREA_STYLE_COLOUR') continue;
            if (out.surf === null || elements.length === 1) out.surf = file.get(refOf(file.args(fill)[1])) ?? null;
          }
        } else if (element.type === 'SURFACE_STYLE_RENDERING' || element.type === 'SURFACE_STYLE_RENDERING_WITH_PROPERTIES') {
          out.render = file.get(refOf(file.args(element)[1])) ?? null;
        }
      }
    }
  }
  return out;
}

function srgbToLinear(value: number): number {
  return Math.fround(value <= 0.04045 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4));
}

function decodeColour(file: StepFile, colour: StepEntity): Rgb {
  const types = file.types(colour);
  if (types.includes('COLOUR_RGB')) {
    const args = colour.type ? file.args(colour) : file.parts(colour).get('COLOUR_RGB') ?? [];
    let [r, g, b] = [numberOf(args[1]) ?? 0, numberOf(args[2]) ?? 0, numberOf(args[3]) ?? 0];
    if (r > 1 || g > 1 || b > 1) {
      let norm = r;
      if (norm < g) norm = g;
      if (norm < b) norm = b;
      [r, g, b] = [r / norm, g / norm, b / norm];
    }
    return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
  }
  return PREDEFINED[textOf(file.args(colour)[0]) ?? ''] ?? [1, 1, 0];
}

const FACE_ITEMS = new Set(['ADVANCED_FACE', 'FACE_SURFACE']), BODY_ITEMS = new Set(['MANIFOLD_SOLID_BREP', 'BREP_WITH_VOIDS', 'SHELL_BASED_SURFACE_MODEL']);
function readColors(
  file: StepFile,
  resultOf: (entity: StepEntity) => TopoDS_Shape | null,
  labelOfShape: (shape: TopoDS_Shape | null) => XLabel | null,
  xcafLabelOf: (shape: TopoDS_Shape | null) => XLabel | null,
  nodeOfShape: (shape: TopoDS_Shape) => ShapeNode | null,
  shapeLabel: Map<string, XLabel>,
): BodyColours[] {
  const styles: StepEntity[] = [];
  const seen = new Set<number>();
  const add = (entity: StepEntity | undefined): void => {
    if (!entity || !STYLED_ITEMS.has(entity.type) || seen.has(entity.id)) return;
    seen.add(entity.id);
    styles.push(entity);
  };
  for (const entity of file.byRank) {
    if (entity.type === 'MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION' || entity.type === 'DRAUGHTING_MODEL') {
      for (const item of listOf(file.args(entity)[1])) add(file.get(refOf(item)));
    } else if (entity.type === 'STYLED_ITEM') {
      add(entity);
    } else if (SHAPE_REPRESENTATIONS.has(entity.type)) {
      for (const item of listOf(file.args(entity)[1])) add(file.get(refOf(item)));
    }
  }
  const invisible = new Set<number>();
  for (const entity of file.byRank) {
    if (entity.type !== 'INVISIBILITY') continue;
    for (const item of listOf(file.args(entity)[0])) {
      const id = refOf(item);
      if (id !== null) invisible.add(id);
    }
  }
  const occurrenceOfSr = (srId: number): StepEntity | null => {
    for (const sdr of file.byRank) {
      if (sdr.type !== 'SHAPE_DEFINITION_REPRESENTATION' || refOf(file.args(sdr)[1]) !== srId) continue;
      const pds = file.get(refOf(file.args(sdr)[0]));
      if (!pds || pds.type !== 'PRODUCT_DEFINITION_SHAPE') continue;
      const usage = file.get(refOf(file.args(pds)[2]));
      if (!usage) continue;
      if (usage.type === 'SPECIFIED_HIGHER_USAGE_OCCURRENCE') return null;
      if (usage.type === 'NEXT_ASSEMBLY_USAGE_OCCURRENCE') return usage;
    }
    return null;
  };
  const owners = new Map<number, number>(), bodies = new Map<number, BodyColours>(), shells = (body: StepEntity) => body.type === 'SHELL_BASED_SURFACE_MODEL' ? listOf(file.args(body)[1]) : [file.args(body)[1]];
  for (const body of file.byRank.filter(entity => BODY_ITEMS.has(entity.type))) for (const shell of shells(body)) for (const face of listOf(file.args(file.get(refOf(shell)) ?? body)[1])) owners.set(refOf(face) ?? -1, body.id);
  const bodyOf = (id: number): BodyColours => bodies.get(id) ?? (bodies.set(id, { body: resultOf(file.get(id) as StepEntity), surf: null, faces: [] }).get(id) as BodyColours);
  for (const style of styles) {
    const colours = styleColours(file, style);
    const visible = !invisible.has(style.id);
    if (!colours.surf && !colours.render && visible) continue;
    const item = file.get(refOf(file.args(style)[2]));
    if (item && FACE_ITEMS.has(item.type)) {
      const colour = colours.render ?? colours.surf, face = colour ? resultOf(item) : null, owner = owners.get(item.id);
      if (colour && face && owner !== undefined) bodyOf(owner).faces.push({ face, surf: decodeColour(file, colour) });
      continue;
    }
    if (!item || !SHAPE_ITEMS.has(item.type)) continue;
    let shape: TopoDS_Shape | null = resultOf(item);
    if (colours.component && colours.contextSr !== null) {
      const usage = occurrenceOfSr(colours.contextSr);
      if (usage === null) continue;
      const component = labelOfShape(resultOf(usage));
      if (component) shape = component.shape;
    }
    if (!shape) continue;
    const colour = colours.render ?? colours.surf;
    if (!colour) continue;
    const surf = decodeColour(file, colour);
    const target = xcafLabelOf(shape);
    if (target) {
      target.surf = surf;
      continue;
    }
    const node = nodeOfShape(shape);
    const assembly = node ? shapeLabel.get('N:' + node.key) : undefined;
    if (node && assembly?.assembly) {
      for (const child of node.children) {
        const component = xcafLabelOf(child.shape);
        if (component) component.surf = surf;
      }
    } else if (BODY_ITEMS.has(item.type)) bodyOf(item.id).surf = surf;
  }
  return [...bodies.values()].filter(entry => entry.body !== null);
}

function labelColour(label: XLabel | null): Rgb | null {
  return label ? label.surf : null;
}

export function children(label: XLabel): XLabel[] {
  return label.assembly ? label.components : [];
}

function matFromLocation(location: TopLoc_Location): Mat {
  const values = locationValues(location);
  return [values.slice(0, 4), values.slice(4, 8), values.slice(8, 12), [0, 0, 0, 1]];
}

function labelMatrix(label: XLabel): Mat {
  return matFromLocation(label.location ?? label.shape.Location());
}

function colorOf(labels: XLabel[]): number[] | null {
  for (const label of labels) {
    const rgb = labelColour(label);
    if (rgb) return rgb.map(value => roundHalfEven(value, 6));
  }
  return null;
}

export function occurrenceColor(label: XLabel): number[] | null {
  const product = label.referred ?? label;
  const located = label !== product && label.location !== null && !label.location.IsIdentity();
  return colorOf(located ? [label, product] : [product]);
}

export function bbox(oc: Oc, shape: TopoDS_Shape, world: Mat): [number[], number[]] | null {
  if (shape.IsNull()) return null;
  const trsf = new oc.gp_Trsf();
  const row0 = at(world, 0), row1 = at(world, 1), row2 = at(world, 2);
  trsf.SetValues(
    numAt(row0, 0), numAt(row0, 1), numAt(row0, 2), numAt(row0, 3),
    numAt(row1, 0), numAt(row1, 1), numAt(row1, 2), numAt(row1, 3),
    numAt(row2, 0), numAt(row2, 1), numAt(row2, 2), numAt(row2, 3),
  );
  const location = new oc.TopLoc_Location(trsf);
  const moved = shape.Moved(location, true);
  const box = new oc.Bnd_Box();
  try {
    oc.BRepBndLib.AddOptimal(moved, box, false, false);
    if (box.IsVoid()) return null;
    return [[box.GetXMin(), box.GetYMin(), box.GetZMin()], [box.GetXMax(), box.GetYMax(), box.GetZMax()]];
  } finally {
    box.delete();
    moved.delete();
    location.delete();
    trsf.delete();
  }
}

function builderM(world: Mat): number[] {
  const out: number[] = [];
  world.forEach((row, r) => row.forEach((value, c) => {
    out.push(roundHalfEven(r < 3 && c === 3 ? value / 10.0 : value, 10));
  }));
  return out;
}

const cell = (m: Mat, r: number, c: number): number => numAt(at(m, r), c);

const IDENTITY: Mat = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];

function floats(values: number[]): unknown[] {
  return values.map(value => toFloat(value));
}

export function extractDocument(document: StepDocument, stem: string): Dict {
  const { oc } = document;
  const occurrences: Dict[] = [];
  const stats = new Map<string, number>();
  const bump = (key: string): void => { stats.set(key, (stats.get(key) ?? 0) + 1); };
  const boundsCache = new Map<string, [number[], number[]] | null>();

  const walk = (label: XLabel, parentWorld: Mat, parentPath: string[], siblingCounts: Map<string, number>): void => {
    const product = label.referred ?? label;
    const instanceName = label.name;
    const productName = product.name;
    const base = instanceName || productName || 'unnamed';
    bump(instanceName ? 'named_instance' : 'synthesized_from_product');
    const count = (siblingCounts.get(base) ?? 0) + 1;
    siblingCounts.set(base, count);
    const segment = /:\d+$/.test(base) ? (count === 1 ? base : `${base}#${count}`) : `${base}:${count}`;
    const world = matmul(parentWorld, labelMatrix(label));
    const childLabels = children(product);
    const route = [...parentPath, segment];
    const shape = product.shape;
    const isLeaf = childLabels.length === 0;
    const rec: Dict = {
      path: route.join('+'),
      name: base,
      comp: productName || base,
      product_entry: product.entry,
      m: floats(builderM(world)),
      color: (() => {
        const rgb = occurrenceColor(label);
        return rgb ? floats(rgb) : null;
      })(),
      is_leaf: isLeaf,
      depth: route.length,
    };
    if (isLeaf && !shape.IsNull()) {
      const rotation = [0, 1, 2].flatMap(r => [0, 1, 2].map(c => cell(world, r, c)));
      const key = [product.entry, ...rotation.map(value => (value === 0 ? 0 : value))].join('|');
      if (!boundsCache.has(key)) {
        const oriented = world.map((row, r) => row.map((value, c) => (r < 3 && c === 3 ? 0 : value)));
        boundsCache.set(key, bbox(oc, shape, oriented));
      }
      const bounds = boundsCache.get(key) ?? null;
      if (bounds === null) {
        bump('void_leaf');
        return;
      }
      const t = [cell(world, 0, 3), cell(world, 1, 3), cell(world, 2, 3)];
      const mn = bounds[0].map((value, i) => value + numAt(t, i));
      const mx = bounds[1].map((value, i) => value + numAt(t, i));
      const c = [0, 1, 2].map(i => (numAt(mn, i) + numAt(mx, i)) / 2.0);
      rec.c = floats(c.map(value => roundHalfEven(value, 4)));
      rec.bbox = [floats(mn.map(value => roundHalfEven(value, 4))), floats(mx.map(value => roundHalfEven(value, 4)))];
    } else {
      rec.c = null;
      rec.bbox = null;
    }
    occurrences.push(rec);
    if (!isLeaf) {
      const childCounts = new Map<string, number>();
      for (const child of childLabels) walk(child, world, route, childCounts);
    }
  };
  const rootCounts = new Map<string, number>();
  for (const root of document.free) walk(root, IDENTITY, [], rootCounts);

  const leaves = occurrences.filter(row => row.is_leaf === true);
  const naming: Dict = {};
  for (const key of [...stats.keys()].sort()) naming[key] = stats.get(key);
  return {
    doc: stem,
    occurrences,
    stats: {
      total: occurrences.length,
      leaves: leaves.length,
      unique_comps: new Set(leaves.map(row => row.comp)).size,
      max_depth: occurrences.reduce((max, row) => Math.max(max, row.depth as number), 0),
      naming,
    },
  };
}

export function pathStem(stepPath: string): string {
  const name = path.basename(stepPath.replace(/[\\/]+$/, ''));
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

export async function extract(stepPath: string): Promise<Dict> {
  const document = await readDocument(stepPath);
  return extractDocument(document, pathStem(stepPath));
}

function finiteMatrix(m: unknown): boolean {
  return Array.isArray(m) && m.length === 16 && m.every(value => Number.isFinite(numberValueOf(value)));
}

export function validatePayload(payload: Dict): string[] {
  const errors: string[] = [];
  const occ = (payload.occurrences ?? []) as Dict[];
  const paths = occ.map(row => row.path);
  if (paths.length !== new Set(paths).size) errors.push('duplicate paths');
  const byPath = new Set(paths.map(value => String(value)));
  for (const row of occ) {
    const route = String(row.path ?? '');
    if (!route || route.split('+').some(segment => !segment)) errors.push(`empty path segment: ${show(route)}`);
    if (!finiteMatrix(row.m ?? [])) errors.push(`bad matrix: ${route}`);
    if (Number(row.depth ?? 0) > 1) {
      const parent = route.split('+').slice(0, -1).join('+');
      if (!byPath.has(parent)) errors.push(`missing parent for ${route}`);
    }
  }
  return errors;
}

export function summary(payload: Dict): string {
  const stats = payload.stats as Dict;
  const leaves = (payload.occurrences as Dict[]).filter(row => row.is_leaf === true);
  const colorCount = leaves.filter(row => row.color !== null && row.color !== undefined).length;
  const naming = Object.entries(stats.naming as Dict).map(([key, value]) => `'${key}': ${storedText(value)}`).join(', ');
  const lines = [
    `doc: ${storedText(payload.doc)}`,
    `occurrences: ${storedText(stats.total)}  leaves: ${storedText(stats.leaves)}  unique comps: ${storedText(stats.unique_comps)}  max depth: ${storedText(stats.max_depth)}`,
    `color coverage: ${colorCount}/${Math.max(1, leaves.length)} (${toFixedHalfEven(100.0 * colorCount / Math.max(1, leaves.length), 1)}%)`,
    `naming: {${naming}}`,
    'first leaf paths:',
  ];
  for (const row of leaves.slice(0, 10)) lines.push(`  - ${storedText(row.path)}`);
  return lines.join('\n');
}

export async function main(argv: string[]): Promise<number> {
  const parser = new CliParser('step_structure_extract.ts', 'Extract XCAF STEP assembly structure.')
    .positional('step')
    .option('--out')
    .option('--summary', { action: 'store_true' });
  const args = parser.parse(argv.map(token => (token === '-o' ? '--out' : token)));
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
