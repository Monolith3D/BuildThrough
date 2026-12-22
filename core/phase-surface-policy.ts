import type { PhaseName } from './primitives.js';

export interface DeployFlags {
  guidedSetup: boolean;
  deliverables: boolean;
}

export const DEFAULT_DEPLOY_FLAGS: Readonly<DeployFlags> = Object.freeze({
  guidedSetup: false,
  deliverables: true
});

export interface PhaseSurface {
  id: string;
  phase: PhaseName;
  label: string;
  note: string;
  projectScoped?: boolean;
  capability?: string;
  defaultOff?: boolean;
  deployFlag?: keyof DeployFlags
}

export const PHASE_SURFACES: PhaseSurface[] = [
  { id: 'builder.introduction', phase: 'Plan', label: 'Introduction', note: 'Project introduction', capability: 'introduction', projectScoped: true },
  { id: 'builder.primer', phase: 'Plan', label: 'Before you build', note: 'What to decide, buy and check first', projectScoped: true },
  { id: 'builder.guide', deployFlag: 'guidedSetup', phase: 'Plan', label: 'Guided setup', note: 'Starting-point recommendation', capability: 'guide', projectScoped: true },
  { id: 'builder.project-selector', phase: 'Plan', label: 'Project selector', note: 'Project platforms, their parts and builds of several parts', projectScoped: true, defaultOff: true },
  { id: 'builder.configure', phase: 'Configure', label: 'Configure', note: 'Decision-tree options', capability: 'configure' },
  { id: 'builder.configure-sizing', phase: 'Configure', label: 'Build size', note: 'X and Y build size in Configure', projectScoped: true, defaultOff: true },
  { id: 'builder.parametric-scene', phase: 'Configure', label: 'Any size', note: 'Every offered build size, drawn from the size recipe of the project', projectScoped: true, defaultOff: true },
  { id: 'builder.downloads-only', phase: 'Configure', label: 'Downloads only', note: 'Options and downloads, with no 3D model', projectScoped: true, defaultOff: true },
  { id: 'builder.download', deployFlag: 'deliverables', phase: 'Download', label: 'Download package', note: 'Files and BOM from the current build', capability: 'download' },
  { id: 'builder.step-download', deployFlag: 'deliverables', phase: 'Download', label: 'STEP download', note: 'The configured build as one STEP file', projectScoped: true, defaultOff: true },
  { id: 'builder.prepare', deployFlag: 'deliverables', phase: 'Prepare', label: 'Prepare checks', note: 'Checks before assembly', capability: 'prepare' },
  { id: 'builder.stage-tiles', phase: 'Assemble', label: 'Assembly stages', note: 'Stage picker', capability: 'stages' },
  { id: 'builder.stage-preview', phase: 'Assemble', label: 'Stage playback', note: 'Animated assembly instructions', capability: 'stages' },
  { id: 'builder.verify', phase: 'Verify', label: 'Verify', note: 'Post-assembly checks', capability: 'verify' }
];

export function phaseSurfaceById(id: string) {
  return PHASE_SURFACES.find(s => s && s.id === id) || null;
}

export function phaseSurfaceDefaultEnabled(surfaceId: string, projectKey = '') {
  const surface = phaseSurfaceById(surfaceId);
  if (!surface) return false;
  if (surface.defaultOff) return false;
  if (surface.projectScoped) {
    return !!projectKey;
  }
  return true;
}

export function configuredSurfaceEnabled(surfaceId: string, projectKey: string, availability: unknown): boolean {
  if (!phaseSurfaceById(surfaceId)) return false;
  const saved = availability as Record<string, unknown> | null | undefined;
  const project = saved && saved[projectKey];
  if (project && typeof project === 'object' && Object.prototype.hasOwnProperty.call(project, surfaceId)) {
    return !!(project as Record<string, unknown>)[surfaceId];
  }
  return phaseSurfaceDefaultEnabled(surfaceId, projectKey);
}

export function deploymentFlagAllowsSurface(surfaceId: string, flags: Partial<DeployFlags>): boolean {
  const surface = phaseSurfaceById(surfaceId);
  return !!surface && (!surface.deployFlag || !!flags[surface.deployFlag]);
}

export function deploymentSurfaceState(projectKey: string, availability: unknown, flags: Partial<DeployFlags> = DEFAULT_DEPLOY_FLAGS): Record<string, boolean> {
  if (!projectKey) throw new Error('A release surface policy requires a project key');
  return Object.fromEntries(PHASE_SURFACES.map(surface => [
    surface.id, configuredSurfaceEnabled(surface.id, projectKey, availability) && deploymentFlagAllowsSurface(surface.id, flags)
  ]));
}
