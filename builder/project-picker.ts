import { flagHTML } from '../core/flags.js';
import { fetchSitePlugins } from '../core/project-plugins.js';
import { pickerReturnAddress, visitProjectsPage } from '../core/projects-home.js';
import { projectKeys, projectSlug, projectId } from '../core/project-links.js';
import { bundleLacksData, fetchData, runtimeResourceURL } from '../core/data-transport.js';
import { builderRouteUrl, projectPaths, readBuilderRoute, type BuilderRouteView } from '../core/builder-route.js';
import { installProjectSelectorHooks, setPairs, pairs, projectSelectorOffered } from '../core/project-selector.js';
import { evaluateSelection, type PairMatrix } from '../core/pairs.js';
import { routeProjects } from '../core/builder-route.js';
import { installCardFilm } from './card-film.js';
import { mountStaticBuilderPage } from './shell.js';
import { escHTML as esc, PHASES, setCrumbs, setJourney, setPageIntro, tileEl } from '../core/primitives.js';
import { THEME } from '../core/theme.js';
import { fetchBuilderVersion, renderAbout, type BuilderVersionAnswer } from './about-surface.js';
import { DATASETS } from '../core/datasets.js';
import { isProjectEnabled } from '../core/project-availability.js';
import { thumbnailUrl } from '../core/project-thumbnail-sidecar.js';
import { projectStatusLabel } from '../core/project-status.js';
import { DOWNLOADS_SURFACE, cardLinks, downloadPagePath, downloadPageProblems, type CardLink, type DownloadPage } from '../core/download-page.js';
import { configuredSurfaceEnabled } from '../core/phase-surface-policy.js';
import { SETTINGS_STATE } from '../core/state-settings.js';
import { listPhrase } from '../core/util.js';

type PageTile = Pick<DownloadPage, 'project' | 'label' | 'intro' | 'thumbnail' | 'links' | 'files' | 'configure'>;
interface PickItem {
  id: string;
  label: string;
  note: string;
  cover: string;
  links?: CardLink[];
}
const labelOf = (id: string) => DATASETS[id]?.label || id;
const reasonFor = (items: PickItem[]) => evaluateSelection(items.map(i => i.id), pairs, id => items.find(i => i.id === id)?.label ?? labelOf(id));

async function loadPages(): Promise<PageTile[]> {
  const surfaces = (SETTINGS_STATE.BUILDER_SETTINGS as { phaseSurfaces?: unknown } | null)?.phaseSurfaces;
  const named = Object.keys(surfaces && typeof surfaces === 'object' ? surfaces : {}).filter(p => !DATASETS[p] && configuredSurfaceEnabled(DOWNLOADS_SURFACE, p, surfaces));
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

function pickItems(projects: string[], pages: PageTile[]): PickItem[] {
  const items: PickItem[] = projects.map(id => {
    const ds = DATASETS[id];
    return {id, label:labelOf(id), note:String(ds?.description || ''), cover:ds?.base ? thumbnailUrl(ds.base,0) : ''};
  });
  for (const page of pages) {
    const linkOnly = !page.configure && !page.files?.length;
    items.push({ id: page.project, label: page.label, note: page.intro || '', cover: page.thumbnail ? runtimeResourceURL(page.thumbnail) : '', ...(linkOnly ? { links: cardLinks(page.links) } : {}) });
  }
  return items;
}

export function orderedItems(items: PickItem[], order: unknown): PickItem[] {
  if (!Array.isArray(order)) return items;
  const rank = new Map<string, number>();
  for (const id of order) if (typeof id === 'string' && !rank.has(id)) rank.set(id, rank.size);
  const at = (item: PickItem) => rank.get(item.id) ?? rank.size;
  return items.map((item, index) => ({ item, index })).sort((a, b) => at(a.item) - at(b.item) || a.index - b.index).map(({ item }) => item);
}

const cardLinksOf = (item: PickItem): CardLink[] => item.links || cardLinks(SETTINGS_STATE.BUILDER_SETTINGS?.projectPresentation?.[item.id]?.['links']);
function itemLinks(item: PickItem): string[] { return [projectSlug(item.id), ...projectKeys(item.id)]; }
function pickerAddress(pick: string[] = []): string {
  if (typeof location === 'undefined') return '';
  const url = new URL(location.href);
  ['project', 'c', 'build', 'view', 'stage', 'p', 'base', 'parts', 'pick', 'guide'].forEach(k => url.searchParams.delete(k));
  if (pick.length) url.searchParams.set('pick', pick.map(projectSlug).join(','));
  if (projectPaths()) return builderRouteUrl({ view: 'projects' }, { href: url.href });
  url.hash = '';
  return url.toString();
}
const boot = (address: string, { replace = false }: { replace?: boolean } = {}): void => {
  if (replace) history.replaceState(null, '', address); else history.pushState(null, '', address);
  location.reload();
};
function openItems(picked: PickItem[], view: BuilderRouteView = 'config') {
  if (!picked.length || reasonFor(picked)) return;
  const project = picked.map(i => i.id).sort().join('+');
  boot(builderRouteUrl({project, view}, {href:pickerAddress(), preserveBuilder:true}));
}

export async function installProjectPicker(): Promise<PickItem[]> {
  const pages = loadPages(), path = 'variants/_pairs/index.json';
  if (projectSelectorOffered() && !bundleLacksData(path)) {
    const res = await fetchData(path);
    if (!res.ok && res.status !== 404) throw new Error('Project pairs could not load.');
    const data = res.ok ? await res.json() as PairMatrix[] : [];
    setPairs(data.filter(p => p.projects.every(id => DATASETS[id] && isProjectEnabled(id))));
  }
  const allItems = orderedItems(pickItems(Object.keys(DATASETS).filter(isProjectEnabled), await pages), (SETTINGS_STATE.BUILDER_SETTINGS as {projectOrder?:unknown} | null)?.projectOrder);
  const selected = () => routeProjects(readBuilderRoute(location));
  const address = () => {
    const ids = selected(), picker = pickerAddress(ids.length > 1 ? ids : []);
    return window.top && window.top !== window ? picker : pickerReturnAddress(picker, THEME.publicOrigin, SETTINGS_STATE.BUILDER_SETTINGS);
  };
  installProjectSelectorHooks({
    projectsAddress: address,
    leaveForProjects: replace => {
      const target = address();
      if (new URL(target).origin === location.origin) boot(target, { replace });
      else visitProjectsPage(target, replace);
    },
    crumbs: (_project, label) => {
      const labels = selected().map(labelOf);
      return labels.length > 1 ? [{label:labels.length + ' combined projects', fileLabel:listPhrase(labels)}] : [{label}];
    },
    buildParts: project => selected().length > 1 ? selected().map(id => ({project:id,label:labelOf(id),guide:project === id})) : null,
  });
  window.addEventListener('popstate', () => {
    if (!readBuilderRoute(location).project || document.body.dataset.page === 'selector') location.reload();
  });
  return allItems;
}

export function renderProjectPicker(items: PickItem[]): void {
  const combinable = pairs.length > 0;
  const fromAddress = combinable ? (() => {
    try {
      const raw = new URLSearchParams(location.search).get('pick');
      if (raw === null) return null;
      const found = raw.split(',').map(id => items.find(i => !i.links && itemLinks(i).includes(projectId(id)))).filter((i): i is PickItem => !!i);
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
  setJourney('Plan', PHASES.filter(phase => phase !== 'Verify'));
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
  const flagCards = () => {
    for (const item of items) {
      const body = host.querySelector(`[data-item="${CSS.escape(item.id)}"] > .body:not(:has(.flagbtn))`);
      body?.insertAdjacentHTML('beforeend', flagHTML({ surface: 'project_card', spot: 'card:' + item.id, label: item.label, everyBuild: true, about: { project: item.id, status: projectStatusLabel(item.id) } }, { room: '.body' }));
    }
  };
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
    const problem = selecting ? reasonFor(picked) : '';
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
        const count = Object.assign(document.createElement('span'), { className: 'pick-count', textContent: picked.length ? `${picked.length} selected` + (problem ? '. ' + problem : '') : 'Select the projects to configure together' });
        count.setAttribute('role', 'status');
        bar.appendChild(count);
        if (picked.length) {
          const go = pill(picked.length > 1 ? 'Configure together' : 'Configure', 'is-lit pick-go', () => openItems(picked));
          go.disabled = !!problem;
          bar.appendChild(go);
        }
      }
      place('', bar);
    }
    for (const item of items) {
      const on = picked.some(o => o.id === item.id);
      const next = on ? picked.filter(o => o.id !== item.id) : [...picked,item];
      const reason = selecting ? (item.links ? 'Opens outside the Builder.' : (!on || !problem) ? reasonFor(next) : '') : '';
      const locked = !!reason;
      const action = selecting ? (on ? 'Selected' : locked ? 'Locked' : 'Select') : item.links ? '' : locked ? 'Locked' : 'Open';
      const cover = '<span class="project-thumb-fallback" aria-hidden="true">' + esc(item.label.charAt(0).toUpperCase()) + '</span>' + (item.cover ? '<img class="project-thumb" alt="" loading="lazy" src="' + esc(item.cover) + '">' : '');
      const actions = (action ? `<button type="button" class="pv-open"${locked ? ' disabled' : selecting ? ` aria-pressed="${on}"` : ''}>${action}</button>` : '')
        + (on && picked.length > 1 && !problem ? '<button type="button" class="pick-here">Configure together</button>' : cardLinksOf(item).map(link => `<a href="${esc(link.href)}" target="_blank" rel="noopener noreferrer">${esc(link.label)}</a>`).join(''));
      const status = projectStatusLabel(item.id);
      const tile = tileEl({ cls: 'stagetile projtile' + (locked ? ' locked' : ''), coverCls: 'stagecover projectcover', coverInner: cover, name: esc(item.label), meta: esc(item.note), facts: esc(reason), pv: actions, ...(status ? { chip: esc(status) } : {}) });
      tile.addEventListener('click', e => {
        if ((e.target as Element).closest('.pick-here')) openItems(picked);
        else if (locked || (e.target as Element).closest('a')) return;
        else if (selecting) {
          picked = next;
          refocus = item.id;
          draw();
        }
        else if (item.links) tile.querySelector<HTMLAnchorElement>('.pv a')?.click();
        else openItems([item], 'builder');
      });
      tile.querySelector<HTMLImageElement>('.project-thumb')?.addEventListener('error', e => (e.target as HTMLElement).remove());
      const film = locked || !item.cover ? undefined : SETTINGS_STATE.BUILDER_SETTINGS?.cardFilms?.[item.id], picture = tile.querySelector<HTMLElement>('.projectcover');
      if (film && picture) installCardFilm(tile, picture, item.id, film);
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
    flagCards();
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
  void fetchSitePlugins().then(flagCards, () => {});
}
