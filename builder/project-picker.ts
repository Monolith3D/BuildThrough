import { projectKeys, projectSlug } from '../core/project-links.js';
import { bundleLacksData, fetchData, runtimeResourceURL } from '../core/data-transport.js';
import { builderRouteUrl, readBuilderRoute } from '../core/builder-route.js';
import { installProjectSelectorHooks, platformProject, projectSelectorOffered, projectSelectorOn, type BuildChoice, type PartPin, type SelectorCrumb } from '../core/project-selector.js';
import { mountStaticBuilderPage } from './shell.js';
import { escHTML as esc, setCrumbs, setJourney, setPageIntro, tileEl } from '../core/primitives.js';
import { THEME } from '../core/theme.js';
import { fetchBuilderVersion, renderAbout, type BuilderVersionAnswer } from './about-surface.js';
import { DATASETS } from '../core/datasets.js';
import { PROJECTS } from '../core/projects.js';
import { isProjectEnabled } from '../core/project-availability.js';
import { thumbnailUrl } from '../core/project-thumbnail-sidecar.js';
import { projectStatusLabel } from '../core/project-status.js';
import { CONFIGURATION_STATE } from '../core/state-configuration.js';
import { MATRIX_STATE } from '../core/state-matrix.js';
import { matrixAxes, matrixTabs, tabIncludeField } from '../core/build-lanes.js';
import { must } from '../core/checked.js';
import { DOWNLOADS_SURFACE, cardLinks, downloadPagePath, downloadPageProblems, type CardLink, type DownloadPage } from '../core/download-page.js';
import { configuredSurfaceEnabled } from '../core/phase-surface-policy.js';
import { SETTINGS_STATE } from '../core/state-settings.js';
import { listPhrase } from '../core/util.js';

const BASES_INDEX = 'variants/_printers/bases.local.json', PARTS_DIR = 'variants/_printers/parts/';
const START = 'start';
interface BasePart {
  id: string;
  label: string;
  note: string;
  fields: string[];
  requires: string[];
  perPrinter?: boolean;
  guide?: boolean;
  project?: string;
  pin?: PartPin;
  excludes?: string[];
  context?: Record<string, string[]>;
  openWithRequired?: boolean
}
interface BaseRecord { label: string; printer: string; parts?: BasePart[] }
type Bases = Record<string, BaseRecord>;
type PageTile = Pick<DownloadPage, 'project' | 'label' | 'intro' | 'thumbnail' | 'links' | 'files' | 'configure'>;
interface PickItem {
  id: string;
  label: string;
  note: string;
  cover: string;
  part: string;
  bases: string[];
  requires: string[];
  project?: string;
  opens?: string;
  openWithRequired?: boolean;
  excludes?: string[];
  links?: CardLink[];
  presents?: string
}

let bases: Bases = {}, allItems: PickItem[] = [];
const datasetFor = (project: string) => DATASETS[PROJECTS[project]?.sets[0] || ''];
export const partCoverUrl = (base: string, part: string): string => runtimeResourceURL(`${PARTS_DIR}${base}-${part}.jpg`);

async function loadBases(): Promise<Bases> {
  if (bundleLacksData(BASES_INDEX)) return (bases = {});
  try {
    const res = await fetchData(BASES_INDEX);
    const doc = res.ok ? await res.json() as { format?: string; bases?: Bases } : null;
    const all = doc?.format === 'monolith-bases-v1' && doc.bases && typeof doc.bases === 'object' ? doc.bases : {};
    bases = Object.fromEntries(Object.entries(all).filter(([id]) => projectSelectorOn(id)));
  } catch (_) { bases = {}; }
  return bases;
}

async function loadPages(): Promise<PageTile[]> {
  const surfaces = (SETTINGS_STATE.BUILDER_SETTINGS as { phaseSurfaces?: unknown } | null)?.phaseSurfaces;
  const named = Object.keys(surfaces && typeof surfaces === 'object' ? surfaces : {}).filter(p => !PROJECTS[p] && configuredSurfaceEnabled(DOWNLOADS_SURFACE, p, surfaces));
  const pages = await Promise.all(named.map(async project => {
    try {
      const res = await fetchData(downloadPagePath(project));
      const doc: unknown = res.ok ? await res.json() : null;
      return downloadPageProblems(doc, project).length ? null : doc as DownloadPage;
    }
    catch (_) { return null; }
  }));
  return pages.filter((p): p is DownloadPage => !!p);
}

export function pickItems(all: Bases, projects: string[] = [], pages: PageTile[] = []): PickItem[] {
  const items: PickItem[] = [], order: string[] = [];
  for (const r of Object.values(all)) for (const p of r.parts || []) if (!order.includes(p.id)) order.push(p.id);
  for (const partId of order) for (const [base, record] of Object.entries(all)) {
    const part = (record.parts || []).find(i => i.id === partId);
    if (!part) continue;
    const shared = part.perPrinter ? null : items.find(i => !i.project && i.id === part.id);
    if (shared) {
      shared.bases.push(base);
      if (part.openWithRequired) {
        shared.openWithRequired = true;
        delete shared.opens;
      }
      continue;
    }
    const project = part.project && PROJECTS[part.project] ? part.project : '';
    const opens = part.openWithRequired ? '' : project;
    const presents = project || (part.perPrinter ? String(datasetFor(base)?.printer?.source || '') : '');
    items.push({
      id: part.perPrinter ? `${base}-${part.id}` : part.id, label: part.perPrinter ? `${part.label} for ${record.printer}` : part.label, note: part.note,
      cover: project ? thumbnailUrl(String(datasetFor(project)?.base || ''), 0) : partCoverUrl(base, part.id), part: part.id, bases: [base], requires: part.requires,
      ...(opens ? { opens } : {}), ...(presents ? { presents } : {}), ...(part.openWithRequired ? { openWithRequired: true } : {}), ...(part.excludes?.length ? { excludes: part.excludes } : {}),
    });
  }
  const sources = new Set([...Object.keys(all).map(b => datasetFor(b)?.printer?.source || ''), ...Object.values(all).flatMap(r => (r.parts || []).map(p => p.project || ''))]);
  for (const project of projects) {
    if (platformProject(project) || sources.has(project)) continue;
    const ds = datasetFor(project), base = String(ds?.base || '');
    items.push({ id: project, label: String(PROJECTS[project]?.label || ds?.label || project), note: String(ds?.description || ''), cover: base ? thumbnailUrl(base, 0) : '', part: '', bases: [], requires: [], project });
  }
  for (const page of pages) {
    const linkOnly = !page.configure && !page.files?.length;
    items.push({ id: page.project, label: page.label, note: page.intro || '', cover: page.thumbnail ? runtimeResourceURL(page.thumbnail) : '', part: '', bases: [], requires: [], project: page.project, ...(linkOnly ? { links: cardLinks(page.links) } : {}) });
  }
  return items;
}

export function orderedItems(items: PickItem[], order: unknown): PickItem[] {
  if (!Array.isArray(order)) return items;
  const rank = new Map<string, number>();
  for (const id of order) if (typeof id === 'string' && !rank.has(id)) rank.set(id, rank.size);
  const at = (item: PickItem) => rank.get(item.project || item.id) ?? rank.size;
  return items.map((item, index) => ({ item, index })).sort((a, b) => at(a.item) - at(b.item) || a.index - b.index).map(({ item }) => item);
}

const presentedBy = (item: PickItem): string => item.project || item.presents || item.id;
const cardLinksOf = (item: PickItem): CardLink[] => item.links || cardLinks(SETTINGS_STATE.BUILDER_SETTINGS?.projectPresentation?.[presentedBy(item)]?.['links']);
const commonBases = (picked: PickItem[]): string[] | null =>
  picked.filter(i => !i.project).reduce<string[] | null>((acc, i) => (acc ?? i.bases).filter(b => i.bases.includes(b)), null);
export const pickerCrumbs = (labels: string[], printer: string, label: string): SelectorCrumb[] =>
  [{ label: (labels.length < 2 ? labels.join('') : `${labels.length} combined projects${printer ? ` for ${printer}` : ''}`) || label, fileLabel: listPhrase(labels) || label }];

function requiredChain(item: PickItem, items: PickItem[]): PickItem[] | null {
  if (!item.openWithRequired || !item.requires.length) return null;
  for (const base of item.bases) {
    const chain: PickItem[] = [item], seen = new Set([item.id]);
    const add = (current: PickItem): boolean => current.requires.every(need => {
      const match = items.find(o => !o.project && o.part === need && o.bases.includes(base));
      if (!match) return false;
      if (seen.has(match.id)) return true;
      seen.add(match.id);
      chain.push(match);
      return add(match);
    });
    if (add(item) && chain.every(entry => !lockReason(entry, chain, items))) return chain;
  }
  return null;
}

export function lockReason(item: PickItem, picked: PickItem[], items: PickItem[]): string {
  const others = picked.filter(o => o.id !== item.id);
  const alone = others.find(o => o.project);
  if (alone) return `Not with ${alone.label}`;
  if (item.project) return others.length ? 'Opens on its own' : '';
  if (!others.length && (item.opens || requiredChain(item, items))) return '';
  const common = commonBases(others);
  if (common && !item.bases.some(b => common.includes(b))) {
    const fits = others.find(o => !o.bases.some(b => item.bases.includes(b)));
    return `Not with the ${fits?.label || listPhrase(others.map(o => o.label))}`;
  }
  const clash = others.find(o => item.excludes?.includes(o.part) || o.excludes?.includes(item.part));
  if (clash) return `Not with ${clash.label}`;
  const missing = item.requires.filter(need => !others.some(o => o.part === need));
  const takes = common ? item.bases.filter(b => common.includes(b)) : item.bases;
  const named = (need: string) => items.filter(o => o.part === need && o.bases.some(b => takes.includes(b))).map(o => o.label).join(' or ') || items.find(o => o.part === need)?.label || need;
  return missing.length ? `Needs the ${listPhrase(missing.map(named))}` : '';
}

export interface SelectionProblem { item: PickItem; reason: string }
export const selectionProblems = (picked: PickItem[], items: PickItem[]): SelectionProblem[] =>
  picked.map(item => ({ item, reason: lockReason(item, picked, items) })).filter(problem => !!problem.reason);
export const problemText = ({ item, reason }: SelectionProblem): string =>
  /^Needs /.test(reason) ? `${item.label} needs ${reason.slice('Needs '.length)}` : `${item.label}: ${reason}`;

export function pickReason(item: PickItem, picked: PickItem[], items: PickItem[]): string {
  const own = lockReason(item, picked, items);
  if (own) return own;
  const before = new Set(selectionProblems(picked, items).map(problem => problem.item.id));
  const broken = selectionProblems([...picked, item], items).find(problem => problem.item.id !== item.id && !before.has(problem.item.id));
  return broken ? problemText(broken) : '';
}

export const includeFields = (record: BaseRecord, picked: PickItem[]): Record<string, string> => {
  const parts = new Set(picked.map(i => i.part));
  return Object.fromEntries((record.parts || []).flatMap(p => p.fields.map(f => [f, parts.has(p.id) ? 'Y' : 'N'])));
};
const includedItems = (base: string, config: Readonly<Record<string, unknown>>, items: PickItem[]): PickItem[] => {
  const parts = (bases[base]?.parts || []).filter(p => p.fields.length && p.fields.every(f => config[f] !== 'N'));
  return items.filter(i => !i.project && i.bases.includes(base) && parts.some(p => p.id === i.part));
};
const record = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
function startAddress(href: string, fields: Record<string, string>, size?: Record<string, number> | null): string {
  const url = new URL(href);
  url.searchParams.set(START, JSON.stringify({ fields, ...(size && Object.keys(size).length ? { size } : {}) }));
  return url.toString();
}
let started: Record<string, unknown> | null | undefined;
function takeStart(key: 'fields' | 'size'): Record<string, unknown> | null {
  if (started === undefined) {
    started = null;
    try {
      const url = new URL(location.href), raw = url.searchParams.get(START);
      if (raw !== null) {
        url.searchParams.delete(START);
        history.replaceState(history.state, '', url.toString());
        started = record(JSON.parse(raw));
      }
    } catch (_) {}
  }
  const value = record(started?.[key]);
  return value && Object.keys(value).length ? value : null;
}
function takenOf<T>(value: Record<string, unknown> | null, keep: (entry: unknown) => entry is T): Record<string, T> | null {
  const out = Object.fromEntries(Object.entries(value || {}).filter(([, entry]) => keep(entry))) as Record<string, T>;
  return Object.keys(out).length ? out : null;
}
function itemLinks(item?: PickItem): string[] {
  if (!item) return [];
  const base = item.bases[0];
  const prefix = base && item.id === base + '-' + item.part ? base : '';
  const key = item.project || prefix || item.id;
  return [projectSlug(key), ...projectKeys(key)].map(name => prefix ? name + '-' + item.part : name);
}
function pickerAddress(pick: string[] = []): string {
  if (typeof location === 'undefined') return '';
  const url = new URL(location.href);
  ['project', 'c', 'build', 'view', 'stage', 'p', 'base', 'parts', 'pick'].forEach(k => url.searchParams.delete(k));
  if (pick.length) url.searchParams.set('pick', pick.map(id => itemLinks(allItems.find(i => i.id === id))[0] ?? id).join(','));
  url.hash = '';
  return url.toString();
}
const boot = (address: string, { replace = false }: { replace?: boolean } = {}): void => {
  if (replace) history.replaceState(null, '', address); else history.pushState(null, '', address);
  location.reload();
};
function openBuild(base: string, fields: Record<string, string>, replace = false, size?: Record<string, number> | null): void {
  try {
    const tabs = JSON.parse(localStorage.getItem('monolith_builder_config_tab_v1') || '{}') as Record<string, string>;
    if (tabs && typeof tabs === 'object' && projectKeys(base).some(key => tabs[key])) {
      for (const key of projectKeys(base)) delete tabs[key];
      localStorage.setItem('monolith_builder_config_tab_v1', JSON.stringify(tabs));
    }
  } catch (_) {}
  boot(builderRouteUrl({ project: base, view: 'config' }, { href: startAddress(pickerAddress(), fields, size), preserveBuilder: true }), { replace });
}
export function openSelection(picked: PickItem[], items: PickItem[]): { project?: string; base?: string; picked: PickItem[] } | null {
  if (!picked.length || selectionProblems(picked, items).length) return null;
  const alone = picked.find(i => i.project)?.project || (picked.length === 1 ? picked[0]?.opens : '');
  if (alone) return { project: alone, picked };
  const chosen = picked.length === 1 && picked[0]?.openWithRequired ? requiredChain(picked[0], items) : picked;
  const base = chosen?.length ? commonBases(chosen)?.[0] : undefined;
  return chosen && base ? { base, picked: chosen } : null;
}

function openItems(picked: PickItem[]): void {
  const target = openSelection(picked, allItems);
  if (target?.project) {
    boot(builderRouteUrl({ project: target.project, view: 'builder' }, { href: pickerAddress(), preserveBuilder: true }));
    return;
  }
  const record = target?.base ? bases[target.base] : null;
  if (target?.base && record) openBuild(target.base, includeFields(record, target.picked));
}

function printerChoice(project: string, config: Readonly<Record<string, unknown>>): BuildChoice | null {
  const held = includedItems(project, config, allItems);
  if (!held.length || held.some(i => i.bases.length < 2)) return null;
  const options = Object.keys(bases).filter(b => held.every(i => i.bases.includes(b)));
  if (options.length < 2) return null;
  return {
    id: 'printer', label: 'Printer', value: project, options: options.map(b => ({ value: b, label: bases[b]?.printer || b })),
    pick: base => {
      if (base === project || !bases[base]) return;
      const fields = new Set(held.flatMap(i => bases[project]?.parts?.find(p => p.id === i.part)?.fields || []));
      const pages = new Set(matrixTabs(MATRIX_STATE.MAT).filter(t => {
        const inc = tabIncludeField(MATRIX_STATE.MAT, t);
        return !!inc && fields.has(inc);
      }).map(t => t.id));
      const answers = Object.fromEntries(matrixAxes(MATRIX_STATE.MAT).filter(a => a.tab && pages.has(a.tab) && typeof config[a.id] === 'string').map(a => [a.id, String(config[a.id])]));
      openBuild(base, { ...answers, ...includeFields(must(bases[base], 'printer build ' + base), held) }, true, CONFIGURATION_STATE.cfgSize);
    },
  };
}

export async function installProjectPicker(): Promise<PickItem[]> {
  const pages = loadPages();
  if (projectSelectorOffered()) await loadBases();
  allItems = orderedItems(pickItems(bases, Object.keys(PROJECTS).filter(isProjectEnabled), await pages), (SETTINGS_STATE.BUILDER_SETTINGS as { projectOrder?: unknown } | null)?.projectOrder);
  const openOf = (project: string) => bases[project] ? includedItems(project, CONFIGURATION_STATE.treeCfg || {}, allItems) : [];
  const pickOf = (project: string) => {
    const held = openOf(project);
    return held.length > 1 ? held.map(i => i.id) : [];
  };
  installProjectSelectorHooks({
    projectsAddress: () => pickerAddress(pickOf(readBuilderRoute(location).project)),
    leaveForProjects: replace => boot(pickerAddress(pickOf(readBuilderRoute(location).project)), { replace }),
    crumbs: (project, label) => pickerCrumbs(openOf(project).map(i => i.label), bases[project]?.printer || '', label),
    takeIncludes: () => takenOf(takeStart('fields'), (entry): entry is string => typeof entry === 'string'),
    takeSize: () => takenOf(takeStart('size'), (entry): entry is number => typeof entry === 'number' && Number.isFinite(entry)),
    buildChoice: printerChoice,
    buildParts: (project, config) => {
      const parts = bases[project]?.parts || [];
      if (!parts.length) return null;
      return includedItems(project, config, allItems).map(item => {
        const part = parts.find(c => c.id === item.part);
        const context = Object.fromEntries(Object.entries(part?.context || {}).map(([host, containers]) => [(parts.find(o => o.id === host)?.fields || []).join(','), containers]));
        return { label: item.label, fields: part?.fields || [], guide: !!part?.guide, ...(part?.project ? { project: part.project, pin: part.pin || {}, context } : {}) };
      });
    },
  });
  window.addEventListener('popstate', () => {
    if (!readBuilderRoute(location).project || document.body.dataset.page === 'selector') location.reload();
  });
  return allItems;
}

export function renderProjectPicker(items: PickItem[]): void {
  const combinable = items.some(i => !i.project);
  const fromAddress = combinable ? (() => {
    try {
      const raw = new URLSearchParams(location.search).get('pick');
      if (raw === null) return null;
      const found = raw.split(',').map(id => items.find(i => itemLinks(i).includes(id))).filter((i): i is PickItem => !!i);
      return found.filter((item, index) => found.indexOf(item) === index);
    }
    catch (_) { return null; }
  })() : null;
  let selecting = fromAddress !== null;
  let picked: PickItem[] = fromAddress || [];
  let refocus = '', refocusBar = false;
  let aboutOpen = false;
  let builderVersion: BuilderVersionAnswer | undefined;
  let versionAsk: Promise<BuilderVersionAnswer> | null = null;
  const page = mountStaticBuilderPage({
    page: 'selector',
    onKey: e => e.key === 'Escape' && aboutOpen ? (closeAbout(), true) : e.key === 'Escape' && selecting ? (selecting = false, picked = [], refocusBar = true, draw(), true) : 'handled',
  });
  setPageIntro('buildHd', 'Projects', !items.length ? 'No project is being served. Start the Builder with --projects <folder> to serve one.' : combinable ? 'Tap a project to open it, or select several to configure them together.' : 'Tap a project to open it.');
  setCrumbs('buildHd', []);
  setJourney('Plan');
  const host = document.getElementById('buildTiles');
  if (!host) throw new Error('The Builder shell has no tile grid');
  const about = document.getElementById('aboutOpen');
  const showAbout = () => renderAbout(document, { projectLabel: '', sequenceRevision: null, builderVersion });
  const closeAbout = () => {
    aboutOpen = false;
    document.body.classList.remove('about');
    document.body.classList.add('builder');
    document.title = THEME.name;
    about?.focus();
  };
  if (about) about.onclick = () => {
    aboutOpen = true;
    document.body.classList.remove('builder');
    document.body.classList.add('about');
    setCrumbs('aboutHd', [{ label: 'All projects', onClick: closeAbout }, { label: 'About' }]);
    setPageIntro('aboutHd', 'About', 'Which Builder this is, and the licences of the open-source code and assets it runs on.');
    showAbout();
    document.title = 'About | ' + THEME.name;
    if (builderVersion === undefined) void (versionAsk ??= fetchBuilderVersion()).then(answer => {
      builderVersion = answer;
      if (aboutOpen) showAbout();
    });
  };
  const pill = (label: string, cls: string, onclick: () => void) => Object.assign(document.createElement('button'), { type: 'button', className: 'pick-pill ' + cls, textContent: label, onclick });
  const draw = () => {
    const earlier = new Map<string, Element>();
    for (const el of host.children) {
      const key = el instanceof HTMLElement ? el.dataset.item ?? (el.classList.contains('pick-bar') ? '' : null) : null;
      if (key !== null && key !== undefined) earlier.set(key, el);
    }
    const place = (key: string, el: Element) => {
      const old = earlier.get(key);
      if (old) old.replaceWith(el); else host.appendChild(el);
      earlier.delete(key);
    };
    const problems = selecting ? selectionProblems(picked, items) : [];
    if (combinable) {
      const bar = Object.assign(document.createElement('div'), { className: 'pick-bar' });
      if (!selecting) bar.appendChild(pill('Select multiple', 'is-lit', () => {
        selecting = true;
        refocusBar = true;
        draw();
      }));
      else {
        bar.appendChild(pill('Cancel', 'is-quiet', () => {
          selecting = false;
          picked = [];
          refocusBar = true;
          draw();
        }));
        const first = problems[0];
        const count = Object.assign(document.createElement('span'), { className: 'pick-count', textContent: picked.length ? `${picked.length} selected` + (first ? '. ' + problemText(first) : '') : 'Select the projects to configure together' });
        count.setAttribute('role', 'status');
        bar.appendChild(count);
        if (picked.length) {
          const go = pill(picked.length > 1 ? 'Configure together' : 'Configure', 'is-lit pick-go', () => openItems(picked));
          go.disabled = !openSelection(picked, items);
          bar.appendChild(go);
        }
      }
      place('', bar);
    }
    for (const item of items) {
      const on = picked.some(o => o.id === item.id);
      const reason = item.links ? '' : on ? problems.find(problem => problem.item.id === item.id)?.reason ?? '' : selecting ? pickReason(item, picked, items) : lockReason(item, [], items);
      const locked = !on && !!reason;
      const action = item.links ? '' : selecting ? (on ? 'Selected' : locked ? 'Locked' : 'Select') : locked ? 'Locked' : 'Open';
      const cover = '<span class="project-thumb-fallback" aria-hidden="true">' + esc(item.label.charAt(0).toUpperCase()) + '</span>' + (item.cover ? '<img class="project-thumb" alt="" loading="lazy" src="' + esc(item.cover) + '">' : '');
      const actions = (action ? `<button type="button" class="pv-open"${locked ? ' disabled' : selecting ? ` aria-pressed="${on}"` : ''}>${action}</button>` : '')
        + cardLinksOf(item).map(link => `<a href="${esc(link.href)}" target="_blank" rel="noopener noreferrer">${esc(link.label)}</a>`).join('');
      const status = projectStatusLabel(presentedBy(item));
      const tile = tileEl({ cls: 'stagetile projtile' + (item.links ? ' linkonly' : locked ? ' locked' : ''), coverCls: 'stagecover projectcover', coverInner: cover, name: esc(item.label), meta: esc(item.note), facts: esc(reason), pv: actions, ...(status ? { chip: esc(status) } : {}) });
      if (action && !locked) tile.addEventListener('click', e => {
        if ((e.target as Element).closest('a')) return;
        if (selecting) {
          picked = picked.some(o => o.id === item.id) ? picked.filter(o => o.id !== item.id)
            : !picked.length && item.openWithRequired ? requiredChain(item, items) ?? [item] : [...picked, item];
          refocus = item.id;
          draw();
        }
        else openItems([item]);
      });
      tile.querySelector<HTMLImageElement>('.project-thumb')?.addEventListener('error', e => (e.target as HTMLElement).remove());
      tile.dataset.item = item.id;
      tile.classList.toggle('picked', on);
      if (selecting && action) {
        const check = Object.assign(document.createElement('span'), { className: 'pick-check' });
        check.setAttribute('aria-hidden', 'true');
        tile.querySelector('.cover')?.appendChild(check);
      }
      place(item.id, tile);
    }
    earlier.forEach(el => { el.remove(); });
    host.classList.toggle('selecting', selecting);
    if (refocus) host.querySelector<HTMLElement>(`[data-item="${refocus}"] .pv-open`)?.focus({ preventScroll: true });
    else if (refocusBar) host.querySelector<HTMLElement>('.pick-bar .pick-pill')?.focus({ preventScroll: true });
    refocus = '';
    refocusBar = false;
    try {
      const url = new URL(pickerAddress(picked.map(i => i.id)));
      if (selecting && !picked.length) url.searchParams.set('pick', '');
      if (url.href !== location.href) history.replaceState(history.state, '', url.href);
    } catch (_) {}
  };
  if (items.length) draw();
  page.reveal();
}
