import type { ProjectLink } from './dataset-schema.js';
type BoolMap = Record<string, boolean>;
type StageRelease = boolean | Record<string, string[]>;
export interface BuilderSettingsDocument {
  version: number;
  pageLinks?: ProjectLink[];
  _rev: number;
  projectAvailability: BoolMap;
  phaseSurfaces: Record<string, BoolMap>;
  cfgCameraDir: number[] | null;
  withheldSurfacePaths?: Record<string, Record<string, Record<string, unknown>>>;
  unlistedSurfaces?: unknown;
  projectsHome?: unknown;
  stageReleases?: Record<string, Record<string, StageRelease>>;
  unreleasedStageGates?: unknown;
  projectPresentation?: Record<string, Record<string, unknown>>;
}

export function builderSettingsSkeleton(): Pick<BuilderSettingsDocument, 'version' | '_rev' | 'projectAvailability' | 'phaseSurfaces' | 'cfgCameraDir'> {
  return { version: 1, _rev: 0, projectAvailability: {}, phaseSurfaces: {}, cfgCameraDir: null };
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function keyOk(k: unknown) {
  return typeof k === 'string' && /^[A-Za-z0-9_.-]+$/.test(k);
}

interface SettingsMapOps {
  isObject(value: unknown): value is Record<string, unknown>;
  keys(value: object): string[];
  set(target: Record<string, unknown>, key: string, value: unknown): void;
}
const nativeMap: SettingsMapOps = { isObject: isRecord, keys: Object.keys, set: (target, key, value) => { target[key] = value; } };

export function cleanBoolMap(v: unknown, validKey = keyOk, ops: SettingsMapOps = nativeMap): BoolMap {
  const out: BoolMap = {};
  if (!ops.isObject(v)) return out;
  ops.keys(v).forEach(k => { if (validKey(k) && typeof v[k] === 'boolean') ops.set(out, k, v[k]); });
  return out;
}

function homeAddress(value: unknown): string {
  if (typeof value !== 'string') return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
  } catch (_) { return ''; }
}

export function projectsHomeLanes(settings: unknown): { dev: string; main: string } {
  const map = isRecord(settings) && isRecord(settings.projectsHome) ? settings.projectsHome : {};
  const main = homeAddress(map.main);
  return { dev: map.dev === undefined ? main : homeAddress(map.dev), main };
}

export function cleanDir(v: unknown): number[] | null {
  return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? v.map(n => +n) : null;
}

export function normalizeBuilderSettingsDoc(doc: unknown): BuilderSettingsDocument {
  const src = isRecord(doc) ? doc : {};
  const out: BuilderSettingsDocument = Object.assign(builderSettingsSkeleton(), src);
  out.version = Number.isInteger(out.version) ? out.version : 1;
  out._rev = Number.isInteger(out._rev) ? out._rev : 0;
  out.projectAvailability = cleanBoolMap(out.projectAvailability);
  out.phaseSurfaces = cleanNestedBoolMap(out.phaseSurfaces);
  if (out.stageReleases !== undefined) out.stageReleases = cleanStageReleases(out.stageReleases);
  out.cfgCameraDir = cleanDir(out.cfgCameraDir);
  return out;
}

export function cleanNestedBoolMap(v: unknown, validKey = keyOk, ops: SettingsMapOps = nativeMap): Record<string, BoolMap> {
  const out: Record<string, BoolMap> = {};
  if (ops.isObject(v)) ops.keys(v).forEach(key => {
    if (!validKey(key)) return;
    const clean = cleanBoolMap(v[key], validKey, ops);
    if (ops.keys(clean).length) ops.set(out, key, clean);
  });
  return out;
}

function cleanStageReleases(v: unknown): Record<string, Record<string, StageRelease>> {
  const out: Record<string, Record<string, StageRelease>> = {};
  if (isRecord(v)) for (const [project, stages] of Object.entries(v)) {
    if (!keyOk(project) || !isRecord(stages)) continue;
    const clean = Object.entries(stages).filter((e): e is [string, StageRelease] => keyOk(e[0]) && (typeof e[1] === 'boolean' || isStageChoices(e[1])));
    if (clean.length) out[project] = Object.fromEntries(clean);
  }
  return out;
}

export const isStageChoices = (v: unknown): v is Record<string, string[]> => isRecord(v) && Object.keys(v).length > 0
  && Object.values(v).every(codes => Array.isArray(codes) && codes.length > 0 && codes.every(code => typeof code === 'string'));
