import { MATRIX_STATE } from '../../state-matrix.js';
import { CONFIGURATION_STATE } from '../../state-configuration.js';
import { frameInputFromConfig, printerPageLabel } from '../../frame-config.js';
import { matrixTabs, resolveBuildConfig } from '../../build-lanes.js';
import type { BuildConfig } from '../../build-lanes.js';
import { frameProfileFiles, frameRailProfileFiles, plateSection, profileFilePath } from '../../frame-geometry.js';
import { PROJECT_STATE } from '../../state-project.js';
import { carriesOwnGantry, frameBuild, hardwareGroup, instanceName, placementGroup } from '../../frame-build.js';
import { settledBuild } from '../adapter.js';
import { FINISH, multiply } from '../assembler.js';
import { toRowMajorClean } from '../step-structure.js';
import { partStepLink } from './part-library.js';
import { FRAME_CATALOG_FILE, hardwareLabel, isFrameCatalog, setFrameCatalog } from '../../frame-model.js';
import type { ExtrusionProfile } from '../../frame-model.js';
import type { FrameBuild, FrameGroup } from '../../frame-build.js';
import type { SectionProfile } from '../../frame-geometry.js';
import type { ExtrusionPart, Matrix16, RailPart, StepSource } from '../assembler.js';
import type { MissingSource, StepAdapter } from '../adapter.js';

const groupNames = (tabs: readonly { id: string; label?: string }[] | null): Readonly<Record<FrameGroup, string>> => ({
'printer-frame': printerPageLabel(tabs, 'frame'),
  'printer-panels': printerPageLabel(tabs, 'panels'), 'printer-doors': printerPageLabel(tabs, 'doors'), 'printer-gantry': printerPageLabel(tabs, 'frame')
});
const CORK = [181 / 255, 138 / 255, 90 / 255];
const PLATE_FINISH: Readonly<Record<string, readonly number[]>> = { gasket: CORK, 'gasket-strip': CORK, 'door-panel': [0.88, 0.93, 0.96] };
const SHEET = [0.79, 0.79, 0.79];

export const FRAME_HARDWARE_INDEX = 'frame-hardware.json';
export interface FrameHardwareIndex { parts: Readonly<Record<string, { file: string; matrix: Matrix16; credit?: string }>> }
export interface FrameStepParts {
  extrusions: ExtrusionPart[];
  rails: RailPart[];
  sources: StepSource[];
  missing: MissingSource[]
}

export function frameStepParts(build: FrameBuild, sections: Readonly<Partial<Record<string, SectionProfile>>>,
  hardware: FrameHardwareIndex | null = null, stepUrl: (link: string) => string | null = () => null, tabs: readonly { id: string; label?: string }[] | null = null): FrameStepParts {
  const GROUP_NAMES = groupNames(tabs);
  const out: FrameStepParts = { extrusions: [], rails: [], sources: [], missing: [] };
  const lacking = (what: string, reason: string) => {
    const known = out.missing.find(item => item.what === what);
    if (known) known.count = (known.count || 1) + 1;
    else out.missing.push({ what, count: 1, reason });
  };
  build.placements.forEach(item => {
    const name = instanceName(item, build.partNames) + ' (' + (item.panel ? '' : item.role.replace(/-/g, ' ') + ' ') + item.pos + ')';
    const group = [GROUP_NAMES[placementGroup(item)]];
    const matrix = toRowMajorClean(item.matrix);
    const profile = item.rail?.profile || item.profile;
    const section = profile ? sections[profile] : item.panel ? plateSection(item.panel) : undefined;
    if (!section) {
      lacking(instanceName(item, build.partNames), 'the ' + String(profile) + ' section is not loaded');
      return;
    }
    if (item.rail) out.rails.push({
name, profile: section, lengthMm: item.lengthMm, matrix, group, role: item.role, holes: {
zMm: item.rail.holes, throughDiaMm: item.rail.throughDiaMm,
        counterboreDiaMm: item.rail.counterboreDiaMm, counterboreDepthMm: item.rail.counterboreDepthMm, leadInChamferMm: item.rail.leadInChamferMm
}
});
    else out.extrusions.push({
name, profile: section, lengthMm: item.lengthMm, matrix, group, role: item.role,
      ...(item.panel ? { color: PLATE_FINISH[item.kind] || SHEET } : build.model.params.finish === 'natural' ? { color: FINISH.clearBeam } : {})
});
  });
  const sources = new Map<string, StepSource & { seats: Matrix16[] }>();
  build.hardware.forEach(item => {
    const label = hardwareLabel(item.part);
    const entry = hardware?.parts[label] ?? hardware?.parts[item.part];
    const url = entry ? stepUrl(partStepLink(entry.file)) : null;
    if (!entry || !url) {
      lacking(label, 'the Builder serves no STEP of it');
      return;
    }
    const group = GROUP_NAMES[hardwareGroup(item.owner)], id = url + '#' + group;
    let source = sources.get(id);
    if (!source) {
      source = { url, id, folder: group, label, group: [group, 'Hardware'], partName: label + (entry.credit ? ' (model: ' + entry.credit + ')' : ''), seats: [] };
      sources.set(id, source);
    }
    source.seats.push(multiply(toRowMajorClean(item.matrix), entry.matrix));
  });
  out.sources = [...sources.values()];
  const foam = build.placements.some(item => item.kind === 'door-panel') ? build.model.door?.foamStripCount || 0 : 0;
  if (foam) out.missing.push({ what: 'Foam Tape (3mm)', count: foam, reason: 'the Builder draws no door foam' });
  return out;
}

const profileFile = (id: string) => frameProfileFiles()[id as ExtrusionProfile] || frameRailProfileFiles()[id] || id;

export const frameStepAdapter = (sourceAdapter: (project: string) => StepAdapter | null): StepAdapter => ({
  id: 'frame',
  size() {
    const input = frameInputFromConfig(MATRIX_STATE.MAT, CONFIGURATION_STATE.treeCfg, CONFIGURATION_STATE.cfgSize);
    return { x: input.build_x, y: input.build_y };
  },
  async manifest(context) {
    const catalog = await context.fetchJson(context.base + FRAME_CATALOG_FILE).catch(() => null);
    if (isFrameCatalog(catalog)) setFrameCatalog(catalog);
    const matrix = context.matrix !== undefined ? context.matrix : MATRIX_STATE.MAT;
    const cfgSize = context.cfgSize !== undefined ? context.cfgSize : CONFIGURATION_STATE.cfgSize;
    const dataset = context.dataset !== undefined ? context.dataset : PROJECT_STATE.DS;
    const ownGantry = context.ownGantry !== undefined ? context.ownGantry : carriesOwnGantry();
    const build = frameBuild(matrix, context.config, cfgSize, { ownGantry });
    const sections: Record<string, SectionProfile> = {};
    await Promise.all([...new Set(build.placements.flatMap(item => item.rail ? [item.rail.profile] : item.profile ? [item.profile] : []))].map(async id => {
      const loaded = await context.fetchJson(profileFilePath(profileFile(id))).catch(() => null);
      if (loaded) sections[id] = loaded as SectionProfile;
    }));
    const hardware = await context.fetchJson(partStepLink(FRAME_HARDWARE_INDEX)).catch(() => null) as FrameHardwareIndex | null;
    const frame = frameStepParts(build, sections, hardware, context.sourceUrl, matrixTabs(matrix));
    const source = ownGantry && context.config.with_gantry !== 'N' ? sourceAdapter(String(dataset?.printer?.source)) : null;
    const gantry = source ? await source.manifest(context) : null;
    const own = gantry?.input;
    const size = { x: build.model.input.build_x, y: build.model.input.build_y };
    return {
input: {
name: context.label + ' ' + size.x + ' x ' + size.y, sources: [...(own?.sources || []), ...frame.sources], parts: own?.parts || [],
        extrusions: [...(own?.extrusions || []), ...frame.extrusions], rails: [...(own?.rails || []), ...frame.rails], belts: own?.belts || [], ...(own?.groups ? { groups: own.groups } : {})
},
      config: gantry?.config || (context.build ? context.build.config : matrix ? resolveBuildConfig(matrix, context.config as BuildConfig) : settledBuild(context.config, context.build).config), missing: [...(gantry?.missing || []), ...frame.missing], hidden: gantry?.hidden || [], size
};
  }
});
