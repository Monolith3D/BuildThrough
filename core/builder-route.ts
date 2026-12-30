import { projectId, projectSlug } from './project-links.ts';
import { MEMBER_JOIN, parseMemberIds } from './member-ids.ts';
import { at, must } from './checked.ts';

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

const plain = (part: string): string => { try { return decodeURIComponent(part); } catch { return part; } };

export function parseBuilderHash(hash: string): BuilderRoute | null {
  const raw = String(hash || '').replace(/^#/, '').trim();
  if (!raw) return null;
  const parts = raw.split('/').map(p => plain(p).trim()).filter(Boolean);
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

type Address = Partial<Pick<Location, 'hash' | 'search' | 'pathname'>>;

export const projectPaths = () => typeof document !== 'undefined' && !!document.querySelector?.('base[data-project-paths]');

const guideIndex = (parts: string[]) => isConfigCode(plain(parts[1] || '')) ? 2 : 1;
const guideMember = (parts: string[], owner: string) => {
  const members = plain(parts[0] || '').split(MEMBER_JOIN);
  return members.length > 1 && members.some(m => projectId(m) === owner);
};
const needsGuideMarker = (index: number, tail: string[]) =>
  index === 1 || !tail.length || (tail.length === 1 && /^\d+$/.test(plain(at(tail, 0))));

function pathRoute(path: string, enabled = projectPaths()): { hash: string; guide: string } {
  if (!enabled || /^\/(?:builder(?:\.html)?|index\.html)?\/?$/.test(path)) return { hash: '', guide: '' };
  const parts = path.split('/').filter(Boolean), index = guideIndex(parts);
  const segment = plain(parts[index] || ''), owner = projectId(segment.replace(/^@/, ''));
  const explicit = segment.startsWith('@') || !needsGuideMarker(index, parts.slice(index + 1));
  const guide = explicit && guideMember(parts, owner) ? owner : '';
  if (guide) parts.splice(index, 1);
  return { hash: parts.join('/'), guide };
}

export function guideProject(loc: Address = location): string {
  const guide = new URLSearchParams(loc.search).get('guide');
  return guide ? projectId(guide) : loc.hash ? '' : pathRoute(loc.pathname || '').guide;
}

export function readBuilderRoute(loc: Address = typeof location !== 'undefined' ? location : {}, paths?: boolean): BuilderRoute {
  const route = parseBuilderHash(loc.hash || pathRoute(loc.pathname || '', paths).hash) || parseLegacyQuery(loc.search || '') || projectsRoute(), codes = route.code.split(MEMBER_JOIN), members = route.project.split(MEMBER_JOIN).map((name, i) => ({ id: projectId(name), code: codes[i] })).sort((a, b) => a.id < b.id ? -1 : 1);
  route.project = members.map(({ id }) => id).join(MEMBER_JOIN);
  if (codes.length === members.length) route.code = members.map(({ code }) => code).join(MEMBER_JOIN);
  return route;
}

const linkSegment = (project: string) => project.split(MEMBER_JOIN).map(projectSlug).join(MEMBER_JOIN);

export type SavedRoute = Pick<BuilderRoute, 'project' | 'code'>;

export function currentAddress(loc: URL | Location, moved: (route: SavedRoute) => SavedRoute | null = () => null): string | null {
  const written = parseBuilderHash(loc.hash), route = readBuilderRoute(loc), saved = route.project ? moved(route) : null, next = { ...route, ...saved };
  if (!formatBuilderHash(next) || (!projectPaths() && written && !saved && linkSegment(route.project) === written.project)) return null;
  const address = builderRouteUrl(next, { href: loc.href, preserveBuilder: true });
  return address === loc.href ? null : address;
}

const PLACE_KEY = 'monolith_builder_place|';

export function keepPlace(loc: Address = location): void {
  const route = readBuilderRoute(loc), { project, code, view } = route, guide = guideProject(loc);
  if (project && code && view !== 'about') try { localStorage.setItem(PLACE_KEY + project, (guide ? '?guide=' + guide : '') + formatBuilderHash(route)); } catch (_) {}
}
export function writeAddress(url: string, state: unknown = history.state, push = false): void {
  if (push) history.pushState(state, '', url); else history.replaceState(state, '', url);
  keepPlace();
}

export function lastPlace(loc: Address & { href: string } = location): string | null {
  const route = readBuilderRoute(loc);
  if (!route.project || route.code || (route.view !== 'builder' && route.view !== 'config')) return null;
  try {
    const kept = new URL(localStorage.getItem(PLACE_KEY + route.project) || '#', loc.href), seen = readBuilderRoute({ hash: kept.hash }), href = new URL(loc.href), guide = kept.searchParams.get('guide');
    if (seen.project !== route.project || !seen.code) return null;
    if (guide && route.view === 'builder') href.searchParams.set('guide', guide);
    return builderRouteUrl(route.view === 'config' ? { ...route, code: seen.code } : seen, { href: href.href, preserveBuilder: true });
  } catch (_) { return null; }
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
  { href = typeof location !== 'undefined' ? location.href : '', preserveBuilder = false, guide }: { href?: string; preserveBuilder?: boolean; guide?: string } = {}
): string {
  const url = new URL(href);
  LEGACY_QUERY_PARAMS.forEach(k => url.searchParams.delete(k));
  if (projectPaths()) {
    const hash = formatBuilderHash(route), parts = hash ? hash.slice(1).split('/') : ['builder'];
    const owner = projectId(guide ?? guideProject(url));
    if (owner && guideMember(parts, owner)) {
      const index = guideIndex(parts);
      parts.splice(index, 0, (needsGuideMarker(index, parts.slice(index)) ? '@' : '') + projectSlug(owner));
    }
    url.searchParams.delete('guide');
    url.searchParams.delete('builder');
    url.pathname = '/' + parts.join('/');
    url.hash = '';
    return url.href;
  }
  if (guide) url.searchParams.set('guide', guide);
  if (!preserveBuilder) {
    if (/(^|\/)builder\.html$/i.test(url.pathname)) url.searchParams.delete('builder');
    else url.searchParams.set('builder', '1');
  }
  url.hash = formatBuilderHash(route);
  return url.toString();
}
