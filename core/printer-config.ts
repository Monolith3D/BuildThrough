import { frameSizeTranslation } from './z-corner.js';
import { codePositions, codePositionsOf, configCode, isIncludeField, parseConfigCode, sizeKeyed, valueCodeParts, type BuildMatrix, type MatrixValue } from './build-lanes.js';
import { matrixDimensions } from './dimensions.js';
import { must } from './checked.js';
import { FRAME_AXES } from './frame-config.js';
import { buildFrameModel, type FrameInput, type FrameModel } from './frame-model.js';
import type { FramePlacement } from './frame-placement.js';
import { cellsSelected } from './matrix-selection-domain.js';
import { MATRIX_STATE } from './state-matrix.js';
export { zCornerMatrix } from './z-corner.js';

export interface PrinterGantryConfig { [axis: string]: string | undefined }
interface StationChoice { station: string; row: string; corner?: string }
interface PrinterGantrySelection {
  choices: StationChoice[];
  drive: 'awd' | '2wd';
  width: 6 | 9;
  frontFit: number;
  rearFit: number;
  warnings: string[]
}

const axisDefault = (a: { values?: { code: string; default?: boolean }[] } | undefined) => (a?.values?.find(v => v.default) || a?.values?.[0])?.code;
const axisDefaults = (axes: { id: string; values?: { code: string; default?: boolean }[] }[]) => Object.fromEntries(axes.flatMap(a => {
  const c = axisDefault(a);
  return c === undefined ? [] : [[a.id, c]];
}));

export function upgradePrinterCode(matrix: BuildMatrix, code: unknown): unknown {
  const parts = String(code || '').split('-');
  if (![10, 14].includes(parts.length) || !matrix.axes?.some(a => a.id === 'protrusion')) return withAddOnFields(matrix, migrateDoorNone(matrix, withFinish(matrix, code)));
  const ids = ['family', 'vertical', 'horizontal', 'door', 'doorprofile', 'brackets', 'panel', 'gasket', 'spacing', 'coverage'];
  const door = matrix.axes.find(a => a.id === FRAME_AXES.door);
  const dropped = !!door && !door.values?.some(v => v.code === 'N') && parts[3] === 'N';
  const legacy = dropped ? [...parts.slice(0, 3), axisDefault(door) || 'E', ...parts.slice(4)] : parts;
  const parsed = parseConfigCode({ ...matrix, axes: matrix.axes.filter(a => ids.includes(a.id)), codeOrder: ids }, legacy.slice(0, 10).join('-'));
  if (!parsed || Object.keys(parsed).length !== 10) return code;
  return [configCode(matrix, { ...axisDefaults(matrix.axes), ...parsed, ...(dropped && matrix.axes.some(a => a.id === 'with_doors') ? { with_doors: 'N' } : {}) }), ...legacy.slice(10)].join('-');
}

function migrateDoorNone(matrix: BuildMatrix, code: unknown): unknown {
  const door = matrix.axes?.find(a => a.id === FRAME_AXES.door);
  const order = codePositions(matrix);
  const atDoor = order.indexOf(FRAME_AXES.door);
  if (code == null || !door || door.values?.some(v => v.code === 'N') || atDoor < 0) return code;
  const parts = String(code).split('-'), fallback = axisDefault(door);
  if (parts[atDoor] !== 'N' || !fallback) return code;
  parts[atDoor] = fallback;
  const atWithDoors = order.indexOf('with_doors');
  if (atWithDoors >= 0 && atWithDoors < parts.length) parts[atWithDoors] = 'N';
  return parts.join('-');
}

function withAddOnFields(matrix: BuildMatrix, code: unknown): unknown {
  const order = codePositions(matrix), axes = matrix.axes || [], parts = String(code ?? '').split('-');
  const last = Math.max(-1, ...axes.filter(a => isIncludeField(matrix, a.id)).map(a => order.indexOf(a.id))), late = order.slice(last + 1);
  if (code == null || last < 0 || !late.length || parts.length <= last) return code;
  const owner = (position: string) => must(axes.find(a => codePositionsOf(a).includes(position)), `the field at ${position}`);
  const letter = (position: string, value: MatrixValue | undefined) => value ? valueCodeParts(owner(position), value)[codePositionsOf(owner(position)).indexOf(position)] ?? '' : '';
  const matches = (position: string, token: string | undefined) => owner(position).values.some(v => letter(position, v).toUpperCase() === String(token ?? '').toUpperCase());
  const dims = matrixDimensions(matrix).length, sizeKeys = axes.filter(sizeKeyed).flatMap(a => a.values.map(v => v.code.toUpperCase()));
  const sizeTail = (tail: string[]) => dims ? (tail.length >= 1 && tail.length <= dims && tail.every(t => /^\d+(\.\d+)?$/.test(t))) || (tail.length === 1 && sizeKeys.includes(String(tail[0]).toUpperCase())) : !tail.length;
  const rest = parts.slice(last + 1);
  let kept = -1;
  for (let k = 0; k <= Math.min(late.length, rest.length) && kept < 0; k++) if (sizeTail(rest.slice(k)) && late.slice(0, k).every((pos, i) => matches(pos, rest[i]))) kept = k;
  if (kept < 0 && rest.length <= late.length && late.slice(0, rest.length).every((pos, i) => matches(pos, rest[i]))) kept = rest.length;
  if (kept < 0 || kept === late.length) return code;
  const defaults = late.slice(kept).map(position => letter(position, owner(position).values.find(v => v.default) || owner(position).values[0]));
  return [...parts.slice(0, last + 1), ...rest.slice(0, kept), ...defaults, ...rest.slice(kept)].join('-');
}

function withFinish(matrix: BuildMatrix, code: unknown): unknown {
  const order = codePositions(matrix), at = order.indexOf(FRAME_AXES.finish);
  if (code == null || at < 0 || at !== order.length - 1) return code;
  const parts = String(code).split('-'), token = parts[at];
  if (parts.length < at || (token !== undefined && !/^\d+$/.test(token))) return code;
  const fallback = must(axisDefault(must(matrix.axes?.find(a => a.id === FRAME_AXES.finish), 'the finish field')), 'the finish default');
  return [...parts.slice(0, at), fallback, ...parts.slice(at)].join('-');
}

const STATIONS: readonly (readonly [string, string, string?])[] = [
  ['Front right mount', 'front_right'], ['Front left mount', 'front_left'], ['Rear right mount', 'rear_right'], ['Rear left mount', 'rear_left'],
  ['Right XY joint', 'xy_right'], ['Left XY joint', 'xy_left'], ['', 'x_carriage'], ['X endstop', 'x_endstop'], ['Y endstop', 'y_endstop'], ['', 'rear_brace'],
  ['Front right Z joint', 'z_joint', 'front_right'], ['Front left Z joint', 'z_joint', 'front_left'],
  ['Rear left Z joint', 'z_joint', 'rear_left'], ['Rear right Z joint', 'z_joint', 'rear_right'],
];
const STATION_BY_CONTAINER = new Map(STATIONS.filter(([name]) => !!name).map(([name, station, corner]) => [name, { station, corner }]));

export function printerGantrySelection(config: PrinterGantryConfig, matrix: BuildMatrix | null | undefined = MATRIX_STATE.MAT): PrinterGantrySelection {
  const family = config.family || config.type || 'FI';
  const width = config.belt === '6' ? 6 : 9;
  const drive = config.drive === '2' ? '2wd' : 'awd';
  const shaft = config.shortshaft || '0';
  const materialAxis = matrix?.axes?.find(a => a.id === 'material');
  if (!['FI', 'FL'].includes(family) || !['0', '2', '4'].includes(shaft) || (materialAxis && config.material && !materialAxis.values.some(v => v.code === config.material))) throw new Error('Unsupported printer gantry choice');
  const offset = family === 'FI' ? 4 : 6;
  const protrusion = config.protrusion || 'AL';
  const front = drive === '2wd' || ['AL', 'FR'].includes(protrusion) ? 'FT' : 'NP';
  const rear = ['AL', 'RE'].includes(protrusion) ? 'FT' : 'NP';
  const cfg: Record<string, string> = { ...axisDefaults(matrix?.axes || []), protrusion, drive: config.drive || 'A', belt: config.belt || '9', shortshaft: shaft, ...Object.fromEntries(Object.entries(config).filter((e): e is [string, string] => typeof e[1] === 'string')), type: config.type || family, family };
  const found = new Map<string, StationChoice>([['x_carriage|', { station: 'x_carriage', row: 'Shared' }], ...(family === 'FI' ? [['rear_brace|', { station: 'rear_brace', row: rear }] as const] : [])]);
  for (const row of matrix?.rows || []) {
    const path = row.kind !== 'option' && row.sourcePath ? row.sourcePath : '';
    const plus = path.indexOf('+');
    const target = plus >= 0 ? STATION_BY_CONTAINER.get(path.slice(0, plus)) : undefined;
    if (!target || !cellsSelected(row.cells, cfg)) continue;
    const key = target.station + '|' + (target.corner || '');
    if (!found.has(key)) found.set(key, { station: target.station, ...(target.corner ? { corner: target.corner } : {}), row: path.slice(plus + 1) });
  }
  const choices = STATIONS.flatMap(([, station, corner]) => {
    const hit = found.get(station + '|' + (corner || ''));
    return hit ? [hit] : [];
  });
  const warnings = family === 'FI' && drive === 'awd' && shaft === '4' ? ['Check left-front short-shaft motor clearance against the selected Z system.'] : [];
  return { choices, drive, width, frontFit: front === 'NP' ? offset : 0, rearFit: rear === 'NP' ? offset : 0, warnings };
}

export const SHARED_GEOMETRY_ROW = 'Shared';
const PLACEMENT_ONLY_SOURCES: Readonly<Record<string, readonly string[]>> = Object.freeze({ y_endstop: Object.freeze([SHARED_GEOMETRY_ROW, 'FT']) });
export const isPlacementOnlyStation = (station: string): boolean => Object.hasOwn(PLACEMENT_ONLY_SOURCES, station);
export function sharedGeometryRows(station: string): readonly string[] {
  const rows = Object.hasOwn(PLACEMENT_ONLY_SOURCES, station) ? PLACEMENT_ONLY_SOURCES[station] : undefined;
  if (!rows) throw new Error(station + ' is not a placement-only station');
  return rows;
}
export function sharedGeometryRow(station: string, rows: Iterable<string>): string {
  const offered = new Set(rows);
  const accepted = sharedGeometryRows(station);
  const found = accepted.find(r => offered.has(r));
  if (found === undefined) throw new Error('The ' + station + ' source has no shared geometry row (' + accepted.join(' or ') + ')');
  return found;
}
export const geometryRowOf = (choice: { station: string; row: string }, rows: Iterable<string>): string => isPlacementOnlyStation(choice.station) ? sharedGeometryRow(choice.station, rows) : choice.row;
export const assemblyPlacementMm = (station: string, selection: Pick<PrinterGantrySelection, 'rearFit'>, x: number, y: number): [number, number, number] => (sharedGeometryRows(station), frameSizeTranslation(selection.rearFit, x, y));
export const assemblySizeDeltaMm = (station: string, x: number, y: number): [number, number, number] => assemblyPlacementMm(station, { rearFit: 0 }, x, y);
export const printerRearShiftMm = (selection: Pick<PrinterGantrySelection, 'rearFit'>): number => 4 - selection.rearFit;

export function printerFrameModel(input: FrameInput): FrameModel {
  const model = buildFrameModel(input);
  if (input.family === 'FL') model.members.push(must(buildFrameModel({ ...input, family: 'FI' }).members.find(p => p.role === 'rear'), 'the fixed gantry rear member'));
  return model;
}
export function shiftPrinterRear(placements: FramePlacement[], shiftMm: number): void {
  for (const part of placements) if (part.kind === 'member' && part.role === 'rear') {
    part.matrix[13] = (part.matrix[13] as number) + shiftMm;
    part.bbox.min[1] += shiftMm;
    part.bbox.max[1] += shiftMm;
  }
}
