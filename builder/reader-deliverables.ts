import { projectKeys } from '../core/project-links.js';
import { fetchData, runtimeResourceURL } from '../core/data-transport.js';
import { ST, type BuilderFailure } from '../core/state.js';
import { SURFACES_STATE, setSurfaces, supersedeRoute } from '../core/state-surfaces.js';
import { BUILDER_DOCS_STATE, setBuilderDocs } from '../core/state-builder-docs.js';
import { PROJECT_STATE } from '../core/state-project.js';
import { SETTINGS_STATE } from '../core/state-settings.js';
import { BOM_DOCUMENT_LABEL, bomCsv, captureBomCsv, bomDonorId, bomDonorOptions, setBomDonor, bomRowNames, bomShopGroups, bomUsesText, configuredBom, bomItemLinks, generatedPackageFiles, bomNativeIssue, hasShopLinks, listedProjects, packagedFileName, packageFileLeaf, packageFolder, validateBomDocument, type BomDocument } from '../core/bom.js';
import { allPartners, currentBuild } from '../core/build-projects.js';
import { categoryDisplayName, shopDisplayName } from '../core/part-names.js';
import { documentRefusal } from '../core/doc-check.js';
import { currentBuildId } from '../core/config-resolve.js';
import { copyText } from '../core/builder-copy.js';
import { genQrSvg, shareLink } from '../core/chrome.js';
import { actionDetailsEl, clickDownloadBlob, externalLinkHTML, FOLDER_MARK_HTML, htmlFragmentEl, PARTS_PAGE, setPageIntro, textBlockEl } from '../core/primitives.js';
import { PACKAGE_BOM_FOLDER, PACKAGE_BOM_NAME, PACKAGE_SHEET_NAME } from '../core/constants.js';
import { THEME } from '../core/theme.js';
import { isLocalHost } from '../core/deploy-flags.js';
import { DATASETS } from '../core/datasets.js';
import { projectSurfacePhase } from '../core/phase-surfaces.js';
import { thumbnailUrl } from '../core/project-thumbnail-sidecar.js';
import { projectStatusLabel } from '../core/project-status.js';
import { esc } from '../core/util.js';
import { assembleBuildStep, buildDownloadStem, captureStepAssemblyContext, sameSiteFile, stepFailureReason, stepSourceUrl } from '../core/step-assembly/client.js';
import { flagHTML, onFlagArrival } from '../core/flags.js';
import { answered, patientReader, type PatientReader } from '../core/patient-read.js';
import { loadCatalogue } from '../core/catalogue-client.js';
import { ambiguousSheetRows, bomDetail, bomDetailLinks, bomRowDetails, bomDrawerHtml, bomKitProductHtml, bomRowRecord, bomSheetRow, flaggedRowKey, linkFlag, rowSubject, ownerProjectId, safeBomPreviews, stripBomDetails, type BomDetail, type BomPreviewUnit } from './bom-details.js';
import { closeBomPreview, mountBomPreview } from './bom-preview.js';
import { PACKAGE_NOTICE_NAME, packageNoticeText, packageSheetNames, type AboutProject } from './about-surface.js';
import type { CatalogueSnapshot } from '../core/catalogue.js';
import type { BomCategory, BuilderBomItem, LoadDeliverablesOptions, ReaderContext } from './reader-surfaces.js';

interface FailureLike {
  kind: string;
  url: string;
  status: string | number;
  message: string;
  name?: string;
  folder?: string
}
interface FailureDetailsOptions {
  title: string;
  message: string;
  failure: FailureLike
}
interface ZipFolder { file(name: string, data: string | ArrayBuffer): void }
interface ZipArchive extends ZipFolder {
  folder(name: string): ZipFolder;
  generateAsync(options: { type: 'blob' }): Promise<Blob>
}
interface ZipConstructor { new(): ZipArchive }
interface PackageReport {
  dataset: typeof PROJECT_STATE.DS;
  build: string;
  failures: FailureLike[];
  stepNote: string;
  stepMade: boolean
}
interface BomRowDetail {
  unit: BomPreviewUnit | null;
  row: BuilderBomItem;
  detail: BomDetail | null;
  name: string;
  inKit: boolean;
  index: number;
  origin: string;
  kitName: string;
  order: string;
  offers: { label: string; url: string; meta: string }[];
  links: { label: string; url: string; meta: string }[];
  flag: ReturnType<typeof linkFlag>
}
interface BomTableState {
  cats: Set<string>;
  kits: Set<string>;
  closedShops: Set<string>;
  open: string | null;
  focus: string | null;
  focusKit: string | null;
  focusShop: string | null
}
type ElLookup = (id: string) => HTMLElement | null;

const plural = (n: number, word: string): string => n + ' ' + word + (n === 1 ? '' : 's');
const itemsAndParts = (items: number, parts: number): string => plural(items, 'distinct item') + (parts ? ' · ' + plural(parts, 'part') : '');
const bumpCount = (map: Map<string, number>, key: string) => { map.set(key, (map.get(key) || 0) + 1); };
const fetchText = (url: string, read: PatientReader): Promise<string> => url ? read(async ({ signal }) => answered(await fetch(url, { signal })).text()).catch(() => '') : Promise.resolve('');
const errorStatus = (e: unknown): string | number => e && typeof e === 'object' && 'status' in e && (typeof e.status === 'string' || typeof e.status === 'number') ? e.status : '';
const errorMessage = (e: unknown): string => String((e && typeof e === 'object' && 'message' in e ? e.message : '') || e || 'fetch failed');
const fetchFailure = (kind: string, url: string, err: unknown, status: string | number = ''): FailureLike => ({ kind, url: url || '', status: status || errorStatus(err), message: errorMessage(err) });
const delivFailures = (): Record<string, FailureLike> => {
  const map = BUILDER_DOCS_STATE._delivFailures || {};
  setBuilderDocs('_delivFailures', map);
  return map;
};
const bomFailure = (): FailureLike | null => BUILDER_DOCS_STATE._delivFailures?.bom || null;
const countedParts = (item: { quantity?: unknown; unit?: unknown }): number => item.unit ? 0 : (Number(item.quantity) || 0);
const rawFileUrl = (url: string): string => stepSourceUrl(url) ?? String(url || '').replace('github.com', 'raw.githubusercontent.com').replace('/blob/', '/');
const DL_LIB = 0.05;
const DL_STEP_TO = 0.7;
const DL_FETCH_TO = 0.82;
const DL_ZIP_CREEP = 0.985;
const STEP_FOLDER = 'CAD';
const BOM_LINK_MARK = '<span class="bomlink" role="img" aria-label="Links inside"><svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M6.6 9.4a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-.9.9M9.4 6.6a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l.9-.9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></span>';
const BOM_3D_CUBE = '<span class="bom3d" role="img" aria-label="3D view"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8 13.5 5v6L8 14.2 2.5 11V5z"/><path d="M2.5 5 8 8.2 13.5 5M8 8.2v6"/></svg></span>';
const BOM_NOTE = 'This list updates automatically from the parts in your selected configuration.', BOM_SHOP_NOTE = BOM_NOTE + ' Open a group, then open a part to see shop links.';
const SHEET_REWORDS: ReadonlyArray<readonly [string, string]> = [BOM_NOTE, BOM_SHOP_NOTE].map(note => [note, 'Every part this configuration resolved to, as it stood when this sheet was made.']);

const nameWithMark = (name: string, mark: string): string => {
  const cut = name.trimEnd().search(/\S+$/);
  return cut > 0 ? esc(name.slice(0, cut)) + '<span class="bomtail">' + esc(name.slice(cut).trimEnd()) + mark + '</span>' : '<span class="bomtail">' + esc(name) + mark + '</span>';
};
const failureDetails = ({ title, message, failure }: FailureDetailsOptions): HTMLElement => actionDetailsEl({
  className: 'deliv-failure', title, message,
  rows: failure ? [{ label: 'File', value: failure.url || 'unknown' }, { label: 'Status', value: failure.status || failure.message || 'failed' }] : [],
  actionLabel: 'Retry', actionAttrs: { 'data-deliv-retry': 'bom' },
});
function markMissingFileRows(root: ParentNode, failedUrls: ReadonlySet<string>): void {
  root.querySelectorAll('tr.pkgmissing').forEach(row => row.classList.remove('pkgmissing'));
  root.querySelectorAll('.pkgmissing-note').forEach(note => note.remove());
  root.querySelectorAll('td.filescell a[href], .bomdrawer-links a[href]').forEach(anchor => {
    if (!failedUrls.has(anchor.getAttribute('href') || '')) return;
    if (anchor.closest('td.filescell')) anchor.closest('tr')?.classList.add('pkgmissing');
    anchor.parentElement?.appendChild(Object.assign(document.createElement('span'), { className: 'pkgmissing-note', textContent: 'not downloaded' }));
  });
}
const filesFailureLines = (failedCount: number, stepNote: string): HTMLElement[] => [
  ...(failedCount ? [textBlockEl('delivmiss', failedCount === 1 ? 'One file could not be downloaded and is not in the zip.' : failedCount + ' files could not be downloaded and are not in the zip.')] : []),
  ...(stepNote ? [textBlockEl('delivmiss', stepNote)] : []),
];

async function fetchWithTimeout<T>(run: (signal: AbortSignal) => Promise<Response>, read: (r: Response) => Promise<T>, ms = 30000): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_r, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Request timed out after 30 seconds'));
      controller.abort();
    }, ms);
  });
  try {
    return await Promise.race([(async () => {
      const r = await run(controller.signal);
      return read(answered(r));
    })(), deadline]);
  } finally { clearTimeout(timer); }
}

async function loadBom(url: string | undefined, force: boolean, owns: () => boolean): Promise<BomDocument | null> {
  let bom: BomDocument | null = null, failure: BuilderFailure | null = null;
  if (url) try {
    const doc: unknown = await fetchWithTimeout(signal => fetchData(url, (path, opts) => fetch(path, { ...opts, ...(force ? { cache: 'no-store' as const } : {}), signal })), r => r.json()), problems = validateBomDocument(doc);
    if (problems.length) throw documentRefusal(BOM_DOCUMENT_LABEL, url, problems);
    bom = doc as BomDocument;
  } catch (e) { failure = fetchFailure('bom', url, e); }
  if (owns()) { if (failure) delivFailures().bom = failure; else delete BUILDER_DOCS_STATE._delivFailures?.bom; }
  return bom;
}

function bomCounts(cats: readonly BomCategory[]): { lines: number; parts: number; kitRows: number; kits: number; looseLines: number; looseParts: number } {
  let lines = 0;
  let parts = 0;
  let kitRows = 0;
  let kits = 0;
  let kitParts = 0;
  for (const [, its] of cats) for (const it of its) {
    const qty = countedParts(it);
    lines++;
    parts += qty;
    if (it.kit) {
      kitRows++;
      kits += Number(it.quantity) || 1;
      kitParts += qty;
    }
  }
  return { lines, parts, kitRows, kits, looseLines: lines - kitRows, looseParts: parts - kitParts };
}

const bomToggleFor = (host: HTMLElement, key: string): HTMLButtonElement | null =>
  [...host.querySelectorAll<HTMLButtonElement>('button[data-bom-toggle]')].find(t => t.getAttribute('data-bom-toggle') === key) || null;
const bomDrawerOf = (host: HTMLElement, key: string): Element | null => {
  const next = bomToggleFor(host, key)?.closest('tr')?.nextElementSibling;
  return next?.classList.contains('bomdrawer') ? next : null;
};

function bomTableState(host: HTMLElement, openBomKey: string | null): BomTableState {
  const active = document.activeElement, inHost = active && host.contains(active) ? active : null;
  const toggle = inHost?.closest('[data-bom-toggle]');
  const focus = toggle ? toggle.getAttribute('data-bom-toggle') : inHost?.closest('tr.bomdrawer') ? openBomKey : null;
  const focusKit = !focus ? inHost?.closest('tr.bomkit')?.getAttribute('data-bom-key') ?? null : null;
  const focusShop = !focus && !focusKit ? inHost?.closest('details.bomshop')?.getAttribute('data-bom-shop') ?? null : null;
  const attrSet = (sel: string, read: (el: Element) => string) => new Set([...host.querySelectorAll(sel)].map(read));
  return {
    cats: attrSet('details.bomcat[open]', el => el.getAttribute('data-bom-cat') || ''),
    kits: attrSet('details.bomkitlist[open]', el => el.closest('tr.bomkit')?.getAttribute('data-bom-key') || ''),
    closedShops: attrSet('details.bomshop:not([open])', el => el.getAttribute('data-bom-shop') || ''),
    open: openBomKey, focus, focusKit, focusShop,
  };
}

function renderBomHtml(cats: readonly BomCategory[], catalogue: CatalogueSnapshot | null, bomRows: Map<string, BomRowDetail>): string {
  const previews = safeBomPreviews();
  const owner = ownerProjectId();
  const kitNames = new Map<string, string>();
  let drawers = 0;
  const rowHtml = (it: BuilderBomItem, cat: string, kitId = ''): string => {
    const { name, qty, tickText, key } = bomSheetRow(cat, it, kitId, owner);
    const perKit = it.perKit && String(it.perKit) !== String(it.quantity) ? it.quantity + ' used \u00b7 ' + it.perKit + ' in the kit' : '';
    const { notes, offer, order } = bomRowDetails(it);
    const detail = [perKit, it.donor, notes].filter(Boolean).map(v => esc(v)).join(' · ');
    const info = bomDetail(bomRowRecord(catalogue, owner, it), it.kit ? it.name : name);
    if (it.kit) {
      const members = it.kit.items as BuilderBomItem[];
      const held = members.reduce((a, m) => a + countedParts(m), 0);
      const listedIn = it.kit.id;
      kitNames.set(listedIn, it.name);
      return '<tr class="bomkit" data-bom-key="' + esc(key) + '"><td class="qty">' + esc(qty) + '</td><td colspan="2" data-tick="' + esc(tickText) + '"><details class="bomkitlist"><summary><span class="kitname">' + esc(it.name) + flagHTML(rowSubject(key, it, it.name, cat), { room: '+summary' }) + '</span>'
        + '<span class="kitcount">' + itemsAndParts(members.length, held) + '</span></summary>'
        + (info ? bomKitProductHtml(info, linkFlag(key, it, it.name, cat)) : '') + '<table class="bom"><tbody>' + members.map(m => rowHtml(m, cat, listedIn)).join('') + '</tbody></table></details></td></tr>';
    }
    const used = bomUsesText(it, kitNames.get(kitId));
    const unit = previews.unitFor(it);
    const own = bomItemLinks(it), links = [...offer, ...own];
    const opens = !!unit || info !== null || links.length > 0 || !!it.uses;
    if (opens) bomRows.set(key, { unit, row: it, detail: info, name, inKit: kitId !== '', index: ++drawers, origin: cats.length > 1 ? categoryDisplayName(cat, bomRowNames(it)) : '', kitName: kitNames.get(kitId) || '', order, offers: bomDetailLinks(offer), links: bomDetailLinks(own), flag: linkFlag(key, it, name, cat, kitId) });
    const label = opens
      ? '<button type="button" class="bomtoggle" id="bomtoggle-' + drawers + '" aria-expanded="false" data-bom-toggle="' + esc(key) + '">' + (unit ? BOM_3D_CUBE : '') + '<span class="bomname">' + (links.length ? nameWithMark(name, BOM_LINK_MARK) : esc(name)) + '</span></button>'
      : esc(name);
    const flag = flagHTML(rowSubject(key, it, name, cat, kitId), { room: 'tr' });
    return '<tr' + (opens ? ' class="bomrow"' : '') + ' data-bom-key="' + esc(key) + '"><td class="qty">' + esc(qty) + '</td><td data-tick="' + esc(tickText) + '">' + label + (detail ? '<div class="delivnote">' + detail + '</div>' : '') + (used ? '<div class="delivnote bomuses">' + esc(used) + '</div>' : '') + '</td>' + (flag && '<td class="flagcell">' + flag + '</td>') + '<td class="filescell">' + links.map(s => externalLinkHTML(s.url, s.title || 'Source')).join(' ') + (offer.length && order ? '<span class="delivnote">' + esc(order) + '</span>' : '') + '</td></tr>';
  };
  const categoryHtml = ([cat, its]: BomCategory): string => {
    const q = its.reduce((a, it) => a + countedParts(it), 0);
    const count = cat === 'CAD assembly (.STEP)' ? its.length + ' assembl' + (its.length === 1 ? 'y' : 'ies')
      : its.length > 0 && its.every(it => !!it.kit) ? plural(its.reduce((s, it) => s + (Number(it.quantity) || 1), 0), 'kit')
        : itemsAndParts(its.length, q);
    const body = bomShopGroups(its).map(([shop, list]) => {
      const table = '<table class="bom"><tbody>' + list.map(it => rowHtml(it, cat)).join('') + '</tbody></table>';
      if (!shop) return table;
      const sq = list.reduce((a, it) => a + countedParts(it), 0);
      return '<details class="bomshop" open data-bom-shop="' + esc(cat + '|' + shop) + '"><summary><span class="bomshop-name">' + esc(shopDisplayName(shop, bomRowNames(list[0]))) + '</span><span class="bccount">' + itemsAndParts(list.length, sq) + '</span></summary>' + table + '</details>';
    }).join('');
    return '<details class="bomcat" data-bom-cat="' + esc(cat) + '"><summary><span class="bcname">' + esc(categoryDisplayName(cat, bomRowNames(its[0]))) + '</span><span class="bccount">' + count + '</span></summary>' + body + '</details>';
  };
  return cats.map(categoryHtml).join('');
}

function setPackageProgress($: ElLookup, text: string, fraction: number | null, creep = false, warn = false, quiet = false): void {
  const prog = $('dlProg'), rail = $('dlRail');
  if (prog) {
    prog.textContent = text;
    prog.classList.toggle('warn', warn);
    prog.classList.toggle('quiet', quiet && !warn);
  }
  if (!rail) return;
  if (fraction == null) {
    rail.hidden = true;
    rail.classList.remove('creep');
    return;
  }
  const pct = Math.max(0, Math.min(1, fraction)) * 100;
  rail.hidden = false;
  rail.classList.toggle('creep', creep);
  rail.classList.toggle('warn', warn);
  rail.style.setProperty('--dl-progress', pct.toFixed(2) + '%');
  rail.setAttribute('aria-valuenow', String(Math.round(pct)));
}

function publicBuildLink(): string {
  try {
    const here = new URL(shareLink(false, { view: 'builder' }));
    if (here.protocol === 'https:' && !isLocalHost(here.hostname)) return here.toString();
    const home = new URL(THEME.publicOrigin);
    home.pathname = here.pathname;
    home.search = here.search;
    home.hash = here.hash;
    return home.toString();
  } catch (_) { return ''; }
}

async function blobDataUrl(url: string, read: PatientReader): Promise<string> {
  try {
    if (!url) return '';
    const blob = await read(async ({ signal }) => answered(await fetch(url, { signal })).blob());
    return await new Promise<string>(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(String((reader.result as string | null) || ''));
      reader.onerror = () => resolve('');
      reader.readAsDataURL(blob);
    });
  } catch (_) { return ''; }
}

function captureSheetSnapshot($: ElLookup, captureBuildThumb: () => string, names: { label: string; title: string }, activeBuildId: string) {
  const stylesheetHrefs = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
    .filter(el => {
      try {
        return new URL(el.href, location.href).origin === location.origin;
      } catch (_) {
        return false;
      }
    }).map(el => el.href);
  const lift = (id: string): HTMLElement | null => {
    const el = $(id);
    return el ? el.cloneNode(true) as HTMLElement : null;
  };
  const head = lift('delivHd');
  const body = lift('delivBody');
  const ambiguous = ambiguousSheetRows();
  if (ambiguous.size) body?.querySelectorAll<HTMLElement>('#bomSec tr[data-bom-key]').forEach(row => {
    if (ambiguous.has(row.dataset.bomKey || '')) row.setAttribute('data-shared-tick', 'true');
  });
  const strip = lift('delivChoiceStrip');
  head?.querySelector('.crumbs')?.remove();
  body?.querySelector('.delivcol-side')?.remove();
  const live = $('delivTop')?.querySelector<HTMLElement>('.lockup-baked');
  const art = live?.querySelector<HTMLElement>('.lockup[data-lockup]');
  const mark = live ? live.cloneNode(true) as HTMLElement : null, lockupId = art?.dataset.lockup || '';
  const lockupHref = art && typeof getComputedStyle === 'function' ? (/^url\("(.+)"\)$/.exec(getComputedStyle(art).backgroundImage)?.[1] || '') : '';
  let thumbShot = '';
  try { thumbShot = captureBuildThumb(); } catch (_) {}
  const base = String(DATASETS[PROJECT_STATE.projKey]?.base || '').replace(/\/?$/, '/');
  return Object.freeze({
    stylesheetHrefs: Object.freeze(stylesheetHrefs), head, body, strip, mark, lockupId, lockupHref,
    thumbShot, thumbFallbackUrl: base ? thumbnailUrl(base, SETTINGS_STATE.BUILDER_SETTINGS?._rev || 0) : '',
    projectLabel: names.label, title: names.title, buildId: activeBuildId, formerBuilds: projectKeys(activeBuildId).slice(1),
  });
}

function packageLinks(rows: readonly { url: string; folder: string; archiveName: string }[], failed: readonly FailureLike[]) {
  const missing = new Set(failed.map(item => item.url));
  const local = new Map<string, string>();
  for (const row of rows) {
    if (sameSiteFile(row.url)) local.set(row.url, [...row.folder.split('/'), row.archiveName].map(encodeURIComponent).join('/'));
  }
  const href = (url: string, prefix = '') => {
    const path = local.get(url);
    if (!path) return url;
    return missing.has(url) ? '' : prefix + path;
  };
  return { missing, href };
}

async function packagePageHtml(sheet: ReturnType<typeof captureSheetSnapshot>, read: PatientReader, link: string, qrSvg: string, checklist: string, files: ReturnType<typeof packageLinks>, stepNote: string): Promise<string> {
  const [cssParts, lockupSvg, thumbData] = await Promise.all([
    Promise.all(sheet.stylesheetHrefs.map(href => fetchText(href, read))), fetchText(sheet.lockupHref, read),
    sheet.thumbShot ? Promise.resolve(sheet.thumbShot) : blobDataUrl(sheet.thumbFallbackUrl, read),
  ]);
  const markCss = lockupSvg ? '.lockup[data-lockup="' + sheet.lockupId + '"]{background-image:url("data:image/svg+xml;utf8,' + encodeURIComponent(lockupSvg) + '")}' : '';
  const shareHtml = '<div class="pkgshare">' + (sheet.mark && markCss ? sheet.mark.outerHTML : '')
    + '<div class="pkgtop surface-card"><div class="pkgproj"><h1 class="pkgproj-title">' + esc(sheet.projectLabel) + '</h1>'
    + (thumbData ? '<div class="cover stagecover"><img class="project-thumb" src="' + esc(thumbData) + '" alt=""></div>' : '')
    + '</div><div class="pkgway">' + (qrSvg ? '<div class="qrcard">' + qrSvg + '</div>' : '')
    + '<a class="qrlink" href="' + esc(link) + '">' + esc(link) + '</a>'
    + '<button type="button" class="dbtn pkgcopy" data-copy="' + esc(link) + '">Copy link</button></div></div></div>';
  [sheet.head, sheet.body].forEach(root => {
    if (!root) return;
    root.querySelectorAll('.action-details').forEach(panel => panel.remove());
    root.querySelector('#bomDonorControl')?.remove();
    stripBomDetails(root);
    markMissingFileRows(root, files.missing);
    root.querySelectorAll('td.filescell a[href]').forEach(anchor => {
      const url = anchor.getAttribute('href') || '', target = files.href(url);
      if (!target) anchor.replaceWith(anchor.textContent || '');
      else if (target !== url) anchor.setAttribute('href', target);
    });
    const bomSec = root.querySelector('#bomSec');
    const lines = filesFailureLines(files.missing.size, stepNote);
    if (bomSec && lines.length) {
      const missHost = Object.assign(document.createElement('div'), { id: 'filesFailures' });
      missHost.replaceChildren(...lines);
      bomSec.appendChild(missHost);
    }
    root.querySelectorAll('.delivnote').forEach(noteEl => {
      const swap = SHEET_REWORDS.find(([from]) => from === (noteEl.textContent || '').trim());
      if (swap) noteEl.textContent = swap[1];
    });
  });
  const out = (el: HTMLElement | null): string => el ? el.outerHTML : '';
  return '<!doctype html>\n<html lang="en" class="dev-pointer pkgsheet"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'
    + esc(sheet.title || THEME.prefix || THEME.name) + '</title><style>' + cssParts.join('\n') + '\n' + markCss + '</style></head><body class="m-ui-root deliv"'
    + (sheet.formerBuilds.length ? ' data-former-builds="' + esc(sheet.formerBuilds.join(' ')) + '"' : '')
    + (sheet.buildId ? ' data-package-build="' + esc(sheet.buildId) + '"' : '') + '><div class="app"><div class="stage"><div id="delivPanel" class="builder-page">'
    + shareHtml + out(sheet.head) + out(sheet.strip) + out(sheet.body) + '</div></div></div>'
    + '<script>document.querySelectorAll("[data-copy]").forEach(function(b){b.addEventListener("click",function(){var t=b.getAttribute("data-copy");var say=function(ok){var o=b.textContent;b.textContent=ok?"Copied \\u2713":"Copy failed";setTimeout(function(){b.textContent=o;},1400);};if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(t).then(function(){say(true);},function(){say(false);});return;}try{window.prompt("Copy this link:",t);say(true);}catch(e){say(false);}});});<\/script>'
    + (checklist ? '<script src="checklist.js"><\/script>' : '') + '</body></html>\n';
}

export const combinedNoticeProjects = (activeId: string): AboutProject[] =>
  allPartners().length ? listedProjects(currentBuild()).filter(({ id }) => id !== activeId).map(({ id, ds }) => {
    const row = DATASETS[id] ?? ds;
    return { id, label: row?.label || id, repo: row?.repo, repoLicense: row?.repoLicense };
  }) : [];

function createBomTable(R: ReaderContext, currentPackageReport: () => PackageReport | null) {
  const { $, deliverables } = R
  const bomRows = new Map<string, BomRowDetail>();
  let openBomKey: string | null = null;
  let bomDisclosureHost: HTMLElement | null = null;
  let bomFresh = true;
  let catalogue: CatalogueSnapshot | null = null;
  let donorPick = '';

  function closeBomRow(host: HTMLElement, key: string): void {
    if (openBomKey === key) openBomKey = null;
    closeBomPreview();
    const toggle = bomToggleFor(host, key);
    if (!toggle) return;
    const drawer = bomDrawerOf(host, key);
    if (drawer && document.activeElement && drawer.contains(document.activeElement)) toggle.focus({ preventScroll: true });
    drawer?.remove();
    toggle.closest('tr')?.classList.remove('is-open');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.removeAttribute('aria-controls');
  }

  function setBomRowOpen(host: HTMLElement, key: string, open: boolean, keepPlace = true): void {
    const toggle = bomToggleFor(host, key);
    const before = keepPlace && toggle ? toggle.getBoundingClientRect().top : null;
    if (openBomKey !== null && (open || openBomKey === key)) closeBomRow(host, openBomKey);
    const entry = bomRows.get(key), row = toggle?.closest('tr');
    if (open && toggle && entry && row) {
      host.querySelectorAll<HTMLDetailsElement>('details.bomkitlist[open]').forEach(kit => {
        if (!kit.contains(row)) kit.open = false;
      });
      const drawerId = 'bomdrawer-' + entry.index;
      row.insertAdjacentHTML('afterend', bomDrawerHtml({ id: drawerId, labelId: toggle.id, name: entry.name, detail: entry.detail, preview: !!entry.unit, row: entry.row, inKit: entry.inKit, origin: entry.origin, kitName: entry.kitName, order: entry.order, offers: entry.offers, links: entry.links, flag: entry.flag }));
      const drawerRow = row.nextElementSibling, report = currentPackageReport();
      if (drawerRow && report) markMissingFileRows(drawerRow, new Set(report.failures.map(f => String(f.url || ''))));
      row.classList.add('is-open');
      toggle.setAttribute('aria-expanded', 'true');
      toggle.setAttribute('aria-controls', drawerId);
      openBomKey = key;
      mountBomPreview(drawerRow, entry.unit);
    }
    if (before !== null && toggle?.isConnected) {
      const scroller = host.closest<HTMLElement>('.builder-page');
      const moved = toggle.getBoundingClientRect().top - before;
      if (scroller && Math.abs(moved) > 0.5) scroller.scrollTop += moved;
    }
  }

  function bindBomDisclosures(host: HTMLElement): void {
    if (bomDisclosureHost === host) return;
    bomDisclosureHost = host;
    host.addEventListener('click', event => {
      const target = event.target instanceof Element ? event.target : null;
      const own = target?.closest('button[data-bom-toggle]') ?? null;
      const row = !own && target && !target.closest('a,button,input,select,textarea,summary') ? target.closest('tr') : null;
      const toggle = own || row?.querySelector('button[data-bom-toggle]');
      if (toggle instanceof HTMLButtonElement && host.contains(toggle)) setBomRowOpen(host, toggle.getAttribute('data-bom-toggle') || '', toggle.getAttribute('aria-expanded') !== 'true');
    });
    host.addEventListener('toggle', event => {
      const kit = event.target;
      if (!(kit instanceof HTMLDetailsElement)) return;
      const drawer = openBomKey !== null ? bomDrawerOf(host, openBomKey) : null;
      const inKit = !!(drawer && kit.contains(drawer));
      if (kit.classList.contains('bomkitlist') && kit.open) {
        host.querySelectorAll<HTMLDetailsElement>('details.bomkitlist[open]').forEach(other => {
          if (other !== kit) other.open = false;
        });
        if (openBomKey !== null && !inKit) closeBomRow(host, openBomKey);
      } else if (!kit.open && openBomKey !== null && inKit) closeBomRow(host, openBomKey);
    }, true);
  }

  function openFlaggedRow(spot: string): string {
    const host = $('bomTable'), isLink = spot.startsWith('link:');
    if (!host || (!isLink && !spot.startsWith('row:'))) return '';
    if (!SURFACES_STATE.delivOn) {
      if (deliverables()) R.applyView('deliv');
      if (SURFACES_STATE.delivOn) R.histPush('deliv');
      return '';
    }
    const text = spot.slice(spot.indexOf(':') + 1);
    let key: string, rest: string[] = [];
    try {
      const parts = isLink ? JSON.parse(text) as string[] : [text];
      key = parts[0] ?? '';
      rest = parts.slice(1);
      key = flaggedRowKey(key, [...host.querySelectorAll<HTMLElement>('[data-flag-spot^="row:"]')].map(el => { const line = (el.dataset.flagSpot || '').slice(4); return [line, bomRows.get(line)?.row] as const; }));
    } catch { return ''; }
    const flag = [...host.querySelectorAll<HTMLElement>('.flagbtn')].find(el => el.dataset.flagSpot === 'row:' + key);
    if (!flag) return '';
    for (let box = flag.closest('details'); box; box = box.parentElement?.closest('details') ?? null) box.open = true;
    if (bomRows.has(key) && openBomKey !== key) setBomRowOpen(host, key, true, false);
    return isLink ? 'link:' + JSON.stringify([key, ...rest]) : 'row:' + key;
  }
  onFlagArrival(openFlaggedRow);

  function restoreBomTableState(host: HTMLElement, kept: BomTableState): void {
    host.querySelectorAll<HTMLDetailsElement>('details.bomcat').forEach(el => {
      if (kept.cats.has(el.getAttribute('data-bom-cat') || '')) el.open = true;
    });
    let kitSummary: HTMLElement | null = null, shopSummary: HTMLElement | null = null;
    for (const row of host.querySelectorAll('tr.bomkit')) {
      const key = row.getAttribute('data-bom-key') || '';
      const kit = row.querySelector('details.bomkitlist');
      const summary = row.querySelector('summary');
      if (kit instanceof HTMLDetailsElement && kept.kits.has(key)) kit.open = true;
      if (key === kept.focusKit && summary instanceof HTMLElement) kitSummary = summary;
    }
    for (const el of host.querySelectorAll<HTMLDetailsElement>('details.bomshop')) {
      const key = el.getAttribute('data-bom-shop') || '';
      if (kept.closedShops.has(key)) el.open = false;
      if (key && key === kept.focusShop && el.firstElementChild instanceof HTMLElement) shopSummary = el.firstElementChild;
    }
    if (kept.open !== null && bomRows.has(kept.open)) setBomRowOpen(host, kept.open, true, false);
    ((kept.focus !== null ? bomToggleFor(host, kept.focus) : null) || kitSummary || shopSummary)?.focus({ preventScroll: true });
  }

  function appendBomDonorControl(note: HTMLElement): void {
    const donors = bomDonorOptions(), first = donors[0];
    if (!first) return;
    const chosen = bomDonorId(), on = donors.some(d => d.id === chosen);
    if (on) donorPick = chosen;
    const selected = donors.some(d => d.id === donorPick) ? donorPick : first.id;
    const disabled = ST._dlBusy ? ' disabled' : '';
    note.append(htmlFragmentEl(
      '<div id="bomDonorControl"><label class="chrome-tick"><input type="checkbox" id="bomDonorChoice" class="chrome-choice-native"' + (on ? ' checked' : '') + disabled + '><span class="chrome-choice-mark" aria-hidden="true"></span></label>'
      + '<label for="bomDonorChoice">Reuse parts from my' + (donors.length === 1 ? ' ' + esc(first.label) : '') + '</label>'
      + (donors.length > 1 ? '<select id="bomDonorRevision" aria-label="Which donor build"' + disabled + '>' + donors.map(d => '<option value="' + esc(d.id) + '"' + (d.id === selected ? ' selected' : '') + '>' + esc(d.label) + '</option>').join('') + '</select>' : '')
      + (on ? '<p>Check that the parts listed under Reused are available and in working condition.</p>' : '') + '</div>',
    ));
    const box = note.querySelector<HTMLInputElement>('#bomDonorChoice');
    const select = note.querySelector<HTMLSelectElement>('#bomDonorRevision');
    if (!box) return;
    const apply = (focus: string) => {
      donorPick = select?.value || first.id;
      setBomDonor(box.checked ? donorPick : '');
      buildBomTable();
      $(focus)?.focus({ preventScroll: true });
    };
    box.addEventListener('change', () => apply(box.id));
    select?.addEventListener('change', () => {
      if (box.checked) apply(select.id); else donorPick = select.value;
    });
  }

  function showBomStatus(): void {
    const head = $('bomCount')?.parentElement;
    if (!head) return;
    const label = projectStatusLabel(ownerProjectId(), 'bom');
    let pill = head.querySelector<HTMLElement>('.chip');
    if (!label) { pill?.remove(); return; }
    if (!pill) { pill = document.createElement('span'); pill.className = 'chip'; head.insertBefore(pill, $('bomCount')); }
    pill.textContent = label;
  }

  function buildBomTable(): void {
    const host = $('bomTable');
    const note = $('bomNote');
    const cnt = $('bomCount');
    if (!host) return;
    showBomStatus();
    bindBomDisclosures(host);
    const kept = bomFresh ? null : bomTableState(host, openBomKey);
    bomFresh = false;
    if (openBomKey !== null) closeBomRow(host, openBomKey);
    closeBomPreview();
    bomRows.clear();
    const failure = bomFailure();
    if (failure) {
      host.replaceChildren(failureDetails({ title: 'Bill of materials unavailable', message: 'The bill of materials could not be fetched.', failure }));
      if (cnt) cnt.textContent = '';
      if (note) note.textContent = BOM_NOTE;
      return;
    }
    const cats = configuredBom() as BomCategory[];
    const nativeIssue = bomNativeIssue();
    if (nativeIssue) {
      host.replaceChildren(actionDetailsEl({ className: 'deliv-failure', title: 'BOM could not be generated', message: nativeIssue.message }));
      if (cnt) cnt.textContent = 'Needs attention';
      if (note) note.textContent = '';
      return;
    }
    const { kits, looseLines, looseParts } = bomCounts(cats);
    if (cnt) cnt.textContent = itemsAndParts(looseLines, looseParts) + (kits ? ' · ' + plural(kits, 'kit') : '');
    if (note) {
      note.textContent = hasShopLinks(cats) ? BOM_SHOP_NOTE : BOM_NOTE;
      appendBomDonorControl(note);
    }
    host.replaceChildren(htmlFragmentEl(renderBomHtml(cats, catalogue, bomRows)));
    if (kept) restoreBomTableState(host, kept);
  }

  function refreshCatalogue(): void {
    bomFresh = true;
    void loadCatalogue().then(s => {
      if (!s || JSON.stringify(s) === JSON.stringify(catalogue)) return;
      catalogue = s;
      if (SURFACES_STATE.delivOn && BUILDER_DOCS_STATE._deliv) buildBomTable();
    }).catch(() => {});
  }
  return { buildBomTable, refreshCatalogue }
}

function createPackageDownload(R: ReaderContext) {
  const { $, captureBuildThumb, buildName, projectLabel, onFilesSection, packageWithheld, offeredFileParts, offeredWholeBuild } = R
  let packageReport: PackageReport | null = null;
  const setProg = (text: string, fraction: number | null, creep = false, warn = false, quiet = false): void => setPackageProgress($, text, fraction, creep, warn, quiet);
  const currentPackageReport = (): PackageReport | null => {
    if (packageReport && (packageReport.dataset !== PROJECT_STATE.DS || packageReport.build !== currentBuildId())) packageReport = null;
    return packageReport;
  };
  function renderFilesFailures(): void {
    const report = currentPackageReport();
    const failures = report ? report.failures : [];
    const body = $('delivBody');
    if (body) markMissingFileRows(body, new Set(failures.map(f => String(f.url || ''))));
    $('filesFailures')?.replaceChildren(...filesFailureLines(failures.length, report ? report.stepNote : ''));
  }

  const packable = (): boolean => !packageWithheld() && R.currentProjectSurfaceIds().has('builder.download');

  function buildPackageCard(): void {
    const list = $('pkgList'), cnt = $('pkgCount');
    if (!list) return;
    if (!packable() || bomFailure() || bomNativeIssue()) {
      list.replaceChildren();
      if (cnt) cnt.textContent = '';
      return;
    }
    const folders = new Map<string, number>([[PACKAGE_BOM_FOLDER, 1]]);
    const wholeBuild = offeredWholeBuild();
    offeredFileParts().forEach(file => bumpCount(folders, packageFolder(file)));
    generatedPackageFiles().forEach(file => bumpCount(folders, file.folder));
    if (wholeBuild) bumpCount(folders, STEP_FOLDER);
    const ordered = [...folders.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    const report = currentPackageReport(), missing = new Map<string, number>();
    if (report) {
      report.failures.forEach(({ folder = '' }) => bumpCount(missing, folder));
      if (wholeBuild && !report.stepMade) bumpCount(missing, STEP_FOLDER);
    }
    list.replaceChildren(htmlFragmentEl(
      '<div class="pkgrow">' + esc(PACKAGE_SHEET_NAME) + '<span>open this first</span></div>'
      + '<div class="pkgrow">checklist.js<span>the sheet\'s tick boxes</span></div>'
      + '<div class="pkgrow">' + esc(PACKAGE_NOTICE_NAME) + '<span>where the files come from, and their licences</span></div>'
      + ordered.map(([folder, count]) => {
        const gone = Math.min(missing.get(folder) || 0, count);
        const base = wholeBuild && folder === STEP_FOLDER ? (count === 1 ? 'the whole build, one STEP file' : plural(count, 'file') + ', with the whole build') : plural(count, 'file');
        const note = !gone ? base : gone === count ? 'not downloaded' : (count - gone) + ' of ' + plural(count, 'file');
        return '<div class="pkgrow pkgfolder' + (gone === count ? ' pkgmissing' : '') + '">' + FOLDER_MARK_HTML + esc(folder) + '<span>' + esc(note) + '</span></div>';
      }).join(''),
    ));
    if (cnt) cnt.textContent = plural(ordered.filter(([folder, count]) => (missing.get(folder) || 0) < count).length + 3, 'item');
  }

  function buildFilesSection(): void {
    const btn = $('dlPkg') as HTMLButtonElement | null;
    if (!btn) return;
    const held = packageWithheld(), column = $('pkgCol');
    if (column) column.hidden = held;
    buildPackageCard();
    if (bomFailure()) setProg(held ? '' : 'Retry loading the bill of materials to prepare the package.', null, false, false, true);
    else if (bomNativeIssue()) setProg(held ? '' : 'Resolve the BOM issue before packaging files.', null);
    else if (!ST._dlBusy) setProg('', null);
    btn.disabled = !packable() || !!bomFailure() || !!bomNativeIssue() || !!ST._dlBusy;
    onFilesSection(btn);
    renderFilesFailures();
  }

  function captureBuildSnapshot() {
    if (!packable()) return null;
    const taken = new Set<string>();
    const rows = offeredFileParts().map(row => ({ ...row, folder: packageFolder(row), archiveName: packagedFileName(row, taken) }));
    const wholeBuild = offeredWholeBuild();
    const generated = generatedPackageFiles().map(file => ({ ...file }));
    const dataset = PROJECT_STATE.DS, datasetKey = String(PROJECT_STATE.projKey || '');
    const names = packageSheetNames(String(PROJECT_STATE.projKey || ''), projectLabel(), buildName());
    const label = names.label;
    const buildId = currentBuildId();
    const stem = buildDownloadStem();
    const stepFileName = stem + '.step';
    const source = (datasetKey ? DATASETS[datasetKey] : undefined) ?? dataset;
    const extraProjects = combinedNoticeProjects(datasetKey);
    const activeProject: AboutProject = { id: datasetKey || source?.id, label: extraProjects.length ? source?.label || datasetKey || label : label, repo: source?.repo, repoLicense: source?.repoLicense };
    return Object.freeze({
      dataset, datasetKey, projectLabel: label, buildId, stem,
      rows: Object.freeze(rows), wholeBuild, generated: Object.freeze(generated), csv: captureBomCsv(),
      noticeText: packageNoticeText(activeProject, rows.map(r => r.url), extraProjects, label),
      publicLink: publicBuildLink(), stepFileName, stepContext: wholeBuild ? captureStepAssemblyContext({ fileName: stepFileName }) : null,
      zipFileName: stem + '-files.zip', sheet: captureSheetSnapshot($, captureBuildThumb, names, buildId),
    });
  }

  async function downloadPackage(): Promise<void> {
    if (ST._dlBusy) return;
    const snapshot = captureBuildSnapshot();
    if (!snapshot) return;
    const btn = $('dlPkg') as HTMLButtonElement | null;
    const donorFields = document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('#bomDonorControl :is(input,select)');
    const setBusy = (busy: boolean) => {
      ST._dlBusy = busy;
      if (btn) btn.disabled = busy;
      donorFields.forEach(f => {
        f.disabled = busy;
      });
    };
    setBusy(true);
    setProg('Preparing the package…', DL_LIB);
    let JSZip: ZipConstructor;
    try {
      const mod = await import('../assets/vendor/jszip-3.10.1.mjs') as { default?: ZipConstructor } & Partial<ZipConstructor>;
      JSZip = mod.default || mod as ZipConstructor;
    }
    catch {
      setProg('The package could not be prepared. Check the connection and press Download package again.', null, false, true);
      setBusy(false);
      return;
    }
    try {
      const zip = new JSZip();
      const { rows, wholeBuild, generated } = snapshot;
      const fetchFrom = wholeBuild ? DL_STEP_TO : DL_LIB;
      let stepNote = '', stepMade = false;
      if (wholeBuild) {
        try {
          const made = await assembleBuildStep(p => setProg(p.text + '…', DL_LIB + (DL_STEP_TO - DL_LIB) * p.fraction), { fileName: snapshot.stepFileName, snapshot: snapshot.stepContext });
          zip.folder(STEP_FOLDER).file(made.fileName, made.step.slice().buffer);
          stepMade = true;
        } catch (error) {
          console.error('[package] the whole-build STEP could not be made', error);
          stepNote = 'The whole-build STEP could not be made, so it is not in the zip. ' + stepFailureReason(error);
        }
      }
      const failed: FailureLike[] = [], read = patientReader();
      let done = 0;
      const total = rows.length;
      const fetchOne = async (row: typeof rows[number]): Promise<void> => {
        try {
          zip.folder(row.folder).file(row.archiveName, await read(async ({ signal }) => answered(await fetch(rawFileUrl(row.url), { signal })).arrayBuffer()));
        }
        catch (e) {
          failed.push(Object.assign(fetchFailure('file', row.url, e), { name: row.name || packageFileLeaf(row.url), folder: row.folder }));
        }
        finally {
          done++;
          setProg('Fetching the files · ' + done + ' of ' + total + '…', fetchFrom + (DL_FETCH_TO - fetchFrom) * (done / total));
        }
      };
      for (let i = 0; i < rows.length; i += 3) await Promise.all(rows.slice(i, i + 3).map(fetchOne));
      const links = packageLinks(rows, failed);
      zip.file(PACKAGE_BOM_FOLDER + '/' + PACKAGE_BOM_NAME, bomCsv(snapshot.csv, url => links.href(url, '../')));
      zip.file(PACKAGE_NOTICE_NAME, snapshot.noticeText);
      generated.forEach(file => zip.folder(file.folder).file(file.name, file.text));
      const link = snapshot.publicLink;
      const [qrSvg, checklist] = await Promise.all([link ? genQrSvg(link).catch(() => '') : Promise.resolve(''), fetchText(runtimeResourceURL('assets/package/checklist.js'), read)]);
      if (checklist) zip.file('checklist.js', checklist);
      zip.file(PACKAGE_SHEET_NAME, await packagePageHtml(snapshot.sheet, read, link, qrSvg, checklist, links, stepNote));
      setProg('Packing the files…', DL_ZIP_CREEP, true);
      clickDownloadBlob(await zip.generateAsync({ type: 'blob' }), snapshot.zipFileName);
      const files = (total - failed.length) + (stepMade ? 1 : 0) + generated.length;
      setProg('Downloaded \u00b7 the build sheet' + (files ? ', the BOM and ' + plural(files, 'file') : ' and the BOM') + '.', 1, false, failed.length > 0 || !!stepNote);
      packageReport = { dataset: snapshot.dataset, build: snapshot.buildId, failures: failed, stepNote, stepMade };
      renderFilesFailures();
      buildPackageCard();
    } catch (e) {
      setProg('The download did not finish (' + errorMessage(e) + '). Press Download package to try again.', null, false, true);
    }
    finally { setBusy(false); }
  }

  return { currentPackageReport, buildFilesSection, downloadPackage, setProg }
}

export function createDeliverablesScreen(R: ReaderContext) {
  const { options, $, enterSurface, escapeKey, exitToBuilder, setDocTitle,
    onDeliverablesEscape, packageWithheld, deliverables,
    setCrumbs, gotoProjects } = R;

  const { currentPackageReport, buildFilesSection, downloadPackage, setProg } = createPackageDownload(R)
  const { buildBomTable, refreshCatalogue } = createBomTable(R, currentPackageReport)
  let delivPending: { dataset: typeof PROJECT_STATE.DS; key: string; promise: Promise<unknown> } | null = null;
  const delivSourceKey = () => JSON.stringify(PROJECT_STATE.DS?.derivedPaths || {});
  async function loadDeliverables(opts: LoadDeliverablesOptions = {}): Promise<unknown> {
    const dataset = PROJECT_STATE.DS, key = delivSourceKey();
    while (delivPending && delivPending.dataset === dataset && delivPending.key === key) {
      await delivPending.promise;
      if (PROJECT_STATE.DS !== dataset || delivSourceKey() !== key) return null;
      if (!opts.force && BUILDER_DOCS_STATE._deliv) return BUILDER_DOCS_STATE._deliv;
    }
    if (BUILDER_DOCS_STATE._deliv && !opts.force) return BUILDER_DOCS_STATE._deliv;
    const request = { dataset, key, promise: Promise.resolve<unknown>(null) };
    delivPending = request;
    const owns = () => delivPending === request && PROJECT_STATE.DS === dataset && delivSourceKey() === key;
    request.promise = (async () => {
      const bom = await loadBom(dataset?.derivedPaths?.bom, !!opts.force, owns);
      if (!owns()) return null;
      const failures = delivFailures();
      setBuilderDocs('_deliv', { bom, sourceFailed: Object.keys(failures).length > 0, failures });
      return BUILDER_DOCS_STATE._deliv;
    })();
    try { return await request.promise; } finally { if (delivPending === request) delivPending = null; }
  }

  function forgetFailedLoad(): void { if (BUILDER_DOCS_STATE._deliv?.sourceFailed) setBuilderDocs('_deliv', null); }

  function showLoaded(): void {
    buildBomTable();
    buildFilesSection();
    if (!SURFACES_STATE.delivOn) return;
    R.setJourney(projectSurfacePhase('builder.download'));
  }
  function bindResilienceActions(): void {
    const root = document.body as HTMLBodyElement & { _builderResilienceBound?: boolean };
    if (!root || root._builderResilienceBound) return;
    root._builderResilienceBound = true;
    root.addEventListener('click', e => {
      if (!(e.target instanceof Element && e.target.closest('[data-deliv-retry]'))) return;
      e.preventDefault();
      $('bomTable')?.replaceChildren(textBlockEl('delivnote', 'Retrying the BOM…'));
      void loadDeliverables({ force: true }).then(() => {
        showLoaded();
        if (SURFACES_STATE.builderOn) R.buildBuildTiles();
      });
    });
  }

  function enterDeliverables(): void {
    if (!deliverables()) {
      R.openProject();
      return;
    }
    bindResilienceActions();
    supersedeRoute();
    R.exitBuilder();
    setSurfaces('guideOn', false);
    setSurfaces('delivOn', true);
    enterSurface('deliverables', escapeKey(() => onDeliverablesEscape(R.api)));
    refreshCatalogue()
    const activePhase = projectSurfacePhase('builder.download');
    R.setJourney(activePhase);
    R.renderBuildChoiceStrip('delivChoiceStrip');
    setPageIntro('delivHd', PARTS_PAGE, packageWithheld() ? copyText('builder.page.download-bom', 'intro') : 'Everything your configuration needs, generated from the resolved build.');
    if (options.showDeliverablesCrumbs ? options.showDeliverablesCrumbs() : true) {
      setCrumbs('delivHd', [
        { label: 'All projects', onClick: gotoProjects, to: 'projects' },
        R.projectCrumb(),
        { label: PARTS_PAGE }
      ]);
    }
    forgetFailedLoad();
    if (!BUILDER_DOCS_STATE._deliv) {
      $('bomTable')?.replaceChildren(textBlockEl('delivnote', 'Loading the bill of materials…'));
      $('pkgList')?.replaceChildren();
      const pc = $('pkgCount'), dl = $('dlPkg') as HTMLButtonElement | null;
      if (pc) pc.textContent = '';
      if (dl) {
        dl.disabled = true;
        setProg('The package opens once the bill of materials has loaded.', null, false, false, true);
      }
    }
    setDocTitle();
    void loadDeliverables().then(() => {
      if (SURFACES_STATE.delivOn) showLoaded();
    });
  }

  function exitDeliverables(): void { exitToBuilder('delivOn', 'deliverables', closeBomPreview); }
  const pub = { loadDeliverables, buildBomTable, buildFilesSection, downloadPackage, enterDeliverables, exitDeliverables };
  Object.assign(R, pub, { bomCounts, bindResilienceActions, forgetFailedLoad });
  return pub;
}
