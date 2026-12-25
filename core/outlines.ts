import { qrotate } from './gizmo-views.js';
import type { PartState, Vec } from './guide.js';

type Point = readonly number[];
export type Outline = readonly [min: Point, max: Point, corners?: readonly Point[]];

export const TOUCH_MM = 0.6;
const LINE_MM = 1, COVER_MM = 0.3, STRAIGHT_MM = 0.01, FITS_MM = 0.3, STRAIGHT = 0.9999, COMPACT = 0.2, TELLS = 0.05, AXES = [0, 1, 2] as const;
export const dot = (a: Point, b: Point): number => AXES.reduce<number>((sum, i) => sum + (a[i] ?? 0) * (b[i] ?? 0), 0);
const minus = (a: Point, b: Point, by = 1): Vec => AXES.map(i => (a[i] ?? 0) - by * (b[i] ?? 0)) as Vec, unit = (v: Vec): Vec => minus([0, 0, 0], v, -1 / (Math.hypot(...v) || 1));
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const axisOf = (way: Point): number => way.findIndex(v => Math.abs(v) > STRAIGHT), slanted = (way: Point): boolean => axisOf(way) < 0;

export const cornersOf = ([min, max, corners]: Outline): readonly Point[] => corners ?? [0, 1, 2, 3, 4, 5, 6, 7].map(k => AXES.map(i => ((k >> i) & 1 ? max : min)[i] ?? 0));
export function outlineBy(corners: readonly Point[]): Outline {
  const [min, max] = [Math.min, Math.max].map(end => AXES.map(i => end(...corners.map(corner => corner[i] ?? 0)))) as [number[], number[]];
  return corners.every(corner => AXES.every(i => [min, max].some(end => Math.abs((corner[i] ?? 0) - (end[i] ?? 0)) < STRAIGHT_MM))) ? [min, max] : [min, max, corners];
}
export const moved = (box: Outline, to: (corner: Vec) => Point): Outline => outlineBy(cornersOf(box).map(corner => to(corner as Vec)));
export function outlineAt(box: Outline, { at, turn, about }: PartState): Outline {
  const [min, max, corners] = box, by = (point: Point): Vec => minus(point, at, -1);
  if (turn && Math.abs(turn[3]) < 0.999999) return moved(box, corner => by(minus(qrotate(turn, minus(corner, about)), about, -1)));
  return corners ? [by(min), by(max), corners.map(by)] : [by(min), by(max)];
}
export function joined(a: Outline | null, b: Outline | null): Outline | null {
  if (!a || !b) return a ?? b;
  const min = AXES.map(i => Math.min(a[0][i] ?? 0, b[0][i] ?? 0)), max = AXES.map(i => Math.max(a[1][i] ?? 0, b[1][i] ?? 0));
  return a[2] ?? b[2] ? [min, max, [...cornersOf(a), ...cornersOf(b)]] : [min, max];
}

export const middle = ([min, max]: Outline): Vec => AXES.map(i => ((min[i] ?? 0) + (max[i] ?? 0)) / 2) as Vec;
export function reach(box: Outline, way: Vec): [back: number, front: number] {
  const axis = axisOf(way), along = box[2] || axis < 0 ? cornersOf(box).map(corner => dot(corner, way)) : [box[0], box[1]].map(end => (end[axis] ?? 0) * Math.sign(way[axis] ?? 1));
  return [Math.min(...along), Math.max(...along)];
}
export function planeOf(way: Vec): [Vec, Vec] {
  if (!slanted(way)) return AXES.filter(i => i !== axisOf(way)).map(i => AXES.map(k => k === i ? 1 : 0)) as [Vec, Vec];
  const least = way.map(Math.abs).indexOf(Math.min(...way.map(Math.abs))), one = unit(cross(way, AXES.map(i => i === least ? 1 : 0) as Vec));
  return [one, cross(way, one)];
}
const edgesOf = (box: Outline): Vec[] => { const [from = [], ...to] = cornersOf(box); return [0, 1, 3].map(k => minus(to[k] ?? from, from)); };
function edgesAcross(box: Outline, way: Vec): [Vec, Vec] {
  if (!box[2] && !slanted(way)) return planeOf(way);
  const one = unit(edgesOf(box).map(edge => minus(edge, way, dot(edge, way))).reduce((a, b) => Math.hypot(...b) > Math.hypot(...a) ? b : a));
  return [one, cross(way, one)];
}
function leaningWidth(box: Outline, way: Vec): number | null {
  if (box[2] || !slanted(way)) return null;
  const along = way.map(Math.abs), aside = way.map(v => Math.sqrt(1 - v * v)), half = AXES.map(i => ((box[1][i] ?? 0) - (box[0][i] ?? 0)) / 2), both = dot(along, aside), [a, b] = [dot(along, half), dot(aside, half)], tells = 2 - both * both, long = (2 * a - both * b) / tells, wide = b / 2 - both * long / 2;
  return tells > TELLS && AXES.every(i => Math.abs((along[i] ?? 0) * long + (aside[i] ?? 0) * wide - (half[i] ?? 0)) < FITS_MM) && Math.min(long, wide) > 0 ? 2 * wide : null;
}
export function sidesOf(box: Outline, way: Vec): [number, number] {
  const leaning = leaningWidth(box, way);
  return leaning === null ? edgesAcross(box, way).map(side => { const [low, high] = reach(box, side); return high - low; }) as [number, number] : [leaning, leaning];
}
export const widthOf = (box: Outline, way: Vec): number => Math.max(...sidesOf(box, way));
const compact = (box: Outline, way: Vec): boolean => { const [x, y] = sidesOf(box, way); return Math.abs(x - y) < COMPACT * Math.max(x, y); };
export const offLine = (a: Outline, b: Outline, way: Vec): number => { const off = minus(middle(b), middle(a)); return Math.hypot(...minus(off, way, dot(off, way))); };
export const onAxis = (a: Outline, b: Outline, way: Vec): boolean => offLine(a, b, way) < LINE_MM && compact(a, way) && compact(b, way);

const meet = (a: Outline, b: Outline, along: Vec, by: number): boolean => { const [one, two] = [reach(a, along), reach(b, along)]; return Math.min(one[1], two[1]) - Math.max(one[0], two[0]) > by; };
export const roundsApart = (a: Outline, b: Outline, way: Vec, by = 0): boolean => { const [one, two] = [widthOf(a, way), widthOf(b, way)]; return offLine(a, b, way) > (one + two) / 2 + by && Math.max(one, two) < 2 * Math.min(one, two) && compact(a, way) && compact(b, way); };
export const inOneChannel = (a: Outline, b: Outline, way: Vec): boolean => [...edgesAcross(a, way), ...(a[2] ?? b[2] ?? slanted(way) ? edgesAcross(b, way) : [])].every(side => meet(a, b, side, COVER_MM)) && !roundsApart(a, b, way, -COVER_MM);
export const touch = (a: Outline, b: Outline): boolean => AXES.every(i => Math.min(a[1][i] ?? 0, b[1][i] ?? 0) - Math.max(a[0][i] ?? 0, b[0][i] ?? 0) > -TOUCH_MM) && [a, b].every(box => !box[2] || edgesOf(box).every(edge => meet(a, b, unit(edge), -TOUCH_MM)));
