// Writes the synthetic enclosure fixture project the join engine tests run on: a frame of 2020 extrusions with a
// sheet on each face, held by printed gussets, knuckles, rails and flap rails with their inserts, screws, nuts,
// latch pins and pivot pins. Two families (FL and FI, the FI splitting each upright in two halves joined by a screw
// and a nut) and seven stored sizes, one CAD tree each. The frame is the generated frame (core/frame-model.ts) at each
// size, FL on the flying frame and FI on the fixed one. Every other part is a box placed from the frame's box, and the
// size recipe stretches that box with the build size. Every fact is written here from the layout, nothing comes from a
// project's CAD.
// The files are committed: rerun after changing this script (after the browser build, which it reads).
//
// Run from the repository root: node tests/fixtures/enclosure/build.ts
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { box, writeGlb } from '../../server/glb.support.ts';
import { sani } from '../../../server/text.ts';
import type { Mesh } from '../../server/glb.support.ts';

type Json = Record<string, unknown>;
type Vec = [number, number, number];
type Rot = [Vec, Vec, Vec];
type Family = 'FL' | 'FI';

export const DATASET = 'enclosure';
const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, '..', '..', '..');
const rel = (file: string): string => path.relative(ROOT, file).split(path.sep).join('/');
const PROJECT_DIR = path.join(HERE, 'projects', DATASET);
const JOINS_DIR = path.join(HERE, '_joins', DATASET);

/** The stored samples: family, build x, y, z and the CAD tree that holds each. The first of a family is its reference. */
const SAMPLES: { family: Family; x: number; y: number; z: number; tree: string }[] = [
  { family: 'FL', x: 250, y: 250, z: 250, tree: 'FL_250' },
  { family: 'FL', x: 300, y: 300, z: 300, tree: 'FL_300' },
  { family: 'FL', x: 350, y: 350, z: 350, tree: 'FL_350' },
  { family: 'FI', x: 250, y: 250, z: 250, tree: 'FI_250' },
  { family: 'FI', x: 300, y: 300, z: 250, tree: 'FI_300' },
  { family: 'FI', x: 300, y: 300, z: 300, tree: 'FI_300_Cube' },
  { family: 'FI', x: 350, y: 350, z: 250, tree: 'FI_350' },
];
/** The 12-member 2020 box frame geometry for the synthetic enclosure fixture. */

const hash = (text: string, n = 16): string => crypto.createHash('sha256').update(text).digest('hex').slice(0, n);
const I: Rot = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
/** Rotations whose third column (local +z) is the named direction. */
const OUT: Record<string, Rot> = {
  '+z': I,
  '-z': [[1, 0, 0], [0, -1, 0], [0, 0, -1]],
  '+y': [[1, 0, 0], [0, 0, 1], [0, -1, 0]],
  '-y': [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
  '+x': [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
  '-x': [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
  /** +x with local x pointing down and y along +y: the left side's layout, mirrored. */
  '+x down': [[0, 0, 1], [0, 1, 0], [-1, 0, 0]],
};
/** A quarter turn about local z: a part drawn along y lies along x. */
const QUARTER: Rot = [[0, -1, 0], [1, 0, 0], [0, 0, 1]];
const mul = (a: Rot, b: Rot): Rot => [0, 1, 2].map(i => [0, 1, 2].map(j => a[i]![0]! * b[0]![j]! + a[i]![1]! * b[1]![j]! + a[i]![2]! * b[2]![j]!)) as Rot;
const apply = (r: Rot, v: Vec): Vec => [0, 1, 2].map(i => r[i]![0]! * v[0] + r[i]![1]! * v[1] + r[i]![2]! * v[2]) as Vec;
const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k, a[2] * k];
const round = (v: number): number => Math.round(v * 1e6) / 1e6 + 0;

/** A component: one box geometry, and its fastener facts in its own frame (axis local +z, the head at +z). */
interface Component { name: string; size: Vec; fastener?: { head: boolean } }
const components = new Map<string, Component>();
function component(name: string, size: Vec, fastener?: { head: boolean }): Component {
  const known = components.get(name);
  if (known) return known;
  const made: Component = { name, size, ...(fastener ? { fastener } : {}) };
  components.set(name, made);
  return made;
}
const geomId = (comp: string): string => 'geo_' + hash('geometry ' + comp);

/** A placed part. `key` names it the same in every tree (sizes and tree names left out), for the size recipe. */
interface Part { occId: string; comp: string; rel: string[]; path: string; rot: Rot; at: Vec; key: string }
const parts: Part[] = [];
const connections: Json[] = [];

/** A frame of reference while laying out: a rotation, an origin, and the CAD path (and its size-free key) above it. */
interface Frame { rot: Rot; at: Vec; rel: string[]; key: string[] }
const instances = new Map<string, number>();
const keyOf = (name: string): string => name.replace(/^F[LI]_\d+(_Cube)?/, 'T').replace(/\d+mm/g, 'Nmm').replace(/^HFSB5-2020-\d+$/, 'HFSB5-2020');
function next(frame: Frame, name: string): number {
  const key = frame.rel.join('+') + '|' + name;
  const n = (instances.get(key) ?? 0) + 1;
  instances.set(key, n);
  return n;
}
function place(frame: Frame, comp: Component, local: Vec, turn: Rot = I): Part {
  const n = next(frame, comp.name);
  const relPath = [...frame.rel, `${comp.name}:${n}`];
  const part: Part = { occId: 'occ_' + hash('occurrence ' + relPath.join('+'), 20), comp: comp.name, rel: relPath, path: ['Enclosure:1', ...relPath].join('+'), rot: mul(frame.rot, turn), at: add(frame.at, apply(frame.rot, local)), key: [...frame.key, `${keyOf(comp.name)}:${n}`].join('+') };
  parts.push(part);
  return part;
}
function sub(frame: Frame, name: string, local: Vec = [0, 0, 0], turn: Rot = I): Frame {
  const n = next(frame, name);
  return { rot: mul(frame.rot, turn), at: add(frame.at, apply(frame.rot, local)), rel: [...frame.rel, `${name}:${n}`], key: [...frame.key, `${keyOf(name)}:${n}`] };
}
function fastens(status: 'verified' | 'inferred', fastener: Part, into: Part, clamped: Part[] = []): void {
  const members = [{ occ: 'occ|' + fastener.occId, role: 'fastener' }, ...clamped.map(p => ({ occ: 'occ|' + p.occId, role: 'clamped' })), { occ: 'occ|' + into.occId, role: 'threaded-into' }];
  const axis = apply(fastener.rot, [0, 0, 1]).map(round);
  const pattern = `fastens: ${clamped.length ? `clamped ${clamped.map(p => p.comp).sort().join(', ')}; ` : ''}fastener ${fastener.comp}; threaded-into ${into.comp}`;
  connections.push({ kind: 'fastens', members, status, rule: 'screw-stack-v2', measured: { axisFrom: 'revolution', axis, lengthMm: components.get(fastener.comp)?.size[2] }, pattern, id: 'c_' + hash(members.map(m => m.occ).join(','), 12) });
}

// The parts every size shares.
const INSERT = component('M3_Threaded_Insert', [4, 4, 5], { head: false });
const BHCS = component('M3X6 BHCS', [5.5, 5.5, 8], { head: true });
const SHCS = component('M3X16 SHCS', [5.5, 5.5, 19], { head: true });
const NUT = component('M3 nut', [5.5, 5.5, 2.4], { head: false });
const GUSSET = component('[a]_gusset_x12', [30, 30, 10]);
const CAP = component('gusset_cap_BHCS_x20', [12, 12, 3]);
const LATCH = component('latch_pin_x60', [8, 6, 10]);
const GUSSET_TAPE = component('bond_tape_gusset', [26, 26, 1]);
const RAIL_TAPE = component('bond_tape_rails', [20, 120, 1]);
const FLAP_TAPE = component('bond_tape_flap', [20, 100, 1]);
const GRIP = component('grip_plate_x4', [12, 30, 4]);
const PIVOT = component('24mm_pivot_pin', [4, 4, 24]);
const knuckleOf = (letter: string): Component => component(`[a]_knuckle_${letter}_x2`, [24, 40, 10]);

/**
 * A printed gusset over a corner of the frame, holding the sheet's corner: its tape pad on the sheet, its insert
 * pressed in from the outside, the cap and its screw stacked on the insert's axis, two latch pins beside it. With
 * `rail`, two long screws through the rail beside it into nuts behind the gusset (verified: they clamp both).
 */
function gusset(frame: Frame, name: string, at: Vec, rail: Part | null): Part {
  const unit = sub(frame, name, at);
  const body = place(unit, GUSSET, [0, 0, 0]);
  place(unit, GUSSET_TAPE, [0, 0, 5.5]);
  const insert = place(unit, INSERT, [0, 0, 2.5]);
  place(unit, CAP, [0, 0, 6.5]);
  const screw = place(unit, BHCS, [0, 0, 7]);
  place(unit, LATCH, [-10, 0, 0]);
  place(unit, LATCH, [10, 0, 0]);
  fastens('inferred', insert, body);
  fastens('inferred', screw, body);
  if (rail) for (const dy of [-8, 8]) {
    const long = place(unit, SHCS, [0, dy, 3.5], OUT['+x']);
    const nut = place(unit, NUT, [-14, dy, 0], OUT['+x']);
    fastens('verified', long, nut, [rail, body]);
  }
  return body;
}

/**
 * A knuckle on a sheet: its insert, cap and screw, two long screws and nuts into the upright beside it, two latch pins,
 * and with `pin` the pivot pin it turns on, upright (`pin` turns the pin's own axis onto the sheet's upward direction).
 */
function knuckle(frame: Frame, name: string, letter: string, at: Vec, upright: Part, pin: Rot | null): void {
  const unit = sub(frame, name, at);
  const body = place(unit, knuckleOf(letter), [0, 0, 6]);
  const insert = place(unit, INSERT, [0, 6, 8.5]);
  place(unit, CAP, [0, 6, 12.5]);
  const screw = place(unit, BHCS, [0, 6, 13]);
  place(unit, LATCH, [-16, 0, 6]);
  place(unit, LATCH, [16, 0, 6]);
  fastens('inferred', insert, body);
  fastens('inferred', screw, body);
  for (const dy of [-12, 12]) {
    const long = place(unit, SHCS, [0, dy, 9.5], OUT['+x']);
    const nut = place(unit, NUT, [-14, dy, 6], OUT['+x']);
    fastens('verified', long, nut, [upright, body]);
  }
  if (pin) place(unit, PIVOT, [0, -16, 12], pin);
}

/** A cross rail on a sheet, along its local x (or turned), on its tape with two latch pins. */
function rail(frame: Frame, size: number, length: number, at: Vec, turn: Rot = I): Part {
  const unit = sub(frame, `${size}mm_Cross_Rail_Unit_x8`, at, turn);
  place(unit, RAIL_TAPE, [0, 0, 0.5], QUARTER);
  const bar = place(unit, component(`${size}mm_cross_rail_x8`, [length, 20, 8]), [0, 0, 5]);
  place(unit, LATCH, [-length / 2 + 10, 0, 10]);
  place(unit, LATCH, [length / 2 - 10, 0, 10]);
  return bar;
}

/** A flap's rail, along its local x: two inserts, the grip plate and its two screws, its tape and a latch pin. */
function flapRail(frame: Frame, size: number, length: number, at: Vec): void {
  const unit = sub(frame, `${size}mm_Flap_Rail_Unit_A_x2`, at);
  place(unit, FLAP_TAPE, [0, 0, 0.5], QUARTER);
  const bar = place(unit, component(`${size}mm_flap_rail_a_x2`, [length, 20, 8]), [0, 0, 5]);
  const grip = place(unit, GRIP, [0, 0, 11]);
  for (const dx of [-8, 8]) {
    const insert = place(unit, INSERT, [dx, 0, 6.5]);
    const screw = place(unit, BHCS, [dx, 0, 11]);
    fastens('inferred', insert, bar);
    fastens('verified', screw, bar, [grip]);
  }
  place(unit, LATCH, [length / 2 - 10, 0, 10]);
}

/**
 * The upright of a sheet, along its local y (or turned): one part on FL, two halves on FI joined by a long screw and a
 * nut that sit at the top of the tree (they are fitted with the frame, not with the sheet).
 */
function upright(frame: Frame, root: Frame, family: Family, size: number, height: number, at: Vec, flap: boolean, turn: Rot = I): Part {
  const unit = sub(frame, `${family}_${size}mm_Upright_${flap ? 'Flap' : 'Wall'}_Unit_x${flap ? 2 : 4}`, at, turn);
  if (family === 'FL') {
    const bar = place(unit, component(`FL_${size}mm_upright_x6`, [20, height, 8]), [0, 0, 5]);
    place(unit, LATCH, [0, height / 2 - 10, 10]);
    place(unit, LATCH, [0, -height / 2 + 10, 10]);
    return bar;
  }
  const half = height / 2;
  const a = place(unit, component(`FI_${size}mm_upright_a_x6`, [20, half, 8]), [0, half / 2, 5]);
  const b = place(unit, component(`FI_${size}mm_upright_b_x6`, [20, half, 8]), [0, -half / 2, 5]);
  // The joining screw and nut, at the seam between the halves, placed in the tree's own frame.
  const seam = add(unit.at, apply(unit.rot, [0, 0, 5]));
  const along = apply(unit.rot, [1, 0, 0]);
  const across = mul(unit.rot, OUT['+x'] as Rot);
  const long = place(root, SHCS, add(seam, scale(along, 4)), across);
  const nut = place(root, NUT, add(seam, scale(along, -12)), across);
  fastens('verified', long, nut, [a, b]);
  return a;
}

/** The 12-member 2020 box frame at a size, centred in x and y and standing on z = 0. */
function frameMembers(family: Family, x: number, y: number, z: number) {
  const innerX = x + 120, innerY = y + 120, height = z + (family === 'FL' ? 180 : 250);
  const W = innerX + 40, D = innerY + 40, cx = W / 2 - 10, cy = D / 2 - 10;
  const rx: Rot = [[0, 0, 1], [1, 0, 0], [0, 1, 0]];
  const ry: Rot = [[1, 0, 0], [0, 0, -1], [0, 1, 0]];
  const members: { role: string; pos: string; lengthMm: number; at: Vec; rot: Rot }[] = [
    { role: 'vertical', pos: 'front-left', lengthMm: height, at: [-cx, -cy, height / 2], rot: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] },
    { role: 'vertical', pos: 'front-right', lengthMm: height, at: [cx, -cy, height / 2], rot: [[-1, 0, 0], [0, 1, 0], [0, 0, -1]] },
    { role: 'vertical', pos: 'rear-left', lengthMm: height, at: [-cx, cy, height / 2], rot: [[1, 0, 0], [0, -1, 0], [0, 0, -1]] },
    { role: 'vertical', pos: 'rear-right', lengthMm: height, at: [cx, cy, height / 2], rot: [[-1, 0, 0], [0, -1, 0], [0, 0, 1]] },
    { role: 'bottom-x', pos: 'front', lengthMm: innerX, at: [0, -cy, 10], rot: rx },
    { role: 'bottom-x', pos: 'rear', lengthMm: innerX, at: [0, cy, 10], rot: rx },
    { role: 'bottom-y', pos: 'left', lengthMm: innerY, at: [-cx, 0, 10], rot: ry },
    { role: 'bottom-y', pos: 'right', lengthMm: innerY, at: [cx, 0, 10], rot: ry },
    { role: 'top-x', pos: 'front', lengthMm: innerX, at: [0, -cy, height - 10], rot: rx },
    { role: 'top-x', pos: 'rear', lengthMm: innerX, at: [0, cy, height - 10], rot: rx },
    { role: 'top-y', pos: 'left', lengthMm: innerY, at: [-cx, 0, height - 10], rot: ry },
    { role: 'top-y', pos: 'right', lengthMm: innerY, at: [cx, 0, height - 10], rot: ry },
  ];
  return { members, box: { min: [-W / 2, -D / 2, 0] as Vec, max: [W / 2, D / 2, height] as Vec } };
}

const boxes = new Map<string, { min: Vec; max: Vec }>();
for (const s of SAMPLES) {
  const { members, box: frameBox } = frameMembers(s.family, s.x, s.y, s.z);
  boxes.set(s.tree, frameBox);
  const [W, D, H] = [0, 1, 2].map(i => frameBox.max[i]! - frameBox.min[i]!) as Vec;
  const root: Frame = { rot: I, at: [0, 0, 0], rel: [`${s.tree}:1`], key: ['T:1'] };
  // The frame: the 2020 members, each named by its length, centred on its origin.
  const frame = sub(root, `${s.tree}_Frame`);
  for (const m of members) {
    const part = place(frame, component(`HFSB5-2020-${m.lengthMm}`, [20, 20, m.lengthMm]), m.at, m.rot);
    part.key = `${m.role}|${m.pos}`;
  }
  // Each sheet in a frame whose local +z points out of the box, its origin on the frame's outer face.
  const side = (name: string, out: keyof typeof OUT, at: Vec): Frame => sub(root, `${s.tree}_${name}`, at, OUT[out]);
  const sheet = (f: Frame, comp: string, u: number, v: number, seal: string | null): Part => {
    if (seal) place(f, component(`${s.tree}_seal_tape_${seal}`, [u - 20, v - 20, 2]), [0, 0, 1]);
    return place(f, component(`${s.tree}_${comp}`, [u, v, 3]), [0, 0, 3.5]);
  };
  // Back (local x along the width, y down the height): the sheet and four gussets.
  const back = side('Back', '+y', [0, D / 2, H / 2]);
  sheet(back, 'back_sheet', W, H, 'back');
  for (const [u, v] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) gusset(back, 'Back_Gusset_Unit_x4', [u * (W / 2 - 10), v * (H / 2 - 10), 0], null);
  // Lid (x along the width, y along the depth): the sheet, two front gussets holding the rail between them.
  const lid = side('Lid', '+z', [0, 0, H]);
  sheet(lid, 'lid_sheet', W, D, 'lid');
  place(lid, component(`${s.tree}_bond_tape_rails_lid`, [W - 60, 20, 1]), [0, -D / 2 + 10, 5.5]);
  const across = rail(lid, s.x, W - 60, [0, -D / 2 + 10, 5]);
  for (const u of [-1, 1]) gusset(lid, 'Gusset_Unit_x8', [u * (W / 2 - 10), -D / 2 + 10, 0], across);
  // Walls (x up the height on the left, down it on the right, y along the depth): the sheet, two bottom gussets
  // holding the rail between them, the upright at the front edge and two knuckles on it, the second on a pin.
  for (const [hand, out, letters] of [['L', '-x', ['c', 'd']], ['R', '+x down', ['a', 'b']]] as const) {
    const f = side(hand === 'L' ? 'Left_Wall' : 'Right_Wall', out, [(hand === 'L' ? -1 : 1) * W / 2, 0, H / 2]);
    const low = hand === 'L' ? -1 : 1;
    sheet(f, `wall_sheet_${hand}`, H, D, hand === 'L' ? 'wall_L' : null);
    place(f, component(`${s.tree}_bond_tape_rails_wall_${hand}`, [H - 60, 20, 1]), [0, -D / 2 + 25, 5.5]);
    const bottom = rail(f, s.y, D - 60, [low * (H / 2 - 10), 0, 5], QUARTER);
    for (const v of [-1, 1]) gusset(f, 'Gusset_Unit_x8', [low * (H / 2 - 10), v * (D / 2 - 10), 0], bottom);
    const strut = upright(f, root, s.family, s.z, H - 60, [0, -D / 2 + 25, 5], false, QUARTER);
    letters.forEach((letter, i) => knuckle(f, `Knuckle_Unit_Wall_${letter.toUpperCase()}`, letter, [(i ? -low : low) * (H / 2 - 50), -D / 2 + 50, 5], strut, i ? OUT[hand === 'L' ? '+x' : '-x'] as Rot : null));
  }
  // Flaps (x along the width, y up the height): the sheet with its tape, the upright at the knuckle edge, the
  // rail holding the grip, two knuckles, the second turning on a pin.
  for (const [hand, letters] of [['L', ['c', 'd']], ['R', ['a', 'b']]] as const) {
    const sign = hand === 'L' ? -1 : 1;
    const f = side(hand === 'L' ? 'Left_Flap' : 'Right_Flap', '-y', [sign * W / 4, -D / 2, H / 2]);
    sheet(f, `flap_sheet_${hand}`, W / 2, H, null);
    place(f, component(`${s.tree}_bond_tape_flap_${hand}`, [W / 2 - 40, 20, 1]), [0, H / 2 - 30, 5.5]);
    place(f, component(`${s.tree}_bond_tape_rails_edge_${hand}`, [20, H - 60, 1]), [sign * (W / 4 - 20), 0, 5.5]);
    const strut = upright(f, root, s.family, s.z, H - 60, [sign * (W / 4 - 20), 0, 5], true);
    flapRail(f, s.x, W / 2 - 60, [0, -H / 2 + 30, 5]);
    letters.forEach((letter, i) => knuckle(f, `Knuckle_Unit_Flap_${letter.toUpperCase()}`, letter, [sign * (W / 4 - 45), (i ? 1 : -1) * (H / 2 - 50), 5], strut, i ? OUT['+y'] as Rot : null));
  }
}

// ── The size recipe: every part of a reference tree follows the frame's box ─────────────────────
/** The fraction of the frame's extent an anchor stands at, as the recipe writes it. */
const anchor = (f: number): string | number => Math.abs(f) < 1e-6 ? 'min' : Math.abs(f - 0.5) < 1e-6 ? 'mid' : Math.abs(f - 1) < 1e-6 ? 'max' : round(f);
const worldBox = (p: Part): { min: Vec; max: Vec } => {
  const half = scale(components.get(p.comp)?.size as Vec, 0.5);
  const ext = [0, 1, 2].map(i => Math.abs(p.rot[i]![0]!) * half[0] + Math.abs(p.rot[i]![1]!) * half[1] + Math.abs(p.rot[i]![2]!) * half[2]);
  return { min: [0, 1, 2].map(i => p.at[i]! - ext[i]!) as Vec, max: [0, 1, 2].map(i => p.at[i]! + ext[i]!) as Vec };
};
const byTree = (tree: string): Map<string, Part> => new Map(parts.filter(p => p.rel[0] === `${tree}:1`).map(p => [p.key, p]));
const recipe = { format: 'monolith-size-recipe-v1',
  about: 'The enclosure at any offered size, from the reference tree of its family (FL_250, FI_250): its box grows with the build size, centred in x and y and standing on its floor.',
  axis: 'family', families: {} as Json,
  stretch: { box: {} as Json, hold: { x: 'mid', y: 'mid', z: 'min' }, grow: { x: { build_x: 1 }, y: { build_y: 1 }, z: { build_z: 1 } } },
  parts: {} as Record<string, Json> };
for (const family of ['FL', 'FI'] as const) {
  const [reference, other, check] = family === 'FL' ? ['FL_250', 'FL_350', 'FL_300'] : ['FI_250', 'FI_300_Cube', 'FI_350'];
  const ref = SAMPLES.find(s => s.tree === reference) as typeof SAMPLES[number];
  (recipe.families as Json)[family] = { tree: reference, size: { build_x: ref.x, build_y: ref.y, build_z: ref.z } };
  const [a, b, c] = [reference, other, check].map(byTree) as [Map<string, Part>, Map<string, Part>, Map<string, Part>];
  const [fa, fb, fc] = [reference, other, check].map(t => boxes.get(t)) as { min: Vec; max: Vec }[];
  const sizeOf = (t: string): Vec => { const s = SAMPLES.find(x => x.tree === t) as typeof SAMPLES[number]; return [s.x, s.y, s.z]; };
  for (const [t, f] of [[other, fb], [check, fc]] as const) for (let i = 0; i < 3; i++) {
    if (Math.abs((f!.max[i]! - f!.min[i]!) - (fa!.max[i]! - fa!.min[i]!) - (sizeOf(t)[i]! - sizeOf(reference)[i]!)) > 1e-6) throw new Error(`${t}: the box does not grow 1 mm per mm of build size`);
  }
  (recipe.stretch.box as Json)[family] = { min: fa!.min.map(round), max: fa!.max.map(round) };
  const rules: Json = {};
  for (const [key, p] of a) {
    const q = b.get(key), r = c.get(key);
    if (!q || !r) throw new Error(`${key}: not in every tree of ${family}`);
    const [pa, pb, pc] = [p, q, r].map(worldBox) as { min: Vec; max: Vec }[];
    const rule: Json = {};
    for (const [i, axis] of (['x', 'y', 'z'] as const).entries()) {
      const fraction = (side: 'min' | 'max'): number => {
        const extent = (fb!.max[i]! - fb!.min[i]!) - (fa!.max[i]! - fa!.min[i]!);
        const moved = pb![side][i]! - pa![side][i]! - (fb!.min[i]! - fa!.min[i]!);
        return Math.abs(extent) < 1e-9 ? 0.5 : moved / extent;
      };
      const lo = fraction('min'), hi = fraction('max');
      // The third size checks the anchors: every side where they put it.
      for (const [side, f] of [['min', lo], ['max', hi]] as const) {
        const want = pa![side][i]! + (fc!.min[i]! - fa!.min[i]!) + f * ((fc!.max[i]! - fc!.min[i]!) - (fa!.max[i]! - fa!.min[i]!));
        if (Math.abs(want - pc![side][i]!) > 1e-6) throw new Error(`${key}: ${axis} ${side} does not follow the frame (${want} against ${pc![side][i]})`);
      }
      rule[axis] = Math.abs(lo - hi) < 1e-6 ? anchor(lo) : [anchor(lo), anchor(hi)];
    }
    rules[p.occId] = rule;
  }
  recipe.parts[family] = rules;
}

// ── The documents ──────────────────────────────────────────────────────────
const objects: Record<string, string> = {};
for (const name of [...components.keys()].sort()) objects[name] = `components/${name.replace(/[^A-Za-z0-9_.-]/g, '_')}.obj`;
/** The name a part's shape has in the library, as the import writes it. */
const meshName = (name: string): string => sani(name);
/** Row-major, translation in cm (the manifest's unit), as the CAD export writes it. */
const matrix = (p: Part): number[] => [...p.rot[0], p.at[0] / 10, ...p.rot[1], p.at[1] / 10, ...p.rot[2], p.at[2] / 10, 0, 0, 0, 1].map(round);
const manifest = { [`${DATASET}:1`]: {
  doc: DATASET, variant: DATASET, objects,
  parts: parts.map(p => ({ occId: p.occId, geomId: geomId(p.comp), componentId: 'cmp_' + geomId(p.comp).slice(4), name: p.comp, comp: p.comp, rel: p.rel, path: p.path, m: matrix(p), c: p.at.map(round) })),
} };

const sections = SAMPLES.map(s => ({ id: 'sec_' + hash('section ' + s.tree, 8), label: s.tree.replace(/_/g, ' '), sourceType: 'cad-section', sourcePath: s.tree }));
const subassemblies = new Map<string, string[]>();
// A row per subassembly under a tree, and per component of the parts at a tree's top.
for (const p of parts) {
  const key = p.rel.slice(0, 2).map(x => x.replace(/:\d+$/, '')).join('+');
  subassemblies.set(key, [...(subassemblies.get(key) ?? []), p.occId]);
}
const decisionMatrix = {
  version: 1,
  axes: [{ id: 'family', label: 'Frame', values: [{ code: 'FL', label: 'FL', default: true }, { code: 'FI', label: 'FI' }] }],
  dimensions: ['x', 'y', 'z'].map(a => ({ id: `build_${a}`, label: `Build ${a.toUpperCase()}`, unit: 'mm', min: 250, max: 600, step: 50, default: 250, surface: 'builder.parametric-scene' })),
  sections: [{ id: 'OPT', label: 'Options' }, ...sections],
  rows: [
    { id: 'opt_family_fl', name: 'option:family.FL', section: 'OPT', kind: 'option', optAxis: 'family', optCode: 'FL', cells: {} },
    { id: 'opt_family_fi', name: 'option:family.FI', section: 'OPT', kind: 'option', optAxis: 'family', optCode: 'FI', cells: {} },
    ...[...subassemblies.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, occurrences]) => {
      const tree = key.split('+')[0] as string, sample = SAMPLES.find(s => s.tree === tree) as typeof SAMPLES[number];
      const reference = tree === 'FL_250' || tree === 'FI_250';
      return { id: 'sub_' + hash('row ' + key, 8), name: key.split('+')[1]?.replace(/_/g, ' '), section: sections[SAMPLES.indexOf(sample)]?.id, kind: 'subassembly', sourceType: 'cad-subassembly', sourcePath: key, occurrences: occurrences.slice().sort(),
        cells: { family: reference ? { [sample.family]: 'need' } : { FL: 'out', FI: 'out' } } };
    }),
  ],
  _rev: 1,
};

const configuration = {
  format: 'monolith-join-configuration-v1',
  about: 'A synthetic enclosure in two families, FL and FI (whose uprights come in two halves), offered at 250 to 600 mm per build axis in 50 mm steps, played at every offered size from the family\'s reference tree through the size recipe. Seven stored CAD trees are its samples.',
  space: {
    axes: [{ id: 'family', values: ['FL', 'FI'] }],
    dimensions: ['x', 'y', 'z'].map(a => ({ id: `build_${a}`, label: `Build ${a.toUpperCase()}`, min: 250, max: 600, step: 50, default: 250 })),
  },
  samples: SAMPLES.map(s => ({ params: { family: s.family, build_x: s.x, build_y: s.y, build_z: s.z }, tree: s.tree })),
  evaluator: { kind: 'solidcraft-parametric', about: 'A parametric model of the enclosure in the folder JOINS_PARAMETRIC_ROOT names, evaluated headless by its script. No such model ships with the fixture.', rootEnv: 'JOINS_PARAMETRIC_ROOT', script: 'scripts/evaluate_enclosure.py', rows: { FL: 'FL', FI: 'FI' }, step: 'Enclosure-{key}.step', measure: 'Enclosure-{key}-measure.json' },
};

const fastenerGeometries: Record<string, unknown> = {};
const directional: Record<string, unknown> = {};
for (const c of components.values()) {
  if (!c.fastener) continue;
  fastenerGeometries[geomId(c.name)] = { axis: [0, 0, 1], score: 0.99, head: c.fastener.head ? [0, 0, 1] : null };
  if (c === INSERT) directional[geomId(c.name)] = { names: [c.name], axis: [0, 0, 1], trailing: [0, 0, 1], leadingRadius: 2.15 };
}
const facts = {
  format: 'monolith-assembly-facts-v1', dataset: DATASET,
  connections: { format: 'monolith-connections-v1', dataset: DATASET, rules: { 'screw-stack': 'screw-stack-v2' }, connections },
  parts: { seats: null, smartObjects: null, fasteners: { format: 'monolith-fastener-facts-v1', roundSeat: [], geometries: fastenerGeometries } },
};
const directionalFacts = { format: 'monolith-directional-facts-v1', ratio: 1.05, minimumMm: 0.15, geometries: directional };
const deflections = {
  format: 'monolith-join-deflections-v1', dataset: DATASET, rev: 1,
  declarations: [
    { component: '*_seal_tape_*', deflects: 'spring', into: ['*_back_sheet', '*_wall_sheet_*', '*_lid_sheet', 'HFSB5-2020-*'], reason: 'The seal tape is a spring: modelled free, it is compressed by the sheet and the frame at its seat.' },
    { component: 'latch_pin_x60', deflects: 'flexure', into: ['*_back_sheet', '*_wall_sheet_*', '*_flap_sheet_*', '*_lid_sheet', '*_seal_tape_*', '[a]_gusset*', '[a]_knuckle_*', 'HFSB5-2020-*', { pattern: '*mm_flap_rail_a_x2', maxMm: 1.6 }, { pattern: '*mm_cross_rail_x8', maxMm: 1.9 }], reason: 'The latch pin is a snap latch that deflects into the printed seats it is pushed into.' },
  ],
};
/** Where each occurrence's exact CAD would be: one STEP export per tree under the CAD source root, never shipped. */
const identity = { sources: SAMPLES.map(s => ({ station: DATASET, row: s.tree, version: 1 })), occurrences: Object.fromEntries(parts.map(p => [p.occId, { station: DATASET, row: p.rel[0]?.replace(/:\d+$/, ''), version: 1, stepPath: p.rel.join('/') }])) };

/**
 * The printed gusset's mesh: its box and the walls of three bores, the insert pocket (4.7 mm, along z from the outer
 * face) and the two long screws' holes (3.4 mm, along x at y = -8 and 8). Each wall is two face groups, half its circle
 * each, as a CAD export splits a wall: the faces read joins them into one hole.
 */
const BORES: { from: Vec; axis: 0 | 1 | 2; length: number; radius: number }[] = [
  { from: [0, 0, 0], axis: 2, length: 5, radius: 2.35 },
  { from: [-15, -8, 3.5], axis: 0, length: 30, radius: 1.7 },
  { from: [-15, 8, 3.5], axis: 0, length: 30, radius: 1.7 },
];
const faceGroups: Record<string, { geometry: string; mesh: number; ranges: [number, number][] }> = {};
function boredGusset(): Mesh {
  const mesh = box(GUSSET.size), segments = 16;
  for (const [n, bore] of BORES.entries()) {
    const [u, v] = [0, 1, 2].filter(i => i !== bore.axis) as [number, number];
    const ring = (t: number): number[] => Array.from({ length: segments }, (_, k) => {
      const a = 2 * Math.PI * k / segments, p: Vec = [...bore.from];
      p[bore.axis] += t; p[u] += bore.radius * Math.cos(a); p[v] += bore.radius * Math.sin(a);
      mesh.vertices.push(p.map(round));
      return mesh.vertices.length - 1;
    });
    const near = ring(0), far = ring(bore.length);
    for (const half of [0, 1]) {
      const first = mesh.faces.length;
      for (let k = half * segments / 2; k < (half + 1) * segments / 2; k++) {
        const k1 = (k + 1) % segments;
        // Wound so each normal faces the axis: the wall of a bore.
        mesh.faces.push([near[k]!, far[k]!, near[k1]!], [far[k]!, far[k1]!, near[k1]!]);
      }
      faceGroups['fg_' + hash(`corner bore ${n} half ${half}`, 8)] = { geometry: geomId(GUSSET.name), mesh: 0, ranges: [[first, mesh.faces.length - first]] };
    }
  }
  return mesh;
}
const meshes: [string, Mesh][] = [...components.values()].sort((a, b) => a.name < b.name ? -1 : 1).map(c => [meshName(c.name), c === GUSSET ? boredGusset() : box(c.size)]);
const glb = writeGlb(meshes);
const bbox = {
  format: 'monolith-studio-bbox-index-v2', source: rel(path.join(PROJECT_DIR, 'shared.glb')), sourceSha256: crypto.createHash('sha256').update(glb).digest('hex'),
  keying: 'manifest geomId/obj -> normalized GLB geometry nodes', geometryCount: components.size, sanityChecks: [],
  geometries: Object.fromEntries([...components.values()].map(c => [geomId(c.name), { objects: [objects[c.name]], nodes: [meshName(c.name)], bounds: [c.size.map(v => -v / 2), c.size.map(v => v / 2)], extentsMm: c.size, vertices: 8, triangles: 12 }])),
};
const appearances = { schema: 1, source: { kind: 'fixture', document: 'Synthetic enclosure' }, materials: { 'Fixture grey': { appearanceIds: [], hasTexture: false, properties: [] } }, aliases: {}, map: Object.fromEntries([...components.keys()].sort().map(name => [name, 'Fixture grey'])) };
// A generated frame project beside it: a frame context (core/frame-context.ts) resolves its frame through the tree of
// the registered dataset its generator draws, the frame questions and a host gantry's (core/frame-tree.support.ts).
const FRAME_DATASET = 'frame-tree';
const FRAME_DIR = path.join(HERE, 'projects', FRAME_DATASET);
const registry = { schemaVersion: 3, datasets: { [FRAME_DATASET]: {
  project: FRAME_DATASET, projectLabel: 'Frame tree fixture', label: 'Frame tree fixture', generated: 'frame',
  manifest: rel(path.join(FRAME_DIR, 'manifest.json')), base: rel(FRAME_DIR) + '/', seq: FRAME_DATASET, instanced: true,
  lib: rel(path.join(FRAME_DIR, 'shared.glb')), matrix: rel(path.join(FRAME_DIR, 'decision_matrix.json')),
  appearances: rel(path.join(FRAME_DIR, 'appearances.json')), derivedDir: rel(path.join(FRAME_DIR, 'derived')) + '/',
  derived: { bom: false, provenance: false },
}, [DATASET]: {
  project: DATASET, projectLabel: 'Enclosure fixture', label: 'Enclosure fixture',
  manifest: rel(path.join(PROJECT_DIR, 'manifest.json')), base: rel(PROJECT_DIR) + '/', seq: DATASET, instanced: true,
  lib: rel(path.join(PROJECT_DIR, 'shared.glb')), matrix: rel(path.join(PROJECT_DIR, 'decision_matrix.json')),
  appearances: rel(path.join(PROJECT_DIR, 'appearances.json')), derivedDir: rel(path.join(PROJECT_DIR, 'derived')) + '/',
  derived: { bom: false, provenance: false },
} } };

/** Compact unless `indent` is given: the large documents are one line, the hand-read ones indented. */
const write = (file: string, data: unknown, indent?: number): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.isBuffer(data) ? data : JSON.stringify(data, null, indent) + '\n');
};
write(path.join(HERE, 'datasets.json'), registry, 1);
write(path.join(PROJECT_DIR, 'manifest.json'), manifest);
write(path.join(PROJECT_DIR, 'decision_matrix.json'), decisionMatrix);
write(path.join(PROJECT_DIR, 'appearances.json'), appearances, 1);
write(path.join(PROJECT_DIR, 'size_recipe.json'), recipe);
write(path.join(PROJECT_DIR, 'fusion_identity.json'), identity);
write(path.join(PROJECT_DIR, 'shared.glb'), glb);
write(path.join(PROJECT_DIR, 'face_groups.json'), { format: 'monolith-face-groups-v1', groups: faceGroups });
write(path.join(PROJECT_DIR, 'derived', 'bbox_index.json'), bbox);
write(path.join(JOINS_DIR, 'facts.json'), facts);
write(path.join(JOINS_DIR, 'configuration.json'), configuration, 1);
write(path.join(JOINS_DIR, 'directional.json'), directionalFacts, 1);
write(path.join(JOINS_DIR, 'deflections.json'), deflections, 1);
// Preserve the committed frame-tree fixture decision matrix when regenerating the enclosure fixture.
const frameMatrixFile = path.join(FRAME_DIR, 'decision_matrix.json');
if (!fs.existsSync(frameMatrixFile)) write(frameMatrixFile, { version: 1, axes: [], sections: [], rows: [] });
write(path.join(FRAME_DIR, 'manifest.json'), { [`${FRAME_DATASET}:1`]: { doc: FRAME_DATASET, variant: FRAME_DATASET, objects: {}, parts: [] } });
write(path.join(FRAME_DIR, 'appearances.json'), { ...appearances, map: {} });
write(path.join(FRAME_DIR, 'shared.glb'), writeGlb([]));
console.log(`${DATASET}: ${parts.length} parts in ${SAMPLES.length} trees, ${components.size} geometries, ${connections.length} connections`);
