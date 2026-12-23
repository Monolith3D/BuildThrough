import * as dsreg from './dataset_registry.ts';
import { OperationError } from '../server/errors.ts';
import { readText } from '../server/files.ts';
import { isObject } from '../server/json_value.ts';
import { deepCopy, dumps, objectKeys, parse } from '../server/storage_json.ts';
import { got } from '../server/checked.ts';
import { projectsHomeLanes } from '../core/builder-settings-document.ts';
import { DEFAULT_DEPLOY_FLAGS, PHASE_SURFACES, deploymentSurfaceState } from '../core/phase-surface-policy.ts';
import { builderFile, settingsWithProjects, surfaceDerivedKeys, surfaceProjectNames, surfaceRegistryFields } from '../server/project_files.ts';

type Dict = Record<string, unknown>;
export type SurfaceState = Record<string, boolean>;

export const ROOT = dsreg.registryConfig.BUILDER_ROOT;
export const SETTINGS_PATH = builderFile(ROOT, 'settings');
export const SURFACE_REGISTRY_FIELDS: Record<string, readonly string[]> = surfaceRegistryFields();
export const SURFACE_DERIVED_ARTIFACTS: Record<string, readonly string[]> = surfaceDerivedKeys();
export const SURFACE_PROJECT_FILES: Record<string, readonly string[]> = surfaceProjectNames();
export const SURFACE_RUNTIME_FILES: Record<string, readonly string[]> = {
  'builder.project-selector': ['builder/project-picker.js', 'builder/card-film.js', 'core/card-films.js'],
  'builder.downloads-only': ['builder/downloads-entry.js'],
};
export const SURFACES_NEEDING_PROFILES: readonly string[] = ['builder.configure-sizing', 'builder.step-download', 'builder.parametric-scene'];

export const scopeHooks = {
  settingsDocument: (target: string | null = null): Dict => {
    let doc: unknown = null;
    try { doc = parse(readText(target ?? SETTINGS_PATH)); } catch { if (target !== null) return {}; doc = {}; }
    return isObject(doc) ? settingsWithProjects(doc) : {};
  },
  deployFlagDefaults: (): Record<string, boolean> => ({ ...DEFAULT_DEPLOY_FLAGS }),
};

export const projectSurfaces = (): string[] => PHASE_SURFACES.map(s => s.id);
export const surfaceDefaultOff = (): string[] => PHASE_SURFACES.filter(s => s.defaultOff).map(s => s.id);
export const surfaceDeployFlag = (): Record<string, string> => Object.fromEntries(PHASE_SURFACES.flatMap(s => s.deployFlag ? [[s.id, s.deployFlag]] : []));
export const surfaceRuntimeModules = (): string[] => Object.values(SURFACE_RUNTIME_FILES).flat().filter(item => /\.m?js$/.test(item));
export const settingsDocument = (target: string | null = null): Dict => scopeHooks.settingsDocument(target);
export const deployFlagDefaults = (): Record<string, boolean> => scopeHooks.deployFlagDefaults();

const boolMap = (v: unknown): Record<string, boolean> =>
  isObject(v) ? Object.fromEntries(objectKeys(v).flatMap(k => {
    const b = v[k];
    return typeof b === 'boolean' ? [[k, b]] : [];
  })) : {};

export const projectAvailability = (settings: Dict | null = null): Record<string, boolean> => boolMap((settings ?? settingsDocument()).projectAvailability);
export const phaseSurfaces = (settings: Dict | null = null): Record<string, Record<string, boolean>> => {
  const raw = (settings ?? settingsDocument()).phaseSurfaces;
  return isObject(raw) ? Object.fromEntries(objectKeys(raw).flatMap(p => isObject(raw[p]) ? [[p, boolMap(raw[p])]] : [])) : {};
};
export const projectShipped = (projectId: string, settings: Dict | null = null): boolean => projectAvailability(settings ?? settingsDocument())[projectId] ?? true;
export const surfaceState = (projectId: string, settings: Dict | null = null, flags: Record<string, boolean> | null = null): SurfaceState =>
  deploymentSurfaceState(projectId, phaseSurfaces(settings ?? settingsDocument()), flags ?? deployFlagDefaults());

function enabled(state: SurfaceState, surface: string): boolean {
  if (!Object.hasOwn(state, surface)) throw new OperationError(`surface state does not record ${surface}`);
  return Boolean(state[surface]);
}

export const unrecordedSurfaces = (state: SurfaceState): string[] => projectSurfaces().filter(s => !Object.hasOwn(state, s) || typeof state[s] !== 'boolean');
export const withheldSurfaces = (state: SurfaceState): string[] => projectSurfaces().filter(s => !enabled(state, s));
export const needsProfiles = (state: SurfaceState): boolean => SURFACES_NEEDING_PROFILES.some(s => enabled(state, s));

export function surfaceProjectFiles(state: SurfaceState): string[] {
  return [...new Set(Object.entries(SURFACE_PROJECT_FILES).filter(([s]) => enabled(state, s)).flatMap(([, owned]) => owned))];
}

export function withheldSurfaceProjectFiles(state: SurfaceState): string[] {
  const shipped = new Set(surfaceProjectFiles(state));
  return [...new Set(Object.entries(SURFACE_PROJECT_FILES).filter(([s]) => !enabled(state, s)).flatMap(([, owned]) => owned).filter(n => !shipped.has(n)))];
}

export function runtimeAssetState(projects: readonly string[], settings: Dict): Record<string, boolean> {
  const flags = Object.fromEntries(objectKeys(DEFAULT_DEPLOY_FLAGS).map(k => [k, true]));
  const states = new Map(projects.map(p => [p, surfaceState(p, settings, flags)]));
  const required = Object.fromEntries(Object.values(SURFACE_RUNTIME_FILES).flat().map(item => [item, false]));
  const listsProjects = !projectsHomeLanes(settings).dev;
  for (const [surface, owned] of Object.entries(SURFACE_RUNTIME_FILES)) {
    if (projects.some(p => enabled(got(states, p), surface)) || (listsProjects && surface === 'builder.project-selector')) {
      for (const item of owned) required[item] = true;
    }
  }
  return required;
}

export function scopeDatasetRow(row: Dict, state: SurfaceState): Dict {
  const scoped = deepCopy(row);
  for (const [surface, fields] of Object.entries(SURFACE_REGISTRY_FIELDS)) if (!enabled(state, surface)) for (const f of fields) delete scoped[f];
  const derived: Dict = isObject(scoped.derived) && Object.keys(scoped.derived).length ? { ...scoped.derived } : {};
  for (const [surface, artifacts] of Object.entries(SURFACE_DERIVED_ARTIFACTS)) {
    if (!enabled(state, surface)) for (const a of artifacts) if (Object.hasOwn(derived, a)) derived[a] = false;
  }
  if (Object.keys(derived).length) scoped.derived = derived;
  return scoped;
}

export function bundlePhaseSurfaces(projects: readonly string[], settings: Dict | null = null, flags: Record<string, boolean> | null = null): Record<string, Record<string, boolean>> {
  const current = settings ?? settingsDocument(), resolved = flags ?? deployFlagDefaults();
  return Object.fromEntries(projects.map(p => {
    const state = surfaceState(p, current, resolved);
    return [p, Object.fromEntries(projectSurfaces().map(s => [s, enabled(state, s)]))];
  }));
}

export function scopeReport(registry: dsreg.Registry, settings: Dict | null = null): Dict {
  const current = settings ?? settingsDocument(), flags = deployFlagDefaults();
  return {
    deployFlags: flags,
    projects: objectKeys(registry.datasets ?? {}).map(dataset => {
      const row = registry.datasets[dataset] as Dict;
      const project = String(row.project || dataset);
      const shipped = projectShipped(project, current);
      return { dataset, project, shipped, withheldSurfaces: shipped ? withheldSurfaces(surfaceState(project, current, flags)) : projectSurfaces() };
    }),
  };
}

if (import.meta.main) process.stdout.write(dumps(scopeReport(dsreg.loadRegistry()), { indent: 2, ensureAscii: false }) + '\n');
