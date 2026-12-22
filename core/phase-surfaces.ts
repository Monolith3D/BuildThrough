import { projectRecords } from './project-links.js';
import { AUTHORED_STATE } from './state-authored.js';
import { PROJECT_STATE } from './state-project.js';
import { SETTINGS_STATE } from './state-settings.js';
import { asRecord, isRecord } from './doc-check.js';
import { isLocalReview, localPathsShown } from './deploy-flags.js';
import { isPhaseName } from './primitives.js';
import { setDimensionSurfaceGate } from './dimensions.js';
import { PHASE_SURFACES, phaseSurfaceById, configuredSurfaceEnabled } from './phase-surface-policy.js';
export { PHASE_SURFACES, phaseSurfaceDefaultEnabled } from './phase-surface-policy.js';

const LSPHASE_SURFACES = 'monolith_builder_phase_surface_availability_v1';
export interface PhaseDocument { surfaces: Record<string, string | null>; narration: Record<string, { intro?: string }> }
interface PhaseAuthored { phases?: PhaseDocument }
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
export const isPhaseSurfaceWithheldForBuild = (surfaceId: string, projectKey: string, config: Record<string, unknown> | null | undefined) =>
  !localPathsShown() && surfacePathWithheld(SETTINGS_STATE.BUILDER_SETTINGS, surfaceId, projectKey, config);
export function surfacePathWithheld(settings: unknown, surfaceId: string, projectKey: string, config: Record<string, unknown> | null | undefined): boolean {
  if (!config || typeof config !== 'object') return false;
  const axes = asRecord(asRecord(asRecord(asRecord(settings)?.withheldSurfacePaths)?.[projectKey])?.[surfaceId]);
  return !!axes && Object.keys(axes).some(axisId => {
    const codes = axes[axisId], code = config[axisId];
    return Array.isArray(codes) && code != null && codes.some(entry => typeof entry === 'string' && entry === String(code));
  });
}
export const currentProjectKey = () => String(PROJECT_STATE.projKey || PROJECT_STATE.DS?.project || PROJECT_STATE.dsKey || '');
export const isPhaseSurfaceAvailable = (surfaceId: string, projectKey = currentProjectKey()) =>
  !!phaseSurfaceById(surfaceId) && (isLocalReview() || isPhaseSurfaceEnabled(surfaceId, projectKey));
export const isPhaseSurfaceOffered = (surfaceId: string, projectKey = currentProjectKey()) =>
  isPhaseSurfaceAvailable(surfaceId, projectKey) && !isPhaseSurfaceUnlisted(surfaceId, projectKey);

setDimensionSurfaceGate({ available: (id, project) => isPhaseSurfaceAvailable(id, project), offered: (id, project) => isPhaseSurfaceOffered(id, project) });
