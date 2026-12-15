import { THEME } from '../core/theme.js';
import { mountStaticBuilderPage } from './shell.js';
import { bomCsv } from '../core/bom.js';
import { builderRouteUrl, readBuilderRoute, routeConfigCode } from '../core/builder-route.js';
import { applyCfgCode, defCfg, normalizeCfg } from '../core/config-resolve.js';
import { buildConfigPanel } from '../core/config-ui.js';
import { fetchData, readJsonSnapshot, runtimeResourceURL } from '../core/data-transport.js';
import { documentRefusal } from '../core/doc-check.js';
import { downloadPagePath, downloadPageProblems, type DownloadFile, type DownloadPage } from '../core/download-page.js';
import { MATRIX_DOCUMENT_LABEL, validateMatrixDocument, type MatrixDocument } from '../core/matrix-document.js';
import { setPartNames } from '../core/part-names.js';
import { DOWNLOAD_MARK_HTML, clickDownloadBlob, setCrumbs, setJourney, setPageIntro } from '../core/primitives.js';
import { leaveForProjects, safeProjectsHomeAddress } from '../core/projects-home.js';
import { enterMode, enterSurfaceMode, exitSurfaceMode } from '../core/app-control.js';
import type { BuilderCopyDocument } from '../core/builder-copy.js';
import { setBuilderDocs } from '../core/state-builder-docs.js';
import { setConfiguration } from '../core/state-configuration.js';
import { setMatrix } from '../core/state-matrix.js';
import { setProject } from '../core/state-project.js';
import { cfgCode, esc } from '../core/util.js';
import { CONFIGURE_START_NOTE } from './configure-tile.js';
import { createReaderSurfaces, type ModeKeyResult, type ReaderSurfaceId } from './reader-surfaces.js';

const PAGE_LABEL = 'Download page';
const SURFACE_CLASSES: Record<ReaderSurfaceId, string> = { builder: 'builder', guide: 'guide', intro: 'intro', config: 'config', deliverables: 'deliv', about: 'about', primer: 'primer', 'builder-preview': 'preview' };
const fileSize = (b: number): string => b < 1024 ? b + ' B' : b < 1048576 ? Math.round(b / 1024) + ' kB' : (b / 1048576).toFixed(1) + ' MB';
const fileStem = (t: string): string => t.trim().replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const pageCrumbs = (label: string) => [{ label: 'All projects', onClick: () => leaveForProjects(), href: safeProjectsHomeAddress() }, { label }];

async function loadPage(project: string): Promise<DownloadPage> {
  const path = downloadPagePath(project), response = await fetchData(path);
  if (!response.ok) throw new Error(PAGE_LABEL + ' HTTP ' + response.status);
  const fetched: unknown = await readJsonSnapshot(response);
  const problems = downloadPageProblems(fetched, project);
  if (problems.length) throw documentRefusal(PAGE_LABEL, path, problems);
  return fetched as DownloadPage;
}

const filesPanel = (files: DownloadFile[]): HTMLElement => Object.assign(document.createElement('section'), {
  className: 'dlcard surface-card',
  innerHTML: '<h2 class="dlh">Download</h2>' + files.map(file => {
    const base = file.path.slice(file.path.lastIndexOf('/') + 1);
    return '<div class="dlfile"><a class="dlget btn primary" href="' + esc(runtimeResourceURL(file.path)) + '" download="' + esc(base) + '">' + esc(file.name) + '</a>'
      + '<p class="dlnote">' + esc(base) + ', ' + fileSize(file.bytes) + (file.note ? '. ' + esc(file.note) : '') + '</p><p class="dlsum">SHA-256 <code>' + esc(file.sha256) + '</code></p></div>';
  }).join(''),
});

function notesPanel(page: DownloadPage): HTMLElement | null {
  const sections = page.sections || [], links = page.links || [];
  if (!sections.length && !links.length) return null;
  return Object.assign(document.createElement('section'), {
    className: 'dlcard dlnotes surface-card',
    innerHTML: sections.map(s => '<h3 class="dlh3">' + esc(s.title) + '</h3><ul>' + s.lines.map(l => '<li>' + esc(l) + '</li>').join('') + '</ul>').join('')
      + (links.length ? '<h3 class="dlh3">Related</h3><ul>' + links.map(l => '<li><a href="' + esc(l.href) + '">' + esc(l.label) + '</a>' + (l.note ? ': ' + esc(l.note) : '') + '</li>').join('') + '</ul>' : ''),
  });
}

function showFiles(page: DownloadPage): void {
  document.body.classList.add('builder', 'preconfig');
  enterMode('builder', { onKey: () => 'handled' });
  const about = document.getElementById('aboutOpen');
  (about?.closest('.island-corner') || about)?.remove();
  setPageIntro('buildHd', 'Download', page.intro || '');
  setCrumbs('buildHd', pageCrumbs(page.label));
  setJourney('Download', ['Download']);
  const layout = Object.assign(document.createElement('div'), { className: 'dlpage dlpage-plain' });
  const stage = Object.assign(document.createElement('div'), { className: 'dlstage' });
  stage.replaceChildren(...[page.files?.length ? filesPanel(page.files) : null, notesPanel(page)].filter((p): p is HTMLElement => !!p));
  layout.appendChild(stage);
  document.getElementById('buildTiles')?.replaceChildren(layout);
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
  setBuilderDocs('_deliv', { bom: configure.bom as never, preflight: {}, sourceFailed: false, failures: {} });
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
  if (page.files?.length) column.appendChild(filesPanel(page.files));
  const notes = notesPanel(page);
  if (notes) column.appendChild(notes);
  document.getElementById('delivBody')?.appendChild(column);
  surfaces.enterDeliverables();
  setCrumbs('delivHd', pageCrumbs(page.label));
  const syncUrl = (): void => {
    history.replaceState(history.state, '', builderRouteUrl({ project, code: cfgCode(), view: 'deliv' }));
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
  const page = await loadPage(project);
  const staticPage = mountStaticBuilderPage({ title: page.label + ' | ' + THEME.name });
  setProject('projKey', project);
  setProject('dsKey', project);
  if (page.configure) showConfigured(project, page, page.configure); else showFiles(page);
  const routeKey = () => JSON.stringify({ ...readBuilderRoute(location), code: '', view: '' });
  const opened = routeKey();
  window.addEventListener('hashchange', () => { if (routeKey() !== opened) location.reload(); });
  staticPage.reveal();
}
