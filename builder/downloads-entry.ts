import { flagHTML } from '../core/flags.ts';
import { THEME } from '../core/theme.ts';
import { mountStaticBuilderPage } from './shell.ts';
import { bomCsv } from '../core/bom.ts';
import { builderRouteUrl, readBuilderRoute, routeConfigCode, writeAddress } from '../core/builder-route.ts';
import { applyCfgCode, defCfg, normalizeCfg } from '../core/config-resolve.ts';
import { buildConfigPanel } from '../core/config-ui.ts';
import { fetchData, readJsonSnapshot, runtimeResourceURL } from '../core/data-transport.ts';
import { documentRefusal } from '../core/doc-check.ts';
import { downloadPagePath, downloadPageProblems, type DownloadFile, type DownloadPage } from '../core/download-page.ts';
import { MATRIX_DOCUMENT_LABEL, validateMatrixDocument, type MatrixDocument } from '../core/matrix-document.ts';
import { setPartNames } from '../core/part-names.ts';
import { DOWNLOAD_MARK_HTML, clickDownloadBlob, externalLinkHTML, htmlFragmentEl, setCrumbs, setJourney, setPageIntro } from '../core/primitives.ts';
import { leaveForProjects, safeProjectsHomeAddress } from '../core/projects-home.ts';
import { enterSurfaceMode, exitSurfaceMode } from '../core/app-control.ts';
import type { BuilderCopyDocument } from '../core/builder-copy.ts';
import { setBuilderDocs } from '../core/state-builder-docs.ts';
import { setConfiguration } from '../core/state-configuration.ts';
import { setMatrix } from '../core/state-matrix.ts';
import { setProject } from '../core/state-project.ts';
import { cfgCode, esc } from '../core/util.ts';
import { CONFIGURE_START_NOTE } from './reader-stages.ts';
import { createReaderSurfaces, renderPrimer, type ModeKeyResult, type ReaderSurfaceId } from './reader-surfaces.ts';

const PAGE_LABEL = 'Download page';
const SURFACE_CLASSES: Record<ReaderSurfaceId, string> = { builder: 'builder', guide: 'guide', intro: 'intro', config: 'config', deliverables: 'deliv', about: 'about', primer: 'primer', 'builder-preview': 'preview' };
const FILE_SURFACES: readonly ReaderSurfaceId[] = ['builder', 'primer', 'deliverables'];
const EXTERNAL_HREF = /^https?:\/\//i;
const plural = (n: number, word: string): string => n + ' ' + word + (n === 1 ? '' : 's');
const fileSize = (b: number): string => b < 1024 ? b + ' B' : b < 1048576 ? Math.round(b / 1024) + ' kB' : (b / 1048576).toFixed(1) + ' MB';
const fileStem = (t: string): string => t.trim().replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const fileBase = (filePath: string): string => filePath.slice(filePath.lastIndexOf('/') + 1);
const pageCrumbs = (label: string) => [{ label: 'All projects', onClick: () => leaveForProjects(), href: safeProjectsHomeAddress() }, { label }];
const fileFlag = (name: string, link = '', archive = ''): string => flagHTML({ surface: 'download_file', spot: 'file:' + (archive && archive + '/') + name, label: name, about: { file: name, link } }, { room: '.pkgrow' });
const linkRowHTML = (link: { label: string; href: string; note?: string }): string =>
  '<div class="pkgrow pkgitem">' + (EXTERNAL_HREF.test(link.href) ? externalLinkHTML(link.href, link.label) : '<a href="' + esc(link.href) + '">' + esc(link.label) + '</a>')
  + (link.note ? '<div class="delivnote">' + esc(link.note) + '</div>' : '') + fileFlag(link.label, link.href) + '</div>';

function triggerFileDownload(file: DownloadFile): void {
  const a = document.createElement('a');
  a.href = runtimeResourceURL(file.path);
  a.download = fileBase(file.path);
  document.body.appendChild(a);
  a.click();
  a.remove();
}

const fileMetaRowsHTML = (file: DownloadFile): string =>
  '<div class="pkgrow pkgmeta">Archive<span>' + esc(fileBase(file.path)) + fileFlag(fileBase(file.path)) + '</span></div>'
  + '<div class="pkgrow pkgmeta">Size<span>' + esc(fileSize(file.bytes)) + '</span></div>'
  + '<div class="pkgrow pkgsum">SHA-256<code>' + esc(file.sha256) + '</code></div>';

function fileDownloadCard(file: DownloadFile): HTMLElement {
  const base = fileBase(file.path);
  const sec = document.createElement('section');
  sec.className = 'delivsec';
  sec.innerHTML = '<div class="delivhead"><h3>' + esc(file.name) + ' <span class="delivc">' + esc(fileSize(file.bytes)) + '</span></h3>'
    + (file.note ? '<div class="delivnote">' + esc(file.note) + '</div>' : '') + '</div>'
    + '<div class="pkglist">' + fileMetaRowsHTML(file) + '</div>'
    + '<a class="cfgdone is-lit" href="' + esc(runtimeResourceURL(file.path)) + '" download="' + esc(base) + '">' + esc(file.name) + DOWNLOAD_MARK_HTML + '</a>';
  return sec;
}

function sectionCards(page: DownloadPage): HTMLElement[] {
  const cards: HTMLElement[] = [];
  for (const section of page.sections || []) {
    const sec = document.createElement('section');
    sec.className = 'delivsec';
    sec.innerHTML = '<div class="delivhead"><h3>' + esc(section.title) + '</h3></div>'
      + '<div class="pkglist">' + section.lines.map(line => '<div class="pkgrow pkgitem">' + esc(line) + '</div>').join('') + '</div>';
    cards.push(sec);
  }
  if (page.links?.length) {
    const sec = document.createElement('section');
    sec.className = 'delivsec';
    sec.innerHTML = '<div class="delivhead"><h3>Related</h3></div><div class="pkglist">' + page.links.map(linkRowHTML).join('') + '</div>';
    cards.push(sec);
  }
  return cards;
}

async function loadPage(project: string): Promise<DownloadPage> {
  const path = downloadPagePath(project), response = await fetchData(path);
  if (!response.ok) throw new Error(PAGE_LABEL + ' HTTP ' + response.status);
  const fetched: unknown = await readJsonSnapshot(response);
  const problems = downloadPageProblems(fetched, project);
  if (problems.length) throw documentRefusal(PAGE_LABEL, path, problems);
  return fetched as DownloadPage;
}

function populateFileDeliverables(page: DownloadPage): void {
  const files = page.files || [];
  const mainCol = document.querySelector<HTMLElement>('#delivBody > .delivcol:not(.delivcol-side)');
  const sideCol = document.getElementById('pkgCol');
  const bomSec = document.getElementById('bomSec');
  const bomHeading = bomSec?.querySelector<HTMLElement>('.delivhead h3');
  const bomNote = document.getElementById('bomNote');
  const bomTable = document.getElementById('bomTable');
  const pkgSec = document.getElementById('pkgSec');
  const pkgHeading = pkgSec?.querySelector<HTMLElement>('.delivhead h3');
  const pkgNote = pkgSec?.querySelector<HTMLElement>('.delivhead .delivnote');
  const pkgList = document.getElementById('pkgList');
  const dlPkg = document.getElementById('dlPkg') as HTMLButtonElement | null;

  const first = files[0];
  if (first && pkgSec && pkgList && dlPkg) {
    if (pkgHeading) pkgHeading.innerHTML = esc(files.length === 1 ? 'Download package' : first.name) + ' <span id="pkgCount" class="delivc">' + esc(fileSize(first.bytes)) + '</span>';
    if (pkgNote) pkgNote.textContent = first.note || 'Verified archive ready to download.';
    pkgList.classList.add('pkglist');
    pkgList.replaceChildren(htmlFragmentEl(fileMetaRowsHTML(first)));
    dlPkg.disabled = false;
    dlPkg.innerHTML = esc(files.length === 1 ? 'Download package' : 'Download ' + first.name) + DOWNLOAD_MARK_HTML;
    dlPkg.onclick = () => triggerFileDownload(first);
    for (const extra of files.slice(1)) sideCol?.appendChild(fileDownloadCard(extra));
  } else if (sideCol) {
    sideCol.hidden = true;
  }

  const archivesWithContents = files.filter(file => file.contents?.length);
  if (bomSec) bomSec.hidden = !files.length;
  if (bomSec && bomHeading && bomNote && bomTable) {
    if (archivesWithContents.length === 1 && archivesWithContents[0]?.contents) {
      const entries = archivesWithContents[0].contents;
      bomHeading.innerHTML = 'In the archive <span id="bomCount" class="delivc">' + esc(plural(entries.length, 'file')) + '</span>';
      bomNote.textContent = 'Extract the archive and keep these files together in one folder.';
      bomTable.classList.add('pkglist');
      bomTable.replaceChildren(htmlFragmentEl(entries.map(entry =>
        '<div class="pkgrow pkgitem"><code>' + esc(entry.name) + '</code>' + (entry.note ? '<div class="delivnote">' + esc(entry.note) + '</div>' : '') + fileFlag(entry.name) + '</div>',
      ).join('')));
    } else if (archivesWithContents.length > 1) {
      const total = archivesWithContents.reduce((sum, file) => sum + (file.contents?.length || 0), 0);
      bomHeading.innerHTML = 'In the archives <span id="bomCount" class="delivc">' + esc(plural(total, 'file')) + '</span>';
      bomNote.textContent = 'Contents listed for each downloadable archive.';
      bomTable.replaceChildren(htmlFragmentEl(archivesWithContents.map(file => {
        const entries = file.contents || [];
        return '<details class="bomcat" open><summary><span class="bcname">' + esc(fileBase(file.path)) + '</span><span class="bccount">' + esc(plural(entries.length, 'file')) + '</span></summary>'
          + '<div class="pkglist">' + entries.map(entry => '<div class="pkgrow pkgitem"><code>' + esc(entry.name) + '</code>' + (entry.note ? '<div class="delivnote">' + esc(entry.note) + '</div>' : '') + fileFlag(entry.name, '', fileBase(file.path)) + '</div>').join('') + '</div></details>';
      }).join('')));
    } else {
      bomHeading.innerHTML = 'Included downloads <span id="bomCount" class="delivc">' + esc(plural(files.length, 'file')) + '</span>';
      bomNote.textContent = 'Verify the SHA-256 checksum after downloading.';
      bomTable.classList.add('pkglist');
      bomTable.replaceChildren(htmlFragmentEl(files.map(file =>
        '<div class="pkgrow pkgitem"><code>' + esc(fileBase(file.path)) + '</code>' + (file.note ? '<div class="delivnote">' + esc(file.note) + '</div>' : '') + fileFlag(fileBase(file.path)) + '</div>',
      ).join('')));
    }
  }
  if (mainCol) for (const card of sectionCards(page)) mainCol.appendChild(card);
}

function showFileProject(project: string, page: DownloadPage): (routeView: string) => void {
  document.body.classList.remove('builder');
  const primer = page.primer || null;
  const phases = primer ? ['Plan', 'Download'] : ['Download'];
  const primerOpened = new Set<string>();
  populateFileDeliverables(page);

  const openView = (target: 'primer' | 'deliv', push: boolean): void => {
    const view: 'primer' | 'deliv' = target === 'primer' && primer ? 'primer' : 'deliv';
    if (view === 'primer' && primer) {
      enterSurfaceMode('primer', FILE_SURFACES, {
        classes: [SURFACE_CLASSES.primer],
        onKey: e => e.key === 'Escape' ? (leaveForProjects(), true) : { preventDefault: false, stopPropagation: false },
      });
      setCrumbs('primerHd', pageCrumbs(page.label));
      setPageIntro('primerHd', primer.title, primer.lead);
      setJourney('Plan', phases, undefined, 'Download');
      renderPrimer(document, primer, { config: null, linkShown: link => !!link.href || link.to === 'deliv' }, primerOpened);
      const go = document.getElementById('primerGo');
      if (go) {
        go.textContent = 'Go to Download';
        go.onclick = () => openView('deliv', true);
      }
      document.title = page.label + ' | ' + THEME.name;
      const panel = document.getElementById('primerPanel');
      if (panel) panel.scrollTop = 0;
    } else {
      enterSurfaceMode('deliverables', FILE_SURFACES, {
        classes: [SURFACE_CLASSES.deliverables],
        onKey: e => e.key === 'Escape' ? (primer ? openView('primer', true) : leaveForProjects(), true) : { preventDefault: false, stopPropagation: false },
      });
      setCrumbs('delivHd', primer
        ? [
          { label: 'All projects', onClick: () => leaveForProjects(), href: safeProjectsHomeAddress() },
          { label: page.label, onClick: () => openView('primer', true), href: builderRouteUrl({ project, view: 'primer' }, { preserveBuilder: true }) },
          { label: 'Download' },
        ]
        : pageCrumbs(page.label));
      setPageIntro('delivHd', 'Download', page.intro || '');
      setJourney('Download', phases, undefined, 'Download');
      document.title = (primer ? 'Download · ' : '') + page.label + ' | ' + THEME.name;
      const panel = document.getElementById('delivPanel');
      if (panel) panel.scrollTop = 0;
    }
    if (push) {
      const nextUrl = builderRouteUrl({ project, view: view === 'deliv' ? 'deliv' : 'primer' }, { preserveBuilder: true });
      if (nextUrl !== location.href) writeAddress(nextUrl, { view }, true);
    }
  };

  if (primer) {
    const sections = document.getElementById('primerSections');
    sections?.addEventListener('toggle', e => {
      if (e.target instanceof HTMLDetailsElement && e.target.dataset.item) {
        if (e.target.open) primerOpened.add(e.target.dataset.item);
        else primerOpened.delete(e.target.dataset.item);
      }
    }, true);
    sections?.addEventListener('click', e => {
      const btn = e.target instanceof Element ? e.target.closest<HTMLButtonElement>('button[data-to]') : null;
      if (btn?.dataset.to === 'deliv') openView('deliv', true);
    });
  }

  const initial = readBuilderRoute(location).view;
  openView(primer && initial !== 'deliv' ? 'primer' : 'deliv', false);
  return routeView => openView(primer && routeView !== 'deliv' ? 'primer' : 'deliv', false);
}

function showConfigured(project: string, page: DownloadPage, configure: NonNullable<DownloadPage['configure']>): void {
  const problems = validateMatrixDocument(configure.matrix);
  if (problems.length) throw documentRefusal(MATRIX_DOCUMENT_LABEL, downloadPagePath(project), problems);
  setMatrix('MAT', configure.matrix as MatrixDocument);
  setConfiguration('treeCfg', defCfg());
  normalizeCfg();
  const code = routeConfigCode();
  if (code) applyCfgCode(code);
  setConfiguration('configured', true);
  setPartNames(configure.partNames);
  const copy = (configure.copy as BuilderCopyDocument | undefined) || { version: 1, _rev: 0, records: {} };
  setBuilderDocs('BUILDER_COPY', page.intro ? { ...copy, records: { ...copy.records, 'builder.page.download-bom': { ...copy.records['builder.page.download-bom'], intro: page.intro } } } : copy);
  setBuilderDocs('_deliv', { bom: configure.bom as never, sourceFailed: false, failures: {} });
  const surfaces = createReaderSurfaces({
    $: id => document.getElementById(id),
    enterSurface: (id, onKey: (e: KeyboardEvent) => ModeKeyResult) => {
      enterSurfaceMode(id, [id], {
        classes: [SURFACE_CLASSES[id]], onKey: e => {
          const r = onKey(e);
          return r === 'handled' ? { preventDefault: false, stopPropagation: false } : r;
        }
      });
    },
    exitSurface: id => { exitSurfaceMode(id, { className: SURFACE_CLASSES[id] }); },
    historyEnabled: false, projectLabel: () => page.label, setDocTitle: () => {
      document.title = page.label + ' | ' + THEME.name;
    },
    deliverablesEnabled: () => true, packageWithheld: () => true, showDeliverablesCrumbs: () => false, onDeliverablesEscape: () => leaveForProjects(),
  });
  document.getElementById('pkgCol')?.remove();
  const options = document.getElementById('cfgSel');
  if (!options) throw new Error('The Configure options host is missing');
  const column = Object.assign(document.createElement('div'), { className: 'delivcol delivcol-side' });
  const card = Object.assign(document.createElement('section'), { className: 'delivsec', id: 'cfgSec', innerHTML: '<div class="delivhead"><h3>Configure your build</h3><div class="delivnote">' + esc(CONFIGURE_START_NOTE) + '</div></div>' });
  const csv = Object.assign(document.createElement('button'), {
    type: 'button', className: 'cfgdone is-lit', id: 'dlBom', innerHTML: 'Download BOM (.csv)' + DOWNLOAD_MARK_HTML,
    onclick: () => {
      const chosen = cfgCode();
      clickDownloadBlob(new Blob([bomCsv()], { type: 'text/csv;charset=utf-8' }), (fileStem(page.label) || fileStem(project) || 'build') + (chosen ? '-' + chosen : '') + '-BOM.csv');
    },
  });
  card.append(options, csv);
  column.appendChild(card);
  for (const file of page.files || []) column.appendChild(fileDownloadCard(file));
  for (const note of sectionCards(page)) column.appendChild(note);
  document.getElementById('delivBody')?.appendChild(column);
  surfaces.enterDeliverables();
  setCrumbs('delivHd', pageCrumbs(page.label));
  const syncUrl = (): void => {
    writeAddress(builderRouteUrl({ project, code: cfgCode(), view: 'deliv' }));
  };
  const counted = (): void => {
    surfaces.renderBuildChoiceStrip('delivChoiceStrip');
    surfaces.buildBomTable();
  };
  const rerender = (): void => {
    buildConfigPanel({ target: options, titleTarget: false, rerender, preview: counted, syncUrl });
  };
  rerender();
}

export async function bootDownloads(project: string): Promise<void> {
  const page = await loadPage(project), [link, ...links] = page.links || [];
  if (link && !link.note && !links.length && !page.configure && !page.primer && !page.files?.length && !page.sections?.length) {
    location.replace(link.href);
    return;
  }
  const staticPage = mountStaticBuilderPage({ title: page.label + ' | ' + THEME.name });
  setProject('projKey', project);
  const syncFileView = page.configure ? (showConfigured(project, page, page.configure), null) : showFileProject(project, page);
  const routeKey = () => JSON.stringify({ ...readBuilderRoute(location), code: '', view: '' });
  const opened = routeKey();
  const onRoute = () => {
    const next = readBuilderRoute(location);
    if (routeKey() !== opened || !next.project) {
      location.reload();
      return;
    }
    syncFileView?.(next.view);
  };
  window.addEventListener('hashchange', onRoute);
  window.addEventListener('popstate', onRoute);
  staticPage.reveal();
}
