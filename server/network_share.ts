import path from 'node:path';
import { BUILDER_FILES, DATA_DIR, PROJECTS_DIR, areaFolderRel, dataArea } from './project_files.ts';

type Row = Record<string, unknown>;

const RUNTIME = ['builder.html', 'favicon.svg', 'builder/', 'core/', 'assets/', 'vendor/three/'];
const GLOBAL_LOOK = path.posix.basename(BUILDER_FILES.globalLook, '.json');
const COMMON = [BUILDER_FILES.settings, BUILDER_FILES.globalLook, BUILDER_FILES.rules, BUILDER_FILES.library];
const DOCUMENTS = (['sequence', 'authored', 'look', 'form', 'builderCopy'] as const).map(kind => dataArea(areaFolderRel(kind)));
const ROUTES = new Map(Object.entries({
  '/catalogue.json': '', '/builder-version.json': '', '/load-settings': 'name',
  '/load-builder-project': 'dataset', '/load-builder-copy': 'dataset', '/load-form': 'dataset', '/load-look': 'dataset',
  '/load-sequence': 'dataset', '/load-configure': 'dataset', '/load-configuration': 'dataset', '/source-revisions': 'dataset',
}));

const text = (value: unknown): string => typeof value === 'string' ? value : '';
const isRow = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);

export function sharedNames(registry: Row): { keys: Set<string>; projects: Set<string> } {
  const keys = new Set<string>(), projects = new Set<string>();
  for (const [id, row] of Object.entries(isRow(registry['datasets']) ? registry['datasets'] : {})) {
    const fields = isRow(row) ? row : {};
    keys.add(id);
    if (text(fields['seq'])) keys.add(text(fields['seq']));
    projects.add(text(fields['project']) || id);
  }
  return { keys, projects };
}

export function sharedPath(rel: string, registry: Row): boolean {
  const parts = rel.split('/');
  if (parts.some(part => part.startsWith('.')) || rel === BUILDER_FILES.localRegistry) return false;
  if ([...RUNTIME, ...COMMON].some(item => item.endsWith('/') ? rel.startsWith(item) : rel === item)) return true;
  const [top, area = '', name = '', ...rest] = parts;
  if (`${top ?? ''}/` !== DATA_DIR) return false;
  const { keys, projects } = sharedNames(registry);
  if (area === dataArea(PROJECTS_DIR)) return projects.has(name) && rest.length > 0;
  return DOCUMENTS.includes(area) && !rest.length && name.endsWith('.json') && keys.has(name.slice(0, -'.json'.length));
}

export function sharedRequest(method: string, route: string, query: ReadonlyMap<string, string[]>, rel: string | null, registry: Row): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  const field = ROUTES.get(route);
  if (field === undefined) return rel !== null && sharedPath(rel, registry);
  const value = query.get(field)?.[0] ?? '';
  if (field === 'name') return (value || 'builder') === 'builder';
  return !field || sharedNames(registry).keys.has(value) || (route === '/load-look' && value === GLOBAL_LOOK);
}
