import { projectId, projectSlug } from './project-links.js';
import { MEMBER_JOIN, parseMemberIds } from './member-ids.js';
import { resolvePluginRoute } from './project-plugins.js';
import { at, must } from './checked.js';

export type BuilderRouteView = 'projects' | 'builder' | 'config' | 'deliv' | 'guide' | 'preview' | 'intro' | 'about' | 'primer';

export interface BuilderRoute {
  project: string;
  code: string;
  view: BuilderRouteView;
  stage: string;
  step: number;
  page: number;
}

const INTRO_WORD = 'introduction';

const VIEW_WORDS: Record<string, BuilderRouteView> = { configure: 'config', deliverables: 'deliv', guide: 'guide', about: 'about', primer: 'primer' };
const WORD_OF_VIEW: Record<string, string> = { config: 'configure', deliv: 'deliverables', guide: 'guide', about: 'about', primer: 'primer' };
const CODE_MEMBER = '(?:[A-Z0-9_]+(?:-[A-Z0-9_]+)+|[A-Z0-9_]*[A-Z][A-Z0-9_]*)';
const CODE_RE = new RegExp('^' + CODE_MEMBER + '(?:\\+' + CODE_MEMBER + ')*$');
const PROJECT_RE = /^[a-z0-9][a-z0-9_-]*(?:\+[a-z0-9][a-z0-9_-]*)*$/;

function encodeSegment(segment: string): string {
  return String(segment).split(MEMBER_JOIN).map(encodeURIComponent).join(MEMBER_JOIN);
}

export function stageSlug(label: string): string {
  return String(label || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    || 'stage';
}

export function uniqueStageSlugs(labels: string[]): Map<string, string> {
  const taken = new Map<string, number>(), out = new Map<string, string>();
  labels.forEach(label => {
    if (out.has(label)) return;
    const base = stageSlug(label);
    const count = (taken.get(base) || 0) + 1;
    taken.set(base, count);
    out.set(label, count === 1 ? base : base + '-' + count);
  });
  return out;
}

export function isConfigCode(segment: string) { return CODE_RE.test(segment); }

function projectsRoute(): BuilderRoute { return { project: '', code: '', view: 'projects', stage: '', step: 0, page: 0 }; }

export function parseBuilderHash(hash: string): BuilderRoute | null {
  const raw = String(hash || '').replace(/^#/, '').trim();
  if (!raw) return null;
  const parts = raw.split('/').map(p => decodeURIComponent(p).trim()).filter(Boolean);
  if (!parts.length) return projectsRoute();
  const route: BuilderRoute = { project: at(parts, 0), code: '', view: 'builder', stage: '', step: 0, page: 0 };
  if (!PROJECT_RE.test(route.project)) return projectsRoute();
  let i = 1;
  if (i < parts.length && at(parts, i).toLowerCase() === INTRO_WORD) {
    route.view = 'intro';
    for (i++; i < parts.length; i++) {
      const part = at(parts, i);
      if (isConfigCode(part)) {
        route.code = part;
        continue;
      }
      const n = Math.floor(Number(part));
      if (Number.isFinite(n) && n > 0) route.page = n;
    }
    return route;
  }
  if (i < parts.length && isConfigCode(at(parts, i))) {
    route.code = at(parts, i);
    i++;
  }
  if (!route.code) {
    const word = parts[i]?.toLowerCase();
    if (word === 'configure' || word === 'about' || word === 'primer' || word === 'deliverables') route.view = must(VIEW_WORDS[word], 'view word ' + word);
    return route;
  }
  if (i < parts.length) {
    const word = at(parts, i).toLowerCase();
    if (VIEW_WORDS[word]) {
      route.view = VIEW_WORDS[word];
      return route;
    }
    route.view = 'preview';
    route.stage = word;
    i++;
    if (i < parts.length) {
      const n = Math.floor(Number(parts[i]));
      if (Number.isFinite(n) && n > 0) route.step = n;
    }
  }
  return route;
}

export function parseLegacyQuery(search: string): BuilderRoute | null {
  const sp = new URLSearchParams(String(search || ''));
  const project = String(sp.get('project') || '').trim();
  const code = String(sp.get('c') || sp.get('build') || '').trim();
  const view = String(sp.get('view') || '').trim();
  const stage = String(sp.get('stage') || '').trim();
  if (!project && !code && !view && !stage) return null;
  const route: BuilderRoute = { project, code: isConfigCode(code) ? code : '', view: 'builder', stage: '', step: 0, page: 0 };
  if (view === 'projects') route.view = 'projects';
  else if (view === 'config' || view === 'deliv' || view === 'guide' || view === 'about' || view === 'primer') route.view = view;
  else if (view === 'preview' || stage) {
    route.view = 'preview';
    route.stage = stage;
  }
  return route;
}

export function readBuilderRoute(loc: { hash?: string; search?: string } = typeof location !== 'undefined' ? location : {}): BuilderRoute {
  const parsed = parseBuilderHash(loc.hash || '') || parseLegacyQuery(loc.search || '') || projectsRoute();
  const route = parsed.project ? resolvePluginRoute(parsed) : parsed;
  route.project = route.project.split(MEMBER_JOIN).map(projectId).join(MEMBER_JOIN);
  return route;
}

const linkSegment = (project: string) => project.split(MEMBER_JOIN).map(projectSlug).join(MEMBER_JOIN);

export function canonicalProjectAddress(loc: URL | Location): string | null {
  const raw = parseBuilderHash(loc.hash) || parseLegacyQuery(loc.search);
  if (!raw?.project) return null;
  const route = resolvePluginRoute(raw);
  const changed = route.project !== raw.project || route.code !== raw.code || route.view !== raw.view || route.stage !== raw.stage || route.step !== raw.step || route.page !== raw.page;
  if (!changed && linkSegment(route.project) === route.project) return null;
  return builderRouteUrl(route, { href: loc.href, preserveBuilder: true });
}

export function formatBuilderHash(route: Partial<BuilderRoute>): string {
  const project = String(route.project || '').trim();
  if (!project || route.view === 'projects') return '';
  const parts = [linkSegment(project)];
  const code = String(route.code || '').trim();
  if (route.view === 'intro') {
    parts.push(INTRO_WORD);
    if (route.page && route.page > 1) parts.push(String(Math.floor(route.page)));
    if (code) parts.push(code);
    return '#' + parts.map(encodeSegment).join('/');
  }
  if (!code && (route.view === 'config' || route.view === 'about' || route.view === 'primer' || route.view === 'deliv')) parts.push(must(WORD_OF_VIEW[route.view], 'word of view ' + route.view));
  if (code) {
    parts.push(code);
    const view = route.view || 'builder';
    if (WORD_OF_VIEW[view]) parts.push(WORD_OF_VIEW[view]);
    else if (view === 'preview' && route.stage) {
      parts.push(String(route.stage));
      if (route.step && route.step > 0) parts.push(String(Math.floor(route.step)));
    }
  }
  return '#' + parts.map(encodeSegment).join('/');
}

export function routeConfigCode(loc: { hash?: string; search?: string } = typeof location !== 'undefined' ? location : {}): string {
  return readBuilderRoute(loc).code;
}

export function routeProjects(route: Pick<BuilderRoute, 'project'>): string[] {
  return parseMemberIds(route.project) || [];
}

const LEGACY_QUERY_PARAMS = ['project', 'c', 'build', 'view', 'stage', 'p'];

export function builderRouteUrl(
  route: Partial<BuilderRoute>,
  { href = typeof location !== 'undefined' ? location.href : '', preserveBuilder = false }: { href?: string; preserveBuilder?: boolean } = {}
): string {
  const url = new URL(href);
  LEGACY_QUERY_PARAMS.forEach(k => url.searchParams.delete(k));
  if (!preserveBuilder) {
    if (/(^|\/)builder\.html$/i.test(url.pathname)) url.searchParams.delete('builder');
    else url.searchParams.set('builder', '1');
  }
  url.hash = formatBuilderHash(route);
  return url.toString();
}

export function legacyAddressToHash(loc: { hash?: string; search?: string; pathname?: string; origin?: string }): string | null {
  if (String(loc.hash || '').replace(/^#/, '').trim()) return null;
  const legacy = parseLegacyQuery(loc.search || '');
  if (!legacy) return null;
  const sp = new URLSearchParams(String(loc.search || ''));
  LEGACY_QUERY_PARAMS.forEach(k => sp.delete(k));
  const search = sp.toString(), hash = formatBuilderHash(legacy);
  if (!hash) return null;
  return String(loc.pathname || '') + (search ? '?' + search : '') + hash;
}
