import { at } from './checked.js';
import { effectiveDimensionValues } from './dimensions.js';
import {
  DEFAULT_CORNER_BRACKETS, DEFAULT_DOOR_STYLE, DEFAULT_EXTRUSION_FINISH, DEFAULT_FRAME_FAMILY, DEFAULT_GASKET, DEFAULT_PANEL_COVERAGE, DEFAULT_PANEL_THICKNESS,
  DEFAULT_SCREW_SPACING, DEFAULT_TOP_PANEL, type CornerBracketChoice, type DoorStyle, type ExtrusionFinish, type FrameFamily, type FrameInput, type FrameTier, type GasketThickness,
  type PanelCoverage, type PanelThickness, type ScrewSpacing
} from './frame-model.js';
import { tabIncludeField, type BuildMatrix } from './build-lanes.js';

const freezeMap = <T extends Record<string, unknown>>(o: T): Readonly<T> => Object.freeze(o);
const freezeNested = <V>(o: Record<string, Record<string, V>>): Readonly<Record<string, Readonly<Record<string, V>>>> =>
  Object.freeze(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Object.freeze(v)])));

export const FRAME_TIER_BY_PROFILE: Readonly<Record<string, Readonly<Record<string, FrameTier>>>> = freezeNested({
  '20': { '20': '2020' }, '44': { '24': '2040-4040', 'M': '4040' }, '44R': { '24': '2040-4040 rounded', 'M': '4040 rounded' }
});
export const FRAME_DOOR_BY_CODE: Readonly<Record<string, Readonly<Record<string, DoorStyle>>>> = freezeNested({
  N: { '15': 'none', '20': 'none' }, E: { '15': 'overlap', '20': 'overlap' }, F: { '15': 'flush-1515', '20': 'flush-2020' }
});
export const FRAME_FAMILY_BY_CODE: Readonly<Record<string, FrameFamily>> = freezeMap({ FI: 'FI', FL: 'FL' });
export const FRAME_BRACKETS_BY_CODE: Readonly<Record<string, CornerBracketChoice>> = freezeMap({ N: 'none', M: 'corner' });
export const FRAME_PANEL_BY_CODE: Readonly<Record<string, PanelThickness>> = freezeMap({ '3': 3, '5': 5 });
export const FRAME_GASKET_BY_CODE: Readonly<Record<string, GasketThickness>> = freezeMap({ N: 0, '2': 2 });
export const FRAME_SPACING_BY_CODE: Readonly<Record<string, ScrewSpacing>> = freezeMap({ S: 'standard', T: 'tight' });
export const FRAME_COVERAGE_BY_CODE: Readonly<Record<string, PanelCoverage>> = freezeMap({ S: 'standard', F: 'full' });
export const FRAME_TOP_PANEL_BY_CODE: Readonly<Record<string, boolean>> = freezeMap({ Y: true, N: false });
export const FRAME_FINISH_BY_CODE: Readonly<Record<string, ExtrusionFinish>> = freezeMap({ B: 'black', N: 'natural' });
export const FRAME_FINISH_LABELS: Readonly<Record<string, string>> = freezeMap({ B: 'Black anodized', N: 'Natural (clear) anodized' });
export const PRINTER_PAGE_LABELS = freezeMap({ frame: 'Frame', panels: 'Panels', doors: 'Doors' });
export type PrinterPage = keyof typeof PRINTER_PAGE_LABELS;
export const FRAME_FINISH_GANTRY_ROLES: readonly string[] = Object.freeze(['x-beam']);
export const FRAME_AXES = freezeMap({
  family: 'family', vertical: 'vertical', horizontal: 'horizontal', door: 'door', doorprofile: 'doorprofile', brackets: 'brackets',
  panel: 'panel', gasket: 'gasket', spacing: 'spacing', coverage: 'coverage', top_panel: 'top_panel', finish: 'finish'
});

export function printerPageLabel(tabs: readonly { id: string; label?: string }[] | null | undefined, page: string,
  fallback: string = PRINTER_PAGE_LABELS[page as PrinterPage] ?? page): string {
  const label = tabs?.find(tab => tab.id === page)?.label;
  return label?.trim() ? label : fallback;
}
const nestedLookup = <T>(table: Readonly<Record<string, Readonly<Record<string, T>>>>, primary: string, secondary: string, fallback: T): T => {
  const legal = table[primary];
  return legal ? (legal[secondary] || at(Object.values(legal), 0)) : fallback;
};
export const frameTierFromProfiles = (vertical: string, horizontal: string): FrameTier => nestedLookup(FRAME_TIER_BY_PROFILE, vertical, horizontal, '2020');
export const frameDoorFromCodes = (door: string, profile: string): DoorStyle => nestedLookup(FRAME_DOOR_BY_CODE, door, profile, DEFAULT_DOOR_STYLE);
export function gantryIncludeField(matrix: BuildMatrix | null | undefined): string {
  const axis = matrix?.axes?.find(a => a.id === 'family' || a.id === 'type');
  return tabIncludeField(matrix, axis?.tab ? matrix?.tabs?.find(t => t.id === axis.tab) : undefined) || 'with_gantry';
}
export function combinedFrameTier(config: Readonly<Record<string, unknown>> | null | undefined): FrameTier {
  return config?.with_frame === 'Y' ? frameTierFromProfiles(String(config.vertical ?? ''), String(config.horizontal ?? '')) : '2020';
}

type FrameVar = 'build_x' | 'build_y' | 'build_z' | 'top_hat_extra';
const FRAME_VAR_DEFAULTS: Readonly<Record<FrameVar, number>> = freezeMap({ build_x: 250, build_y: 250, build_z: 250, top_hat_extra: 0 });

export function frameInputFromConfig(matrix: BuildMatrix | null | undefined, config: Record<string, unknown> | null | undefined, size: Record<string, number> | null | undefined): FrameInput {
  const code = (axisId: string) => String(config?.[axisId === FRAME_AXES.family && config[axisId] == null ? 'type' : axisId] ?? '').toUpperCase();
  const values = effectiveDimensionValues(matrix, size, config);
  const num = (id: FrameVar) => typeof values[id] === 'number' && Number.isFinite(values[id]) ? values[id] : FRAME_VAR_DEFAULTS[id];
  const topPanel = FRAME_TOP_PANEL_BY_CODE[code(FRAME_AXES.top_panel)] ?? DEFAULT_TOP_PANEL;
  return {
    family: FRAME_FAMILY_BY_CODE[code(FRAME_AXES.family)] || DEFAULT_FRAME_FAMILY,
    tier: frameTierFromProfiles(code(FRAME_AXES.vertical), code(FRAME_AXES.horizontal)),
    door: frameDoorFromCodes(code(FRAME_AXES.door), code(FRAME_AXES.doorprofile)),
    brackets: FRAME_BRACKETS_BY_CODE[code(FRAME_AXES.brackets)] || DEFAULT_CORNER_BRACKETS,
    panelThickness: FRAME_PANEL_BY_CODE[code(FRAME_AXES.panel)] || DEFAULT_PANEL_THICKNESS,
    gasket: FRAME_GASKET_BY_CODE[code(FRAME_AXES.gasket)] ?? DEFAULT_GASKET,
    spacing: FRAME_SPACING_BY_CODE[code(FRAME_AXES.spacing)] || DEFAULT_SCREW_SPACING,
    coverage: FRAME_COVERAGE_BY_CODE[code(FRAME_AXES.coverage)] || DEFAULT_PANEL_COVERAGE,
    finish: FRAME_FINISH_BY_CODE[code(FRAME_AXES.finish)] || DEFAULT_EXTRUSION_FINISH,
    build_x: num('build_x'), build_y: num('build_y'), build_z: num('build_z'), top_hat_extra: num('top_hat_extra'),
    ...(topPanel ? {} : { topPanel: false })
  };
}
