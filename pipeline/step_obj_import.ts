import fs from 'node:fs';
import path from 'node:path';
import { at, f64At, got, i32At, must, numAt } from '../server/checked.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { mean1d, transformPoints } from '../server/numeric.ts';
import { OperationError, errorText } from '../server/errors.ts';
import { compareCodePoints, floatText, isObject, numberValueOf } from '../server/json_value.ts';
import { formatSignificant, roundHalfEven, toFixedHalfEven } from '../server/rounding.ts';
import { trimText } from '../server/text.ts';
import { dumps, toFloat } from '../server/storage_json.ts';
import { geomHash } from './asset_identity.ts';
import * as fas from './fusion_appearance_source.ts';
import * as nm from './normalize_materials.ts';
import * as oms from './obj_master_split.ts';
import { APPEARANCE_RGB_255, classify, mappingTable, roundedRgb } from './rgb_appearance_palette.ts';
import * as fidelity from './source_fidelity.ts';
import { catalogueFile, designFromPart, readCatalogue, type CataloguePart } from './frame_hardware_steps.ts';
import { chordToleranceMm, MESH_METHOD, partGlbProblems } from './mesh_rules.ts';
import { accessorData, accessorValues, readGlbBytes } from './quantize_glb.ts';
import { meshVolumeMm3 } from '../core/frame-geometry.ts';
import { pathSegments } from './project_manifest.ts';
import { ruleMesh, sani, shapeMesh } from './step_mesh_probe.ts';
import * as sx from './step_structure_extract.ts';
import type { TopoDS_Face, TopoDS_Shape } from '../core/step-assembly/occt-types.js';
import type { Oc } from './step_kernel.ts';

type Dict = Record<string, unknown>;
type Rgb = [number, number, number];

const ROMAN_SECTION_RE = /^_?(?:I|II|III|IV|V|VI|VII|VIII|IX|X|XI|XII)_/i;
export const UNKNOWN_MATERIAL = '_unmapped';

const floats = (values: readonly number[]): unknown[] => values.map(value => toFloat(value));

function cleanName(value: unknown, fallback = 'unnamed'): string {
  const name = trimText(value === null || value === undefined || value === '' ? '' : String(value));
  return name || fallback;
}

function jsonDump(target: string, payload: unknown): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, dumps(payload, { indent: 2, ensureAscii: false }), 'utf8');
}

const lower = (text: string): string => text.toLowerCase();

function sortByLower(values: Iterable<string>): string[] {
  return [...values].sort((a, b) => compareCodePoints(lower(a), lower(b)) || compareCodePoints(a, b));
}

function safeNames(comps: string[]): Map<string, string> {
  const used = new Map<string, string>();
  const out = new Map<string, string>();
  sortByLower(comps).forEach((comp, index) => {
    const base = sani(cleanName(comp)) || `component_${String(index).padStart(3, '0')}`;
    let safe = base;
    let n = 2;
    while (used.has(lower(safe)) && used.get(lower(safe)) !== comp) {
      safe = `${base}_${n}`;
      n += 1;
    }
    used.set(lower(safe), comp);
    out.set(comp, safe);
  });
  return out;
}

function wrappedPath(route: string, wrapSection: string | null): string {
  if (!wrapSection) return route;
  const first = at((route || '').split('+', 1), 0);
  if (ROMAN_SECTION_RE.test(first)) return route;
  let section = trimText(wrapSection).replace(/^\++|\++$/g, '');
  if (!section) return route;
  if (!section.includes(':')) section = `${section}:1`;
  return `${section}+${route}`;
}

function segmentBase(segment: string): string {
  return (segment || '').replace(/(?::\d+|#\d+)+$/, '');
}

function parentHint(route: string): string {
  const segments = String(route || '').split('+');
  if (segments.length >= 2) return segmentBase(at(segments, segments.length - 2));
  return segmentBase(segments.length ? at(segments, segments.length - 1) : 'component');
}

export function localShapeKey(oc: Oc, shape: TopoDS_Shape): number[] | null {
  const bounds = sx.bbox(oc, shape, [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]);
  if (bounds === null) return null;
  return [...bounds[0], ...bounds[1]].map(value => roundHalfEven(value, 3));
}

interface Product {
  name: string;
  source_name: string;
  product_id: string;
  shape: TopoDS_Shape;
  shape_key: string;
  occurrences: number;
  colors: Map<string, { rgb: Rgb; count: number }>;
}

export function leafProductsByPath(document: sx.StepDocument): [Map<string, string>, Map<string, Product>] {
  interface RawLeaf { path: string; base_comp: string; hint: string; shape: TopoDS_Shape; shape_key: string; product_id: string; color: number[] | null }
  const raw: RawLeaf[] = [];
  const walk = (label: sx.XLabel, parentPath: string[], siblingCounts: Map<string, number>): void => {
    const product = label.referred ?? label;
    const instanceName = label.name || '';
    const productName = product.name || '';
    const base = instanceName || productName || 'unnamed';
    const count = (siblingCounts.get(base) ?? 0) + 1;
    siblingCounts.set(base, count);
    const segment = /:\d+$/.test(base) ? (count === 1 ? base : `${base}#${count}`) : `${base}:${count}`;
    const kids = sx.children(product);
    const route = [...parentPath, segment];
    const shape = product.shape;
    if (kids.length) {
      const childCounts = new Map<string, number>();
      for (const child of kids) walk(child, route, childCounts);
      return;
    }
    if (shape.IsNull()) return;
    raw.push({
      path: route.join('+'),
      base_comp: cleanName(productName || base),
      hint: parentHint(route.join('+')),
      shape,
      shape_key: product.entry,
      product_id: trimText(product.productId),
      color: sx.occurrenceColor(label),
    });
  };
  const rootCounts = new Map<string, number>();
  for (const root of document.free) walk(root, [], rootCounts);

  const baseKeys = new Map<string, Set<string>>();
  const groups = new Map<string, { base: string; shapeKey: string; leaves: RawLeaf[] }>();
  for (const leaf of raw) {
    const key = JSON.stringify([leaf.base_comp, leaf.shape_key]);
    const keys = baseKeys.get(leaf.base_comp);
    if (keys === undefined) baseKeys.set(leaf.base_comp, new Set([leaf.shape_key]));
    else keys.add(leaf.shape_key);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { base: leaf.base_comp, shapeKey: leaf.shape_key, leaves: [leaf] });
    else group.leaves.push(leaf);
  }
  const pathToComp = new Map<string, string>();
  const products = new Map<string, Product>();
  const generic = new Set(['solid', 'unnamed', 'body']);
  const ordered = [...groups.values()].sort((a, b) =>
    compareCodePoints(lower(a.base), lower(b.base)) || compareCodePoints(at(a.leaves, 0).path, at(b.leaves, 0).path));
  const used = new Set<string>();
  const named: fidelity.NamedComponent[] = ordered.map(group => {
    const first = at(group.leaves, 0);
    const cleanBase = cleanName(group.base);
    let comp: string;
    if (got(baseKeys, group.base).size === 1) comp = cleanBase;
    else {
      const hint = sani(first.hint) || 'shape';
      comp = generic.has(lower(cleanBase)) ? `${hint}__${cleanBase}` : `${cleanBase}__${hint}`;
    }
    const rawComp = comp;
    let n = 2;
    while (used.has(lower(comp))) {
      comp = `${rawComp}_${n}`;
      n += 1;
    }
    used.add(lower(comp));
    const firstPath = sortByLower(group.leaves.map(leaf => leaf.path))[0] ?? first.path;
    const bounds = localShapeKey(document.oc, first.shape);
    const tags = [sani(first.product_id), bounds === null ? '' : `geo_${fidelity.shortTag(JSON.stringify(bounds))}`, `occ_${fidelity.shortTag(firstPath)}`];
    return { comp, base: comp, tags };
  });
  const comps = fidelity.distinctComponentNames(named);
  for (const [index, group] of ordered.entries()) {
    const first = at(group.leaves, 0);
    const cleanBase = cleanName(group.base);
    const comp = at(comps, index);
    const colors = new Map<string, { rgb: Rgb; count: number }>();
    for (const leaf of group.leaves) {
      pathToComp.set(leaf.path, comp);
      const rgb = roundedRgb(leaf.color);
      if (rgb !== null) {
        const key = rgb.join(',');
        const entry = colors.get(key);
        if (entry) entry.count += 1;
        else colors.set(key, { rgb, count: 1 });
      }
    }
    products.set(comp, {
      name: comp, source_name: cleanBase, product_id: first.product_id, shape: first.shape, shape_key: group.shapeKey,
      occurrences: group.leaves.length, colors,
    });
  }
  return [pathToComp, products];
}

export interface BrepSignature { volume: number; area: number; moments: [number, number, number]; chirality: number }

interface MassProps { Mass(): number; CentreOfMass(): { X(): number; Y(): number; Z(): number }; MomentOfInertia(axis: unknown): number }

export function brepSignature(oc: Oc, shape: TopoDS_Shape): BrepSignature | null {
  if (shape.IsNull()) return null;
  const volumeProps = new oc.GProp_GProps() as unknown as MassProps;
  oc.BRepGProp.VolumeProperties(shape, volumeProps as never, false, false, false);
  const surface = new oc.GProp_GProps() as unknown as MassProps;
  oc.BRepGProp.SurfaceProperties(shape, surface as never, false, false);
  const volume = volumeProps.Mass(), area = surface.Mass();
  if (!(Math.abs(volume) > 0) || !(area > 0)) return null;
  const centre = volumeProps.CentreOfMass();
  const origin = new oc.gp_Pnt(centre.X(), centre.Y(), centre.Z());
  const about = (x: number, y: number, z: number): number => {
    const length = Math.hypot(x, y, z);
    return volumeProps.MomentOfInertia(new oc.gp_Ax1(origin, new oc.gp_Dir(x / length, y / length, z / length)));
  };
  const xx = about(1, 0, 0), yy = about(0, 1, 0), zz = about(0, 0, 1);
  const xy = about(1, 1, 0) - (xx + yy) / 2, xz = about(1, 0, 1) - (xx + zz) / 2, yz = about(0, 1, 1) - (yy + zz) / 2;
  const [values, axes] = symmetricEigen([[xx, xy, xz], [xy, yy, yz], [xz, yz, zz]]);
  const scale = Math.max(...values.map(Math.abs), 1e-300);
  let chirality = values.every((value, index) => index === 0 || Math.abs(value - numAt(values, index - 1)) > 1e-6 * scale) ? 1 : 0;
  if (chirality) {
    const faces: [number, number, number, number][] = [];
    const explorer = new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
    while (explorer.More()) {
      const props = new oc.GProp_GProps() as unknown as MassProps;
      oc.BRepGProp.SurfaceProperties(explorer.Current(), props as never, false, false);
      const at = props.CentreOfMass();
      faces.push([props.Mass(), at.X() - centre.X(), at.Y() - centre.Y(), at.Z() - centre.Z()]);
      explorer.Next();
    }
    const reach = Math.cbrt(Math.abs(volume));
    const oriented = axes.map(axis => {
      const skew = faces.reduce((sum, [weight, x, y, z]) => sum + weight * (x * numAt(axis, 0) + y * numAt(axis, 1) + z * numAt(axis, 2)) ** 3, 0);
      if (Math.abs(skew) <= 1e-9 * area * reach ** 3) return null;
      return skew > 0 ? axis : axis.map(value => -value);
    });
    if (oriented.some(axis => axis === null)) chirality = 0;
    else {
      const [a, b, c] = [0, 1, 2].map(index => oriented[index] ?? [0, 0, 0]) as [number[], number[], number[]];
      const det = numAt(a, 0) * (numAt(b, 1) * numAt(c, 2) - numAt(b, 2) * numAt(c, 1))
        - numAt(a, 1) * (numAt(b, 0) * numAt(c, 2) - numAt(b, 2) * numAt(c, 0))
        + numAt(a, 2) * (numAt(b, 0) * numAt(c, 1) - numAt(b, 1) * numAt(c, 0));
      chirality = det > 0 ? 1 : -1;
    }
  }
  return { volume: Math.abs(volume), area, moments: [numAt(values, 0), numAt(values, 1), numAt(values, 2)], chirality };
}

function symmetricEigen(input: number[][]): [number[], number[][]] {
  const a = input.map(row => [...row]);
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const get2 = (m: number[][], i: number, j: number): number => numAt(at(m, i), j);
  const set2 = (m: number[][], i: number, j: number, value: number): void => { at(m, i)[j] = value; };
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = Math.abs(get2(a, 0, 1)) + Math.abs(get2(a, 0, 2)) + Math.abs(get2(a, 1, 2));
    if (off <= 1e-15 * (Math.abs(get2(a, 0, 0)) + Math.abs(get2(a, 1, 1)) + Math.abs(get2(a, 2, 2)) + 1e-300)) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      const apq = get2(a, p, q);
      if (apq === 0) continue;
      const theta = (get2(a, q, q) - get2(a, p, p)) / (2 * apq);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), sn = t * c;
      for (let k = 0; k < 3; k++) {
        const akp = get2(a, k, p), akq = get2(a, k, q);
        set2(a, k, p, c * akp - sn * akq);
        set2(a, k, q, sn * akp + c * akq);
      }
      for (let k = 0; k < 3; k++) {
        const apk = get2(a, p, k), aqk = get2(a, q, k);
        set2(a, p, k, c * apk - sn * aqk);
        set2(a, q, k, sn * apk + c * aqk);
      }
      for (let k = 0; k < 3; k++) {
        const vkp = get2(v, k, p), vkq = get2(v, k, q);
        set2(v, k, p, c * vkp - sn * vkq);
        set2(v, k, q, sn * vkp + c * vkq);
      }
    }
  }
  const order = [0, 1, 2].sort((i, j) => get2(a, i, i) - get2(a, j, j));
  return [order.map(i => get2(a, i, i)), order.map(i => [get2(v, 0, i), get2(v, 1, i), get2(v, 2, i)])];
}

function dominantProductRgb(product: Product | null): Rgb | null {
  if (!product || !product.colors.size) return null;
  let best: { rgb: Rgb; count: number } | null = null;
  for (const entry of product.colors.values()) if (best === null || entry.count > best.count) best = entry;
  return must(best, 'the dominant product colour').rgb;
}

function materialForProduct(product: Product | null): [string, number, Rgb | null] {
  const rgb = dominantProductRgb(product);
  const [appearance, confidence] = classify(rgb);
  return [appearance || '_unmapped', confidence, rgb];
}

function readMtlColors(objPath: string): Map<string, Rgb> {
  const colors = new Map<string, Rgb>();
  let current: string | null = null;
  const candidates: string[] = [];
  try {
    const handle = fs.openSync(objPath, 'r');
    try {
      const buffer = Buffer.alloc(1 << 22);
      let carry = '';
      for (;;) {
        const read = fs.readSync(handle, buffer, 0, buffer.length, null);
        const text = carry + (read > 0 ? buffer.toString('latin1', 0, read) : '');
        const lines = text.split(/\r\n|\r|\n/);
        carry = read > 0 ? lines.pop() ?? '' : '';
        for (const line of lines) {
          const s = trimText(Buffer.from(line, 'latin1').toString('utf8'));
          if (s.startsWith('mtllib ')) candidates.push(path.join(path.dirname(objPath), trimText(s.slice(7).replace(/^\s+/, ''))));
        }
        if (read <= 0) break;
      }
    } finally {
      fs.closeSync(handle);
    }
  } catch {
    return colors;
  }
  if (!candidates.length) candidates.push(objPath.replace(/\.[^.\\/]*$/, '') + '.mtl');
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    for (const line of fs.readFileSync(candidate, 'utf8').split(/\r\n|\r|\n/)) {
      const parts = trimText(line).split(/\s+/).filter(Boolean);
      if (!parts.length) continue;
      if (parts[0] === 'newmtl' && parts.length > 1) current = parts.slice(1).join(' ');
      else if (parts[0] === 'Kd' && current && parts.length >= 4) {
        const values = parts.slice(1, 4).map(Number);
        if (values.every(value => !Number.isNaN(value))) colors.set(current, values as Rgb);
      }
    }
  }
  return colors;
}

function mtlColor(name: string, mtlColors: Map<string, Rgb> | null): Rgb | null {
  if (!mtlColors || !mtlColors.size) return null;
  const exact = mtlColors.get(name);
  if (exact) return exact;
  const want = nm.canonicalMaterialKey(name);
  for (const [rawName, color] of mtlColors) if (nm.canonicalMaterialKey(rawName) === want) return color;
  return null;
}

function writeMtl(target: string, materials: string[], mtlColors: Map<string, Rgb> | null = null): void {
  const lines: string[] = [];
  for (const name of materials) {
    const color = mtlColor(name, mtlColors);
    let rgb: number[];
    if (color) rgb = color;
    else {
      const rgb255 = APPEARANCE_RGB_255.get(name) ?? got(APPEARANCE_RGB_255, '_unmapped');
      rgb = rgb255.map(value => value / 255.0);
    }
    lines.push(`newmtl ${name}`, `Kd ${rgb.map(value => toFixedHalfEven(value, 6)).join(' ')}`,
      'Ka 0.000000 0.000000 0.000000', 'Ks 0.200000 0.200000 0.200000', 'Ns 64.000000', '');
  }
  fs.writeFileSync(target, lines.join('\n'), 'utf8');
}

function normalMaterial(value: unknown, fallback = UNKNOWN_MATERIAL, appearanceSource: Dict | null = null): string {
  const raw = cleanName(value, fallback);
  const resolved = fas.resolveName(raw, appearanceSource);
  if (resolved !== nm.displayMaterialName(raw)) return resolved;
  return nm.normalizedMaterialName(raw, APPEARANCE_RGB_255.keys()) || fallback;
}

const g9 = (value: number): string => formatSignificant(value, 9);
const mtlPath = (objPath: string): string => objPath.replace(/\.[^.\\/]*$/, '') + '.mtl';
const stemOf = (target: string): string => path.basename(target).replace(/\.[^.]*$/, '');

export interface Body {
  verts: Float64Array;
  normals: Float64Array;
  tris: Int32Array;
  face_materials: string[];
  material: string;
  source_unit?: string;
  source_index?: number;
  triangles?: number;
}

function bodyMaterials(body: Body): string[] {
  return body.face_materials.length ? body.face_materials : [body.material || UNKNOWN_MATERIAL];
}

function writeBodiesObj(target: string, bodies: Body[], objectName: string, mtlColors: Map<string, Rgb> | null, appearanceSource: Dict | null): void {
  if (!bodies.length) throw new OperationError(`empty OBJ bodies for ${objectName}`);
  const materials = [...new Set(bodies.flatMap(body => bodyMaterials(body).map(mat => normalMaterial(mat, UNKNOWN_MATERIAL, appearanceSource))))].sort(compareCodePoints);
  const out: string[] = [`mtllib ${stemOf(target)}.mtl`, `o ${sani(objectName) || 'step_mesh'}`];
  let offset = 0, normalOffset = 0;
  bodies.forEach((body, bi) => {
    out.push(`g ${sani(objectName) || 'body'}__b${bi}`);
    const hasNormals = body.normals.length === body.verts.length && body.normals.length > 0;
    for (let index = 0; index < body.verts.length; index += 3) out.push(`v ${g9(f64At(body.verts, index))} ${g9(f64At(body.verts, index + 1))} ${g9(f64At(body.verts, index + 2))}`);
    if (hasNormals) for (let index = 0; index < body.normals.length; index += 3) out.push(`vn ${g9(f64At(body.normals, index))} ${g9(f64At(body.normals, index + 1))} ${g9(f64At(body.normals, index + 2))}`);
    const triangles = body.tris.length / 3;
    const faceMats = body.face_materials.length ? body.face_materials : new Array<string>(triangles).fill(body.material || UNKNOWN_MATERIAL);
    let current: string | null = null;
    for (let t = 0; t < Math.min(triangles, faceMats.length); t += 1) {
      const mat = faceMats[t] || UNKNOWN_MATERIAL;
      if (mat !== current) {
        out.push(`usemtl ${mat}`);
        current = mat;
      }
      const ta = i32At(body.tris, t * 3), tb = i32At(body.tris, t * 3 + 1), tc = i32At(body.tris, t * 3 + 2);
      const a = ta + offset + 1, b = tb + offset + 1, c = tc + offset + 1;
      if (hasNormals) {
        const na = ta + normalOffset + 1, nb = tb + normalOffset + 1, nc = tc + normalOffset + 1;
        out.push(`f ${a}//${na} ${b}//${nb} ${c}//${nc}`);
      } else {
        out.push(`f ${a} ${b} ${c}`);
      }
    }
    offset += body.verts.length / 3;
    if (hasNormals) normalOffset += body.normals.length / 3;
  });
  fs.writeFileSync(target, out.join('\n') + '\n', 'utf8');
  writeMtl(mtlPath(target), materials, mtlColors);
}

function meshWorldC(verticesCm: Float64Array, m: readonly number[]): number[] {
  const world = transformPoints(verticesCm, [
    [numAt(m, 0), numAt(m, 1), numAt(m, 2), numAt(m, 3)], [numAt(m, 4), numAt(m, 5), numAt(m, 6), numAt(m, 7)],
    [numAt(m, 8), numAt(m, 9), numAt(m, 10), numAt(m, 11)], [0, 0, 0, 1]]);
  let loX = Infinity, loY = Infinity, loZ = Infinity, hiX = -Infinity, hiY = -Infinity, hiZ = -Infinity;
  for (let index = 0; index < world.length; index += 3) {
    const x = f64At(world, index), y = f64At(world, index + 1), z = f64At(world, index + 2);
    if (x < loX) loX = x;
    if (x > hiX) hiX = x;
    if (y < loY) loY = y;
    if (y > hiY) hiY = y;
    if (z < loZ) loZ = z;
    if (z > hiZ) hiZ = z;
  }
  return [roundHalfEven((loX + hiX) * 5.0, 4), roundHalfEven((loY + hiY) * 5.0, 4), roundHalfEven((loZ + hiZ) * 5.0, 4)];
}

function allVerticesCm(bodies: Body[]): Float64Array {
  const total = bodies.reduce((sum, body) => sum + body.verts.length, 0);
  const out = new Float64Array(total);
  let at = 0;
  for (const body of bodies) {
    out.set(body.verts, at);
    at += body.verts.length;
  }
  return out;
}

export interface Leaf {
  doc: string;
  source_path: string;
  path: string;
  comp: string;
  m: number[];
  c: number[];
  bbox: [number[], number[]];
  product_entry: string;
}

function sourceLeafRecords(payload: Dict, wrapSection: string | null, compByPath: Map<string, string>): Leaf[] {
  const leaves: Leaf[] = [];
  for (const occ of (payload.occurrences ?? []) as Dict[]) {
    if (occ.is_leaf !== true) continue;
    const c = occ.c, m = occ.m, box = occ.bbox;
    if (!Array.isArray(c) || c.length !== 3) throw new OperationError(`leaf missing c: ${String(occ.path)}`);
    if (!Array.isArray(m) || m.length !== 16) throw new OperationError(`leaf missing m: ${String(occ.path)}`);
    if (!Array.isArray(box) || box.length !== 2) throw new OperationError(`leaf missing bbox: ${String(occ.path)}`);
    const sourcePath = String(occ.path);
    if (!compByPath.has(sourcePath)) throw new OperationError(`STEP leaf has no native product mapping: ${sourcePath}`);
    leaves.push({
      doc: String(payload.doc),
      source_path: sourcePath,
      path: wrappedPath(sourcePath, wrapSection),
      comp: cleanName(compByPath.get(sourcePath) ?? occ.comp),
      m: m.map(numberValueOf),
      c: c.map(numberValueOf),
      bbox: [(box[0] as unknown[]).map(numberValueOf), (box[1] as unknown[]).map(numberValueOf)],
      product_entry: String(occ.product_entry),
    });
  }
  return leaves;
}

function leafJson(leaf: Leaf): Dict {
  return {
    doc: leaf.doc, source_path: leaf.source_path, path: leaf.path, comp: leaf.comp,
    m: floats(leaf.m), c: floats(leaf.c), bbox: [floats(leaf.bbox[0]), floats(leaf.bbox[1])], product_entry: leaf.product_entry,
  };
}

function publicOccurrences(leaves: Leaf[]): Dict[] {
  return leaves.map(row => ({ doc: row.doc, path: row.path, comp: row.comp, m: floats(row.m), c: floats(row.c) }));
}

function worldBboxMmFromLeaves(leaves: Leaf[]): [number[], number[]] {
  const first = must(leaves[0], 'the first STEP leaf');
  const lo = [...first.bbox[0]], hi = [...first.bbox[1]];
  for (const leaf of leaves.slice(1)) {
    for (let axis = 0; axis < 3; axis += 1) {
      const low = numAt(leaf.bbox[0], axis), high = numAt(leaf.bbox[1], axis);
      if (low < numAt(lo, axis)) lo[axis] = low;
      if (high > numAt(hi, axis)) hi[axis] = high;
    }
  }
  return [lo, hi];
}

function worldBboxRawFromUnits(units: oms.ObjUnit[]): [number[], number[]] {
  const used = units.filter(unit => unit.n_verts);
  if (!used.length) return [[0, 0, 0], [0, 0, 0]];
  const first = at(used, 0);
  const lo = [...first.bbox[0]], hi = [...first.bbox[1]];
  for (const unit of used.slice(1)) {
    for (let axis = 0; axis < 3; axis += 1) {
      const low = numAt(unit.bbox[0], axis), high = numAt(unit.bbox[1], axis);
      if (low < numAt(lo, axis)) lo[axis] = low;
      if (high > numAt(hi, axis)) hi[axis] = high;
    }
  }
  return [lo, hi];
}

interface UnitsMeta { unit: string; obj_to_cm: number; obj_to_mm: number; max_span_delta_mm: number; step_span_mm: number[]; obj_span_raw: number[] }

function detectObjUnits(leaves: Leaf[], units: oms.ObjUnit[]): UnitsMeta {
  const [stepMin, stepMax] = worldBboxMmFromLeaves(leaves);
  const [objMin, objMax] = worldBboxRawFromUnits(units);
  const stepSpan = [0, 1, 2].map(axis => numAt(stepMax, axis) - numAt(stepMin, axis));
  const objSpan = [0, 1, 2].map(axis => numAt(objMax, axis) - numAt(objMin, axis));
  const mmErr = Math.max(...[0, 1, 2].map(axis => Math.abs(numAt(objSpan, axis) - numAt(stepSpan, axis))));
  const cmErr = Math.max(...[0, 1, 2].map(axis => Math.abs(numAt(objSpan, axis) * 10.0 - numAt(stepSpan, axis))));
  const mm = mmErr <= cmErr;
  return {
    unit: mm ? 'mm' : 'cm',
    obj_to_cm: mm ? 0.1 : 1.0,
    obj_to_mm: mm ? 1.0 : 10.0,
    max_span_delta_mm: roundHalfEven(mm ? mmErr : cmErr, 5),
    step_span_mm: stepSpan.map(value => roundHalfEven(value, 5)),
    obj_span_raw: objSpan.map(value => roundHalfEven(value, 5)),
  };
}

function unitsMetaJson(meta: UnitsMeta): Dict {
  return {
    unit: meta.unit, obj_to_cm: toFloat(meta.obj_to_cm), obj_to_mm: toFloat(meta.obj_to_mm),
    max_span_delta_mm: toFloat(meta.max_span_delta_mm), step_span_mm: floats(meta.step_span_mm), obj_span_raw: floats(meta.obj_span_raw),
  };
}

interface ObjUnitBox { index: number; name?: string | null; bbox: number[][] }

function sameMatrix(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export function assignObjUnits(
  units: ObjUnitBox[],
  leaves: { bbox: number[][]; c: number[]; source_path: string; product_entry?: string; m?: number[] }[],
  objToMm: number,
  padMm: number = fidelity.BOUNDS_MM,
  trace: Dict[] | null = null,
): [Map<number, number>, Dict[]] {
  const assignments = new Map<number, number>();
  const misses: Dict[] = [];
  const boxes = leaves.map(leaf => ({ min: at(leaf.bbox, 0).map(value => value - padMm), max: at(leaf.bbox, 1).map(value => value + padMm) }));
  const centres = leaves.map(leaf => leaf.c);
  const sameReference = (i: number, j: number): boolean => {
    const a = at(leaves, i), b = at(leaves, j);
    return !!a.product_entry && a.product_entry === b.product_entry && sameMatrix(a.m ?? [], b.m ?? []) && (a.m !== undefined) === (b.m !== undefined);
  };
  for (const unit of units) {
    const low = at(unit.bbox, 0).map(value => value * objToMm), high = at(unit.bbox, 1).map(value => value * objToMm);
    const centre = [0, 1, 2].map(axis => (numAt(low, axis) + numAt(high, axis)) * 0.5);
    const candidates: number[] = [];
    boxes.forEach(({ min, max }, i) => {
      if ([0, 1, 2].every(axis => numAt(low, axis) >= numAt(min, axis)) && [0, 1, 2].every(axis => numAt(high, axis) <= numAt(max, axis))) candidates.push(i);
    });
    const equivalent = candidates.length > 0 && candidates.every(i => sameReference(i, numAt(candidates, 0)));
    const sizeMatched: number[] = [];
    if (candidates.length > 1 && !equivalent) {
      const extent = [0, 1, 2].map(axis => numAt(high, axis) - numAt(low, axis));
      for (const i of candidates) {
        const { min, max } = at(boxes, i);
        const leafExtent = [0, 1, 2].map(axis => (numAt(max, axis) - numAt(min, axis)) - 2.0 * padMm);
        const tolerance = leafExtent.map(value => Math.max(2.0 * padMm + 0.02 * value, 0.05));
        if ([0, 1, 2].every(axis => Math.abs(numAt(leafExtent, axis) - numAt(extent, axis)) <= numAt(tolerance, axis))) sizeMatched.push(i);
      }
    }
    const sizeEquivalent = sizeMatched.length > 1 && sizeMatched.every(i => sameReference(i, numAt(sizeMatched, 0)));
    const sizeUnique = sizeMatched.length === 1 || sizeEquivalent;
    const named = candidates.length > 1 && !equivalent && !sizeUnique && unit.name ? candidates.filter(i => at(leaves, i).source_path === unit.name) : [];
    const nameUnique = named.length === 1;
    const accepted = candidates.length === 1 || equivalent || sizeUnique || nameUnique;
    const selectedIndex = nameUnique ? numAt(named, 0) : sizeUnique ? numAt(sizeMatched, 0) : candidates.length ? numAt(candidates, 0) : null;
    const selected = accepted ? must(selectedIndex, 'the selected leaf index') : null;
    const record: Dict = {
      index: Math.trunc(unit.index), name: unit.name ?? null,
      candidates: candidates.map(i => at(leaves, i).source_path),
      selected: selected === null ? null : at(leaves, selected).source_path,
      disposition: candidates.length === 1 ? 'unique'
        : equivalent ? 'equivalent-native-references'
          : sizeEquivalent ? 'size-equivalent-native-references'
            : sizeUnique ? 'size-unique'
              : nameUnique ? 'named'
                : candidates.length ? 'ambiguous' : 'unmatched',
    };
    if (trace !== null) trace.push(record);
    if (selected !== null) {
      assignments.set(Math.trunc(unit.index), selected);
      continue;
    }
    let li = 0, delta = Infinity;
    centres.forEach((c, i) => {
      const d = Math.max(...[0, 1, 2].map(axis => Math.abs(numAt(c, axis) - numAt(centre, axis))));
      if (d < delta) {
        delta = d;
        li = i;
      }
    });
    const nearest = at(boxes, li);
    const overflow = Math.max(...[0, 1, 2].map(axis => Math.max(numAt(nearest.min, axis) - numAt(low, axis), numAt(high, axis) - numAt(nearest.max, axis), 0)));
    misses.push({
      ...record,
      index: Math.trunc(unit.index),
      name: unit.name ?? null,
      centre_mm: floats(centre.map(value => roundHalfEven(value, 5))),
      nearest_leaf: at(leaves, li).source_path,
      nearest_delta_mm: toFloat(roundHalfEven(delta, 5)),
      overflow_mm: toFloat(roundHalfEven(overflow, 5)),
    });
  }
  return [assignments, misses];
}

function fallbackMaterial(product: Product | null | undefined): string {
  if (!product) return UNKNOWN_MATERIAL;
  const [material] = materialForProduct(product);
  return material || UNKNOWN_MATERIAL;
}

function unitFaceMaterials(unit: oms.ObjUnit, fallback: string, appearanceSource: Dict | null): string[] {
  const materials = unit.face_materials.map(mat => normalMaterial(mat, fallback, appearanceSource));
  const triCount = unit.tris.length / 3;
  if (!materials.length) {
    const candidates = unit.materials.filter(Boolean);
    const material = normalMaterial(candidates.length ? candidates[0] : fallback, fallback, appearanceSource);
    return new Array<string>(triCount).fill(material);
  }
  while (materials.length < triCount) materials.push(fallback);
  return materials;
}

function unbakeNormals(normals: Float64Array, m: readonly number[]): Float64Array {
  if (!normals.length) return new Float64Array(0);
  const local = oms.unbakeVertices(normals, [numAt(m, 0), numAt(m, 1), numAt(m, 2), 0, numAt(m, 4), numAt(m, 5), numAt(m, 6), 0, numAt(m, 8), numAt(m, 9), numAt(m, 10), 0]);
  for (let index = 0; index < local.length; index += 3) {
    const x = f64At(local, index), y = f64At(local, index + 1), z = f64At(local, index + 2);
    const length = Math.sqrt(x * x + y * y + z * z);
    if (length > 1e-12) {
      local[index] = x / length;
      local[index + 1] = y / length;
      local[index + 2] = z / length;
    }
  }
  return local;
}

const PLACEHOLDER_MATERIAL_KEYS = new Set(['material-0']);
const GEOMETRY_ALIAS_RE = /__geo_[0-9a-f]+$/i;

function isPlaceholderMaterial(value: unknown): boolean {
  return PLACEHOLDER_MATERIAL_KEYS.has(nm.canonicalMaterialKey(value));
}

export function materialScore(faceMaterials: readonly (string | null)[]): number {
  return faceMaterials.filter(mat => mat && mat !== UNKNOWN_MATERIAL && !isPlaceholderMaterial(mat)).length;
}

function quantileSorted(sorted: Float64Array, q: number): number {
  const n = sorted.length;
  const virtual = n * q + (1 + q * (1 - 1 - 1)) - 1;
  const previous = Math.floor(virtual);
  const gamma = virtual - previous;
  const lowIndex = Math.min(Math.max(previous, 0), n - 1);
  const highIndex = Math.min(Math.max(previous + 1, 0), n - 1);
  const a = f64At(sorted, lowIndex), b = f64At(sorted, highIndex);
  const diff = b - a;
  return gamma >= 0.5 ? b - diff * (1 - gamma) : a + diff * gamma;
}

function bodyRigidDistance(left: Body, right: Body): [number, number] | null {
  if (left.verts.length !== right.verts.length || left.tris.length !== right.tris.length || !left.tris.length) return null;
  const edge = (vertices: Float64Array, i: number, j: number): number => {
    const dx = f64At(vertices, i) - f64At(vertices, j), dy = f64At(vertices, i + 1) - f64At(vertices, j + 1), dz = f64At(vertices, i + 2) - f64At(vertices, j + 2);
    return (dx ** 2 + dy ** 2) + dz ** 2;
  };
  const squaredEdges = (vertices: Float64Array, faces: Int32Array): Float64Array => {
    const out = new Float64Array(faces.length);
    for (let t = 0; t < faces.length / 3; t += 1) {
      const p0 = i32At(faces, t * 3) * 3, p1 = i32At(faces, t * 3 + 1) * 3, p2 = i32At(faces, t * 3 + 2) * 3;
      out[t * 3] = edge(vertices, p0, p1);
      out[t * 3 + 1] = edge(vertices, p1, p2);
      out[t * 3 + 2] = edge(vertices, p2, p0);
    }
    return out.sort();
  };
  const leftEdges = squaredEdges(left.verts, left.tris);
  const rightEdges = squaredEdges(right.verts, right.tris);
  const scale = Math.max(f64At(leftEdges, leftEdges.length - 1), f64At(rightEdges, rightEdges.length - 1), 1.0);
  const delta = new Float64Array(leftEdges.length);
  for (let index = 0; index < delta.length; index += 1) delta[index] = Math.abs(f64At(leftEdges, index) - f64At(rightEdges, index)) / scale;
  const mean = mean1d(delta);
  return [mean, quantileSorted(Float64Array.from(delta).sort(), 0.99)];
}

const RIGID_MEAN_TOL = 2e-4;
const RIGID_Q99_TOL = 5e-3;

function bodySetsRigidlyEqual(left: Map<string, Body>, right: Map<string, Body>): boolean {
  if (left.size !== right.size) return false;
  const unpaired = [...right.values()];
  for (const body of left.values()) {
    let match = -1;
    for (let index = 0; index < unpaired.length; index += 1) {
      const distance = bodyRigidDistance(body, at(unpaired, index));
      if (distance !== null && distance[0] <= RIGID_MEAN_TOL && distance[1] <= RIGID_Q99_TOL) {
        match = index;
        break;
      }
    }
    if (match < 0) return false;
    unpaired.splice(match, 1);
  }
  return !unpaired.length;
}

export function recoverPlaceholderAliasMaterials(bodies: Map<string, Body[]>): number {
  let recovered = 0;
  for (const [component, aliasBodies] of bodies) {
    const base = component.replace(GEOMETRY_ALIAS_RE, '');
    const donors = bodies.get(base);
    if (base === component || !donors || !donors.length) continue;
    for (const body of aliasBodies) {
      const faceMaterials = [...body.face_materials];
      if (!faceMaterials.length || !faceMaterials.every(value => isPlaceholderMaterial(value))) continue;
      const candidates: [number, number, string][] = [];
      for (const donor of donors) {
        const donorMaterials = new Set(donor.face_materials
          .filter(value => value && value !== UNKNOWN_MATERIAL && !isPlaceholderMaterial(value))
          .map(value => normalMaterial(value)));
        if (donorMaterials.size !== 1) continue;
        const distance = bodyRigidDistance(body, donor);
        if (distance !== null) candidates.push([distance[0], distance[1], at([...donorMaterials], 0)]);
      }
      candidates.sort((a, b) => a[0] - b[0] || a[1] - b[1] || compareCodePoints(a[2], b[2]));
      const best = candidates[0], second = candidates[1];
      if (best === undefined || best[0] > 2e-4 || best[1] > 5e-3) continue;
      if (second !== undefined && second[0] === best[0] && second[1] === best[1] && second[2] !== best[2]) continue;
      body.face_materials = new Array<string>(faceMaterials.length).fill(best[2]);
      recovered += 1;
    }
  }
  return recovered;
}

export function replacePlaceholderMaterials(bodies: Map<string, Body[]>, fallbackByComponent: Map<string, string>): number {
  let replaced = 0;
  for (const [component, componentBodies] of bodies) {
    const fallback = normalMaterial(fallbackByComponent.get(component), UNKNOWN_MATERIAL);
    if (fallback === UNKNOWN_MATERIAL || isPlaceholderMaterial(fallback)) continue;
    for (const body of componentBodies) {
      const next = body.face_materials.map(value => (isPlaceholderMaterial(value) ? fallback : value));
      if (next.some((value, index) => value !== body.face_materials[index])) {
        body.face_materials = next;
        replaced += 1;
      }
    }
  }
  return replaced;
}

function dominantStableMaterialFromBodies(bodies: Body[]): string {
  const counts = new Map<string, number>();
  for (const body of bodies) {
    for (const raw of bodyMaterials(body)) {
      const material = normalMaterial(raw, UNKNOWN_MATERIAL);
      if (material === UNKNOWN_MATERIAL) continue;
      counts.set(material, (counts.get(material) ?? 0) + 1);
    }
  }
  if (!counts.size) return UNKNOWN_MATERIAL;
  const ranked = [...counts].map(([material, count], index) => ({ material, count, index }))
    .sort((a, b) => b.count - a.count || a.index - b.index || compareCodePoints(a.material, b.material));
  return at(ranked, 0).material;
}

function bodiesFromObj(
  objPath: string,
  leaves: Leaf[],
  products: Map<string, Product>,
  objUnitsMeta: Dict,
  appearanceSource: Dict | null,
  tracePath: string | null,
): [Map<string, Body[]>, Dict] {
  const units = oms.split(objPath);
  const unitsMeta = detectObjUnits(leaves, units);
  Object.assign(objUnitsMeta, unitsMetaJson(unitsMeta));
  const assignmentTrace: Dict[] = [];
  const [assignments, misses] = assignObjUnits(units, leaves, unitsMeta.obj_to_mm, fidelity.BOUNDS_MM, assignmentTrace);
  if (tracePath !== null) jsonDump(tracePath, { schemaVersion: 1, units: unitsMetaJson(unitsMeta), assignments: assignmentTrace });
  if (misses.length) throw new OperationError(`OBJ assignment is ambiguous or unmatched; no nearest fallback: ${dumps(misses.slice(0, 5))}`);
  const byCompHash = new Map<string, Map<string, Body>>();
  const byLeafHash = new Map<string, Map<string, Body>>();
  const assignedComp = new Set<string>();
  const assignedLeaf = new Set<string>();
  for (const unit of units) {
    const leafIndex = assignments.get(unit.index);
    if (leafIndex === undefined) continue;
    const leaf = at(leaves, leafIndex);
    const comp = leaf.comp;
    const fallback = fallbackMaterial(products.get(comp));
    const faceMaterials = unitFaceMaterials(unit, fallback, appearanceSource);
    const local = oms.unbakeVertices(unit.verts, leaf.m, unitsMeta.obj_to_cm);
    const normals = unbakeNormals(unit.normals, leaf.m);
    const hash = geomHash(local, unit.tris);
    const body: Body = {
      verts: local,
      normals: normals.length === local.length ? normals : new Float64Array(0),
      tris: unit.tris,
      face_materials: faceMaterials,
      material: fallback,
      source_unit: unit.name,
      source_index: unit.index,
      triangles: unit.tris.length / 3,
    };
    let leafBodies = byLeafHash.get(leaf.source_path);
    if (leafBodies === undefined) {
      leafBodies = new Map();
      byLeafHash.set(leaf.source_path, leafBodies);
    }
    const old = leafBodies.get(hash);
    if (old === undefined || materialScore(faceMaterials) > materialScore(old.face_materials)) leafBodies.set(hash, body);
    assignedComp.add(comp);
    assignedLeaf.add(leaf.source_path);
  }
  for (const leaf of leaves) {
    const bodySet = byLeafHash.get(leaf.source_path);
    if (bodySet === undefined) continue;
    const previous = byCompHash.get(leaf.comp);
    if (previous !== undefined) {
      const sameKeys = previous.size === bodySet.size && [...previous.keys()].every(key => bodySet.has(key));
      if (!sameKeys && !bodySetsRigidlyEqual(previous, bodySet)) {
        throw new OperationError(`inconsistent OBJ geometry across native product instances: ${leaf.comp}`);
      }
    }
    const score = (set: Map<string, Body>): number => [...set.values()].reduce((sum, body) => sum + materialScore(body.face_materials), 0);
    if (previous === undefined || score(bodySet) > score(previous)) byCompHash.set(leaf.comp, bodySet);
  }
  const bodies = new Map<string, Body[]>();
  for (const [comp, compBodies] of byCompHash) {
    bodies.set(comp, [...compBodies.values()].sort((a, b) =>
      compareCodePoints(String(a.source_unit), String(b.source_unit)) || (a.source_index ?? 0) - (b.source_index ?? 0)));
  }
  const aliasMaterialBodies = recoverPlaceholderAliasMaterials(bodies);
  const fallbackMaterialBodies = replacePlaceholderMaterials(bodies, new Map([...bodies.keys()].map(component => [component, fallbackMaterial(products.get(component))])));
  const meta: Dict = {
    source: path.basename(objPath),
    units: units.length,
    assigned_units: assignments.size,
    unassigned_units: misses.length,
    unassigned: misses.slice(0, 50),
    assigned_components: assignedComp.size,
    assigned_leaves: assignedLeaf.size,
    body_components: bodies.size,
    alias_material_bodies: aliasMaterialBodies,
    fallback_material_bodies: fallbackMaterialBodies,
    unit_mode: unitsMeta.unit,
    unit_scale_to_cm: toFloat(unitsMeta.obj_to_cm),
    span_delta_mm: toFloat(unitsMeta.max_span_delta_mm),
  };
  return [bodies, meta];
}

const REFINE_DEFLECTION_MM = 0.001;

function completeTessellation(oc: Oc, shape: TopoDS_Shape): Float64Array | null {
  const mesh = shapeMesh(oc, shape, () => REFINE_DEFLECTION_MM);
  const explorer = new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  try {
    while (explorer.More()) {
      const location = new oc.TopLoc_Location();
      const triangulation = oc.BRep_Tool.Triangulation(oc.TopoDS.Face(explorer.Current()), location, 0);
      location.delete();
      if (!triangulation || triangulation.NbNodes() === 0) return null;
      explorer.Next();
    }
  } finally {
    explorer.delete();
  }
  return mesh.vertices.length >= 3 ? mesh.vertices : null;
}

export function refineSourceBounds(oc: Oc, report: Dict, contract: Dict, leaves: Leaf[], products: Map<string, Product>): Dict[] {
  const failing = new Set(((report.failures ?? []) as Dict[]).filter(f => f.reason === 'source geometry mismatch').map(f => String(f.path)));
  if (!failing.size) return [];
  const rows = new Map(((contract.occurrences ?? []) as Dict[]).map(row => [String(row.path), row]));
  const tessellations = new Map<string, Float64Array | null>();
  const changed: Dict[] = [];
  for (const leaf of leaves) {
    const row = rows.get(leaf.path), product = products.get(leaf.comp);
    if (!failing.has(leaf.path) || !row || !product) continue;
    if (!tessellations.has(leaf.comp)) tessellations.set(leaf.comp, completeTessellation(oc, product.shape));
    const vertices = tessellations.get(leaf.comp);
    if (!vertices) continue;
    const m = leaf.m;
    const placed = transformPoints(vertices, [
      [numAt(m, 0), numAt(m, 1), numAt(m, 2), numAt(m, 3) * 10], [numAt(m, 4), numAt(m, 5), numAt(m, 6), numAt(m, 7) * 10],
      [numAt(m, 8), numAt(m, 9), numAt(m, 10), numAt(m, 11) * 10], [0, 0, 0, 1]]);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let index = 0; index + 2 < placed.length; index += 3) for (let axis = 0; axis < 3; axis++) {
      const value = f64At(placed, index + axis);
      if (value < numAt(lo, axis)) lo[axis] = value;
      if (value > numAt(hi, axis)) hi[axis] = value;
    }
    const before = leaf.bbox;
    const min = [0, 1, 2].map(axis => roundHalfEven(numAt(lo, axis) - REFINE_DEFLECTION_MM, 4));
    const max = [0, 1, 2].map(axis => roundHalfEven(numAt(hi, axis) + REFINE_DEFLECTION_MM, 4));
    changed.push({ path: leaf.path, comp: leaf.comp, deflection_mm: toFloat(REFINE_DEFLECTION_MM), before: [floats(before[0]), floats(before[1])], after: [floats(min), floats(max)] });
    leaf.bbox = [min, max];
    row.bbox = [floats(min), floats(max)];
    row.c = floats([0, 1, 2].map(axis => roundHalfEven((numAt(min, axis) + numAt(max, axis)) / 2, 4)));
  }
  return changed;
}

function faceAppearances(document: sx.StepDocument, product: Product): (face: TopoDS_Face, body: TopoDS_Shape) => string {
  const productRgb = dominantProductRgb(product), ofBody = new Map<TopoDS_Shape, sx.BodyColours | undefined>();
  return (face, body) => {
    const entry = ofBody.get(body) ?? ofBody.set(body, document.bodyColours.find(row => row.body?.IsPartner(body))).get(body);
    return classify(entry?.faces.find(row => row.face.IsPartner(face))?.surf ?? entry?.surf ?? productRgb)[0] ?? UNKNOWN_MATERIAL;
  };
}

export function writeStepFallbackComponent(document: sx.StepDocument, comp: string, product: Product, objPath: string): [Float64Array, Dict, number, string] {
  const [material, confidence, rgb] = materialForProduct(product);
  const mesh = ruleMesh(document.oc, product.shape, faceAppearances(document, product)), cm = mesh.vertices.map(v => v / 10);
  if (!mesh.faces.length) throw new OperationError(`empty tessellation for ${comp}`);
  writeBodiesObj(objPath, [{ verts: cm, normals: mesh.normals, tris: Int32Array.from(mesh.faces, v => v - 1), face_materials: mesh.materials, material }], comp, null, null);
  return [cm, { source: 'step', source_name: product.source_name, rgb: rgb === null ? null : floats(rgb), appearance: material, materials: [...new Set(mesh.materials)].sort(compareCodePoints),
    confidence: toFloat(confidence), triangles: mesh.tris, tolerance_mm: toFloat(mesh.toleranceMm), ...(mesh.invalidFaces ? { invalid_faces: mesh.invalidFaces } : {}), ...(mesh.looseFaces ? { loose_faces: mesh.looseFaces } : {}) }, mesh.tris, material];
}

function libraryClaims(products: Map<string, Product>, compByPath: Map<string, string>, sidecar: unknown, catalogue: Record<string, CataloguePart>): Map<string, string | null> {
  const claims = new Map<string, string | null>(), bare = (value: unknown): string => String(value ?? '').replace(/^urn:adsk\.wipprod:dm\.lineage:/, '');
  const claim = (comp: string | undefined, id: string | undefined): unknown => comp && id && claims.set(comp, claims.has(comp) && claims.get(comp) !== id ? null : id);
  for (const [comp, product] of products) claim(comp, [product.product_id, product.source_name].find(value => value in catalogue));
  const byPath = new Map([...compByPath].map(([route, comp]) => [pathSegments(route).slice(1).join('+'), comp]));
  for (const row of (isObject(sidecar) && Array.isArray(sidecar.occurrences) ? sidecar.occurrences : []) as Dict[]) {
    const lineage = row.lineage ? Object.keys(catalogue).filter(id => bare(catalogue[id]?.source?.lineage) === bare(row.lineage)) : [];
    claim(byPath.get(String(row.path)), typeof row.library === 'string' ? row.library : lineage.length === 1 ? lineage[0] : undefined);
  }
  return claims;
}

function libraryPart(oc: Oc, comp: string, product: Product, id: string, record: CataloguePart | undefined, objPath: string): [Float64Array, Dict, number, string] | string {
  const glb = record?.glb ? catalogueFile(record.glb) : null, bounds = record?.boundsMm ?? [], signature = brepSignature(oc, product.shape);
  if (!record?.terms?.licence || !glb || bounds.length !== 6 || !signature) return `${id} is no library entry with cleared terms, a GLB and a box`;
  const design = designFromPart(record), move = (p: number[], w: number): number[] => design.map(row => numAt(row, 0) * numAt(p, 0) + numAt(row, 1) * numAt(p, 1) + numAt(row, 2) * numAt(p, 2) + numAt(row, 3) * w);
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(c => move([0, 1, 2].map(k => numAt(bounds, c & (1 << k) ? k + 3 : k)), 1)), ours = localShapeKey(oc, product.shape) ?? [];
  const boxOff = Math.max(...[0, 1, 2].flatMap(k => [Math.min(...corners.map(p => numAt(p, k))) - (ours[k] ?? NaN), Math.max(...corners.map(p => numAt(p, k))) - (ours[k + 3] ?? NaN)].map(Math.abs)));
  const [doc, bin] = readGlbBytes(glb, id), read = (index: unknown): Float64Array => accessorValues(accessorData(doc, bin, Number(index)));
  const verts: number[] = [], normals: number[] = [], tris: number[] = [], materials: string[] = [], colours = new Map<string, Rgb>();
  for (const prim of (partGlbProblems(doc, id).length ? [] : ((doc.meshes as Dict[])[0] as Dict).primitives) as Dict[]) {
    const base = verts.length / 3, attributes = prim.attributes as Dict, pos = read(attributes.POSITION), nor = read(attributes.NORMAL), look = (doc.materials as Dict[])[Number(prim.material)] as Dict;
    for (let i = 0; i < pos.length; i += 3) { verts.push(...move([0, 1, 2].map(k => (pos[i + k] ?? NaN) * 10), 1)); normals.push(...move([0, 1, 2].map(k => nor[i + k] ?? NaN), 0)); }
    for (const index of read(prim.indices)) { tris.push(index + base); materials.push(String(look.name)); }
    const colour = (look.pbrMetallicRoughness as Dict | undefined)?.baseColorFactor;
    if (Array.isArray(colour)) colours.set(String(look.name), colour.slice(0, 3).map(Number) as Rgb);
  }
  const offsetMm = Math.abs(Math.abs(meshVolumeMm3({ positions: Float32Array.from(verts), indices: Uint32Array.from(tris), normals: new Float32Array(0), groups: [] })) - signature.volume) / signature.area;
  if (!(boxOff <= fidelity.BOUNDS_MM && offsetMm <= fidelity.BOUNDS_MM) || !tris.length || !normals.every(Number.isFinite)) return `the embedded ${comp} is not ${id} in its frame`;
  const cm = Float64Array.from(verts, v => v / 10), looks = [...new Set(materials)].sort(compareCodePoints), faces = tris.length / 3;
  writeBodiesObj(objPath, [{ verts: cm, normals: Float64Array.from(normals), tris: Int32Array.from(tris), face_materials: materials.filter((_, i) => i % 3 === 0), material: at(looks, 0) }], comp, colours, null);
  return [cm, { source: 'library', source_name: product.source_name, library: id, terms: record.terms.licence, appearance: at(looks, 0), materials: looks, triangles: faces,
    tolerance_mm: toFloat(chordToleranceMm(Math.hypot(...[0, 1, 2].map(k => numAt(bounds, k + 3) - numAt(bounds, k))))), box_offset_mm: toFloat(boxOff), volume_offset_mm: toFloat(offsetMm) }, faces, at(looks, 0)];
}

export function writeObjComponent(
  comp: string, bodies: Body[], objPath: string, mtlColors: Map<string, Rgb>, product: Product | null, appearanceSource: Dict | null,
): [Float64Array, Dict, number, string] {
  writeBodiesObj(objPath, bodies, comp, mtlColors, appearanceSource);
  let [material, confidence, rgb] = materialForProduct(product);
  let fallbackSource = 'product_rgb';
  if (material === UNKNOWN_MATERIAL) {
    const slotMaterial = dominantStableMaterialFromBodies(bodies);
    if (slotMaterial !== UNKNOWN_MATERIAL) {
      material = slotMaterial;
      fallbackSource = 'obj_material';
    }
  }
  const vertices = allVerticesCm(bodies);
  const materials = [...new Set(bodies.flatMap(body => bodyMaterials(body).map(mat => normalMaterial(mat))))].sort(compareCodePoints);
  const triTotal = bodies.reduce((sum, body) => sum + body.tris.length / 3, 0);
  return [vertices, {
    source: 'obj',
    source_name: product === null ? null : product.source_name,
    rgb: rgb === null ? null : floats(rgb),
    fallback_appearance: material,
    fallback_source: fallbackSource,
    confidence: toFloat(confidence),
    materials,
    bodies: bodies.length,
    triangles: triTotal,
  }, triTotal, material];
}

function rgbListRepr(rgb: readonly number[]): string {
  return '[' + rgb.map(value => floatText(value)).join(', ') + ']';
}

function paletteStats(sourceOccurrences: Dict[]): Dict {
  let total = 0, mapped = 0, colorless = 0, unmapped = 0;
  const buckets = new Map<string, { rgb: Rgb | null; count: number }>();
  const mappedBuckets: Dict = {};
  for (const occ of sourceOccurrences) {
    if (occ.is_leaf !== true) continue;
    total += 1;
    const rgb = roundedRgb(occ.color as unknown[] | null);
    const key = rgb === null ? 'None' : rgb.join(',');
    const bucket = buckets.get(key);
    if (bucket) bucket.count += 1;
    else buckets.set(key, { rgb, count: 1 });
    const [appearance, confidence] = classify(rgb);
    if (rgb === null) colorless += 1;
    else if (appearance === null) unmapped += 1;
    else {
      mapped += 1;
      mappedBuckets[rgbListRepr(rgb)] = { appearance, confidence: toFloat(confidence) };
    }
  }
  const ranked = [...buckets.values()].map((bucket, index) => ({ ...bucket, index }))
    .sort((a, b) => b.count - a.count || a.index - b.index);
  return {
    mapped,
    total,
    coverage_pct: toFloat(roundHalfEven(100.0 * mapped / Math.max(1, total), 2)),
    colorless,
    unmapped,
    bucket_counts: ranked.map(bucket => ({ rgb: bucket.rgb === null ? null : floats(bucket.rgb), count: bucket.count })),
    bucket_mapping: mappedBuckets,
    editable_palette: mappingTable(),
  };
}

function mtlSiblings(folder: string): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(folder);
  } catch {
    return [];
  }
  return names.filter(name => /\.mtl$/i.test(name)).sort((a, b) => compareCodePoints(a.toLowerCase(), b.toLowerCase())).map(name => path.join(folder, name));
}

export const importHooks = { writeStepFallbackComponent };

interface ImportOptions {
  wrapSection?: string | null;
  objPath?: string | null;
  appearancesPath?: string | null;
  occurrencesPath?: string | null;
}

export async function importStep(stepPath: string, outDir: string, options: ImportOptions = {}): Promise<Dict> {
  const started = performance.now();
  for (const key of [...APPEARANCE_RGB_255.keys()]) if (key !== '_unmapped') APPEARANCE_RGB_255.delete(key);
  const wrapSection = options.wrapSection ?? null;
  const sourcePaths = new Map<string, string>([['step', stepPath]]);
  if (options.objPath) {
    sourcePaths.set('obj', options.objPath);
    for (const mtl of mtlSiblings(path.dirname(options.objPath))) sourcePaths.set('mtl:' + path.basename(mtl), mtl);
  }
  if (options.appearancesPath) sourcePaths.set('appearances', options.appearancesPath);
  if (options.occurrencesPath) sourcePaths.set('occurrences', options.occurrencesPath);
  const inputHashes: Dict = {};
  for (const [role, target] of sourcePaths) inputHashes[role] = { name: path.basename(target), sha256: fidelity.sha256(target) };
  const componentsDir = path.join(outDir, 'components');
  fs.mkdirSync(componentsDir, { recursive: true });
  const appearanceSource = fas.loadSource(options.appearancesPath ?? null);
  if (appearanceSource) fas.writeSource(path.join(outDir, 'appearances.json'), appearanceSource);

  const document = await sx.readDocument(stepPath);
  const payload = sx.extractDocument(document, sx.pathStem(stepPath));
  const [compByPath, products] = leafProductsByPath(document);
  const leaves = sourceLeafRecords(payload, wrapSection, compByPath);
  if (new Set(leaves.map(row => row.path)).size !== leaves.length) throw new OperationError('duplicate occurrence paths after optional section wrapping');
  const sourceContract: Dict = {
    schemaVersion: fidelity.VERSION, kind: 'studio-source-contract',
    inputs: inputHashes, occurrences: leaves.map(leafJson),
    components: {}, units: 'mm (matrix translation: cm)',
  };
  const tessellationMm: Dict = {};
  sourceContract.tessellationMm = tessellationMm;
  jsonDump(path.join(outDir, fidelity.CONTRACT_FILE), sourceContract);
  jsonDump(path.join(outDir, 'obj_assignment.json'), { schemaVersion: 1, assignments: [], mode: 'step' });

  const comps = sortByLower(new Set(leaves.map(row => row.comp)));
  const names = safeNames(comps);
  const compObjMap = new Map(comps.map(comp => [comp, `${names.get(comp)}.obj`]));

  const missingProducts: string[] = [];
  let triTotal = 0;
  const unmappedProducts: string[] = [];
  const productMaterials: Dict = {};
  const productVerticesCm = new Map<string, Float64Array>();
  let objMeta: Dict | null = null;
  let objBodies = new Map<string, Body[]>();
  let masterObjPath: string | null = null;
  let mtlColors = new Map<string, Rgb>();
  const meshStarted = performance.now();

  if (options.objPath) {
    masterObjPath = options.objPath;
    mtlColors = readMtlColors(masterObjPath);
    for (const [name, color] of Object.entries(fas.materialColors(appearanceSource))) mtlColors.set(name, color);
    const unitMeta: Dict = {};
    [objBodies, objMeta] = bodiesFromObj(masterObjPath, leaves, products, unitMeta, appearanceSource, path.join(outDir, 'obj_assignment.json'));
  }

  const catalogue = readCatalogue(), nameKey = (value: string): string => (lower(value).match(/[a-z0-9]+/g) ?? []).join('-');
  const claims = libraryClaims(products, compByPath, options.occurrencesPath ? JSON.parse(fs.readFileSync(options.occurrencesPath, 'utf8')) as unknown : null, catalogue);
  for (const comp of comps) {
    const product = products.get(comp) ?? null;
    if (product === null && !objBodies.has(comp)) {
      missingProducts.push(comp);
      continue;
    }
    const target = path.join(componentsDir, got(compObjMap, comp));
    let result: [Float64Array, Dict, number, string];
    const compBodies = objBodies.get(comp);
    if (compBodies !== undefined) {
      result = writeObjComponent(comp, compBodies, target, mtlColors, product, appearanceSource);
    } else {
      if (product === null) {
        missingProducts.push(comp);
        continue;
      }
      const id = claims.get(comp), named = Object.keys(catalogue).filter(key => key === nameKey(product.source_name) || nameKey(catalogue[key]?.name ?? '') === nameKey(product.source_name));
      const placed = id ? libraryPart(document.oc, comp, product, id, catalogue[id], target) : id === null ? 'its occurrences name different library entries' : 'only its name matches: the source names no library id or Fusion lineage';
      result = typeof placed === 'string' ? importHooks.writeStepFallbackComponent(document, comp, product, target) : placed;
      if (typeof placed === 'string' && (id !== undefined || named.length)) result[1].library_candidate = { ids: id ? [id] : named, reason: placed };
      tessellationMm[comp] = result[1].tolerance_mm;
    }
    const [vertices, materialRecord, tris, material] = result;
    triTotal += tris;
    if (material === '_unmapped') unmappedProducts.push(comp);
    productVerticesCm.set(comp, vertices);
    productMaterials[comp] = materialRecord;
  }
  if (missingProducts.length) throw new OperationError('missing STEP product shapes for: ' + missingProducts.slice(0, 20).join(', '));

  const sourceDeltas: number[] = [];
  for (const row of leaves) {
    const oldC = [...row.c];
    row.c = meshWorldC(got(productVerticesCm, row.comp), row.m);
    if (oldC.length) sourceDeltas.push(Math.max(...[0, 1, 2].map(axis => Math.abs(numAt(row.c, axis) - numAt(oldC, axis)))));
  }

  const occurrences = publicOccurrences(leaves);
  const objMapJson: Dict = {};
  for (const [comp, name] of compObjMap) objMapJson[comp] = name;
  const intakeLibrary = fidelity.objLibrary(outDir, objMapJson);
  let sourceReport = fidelity.validate(sourceContract, occurrences, intakeLibrary, false);
  const refined = refineSourceBounds(document.oc, sourceReport, sourceContract, leaves, products);
  if (refined.length) {
    sourceContract.refinedBounds = refined;
    sourceReport = fidelity.validate(sourceContract, occurrences, intakeLibrary, false);
  }
  jsonDump(path.join(outDir, fidelity.REPORT_FILE), sourceReport);
  fidelity.requirePass(sourceReport);
  const components: Dict = {};
  for (const [comp, meshes] of intakeLibrary) {
    const product = products.get(comp);
    const brep = product ? brepSignature(document.oc, product.shape) : null;
    components[comp] = { intakeMeshHash: fidelity.geometrySignature(meshes), ...(brep ? { brep } : {}) };
  }
  sourceContract.components = components;
  for (const [role, target] of sourcePaths) {
    if (fidelity.sha256(target) !== (inputHashes[role] as Dict).sha256) throw new OperationError('CAD inputs changed during import; rerun from a stable export');
  }
  jsonDump(path.join(outDir, fidelity.CONTRACT_FILE), sourceContract);

  const palette = paletteStats((payload.occurrences ?? []) as Dict[]);
  const maxDelta = sourceDeltas.length ? sourceDeltas.reduce((a, b) => Math.max(a, b)) : 0;
  const meta: Dict = {
    master: path.basename(stepPath),
    obj: masterObjPath === null ? null : path.basename(masterObjPath),
    doc: payload.doc,
    occurrences: occurrences.length,
    unique_components: compObjMap.size,
    mode: objMeta ? 'step+obj' : 'step',
    mesh_rule: MESH_METHOD,
    wrap_section: wrapSection,
    palette,
    unmapped_products: unmappedProducts,
    triangles: triTotal,
    obj_import: objMeta,
    appearance_source: appearanceSource === null ? null : appearanceSource.source ?? null,
    source_fidelity_version: fidelity.VERSION,
    source_contract_sha256: fidelity.sha256(path.join(outDir, fidelity.CONTRACT_FILE)),
    source_c_delta_mm: {
      max: toFloat(sourceDeltas.length ? roundHalfEven(maxDelta, 5) : 0.0),
      over_0_05: sourceDeltas.filter(delta => delta >= 0.05).length,
      note: "occurrences.json c is emitted from the generated mesh bbox centre; this records delta vs step_structure_extract's analytic BRep bbox centre.",
    },
    timing_s: {
      mesh: toFloat(roundHalfEven((performance.now() - meshStarted) / 1000, 4)),
      total: toFloat(roundHalfEven((performance.now() - started) / 1000, 4)),
    },
    product_materials: productMaterials,
  };
  jsonDump(path.join(outDir, 'occurrences.json'), occurrences);
  jsonDump(path.join(outDir, 'comp_obj_map.json'), objMapJson);
  jsonDump(path.join(outDir, 'export_meta.json'), meta);
  return meta;
}

export function summary(meta: Dict): string {
  const records = Object.values(meta.product_materials as Dict) as Dict[];
  const palette = meta.palette as Dict;
  const timing = meta.timing_s as Dict;
  const lines = [
    `master: ${String(meta.master)}`,
    `mode: ${String(meta.mode ?? 'step')}` + (meta.obj ? `  obj: ${String(meta.obj)}` : ''),
    `occurrences: ${String(meta.occurrences)}  unique comps: ${String(meta.unique_components)}`,
    `mesh rule: ${String(meta.mesh_rule)}  triangles: ${String(meta.triangles)}  library parts: ${records.filter(row => row.source === 'library').length}  kept embedded: ${records.filter(row => row.library_candidate).length}` + (records.some(row => row.invalid_faces) ? `  parts with invalid B-rep faces left at the rule: ${records.filter(row => row.invalid_faces).length}` : '')
      + (records.some(row => row.loose_faces) ? `  parts with faces whose edges are looser than the chord: ${records.filter(row => row.loose_faces).map(row => `${String(row.source_name)} (${String(row.loose_faces)})`).join(', ')}` : ''),
    `palette coverage: ${String(palette.mapped)}/${String(palette.total)} (${toFixedHalfEven(numberValueOf(palette.coverage_pct), 2)}%)`,
    `unmapped products: ${(meta.unmapped_products as unknown[]).length}`,
    `timing: mesh ${toFixedHalfEven(numberValueOf(timing.mesh), 4)}s  total ${toFixedHalfEven(numberValueOf(timing.total), 4)}s`,
  ];
  if (meta.obj_import) {
    const obj = meta.obj_import as Dict;
    lines.push('obj assignment: '
      + `${String(obj.assigned_units)}/${String(obj.units)} units, `
      + `${String(obj.body_components)} components, `
      + `${String(obj.unit_mode)} span delta ${floatText(numberValueOf(obj.span_delta_mm))} mm`);
  }
  if (meta.wrap_section) lines.push(`wrap section: ${String(meta.wrap_section)}`);
  return lines.join('\n');
}

export async function main(argv: string[]): Promise<number> {
  const parser = new CliParser('step_obj_import.ts', 'Create Builder rebuild-contract files from a STEP assembly.')
    .positional('step', { optional: true, help: 'STEP assembly path, kept for the original STEP-only CLI.' })
    .option('--step', { dest: 'step_opt', help: 'STEP assembly path.' })
    .option('--obj', { help: 'Matching world-baked master OBJ path.' })
    .option('--appearances', { help: 'Fusion appearance sidecar for the matching OBJ.' })
    .option('--occurrences', { help: 'The export\'s occurrence sidecar, whose rows may name a library id or Fusion lineage.' })
    .option('--out', { required: true })
    .option('--summary', { action: 'store_true' })
    .option('--summary-out', { help: 'Write the import summary to this file (the Builder import reads it).' })
    .option('--wrap-section', { help: 'Synthesize a roman root segment for lone subassembly STEP testing.' });
  const args = parser.parse(argv);
  const step = (args.step_opt ?? args.step) as string | null;
  if (!step) {
    process.stderr.write(`${parser.usage()}\nstep_obj_import.ts: error: a STEP path is required as positional step or --step\n`);
    return 2;
  }
  const meta = await importStep(step, String(args.out), {
    occurrencesPath: args.occurrences as string | null,
    wrapSection: args.wrap_section as string | null,
    objPath: args.obj as string | null,
    appearancesPath: args.appearances as string | null,
  });
  if (args.summary) process.stdout.write(summary(meta) + '\n');
  if (args.summary_out) fs.writeFileSync(String(args.summary_out), summary(meta), 'utf8');
  return 0;
}

runCli(import.meta.url, async argv => {
  try {
    return await main(argv);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.stack ?? '' : ''}
${errorText(error)}
`);
    return 1;
  }
});
