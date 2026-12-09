import { readFileSync } from 'node:fs';
import { DEFAULT_DEPLOY_FLAGS, PHASE_SURFACES, deploymentSurfaceState } from '../core/phase-surface-policy.js';

interface SurfaceRequest {
  project: string;
  phaseSurfaces?: Parameters<typeof deploymentSurfaceState>[1];
  flags?: Parameters<typeof deploymentSurfaceState>[2];
}

function isSurfaceRequest(value: unknown): value is SurfaceRequest {
  return !!value && typeof value === 'object' && typeof (value as {project?: unknown}).project === 'string'
    && !!(value as {project: string}).project;
}

const requests: unknown = JSON.parse(readFileSync(0, 'utf8'));
if (!Array.isArray(requests)) throw new Error('Expected an array of project surface requests');
const states = requests.map(request => {
  if (!isSurfaceRequest(request)) throw new Error('Missing project key');
  return deploymentSurfaceState(request.project, request.phaseSurfaces, request.flags ?? DEFAULT_DEPLOY_FLAGS);
});
process.stdout.write(JSON.stringify({
  schemaVersion: 1,
  catalog: {
    projectSurfaces: PHASE_SURFACES.map(surface => surface.id),
    defaultOff: PHASE_SURFACES.filter(surface => surface.defaultOff).map(surface => surface.id),
    deployFlags: DEFAULT_DEPLOY_FLAGS,
    surfaceDeployFlag: Object.fromEntries(PHASE_SURFACES.filter(surface => surface.deployFlag).map(surface => [surface.id, surface.deployFlag]))
  },
  states
}));
