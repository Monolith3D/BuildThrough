import { currentProjectKey } from './state-project.js';
import { SETTINGS_STATE } from './state-settings.js';
import { isLocalReview } from './deploy-flags.js';
import { PHASE_SURFACES, phaseSurfaceById, configuredSurfaceEnabled } from './phase-surface-policy.js';
export { PHASE_SURFACES, phaseSurfaceDefaultEnabled } from './phase-surface-policy.js';

export const projectSurfacePhase = (surfaceId: string): string => phaseSurfaceById(surfaceId)?.phase ?? '';

export function phaseSurfaceAvailability(capabilities: Record<string, boolean> = {}) {
  return new Set(PHASE_SURFACES.filter(s => s.capability && capabilities[s.capability]).map(s => s.id));
}

export const isPhaseSurfaceEnabled = (surfaceId: string, projectKey = '') => configuredSurfaceEnabled(surfaceId, projectKey, SETTINGS_STATE.BUILDER_SETTINGS?.phaseSurfaces ?? {});
export const isPhaseSurfaceAvailable = (surfaceId: string, projectKey = currentProjectKey()) =>
  !!phaseSurfaceById(surfaceId) && (isLocalReview() || isPhaseSurfaceEnabled(surfaceId, projectKey));
