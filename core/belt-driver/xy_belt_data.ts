import type { MeasuredGroundTruth, PathNode, Vec2 } from './path_solver.js';

export interface XYBeltNode extends PathNode {
  kind?: string;
}

export interface XYBeltVariant extends MeasuredGroundTruth<XYBeltNode> {
  variant: string;
}

interface XYBeltFamily {
  family: string;
  defaultVariant: string;
  variants: Record<string, XYBeltVariant>;
}

interface RearExtrusionContactRow {
  relativeToNodeByFamily: Record<string, string>;
  cornerByFamily: Record<string, [string, string]>;
  minXmm: number;
  maxXmm: number;
  minYOffsetMm: number;
  maxYOffsetMm: number;
}

type XYBeltAxis = 'x' | 'y';

interface XYBeltFollow {
  carrier: string;
  axes: XYBeltAxis[];
}

export interface XYBeltCarriers {
  occurrences: Record<string, string>;
  follows: Record<string, XYBeltFollow>;
}

export interface XYBeltData {
  profile: { thicknessMm: number; referenceWidthMm: number; supportedWidthsMm: number[] };
  pairedBeltTransform: { planeCentersZMm: number[]; rotationDeg: number };
  rearExtrusionContact?: RearExtrusionContactRow;
  carriers?: XYBeltCarriers;
  families: Record<string, XYBeltFamily>;
}

function fail(where: string): never {
  throw new Error('XY belt data is invalid at ' + where);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isVec2(value: unknown): value is Vec2 {
  return Array.isArray(value) && value.length === 2 && value.every(isNumber);
}

function checkVariant(value: unknown, where: string): asserts value is XYBeltVariant {
  if (!isRecord(value) || typeof value.variant !== 'string') fail(where);
  const {nodes, spans, arcs} = value;
  if (!Array.isArray(nodes) || !nodes.every(node => isRecord(node) && typeof node.id === 'string'
    && isVec2(node.center_mm) && isNumber(node.radius_mm) && (node.tensioner === undefined || typeof node.tensioner === 'boolean'))) {
    fail(where + '.nodes');
  }
  if (!Array.isArray(spans) || !spans.every(span => isRecord(span) && isVec2(span.start_mm) && isVec2(span.mid_mm) && isVec2(span.end_mm))) {
    fail(where + '.spans');
  }
  if (!Array.isArray(arcs) || !arcs.every(arc => isRecord(arc) && typeof arc.node === 'string'
    && isVec2(arc.start_mm) && isVec2(arc.mid_mm) && isVec2(arc.end_mm))) {
    fail(where + '.arcs');
  }
}

function checkCarriers(value: unknown, families: Record<string, XYBeltFamily>): void {
  if (!isRecord(value) || !isRecord(value.occurrences) || !isRecord(value.follows)) fail('carriers');
  const occurrences = value.occurrences, used = new Set<string>();
  for (const [name, occurrence] of Object.entries(occurrences)) {
    if (typeof occurrence !== 'string' || occurrence.split('+').some(segment => !segment.trim())) fail('carriers.occurrences.' + name);
  }
  for (const [node, follow] of Object.entries(value.follows)) {
    const where = 'carriers.follows.' + node;
    if (!isRecord(follow) || typeof follow.carrier !== 'string' || !Object.hasOwn(occurrences, follow.carrier)) fail(where);
    const axes = follow.axes;
    if (!Array.isArray(axes) || !axes.length || new Set(axes).size !== axes.length || axes.some(axis => axis !== 'x' && axis !== 'y')) fail(where + '.axes');
    for (const [family, entry] of Object.entries(families)) {
      for (const [key, variant] of Object.entries(entry.variants)) {
        if (!variant.nodes.some(item => item.id === node)) fail(`${where} (no such node in ${family}.${key})`);
      }
    }
    used.add(follow.carrier);
  }
  for (const name of Object.keys(occurrences)) if (!used.has(name)) fail('carriers.occurrences.' + name + ' (no node follows it)');
}

export function readXYBeltData(value: unknown): XYBeltData {
  if (!isRecord(value)) fail('document');
  const {profile, pairedBeltTransform, rearExtrusionContact, families} = value;
  if (!isRecord(profile) || !isNumber(profile.thicknessMm) || !isNumber(profile.referenceWidthMm)
    || !Array.isArray(profile.supportedWidthsMm) || !profile.supportedWidthsMm.every(isNumber)) fail('profile');
  if (!isRecord(pairedBeltTransform) || !Array.isArray(pairedBeltTransform.planeCentersZMm)
    || !pairedBeltTransform.planeCentersZMm.every(isNumber) || !isNumber(pairedBeltTransform.rotationDeg)) fail('pairedBeltTransform');
  if (rearExtrusionContact !== undefined) {
    const row = rearExtrusionContact;
    if (!isRecord(row) || !isRecord(row.relativeToNodeByFamily) || !isRecord(row.cornerByFamily)
      || !['minXmm', 'maxXmm', 'minYOffsetMm', 'maxYOffsetMm'].every(key => isNumber(row[key]))
      || !Object.values(row.relativeToNodeByFamily).every(item => typeof item === 'string')
      || !Object.values(row.cornerByFamily).every(item => Array.isArray(item) && item.length === 2 && item.every(part => typeof part === 'string'))) {
      fail('rearExtrusionContact');
    }
  }
  if (!isRecord(families)) fail('families');
  for (const [family, entry] of Object.entries(families)) {
    if (!isRecord(entry) || !isRecord(entry.variants)) fail('families.' + family);
    for (const [key, variant] of Object.entries(entry.variants)) checkVariant(variant, `families.${family}.variants.${key}`);
  }
  if (value.carriers !== undefined) checkCarriers(value.carriers, families as Record<string, XYBeltFamily>);
  return value as unknown as XYBeltData;
}

export const GT2_PROFILE = Object.freeze({
  thicknessMm: 1.38,
  backingDepthMm: 0.63,
  toothDepthMm: 0.75,
  pitchMm: 2,
  pitchLineOffsetMm: 0.254
});
