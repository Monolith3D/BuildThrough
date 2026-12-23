import type { CardFilm } from './card-films.ts';
import type { ProjectLink } from './dataset-schema.ts';
type BoolMap = Record<string, boolean>;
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
  stageReleases?: Record<string, BoolMap>;
  unreleasedParts?: unknown;
  projectPresentation?: Record<string, Record<string, unknown>>;
  cardFilms?: Record<string, CardFilm>;
}

export function builderSettingsSkeleton(): Pick<BuilderSettingsDocument, 'version' | '_rev' | 'projectAvailability' | 'phaseSurfaces' | 'cfgCameraDir'> {
  return { version: 1, _rev: 0, projectAvailability: {}, phaseSurfaces: {}, cfgCameraDir: null };
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function keyOk(k: unknown) {
  return typeof k === 'string' && /^[A-Za-z0-9_.-]+$/.test(k);
}

function cleanBoolMap(v: unknown): BoolMap {
  return isRecord(v) ? Object.fromEntries(Object.entries(v).filter((entry): entry is [string, boolean] => keyOk(entry[0]) && typeof entry[1] === 'boolean')) : {};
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

function cleanDir(v: unknown): number[] | null {
  return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? v.map(n => +n) : null;
}

export function normalizeBuilderSettingsDoc(doc: unknown): BuilderSettingsDocument {
  const src = isRecord(doc) ? doc : {};
  const out: BuilderSettingsDocument = Object.assign(builderSettingsSkeleton(), src);
  out.version = Number.isInteger(out.version) ? out.version : 1;
  out._rev = Number.isInteger(out._rev) ? out._rev : 0;
  out.projectAvailability = cleanBoolMap(out.projectAvailability);
  out.phaseSurfaces = cleanNestedBoolMap(out.phaseSurfaces);
  if (out.stageReleases !== undefined) out.stageReleases = cleanNestedBoolMap(out.stageReleases);
  out.cfgCameraDir = cleanDir(out.cfgCameraDir);
  return out;
}

function cleanNestedBoolMap(v: unknown): Record<string, BoolMap> {
  return isRecord(v) ? Object.fromEntries(Object.entries(v).filter(([key]) => keyOk(key)).map(([key, map]) => [key, cleanBoolMap(map)] as const).filter(([, map]) => Object.keys(map).length)) : {};
}
