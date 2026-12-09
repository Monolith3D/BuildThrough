import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { childFailure } from './child_failure.ts';
import * as dsreg from './dataset_registry.ts';
import { OperationError } from '../server/errors.ts';
import { readBytes, readText } from '../server/files.ts';
import { isObject } from '../server/json_value.ts';
import { deepCopy, dumps, objectKeys, parse } from '../server/storage_json.ts';
import { at, got } from '../server/checked.ts';
import { projectsHomeLanes } from '../core/builder-settings-document.ts';
import { builderFile, settingsWithProjects, surfaceDerivedKeys, surfaceProjectNames, surfaceRegistryFields } from '../server/project_files.ts';

type Dict = Record<string, unknown>;
export type SurfaceState = Record<string, boolean>;

export const ROOT = dsreg.registryConfig.BUILDER_ROOT;
export const SETTINGS_PATH = builderFile(ROOT, 'settings');
export const POLICY_FILES = [path.join(ROOT, 'core', 'phase-surface-policy.js'), path.join(ROOT, 'scripts', 'builder_surface_policy.ts')] as const;

function policyIdentityImpl(): string {
  return POLICY_FILES.map(file => crypto.createHash('sha256').update(readBytes(file)).digest('hex')).join(',');
}

function whichNode(): string | null {
  const directories = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const names = process.platform === 'win32' ? ['node.exe', 'node.cmd', 'node'] : ['node'];
  for (const directory of directories) {
    for (const name of names) {
      const candidate = path.join(directory, name);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
      }
    }
  }
  return null;
}

interface PolicyRun { status: number | null; stdout: string; stderr: string; signal?: NodeJS.Signals | null | undefined; error?: Error | undefined }

const POLICY_CACHE = new Map<string, string>();
let policyIdentityAtLoad: string | null = null;

export const scopeHooks = {
  node: (): string | null => whichNode() ?? (process.env.NODE || null),
  run: (node: string, payload: string): PolicyRun => {
    const result = spawnSync(node, [POLICY_FILES[1]], { input: payload, cwd: ROOT, encoding: 'utf8', timeout: 30000 });
    return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', signal: result.signal, error: result.error };
  },
  policyIdentity: policyIdentityImpl,
  settingsDocument: (target: string | null = null): Dict => settingsDocumentImpl(target),
  deployFlagDefaults: (): Record<string, boolean> => deployFlagDefaultsImpl(),
};

export function clearPolicyCache(): void {
  POLICY_CACHE.clear();
}

function executePolicy(payload: string, identity: string): string {
  const key = identity + '\n' + payload;
  const cached = POLICY_CACHE.get(key);
  if (cached !== undefined) return cached;
  const node = scopeHooks.node();
  if (!node) throw new OperationError('Node.js is required to resolve Builder surface policy; install it or set NODE');
  const result = scopeHooks.run(node, payload);
  const failure = childFailure(result, 'the Builder surface policy');
  if (failure) throw new OperationError('Builder surface policy failed: ' + failure);
  if (scopeHooks.policyIdentity() !== identity) throw new OperationError('Builder surface policy changed during resolution; restart packaging');
  POLICY_CACHE.set(key, result.stdout);
  return result.stdout;
}

function policyResponse(requests: unknown[]): Dict {
  const identity = scopeHooks.policyIdentity();
  if (policyIdentityAtLoad === null) policyIdentityAtLoad = identity;
  if (identity !== policyIdentityAtLoad) throw new OperationError('Builder surface policy changed; restart packaging');
  const payload = dumps(requests, { sortKeys: true, separators: [',', ':'] });
  const response = parse(executePolicy(payload, identity)) as Dict;
  if (scopeHooks.policyIdentity() !== identity) throw new OperationError('Builder surface policy changed during resolution; restart packaging');
  const states = response.states;
  if (response.schemaVersion !== 1 || !Array.isArray(states) || states.length !== requests.length) {
    throw new OperationError('Invalid Builder surface policy response');
  }
  return response;
}

interface Catalog { projectSurfaces: string[]; defaultOff: string[]; deployFlags: Record<string, boolean>; surfaceDeployFlag: Record<string, string> }
let catalogCache: Catalog | null = null;

export function policyCatalog(): Catalog {
  if (catalogCache === null) catalogCache = policyResponse([]).catalog as Catalog;
  return catalogCache;
}

export function projectSurfaces(): string[] { return [...policyCatalog().projectSurfaces]; }
export function surfaceDefaultOff(): string[] { return [...policyCatalog().defaultOff]; }
export function surfaceDeployFlag(): Record<string, string> { return { ...policyCatalog().surfaceDeployFlag }; }

export const SURFACE_REGISTRY_FIELDS: Record<string, readonly string[]> = surfaceRegistryFields();
export const SURFACE_DERIVED_ARTIFACTS: Record<string, readonly string[]> = surfaceDerivedKeys();
export const SURFACE_PROJECT_FILES: Record<string, readonly string[]> = surfaceProjectNames();
export const SURFACE_RUNTIME_FILES: Record<string, readonly string[]> = {
  'builder.project-selector': ['builder/project-picker.js'],
  'builder.downloads-only': ['builder/downloads-entry.js'],
};
export function surfaceRuntimeModules(): string[] {
  return Object.values(SURFACE_RUNTIME_FILES).flat().filter(item => /\.m?js$/.test(item));
}
export const SURFACES_NEEDING_PROFILES: readonly string[] = ['builder.configure-sizing', 'builder.step-download', 'builder.parametric-scene'];

function readJson(target: string): unknown {
  try {
    return parse(readText(target));
  } catch {
    return null;
  }
}

function settingsDocumentImpl(target: string | null): Dict {
  const document = readJson(target ?? SETTINGS_PATH);
  return isObject(document) ? settingsWithProjects(document) : {};
}

export function settingsDocument(target: string | null = null): Dict {
  return scopeHooks.settingsDocument(target);
}

function boolMap(value: unknown): Record<string, boolean> {
  if (!isObject(value)) return {};
  const out: Record<string, boolean> = {};
  for (const key of objectKeys(value)) if (typeof value[key] === 'boolean') out[key] = value[key];
  return out;
}

export function projectAvailability(settings: Dict | null = null): Record<string, boolean> {
  return boolMap((settings ?? settingsDocument()).projectAvailability);
}

export function phaseSurfaces(settings: Dict | null = null): Record<string, Record<string, boolean>> {
  const raw = (settings ?? settingsDocument()).phaseSurfaces;
  if (!isObject(raw)) return {};
  const out: Record<string, Record<string, boolean>> = {};
  for (const project of objectKeys(raw)) if (isObject(raw[project])) out[project] = boolMap(raw[project]);
  return out;
}

function deployFlagDefaultsImpl(): Record<string, boolean> {
  return { ...(policyResponse([]).catalog as Catalog).deployFlags };
}

export function deployFlagDefaults(): Record<string, boolean> {
  return scopeHooks.deployFlagDefaults();
}

export function projectShipped(projectId: string, settings: Dict | null = null): boolean {
  const current = settings ?? settingsDocument();
  return projectAvailability(current)[projectId] ?? true;
}

export function surfaceState(projectId: string, settings: Dict | null = null, flags: Record<string, boolean> | null = null): SurfaceState {
  const current = settings ?? settingsDocument();
  const request = { project: projectId, phaseSurfaces: phaseSurfaces(current), flags: flags ?? deployFlagDefaults() };
  return at(policyResponse([request]).states as SurfaceState[], 0);
}

function enabled(state: SurfaceState, surface: string): boolean {
  if (!Object.prototype.hasOwnProperty.call(state, surface)) throw new OperationError(`surface state does not record ${surface}`);
  return Boolean(state[surface]);
}

export function unrecordedSurfaces(state: SurfaceState): string[] {
  return projectSurfaces().filter(surface => !Object.prototype.hasOwnProperty.call(state, surface) || typeof state[surface] !== 'boolean');
}

export function surfaceProjectFiles(state: SurfaceState): string[] {
  const names: string[] = [];
  for (const [surface, owned] of Object.entries(SURFACE_PROJECT_FILES)) {
    if (!enabled(state, surface)) continue;
    for (const name of owned) if (!names.includes(name)) names.push(name);
  }
  return names;
}

export function withheldSurfaceProjectFiles(state: SurfaceState): string[] {
  const shipped = new Set(surfaceProjectFiles(state));
  const names: string[] = [];
  for (const [surface, owned] of Object.entries(SURFACE_PROJECT_FILES)) {
    if (enabled(state, surface)) continue;
    for (const name of owned) if (!shipped.has(name) && !names.includes(name)) names.push(name);
  }
  return names;
}

export function needsProfiles(state: SurfaceState): boolean {
  return SURFACES_NEEDING_PROFILES.some(surface => enabled(state, surface));
}

export function runtimeAssetState(projects: readonly string[], settings: Dict): Record<string, boolean> {
  const flags: Record<string, boolean> = {};
  for (const key of objectKeys(policyCatalog().deployFlags)) flags[key] = true;
  const states = new Map(projects.map(project => [project, surfaceState(project, settings, flags)]));
  const required: Record<string, boolean> = {};
  for (const owned of Object.values(SURFACE_RUNTIME_FILES)) for (const item of owned) required[item] = false;
  const listsProjects = !projectsHomeLanes(settings).dev;
  for (const [surface, owned] of Object.entries(SURFACE_RUNTIME_FILES)) {
    if (projects.some(project => enabled(got(states, project), surface)) || (listsProjects && surface === 'builder.project-selector')) {
      for (const item of owned) required[item] = true;
    }
  }
  return required;
}

export function withheldSurfaces(state: SurfaceState): string[] {
  return projectSurfaces().filter(surface => !enabled(state, surface));
}

export function scopeDatasetRow(row: Dict, state: SurfaceState): Dict {
  const scoped = deepCopy(row);
  for (const [surface, fields] of Object.entries(SURFACE_REGISTRY_FIELDS)) {
    if (enabled(state, surface)) continue;
    for (const field of fields) delete scoped[field];
  }
  const derived: Dict = isObject(scoped.derived) && Object.keys(scoped.derived).length ? { ...scoped.derived } : {};
  for (const [surface, artifacts] of Object.entries(SURFACE_DERIVED_ARTIFACTS)) {
    if (enabled(state, surface)) continue;
    for (const artifact of artifacts) if (Object.prototype.hasOwnProperty.call(derived, artifact)) derived[artifact] = false;
  }
  if (Object.keys(derived).length) scoped.derived = derived;
  return scoped;
}

export function bundlePhaseSurfaces(projects: readonly string[], settings: Dict | null = null, flags: Record<string, boolean> | null = null): Record<string, Record<string, boolean>> {
  const current = settings ?? settingsDocument();
  const resolved = flags ?? deployFlagDefaults();
  const out: Record<string, Record<string, boolean>> = {};
  for (const project of projects) {
    const state = surfaceState(project, current, resolved);
    out[project] = Object.fromEntries(projectSurfaces().map(surface => [surface, enabled(state, surface)]));
  }
  return out;
}

export function scopeReport(registry: dsreg.Registry, settings: Dict | null = null): Dict {
  const current = settings ?? settingsDocument();
  const flags = deployFlagDefaults();
  const rows: Dict[] = [];
  for (const datasetId of objectKeys(registry.datasets ?? {})) {
    const row = registry.datasets[datasetId] as Dict;
    const project = String(row.project || datasetId);
    const shipped = projectShipped(project, current);
    const state = surfaceState(project, current, flags);
    rows.push({
      dataset: datasetId,
      project,
      shipped,
      withheldSurfaces: shipped ? withheldSurfaces(state) : projectSurfaces(),
    });
  }
  return { deployFlags: flags, projects: rows };
}

if (import.meta.main) {
  process.stdout.write(dumps(scopeReport(dsreg.loadRegistry()), { indent: 2, ensureAscii: false }) + '\n');
}
