import { projectRecords } from './project-links.js';
import { AUTHORED_STATE } from './state-authored.js';
import { PROJECT_STATE } from './state-project.js';
import { SETTINGS_STATE } from './state-settings.js';
import { asRecord, isRecord } from './doc-check.js';
import { isLocalReview, localPathsShown } from './deploy-flags.js';
import { PHASES, isPhaseName, type PhaseName } from './primitives.js';
import { setDimensionSurfaceGate } from './dimensions.js';
import { PHASE_SURFACES, phaseSurfaceById, configuredSurfaceEnabled, type PhaseSurface } from './phase-surface-policy.js';
export { PHASE_SURFACES, phaseSurfaceDefaultEnabled } from './phase-surface-policy.js';

const LSPHASE_SURFACES = 'monolith_builder_phase_surface_availability_v1';
export interface PhaseDocument { surfaces: Record<string, string | null>; narration: Record<string, { intro?: string }> }
interface PhaseAuthored { phases?: PhaseDocument }
export interface PhaseRun {
  g: string | null;
  start: number;
  end: number;
  n: number;
  phase?: string
}
interface PhasePlanItem { phase: PhaseName; surfaces: PhaseSurface[]; runs: PhaseRun[] }
type PhaseAvailability = Record<string, Record<string, boolean>>;

const validPhase = (value: unknown) => isPhaseName(value) ? value : '';
function phaseDoc(authored: PhaseAuthored | null | undefined = AUTHORED_STATE.AUTHORED): PhaseDocument {
  const doc = isRecord(authored) && isRecord(authored.phases) ? authored.phases : null;
  return {
    surfaces: doc && isRecord(doc.surfaces) ? doc.surfaces as Record<string, string | null> : {},
    narration: doc && isRecord(doc.narration) ? doc.narration as Record<string, { intro?: string }> : {}
  };
}

export function projectSurfacePhase(surfaceId: string, authored: PhaseAuthored | null | undefined = AUTHORED_STATE.AUTHORED) {
  const surface = phaseSurfaceById(surfaceId);
  if (!surface) return '';
  const saved = phaseDoc(authored).surfaces;
  return Object.prototype.hasOwnProperty.call(saved, surfaceId) ? validPhase(saved[surfaceId]) : surface.phase;
}

export function phaseNarration(phase: unknown, authored: PhaseAuthored | null | undefined = AUTHORED_STATE.AUTHORED) {
  const key = validPhase(phase), record = key && phaseDoc(authored).narration[key];
  return { intro: isRecord(record) && typeof record.intro === 'string' ? record.intro : '' };
}

export function phaseSurfaceAvailability(capabilities: Record<string, boolean> = {}) {
  return new Set(PHASE_SURFACES.filter(s => s.capability && capabilities[s.capability]).map(s => s.id));
}

export function projectPhasePlan({ surfaceIds = [], runs = [], authored = AUTHORED_STATE.AUTHORED }: { surfaceIds?: Iterable<string>; runs?: PhaseRun[]; authored?: PhaseAuthored | null } = {}) {
  const available = new Set(surfaceIds || []);
  const phaseItems = new Map<string, PhasePlanItem>(PHASES.map(phase => [phase, { phase, surfaces: [], runs: [] }]));
  for (const surface of PHASE_SURFACES) if (available.has(surface.id)) phaseItems.get(projectSurfacePhase(surface.id, authored))?.surfaces.push(surface);
  for (const run of runs || []) phaseItems.get(validPhase(run?.phase))?.runs.push(run);
  const items = PHASES.map(phase => phaseItems.get(phase)).filter((item): item is PhasePlanItem => !!item);
  return {
    items, active: [...PHASES], used: items.filter(item => item.surfaces.length || item.runs.length).map(item => item.phase),
    unassignedSurfaces: PHASE_SURFACES.filter(s => available.has(s.id) && !projectSurfacePhase(s.id, authored)),
    unassignedRuns: (runs || []).filter(run => !validPhase(run?.phase)),
    unavailableSurfaces: PHASE_SURFACES.filter(s => !available.has(s.id))
  };
}

export const projectJourney = (opts: { surfaceIds?: Iterable<string>; runs?: PhaseRun[]; authored?: PhaseAuthored | null } = {}) => projectPhasePlan(opts).active;

function loadPhaseSurfaceAvailability(): PhaseAvailability {
  const saved = SETTINGS_STATE.BUILDER_SETTINGS?.phaseSurfaces;
  if (saved && typeof saved === 'object') return saved;
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw: unknown = JSON.parse(localStorage.getItem(LSPHASE_SURFACES) || '{}');
    if (!isRecord(raw)) return {};
    const out: PhaseAvailability = {};
    for (const [project, surfaces] of Object.entries(raw)) if (isRecord(surfaces))
      out[project] = Object.fromEntries(Object.entries(surfaces).filter((e): e is [string, boolean] => typeof e[1] === 'boolean'));
    return projectRecords(out);
  } catch (_) { return {}; }
}

export const isPhaseSurfaceEnabled = (surfaceId: string, projectKey = '') => configuredSurfaceEnabled(surfaceId, projectKey, loadPhaseSurfaceAvailability());
export function isPhaseSurfaceUnlisted(surfaceId: string, projectKey = '') {
  if (isLocalReview()) return false;
  return asRecord(asRecord(SETTINGS_STATE.BUILDER_SETTINGS?.unlistedSurfaces)?.[projectKey])?.[surfaceId] === true;
}
export const isPhaseSurfaceWithheldForBuild = (surfaceId: string, projectKey: string, config: BuildChoices) =>
  !localPathsShown() && surfacePathWithheld(SETTINGS_STATE.BUILDER_SETTINGS, surfaceId, projectKey, config);
type BuildChoices = Record<string, unknown> | null | undefined;
const STAGES_SURFACE = 'builder.stage-preview';
function choicesNameBuild(choices: unknown, config: BuildChoices): boolean {
  const axes = asRecord(choices);
  if (!axes || !config || typeof config !== 'object') return false;
  return Object.keys(axes).some(axisId => {
    const codes = axes[axisId], code = config[axisId];
    return Array.isArray(codes) && code != null && codes.some(entry => typeof entry === 'string' && entry === String(code));
  });
}
const surfaceRuleNamesBuild = (settings: unknown, surfaceId: string, projectKey: string, config: BuildChoices): boolean =>
  choicesNameBuild(asRecord(asRecord(asRecord(settings)?.withheldSurfacePaths)?.[projectKey])?.[surfaceId], config);
const stageEntries = (settings: unknown, projectKey: string): Record<string, unknown> => asRecord(asRecord(asRecord(settings)?.stageReleases)?.[projectKey]) ?? {};

export const surfacePathWithheld = (settings: unknown, surfaceId: string, projectKey: string, config: BuildChoices): boolean =>
  surfaceRuleNamesBuild(settings, surfaceId, projectKey, config)
  && !(surfaceId === STAGES_SURFACE && Object.values(stageEntries(settings, projectKey)).some(entry => choicesNameBuild(entry, config)));
export const guidePartlyWithheld = (settings: unknown, projectKey: string, config: BuildChoices): boolean =>
  surfaceRuleNamesBuild(settings, STAGES_SURFACE, projectKey, config) && !surfacePathWithheld(settings, STAGES_SURFACE, projectKey, config);
export const stageWithheldForBuild = (settings: unknown, projectKey: string, stageId: string, config: BuildChoices): boolean =>
  surfaceRuleNamesBuild(settings, STAGES_SURFACE, projectKey, config) && !choicesNameBuild(stageEntries(settings, projectKey)[stageId], config);
export const currentProjectKey = () => String(PROJECT_STATE.projKey || PROJECT_STATE.DS?.project || PROJECT_STATE.dsKey || '');
export const isPhaseSurfaceAvailable = (surfaceId: string, projectKey = currentProjectKey()) =>
  !!phaseSurfaceById(surfaceId) && (isLocalReview() || isPhaseSurfaceEnabled(surfaceId, projectKey));
export const isPhaseSurfaceOffered = (surfaceId: string, projectKey = currentProjectKey()) =>
  isPhaseSurfaceAvailable(surfaceId, projectKey) && !isPhaseSurfaceUnlisted(surfaceId, projectKey);

setDimensionSurfaceGate({ available: (id, project) => isPhaseSurfaceAvailable(id, project), offered: (id, project) => isPhaseSurfaceOffered(id, project) });
