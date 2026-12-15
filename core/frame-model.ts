import { at, must } from './checked.js';
import { screwLengthOf, slotM5Bhcs, slotScrewProblems } from './slot-fastener.js';

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export type FrameFamily = 'FI' | 'FL';
type BaseFrameTier = '2020' | '2040-4040' | '4040';
export type FrameTier = BaseFrameTier | '2040-4040 rounded' | '4040 rounded';
export type ExtrusionProfile = '1515' | '2020' | '2040' | '4040' | '4040-rounded';
export type RailProfile = string;
export type DoorStyle = 'none' | 'overlap' | 'flush-1515' | 'flush-2020';
export type CornerBracketChoice = 'none' | 'corner';
export type PanelThickness = 3 | 5;
export type GasketThickness = 0 | 2;
export type ScrewSpacing = 'standard' | 'tight';
export type PanelCoverage = 'standard' | 'full';
export type ExtrusionFinish = 'black' | 'natural';
type PresentDoorStyle = Exclude<DoorStyle, 'none'>;
export type FlushDoorStyle = 'flush-1515' | 'flush-2020';
export type CornerBracket = 'corner-single' | 'corner-double';
export type MemberRole = 'vertical' | 'bottom-x' | 'bottom-y' | 'top-x' | 'top-y' | 'gantry-y' | 'flying-gantry-y' | 'rear' | 'rear-middle-vertical' | 'bed-support' | 'door-vertical' | 'door-horizontal';
export type RailRole = 'y-rail' | 'z-rail' | 'x-rail';
export type PanelRole = 'side-left' | 'side-right' | 'back' | 'top';
export type PanelScrew = 'M5x8 BHCS' | 'M5x10 BHCS' | 'M5x12 BHCS';
type BracketRole = 'corner' | 'rear-brace';
type HoleSite = 'slot' | 'end';

export const FRAME_FAMILIES: readonly FrameFamily[] = ['FI', 'FL'];
export const EXTRUSION_PROFILES: readonly ExtrusionProfile[] = ['1515', '2020', '2040', '4040', '4040-rounded'];
export const FRAME_TIERS: readonly FrameTier[] = ['2020', '2040-4040', '2040-4040 rounded', '4040', '4040 rounded'];
export const DOOR_STYLES: readonly DoorStyle[] = ['none', 'overlap', 'flush-1515', 'flush-2020'];
export const CORNER_BRACKET_CHOICES: readonly CornerBracketChoice[] = ['none', 'corner'];
export const PANEL_THICKNESSES: readonly PanelThickness[] = [3, 5];
export const GASKET_THICKNESSES: readonly GasketThickness[] = [0, 2];
export const SCREW_SPACINGS: readonly ScrewSpacing[] = ['standard', 'tight'];
export const PANEL_COVERAGES: readonly PanelCoverage[] = ['standard', 'full'];
const EXTRUSION_FINISHES: readonly ExtrusionFinish[] = ['black', 'natural'];
const TOP_PANEL_CHOICES: readonly boolean[] = [true, false];
const PANEL_SCREWS: readonly PanelScrew[] = ['M5x8 BHCS', 'M5x10 BHCS', 'M5x12 BHCS'];
export const DEFAULT_FRAME_FAMILY: FrameFamily = 'FI';
export const DEFAULT_DOOR_STYLE: DoorStyle = 'overlap';
export const DEFAULT_CORNER_BRACKETS: CornerBracketChoice = 'corner';
export const DEFAULT_PANEL_THICKNESS: PanelThickness = 3;
export const DEFAULT_GASKET: GasketThickness = 0;
export const DEFAULT_SCREW_SPACING: ScrewSpacing = 'standard';
export const DEFAULT_PANEL_COVERAGE: PanelCoverage = 'standard';
export const DEFAULT_TOP_PANEL = true;
export const DEFAULT_EXTRUSION_FINISH: ExtrusionFinish = 'black';
export const FRAME_CATALOG_FORMAT = 'builder-frame-catalog-v1' as const;
export const FRAME_CATALOG_FILE = 'frame_catalog.json';

export interface FrameVars {
  build_x: number;
  build_y: number;
  build_z: number;
  top_hat_extra: number
}
export interface FrameInput extends FrameVars {
  tier: FrameTier;
  family?: FrameFamily;
  door?: DoorStyle;
  brackets?: CornerBracketChoice;
  panelThickness?: PanelThickness;
  gasket?: GasketThickness;
  spacing?: ScrewSpacing;
  coverage?: PanelCoverage;
  topPanel?: boolean;
  finish?: ExtrusionFinish;
}
export interface FrameRailSectionRule {
  widthMm: number;
  heightMm: number;
  hole_p: number;
  hole_dia: number;
  counterbore_dia: number;
  counterbore_depth: number;
  lead_in_chamfer: number
}
export interface FrameCatalog {
  format: typeof FRAME_CATALOG_FORMAT;
  extrusions: { series: Readonly<Record<ExtrusionFinish, string>>; smallSeries: string; smallFinishNote: string; profileFiles: Readonly<Record<ExtrusionProfile, string>> };
  rails: { yProfile: RailProfile; zProfile: RailProfile; xProfile: RailProfile; profileFiles: Readonly<Record<string, string>>; sections: Readonly<Record<string, FrameRailSectionRule>> };
  hardware: Readonly<Record<string, string>>;
  hardwarePack?: string;
}
export const DEFAULT_FRAME_CATALOG: FrameCatalog = Object.freeze({
  format: FRAME_CATALOG_FORMAT,
  extrusions: Object.freeze({ series: Object.freeze({ black: 'EXT-B', natural: 'EXT-N' }), smallSeries: 'EXT-3', smallFinishNote: '', profileFiles: Object.freeze({ '1515': '1515', '2020': '2020', '2040': '2040', '4040': '4040', '4040-rounded': '4040-rounded' }) }),
  rails: Object.freeze({
    yProfile: 'rail-9', zProfile: 'rail-9', xProfile: 'rail-12', profileFiles: Object.freeze({ 'rail-9': 'rail-9', 'rail-12': 'rail-12' }),
    sections: Object.freeze({
      'rail-9': Object.freeze({ widthMm: 9, heightMm: 6.5, hole_p: 20, hole_dia: 3.5, counterbore_dia: 6, counterbore_depth: 3.5, lead_in_chamfer: 0.2 }),
      'rail-12': Object.freeze({ widthMm: 12, heightMm: 8, hole_p: 25, hole_dia: 3.5, counterbore_dia: 6, counterbore_depth: 4.5, lead_in_chamfer: 0 })
    })
  }),
  hardware: Object.freeze({ 'corner-single': 'corner-single', 'corner-double': 'corner-double', 'corner-cube': 'corner-cube' })
});

let activeCatalog: FrameCatalog = DEFAULT_FRAME_CATALOG;
export const frameCatalog = (): FrameCatalog => activeCatalog;
export function setFrameCatalog(catalog: FrameCatalog | null): void { activeCatalog = catalog ?? DEFAULT_FRAME_CATALOG; }
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const RAIL_SECTION_FIELDS = ['widthMm', 'heightMm', 'hole_p', 'hole_dia', 'counterbore_dia', 'counterbore_depth', 'lead_in_chamfer'] as const;
export function isFrameCatalog(value: unknown): value is FrameCatalog {
  if (!isRecord(value) || value.format !== FRAME_CATALOG_FORMAT) return false;
  const { extrusions: ext, rails, hardware: hw } = value;
  return isRecord(ext) && isRecord(ext.series) && isText(ext.series.black) && isText(ext.series.natural) && isText(ext.smallSeries) && typeof ext.smallFinishNote === 'string'
    && isRecord(ext.profileFiles) && EXTRUSION_PROFILES.every(p => isText((ext.profileFiles as Record<string, unknown>)[p]))
    && isRecord(rails) && isText(rails.yProfile) && isText(rails.zProfile) && isText(rails.xProfile) && isRecord(rails.profileFiles) && isRecord(rails.sections)
    && Object.values(rails.profileFiles).every(isText) && Object.values(rails.sections).every(v => isRecord(v) && RAIL_SECTION_FIELDS.every(k => isNum(v[k])))
    && isRecord(hw) && Object.values(hw).every(isText);
}
export const extrusionSeries = (catalog: FrameCatalog = activeCatalog): Readonly<Record<ExtrusionFinish, string>> => catalog.extrusions.series;
export const hardwareLabel = (part: string, catalog: FrameCatalog = activeCatalog): string => catalog.hardware[part] ?? part;
export function resolveHardwarePart(name: string, catalog: FrameCatalog = activeCatalog): string {
  for (const [role, label] of Object.entries(catalog.hardware)) if (label === name) return role;
  return name;
}
export const railProfiles = (catalog: FrameCatalog = activeCatalog): RailProfile[] => Object.keys(catalog.rails.sections);

interface FrameTierRule {
  pv: number;
  band_h: number;
  verticalPanelFace: number;
  band_w: number;
  baseTier: BaseFrameTier;
  verticalProfile: ExtrusionProfile;
  bandProfile: ExtrusionProfile;
  gantryProfile: ExtrusionProfile;
  cornerBracket: CornerBracket
}
interface FrameFamilyRule {
  fixedGantry: boolean;
  z_bot_inner: number | null;
  z_top_offset: number | null;
  gantryRow: boolean;
  rearMembers: boolean;
  bedSupports: boolean;
  flyingGantryMember: boolean;
  zRails: boolean;
  bottomAlongYBrackets: boolean
}
interface FrameFlushDoorRule {
  profile: ExtrusionProfile;
  profile_width: number;
  depth: number;
  panel_engage: number;
  foamStripCount: number
}
interface FrameRules {
  z_offset: number;
  top_hat_stock: number;
  gantry_h: number;
  member_margin: number;
  rear_len_offset: number;
  rear_profile: ExtrusionProfile;
  families: Record<FrameFamily, FrameFamilyRule>;
  tiers: Record<FrameTier, FrameTierRule>;
  panel: { edge_inset: number; target_pitch: number; thickness: number; corner_radius: number; hole_dia: number; outer_margin: number; full_cover_margin: number; minIntervals: number; tight_pitch_factor: number };
  gasket: { ring_width: number; ring_width_full: number; strip_width: number };
  bracket: { cornerCount: number; bottomAlongYCount: number; rearBrace: CornerBracket; rearBraceCount: number; screwsEach: Record<CornerBracket, number>; frontOpening: { bracket: CornerBracket; count: number } };
  bedSupport: { count: number; profile: ExtrusionProfile; centre_x: number; heightMm: number; corner: string; cornersEach: number; slotScrew: string; shim: string; endScrew: string };
  door: { slot_engage: number; panel_thickness: number; foamStripCount: number; flush_clearance: number; door_gap: number; roundedOverlapVertical: { profile: ExtrusionProfile; width: number }; flush: Record<FlushDoorStyle, FrameFlushDoorRule> };
  rail: { len_offset: number; yCount: number; zCount: number; screw: string; tNut: string; sections: Readonly<Record<RailProfile, FrameRailSectionRule>>; yProfile: RailProfile; zProfile: RailProfile; gantryRail: { role: RailRole; profile: RailProfile } };
  flyingGantry: { profile: ExtrusionProfile; count: number; len_offset: number };
}

export const FASTENER_NAMES = {
  panelScrew: 'M5x8 BHCS', bracketScrew: 'M5x10 BHCS', longPanelScrew: 'M5x12 BHCS', tNut: 'T-nut M5',
  bedSupportShim: 'M5 shim 1mm', bedSupportEndScrew: 'M5x16 BHCS', bedSupportCorner: 'corner-cube', railScrew: 'M3x8 SHCS', railTNut: 'T-nut M3'
} as const;

export const DEFAULT_FRAME_RULES: FrameRules = {
  z_offset: 80, top_hat_stock: 110, gantry_h: 20, member_margin: 120, rear_len_offset: -10, rear_profile: '2020',
  families: {
    FI: { fixedGantry: true, z_bot_inner: null, z_top_offset: null, gantryRow: true, rearMembers: true, bedSupports: false, flyingGantryMember: false, zRails: false, bottomAlongYBrackets: true },
    FL: { fixedGantry: false, z_bot_inner: -80, z_top_offset: 60, gantryRow: false, rearMembers: false, bedSupports: true, flyingGantryMember: true, zRails: true, bottomAlongYBrackets: false }
  },
  tiers: {
    '2020': { pv: 20, verticalPanelFace: 20, band_h: 20, band_w: 20, baseTier: '2020', verticalProfile: '2020', bandProfile: '2020', gantryProfile: '2020', cornerBracket: 'corner-single' },
    '2040-4040': { pv: 40, verticalPanelFace: 40, band_h: 20, band_w: 40, baseTier: '2040-4040', verticalProfile: '4040', bandProfile: '2040', gantryProfile: '2040', cornerBracket: 'corner-double' },
    '2040-4040 rounded': { pv: 40, verticalPanelFace: 20, band_h: 20, band_w: 40, baseTier: '2040-4040', verticalProfile: '4040-rounded', bandProfile: '2040', gantryProfile: '2040', cornerBracket: 'corner-double' },
    '4040': { pv: 40, verticalPanelFace: 40, band_h: 40, band_w: 40, baseTier: '4040', verticalProfile: '4040', bandProfile: '4040', gantryProfile: '2040', cornerBracket: 'corner-double' },
    '4040 rounded': { pv: 40, verticalPanelFace: 20, band_h: 40, band_w: 40, baseTier: '4040', verticalProfile: '4040-rounded', bandProfile: '4040', gantryProfile: '2040', cornerBracket: 'corner-double' }
  },
  panel: { edge_inset: 10, target_pitch: 100, thickness: 3, corner_radius: 3, hole_dia: 5.5, outer_margin: 20, full_cover_margin: 40, minIntervals: 1, tight_pitch_factor: 2 / 3 },
  gasket: { ring_width: 20, ring_width_full: 40, strip_width: 20 },
  bracket: { cornerCount: 16, bottomAlongYCount: 4, rearBrace: 'corner-single', rearBraceCount: 2, screwsEach: { 'corner-single': 2, 'corner-double': 4 }, frontOpening: { bracket: 'corner-single', count: 4 } },
  rail: { len_offset: 50, yCount: 2, zCount: 4, screw: FASTENER_NAMES.railScrew, tNut: FASTENER_NAMES.railTNut, sections: DEFAULT_FRAME_CATALOG.rails.sections, yProfile: DEFAULT_FRAME_CATALOG.rails.yProfile, zProfile: DEFAULT_FRAME_CATALOG.rails.zProfile, gantryRail: { role: 'x-rail', profile: DEFAULT_FRAME_CATALOG.rails.xProfile } },
  flyingGantry: { profile: '2020', count: 2, len_offset: 100 },
  bedSupport: { count: 2, profile: '2020', centre_x: 75, heightMm: 20, corner: FASTENER_NAMES.bedSupportCorner, cornersEach: 2, slotScrew: FASTENER_NAMES.bracketScrew, shim: FASTENER_NAMES.bedSupportShim, endScrew: FASTENER_NAMES.bedSupportEndScrew },
  door: {
    slot_engage: 5.5, panel_thickness: 3, foamStripCount: 2, flush_clearance: 5, door_gap: 2, roundedOverlapVertical: { profile: '2020', width: 20 },
    flush: { 'flush-1515': { profile: '1515', profile_width: 15, depth: 15, panel_engage: 4, foamStripCount: 0 }, 'flush-2020': { profile: '2020', profile_width: 20, depth: 20, panel_engage: 5.5, foamStripCount: 1 } }
  }
};

export function activeFrameRules(base: FrameRules = DEFAULT_FRAME_RULES, catalog: FrameCatalog = activeCatalog): FrameRules {
  if (catalog === DEFAULT_FRAME_CATALOG) return base;
  return {
    ...base,
    rail: { ...base.rail, sections: catalog.rails.sections, yProfile: catalog.rails.yProfile, zProfile: catalog.rails.zProfile, gantryRail: { ...base.rail.gantryRail, profile: catalog.rails.xProfile } },
    bedSupport: { ...base.bedSupport, corner: hardwareLabel(base.bedSupport.corner, catalog) }
  };
}

export const frameRowName = (family: FrameFamily, tier: FrameTier) => `${family} ${tier}`;
const requireRule = <T>(table: Record<string, T>, key: unknown, label: string): T => {
  const r = table[String(key)];
  if (!r) throw new RangeError(`frame-model: unknown ${label} ${String(key)}`);
  return r;
};
export function doorRowName(family: FrameFamily, tier: FrameTier, door: DoorStyle, rules: FrameRules = DEFAULT_FRAME_RULES): string | null {
  if (door === 'none') return null;
  if (door === 'overlap') return `Overlap ${family} ${requireRule(rules.tiers, tier, 'tier').baseTier}`;
  return `${door === 'flush-1515' ? 'Flush 1515' : 'Flush 2020'} ${family}`;
}

interface FrameParams extends FrameVars {
  family: FrameFamily;
  tier: FrameTier;
  baseTier: BaseFrameTier;
  door: DoorStyle;
  brackets: CornerBracketChoice;
  rowName: string;
  doorRowName: string | null;
  z_offset: number;
  top_hat_stock: number;
  pv: number;
  band_h: number;
  h_len_x: number;
  h_len_y: number;
  clear_under: number | null;
  top_hat: number | null;
  frame_h: number;
  z_bot_inner: number;
  z_top_inner: number;
  vert_zc: number;
  gantry_row_v: number | null;
  panelThickness: PanelThickness;
  gasket: GasketThickness;
  spacing: ScrewSpacing;
  coverage: PanelCoverage;
  topPanel: boolean;
  finish: ExtrusionFinish;
  stack: number;
  panelScrew: PanelScrew;
  pitch: number;
}
export interface FrameMember {
  role: MemberRole;
  profile: ExtrusionProfile;
  lengthMm: number;
  partName: string;
  count: number
}
export interface FrameRail {
  role: RailRole;
  profile: RailProfile;
  lengthMm: number;
  partName: string;
  count: number;
  widthMm: number;
  heightMm: number;
  holes: number[];
  throughDiaMm: number;
  counterboreDiaMm: number;
  counterboreDepthMm: number;
  leadInChamferMm: number;
  screwsEach: number;
  tNutsEach: number
}
interface RailFasteners { 'M3x8 SHCS': number; 'T-nut M3': number }
export interface PanelHole { u: number; v: number; site: HoleSite }
export interface FramePanel {
  role: PanelRole;
  widthMm: number;
  heightMm: number;
  thicknessMm: number;
  cornerRadiusMm: number;
  holeDiaMm: number;
  holes: PanelHole[];
  marginUMm: number;
  marginVMm: number;
  count: number
}
export interface FrameGasket {
  role: PanelRole;
  widthMm: number;
  heightMm: number;
  thicknessMm: number;
  ringWidthMm: number;
  ringWidthVMm: number;
  cornerRadiusMm: number;
  holeDiaMm: number;
  holes: PanelHole[];
  openHoles: number;
  count: number
}
export interface FrameGasketStrip {
  role: PanelRole;
  lengthMm: number;
  widthMm: number;
  thicknessMm: number;
  centreVMm: number;
  holeDiaMm: number;
  holes: PanelHole[];
  count: number
}
interface FrameBracket {
  role: BracketRole;
  type: CornerBracket;
  count: number;
  screwPart: string;
  screwsEach: number;
  tNutsEach: number
}
interface FramePoint { x: number; y: number; z: number }
interface BedSupportFasteners {
  'M5x10 BHCS': number;
  'M5 shim 1mm': number;
  'T-nut M5': number;
  'M5x16 BHCS': number
}
interface FrameBedSupports {
  profile: ExtrusionProfile;
  lengthMm: number;
  partName: string;
  count: number;
  xPositionsMm: number[];
  zBottomMm: number;
  zTopMm: number;
  cornerName: string;
  cornerCount: number;
  fasteners: BedSupportFasteners
}
export interface FrameDoor {
  style: PresentDoorStyle;
  rowName: string;
  openWidthMm: number;
  openHeightMm: number;
  outerWidthMm: number;
  outerHeightMm: number;
  depthMm: number | null;
  standoffMm: number;
  verticalProfile: ExtrusionProfile;
  verticalLengthMm: number;
  horizontalProfile: ExtrusionProfile;
  horizontalLengthMm: number;
  panelWidthMm: number;
  panelHeightMm: number;
  panelThicknessMm: number;
  foamStripCount: number;
  mountPointMm: FramePoint;
}
export interface FrameFasteners {
  'M5x8 BHCS': number;
  'M5x10 BHCS': number;
  'T-nut M5': number;
  'M5x12 BHCS'?: number
}
interface FrameBomRow {
  name: string;
  kind: 'extrusion' | 'panel' | 'gasket' | 'bracket' | 'fastener' | 'door' | 'rail';
  quantity: number
}
export interface FrameModel {
  input: FrameInput;
  params: FrameParams;
  members: FrameMember[];
  panels: FramePanel[];
  rails: FrameRail[];
  railFasteners: RailFasteners;
  gaskets: FrameGasket[];
  gasketStrips: FrameGasketStrip[];
  brackets: FrameBracket[];
  bedSupports: FrameBedSupports | null;
  door: FrameDoor | null;
  doorMount: FramePoint;
  fasteners: FrameFasteners;
  bom: FrameBomRow[];
}

export const round4 = (value: number) => {
  const r = Math.round(value * 1e4) / 1e4;
  return r === 0 ? 0 : r;
};
const mmLabel = (value: number) => String(round4(value));
export const extrusionPartName = (profile: ExtrusionProfile, lengthMm: number, finish: ExtrusionFinish = DEFAULT_EXTRUSION_FINISH, catalog: FrameCatalog = activeCatalog) => {
  const length = mmLabel(lengthMm), ext = catalog.extrusions;
  if (profile === '1515') return `${ext.smallSeries}-1515-${length}` + (finish === 'natural' ? '' : ext.smallFinishNote);
  const series = ext.series[finish];
  return profile === '4040-rounded' ? `${series}-4040-${length} rounded` : `${series}-${profile}-${length}`;
};
export const railPartName = (profile: RailProfile, lengthMm: number) => `${profile} rail - ${mmLabel(lengthMm)}mm`;

function positive(value: unknown, name: string) {
  if (!isNum(value) || value <= 0) throw new RangeError(`frame-model: ${name} must be a positive number, got ${String(value)}`);
  return value;
}
function familyValue(value: number | null, name: string, family: FrameFamily) {
  if (value === null) throw new RangeError(`frame-model: ${name} is not a value the ${family} family carries`);
  return value;
}
export const frameSupportsFullCoverage = (tier: FrameTier, rules: FrameRules = DEFAULT_FRAME_RULES): boolean => {
  const { verticalPanelFace, band_h, band_w } = rules.tiers[tier];
  return Math.max(verticalPanelFace, band_h, band_w) >= rules.panel.full_cover_margin;
};
function pickEnum<T>(value: T | undefined, fallback: T, allowed: readonly T[], label: string): T {
  const chosen = value === undefined ? fallback : value;
  if (!allowed.includes(chosen)) throw new RangeError(`frame-model: unknown ${label} ${String(value)}`);
  return chosen;
}

export function frameParams(input: FrameInput, rules: FrameRules = DEFAULT_FRAME_RULES): FrameParams {
  const tier = requireRule(rules.tiers, input.tier, 'tier');
  const family = input.family === undefined ? DEFAULT_FRAME_FAMILY : input.family;
  const familyRule = requireRule(rules.families, family, 'family');
  const door = pickEnum(input.door, DEFAULT_DOOR_STYLE, DOOR_STYLES, 'door');
  const brackets = pickEnum(input.brackets, DEFAULT_CORNER_BRACKETS, CORNER_BRACKET_CHOICES, 'corner bracket choice');
  const panelThickness = pickEnum(input.panelThickness, DEFAULT_PANEL_THICKNESS, PANEL_THICKNESSES, 'panel thickness');
  const gasket = pickEnum(input.gasket, DEFAULT_GASKET, GASKET_THICKNESSES, 'gasket');
  const spacing = pickEnum(input.spacing, DEFAULT_SCREW_SPACING, SCREW_SPACINGS, 'screw spacing');
  const requestedCoverage = pickEnum(input.coverage ?? undefined, DEFAULT_PANEL_COVERAGE, PANEL_COVERAGES, 'panel coverage');
  const coverage = frameSupportsFullCoverage(input.tier, rules) ? requestedCoverage : DEFAULT_PANEL_COVERAGE;
  const topPanel = pickEnum(input.topPanel, DEFAULT_TOP_PANEL, TOP_PANEL_CHOICES, 'top panel');
  const finish = pickEnum(input.finish ?? undefined, DEFAULT_EXTRUSION_FINISH, EXTRUSION_FINISHES, 'extrusion finish');
  const stack = panelThickness + gasket, panelScrew = slotM5Bhcs(stack) as PanelScrew;
  if (!(PANEL_SCREWS as readonly string[]).includes(panelScrew)) throw new RangeError(`frame-model: a ${stack} mm panel stack takes ${panelScrew} by the slot rule, which the frame hardware does not carry`);
  const slotProblems = slotScrewProblems(must(screwLengthOf(panelScrew), 'panel screw length'), stack);
  if (slotProblems.length) throw new RangeError(`frame-model: ${slotProblems.join('; ')}`);
  const pitch = spacing === 'tight' ? rules.panel.target_pitch * rules.panel.tight_pitch_factor : rules.panel.target_pitch;
  const build_x = positive(input.build_x, 'build_x');
  const build_y = positive(input.build_y, 'build_y');
  const build_z = positive(input.build_z, 'build_z');
  if (!isNum(input.top_hat_extra) || input.top_hat_extra < 0) throw new RangeError(`frame-model: top_hat_extra must be zero or more, got ${String(input.top_hat_extra)}`);
  const top_hat_extra = familyRule.fixedGantry ? input.top_hat_extra : 0;
  const clear_under = familyRule.fixedGantry ? build_z + rules.z_offset : null;
  const top_hat = familyRule.fixedGantry ? rules.top_hat_stock + top_hat_extra : null;
  const z_bot_inner = clear_under === null ? familyValue(familyRule.z_bot_inner, 'z_bot_inner', family) : -(rules.gantry_h / 2) - clear_under;
  const z_top_inner = top_hat === null ? build_z + familyValue(familyRule.z_top_offset, 'z_top_offset', family) : rules.gantry_h / 2 + top_hat;
  const vert_zc = (z_bot_inner + z_top_inner) / 2;
  return {
    build_x, build_y, build_z, top_hat_extra, family, tier: input.tier, baseTier: tier.baseTier, door, brackets,
    rowName: frameRowName(family, input.tier), doorRowName: doorRowName(family, input.tier, door, rules),
    z_offset: rules.z_offset, top_hat_stock: rules.top_hat_stock, pv: tier.pv, band_h: tier.band_h,
    h_len_x: build_x + rules.member_margin, h_len_y: build_y + rules.member_margin, clear_under, top_hat,
    frame_h: z_top_inner - z_bot_inner + 2 * tier.band_h, z_bot_inner, z_top_inner, vert_zc, gantry_row_v: familyRule.gantryRow ? -vert_zc : null,
    panelThickness, gasket, spacing, coverage, topPanel, finish, stack, panelScrew, pitch
  };
}
const doorMountPoint = (params: FrameParams): FramePoint => ({ x: 0, y: round4(-(params.h_len_y / 2 + params.pv)), z: round4(params.vert_zc) });

export function frameMembers(params: FrameParams, rules: FrameRules = activeFrameRules(), door: FrameDoor | null = frameDoor(params, rules)): FrameMember[] {
  const tier = rules.tiers[params.tier], family = rules.families[params.family];
  const m = (role: MemberRole, profile: ExtrusionProfile, lengthMm: number, count: number): FrameMember => ({ role, profile, lengthMm: round4(lengthMm), partName: extrusionPartName(profile, lengthMm, params.finish), count });
  const members: FrameMember[] = [
    m('vertical', tier.verticalProfile, params.frame_h, 4), m('bottom-x', tier.bandProfile, params.h_len_x, 2),
    m('bottom-y', tier.bandProfile, params.h_len_y, 2), m('top-x', tier.bandProfile, params.h_len_x, 2), m('top-y', tier.bandProfile, params.h_len_y, 2)
  ];
  if (family.fixedGantry) members.push(m('gantry-y', tier.gantryProfile, params.h_len_y, 2));
  if (family.flyingGantryMember) members.push(m('flying-gantry-y', rules.flyingGantry.profile, params.build_y + rules.flyingGantry.len_offset, rules.flyingGantry.count));
  if (family.rearMembers) members.push(m('rear', rules.rear_profile, params.build_x + rules.rear_len_offset, 1), m('rear-middle-vertical', rules.rear_profile, familyValue(params.clear_under, 'clear_under', params.family), 1));
  if (family.bedSupports) members.push(m('bed-support', rules.bedSupport.profile, params.h_len_y, rules.bedSupport.count));
  if (door) members.push(m('door-vertical', door.verticalProfile, door.verticalLengthMm, 2), m('door-horizontal', door.horizontalProfile, door.horizontalLengthMm, 2));
  return members;
}

interface PanelHoleGrid {
  nx: number;
  ny: number;
  sx: number;
  sy: number;
  us: number[];
  vs: number[]
}
export function panelHoleGrid(widthMm: number, heightMm: number, rules: FrameRules = DEFAULT_FRAME_RULES, pitch: number = rules.panel.target_pitch): PanelHoleGrid {
  const { edge_inset, minIntervals } = rules.panel;
  const target_pitch = positive(pitch, 'target pitch');
  const spanW = positive(widthMm, 'panel width') - 2 * edge_inset;
  const spanH = positive(heightMm, 'panel height') - 2 * edge_inset;
  if (spanW <= 0 || spanH <= 0) throw new RangeError(`frame-model: panel ${widthMm}x${heightMm} is too small for a ${edge_inset} mm edge inset`);
  const nx = Math.max(minIntervals, Math.round(spanW / target_pitch));
  const ny = Math.max(minIntervals, Math.round(spanH / target_pitch));
  const sx = spanW / nx;
  const sy = spanH / ny;
  const axis = (span: number, n: number, step: number) => Array.from({ length: n + 1 }, (_, i) => round4(-span / 2 + i * step));
  return { nx, ny, sx: round4(sx), sy: round4(sy), us: axis(spanW, nx, sx), vs: axis(spanH, ny, sy) };
}
export function panelMargin(faceWidthMm: number, coverage: PanelCoverage, rules: FrameRules = DEFAULT_FRAME_RULES): number {
  const margin = rules.panel.outer_margin;
  if (coverage !== 'full') return margin;
  return positive(faceWidthMm, 'member face width') > margin ? faceWidthMm : margin;
}
export function panelHoleLines(marginMm: number, rules: FrameRules = DEFAULT_FRAME_RULES): number[] {
  const inset = rules.panel.edge_inset, inner = positive(marginMm, 'panel margin') - inset;
  if (inner < inset) throw new RangeError(`frame-model: a ${marginMm} mm margin is too narrow for a ${inset} mm edge inset`);
  return inner - inset > 1e-9 ? [inset, inner] : [inset];
}
export function zigzagLine(index: number, intervals: number, lines: number): number {
  if (lines < 2) return 0;
  return Math.min(index, intervals - index) % 2 === 0 ? 0 : 1;
}

function perimeterHoles(grid: PanelHoleGrid, cornerSite: HoleSite, w: number, h: number, uLines: readonly number[], vLines: readonly number[]): PanelHole[] {
  const holes: PanelHole[] = [];
  const hw = w / 2;
  const hh = h / 2;
  grid.vs.forEach((v, j) => grid.us.forEach((u, i) => {
    const onU = i === 0 || i === grid.nx, onV = j === 0 || j === grid.ny;
    if (!onU && !onV) return;
    holes.push({
      u: onU ? round4((i === 0 ? -1 : 1) * (hw - at(uLines, zigzagLine(j, grid.ny, uLines.length)))) : u,
      v: onV ? round4((j === 0 ? -1 : 1) * (hh - at(vLines, zigzagLine(i, grid.nx, vLines.length)))) : v,
      site: onU && onV ? cornerSite : 'slot'
    });
  }));
  return holes;
}

function framePanels(params: FrameParams, rules: FrameRules = DEFAULT_FRAME_RULES): FramePanel[] {
  const tier = rules.tiers[params.tier];
  const wallU = panelMargin(tier.verticalPanelFace, params.coverage, rules);
  const wallV = panelMargin(params.band_h, params.coverage, rules);
  const topM = panelMargin(tier.band_w, params.coverage, rules);
  const sideW = params.h_len_y + 2 * wallU;
  const backW = params.h_len_x + 2 * wallU;
  const wallH = params.z_top_inner - params.z_bot_inner + 2 * wallV;
  const topW = params.h_len_x + 2 * topM;
  const topH = params.h_len_y + 2 * topM;
  const uLines = panelHoleLines(wallU, rules);
  const vLines = panelHoleLines(wallV, rules);
  const topLines = panelHoleLines(topM, rules);
  const sideGrid = panelHoleGrid(sideW, wallH, rules, params.pitch);
  const sidePerim = perimeterHoles(sideGrid, 'slot', sideW, wallH, uLines, vLines);
  const sideHoles = rules.families[params.family].gantryRow
    ? [...sidePerim, ...sideGrid.us.slice(1, -1).map(u => ({ u, v: round4(familyValue(params.gantry_row_v, 'gantry_row_v', params.family)), site: 'slot' as const }))]
    : sidePerim;
  const make = (role: PanelRole, w: number, h: number, holes: PanelHole[], mu: number, mv: number, r = rules.panel.corner_radius): FramePanel =>
    ({ role, widthMm: round4(w), heightMm: round4(h), thicknessMm: params.panelThickness, cornerRadiusMm: r, holeDiaMm: rules.panel.hole_dia, holes, marginUMm: mu, marginVMm: mv, count: 1 });
  const topCorner = tier.verticalProfile === '4040-rounded' && topM > rules.panel.outer_margin ? tier.pv / 2 : rules.panel.corner_radius;
  const panels = [
    make('side-left', sideW, wallH, sideHoles, wallU, wallV),
    make('side-right', sideW, wallH, sideHoles.map(h => ({ ...h })), wallU, wallV),
    make('back', backW, wallH, perimeterHoles(panelHoleGrid(backW, wallH, rules, params.pitch), 'slot', backW, wallH, uLines, vLines), wallU, wallV)
  ];
  if (params.topPanel) panels.push(make('top', topW, topH, perimeterHoles(panelHoleGrid(topW, topH, rules, params.pitch), 'end', topW, topH, topLines, topLines), topM, topM, topCorner));
  return panels;
}

function frameGaskets(params: FrameParams, panels: readonly FramePanel[], rules: FrameRules = DEFAULT_FRAME_RULES): FrameGasket[] {
  if (!params.gasket) return [];
  const ringOf = (marginMm: number) => marginMm <= rules.panel.outer_margin ? rules.gasket.ring_width : rules.gasket.ring_width_full;
  return panels.map(item => {
    const radius = item.holeDiaMm / 2;
    const ringU = ringOf(item.marginUMm);
    const ringV = ringOf(item.marginVMm);
    if (item.widthMm <= 2 * ringU || item.heightMm <= 2 * ringV) throw new RangeError(`frame-model: a ${item.widthMm}x${item.heightMm} panel is too small for a ${ringU}/${ringV} mm gasket ring`);
    const holes = item.holes.filter(h => item.widthMm / 2 - Math.abs(h.u) + radius <= ringU + 1e-9 || item.heightMm / 2 - Math.abs(h.v) + radius <= ringV + 1e-9).map(h => ({ ...h }));
    return { role: item.role, widthMm: item.widthMm, heightMm: item.heightMm, thicknessMm: params.gasket, ringWidthMm: ringU, ringWidthVMm: ringV, cornerRadiusMm: item.cornerRadiusMm, holeDiaMm: item.holeDiaMm, holes, openHoles: item.holes.length - holes.length, count: item.count };
  });
}

function frameGasketStrips(params: FrameParams, gaskets: readonly FrameGasket[], panels: readonly FramePanel[], rules: FrameRules = DEFAULT_FRAME_RULES): FrameGasketStrip[] {
  if (!params.gasket || !rules.families[params.family].gantryRow || !gaskets.length) return [];
  const rowV = round4(familyValue(params.gantry_row_v, 'gantry_row_v', params.family));
  const width = positive(rules.gasket.strip_width, 'gasket strip width');
  return gaskets.filter(r => r.openHoles > 0).map(ring => {
    const item = panels.find(c => c.role === ring.role);
    if (!item) throw new RangeError(`frame-model: the ${ring.role} gasket has no panel`);
    if (Math.abs(rowV) + width / 2 > (ring.heightMm - 2 * ring.ringWidthVMm) / 2) throw new RangeError(`frame-model: the ${ring.role} gantry row at v ${rowV} leaves no room for a ${width} mm strip inside the ring`);
    const lengthMm = round4(ring.widthMm - 2 * ring.ringWidthMm);
    const row = item.holes.filter(h => Math.abs(h.v - rowV) < 1e-6);
    if (row.length !== ring.openHoles) throw new RangeError(`frame-model: the ${ring.role} gasket leaves ${ring.openHoles} hole(s) open but its gantry row has ${row.length}`);
    const stray = row.find(h => Math.abs(h.u) + item.holeDiaMm / 2 > lengthMm / 2);
    if (stray) throw new RangeError(`frame-model: the gantry-row hole at u ${stray.u} runs off the ${lengthMm} mm strip`);
    return { role: ring.role, lengthMm, widthMm: width, thicknessMm: ring.thicknessMm, centreVMm: rowV, holeDiaMm: item.holeDiaMm, holes: row.map(h => ({ u: h.u, v: 0, site: h.site })), count: ring.count };
  });
}

export function frontOpeningCornerBracket(params: FrameParams, rules: FrameRules = DEFAULT_FRAME_RULES): CornerBracket | null {
  if (params.brackets === 'none' || params.door === 'none' || params.door === 'overlap') return null;
  const tier = rules.tiers[params.tier];
  return !tier || tier.cornerBracket === rules.bracket.frontOpening.bracket ? null : rules.bracket.frontOpening.bracket;
}
export const frameCornerBracketCount = (family: FrameFamily, rules: FrameRules = DEFAULT_FRAME_RULES): number =>
  rules.bracket.cornerCount - (requireRule(rules.families, family, 'family').bottomAlongYBrackets ? 0 : rules.bracket.bottomAlongYCount);
export const frameBottomAlongYBrackets = (family: FrameFamily, rules: FrameRules = DEFAULT_FRAME_RULES): boolean => requireRule(rules.families, family, 'family').bottomAlongYBrackets;

function frameBrackets(params: FrameParams, rules: FrameRules = DEFAULT_FRAME_RULES): FrameBracket[] {
  const mk = (role: BracketRole, type: CornerBracket, count: number): FrameBracket => {
    const s = rules.bracket.screwsEach[type];
    return { role, type, count, screwPart: FASTENER_NAMES.bracketScrew, screwsEach: s, tNutsEach: s };
  };
  const swap = frontOpeningCornerBracket(params, rules);
  const swapped = swap ? rules.bracket.frontOpening.count : 0;
  const brackets: FrameBracket[] = [];
  if (params.brackets !== 'none') {
    brackets.push(mk('corner', rules.tiers[params.tier].cornerBracket, frameCornerBracketCount(params.family, rules) - swapped));
    if (swap) brackets.push(mk('corner', swap, swapped));
  }
  if (rules.families[params.family].rearMembers) brackets.push(mk('rear-brace', rules.bracket.rearBrace, rules.bracket.rearBraceCount));
  return brackets;
}
function frameBedSupports(params: FrameParams, rules: FrameRules = DEFAULT_FRAME_RULES): FrameBedSupports | null {
  if (!rules.families[params.family].bedSupports) return null;
  const rule = rules.bedSupport;
  const x = round4(rule.centre_x);
  const corners = rule.count * rule.cornersEach;
  return {
    profile: rule.profile, lengthMm: round4(params.h_len_y), partName: extrusionPartName(rule.profile, params.h_len_y, params.finish), count: rule.count,
    xPositionsMm: [-x, x], zBottomMm: round4(params.z_bot_inner), zTopMm: round4(params.z_bot_inner + rule.heightMm), cornerName: rule.corner, cornerCount: corners,
    fasteners: { 'M5x10 BHCS': corners, 'M5 shim 1mm': corners, 'T-nut M5': corners, 'M5x16 BHCS': corners }
  };
}

export function railHoles(lengthMm: number, pitchMm: number): number[] {
  const length = positive(lengthMm, 'rail length');
  const pitch = positive(pitchMm, 'rail hole pitch');
  const count = Math.floor(length / pitch);
  if (count < 1) return [];
  const edge = (length - (count - 1) * pitch) / 2;
  return Array.from({ length: count }, (_, i) => round4(edge + i * pitch));
}
function frameRails(params: FrameParams, rules: FrameRules = DEFAULT_FRAME_RULES): FrameRail[] {
  const rule = rules.rail;
  const rail = (role: RailRole, profile: RailProfile, lengthMm: number, count: number): FrameRail => {
    const s = rule.sections[profile];
    if (!s) throw new RangeError(`frame-model: no section on record for the ${String(profile)} rail`);
    const holes = railHoles(lengthMm, s.hole_p);
    return { role, profile, lengthMm: round4(lengthMm), partName: railPartName(profile, lengthMm), count, widthMm: s.widthMm, heightMm: s.heightMm, holes, throughDiaMm: s.hole_dia, counterboreDiaMm: s.counterbore_dia, counterboreDepthMm: s.counterbore_depth, leadInChamferMm: s.lead_in_chamfer, screwsEach: holes.length, tNutsEach: holes.length };
  };
  const rails = [rail('y-rail', rule.yProfile, params.build_y + rule.len_offset, rule.yCount)];
  if (rules.families[params.family].zRails) rails.push(rail('z-rail', rule.zProfile, params.build_z + rule.len_offset, rule.zCount));
  return rails;
}
function frameDoor(params: FrameParams, rules: FrameRules = DEFAULT_FRAME_RULES): FrameDoor | null {
  if (params.door === 'none') return null;
  const style: PresentDoorStyle = params.door, rowName = params.doorRowName;
  if (rowName === null) throw new RangeError(`frame-model: the ${style} door has no configuration row name`);
  const openWidthMm = params.h_len_x, openHeightMm = params.z_top_inner - params.z_bot_inner;
  const base = { style, rowName, openWidthMm: round4(openWidthMm), openHeightMm: round4(openHeightMm), panelThicknessMm: rules.door.panel_thickness, mountPointMm: doorMountPoint(params) };
  if (style === 'overlap') {
    const tier = rules.tiers[params.tier];
    const rounded = tier.verticalProfile === '4040-rounded';
    const reach = rounded ? rules.door.roundedOverlapVertical.width : params.pv;
    return {
      ...base, outerWidthMm: round4(openWidthMm + 2 * reach), outerHeightMm: round4(params.frame_h), depthMm: null, standoffMm: rules.door.door_gap,
      verticalProfile: rounded ? rules.door.roundedOverlapVertical.profile : tier.pv === 20 ? '2020' : '2040', verticalLengthMm: round4(params.frame_h),
      horizontalProfile: tier.band_h === 20 ? '2020' : '2040', horizontalLengthMm: round4(openWidthMm),
      panelWidthMm: round4(openWidthMm + 2 * rules.door.slot_engage), panelHeightMm: round4(openHeightMm + 2 * rules.door.slot_engage), foamStripCount: rules.door.foamStripCount
    };
  }
  const flush = rules.door.flush[style];
  const outerW = openWidthMm - rules.door.flush_clearance;
  const outerH = openHeightMm - rules.door.flush_clearance;
  const innerW = outerW - 2 * flush.profile_width, innerH = outerH - 2 * flush.profile_width;
  return {
    ...base, outerWidthMm: round4(outerW), outerHeightMm: round4(outerH), depthMm: flush.depth, standoffMm: 0,
    verticalProfile: flush.profile, verticalLengthMm: round4(outerH), horizontalProfile: flush.profile, horizontalLengthMm: round4(innerW),
    panelWidthMm: round4(innerW + 2 * flush.panel_engage), panelHeightMm: round4(innerH + 2 * flush.panel_engage), foamStripCount: flush.foamStripCount
  };
}

const emptyFasteners = (): FrameFasteners => ({ 'M5x8 BHCS': 0, 'M5x10 BHCS': 0, 'T-nut M5': 0 });
function addFasteners(into: FrameFasteners, from: FrameFasteners) {
  into['M5x8 BHCS'] += from['M5x8 BHCS'];
  into['M5x10 BHCS'] += from['M5x10 BHCS'];
  into['T-nut M5'] += from['T-nut M5'];
  if (from['M5x12 BHCS']) into['M5x12 BHCS'] = (into['M5x12 BHCS'] || 0) + from['M5x12 BHCS'];
}
export function frameFastenerCounts(model: FrameModel, scope: 'core' | 'added' | 'total' = 'total'): FrameFasteners {
  const total = emptyFasteners();
  if (scope !== 'added') for (const item of model.panels) {
    const out: FrameFasteners = { 'M5x8 BHCS': 0, 'M5x10 BHCS': 0, 'T-nut M5': item.holes.filter(h => h.site === 'slot').length * item.count };
    out[model.params.panelScrew] = item.holes.length * item.count;
    addFasteners(total, out);
  }
  for (const item of model.brackets)
    if (scope === 'total' || (scope === 'core') === (item.role === 'corner')) addFasteners(total, { 'M5x8 BHCS': 0, 'M5x10 BHCS': item.count * item.screwsEach, 'T-nut M5': item.count * item.tNutsEach });
  return total;
}

const PANEL_PART_NAMES: Record<PanelRole, string> = { 'side-left': 'Side panel', 'side-right': 'Side panel', back: 'Back panel', top: 'Top panel' };
export const gasketPartName = (item: { widthMm: number; heightMm: number; ringWidthMm?: number; ringWidthVMm?: number }, rules: FrameRules = DEFAULT_FRAME_RULES) => {
  const std = rules.gasket.ring_width;
  const ru = item.ringWidthMm ?? std;
  const rv = item.ringWidthVMm ?? ru;
  return `Gasket ${mmLabel(item.widthMm)}x${mmLabel(item.heightMm)}${ru === std && rv === std ? '' : ` ring ${mmLabel(ru)}/${mmLabel(rv)}`}`;
};
export const gasketStripPartName = (item: Pick<FrameGasketStrip, 'lengthMm' | 'widthMm'>) => `Gasket strip ${mmLabel(item.lengthMm)}x${mmLabel(item.widthMm)}`;

function frameBom(model: FrameModel): FrameBomRow[] {
  const rows: FrameBomRow[] = [];
  const push = (name: string, kind: FrameBomRow['kind'], quantity: number) => {
    const found = rows.find(r => r.name === name && r.kind === kind);
    if (found) found.quantity += quantity; else rows.push({ name, kind, quantity });
  };
  const pushMap = (map: Readonly<Record<string, number | undefined>> | null | undefined) => {
    if (map) for (const [n, q] of Object.entries(map)) if (q) push(n, 'fastener', q);
  };
  model.members.forEach(i => push(i.partName, 'extrusion', i.count));
  const thick = model.params.panelThickness === DEFAULT_PANEL_THICKNESS ? '' : ` (${model.params.panelThickness}mm)`;
  model.panels.forEach(i => push(PANEL_PART_NAMES[i.role] + thick, 'panel', i.count));
  model.gaskets.forEach(i => push(gasketPartName(i), 'gasket', i.count));
  (model.gasketStrips || []).forEach(i => push(gasketStripPartName(i), 'gasket', i.count));
  if (model.door) {
    push('Door panel', 'door', 1);
    if (model.door.foamStripCount) push('Foam Tape (3mm)', 'door', model.door.foamStripCount);
  }
  model.brackets.forEach(i => push(hardwareLabel(i.type), 'bracket', i.count));
  (model.rails || []).forEach(i => push(i.partName, 'rail', i.count));
  pushMap(model.railFasteners as unknown as Record<string, number>);
  if (model.bedSupports) {
    push(hardwareLabel(model.bedSupports.cornerName), 'bracket', model.bedSupports.cornerCount);
    pushMap(model.bedSupports.fasteners as unknown as Record<string, number>);
  }
  pushMap(model.fasteners as unknown as Record<string, number | undefined>);
  return rows;
}

export function buildFrameModel(input: FrameInput, rules: FrameRules = activeFrameRules()): FrameModel {
  const params = frameParams(input, rules);
  const door = frameDoor(params, rules);
  const panels = framePanels(params, rules);
  const gaskets = frameGaskets(params, panels, rules), rails = frameRails(params, rules);
  const railFasteners: RailFasteners = { 'M3x8 SHCS': rails.reduce((s, r) => s + r.screwsEach * r.count, 0), 'T-nut M3': rails.reduce((s, r) => s + r.tNutsEach * r.count, 0) };
  const model: FrameModel = {
    input, params, members: frameMembers(params, rules, door), panels, rails, railFasteners,
    gaskets, gasketStrips: frameGasketStrips(params, gaskets, panels, rules), brackets: frameBrackets(params, rules),
    bedSupports: frameBedSupports(params, rules), door, doorMount: doorMountPoint(params), fasteners: emptyFasteners(), bom: []
  };
  model.fasteners = frameFastenerCounts(model, 'total');
  model.bom = frameBom(model);
  return model;
}
