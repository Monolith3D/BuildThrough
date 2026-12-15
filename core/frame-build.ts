import { DEFAULT_PANEL_THICKNESS, buildFrameModel, gasketPartName, gasketStripPartName, hardwareLabel, type FrameModel } from './frame-model.js';
import { frameInputFromConfig, gantryIncludeField } from './frame-config.js';
import { frameHardware, type HardwareInstance } from './frame-hardware.js';
import { printerFrameModel, printerGantrySelection, printerRearShiftMm, shiftPrinterRear, type PrinterGantryConfig } from './printer-config.js';
import { framePlacements, type FramePlacement } from './frame-placement.js';
import { plateDxf } from './profile-sweep.js';
import { PROJECT_STATE } from './state-project.js';
import type { BuildMatrix } from './build-lanes.js';

export const FRAME_KEY_PREFIX = 'frame|';
export const FRAME_GENERATOR = 'frame';
export { OVERLAY_LAYER as FRAME_LAYER } from './project-plugins.js';
export const frameGenerated = () => PROJECT_STATE.DS?.generated === FRAME_GENERATOR;
export const carriesOwnGantry = () => !!PROJECT_STATE.DS?.printer?.source;

export type FrameGroup = 'printer-frame' | 'printer-panels' | 'printer-doors' | 'printer-gantry';
export const FRAME_GROUP_INCLUDE: Readonly<Record<Exclude<FrameGroup, 'printer-gantry'>, string>> = Object.freeze({ 'printer-frame': 'with_frame', 'printer-panels': 'with_panels', 'printer-doors': 'with_doors' });

export function placementGroup(item: FramePlacement): FrameGroup {
  if (item.kind === 'door-member' || item.kind === 'door-panel') return 'printer-doors';
  if (item.kind === 'panel' || item.kind === 'gasket' || item.kind === 'gasket-strip') return 'printer-panels';
  return ['flying-gantry-y', 'rear', 'y-rail'].includes(item.role) ? 'printer-gantry' : 'printer-frame';
}
const gantryOwnedHardware = (owner: string) => owner.startsWith('rail-y-rail|') || owner.startsWith('bracket-rear|');
export const hardwareGroup = (owner: string): FrameGroup => owner.startsWith('panel-') ? 'printer-panels' : gantryOwnedHardware(owner) ? 'printer-gantry' : 'printer-frame';

export function instanceName(item: FramePlacement, partNames: Map<string, string>) {
  if (item.kind === 'door-panel') return 'Door panel';
  if (item.kind === 'gasket' && item.panel) return gasketPartName(item.panel);
  if (item.kind === 'gasket-strip' && item.panel) return gasketStripPartName({ lengthMm: item.panel.widthMm, widthMm: item.panel.heightMm });
  if (item.kind === 'panel') return item.role === 'back' ? 'Back panel' : item.role === 'top' ? 'Top panel' : 'Side panel';
  return partNames.get(item.role) || String(item.role);
}
export const bomName = (item: FramePlacement, partNames: Map<string, string>) =>
  instanceName(item, partNames) + (item.kind === 'panel' && item.panel && item.panel.thicknessMm !== DEFAULT_PANEL_THICKNESS ? ` (${item.panel.thicknessMm}mm)` : '');

export interface FrameBuild {
  model: FrameModel;
  placements: FramePlacement[];
  hardware: HardwareInstance[];
  partNames: Map<string, string>;
  rearShift: number;
  printer: boolean
}

export function frameBuild(matrix: BuildMatrix | null | undefined, config: Record<string, unknown>, size: Record<string, unknown> | null | undefined, { ownGantry, hardware: withHardware = true }: { ownGantry: boolean; hardware?: boolean }): FrameBuild {
  const input = frameInputFromConfig(matrix, config, size as Record<string, number> | null | undefined);
  if (config.with_doors === 'N') input.door = 'none';
  const printer = !!matrix?.axes?.some(a => a.id === 'protrusion');
  const rearShift = printer ? printerRearShiftMm(printerGantrySelection(config as PrinterGantryConfig, matrix)) : 0;
  const model = printer ? printerFrameModel(input) : buildFrameModel(input);
  let placements = framePlacements(model);
  let hardware = withHardware ? frameHardware(model, placements) : [];
  if (ownGantry) {
    const gantryInclude = gantryIncludeField(matrix);
    placements = placements.filter(i => placementGroup(i) !== 'printer-gantry' && (i.role !== 'gantry-y' || config[gantryInclude] === 'N'));
    hardware = hardware.filter(i => !gantryOwnedHardware(i.owner));
  }
  if (config.with_frame === 'N') {
    placements = [];
    hardware = [];
  }
  if (config.with_panels === 'N') {
    placements = placements.filter(i => placementGroup(i) !== 'printer-panels');
    hardware = hardware.filter(i => !i.owner.startsWith('panel-'));
  }
  if (config.with_doors === 'N') placements = placements.filter(i => placementGroup(i) !== 'printer-doors');
  if (printer) {
    shiftPrinterRear(placements, rearShift);
    hardware = hardware.filter(p => !p.owner.startsWith('bracket-rear|'));
  }
  return { model, placements, hardware, partNames: new Map([...model.members, ...model.rails].map(p => [p.role, p.partName])), rearShift, printer };
}

export function frameBuildLines(build: FrameBuild): { name: string; quantity: number; include: string; piece: string }[] {
  const lines: { name: string; quantity: number; include: string; piece: string }[] = [];
  const add = (name: string, group: FrameGroup, quantity: number, piece: string) => {
    if (group === 'printer-gantry' || !quantity) return;
    const include = FRAME_GROUP_INCLUDE[group];
    const found = lines.find(l => l.name === name && l.include === include);
    if (found) found.quantity += quantity; else lines.push({ name, quantity, include, piece });
  };
  build.placements.forEach(i => add(bomName(i, build.partNames), placementGroup(i), 1, instanceName(i, build.partNames)));
  if (build.placements.length && !build.placements.some(i => i.role === 'gantry-y')) {
    const fixedY = build.model.members.find(i => i.role === 'gantry-y');
    if (fixedY) add(fixedY.partName, 'printer-frame', fixedY.count, '');
  }
  build.hardware.forEach(i => {
    const label = hardwareLabel(i.part);
    add(label, hardwareGroup(i.owner), 1, label);
  });
  if (build.placements.some(i => i.kind === 'door-panel')) add('Foam Tape (3mm)', 'printer-doors', build.model.door?.foamStripCount || 0, '');
  return lines;
}

const DXF_PLATES: readonly FramePlacement['kind'][] = ['panel', 'door-panel', 'gasket', 'gasket-strip'];
export function frameCutFiles(build: FrameBuild): { name: string; text: string; quantity: number; include: string }[] {
  const files = new Map<string, { name: string; text: string; quantity: number; include: string }>();
  for (const item of build.placements) {
    if (!DXF_PLATES.includes(item.kind) || !item.panel) continue;
    const group = placementGroup(item);
    if (group === 'printer-gantry') continue;
    const name = bomName(item, build.partNames), found = files.get(name);
    if (found) found.quantity++;
    else files.set(name, { name: name + '.dxf', text: plateDxf(item.panel), quantity: 1, include: FRAME_GROUP_INCLUDE[group] });
  }
  return [...files.values()];
}
