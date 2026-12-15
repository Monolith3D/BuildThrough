import { at } from './checked.js';
import { DEFAULT_PANEL_THICKNESS, FASTENER_NAMES, frameBottomAlongYBrackets, frontOpeningCornerBracket, panelHoleLines, round4 } from './frame-model.js';
import { cross3, framePlacements, rigidMatrix } from './frame-placement.js';
import type { CornerBracket, FrameModel, PanelHole, PanelRole, PanelScrew, RailRole } from './frame-model.js';
import type { FramePlacement, PlacementPanelRef, PlacementRailRef, Vec3 } from './frame-placement.js';

export type HardwarePart = 'M5x8 BHCS' | 'M5x10 BHCS' | 'M5x12 BHCS' | 'M5x16 BHCS' | 'T-nut M5' | 'M5 shim 1mm' | 'M3x8 SHCS' | 'T-nut M3' | 'corner-single' | 'corner-double' | 'corner-cube';
export const HARDWARE_PARTS: readonly HardwarePart[] = [
  'M5x8 BHCS', 'M5x10 BHCS', 'M5x12 BHCS', 'M5x16 BHCS', 'T-nut M5', 'M5 shim 1mm', 'M3x8 SHCS', 'T-nut M3', 'corner-single', 'corner-double', 'corner-cube'
];
export type HardwareContainer = CornerBracket | 'corner-cube';

export const RAIL_CONTAINER_ROLE: Readonly<Record<RailRole, string>> = { 'y-rail': 'rail-y', 'z-rail': 'rail-z', 'x-rail': 'rail-x' };

export interface HardwareInstance {
  part: HardwarePart;
  owner: string;
  matrix: number[];
}
export interface HardwareContainerPlacement {
  container: HardwareContainer | 'panel' | 'rail';
  role: string;
  pos: string;
  matrix: number[]
}

export const HARDWARE_PART_BOX_MM: Readonly<Record<HardwarePart, readonly [readonly [number, number, number], readonly [number, number, number]]>> = {
  'M5x8 BHCS': [[-4.75, -4.75, -5.375], [4.75, 4.75, 5.375]],
  'M5x10 BHCS': [[-4.75, -4.75, -5.375], [4.75, 4.75, 7.375]],
  'M5x12 BHCS': [[-4.75, -4.75, -7.375], [4.75, 4.75, 7.375]],
  'M5x16 BHCS': [[0, -4.75, -4.75], [18.75, 4.75, 4.75]],
  'T-nut M5': [[-3.848, -4.302, 247.8], [3.852, -0.002, 260.8]],
  'M5 shim 1mm': [[-5, -5, 0.1], [5, 5, 1.1]],
  'M3x8 SHCS': [[-2.75, -2.7436, -8], [2.75, 2.7436, 3]],
  'T-nut M3': [[1.4524, -6.3614, -12.5], [5.7523, 1.3275, 0]],
  'corner-single': [[0, 0, 0], [14, 35, 35]],
  'corner-double': [[0, 0, 0], [34, 35, 35]],
  'corner-cube': [[0, 0, 0], [20, 20, 20]]
};

export const HARDWARE_APPEARANCE: Readonly<Record<HardwarePart, string>> = {
  'M5x8 BHCS': 'Steel - Satin', 'M5x10 BHCS': 'Steel - Satin', 'M5x12 BHCS': 'Steel - Satin', 'T-nut M5': 'Steel - Satin',
  'M3x8 SHCS': 'Steel - Satin', 'T-nut M3': 'Steel - Satin',
  'M5x16 BHCS': 'Plate', 'M5 shim 1mm': 'Plate',
  'corner-single': 'Aluminum - Bead Blasted', 'corner-double': 'Aluminum - Bead Blasted', 'corner-cube': 'Aluminum - Bead Blasted'
};

const same = (a: Vec3, b: Vec3) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

function fromRows(rows: readonly number[]): number[] {
  if (rows.length !== 12) throw new RangeError('frame-hardware: a child matrix is three rows of four');
  return [at(rows, 0), at(rows, 4), at(rows, 8), 0, at(rows, 1), at(rows, 5), at(rows, 9), 0, at(rows, 2), at(rows, 6), at(rows, 10), 0, at(rows, 3), at(rows, 7), at(rows, 11), 1];
}
function multiply(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16);
  for (let column = 0; column < 4; column++) for (let row = 0; row < 4; row++) {
    let sum = 0;
    for (let k = 0; k < 4; k++) sum += at(a, k * 4 + row) * at(b, column * 4 + k);
    out[column * 4 + row] = round4(sum);
  }
  return out;
}
const translated = (matrix: readonly number[], x: number, y: number): number[] => {
  const out = matrix.slice();
  out[12] = round4(at(out, 12) + x);
  out[13] = round4(at(out, 13) + y);
  return out;
};

export function hardwareBodyCentre(part: HardwarePart, matrix: readonly number[]): [number, number, number] {
  const [min, max] = HARDWARE_PART_BOX_MM[part];
  const c: Vec3 = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  return [0, 1, 2].map(row => round4(at(matrix, row) * c[0] + at(matrix, 4 + row) * c[1] + at(matrix, 8 + row) * c[2] + at(matrix, 12 + row))) as [number, number, number];
}

interface ContainerChild { part: HardwarePart; matrix: number[] }

const bracketColumn = (x: number): ContainerChild[] => [
  { part: 'M5x10 BHCS', matrix: fromRows([1, 0, 0, x, 0, 0, 1, 0.375, 0, -1, 0, 25]) },
  { part: 'T-nut M5', matrix: fromRows([1, 0, 0, x - 0.0025, 0, 1, 0, -1.3983, 0, 0, 1, -227]) },
  { part: 'M5x10 BHCS', matrix: fromRows([1, 0, 0, x, 0, 1, 0, 25, 0, 0, 1, 0.375]) },
  { part: 'T-nut M5', matrix: fromRows([-1, 0, 0, x + 0.0025, 0, 0, 1, -227, 0, 1, 0, -1.3983]) }
];
const IDENTITY = fromRows([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);

export const HARDWARE_CONTAINERS: Readonly<Record<HardwareContainer, readonly ContainerChild[]>> = {
  'corner-single': [{ part: 'corner-single', matrix: IDENTITY }, ...bracketColumn(7)],
  'corner-double': [{ part: 'corner-double', matrix: IDENTITY }, ...bracketColumn(7), ...bracketColumn(27)],
  'corner-cube': [
    { part: 'corner-cube', matrix: IDENTITY },
    { part: 'M5 shim 1mm', matrix: fromRows([1, 0, 0, 10, 0, 0, -1, 4.6, 0, 1, 0, 10]) },
    { part: 'M5x10 BHCS', matrix: fromRows([1, 0, 0, 10, 0, 0, 1, -0.125, 0, -1, 0, 10]) },
    { part: 'T-nut M5', matrix: fromRows([1, 0, 0, 9.9975, 0, 1, 0, -1.3983, 0, 0, 1, -242]) },
    { part: 'M5x16 BHCS', matrix: fromRows([-1, 0, 0, 6.25, 0, -1, 0, 10, 0, 0, 1, 10]) }
  ]
};

export const PANEL_FASTENER = {
  screw: fromRows([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0.375]),
  tNutAlongV: fromRows([1, 0, 0, -0.0025, 0, 0, -1, 252, 0, 1, 0, -1.3983]),
  tNutAlongU: fromRows([0, 0, 1, -252, 1, 0, 0, -0.0025, 0, 1, 0, -1.3983])
} as const;

export const PANEL_SCREW_SEAT_MM: Readonly<Record<PanelScrew, number>> = { 'M5x8 BHCS': 2.625, 'M5x10 BHCS': 4.625, 'M5x12 BHCS': 4.625 };

export function panelScrewMatrix(screw: PanelScrew, stackMm: number): number[] {
  return fromRows([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, round4(stackMm - PANEL_SCREW_SEAT_MM[screw])]);
}
export function panelScrewTipMm(screw: PanelScrew, stackMm: number): number {
  return round4(at(panelScrewMatrix(screw, stackMm), 14) + HARDWARE_PART_BOX_MM[screw][0][2]);
}

const RAIL_FASTENER = {
  screwBasis: { x: [1, 0, 0] as Vec3, y: [0, 0, -1] as Vec3 },
  nutBasis: { x: [0, -1, 0] as Vec3, y: [1, 0, 0] as Vec3 },
  nutAlongRailMm: 8.5,
  nutAcrossRailMm: 2.517,
  slotLipBelowFaceMm: 2,
  nutShoulderBelowOriginMm: 2.05235
} as const;

function railScrewSeatMm(rail: Pick<PlacementRailRef, 'heightMm' | 'counterboreDepthMm'>): number {
  return round4(rail.heightMm / 2 - rail.counterboreDepthMm);
}
function railTNutOriginMm(rail: Pick<PlacementRailRef, 'heightMm'>): number {
  return round4(-rail.heightMm / 2 - RAIL_FASTENER.slotLipBelowFaceMm + RAIL_FASTENER.nutShoulderBelowOriginMm);
}

export function railFastenersLocal(rail: PlacementRailRef): { part: HardwarePart; hole: number; matrix: number[] }[] {
  const seat = railScrewSeatMm(rail), nutY = railTNutOriginMm(rail);
  const screwBasis = RAIL_FASTENER.screwBasis, nutBasis = RAIL_FASTENER.nutBasis;
  const out: { part: HardwarePart; hole: number; matrix: number[] }[] = [];
  rail.holes.forEach((z, index) => {
    out.push({
part: FASTENER_NAMES.railScrew, hole: index + 1,
      matrix: rigidMatrix(screwBasis.x, screwBasis.y, cross3(screwBasis.x, screwBasis.y), [0, seat, z])
});
    out.push({
part: FASTENER_NAMES.railTNut, hole: index + 1,
      matrix: rigidMatrix(nutBasis.x, nutBasis.y, cross3(nutBasis.x, nutBasis.y),
        [RAIL_FASTENER.nutAcrossRailMm, nutY, round4(z + RAIL_FASTENER.nutAlongRailMm)])
});
  });
  return out;
}

const BRACKET_EDGE_OFFSET_MM = 3;

const PANEL_CONTAINER_POS: Readonly<Record<PanelRole, string>> = { 'side-left': 'left', 'side-right': 'right', back: 'rear', top: 'top' };

export function frameHardwareContainers(model: FrameModel, placements: readonly FramePlacement[] = framePlacements(model)): HardwareContainerPlacement[] {
  const params = model.params;
  const hx = params.h_len_x / 2;
  const hy = params.h_len_y / 2;
  const out: HardwareContainerPlacement[] = [];
  const Zup: Vec3 = [0, 0, 1], Zdown: Vec3 = [0, 0, -1];
  const oriented = (x: Vec3, legA: Vec3, legB: Vec3, origin: Vec3) => same(cross3(x, legA), legB) ? rigidMatrix(x, legA, legB, origin) : rigidMatrix(x, legB, legA, origin);

  const corners = model.brackets.filter(item => item.role === 'corner');
  if (corners.length) {
    const swap = frontOpeningCornerBracket(params);
    const tierType = (corners.find(item => item.type !== swap) || at(corners, 0)).type;
    const bottomAlongY = frameBottomAlongYBrackets(params.family);
    ([['bottom', params.z_bot_inner, Zup], ['top', params.z_top_inner, Zdown]] as const).forEach(([level, z0, away]) => {
      ([[-1, 'left'], [1, 'right']] as const).forEach(([sx, side]) => {
        ([[-1, 'front'], [1, 'rear']] as const).forEach(([sy, face]) => {
          const pos = `${level}-${face}-${side}`;
          out.push({
container: swap && face === 'front' ? swap : tierType, role: 'bracket-corner', pos: pos + '-along-x',
            matrix: oriented([0, sy, 0], [-sx, 0, 0], away, [sx * hx, sy * (hy + BRACKET_EDGE_OFFSET_MM), z0])
});
          if (level === 'bottom' && !bottomAlongY) return;
          out.push({
container: tierType, role: 'bracket-corner', pos: pos + '-along-y',
            matrix: oriented([sx, 0, 0], [0, -sy, 0], away, [sx * (hx + BRACKET_EDGE_OFFSET_MM), sy * hy, z0])
});
        });
      });
    });
    const placed = new Map<HardwareContainer, number>();
    out.forEach(item => placed.set(item.container as HardwareContainer, (placed.get(item.container as HardwareContainer) || 0) + 1));
    corners.forEach(item => {
      const count = placed.get(item.type) || 0;
      if (count !== item.count) throw new RangeError(`frame-hardware: the law places ${count} ${item.type} corner brackets and the model counts ${item.count}`);
    });
    const total = corners.reduce((sum, item) => sum + item.count, 0);
    if (out.length !== total) throw new RangeError(`frame-hardware: the law places ${out.length} corner brackets and the model counts ${total}`);
  }

  const brace = model.brackets.find(item => item.role === 'rear-brace');
  const rear = placements.find(item => item.kind === 'member' && item.role === 'rear');
  const rearVertical = placements.find(item => item.kind === 'member' && item.role === 'rear-middle-vertical');
  if (brace && rear && rearVertical) {
    if (brace.count !== 2) throw new RangeError(`frame-hardware: the rear brace law places 2 and the model counts ${brace.count}`);
    const under = rear.bbox.min[2], y = rear.bbox.min[1];
    const width = HARDWARE_PART_BOX_MM[brace.type][1][0], depth = rear.bbox.max[1] - y;
    const inset = (depth - width) / 2;
    out.push({
container: brace.type, role: 'bracket-rear', pos: 'right',
      matrix: rigidMatrix([0, 1, 0], [1, 0, 0], Zdown, [rearVertical.bbox.max[0], y + inset, under])
});
    out.push({
container: brace.type, role: 'bracket-rear', pos: 'left',
      matrix: rigidMatrix([0, -1, 0], [-1, 0, 0], Zdown, [rearVertical.bbox.min[0], y + inset + width, under])
});
  }

  const bed = model.bedSupports;
  if (bed) {
    const half = HARDWARE_PART_BOX_MM['corner-cube'][1][0] / 2;
    const cubes: HardwareContainerPlacement[] = [];
    bed.xPositionsMm.forEach(xc => {
      const side = xc < 0 ? 'left' : 'right';
      cubes.push({
container: 'corner-cube', role: 'bed-support-corner', pos: 'front-' + side,
        matrix: rigidMatrix([0, -1, 0], Zup, [-1, 0, 0], [xc + half, -hy, bed.zBottomMm])
});
      cubes.push({
container: 'corner-cube', role: 'bed-support-corner', pos: 'rear-' + side,
        matrix: rigidMatrix([0, 1, 0], Zup, [1, 0, 0], [xc - half, hy, bed.zBottomMm])
});
    });
    if (cubes.length !== bed.cornerCount) throw new RangeError(`frame-hardware: the law places ${cubes.length} bed-support corners and the model counts ${bed.cornerCount}`);
    cubes.forEach(item => out.push(item));
  }

  placements.filter(item => item.kind === 'panel').forEach(item => {
    const role = item.role as PanelRole;
    out.push({ container: 'panel', role: 'panel-' + role, pos: PANEL_CONTAINER_POS[role], matrix: panelMountMatrix(item, params.gasket || 0) });
  });
  placements.filter(item => item.kind === 'rail' && item.rail).forEach(item => {
    out.push({ container: 'rail', role: RAIL_CONTAINER_ROLE[item.role as RailRole], pos: item.pos, matrix: railContainerMatrix(item) });
  });
  return out;
}

export function railContainerMatrix(item: Pick<FramePlacement, 'matrix' | 'lengthMm'>): number[] {
  const out = item.matrix.slice(), half = item.lengthMm / 2;
  out[12] = round4(at(out, 12) + at(out, 8) * half);
  out[13] = round4(at(out, 13) + at(out, 9) * half);
  out[14] = round4(at(out, 14) + at(out, 10) * half);
  return out;
}

function panelMountMatrix(item: FramePlacement, gasketMm: number): number[] {
  const m = item.matrix.slice();
  if (!gasketMm) return m;
  m[12] = round4(at(m, 12) - at(m, 8) * gasketMm);
  m[13] = round4(at(m, 13) - at(m, 9) * gasketMm);
  m[14] = round4(at(m, 14) - at(m, 10) * gasketMm);
  return m;
}

export function panelFastenersLocal(holes: readonly PanelHole[], screw: PanelScrew = FASTENER_NAMES.panelScrew, stackMm: number = DEFAULT_PANEL_THICKNESS,
  columnsMm?: readonly number[]): { part: HardwarePart; hole: number; matrix: number[] }[] {
  const columns = columnsMm && columnsMm.length ? columnsMm : [holes.reduce((most, hole) => Math.max(most, Math.abs(hole.u)), 0)];
  const out: { part: HardwarePart; hole: number; matrix: number[] }[] = [];
  const seated = panelScrewMatrix(screw, stackMm);
  holes.forEach((hole, index) => {
    out.push({ part: screw, hole: index + 1, matrix: translated(seated, hole.u, hole.v) });
    if (hole.site !== 'slot') return;
    const onColumn = columns.some(value => Math.abs(Math.abs(hole.u) - value) < 1e-6);
    out.push({ part: FASTENER_NAMES.tNut, hole: index + 1, matrix: translated(onColumn ? PANEL_FASTENER.tNutAlongV : PANEL_FASTENER.tNutAlongU, hole.u, hole.v) });
  });
  return out;
}

export function panelColumnsMm(item: Pick<PlacementPanelRef, 'widthMm' | 'marginUMm'>): number[] {
  if (item.marginUMm === undefined) return [];
  return panelHoleLines(item.marginUMm).map(line => round4(item.widthMm / 2 - line));
}

export function frameHardware(model: FrameModel, placements: readonly FramePlacement[] = framePlacements(model)): HardwareInstance[] {
  const out: HardwareInstance[] = [];
  frameHardwareContainers(model, placements).forEach(item => {
    if (item.container === 'panel' || item.container === 'rail') return;
    HARDWARE_CONTAINERS[item.container].forEach(child => {
      out.push({ part: child.part, owner: item.role + '|' + item.pos, matrix: multiply(item.matrix, child.matrix) });
    });
  });
  const params = model.params, gasketMm = params.gasket || 0;
  const screw = params.panelScrew || FASTENER_NAMES.panelScrew;
  const stackMm = params.stack || DEFAULT_PANEL_THICKNESS;
  placements.forEach(item => {
    const panel = item.kind === 'panel' ? item.panel : undefined;
    if (!panel) return;
    const face = panelMountMatrix(item, gasketMm);
    panelFastenersLocal(panel.holes, screw, stackMm, panelColumnsMm(panel)).forEach(fastener => {
      out.push({ part: fastener.part, owner: `panel-${item.role}|hole ${fastener.hole}`, matrix: multiply(face, fastener.matrix) });
    });
  });
  placements.forEach(item => {
    const rail = item.kind === 'rail' ? item.rail : undefined;
    if (!rail) return;
    railFastenersLocal(rail).forEach(fastener => {
      out.push({ part: fastener.part, owner: `rail-${item.role}|${item.pos} hole ${fastener.hole}`, matrix: multiply(item.matrix, fastener.matrix) });
    });
  });
  return out;
}

export function hardwareCounts(instances: readonly HardwareInstance[]): Record<HardwarePart, number> {
  const counts = Object.fromEntries(HARDWARE_PARTS.map(part => [part, 0])) as Record<HardwarePart, number>;
  instances.forEach(item => { counts[item.part]++; });
  return counts;
}
