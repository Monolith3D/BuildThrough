import { at } from './checked.js';
import { round4 } from './frame-model.js';
import type { ExtrusionProfile, FrameDoor, FrameGasket, FrameGasketStrip, FrameModel, FramePanel, FrameRail, MemberRole, PanelHole, PanelRole, RailProfile, RailRole } from './frame-model.js';

export type PlacementKind = 'member' | 'panel' | 'door-member' | 'door-panel' | 'gasket' | 'gasket-strip' | 'rail';
export type PlacementRole = MemberRole | PanelRole | RailRole | 'door-panel';
type FramePos = 'front-left' | 'front-right' | 'rear-left' | 'rear-right' | 'front' | 'rear' | 'left' | 'right' | 'top' | 'bottom' | 'centre';
export type Vec3 = readonly [number, number, number];
export interface PlacementBox { min: [number, number, number]; max: [number, number, number] }
export interface PlacementPanelRef {
  key: string;
  widthMm: number;
  heightMm: number;
  thicknessMm: number;
  cornerRadiusMm: number;
  holeDiaMm: number;
  holes: readonly PanelHole[];
  marginUMm?: number;
  marginVMm?: number;
  ringWidthMm?: number;
  ringWidthVMm?: number
}
export interface PlacementRailRef {
  key: string;
  profile: RailProfile;
  widthMm: number;
  heightMm: number;
  holes: readonly number[];
  throughDiaMm: number;
  counterboreDiaMm: number;
  counterboreDepthMm: number;
  leadInChamferMm: number
}
export interface FramePlacement {
  kind: PlacementKind;
  role: PlacementRole;
  pos: FramePos;
  profile: ExtrusionProfile | null;
  panel: PlacementPanelRef | null;
  rail: PlacementRailRef | null;
  lengthMm: number;
  matrix: number[];
  bbox: PlacementBox
}

export const PROFILE_SECTION_MM: Record<ExtrusionProfile, readonly [number, number]> = { '1515': [15, 15], '2020': [20, 20], '2040': [40, 20], '4040': [40, 40], '4040-rounded': [40, 40] };
const SLOT_CENTRE_FROM_FACE_MM = 10, Z_RAIL_LOWER_CLEARANCE_MM = 5;

const X: Vec3 = [1, 0, 0];
const Y: Vec3 = [0, 1, 0];
const Z: Vec3 = [0, 0, 1];
const LR = [[-1, 'left'], [1, 'right']] as const, FR = [[-1, 'front'], [1, 'rear']] as const;
const facing = (axis: Vec3, sign: number): Vec3 => sign < 0 ? [-axis[0], -axis[1], -axis[2]] : axis;
export const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const along = (from: Vec3, axis: Vec3, distance: number): Vec3 => [from[0] + axis[0] * distance, from[1] + axis[1] * distance, from[2] + axis[2] * distance];

export const rigidMatrix = (u: Vec3, v: Vec3, w: Vec3, origin: Vec3): number[] => [u[0], u[1], u[2], 0, v[0], v[1], v[2], 0, w[0], w[1], w[2], 0, round4(origin[0]), round4(origin[1]), round4(origin[2]), 1];

function boxOf(centre: Vec3, spans: readonly (readonly [Vec3, number])[]): PlacementBox {
  const half: [number, number, number] = [0, 0, 0];
  for (const [axis, size] of spans) for (let i = 0; i < 3; i++) half[i] = at(half, i) + Math.abs(at(axis, i)) * size / 2;
  return { min: [round4(centre[0] - half[0]), round4(centre[1] - half[1]), round4(centre[2] - half[2])], max: [round4(centre[0] + half[0]), round4(centre[1] + half[1]), round4(centre[2] + half[2])] };
}

function swept(kind: PlacementKind, role: MemberRole | RailRole, pos: FramePos, profile: ExtrusionProfile | null, rail: PlacementRailRef | null, widthMm: number, heightMm: number, lengthMm: number, centre: Vec3, u: Vec3, v: Vec3): FramePlacement {
  const w = cross3(u, v);
  return { kind, role, pos, profile, panel: null, rail, lengthMm: round4(lengthMm), matrix: rigidMatrix(u, v, w, along(centre, w, -lengthMm / 2)), bbox: boxOf(centre, [[u, widthMm], [v, heightMm], [w, lengthMm]]) };
}

function bar(kind: PlacementKind, role: MemberRole, pos: FramePos, profile: ExtrusionProfile, lengthMm: number, centre: Vec3, u: Vec3, v: Vec3): FramePlacement {
  const section = PROFILE_SECTION_MM[profile];
  if (!section) throw new RangeError(`frame-placement: no cross-section on record for the ${String(profile)} profile`);
  return swept(kind, role, pos, profile, null, section[0], section[1], lengthMm, centre, u, v);
}

function plate(kind: PlacementKind, role: PlacementRole, pos: FramePos, panel: PlacementPanelRef, mountFaceCentre: Vec3, u: Vec3, v: Vec3): FramePlacement {
  const w = cross3(u, v);
  return { kind, role, pos, profile: null, panel, rail: null, lengthMm: panel.thicknessMm, matrix: rigidMatrix(u, v, w, mountFaceCentre), bbox: boxOf(along(mountFaceCentre, w, panel.thicknessMm / 2), [[u, panel.widthMm], [v, panel.heightMm], [w, panel.thicknessMm]]) };
}

const railRef = (i: FrameRail): PlacementRailRef => ({ key: `rail|${i.profile}|${i.lengthMm}`, profile: i.profile, widthMm: i.widthMm, heightMm: i.heightMm, holes: i.holes, throughDiaMm: i.throughDiaMm, counterboreDiaMm: i.counterboreDiaMm, counterboreDepthMm: i.counterboreDepthMm, leadInChamferMm: i.leadInChamferMm });
const panelRef = (i: FramePanel): PlacementPanelRef => ({ key: `plate|${i.widthMm}x${i.heightMm}x${i.thicknessMm}|r${i.cornerRadiusMm}|m${i.marginUMm}/${i.marginVMm}|${i.holes.length}`, widthMm: i.widthMm, heightMm: i.heightMm, thicknessMm: i.thicknessMm, cornerRadiusMm: i.cornerRadiusMm, holeDiaMm: i.holeDiaMm, holes: i.holes, marginUMm: i.marginUMm, marginVMm: i.marginVMm });
const gasketRef = (i: FrameGasket): PlacementPanelRef => ({ key: `gasket|${i.widthMm}x${i.heightMm}x${i.thicknessMm}|r${i.cornerRadiusMm}|w${i.ringWidthMm}/${i.ringWidthVMm}|${i.holes.length}`, widthMm: i.widthMm, heightMm: i.heightMm, thicknessMm: i.thicknessMm, cornerRadiusMm: i.cornerRadiusMm, holeDiaMm: i.holeDiaMm, holes: i.holes, ringWidthMm: i.ringWidthMm, ringWidthVMm: i.ringWidthVMm });
const gasketStripRef = (i: FrameGasketStrip): PlacementPanelRef => ({ key: `gasket-strip|${i.lengthMm}x${i.widthMm}x${i.thicknessMm}|${i.holes.length}`, widthMm: i.lengthMm, heightMm: i.widthMm, thicknessMm: i.thicknessMm, cornerRadiusMm: 0, holeDiaMm: i.holeDiaMm, holes: i.holes });

function panelMountFace(role: PanelRole, p: FrameModel['params']): { pos: FramePos; centre: Vec3; u: Vec3; v: Vec3 } {
  const hx = p.h_len_x / 2, hy = p.h_len_y / 2;
  if (role === 'side-left') return { pos: 'left', centre: [-(hx + p.pv), 0, p.vert_zc], u: facing(Y, -1), v: Z };
  if (role === 'side-right') return { pos: 'right', centre: [hx + p.pv, 0, p.vert_zc], u: Y, v: Z };
  if (role === 'back') return { pos: 'rear', centre: [0, hy + p.pv, p.vert_zc], u: facing(X, -1), v: Z };
  return { pos: 'top', centre: [0, 0, p.z_top_inner + p.band_h], u: X, v: Y };
}

function doorPlacements(door: FrameDoor, mount: Vec3, holeDiaMm: number): FramePlacement[] {
  const [vU, vV] = PROFILE_SECTION_MM[door.verticalProfile];
  const [hU, hV] = PROFILE_SECTION_MM[door.horizontalProfile];
  const pt = (x: number, y: number, z: number): Vec3 => [mount[0] + x, mount[1] + y, mount[2] + z];
  const frontY = door.style === 'overlap' ? -(door.standoffMm + vV) : 0;
  const stack = door.panelThicknessMm * (1 + (door.style === 'overlap' ? 1 : door.foamStripCount));
  return [
    ...LR.map(([sx, pos]) => bar('door-member', 'door-vertical', pos, door.verticalProfile, door.verticalLengthMm, pt(sx * (door.outerWidthMm / 2 - vU / 2), frontY + vV / 2, 0), X, Y)),
    ...([[-1, 'bottom'], [1, 'top']] as const).map(([sz, pos]) => bar('door-member', 'door-horizontal', pos, door.horizontalProfile, door.horizontalLengthMm, pt(0, frontY + hV / 2, sz * (door.outerHeightMm / 2 - hU / 2)), Z, Y)),
    plate('door-panel', 'door-panel', 'centre', { key: `door-panel|${door.panelWidthMm}x${door.panelHeightMm}x${door.panelThicknessMm}`, widthMm: door.panelWidthMm, heightMm: door.panelHeightMm, thicknessMm: door.panelThicknessMm, cornerRadiusMm: 0, holeDiaMm, holes: [] }, pt(0, frontY + (vV - stack) / 2, 0), facing(X, -1), Z)
  ];
}

export function framePlacements(model: FrameModel, options: { standoff?: Readonly<Partial<Record<PanelRole, number>>> } = {}): FramePlacement[] {
  const params = model.params;
  const hx = params.h_len_x / 2;
  const hy = params.h_len_y / 2;
  const out: FramePlacement[] = [];
  const member = (role: MemberRole) => model.members.find(item => item.role === role);

  const vertical = member('vertical');
  if (vertical) {
    const [wu, wv] = PROFILE_SECTION_MM[vertical.profile];
    for (const [sx, side] of LR) for (const [sy, face] of FR) {
      out.push(bar('member', 'vertical', `${face}-${side}` as FramePos, vertical.profile, vertical.lengthMm, [sx * (hx + wu / 2), sy * (hy + wv / 2), params.vert_zc], facing(X, -sx), facing(Y, -sy)));
    }
  }
  for (const role of ['bottom-x', 'bottom-y', 'top-x', 'top-y'] as const) {
    const item = member(role);
    if (!item) continue;
    const [wu, wv] = PROFILE_SECTION_MM[item.profile];
    const zc = role.startsWith('bottom') ? params.z_bot_inner - wv / 2 : params.z_top_inner + wv / 2;
    if (role.endsWith('-x')) for (const [sy, pos] of FR) out.push(bar('member', role, pos, item.profile, item.lengthMm, [0, sy * (hy + wu / 2), zc], Y, Z));
    else for (const [sx, pos] of LR) out.push(bar('member', role, pos, item.profile, item.lengthMm, [sx * (hx + wu / 2), 0, zc], X, Z));
  }
  for (const role of ['gantry-y', 'flying-gantry-y'] as const) {
    const gantry = member(role);
    if (!gantry) continue;
    const [wu] = PROFILE_SECTION_MM[gantry.profile];
    for (const [sx, pos] of LR) out.push(bar('member', role, pos, gantry.profile, gantry.lengthMm, [sx * (hx + wu / 2), 0, 0], X, Z));
  }
  const rear = member('rear');
  if (rear) out.push(bar('member', 'rear', 'rear', rear.profile, rear.lengthMm, [0, hy + PROFILE_SECTION_MM[rear.profile][0] / 2, 0], Y, Z));
  const rearVertical = member('rear-middle-vertical');
  if (rearVertical) out.push(bar('member', 'rear-middle-vertical', 'rear', rearVertical.profile, rearVertical.lengthMm, [0, hy + PROFILE_SECTION_MM[rearVertical.profile][1] / 2, params.z_bot_inner + rearVertical.lengthMm / 2], X, Y));

  for (const item of model.rails || []) {
    const ref = railRef(item);
    if (item.role === 'y-rail') for (const [sx, pos] of LR) out.push(swept('rail', item.role, pos, null, ref, ref.widthMm, ref.heightMm, item.lengthMm, [sx * (hx - item.heightMm / 2), 0, 0], facing(Z, -sx), facing(X, -sx)));
    else if (item.role === 'z-rail') {
      const zc = params.z_bot_inner + Z_RAIL_LOWER_CLEARANCE_MM + item.lengthMm / 2;
      for (const [sx, side] of LR) for (const [sy, face] of FR) out.push(swept('rail', item.role, `${face}-${side}` as FramePos, null, ref, ref.widthMm, ref.heightMm, item.lengthMm, [sx * (hx + SLOT_CENTRE_FROM_FACE_MM), sy * (hy - item.heightMm / 2), zc], facing(X, -sy), facing(Y, -sy)));
    }
  }
  const bed = model.bedSupports;
  if (bed) for (const x of bed.xPositionsMm) out.push(bar('member', 'bed-support', x < 0 ? 'left' : 'right', bed.profile, bed.lengthMm, [x, 0, (bed.zBottomMm + bed.zTopMm) / 2], X, Z));

  const gaskets = new Map((model.gaskets || []).map(item => [item.role, item]));
  const strips = new Map((model.gasketStrips || []).map(item => [item.role, item]));
  const gap = params.gasket || 0;
  for (const item of model.panels) {
    if (item.count !== 1) throw new RangeError(`frame-placement: the ${item.role} panel carries ${item.count} instances and only one mounting plane`);
    const face = panelMountFace(item.role, params);
    const gasket = gaskets.get(item.role);
    const strip = strips.get(item.role);
    const standoff = options.standoff?.[item.role] ?? 0;
    if (!Number.isFinite(standoff) || standoff < 0) throw new RangeError(`frame-placement: the ${item.role} panel's standoff must be a finite, non-negative number of mm`);
    if (standoff && (gasket || strip)) throw new RangeError(`frame-placement: the ${item.role} panel has a gasket under it, so it cannot stand off its face`);
    if (gasket) out.push(plate('gasket', item.role, face.pos, gasketRef(gasket), face.centre, face.u, face.v));
    if (strip) out.push(plate('gasket-strip', item.role, face.pos, gasketStripRef(strip), along(face.centre, face.v, strip.centreVMm), face.u, face.v));
    out.push(plate('panel', item.role, face.pos, panelRef(item), along(face.centre, cross3(face.u, face.v), gap + standoff), face.u, face.v));
  }
  if (model.door) out.push(...doorPlacements(model.door, [model.doorMount.x, model.doorMount.y, model.doorMount.z], model.panels.length ? at(model.panels, 0).holeDiaMm : 1));
  return out;
}

export function unionBoxes(boxes: readonly PlacementBox[]): PlacementBox | null {
  if (!boxes.length) return null;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const item of boxes) for (let i = 0; i < 3; i++) {
    min[i] = Math.min(at(min, i), at(item.min, i));
    max[i] = Math.max(at(max, i), at(item.max, i));
  }
  return { min, max };
}
export const placementsBox = (placements: readonly FramePlacement[]): PlacementBox | null => unionBoxes(placements.map(item => item.bbox));
