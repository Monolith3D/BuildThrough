import { currentProjectKey } from './state-project.js';
import { SETTINGS_STATE } from './state-settings.js';
import { asRecord } from './doc-check.js';
import { isLocalReview, localPathsShown } from './deploy-flags.js';
import { PHASE_SURFACES, phaseSurfaceById, configuredSurfaceEnabled } from './phase-surface-policy.js';
export { PHASE_SURFACES, phaseSurfaceDefaultEnabled } from './phase-surface-policy.js';

export const projectSurfacePhase = (surfaceId: string): string => phaseSurfaceById(surfaceId)?.phase ?? '';

export function phaseSurfaceAvailability(capabilities: Record<string, boolean> = {}) {
  return new Set(PHASE_SURFACES.filter(s => s.capability && capabilities[s.capability]).map(s => s.id));
}

export const isPhaseSurfaceEnabled = (surfaceId: string, projectKey = '') => configuredSurfaceEnabled(surfaceId, projectKey, SETTINGS_STATE.BUILDER_SETTINGS?.phaseSurfaces ?? {});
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
export const isPhaseSurfaceAvailable = (surfaceId: string, projectKey = currentProjectKey()) =>
  !!phaseSurfaceById(surfaceId) && (isLocalReview() || isPhaseSurfaceEnabled(surfaceId, projectKey));
