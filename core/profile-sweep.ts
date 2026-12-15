import { at } from './checked.js';

export interface MeshGroup { start: number; count: number; material: string }
export interface MeshData {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  groups: MeshGroup[]
}
export type Point2 = readonly [number, number];
export interface SectionLine { t: 'line'; a: Point2; b: Point2 }
export interface SectionArc {
  t: 'arc';
  a: Point2;
  m: Point2;
  b: Point2
}
export interface SectionCircle { t: 'circle'; c: Point2; r: number }
export type SectionCurve = SectionLine | SectionArc | SectionCircle;
export interface SectionProfile {
  name?: string;
  profile?: string;
  units?: string;
  widthU_mm?: number;
  widthV_mm?: number;
  curves: readonly SectionCurve[]
}
export interface LoopPoint { u: number; v: number; smooth: boolean }
export interface SectionLoop { kind: 'outer' | 'hole'; points: LoopPoint[]; areaMm2: number }
export interface PanelSpec {
  widthMm: number;
  heightMm: number;
  thicknessMm: number;
  cornerRadiusMm: number;
  holeDiaMm: number;
  holes: readonly { u: number; v: number }[]
}
export interface PlateWindow { u: readonly [number, number]; v: readonly [number, number] }
export interface GasketSpec extends PanelSpec { ringWidthMm: number; ringWidthVMm?: number }
export interface RailHoles {
  zMm: readonly number[];
  throughDiaMm: number;
  counterboreDiaMm: number;
  counterboreDepthMm: number;
  leadInChamferMm: number
}
export interface RailSpec { section: SectionProfile; lengthMm: number; holes: RailHoles }

export const DEFAULT_PROFILE_DIR = 'variants/_rules/profiles/', DEFAULT_ARC_TOLERANCE_MM = 0.05;
const JOIN_TOLERANCE_MM = 1e-4;
const AREA_EPS = 1e-9;
const TOUCH_EPS = 1e-7;
const TAU = Math.PI * 2;
const FACE_TOLERANCE_MM = 1e-6;
const MIN_BORE_SEGMENTS = 12;
let activeProfileDir = DEFAULT_PROFILE_DIR;

export const profileDir = (): string => activeProfileDir;
export function setProfileDir(dir: string | null): void {
  activeProfileDir = dir ? dir.replace(/\/?$/, '/') : DEFAULT_PROFILE_DIR;
}
export const profileFilePath = (name: string, dir: string = activeProfileDir): string => dir + name + '.profile.json';

const isFin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isPoint2 = (v: unknown): v is Point2 => Array.isArray(v) && v.length === 2 && v.every(isFin);
function isSectionCurve(v: unknown): v is SectionCurve {
  if (!v || typeof v !== 'object' || !('t' in v)) return false;
  if (v.t === 'line') return 'a' in v && isPoint2(v.a) && 'b' in v && isPoint2(v.b);
  if (v.t === 'arc') return 'a' in v && isPoint2(v.a) && 'm' in v && isPoint2(v.m) && 'b' in v && isPoint2(v.b);
  return v.t === 'circle' && 'c' in v && isPoint2(v.c) && 'r' in v && isFin(v.r) && v.r > 0;
}
export const isSectionProfile = (v: unknown): v is SectionProfile =>
  !!v && typeof v === 'object' && 'curves' in v && Array.isArray(v.curves) && v.curves.length > 0
  && v.curves.every(isSectionCurve) && (!('widthU_mm' in v) || isFin(v.widthU_mm)) && (!('widthV_mm' in v) || isFin(v.widthV_mm));

export const round4 = (value: number): number => {
  const r = Math.round(value * 1e4) / 1e4;
  return r === 0 ? 0 : r;
};
function positive(value: unknown, name: string) {
  if (!isFin(value) || value <= 0) throw new RangeError(`frame-geometry: ${name} must be a positive number, got ${String(value)}`);
  return value;
}
export function railHoles(lengthMm: number, pitchMm: number): number[] {
  const length = positive(lengthMm, 'rail length');
  const pitch = positive(pitchMm, 'rail hole pitch');
  const count = Math.floor(length / pitch);
  if (count < 1) return [];
  const edge = (length - (count - 1) * pitch) / 2;
  return Array.from({ length: count }, (_, i) => round4(edge + i * pitch));
}
export function loopArea(points: readonly LoopPoint[]) {
  let sum = 0;
  for (let i = 0, n = points.length; i < n; i++) {
    const p = at(points, i);
    const q = at(points, (i + 1) % n);
    sum += p.u * q.v - q.u * p.v;
  }
  return sum / 2;
}
const makeLoop = (kind: 'outer' | 'hole', points: LoopPoint[]): SectionLoop => ({ kind, points, areaMm2: loopArea(points) });
function pointInPoints(points: readonly LoopPoint[], u: number, v: number) {
  let inside = false;
  for (let i = 0, n = points.length, j = n - 1; i < n; j = i++) {
    const a = at(points, i), b = at(points, j);
    if ((a.v > v) !== (b.v > v) && u < (b.u - a.u) * (v - a.v) / (b.v - a.v) + a.u) inside = !inside;
  }
  return inside;
}
function circumcentre(a: Point2, m: Point2, b: Point2, label: string): [number, number] {
  const d = 2 * (a[0] * (m[1] - b[1]) + m[0] * (b[1] - a[1]) + b[0] * (a[1] - m[1]));
  if (Math.abs(d) < 1e-12) throw new RangeError(`frame-geometry: ${label} is degenerate - its start, midpoint and end are collinear, so it has no arc centre`);
  const sa = a[0] * a[0] + a[1] * a[1];
  const sm = m[0] * m[0] + m[1] * m[1];
  const sb = b[0] * b[0] + b[1] * b[1];
  return [(sa * (m[1] - b[1]) + sm * (b[1] - a[1]) + sb * (a[1] - m[1])) / d, (sa * (b[0] - m[0]) + sm * (a[0] - b[0]) + sb * (m[0] - a[0])) / d];
}
const arcSegments = (radius: number, sweep: number, tolerance: number) => {
  const step = 2 * Math.acos(Math.max(-1, Math.min(1, 1 - tolerance / radius)));
  return step > 0 ? Math.max(1, Math.ceil(sweep / step - 1e-9)) : 1;
};
function sampleArc(u0: number, v0: number, radius: number, start: number, sweep: number, count: number, inclusive: boolean, smoothAt: (i: number) => boolean): LoopPoint[] {
  const out: LoopPoint[] = [], limit = inclusive ? count : count - 1;
  for (let i = 0; i <= limit; i++) {
    const t = start + sweep * (i / count);
    out.push({ u: u0 + radius * Math.cos(t), v: v0 + radius * Math.sin(t), smooth: smoothAt(i) });
  }
  return out;
}
function arcPoints(a: Point2, m: Point2, b: Point2, tolerance: number, label: string): LoopPoint[] {
  const centre = circumcentre(a, m, b, label);
  const radius = Math.hypot(a[0] - centre[0], a[1] - centre[1]);
  if (!(radius > 0)) throw new RangeError(`frame-geometry: ${label} has no radius`);
  const angle = (p: Point2) => Math.atan2(p[1] - centre[1], p[0] - centre[0]);
  const wrap = (v: number) => {
    const x = v % TAU;
    return x < 0 ? x + TAU : x;
  };
  const start = angle(a);
  const toEnd = wrap(angle(b) - start);
  const ccw = wrap(angle(m) - start) < toEnd;
  const sweep = ccw ? toEnd : TAU - toEnd;
  return sampleArc(centre[0], centre[1], radius, start, ccw ? sweep : -sweep, arcSegments(radius, sweep, tolerance), false, i => i > 0);
}
const circlePoints = (u0: number, v0: number, radius: number, tolerance: number, ccw: boolean): LoopPoint[] =>
  sampleArc(u0, v0, radius, 0, ccw ? TAU : -TAU, Math.max(3, arcSegments(radius, TAU, tolerance)), false, () => true);

interface OpenCurve {
  index: number;
  curve: SectionLine | SectionArc;
  v0: number;
  v1: number
}
export function sectionLoops(section: SectionProfile, arcToleranceMm: number = DEFAULT_ARC_TOLERANCE_MM): SectionLoop[] {
  positive(arcToleranceMm, 'arcToleranceMm');
  const name = section?.name || 'section';
  const curves: readonly SectionCurve[] = Array.isArray(section?.curves) ? section.curves : [];
  if (!curves.length) throw new RangeError(`frame-geometry: ${name} carries no curves`);
  const pool: LoopPoint[] = [];
  const rings: LoopPoint[][] = [];
  const open: OpenCurve[] = [];
  const vertexOf = (p: Point2) => {
    const i = pool.findIndex(q => Math.hypot(q.u - p[0], q.v - p[1]) <= JOIN_TOLERANCE_MM);
    return i >= 0 ? i : pool.push({ u: p[0], v: p[1], smooth: false }) - 1;
  };
  curves.forEach((curve, index) => {
    if (curve.t === 'circle') {
      rings.push(circlePoints(curve.c[0], curve.c[1], positive(curve.r, `${name} curve ${index} radius`), arcToleranceMm, true));
      return;
    }
    const v0 = vertexOf(curve.a), v1 = vertexOf(curve.b);
    if (v0 === v1) throw new RangeError(`frame-geometry: ${name} curve ${index} starts and ends at the same point (${curve.a[0]}, ${curve.a[1]}) - a full turn has to be traced as a circle, not an arc`);
    open.push({ index, curve, v0, v1 });
  });
  const ends = new Map<number, OpenCurve[]>();
  for (const item of open) for (const v of [item.v0, item.v1]) {
    let list = ends.get(v);
    if (!list) ends.set(v, list = []);
    list.push(item);
  }
  for (const [vertex, list] of ends) if (list.length !== 2) {
    const p = at(pool, vertex);
    throw new RangeError(`frame-geometry: ${name} does not close - the point (${p.u}, ${p.v}) meets ${list.length} curve end(s) (curve ${list.map(i => i.index).join(', ')}), and a closed loop needs exactly 2`);
  }
  const used = new Set<number>();
  for (const start of open) {
    if (used.has(start.index)) continue;
    const points: LoopPoint[] = [];
    let current = start;
    let from = start.v0;
    let closed = false;
    for (let guard = 0; guard <= open.length; guard++) {
      used.add(current.index);
      const fwd = current.v0 === from;
      const to = fwd ? current.v1 : current.v0;
      const a = fwd ? current.curve.a : current.curve.b;
      const b = fwd ? current.curve.b : current.curve.a;
      if (current.curve.t === 'line') points.push({ u: a[0], v: a[1], smooth: false });
      else points.push(...arcPoints(a, current.curve.m, b, arcToleranceMm, `${name} curve ${current.index}`));
      if (to === start.v0) {
        closed = true;
        break;
      }
      const next = (ends.get(to) || []).find(i => !used.has(i.index));
      if (!next) {
        const p = at(pool, to);
        throw new RangeError(`frame-geometry: ${name} leaves an open chain at (${p.u}, ${p.v}) - curve ${current.index} ends there and no unused curve carries on`);
      }
      current = next;
      from = to;
    }
    if (!closed) throw new RangeError(`frame-geometry: ${name} chain from curve ${start.index} did not close within ${open.length} curves`);
    if (points.length < 3) throw new RangeError(`frame-geometry: ${name} chain from curve ${start.index} closed on ${points.length} point(s)`);
    rings.push(points);
  }
  if (used.size !== open.length) throw new RangeError(`frame-geometry: ${name} left ${open.length - used.size} curve(s) out of every loop`);
  const areas = rings.map(loopArea);
  let outerAt = 0;
  areas.forEach((a, i) => { if (Math.abs(a) > Math.abs(at(areas, outerAt))) outerAt = i; });
  const outer = at(rings, outerAt);
  rings.forEach((points, index) => {
    if (index === outerAt) return;
    const stray = points.find(p => !pointInPoints(outer, p.u, p.v));
    if (stray) throw new RangeError(`frame-geometry: ${name} loop ${index} runs outside the outer boundary at (${stray.u}, ${stray.v}) - this module models one outer profile with voids inside it, not separate islands`);
    rings.forEach((other, oi) => {
      if (oi !== outerAt && oi !== index && pointInPoints(other, at(points, 0).u, at(points, 0).v))
        throw new RangeError(`frame-geometry: ${name} loop ${index} sits inside loop ${oi} - a void inside a void is not modelled`);
    });
  });
  return rings.map((points, i): SectionLoop => {
    const ccw = i === outerAt;
    if ((at(areas, i) > 0) !== ccw) points.reverse();
    return makeLoop(ccw ? 'outer' : 'hole', points);
  })
    .sort((a, b) => (a.kind === 'outer' ? 0 : 1) - (b.kind === 'outer' ? 0 : 1));
}

export function roundedRectLoop(widthMm: number, heightMm: number, cornerRadiusMm: number, arcToleranceMm: number = DEFAULT_ARC_TOLERANCE_MM): LoopPoint[] {
  const halfW = positive(widthMm, 'panel width') / 2;
  const halfH = positive(heightMm, 'panel height') / 2;
  const radius = Math.max(0, Math.min(cornerRadiusMm, halfW, halfH));
  if (!(radius > 0)) return [{ u: halfW, v: -halfH, smooth: false }, { u: halfW, v: halfH, smooth: false }, { u: -halfW, v: halfH, smooth: false }, { u: -halfW, v: -halfH, smooth: false }];
  const count = arcSegments(radius, Math.PI / 2, arcToleranceMm);
  const centres: readonly Point2[] = [[halfW - radius, radius - halfH], [halfW - radius, halfH - radius], [radius - halfW, halfH - radius], [radius - halfW, radius - halfH]];
  return centres.flatMap((c, corner) => sampleArc(c[0], c[1], radius, -Math.PI / 2 + corner * Math.PI / 2, Math.PI / 2, count, true, i => i > 0 && i < count));
}
export function panelLoops(panel: PanelSpec, arcToleranceMm: number = DEFAULT_ARC_TOLERANCE_MM): SectionLoop[] {
  positive(arcToleranceMm, 'arcToleranceMm');
  const outer = roundedRectLoop(panel.widthMm, panel.heightMm, panel.cornerRadiusMm, arcToleranceMm);
  const r = positive(panel.holeDiaMm, 'panel hole diameter') / 2;
  return [makeLoop('outer', outer), ...(panel.holes || []).map(h => makeLoop('hole', circlePoints(h.u, h.v, r, arcToleranceMm, false)))];
}
export type PlateOutline = Omit<PanelSpec, 'thicknessMm'> & { ringWidthMm?: number; ringWidthVMm?: number };
export function plateSection(plate: PlateOutline): SectionProfile {
  const rect = (hw: number, hh: number, r: number): SectionCurve[] => {
    const k = Math.max(0, Math.min(r, hw, hh));
    const s = k * Math.SQRT1_2;
    const cu = hw - k;
    const cv = hh - k;
    const out: SectionCurve[] = [{ t: 'line', a: [-cu, -hh], b: [cu, -hh] }, { t: 'line', a: [hw, -cv], b: [hw, cv] }, { t: 'line', a: [cu, hh], b: [-cu, hh] }, { t: 'line', a: [-hw, cv], b: [-hw, -cv] }];
    if (k > 0) out.push({ t: 'arc', a: [cu, -hh], m: [cu + s, -cv - s], b: [hw, -cv] }, { t: 'arc', a: [hw, cv], m: [cu + s, cv + s], b: [cu, hh] }, { t: 'arc', a: [-cu, hh], m: [-cu - s, cv + s], b: [-hw, cv] }, { t: 'arc', a: [-hw, -cv], m: [-cu - s, -cv - s], b: [-cu, -hh] });
    return out;
  };
  const w = plate.widthMm / 2;
  const h = plate.heightMm / 2;
  const curves = rect(w, h, plate.cornerRadiusMm);
  if (plate.ringWidthMm !== undefined) {
    const ru = plate.ringWidthMm;
    const rv = plate.ringWidthVMm ?? ru;
    if (w > ru && h > rv) curves.push(...rect(w - ru, h - rv, 0));
  }
  plate.holes.forEach(hole => curves.push({ t: 'circle', c: [hole.u, hole.v], r: plate.holeDiaMm / 2 }));
  return { name: 'plate', curves };
}

function clipLoop(points: readonly LoopPoint[], inside: (p: LoopPoint) => boolean, cut: (a: LoopPoint, b: LoopPoint) => LoopPoint): LoopPoint[] {
  const out: LoopPoint[] = [];
  points.forEach((p, i) => {
    const prev = at(points, (i + points.length - 1) % points.length);
    const now = inside(p);
    if (now !== inside(prev)) out.push(cut(prev, p));
    if (now) out.push(p);
  });
  return out;
}
export function panelWindowOutline(panel: PanelSpec, window: PlateWindow, arcToleranceMm: number = DEFAULT_ARC_TOLERANCE_MM): LoopPoint[] {
  positive(arcToleranceMm, 'arcToleranceMm');
  const halfW = positive(panel.widthMm, 'panel width') / 2;
  const halfH = positive(panel.heightMm, 'panel height') / 2;
  const [u0, u1] = window.u;
  const [v0, v1] = window.v;
  if (!(u0 < u1 && v0 < v1) || u1 <= -halfW || u0 >= halfW || v1 <= -halfH || v0 >= halfH) return [];
  let outer = roundedRectLoop(panel.widthMm, panel.heightMm, panel.cornerRadiusMm, arcToleranceMm);
  const lerp = (a: LoopPoint, b: LoopPoint, t: number): LoopPoint => ({ u: a.u + (b.u - a.u) * t, v: a.v + (b.v - a.v) * t, smooth: false });
  if (u0 > -halfW) outer = clipLoop(outer, p => p.u >= u0, (a, b) => lerp(a, b, (u0 - a.u) / (b.u - a.u)));
  if (u1 < halfW) outer = clipLoop(outer, p => p.u <= u1, (a, b) => lerp(a, b, (u1 - a.u) / (b.u - a.u)));
  if (v0 > -halfH) outer = clipLoop(outer, p => p.v >= v0, (a, b) => lerp(a, b, (v0 - a.v) / (b.v - a.v)));
  if (v1 < halfH) outer = clipLoop(outer, p => p.v <= v1, (a, b) => lerp(a, b, (v1 - a.v) / (b.v - a.v)));
  outer = outer.filter((p, i) => {
    const q = at(outer, (i + 1) % outer.length);
    return Math.hypot(q.u - p.u, q.v - p.v) > JOIN_TOLERANCE_MM;
  });
  return outer.length >= 3 && loopArea(outer) > AREA_EPS ? outer : [];
}
export function panelWindowLoops(panel: PanelSpec, window: PlateWindow, arcToleranceMm: number = DEFAULT_ARC_TOLERANCE_MM): SectionLoop[] {
  const outer = panelWindowOutline(panel, window, arcToleranceMm);
  if (!outer.length) throw new RangeError('frame-geometry: the window leaves no plate');
  const [u0, u1] = window.u;
  const [v0, v1] = window.v;
  const r = positive(panel.holeDiaMm, 'panel hole diameter') / 2;
  const loops: SectionLoop[] = [makeLoop('outer', outer)];
  for (const h of panel.holes || []) {
    const inside = h.u - r >= u0 && h.u + r <= u1 && h.v - r >= v0 && h.v + r <= v1;
    const outside = h.u + r <= u0 || h.u - r >= u1 || h.v + r <= v0 || h.v - r >= v1;
    if (!inside && !outside) throw new RangeError(`frame-geometry: the window cuts through the hole at (${h.u}, ${h.v})`);
    if (inside) loops.push(makeLoop('hole', circlePoints(h.u, h.v, r, arcToleranceMm, false)));
  }
  return loops;
}
export const panelWindowMesh = (panel: PanelSpec, window: PlateWindow, arcToleranceMm: number = DEFAULT_ARC_TOLERANCE_MM): MeshData =>
  prismMesh(panelWindowLoops(panel, window, arcToleranceMm), panel.thicknessMm, 'edge', 'face');

function gasketFrame(gasket: GasketSpec) {
  const ringU = positive(gasket.ringWidthMm, 'gasket ring width');
  const ringV = gasket.ringWidthVMm === undefined ? ringU : positive(gasket.ringWidthVMm, 'gasket ring width across');
  const innerW = positive(gasket.widthMm, 'gasket width') - 2 * ringU;
  const innerH = positive(gasket.heightMm, 'gasket height') - 2 * ringV;
  if (!(innerW > 0 && innerH > 0)) throw new RangeError(`frame-geometry: a ${gasket.widthMm}x${gasket.heightMm} gasket has no opening left inside a ${ringU}/${ringV} mm ring`);
  return { ringU, ringV, innerW, innerH };
}
export function gasketLoops(gasket: GasketSpec, arcToleranceMm: number = DEFAULT_ARC_TOLERANCE_MM): SectionLoop[] {
  const { ringV, innerW, innerH } = gasketFrame(gasket);
  const r = positive(gasket.holeDiaMm, 'gasket hole diameter') / 2;
  const stray = (gasket.holes || []).find(h => Math.abs(h.u) - r < innerW / 2 && Math.abs(h.v) - r < innerH / 2);
  if (stray) throw new RangeError(`frame-geometry: the hole at (${stray.u}, ${stray.v}) is not in the gasket ring - a hole in the opening has no material to cut`);
  const loops = panelLoops(gasket, arcToleranceMm);
  const halfW = gasket.widthMm / 2;
  const seamV = gasket.heightMm / 2 - ringV;
  const outer = at(loops, 0).points;
  const split: LoopPoint[] = [];
  outer.forEach((p, i) => {
    split.push(p);
    const next = at(outer, (i + 1) % outer.length);
    const onSide = (u: number) => Math.abs(p.u - u) < 1e-9 && Math.abs(next.u - u) < 1e-9;
    if (onSide(halfW) && next.v > p.v) split.push({ u: halfW, v: -seamV, smooth: false }, { u: halfW, v: seamV, smooth: false });
    else if (onSide(-halfW) && next.v < p.v) split.push({ u: -halfW, v: seamV, smooth: false }, { u: -halfW, v: -seamV, smooth: false });
  });
  if (split.length !== outer.length + 4) throw new RangeError('frame-geometry: the gasket outline has no straight side to split at the seam lines');
  loops[0] = makeLoop('outer', split);
  loops.splice(1, 0, makeLoop('hole', roundedRectLoop(innerW, innerH, 0, arcToleranceMm).slice().reverse()));
  return loops;
}
function triangulateOutline(outline: readonly LoopPoint[], voids: readonly (readonly LoopPoint[])[] = []): { flat: LoopPoint[]; triangles: number[] } {
  const flat: LoopPoint[] = [];
  const ids = (list: readonly LoopPoint[]) => list.map(p => flat.push(p) - 1);
  return { flat, triangles: earClip(flat, bridgeHoles(flat, ids(outline), voids.map(ids))) };
}
function gasketCap(gasket: GasketSpec, loops: readonly SectionLoop[]): { points: LoopPoint[]; triangles: number[] } {
  const { ringV, innerW } = gasketFrame(gasket);
  const halfW = gasket.widthMm / 2;
  const seamV = gasket.heightMm / 2 - ringV;
  const innerU = innerW / 2;
  const outer = at(loops, 0).points;
  const ptAt = (u: number, v: number) => outer.findIndex(p => Math.abs(p.u - u) < 1e-9 && Math.abs(p.v - v) < 1e-9);
  const arc = (from: number, to: number) => {
    const out: LoopPoint[] = [];
    for (let i = from; ; i = (i + 1) % outer.length) {
      out.push(at(outer, i));
      if (i === to) break;
    }
    return out;
  };
  const c = (u: number, v: number): LoopPoint => ({ u, v, smooth: false });
  const strips: [LoopPoint[], (u: number, v: number) => boolean][] = [
    [[...arc(ptAt(halfW, seamV), ptAt(-halfW, seamV)), c(-innerU, seamV), c(innerU, seamV)], (_u, v) => v > seamV],
    [[...arc(ptAt(-halfW, -seamV), ptAt(halfW, -seamV)), c(innerU, -seamV), c(-innerU, -seamV)], (_u, v) => v < -seamV],
    [[c(innerU, -seamV), c(halfW, -seamV), c(halfW, seamV), c(innerU, seamV)], (u, v) => u > 0 && Math.abs(v) <= seamV],
    [[c(-halfW, -seamV), c(-innerU, -seamV), c(-innerU, seamV), c(-halfW, seamV)], (u, v) => u < 0 && Math.abs(v) <= seamV]
  ];
  const holes = loops.slice(2);
  const points: LoopPoint[] = [];
  const triangles: number[] = [];
  const claimed = new Set<number>();
  for (const [outline, test] of strips) {
    const voids: LoopPoint[][] = [];
    holes.forEach((loop, i) => {
      const cu = loop.points.reduce((s, p) => s + p.u, 0) / loop.points.length;
      const cv = loop.points.reduce((s, p) => s + p.v, 0) / loop.points.length;
      if (claimed.has(i) || !test(cu, cv)) return;
      if (loop.points.some(p => !pointInPoints(outline, p.u, p.v))) throw new RangeError(`frame-geometry: the gasket hole at (${cu}, ${cv}) crosses a seam of the ring`);
      claimed.add(i);
      voids.push(loop.points);
    });
    const offset = points.length;
    const { flat, triangles: tris } = triangulateOutline(outline, voids);
    flat.forEach(p => points.push(p));
    tris.forEach(idx => triangles.push(offset + idx));
  }
  if (claimed.size !== holes.length) throw new RangeError(`frame-geometry: ${holes.length - claimed.size} gasket hole(s) fell in no strip of the ring`);
  return { points, triangles };
}

const crossAt = (pts: readonly LoopPoint[], a: number, b: number, c: number) => {
  const p = at(pts, a);
  const q = at(pts, b);
  const r = at(pts, c);
  return (q.u - p.u) * (r.v - p.v) - (q.v - p.v) * (r.u - p.u);
};
const inTriangle = (pts: readonly LoopPoint[], a: number, b: number, c: number, p: number) => crossAt(pts, a, b, p) >= 0 && crossAt(pts, b, c, p) >= 0 && crossAt(pts, c, a, p) >= 0;
function segmentsCross(pts: readonly LoopPoint[], a: number, b: number, c: number, d: number) {
  if (a === c || a === d || b === c || b === d) return false;
  const d1 = crossAt(pts, a, b, c);
  const d2 = crossAt(pts, a, b, d);
  const d3 = crossAt(pts, c, d, a);
  const d4 = crossAt(pts, c, d, b);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}
function onSegment(pts: readonly LoopPoint[], a: number, b: number, p: number) {
  if (p === a || p === b) return false;
  const pa = at(pts, a);
  const pb = at(pts, b);
  const pp = at(pts, p);
  const du = pb.u - pa.u;
  const dv = pb.v - pa.v;
  const len = Math.hypot(du, dv);
  if (!(len > 0) || Math.abs(du * (pp.v - pa.v) - dv * (pp.u - pa.u)) > TOUCH_EPS * len) return false;
  const t = ((pp.u - pa.u) * du + (pp.v - pa.v) * dv) / (len * len);
  return t > 0 && t < 1;
}
function bridgeIsClear(pts: readonly LoopPoint[], ring: readonly number[], hole: readonly number[], pending: readonly (readonly number[])[], m: number, p: number) {
  for (const loop of [ring, hole, ...pending])
    for (let i = 0, n = loop.length, j = n - 1; i < n; j = i++) {
      const vi = at(loop, i);
      if (segmentsCross(pts, m, p, at(loop, j), vi) || onSegment(pts, m, p, vi)) return false;
    }
  const pm = at(pts, m);
  const pq = at(pts, p);
  const mu = (pm.u + pq.u) / 2;
  const mv = (pm.v + pq.v) / 2;
  if (!pointInPoints(ring.map(i => at(pts, i)), mu, mv)) return false;
  return ![hole, ...pending].some(loop => pointInPoints(loop.map(i => at(pts, i)), mu, mv));
}
function spliceHole(pts: readonly LoopPoint[], ring: readonly number[], hole: readonly number[], from: number, pending: readonly (readonly number[])[]) {
  const m = at(hole, from);
  const pm = at(pts, m);
  const used = new Map<number, number>();
  ring.forEach(v => used.set(v, (used.get(v) || 0) + 1));
  const cands = ring.map((vertex, k) => ({ k, vertex, d: (at(pts, vertex).u - pm.u) ** 2 + (at(pts, vertex).v - pm.v) ** 2 })).sort((a, b) => a.d - b.d || a.k - b.k);
  for (const c of cands) {
    if (c.vertex === m || (used.get(c.vertex) || 0) > 1 || !bridgeIsClear(pts, ring, hole, pending, m, c.vertex)) continue;
    return [...ring.slice(0, c.k + 1), ...hole.slice(from), ...hole.slice(0, from), m, c.vertex, ...ring.slice(c.k + 1)];
  }
  throw new RangeError(`frame-geometry: no clear bridge from the void at (${pm.u}, ${pm.v}) back to the outline`);
}
function bridgeHoles(pts: readonly LoopPoint[], outer: readonly number[], holes: readonly (readonly number[])[]) {
  if (!holes.length) return outer.slice();
  const leftmost = (hole: readonly number[]) => {
    let best = 0;
    for (let i = 1; i < hole.length; i++) {
      const p = at(pts, at(hole, i));
      const q = at(pts, at(hole, best));
      if (p.u < q.u || (p.u === q.u && p.v < q.v)) best = i;
    }
    return best;
  };
  const order = holes.map((hole, index) => ({ index, at: leftmost(hole) })).sort((a, b) => {
    const p = at(pts, at(at(holes, a.index), a.at)), q = at(pts, at(at(holes, b.index), b.at));
    return p.u - q.u || p.v - q.v || a.index - b.index;
  });
  let ring = outer.slice();
  order.forEach((e, step) => {
    ring = spliceHole(pts, ring, at(holes, e.index), e.at, order.slice(step + 1).map(r => at(holes, r.index)));
  });
  return ring;
}
function earClip(pts: readonly LoopPoint[], ring: readonly number[]) {
  const list = ring.slice(), out: number[] = [];
  let cursor = 0, lap = 0;
  const isEar = (i: number) => {
    const n = list.length;
    const a = at(list, (i + n - 1) % n);
    const b = at(list, i);
    const c = at(list, (i + 1) % n);
    return crossAt(pts, a, b, c) > AREA_EPS && !list.some(p => p !== a && p !== b && p !== c && inTriangle(pts, a, b, c, p));
  };
  while (list.length > 3) {
    const n = list.length;
    if (isEar(cursor)) {
      out.push(at(list, (cursor + n - 1) % n), at(list, cursor), at(list, (cursor + 1) % n));
      list.splice(cursor, 1);
      if (cursor >= list.length) cursor = 0;
      lap = 0;
      continue;
    }
    cursor = (cursor + 1) % n;
    if (++lap <= n) continue;
    const flat = list.findIndex((_, k) => Math.abs(crossAt(pts, at(list, (k + n - 1) % n), at(list, k), at(list, (k + 1) % n))) <= AREA_EPS);
    if (flat < 0) throw new RangeError(`frame-geometry: ear clipping stalled with ${list.length} points left - the outline is not a simple polygon`);
    list.splice(flat, 1);
    cursor = 0;
    lap = 0;
  }
  if (list.length === 3) {
    const a = at(list, 0);
    const b = at(list, 1);
    const c = at(list, 2);
    if (crossAt(pts, a, b, c) > AREA_EPS) out.push(a, b, c);
  }
  return out;
}

type VertexPusher = (x: number, y: number, z: number, nx: number, ny: number, nz: number) => number;
function appendExtrudedWalls(points: readonly LoopPoint[], lengthMm: number, push: VertexPusher, out: number[], label: string, skip?: (i: number) => boolean): void {
  const n = points.length, walls: { nu: number; nv: number }[] = [];
  for (let i = 0; i < n; i++) {
    const p = at(points, i);
    const q = at(points, (i + 1) % n);
    const du = q.u - p.u;
    const dv = q.v - p.v;
    const len = Math.hypot(du, dv);
    if (!(len > 0)) throw new RangeError(`frame-geometry: ${label} doubles back on itself at (${p.u}, ${p.v})`);
    walls.push({ nu: dv / len, nv: -du / len });
  }
  const blended = points.map((pt, i) => {
    if (!pt.smooth) return null;
    const before = at(walls, (i + n - 1) % n);
    const after = at(walls, i);
    const nu = before.nu + after.nu;
    const nv = before.nv + after.nv;
    const len = Math.hypot(nu, nv);
    return len > 0 ? { nu: nu / len, nv: nv / len } : after;
  });
  for (let i = 0; i < n; i++) {
    if (skip?.(i)) continue;
    const next = (i + 1) % n;
    const p = at(points, i);
    const q = at(points, next);
    const w = at(walls, i);
    const a = blended[i] || w;
    const b = blended[next] || w;
    const v0 = push(p.u, p.v, 0, a.nu, a.nv, 0);
    const v1 = push(q.u, q.v, 0, b.nu, b.nv, 0);
    const v2 = push(q.u, q.v, lengthMm, b.nu, b.nv, 0);
    const v3 = push(p.u, p.v, lengthMm, a.nu, a.nv, 0);
    out.push(v0, v1, v2, v0, v2, v3);
  }
}
function appendFlatCap(points: readonly LoopPoint[], triangles: readonly number[], lengthMm: number, positions: readonly number[], push: VertexPusher, out: number[]): void {
  const bottom = positions.length / 3;
  points.forEach(p => push(p.u, p.v, 0, 0, 0, -1));
  const top = positions.length / 3;
  points.forEach(p => push(p.u, p.v, lengthMm, 0, 0, 1));
  for (let i = 0; i < triangles.length; i += 3) {
    const a = at(triangles, i);
    const b = at(triangles, i + 1);
    const c = at(triangles, i + 2);
    out.push(bottom + a, bottom + c, bottom + b, top + a, top + b, top + c);
  }
}
function makeMeshAccumulator() {
  const positions: number[] = [], normals: number[] = [];
  const push: VertexPusher = (x, y, z, nx, ny, nz) => {
    positions.push(x, y, z);
    normals.push(nx, ny, nz);
    return positions.length / 3 - 1;
  };
  const finish = (first: readonly number[], matFirst: string, second: readonly number[], matSecond: string): MeshData => ({
    positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint32Array.from([...first, ...second]),
    groups: [{ start: 0, count: first.length, material: matFirst }, { start: first.length, count: second.length, material: matSecond }]
  });
  return { positions, push, finish };
}
function prismMesh(loops: readonly SectionLoop[], lengthMm: number, wallMaterial: string, capMaterial: string, cap: { points: LoopPoint[]; triangles: number[] } | null = null): MeshData {
  positive(lengthMm, 'length');
  const outerLoops = loops.filter(l => l.kind === 'outer');
  if (outerLoops.length !== 1) throw new RangeError(`frame-geometry: a prism needs exactly one outer loop, got ${outerLoops.length}`);
  const tri = cap ?? (() => {
    const r = triangulateOutline(at(outerLoops, 0).points, loops.filter(l => l.kind !== 'outer').map(l => l.points));
    return { points: r.flat, triangles: r.triangles };
  })();
  const { positions, push, finish } = makeMeshAccumulator();
  const walls: number[] = [];
  const caps: number[] = [];
  loops.forEach(loop => appendExtrudedWalls(loop.points, lengthMm, push, walls, 'a loop'));
  appendFlatCap(tri.points, tri.triangles, lengthMm, positions, push, caps);
  return finish(walls, wallMaterial, caps, capMaterial);
}

export const extrusionMesh = (section: SectionProfile, lengthMm: number, arcToleranceMm: number = DEFAULT_ARC_TOLERANCE_MM): MeshData =>
  prismMesh(sectionLoops(section, arcToleranceMm), lengthMm, 'body', 'cutEnd');

export function railMesh(rail: RailSpec, arcToleranceMm: number = DEFAULT_ARC_TOLERANCE_MM): MeshData {
  const name = rail.section?.name || 'rail section';
  const lengthMm = positive(rail.lengthMm, 'rail length');
  const loops = sectionLoops(rail.section, arcToleranceMm);
  const voids = loops.filter(l => l.kind !== 'outer');
  if (voids.length) throw new RangeError(`frame-geometry: a rail is swept from ONE solid outline, and ${name} carries ${voids.length} void(s) - a closed section with a cavity would need the cavity walls cut by the bores as well`);
  const outline = at(loops, 0).points;
  const n = outline.length;
  const topV = Math.max(...outline.map(p => p.v));
  const botV = Math.min(...outline.map(p => p.v));
  const bandAt = (v: number, label: string) => {
    const found: number[] = [];
    for (let i = 0; i < n; i++) {
      const p = at(outline, i);
      const q = at(outline, (i + 1) % n);
      if (Math.abs(p.v - v) <= FACE_TOLERANCE_MM && Math.abs(q.v - v) <= FACE_TOLERANCE_MM) found.push(i);
    }
    if (found.length !== 1) throw new RangeError(`frame-geometry: ${name} has ${found.length} straight segments on its ${label} face plane (v = ${v}), and a rail needs exactly one`);
    const idx = at(found, 0);
    const p = at(outline, idx);
    const q = at(outline, (idx + 1) % n);
    return { index: idx, minU: Math.min(p.u, q.u), maxU: Math.max(p.u, q.u) };
  };
  const topBand = bandAt(topV, 'top'), botBand = bandAt(botV, 'mounting');
  const throughR = positive(rail.holes.throughDiaMm, 'rail through-hole diameter') / 2;
  const counterboreR = positive(rail.holes.counterboreDiaMm, 'rail counterbore diameter') / 2;
  if (counterboreR <= throughR) throw new RangeError(`frame-geometry: ${name}'s counterbore (${rail.holes.counterboreDiaMm} mm) has to be wider than its through-hole (${rail.holes.throughDiaMm} mm)`);
  const chamfer = rail.holes.leadInChamferMm || 0;
  if (!(chamfer >= 0)) throw new RangeError(`frame-geometry: ${name}'s lead-in chamfer must be zero or more, got ${String(rail.holes.leadInChamferMm)}`);
  const floorV = topV - positive(rail.holes.counterboreDepthMm, 'rail counterbore depth');
  if (floorV <= botV + chamfer) throw new RangeError(`frame-geometry: ${name}'s ${rail.holes.counterboreDepthMm} mm counterbore reaches its mounting face - there is no through-bore left under it`);
  const mouthR = counterboreR + chamfer, exitR = throughR + chamfer;
  if (mouthR >= Math.min(-topBand.minU, topBand.maxU) - FACE_TOLERANCE_MM) throw new RangeError(`frame-geometry: a ${2 * mouthR} mm counterbore mouth runs off ${name}'s ${topBand.maxU - topBand.minU} mm top face`);
  if (exitR >= Math.min(-botBand.minU, botBand.maxU) - FACE_TOLERANCE_MM) throw new RangeError(`frame-geometry: a ${2 * exitR} mm bore exit runs off ${name}'s ${botBand.maxU - botBand.minU} mm mounting face`);
  const holesZ = (rail.holes.zMm || []).map((val, i) => {
    if (!isFin(val)) throw new RangeError(`frame-geometry: ${name} hole ${i + 1} sits at ${String(val)}`);
    if (val - mouthR < 0 || val + mouthR > lengthMm) throw new RangeError(`frame-geometry: ${name} hole ${i + 1} at ${val} mm runs off a ${lengthMm} mm rail`);
    return val;
  });
  const segments = Math.max(MIN_BORE_SEGMENTS, arcSegments(mouthR, TAU, arcToleranceMm));
  const angles = Array.from({ length: segments }, (_, i) => TAU * i / segments);
  const cosines = angles.map(Math.cos);
  const sines = angles.map(Math.sin);
  const { positions, push, finish } = makeMeshAccumulator();
  const body: number[] = [];
  const caps: number[] = [];
  appendExtrudedWalls(outline, lengthMm, push, body, name, i => i === topBand.index || i === botBand.index);
  const face = (minU: number, maxU: number, radius: number, swap: boolean, v: number, ny: number) => {
    const outer: LoopPoint[] = swap ? [{ u: minU, v: 0, smooth: false }, { u: maxU, v: 0, smooth: false }, { u: maxU, v: lengthMm, smooth: false }, { u: minU, v: lengthMm, smooth: false }]
      : [{ u: 0, v: minU, smooth: false }, { u: lengthMm, v: minU, smooth: false }, { u: lengthMm, v: maxU, smooth: false }, { u: 0, v: maxU, smooth: false }];
    const ring = (z0: number) => {
      const pts: LoopPoint[] = angles.map((_, k) => ({ u: z0 + radius * at(sines, k), v: radius * at(cosines, k), smooth: true }));
      return swap ? pts.map(p => ({ u: p.v, v: p.u, smooth: true })).reverse() : pts;
    };
    const { flat, triangles } = triangulateOutline(outer, holesZ.map(ring));
    const base = positions.length / 3;
    flat.forEach(p => {
      const [u, z] = swap ? [p.u, p.v] : [p.v, p.u];
      push(u, v, z, 0, ny, 0);
    });
    triangles.forEach(idx => body.push(base + idx));
  };
  face(topBand.minU, topBand.maxU, mouthR, false, topV, 1);
  face(botBand.minU, botBand.maxU, exitR, true, botV, -1);
  const ringV = (z: number, r: number, v: number, normal: (k: number) => readonly [number, number, number]) =>
    angles.map((_, k) => {
      const [nx, ny, nz] = normal(k);
      return push(r * at(cosines, k), v, z + r * at(sines, k), nx, ny, nz);
    });
  const radial = (k: number) => [-at(cosines, k), 0, -at(sines, k)] as const;
  const sloped = (sign: number) => (k: number) => [-at(cosines, k) * Math.SQRT1_2, sign * Math.SQRT1_2, -at(sines, k) * Math.SQRT1_2] as const;
  const flatUp = () => [0, 1, 0] as const;
  const strip = (upper: readonly number[], lower: readonly number[], flip = false) => {
    for (let k = 0; k < segments; k++) {
      const next = (k + 1) % segments;
      if (flip) body.push(at(upper, k), at(lower, next), at(lower, k), at(upper, k), at(upper, next), at(lower, next));
      else body.push(at(upper, k), at(lower, k), at(lower, next), at(upper, k), at(lower, next), at(upper, next));
    }
  };
  for (const z of holesZ) {
    const mouth = ringV(z, mouthR, topV, chamfer > 0 ? sloped(1) : radial);
    const boreTop = ringV(z, throughR, floorV, flatUp);
    const cbBot = ringV(z, counterboreR, floorV, radial);
    const exit = ringV(z, exitR, botV, chamfer > 0 ? sloped(-1) : radial);
    const upper = chamfer > 0 ? [mouth, ringV(z, counterboreR, topV - chamfer, radial), cbBot] : [mouth, cbBot];
    const lower = chamfer > 0 ? [ringV(z, throughR, floorV, radial), ringV(z, throughR, botV + chamfer, radial), exit] : [ringV(z, throughR, floorV, radial), exit];
    for (const chain of [upper, lower]) for (let i = 0; i < chain.length - 1; i++) strip(at(chain, i), at(chain, i + 1));
    strip(boreTop, ringV(z, counterboreR, floorV, flatUp), true);
  }
  const cap = triangulateOutline(outline);
  appendFlatCap(cap.flat, cap.triangles, lengthMm, positions, push, caps);
  return finish(body, 'body', caps, 'cutEnd');
}

export const panelMesh = (panel: PanelSpec, arcToleranceMm: number = DEFAULT_ARC_TOLERANCE_MM): MeshData => prismMesh(panelLoops(panel, arcToleranceMm), panel.thicknessMm, 'edge', 'face');
export function gasketMesh(gasket: GasketSpec, arcToleranceMm: number = DEFAULT_ARC_TOLERANCE_MM): MeshData {
  const loops = gasketLoops(gasket, arcToleranceMm);
  return prismMesh(loops, gasket.thicknessMm, 'edge', 'face', gasketCap(gasket, loops));
}
export function gasketStripLoops(strip: PanelSpec, arcToleranceMm: number = DEFAULT_ARC_TOLERANCE_MM): SectionLoop[] {
  const halfW = positive(strip.widthMm, 'gasket strip length') / 2;
  const halfH = positive(strip.heightMm, 'gasket strip width') / 2;
  const r = positive(strip.holeDiaMm, 'gasket strip hole diameter') / 2;
  const stray = (strip.holes || []).find(h => Math.abs(h.u) + r > halfW || Math.abs(h.v) + r > halfH);
  if (stray) throw new RangeError(`frame-geometry: the hole at (${stray.u}, ${stray.v}) is not on the gasket strip`);
  return panelLoops({ ...strip, cornerRadiusMm: 0 }, arcToleranceMm);
}
export const gasketStripMesh = (strip: PanelSpec, arcToleranceMm: number = DEFAULT_ARC_TOLERANCE_MM): MeshData => prismMesh(gasketStripLoops(strip, arcToleranceMm), strip.thicknessMm, 'edge', 'face');
export const triangleCount = (mesh: MeshData) => mesh.indices.length / 3;

export function meshVolumeMm3(mesh: MeshData) {
  const { positions, indices } = mesh;
  let sum = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = at(indices, i) * 3;
    const b = at(indices, i + 1) * 3;
    const c = at(indices, i + 2) * 3;
    const ax = at(positions, a);
    const ay = at(positions, a + 1);
    const az = at(positions, a + 2);
    const bx = at(positions, b);
    const by = at(positions, b + 1);
    const bz = at(positions, b + 2);
    const cx = at(positions, c);
    const cy = at(positions, c + 1);
    const cz = at(positions, c + 2);
    sum += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return sum / 6;
}

const dxfNum = (v: number): string => {
  const r = Math.round(v * 1e3) / 1e3;
  return String(r === 0 ? 0 : r);
};

function dxfEntity(curve: SectionCurve, du: number, dv: number): string[] {
  if (curve.t === 'line') return ['0', 'LINE', '8', '0', '10', dxfNum(curve.a[0] + du), '20', dxfNum(curve.a[1] + dv), '30', '0', '11', dxfNum(curve.b[0] + du), '21', dxfNum(curve.b[1] + dv), '31', '0'];
  if (curve.t === 'circle') return ['0', 'CIRCLE', '8', '0', '10', dxfNum(curve.c[0] + du), '20', dxfNum(curve.c[1] + dv), '30', '0', '40', dxfNum(curve.r)];
  const [[ax, ay], [mx, my], [bx, by]] = [curve.a, curve.m, curve.b];
  const s = (x: number, y: number) => x * x + y * y;
  const d = 2 * (ax * (my - by) + mx * (by - ay) + bx * (ay - my));
  const cx = (s(ax, ay) * (my - by) + s(mx, my) * (by - ay) + s(bx, by) * (ay - my)) / d;
  const cy = (s(ax, ay) * (bx - mx) + s(mx, my) * (ax - bx) + s(bx, by) * (mx - ax)) / d;
  const ang = (x: number, y: number) => (Math.round(Math.atan2(y - cy, x - cx) * 180 / Math.PI * 1e6) / 1e6 + 360) % 360;
  const [from, to] = (mx - ax) * (by - ay) - (my - ay) * (bx - ax) > 0 ? [ang(ax, ay), ang(bx, by)] : [ang(bx, by), ang(ax, ay)];
  return ['0', 'ARC', '8', '0', '10', dxfNum(cx + du), '20', dxfNum(cy + dv), '30', '0', '40', dxfNum(Math.hypot(ax - cx, ay - cy)), '50', dxfNum(from), '51', dxfNum(to <= from ? to + 360 : to)];
}

export const plateDxf = (plate: PlateOutline): string =>
  ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', ...plateSection(plate).curves.flatMap(c => dxfEntity(c, plate.widthMm / 2, plate.heightMm / 2)), '0', 'ENDSEC', '0', 'EOF'].join('\n') + '\n';
