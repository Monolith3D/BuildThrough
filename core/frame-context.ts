import { buildConfigState, resolveBuildConfig } from './build-lanes.js';
import type { BuildConfig, BuildMatrix } from './build-lanes.js';
import { isRecord } from './doc-check.js';
import { frameInputFromConfig } from './frame-config.js';
import { CORNER_BRACKET_CHOICES, DOOR_STYLES, FRAME_FAMILIES, FRAME_TIERS, GASKET_THICKNESSES, PANEL_COVERAGES, PANEL_THICKNESSES, SCREW_SPACINGS, round4 } from './frame-model.js';
import type { FrameInput, PanelRole } from './frame-model.js';
import { printerFrameModel, printerGantrySelection, printerRearShiftMm, shiftPrinterRear } from './printer-config.js';
import { framePlacements, unionBoxes } from './frame-placement.js';
import type { FramePlacement, PlacementBox, PlacementPanelRef, PlacementRailRef } from './frame-placement.js';
import { loopArea, panelWindowOutline } from './frame-geometry.js';
import type { PlateWindow } from './frame-geometry.js';

export const FRAME_CONTEXT_KIND = 'frame-context';
export const FRAME_CONTEXT_GENERATOR = 'frame';
export const FRAME_CONTEXT_SUBJECT_COLOR = '#ff2d20';
export const FRAME_HOST_AXES: Readonly<Record<string, string>> = Object.freeze({ family: 'type' });
export type FrameContextAnchor = 'front-left' | 'front-right' | 'rear-left' | 'rear-right' | 'front' | 'rear' | 'left' | 'right';
export const FRAME_CONTEXT_ANCHORS: readonly FrameContextAnchor[] = ['front-left', 'front-right', 'rear-left', 'rear-right', 'front', 'rear', 'left', 'right'];
export const FRAME_CONTEXT_STANDOFF_ROLES: readonly PanelRole[] = ['side-left', 'side-right', 'back', 'top'];
export const FRAME_CONTEXT_STANDOFF_MAX_MM = 50;
const HOLE_CLEARANCE_MM = 0.5;
const MIN_PIECE_MM = 0.5;

type Vec3 = [number, number, number];
export interface FrameContextRegion { at: FrameContextAnchor; from: Vec3; to: Vec3 }
export type FrameContextInput = Omit<FrameInput, 'build_x' | 'build_y' | 'finish'> & { rearShiftMm: number };
export interface FrameContextSpec {
  region: FrameContextRegion;
  standoff?: Partial<Record<PanelRole, number>>;
  subjects?: string[];
  inputs: { when: Record<string, string[]>; input: FrameContextInput }[];
}
export interface FrameContextPart {
  key: string;
  kind: FramePlacement['kind'];
  role: FramePlacement['role'];
  pos: FramePlacement['pos'];
  profile: FramePlacement['profile'];
  panel: PlacementPanelRef | null;
  rail: PlacementRailRef | null;
  window: PlateWindow | null;
  lengthMm: number;
  matrix: number[];
  bbox: PlacementBox;
  subject: boolean;
}

const finite3 = (value: unknown): value is Vec3 => Array.isArray(value) && value.length === 3 && value.every(v => typeof v === 'number' && Number.isFinite(v));

export function frameContextRegionProblems(value: unknown): string[] {
  if (!isRecord(value)) return ['region is {at, from: [x, y, z], to: [x, y, z]}: a corner or edge of the frame and the box around it, mm'];
  const out: string[] = [];
  const extra = Object.keys(value).filter(k => !['at', 'from', 'to'].includes(k));
  if (extra.length) out.push(`region has unknown fields: ${extra.join(', ')}`);
  if (!FRAME_CONTEXT_ANCHORS.includes(value['at'] as FrameContextAnchor)) out.push(`region.at is a corner or edge of the frame: ${FRAME_CONTEXT_ANCHORS.join(', ')}`);
  const from = value['from'], to = value['to'];
  if (!finite3(from) || !finite3(to)) out.push('region.from and region.to are [x, y, z] in mm from the anchor, +x and +y outward there, +z up');
  else if (!from.every((v, i) => v < (to[i] as number))) out.push('region.from must be below region.to on every axis');
  return out;
}

export function frameContextStandoffProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (!isRecord(value) || !Object.keys(value).length) return [`standoff is {panel role: mm}, the roles ${FRAME_CONTEXT_STANDOFF_ROLES.join(', ')}`];
  return Object.entries(value).flatMap(([role, mm]) => {
    if (!FRAME_CONTEXT_STANDOFF_ROLES.includes(role as PanelRole)) return [`standoff.${role}: a scene stands off a panel (${FRAME_CONTEXT_STANDOFF_ROLES.join(', ')})`];
    if (typeof mm !== 'number' || !Number.isFinite(mm) || !(mm > 0) || mm > FRAME_CONTEXT_STANDOFF_MAX_MM) return [`standoff.${role} is a positive number of mm, at most ${FRAME_CONTEXT_STANDOFF_MAX_MM}`];
    return [];
  });
}

const INPUT_FIELDS = ['tier', 'family', 'door', 'brackets', 'panelThickness', 'gasket', 'spacing', 'coverage', 'build_z', 'top_hat_extra', 'rearShiftMm'];
const OPTIONAL_INPUT_FIELDS = ['topPanel'];
const INPUT_VALUES: Readonly<Record<string, readonly unknown[]>> = {
  tier: FRAME_TIERS, family: FRAME_FAMILIES, door: DOOR_STYLES, brackets: CORNER_BRACKET_CHOICES,
  panelThickness: PANEL_THICKNESSES, gasket: GASKET_THICKNESSES, spacing: SCREW_SPACINGS, coverage: PANEL_COVERAGES
};
const TRIAL_SIZES: readonly (readonly [number, number])[] = [[250, 250], [150, 150], [600, 600], [150, 600], [600, 150]];

function frameContextInputProblems(input: Readonly<Record<string, unknown>>, standoff: unknown): string[] {
  const out: string[] = [];
  for (const [field, values] of Object.entries(INPUT_VALUES)) if (!values.includes(input[field])) out.push(`${field} ${JSON.stringify(input[field])} is not one of the frame's ${values.map(v => JSON.stringify(v)).join(', ')}`);
  const finite = (field: string) => typeof input[field] === 'number' && Number.isFinite(input[field]);
  if (!finite('build_z') || !((input['build_z'] as number) > 0)) out.push(`build_z ${JSON.stringify(input['build_z'])} must be a positive number of mm`);
  if (!finite('top_hat_extra') || (input['top_hat_extra'] as number) < 0) out.push(`top_hat_extra ${JSON.stringify(input['top_hat_extra'])} must be a non-negative number of mm`);
  if (!finite('rearShiftMm')) out.push(`rearShiftMm ${JSON.stringify(input['rearShiftMm'])} must be a finite number of mm`);
  if (input['topPanel'] !== undefined && typeof input['topPanel'] !== 'boolean') out.push(`topPanel ${JSON.stringify(input['topPanel'])} must be true or false`);
  if (out.length) return out;
  const { rearShiftMm, ...frame } = input as unknown as FrameContextInput;
  const placementOptions = isRecord(standoff) ? { standoff: standoff as Partial<Record<PanelRole, number>> } : {};
  for (const [x, y] of TRIAL_SIZES) {
    try {
      shiftPrinterRear(framePlacements(printerFrameModel({ ...frame, build_x: x, build_y: y }), placementOptions), rearShiftMm);
    }
    catch (error) {
      out.push(`the frame law refuses it at ${x} x ${y} mm: ${error instanceof Error ? error.message : String(error)}`);
      break;
    }
  }
  return out;
}
export function frameContextSpecProblems(value: unknown): string[] {
  if (!isRecord(value)) return ['context must be an object {region, standoff?, subjects?, inputs}'];
  const out: string[] = [];
  const extra = Object.keys(value).filter(k => !['region', 'standoff', 'subjects', 'inputs'].includes(k));
  if (extra.length) out.push(`context has unknown fields: ${extra.join(', ')}`);
  out.push(...frameContextRegionProblems(value['region']).map(p => 'context.' + p));
  out.push(...frameContextStandoffProblems(value['standoff']).map(p => 'context.' + p));
  const subjects = value['subjects'];
  if (subjects !== undefined && (!Array.isArray(subjects) || !subjects.length || subjects.some(s => typeof s !== 'string' || !s))) out.push('context.subjects is a non-empty list of frame roles');
  const inputs = value['inputs'];
  if (!Array.isArray(inputs) || !inputs.length) out.push('context.inputs is a non-empty list of {when, input}');
  else inputs.forEach((item, i) => {
    if (!isRecord(item) || !isRecord(item['when']) || !isRecord(item['input'])) {
      out.push(`context.inputs[${i}] is {when: {axis: [codes]}, input}`);
      return;
    }
    if (Object.values(item['when']).some(v => !Array.isArray(v) || !v.length || v.some(c => typeof c !== 'string'))) out.push(`context.inputs[${i}].when is {axis: [codes]}`);
    const input = item['input'];
    const missing = INPUT_FIELDS.filter(k => input[k] === undefined);
    const unknown = Object.keys(input).filter(k => !INPUT_FIELDS.includes(k) && !OPTIONAL_INPUT_FIELDS.includes(k));
    if (missing.length || unknown.length) {
      out.push(`context.inputs[${i}].input names the frame's ${INPUT_FIELDS.join(', ')}`);
      return;
    }
    if (frameContextStandoffProblems(value['standoff']).length) return;
    out.push(...frameContextInputProblems(input, value['standoff']).map(p => `context.inputs[${i}].input: ${p}`));
  });
  return out;
}

export function frameContextConfig(matrix: BuildMatrix, host: Readonly<Record<string, unknown>>, choices: Readonly<Record<string, string>> = {}, compare: Readonly<Record<string, string>> = {}): { config: BuildConfig | null; problems: string[] } {
  const axes = matrix.axes || [];
  const problems: string[] = [];
  const config: BuildConfig = {}, fixed: BuildConfig = {};
  const shared = new Set(axes.map(axis => FRAME_HOST_AXES[axis.id] ?? axis.id).filter(id => host[id] !== undefined && host[id] !== null && String(host[id]) !== ''));
  for (const id of Object.keys(compare)) if (!shared.has(id)) problems.push(`compare.${id}: a comparison answers a question the host build shares with the frame (${[...shared].join(', ')})`);
  for (const axis of axes) {
    const hostAxis = FRAME_HOST_AXES[axis.id] ?? axis.id, answer = compare[hostAxis] ?? host[hostAxis];
    if (answer !== undefined && answer !== null && String(answer) !== '') {
      if (!(axis.values || []).some(v => v.code === String(answer))) problems.push(`the host's ${hostAxis} ${String(answer)} is not a value of the frame's ${axis.id}`);
      config[axis.id] = fixed[axis.id] = String(answer);
      continue;
    }
    const fallback = (axis.values || []).find(v => v.default) ?? (axis.values || [])[0];
    if (fallback) config[axis.id] = fallback.code;
  }
  for (const [id, code] of Object.entries(choices)) {
    const axis = axes.find(a => a.id === id);
    if (!axis) {
      problems.push(`${id} is not a question of the frame tree (${axes.map(a => a.id).filter(a => !(a in fixed)).join(', ')})`);
      continue;
    }
    if (id in fixed) {
      problems.push(`${id} is the host build's own answer (${fixed[id]}), a scene cannot choose it`);
      continue;
    }
    if (!(axis.values || []).some(v => v.code === code)) {
      problems.push(`${code} is not a value of the frame's ${id} (${(axis.values || []).map(v => v.code).join(', ')})`);
      continue;
    }
    config[id] = fixed[id] = code;
  }
  if (problems.length) return { config: null, problems };
  const resolved = resolveBuildConfig(matrix, config);
  const state = buildConfigState(matrix, resolved);
  const inactive = state.inactiveAxes;
  const moved = Object.entries(fixed).filter(([id, code]) => !inactive.has(id) && resolved[id] !== code);
  if (!state.valid || moved.length) {
    const said = Object.entries(fixed).map(([id, code]) => `${id} ${code}`).join(', ');
    return { config: null, problems: [`the frame tree does not offer ${said}${moved.length ? ` (it would change ${moved.map(([id]) => id).join(', ')})` : ''}`] };
  }
  const chosenMoot = Object.keys(choices).filter(id => inactive.has(id));
  if (chosenMoot.length) return { config: null, problems: [`${chosenMoot.join(', ')} ${chosenMoot.length > 1 ? 'are' : 'is'} not a question with the other answers, so a scene cannot choose ${chosenMoot.length > 1 ? 'them' : 'it'}`] };
  return { config: resolved, problems: [] };
}

export function frameContextInput(matrix: BuildMatrix, config: BuildConfig): FrameContextInput {
  const { build_x: _x, build_y: _y, finish: _finish, ...input } = frameInputFromConfig(matrix, config, {});
  return { ...input, rearShiftMm: printerRearShiftMm(printerGantrySelection(config, matrix)) };
}

export function frameContextInputFor(spec: Pick<FrameContextSpec, 'inputs'>, host: Readonly<Record<string, unknown>>): FrameContextInput | null {
  const found = spec.inputs.find(item => Object.entries(item.when).every(([axis, codes]) => codes.includes(String(host[axis] ?? ''))));
  return found ? found.input : null;
}

function anchorOf(at: FrameContextAnchor, hx: number, hy: number): { point: Vec3; sx: number; sy: number } {
  const sx = at.endsWith('left') ? -1 : 1, sy = at.startsWith('front') ? -1 : 1;
  if (at === 'front' || at === 'rear') return { point: [0, sy * hy, 0], sx: 1, sy };
  if (at === 'left' || at === 'right') return { point: [sx * hx, 0, 0], sx, sy: 1 };
  return { point: [sx * hx, sy * hy, 0], sx, sy };
}

export function frameContextRegionBox(region: FrameContextRegion, params: { h_len_x: number; h_len_y: number }): PlacementBox {
  const { point, sx, sy } = anchorOf(region.at, params.h_len_x / 2, params.h_len_y / 2);
  const signs: Vec3 = [sx, sy, 1];
  const a = region.from.map((v, i) => (point[i] as number) + v * (signs[i] as number));
  const b = region.to.map((v, i) => (point[i] as number) + v * (signs[i] as number));
  return { min: a.map((v, i) => round4(Math.min(v, b[i] as number))) as Vec3, max: a.map((v, i) => round4(Math.max(v, b[i] as number))) as Vec3 };
}

const overlap = (a: PlacementBox, b: PlacementBox, i: number) => Math.min(a.max[i] as number, b.max[i] as number) - Math.max(a.min[i] as number, b.min[i] as number);
function axisOf(matrix: readonly number[], column: number): { index: number; sign: number } {
  const c = [matrix[column * 4] as number, matrix[column * 4 + 1] as number, matrix[column * 4 + 2] as number];
  const index = c.reduce((best, v, i) => Math.abs(v) > Math.abs(c[best] as number) ? i : best, 0);
  return { index, sign: Math.sign(c[index] as number) || 1 };
}

function sweptPiece(item: FramePlacement, box: PlacementBox): Omit<FrameContextPart, 'key' | 'subject'> | null {
  const w = axisOf(item.matrix, 2);
  const origin = [item.matrix[12], item.matrix[13], item.matrix[14]] as Vec3;
  const local = (x: number) => (x - (origin[w.index] as number)) * w.sign;
  let t0 = Math.max(0, Math.min(local(box.min[w.index] as number), local(box.max[w.index] as number)));
  let t1 = Math.min(item.lengthMm, Math.max(local(box.min[w.index] as number), local(box.max[w.index] as number)));
  const rail = item.rail;
  if (rail) {
    const reach = rail.counterboreDiaMm / 2 + HOLE_CLEARANCE_MM;
    for (const z of rail.holes) {
      if (z - reach < t0 && t0 < z + reach) t0 = z - reach;
      if (z - reach < t1 && t1 < z + reach) t1 = z + reach;
    }
    t0 = Math.max(0, t0);
    t1 = Math.min(item.lengthMm, t1);
  }
  if (!(t1 - t0 >= MIN_PIECE_MM)) return null;
  const whole = t0 <= 1e-9 && t1 >= item.lengthMm - 1e-9;
  const matrix = [...item.matrix];
  for (let i = 0; i < 3; i++) matrix[12 + i] = round4((origin[i] as number) + (i === w.index ? w.sign * t0 : 0));
  const bbox: PlacementBox = { min: [...item.bbox.min], max: [...item.bbox.max] };
  const ends = [(origin[w.index] as number) + w.sign * t0, (origin[w.index] as number) + w.sign * t1];
  bbox.min[w.index] = round4(Math.min(...ends));
  bbox.max[w.index] = round4(Math.max(...ends));
  const lengthMm = round4(t1 - t0);
  const cutRail: PlacementRailRef | null = rail ? (whole ? rail : { ...rail, key: `${rail.key}|${round4(t0)}-${round4(t1)}`, holes: rail.holes.filter(z => z >= t0 && z <= t1).map(z => round4(z - t0)) }) : null;
  return { kind: item.kind, role: item.role, pos: item.pos, profile: item.profile, panel: null, rail: cutRail, window: null, lengthMm, matrix, bbox };
}

function platePiece(item: FramePlacement, box: PlacementBox): Omit<FrameContextPart, 'key' | 'subject'> | null {
  const panel = item.panel;
  if (!panel) return null;
  const u = axisOf(item.matrix, 0), v = axisOf(item.matrix, 1);
  const centre = [item.matrix[12], item.matrix[13], item.matrix[14]] as Vec3;
  const range = (axis: { index: number; sign: number }, half: number): [number, number] => {
    const a = ((box.min[axis.index] as number) - (centre[axis.index] as number)) * axis.sign;
    const b = ((box.max[axis.index] as number) - (centre[axis.index] as number)) * axis.sign;
    return [Math.max(-half, Math.min(a, b)), Math.min(half, Math.max(a, b))];
  };
  const halfW = panel.widthMm / 2, halfH = panel.heightMm / 2;
  const ur = range(u, halfW), vr = range(v, halfH);
  if (!(ur[1] - ur[0] >= MIN_PIECE_MM && vr[1] - vr[0] >= MIN_PIECE_MM)) return null;
  // Pushing a cut past a hole can intersect another hole, so iterate until clear.
  const reach = panel.holeDiaMm / 2 + HOLE_CLEARANCE_MM;
  for (let changed = true, guard = 0; changed && guard < 64; guard++) {
    changed = false;
    for (const hole of panel.holes) {
      const inV = hole.v + reach > vr[0] && hole.v - reach < vr[1], inU = hole.u + reach > ur[0] && hole.u - reach < ur[1];
      if (inV && hole.u - reach < ur[0] && ur[0] < hole.u + reach) {
        ur[0] = hole.u - reach;
        changed = true;
      }
      if (inV && hole.u - reach < ur[1] && ur[1] < hole.u + reach) {
        ur[1] = hole.u + reach;
        changed = true;
      }
      if (inU && hole.v - reach < vr[0] && vr[0] < hole.v + reach) {
        vr[0] = hole.v - reach;
        changed = true;
      }
      if (inU && hole.v - reach < vr[1] && vr[1] < hole.v + reach) {
        vr[1] = hole.v + reach;
        changed = true;
      }
    }
  }
  ur[0] = round4(Math.max(-halfW, ur[0]));
  ur[1] = round4(Math.min(halfW, ur[1]));
  vr[0] = round4(Math.max(-halfH, vr[0]));
  vr[1] = round4(Math.min(halfH, vr[1]));
  const whole = ur[0] <= -halfW + 1e-9 && ur[1] >= halfW - 1e-9 && vr[0] <= -halfH + 1e-9 && vr[1] >= halfH - 1e-9;
  const ku: [number, number] = [ur[0], ur[1]], kv: [number, number] = [vr[0], vr[1]];
  if (!whole) {
    const kept = panelWindowOutline(panel, { u: [ur[0], ur[1]], v: [vr[0], vr[1]] });
    if (!kept.length || loopArea(kept) < MIN_PIECE_MM * MIN_PIECE_MM) return null;
    ku[0] = round4(Math.min(...kept.map(p => p.u)));
    ku[1] = round4(Math.max(...kept.map(p => p.u)));
    kv[0] = round4(Math.min(...kept.map(p => p.v)));
    kv[1] = round4(Math.max(...kept.map(p => p.v)));
  }
  const bbox: PlacementBox = { min: [...item.bbox.min], max: [...item.bbox.max] };
  for (const [axis, [a, b]] of [[u, ku], [v, kv]] as const) {
    const ends = [(centre[axis.index] as number) + axis.sign * a, (centre[axis.index] as number) + axis.sign * b];
    bbox.min[axis.index] = round4(Math.min(...ends));
    bbox.max[axis.index] = round4(Math.max(...ends));
  }
  return { kind: item.kind, role: item.role, pos: item.pos, profile: null, panel, rail: null, window: whole ? null : { u: [ur[0], ur[1]], v: [vr[0], vr[1]] }, lengthMm: item.lengthMm, matrix: [...item.matrix], bbox };
}

export function frameContextParts(input: FrameInput & { rearShiftMm: number }, spec: Pick<FrameContextSpec, 'region' | 'standoff' | 'subjects'>): { parts: FrameContextPart[]; unsupported: string[]; region: PlacementBox } {
  const { rearShiftMm, ...frame } = input;
  const model = printerFrameModel(frame);
  const region = frameContextRegionBox(spec.region, model.params);
  const placements = framePlacements(model, spec.standoff ? { standoff: spec.standoff } : {});
  shiftPrinterRear(placements, rearShiftMm);
  const subjects = new Set(spec.subjects ?? []);
  const parts: FrameContextPart[] = [], unsupported: string[] = [];
  for (const item of placements) {
    if (![0, 1, 2].every(i => overlap(item.bbox, region, i) > 0)) continue;
    if (item.kind === 'gasket' || item.kind === 'gasket-strip') {
      unsupported.push(`${item.kind} ${item.role}`);
      continue;
    }
    const piece = item.panel ? platePiece(item, region) : sweptPiece(item, region);
    if (piece) parts.push({ key: `${item.kind}|${item.role}|${item.pos}`, ...piece, subject: subjects.has(item.role) });
  }
  return { parts, unsupported, region };
}

export function frameContextProfiles(parts: readonly FrameContextPart[]): string[] {
  return [...new Set(parts.flatMap((p): string[] => p.profile ? [p.profile] : p.rail ? [p.rail.profile] : []))].sort();
}

export function frameContextBox(parts: readonly FrameContextPart[]): PlacementBox | null {
  return unionBoxes(parts.map(p => p.bbox));
}
