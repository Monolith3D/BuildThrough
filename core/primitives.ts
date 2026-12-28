import { at, must } from './checked.js';
import { NEUTRAL_THEME, THEME, type Theme } from './theme.js';
import { flagPage } from './flags.js';

type AttributeMap = Record<string, string | number | boolean | null | undefined>;

function themeLabel(theme: Theme): string {
  const { name, wordmark } = theme;
  if (wordmark && name.toLowerCase().startsWith(wordmark.toLowerCase())) {
    const rest = name.slice(wordmark.length);
    if (!rest || /^\s/.test(rest)) return rest.trim();
  }
  return name;
}

export function titleHTML(label?: string, cls = 't-title', theme: Theme = THEME) {
  const shown = label ?? themeLabel(theme);
  const baked = theme.lockups[shown];
  const phrase = [theme.wordmark, shown].filter(Boolean).join(' ');
  if (baked) return `<span class="${cls} lockup-baked"><span class="lockup" data-lockup="${baked}">${phrase}</span></span>`;
  return theme.wordmark
    ? `<span class="${cls}"><span class="lockup">${theme.wordmark}</span>${shown ? ' ' + shown : ''}</span>`
    : `<span class="${cls}"><span class="lockup">${shown}</span></span>`;
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escHTML = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => must(HTML_ESCAPES[c], 'HTML escape for ' + c));

export function builderPageTopHTML({ id, labelId = null, label = '', journey = false, actionsHTML = '', actionsClass = 'acts', title, titleClass = 'ttl t-title', extraClass = '', cornerHTML = '', theme = THEME }: { id: string; labelId?: string | null; label?: string; journey?: boolean; actionsHTML?: string; actionsClass?: string; title?: string; titleClass?: string; extraClass?: string; cornerHTML?: string; theme?: Theme }) {
  return `<div id="${id}" class="bartop builder-page-top${extraClass ? ' ' + escHTML(extraClass) : ''}">`
    + titleHTML(title, titleClass, theme) + (labelId ? `<span id="${labelId}">${escHTML(label)}</span>` : '')
    + (journey ? '<span class="journey"></span>' : '') + (actionsHTML ? `<span class="${escHTML(actionsClass)}">${actionsHTML}</span>` : '') + cornerHTML + '</div>';
}

export function builderPageIntroHTML({ id, crumbs = false, kicker = '', lead = '' }: { id: string; crumbs?: boolean; kicker?: string; lead?: string }) {
  return `<div id="${id}" class="builder-page-intro">${crumbs ? '<nav class="crumbs" aria-label="Breadcrumb"></nav>' : ''}<div class="k">${escHTML(kicker)}</div><div class="lead">${escHTML(lead)}</div></div>`;
}

export function mountShellHTML(html: string) {
  if (typeof document === 'undefined' || !document.body) return null;
  document.body.insertAdjacentHTML('afterbegin', html);
  return document.body.firstElementChild;
}

export function stripLayout(content: readonly number[], width: number, rowPad = 28, wrapPad = 24): { cols: number; track: 'auto' | 'equal' } {
  const cells = content.length;
  if (!cells) return { cols: 1, track: 'equal' };
  if (content.reduce((sum, w) => sum + w + rowPad, 0) <= width) return { cols: cells, track: 'auto' };
  const fit = Math.max(1, Math.floor(width / Math.max(1, ...content.map(w => w + wrapPad))));
  return { cols: Math.ceil(cells / Math.ceil(cells / fit)), track: 'equal' };
}

const stripLaid = new WeakMap<HTMLElement, string>();
function layoutChoiceStrip(host: HTMLElement) {
  const cells = [...host.children] as HTMLElement[], width = host.clientWidth;
  if (!cells.length || !width) return;
  const key = width + '|' + cells.length + '|' + host.textContent;
  if (stripLaid.get(host) === key) return;
  stripLaid.set(host, key);
  const content = cells.map(cell => Math.ceil(Math.max(0, ...[...cell.children].map(child => (child as HTMLElement).scrollWidth))));
  const style = getComputedStyle(host);
  const pad = (name: string, fallback: number) => 2 * (parseFloat(style.getPropertyValue(name)) || fallback);
  const { cols, track } = stripLayout(content, width, pad('--strip-row-pad-x', 14), pad('--strip-wrap-pad-x', 12));
  const short = cells.length % cols;
  host.style.setProperty('--strip-cols', String(cols));
  host.style.setProperty('--strip-track', track === 'auto' ? 'auto' : 'minmax(0,1fr)');
  host.style.setProperty('--strip-last-span', String(short ? cols - short + 1 : 1));
  host.classList.toggle('wrapped', track !== 'auto');
}

export function renderBuildChoiceStripRows<T>(host: HTMLElement | null | undefined, rows: readonly T[] | null | undefined, cellHTML: (row: T, index: number, array: readonly T[]) => string) {
  if (!host) return host;
  host.innerHTML = (rows || []).map(cellHTML).join('');
  layoutChoiceStrip(host);
  const watched = host as HTMLElement & { _stripObserver?: ResizeObserver };
  if (!watched._stripObserver && typeof ResizeObserver === 'function') {
    watched._stripObserver = new ResizeObserver(() => layoutChoiceStrip(host));
    watched._stripObserver.observe(host);
  }
  return host;
}

export interface PartCollapse {
  scope(key: string, first?: string): void;
  open(label: string): boolean;
  set(label: string, open: boolean): void
}
export function partCollapse(): PartCollapse {
  let scope = '', shown = '';
  return {
    scope: (key, first = '') => {
      if (key !== scope) {
        scope = key;
        shown = first;
      }
    },
    open: label => shown === label,
    set: (label, open) => { if (open) shown = label; else if (shown === label) shown = ''; }
  };
}

function makeEl<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string, doc: Document = document): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function partSectionEl(host: HTMLElement, label: string, collapse: PartCollapse, fillStrip?: (strip: HTMLElement) => void): HTMLElement {
  const doc = host.ownerDocument, open = collapse.open(label);
  const head = doc.createElement('button');
  head.type = 'button';
  head.className = 'build-part-head';
  const body = makeEl('div', 'build-part-body', undefined, doc);
  body.id = 'build-part-' + String(host.querySelectorAll('.build-part-body').length + 1);
  body.hidden = !open;
  head.setAttribute('aria-expanded', String(open));
  head.setAttribute('aria-controls', body.id);
  head.appendChild(makeEl('span', 'build-part-name', label, doc));
  head.addEventListener('click', () => {
    const opening = body.hidden, scroller = host.closest<HTMLElement>('.builder-page'), before = head.getBoundingClientRect().top;
    if (opening) for (const other of host.querySelectorAll<HTMLElement>('.build-part-head[aria-expanded="true"]')) {
      other.setAttribute('aria-expanded', 'false');
      if (other.nextElementSibling instanceof HTMLElement) other.nextElementSibling.hidden = true;
    }
    body.hidden = !opening;
    head.setAttribute('aria-expanded', String(opening));
    collapse.set(label, opening);
    if (scroller) scroller.scrollTop += head.getBoundingClientRect().top - before;
  });
  host.append(head, body);
  if (fillStrip) {
    const strip = makeEl('div', 'build-choice-strip', undefined, doc);
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', label + ' options');
    body.appendChild(strip);
    fillStrip(strip);
  }
  return body;
}

export function setChromeQuestionSurface(host: HTMLElement | null | undefined, html: string, { flow = false }: { flow?: boolean } = {}) {
  if (host) host.innerHTML = flow ? '<div class="chrome-flow">' + html + '</div>' : html;
  return host;
}

const svgMark = (body: string, size?: number, stroke = '1.8') => `<svg viewBox="0 0 24 24"${size ? ` width="${size}" height="${size}"` : ''} fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
export const RESET_VIEW_MARK_HTML = svgMark('<path d="M4 9V5.6A1.6 1.6 0 0 1 5.6 4H9"/><path d="M15 4h3.4A1.6 1.6 0 0 1 20 5.6V9"/><path d="M20 15v3.4a1.6 1.6 0 0 1-1.6 1.6H15"/><path d="M9 20H5.6A1.6 1.6 0 0 1 4 18.4V15"/><circle cx="12" cy="12" r="2.1" fill="currentColor" stroke="none"/>');
export const SHARE_MARK_HTML = svgMark('<path d="M8.6 12.2 12.2 8.6"/><path d="M11.5 5.7 13.4 3.8a3.9 3.9 0 0 1 5.6 5.6l-1.9 1.9"/><path d="M9.3 15.1 7.4 17a3.9 3.9 0 0 1-5.6-5.6l1.9-1.9"/><g fill="currentColor" stroke="none"><rect x="13.6" y="13.6" width="2.6" height="2.6" rx=".5"/><rect x="17.8" y="13.6" width="2.6" height="2.6" rx=".5"/><rect x="13.6" y="17.8" width="2.6" height="2.6" rx=".5"/><rect x="17.8" y="17.8" width="2.6" height="2.6" rx=".5"/></g>');
const EXTERNAL_MARK_HTML = svgMark('<path d="M14.6 3.2h6.2v6.2"/><path d="M20.8 3.2 11 13"/><path d="M18 14.4v4.9a1.5 1.5 0 0 1-1.5 1.5h-11a1.5 1.5 0 0 1-1.5-1.5v-11A1.5 1.5 0 0 1 5.5 6.8h4.9"/>', 12, '2');
export const CLOSE_MARK_HTML = svgMark('<path d="M5.5 5.5 18.5 18.5"/><path d="M18.5 5.5 5.5 18.5"/>');
export const INFO_MARK_HTML = svgMark('<circle cx="12" cy="12" r="8.6"/><path d="M12 11v5.4"/><circle cx="12" cy="7.8" r="1.1" fill="currentColor" stroke="none"/>');
export const DOWNLOAD_MARK_HTML = svgMark('<path d="M12 3.6v10.8"/><path d="M7.6 10 12 14.4 16.4 10"/><path d="M4.2 16.4v2.4a1.6 1.6 0 0 0 1.6 1.6h12.4a1.6 1.6 0 0 0 1.6-1.6v-2.4"/>', 15, '2');
export const FOLDER_MARK_HTML = svgMark('<path d="M3.2 18.6V6.4a1.6 1.6 0 0 1 1.6-1.6h4.1l2.4 2.8h7.9a1.6 1.6 0 0 1 1.6 1.6v9.4a1.6 1.6 0 0 1-1.6 1.6H4.8a1.6 1.6 0 0 1-1.6-1.6Z"/>', 12, '2');

const entryMark = (body: string) => svgMark(body, 32, '1.5');
export const ENTRY_MARKS_HTML = {
  primer: entryMark('<path class="tone" d="M8.3 4.7H6.8a2 2 0 0 0-2 2v12.4a2 2 0 0 0 2 2h10.4a2 2 0 0 0 2-2V6.7a2 2 0 0 0-2-2h-1.5"/><rect x="8.3" y="2.9" width="7.4" height="3.6" rx="1.3"/><path d="m8.5 13.4 2.5 2.5 4.6-5.2"/>'),
  configure: entryMark('<path d="M3.2 7.2h7.2M16.4 7.2h4.4M3.2 16.8h4.4M13.6 16.8h7.2"/><circle class="tone" cx="13.4" cy="7.2" r="3"/><circle class="tone" cx="10.6" cy="16.8" r="3"/>'),
  parts: entryMark('<path class="tone" d="M9.6 20.8H6.2a2 2 0 0 1-2-2V5.2a2 2 0 0 1 2-2h6.6l4.6 4.6v1.4"/><path d="M12.8 3.2v4.6h4.6M7.8 11.6h3.4M7.8 15.2h1.6"/><path class="tone" d="m16.6 11.7 4.4 2.55v5.1l-4.4 2.55-4.4-2.55v-5.1Z"/><circle cx="16.6" cy="16.8" r="1.7"/>')
} as const;
export type EntryMark = keyof typeof ENTRY_MARKS_HTML;
export const externalLinkHTML = (href: string, label: string): string => `<a href="${escHTML(href)}" target="_blank" rel="noopener">${escHTML(label)}${EXTERNAL_MARK_HTML}</a>`;

const ENGINE_URL = 'https://github.com/Monolith3D/BuildThrough';
export const builderCreditHTML = (theme: Theme = THEME): string => theme.name === NEUTRAL_THEME.name || (typeof window !== 'undefined' && window.parent !== window) ? ''
  : `<div class="builder-credit"><a href="${ENGINE_URL}" target="_blank" rel="noopener">Powered by <span>BuildThrough</span></a></div>`;
const resolveHost = (hostOrId: string | Element) => typeof hostOrId === 'string' ? document.getElementById(hostOrId) : hostOrId;

export function setPageIntro(hostOrId: string | Element, kicker: string | null | undefined, lead: string | null | undefined) {
  const host = resolveHost(hostOrId);
  if (!host) return;
  const k = host.querySelector('.k'), l = host.querySelector('.lead');
  if (k && kicker != null) k.textContent = kicker;
  if (l && lead != null) l.textContent = lead;
  flagPage(host);
}

interface Crumb { label: string; onClick?: (() => void) | undefined; href?: string | undefined }
export function setCrumbs(hostOrId: string | Element, segs: Crumb[]) {
  const c = resolveHost(hostOrId)?.querySelector('.crumbs');
  if (!c) return;
  c.innerHTML = segs.map((s, idx) => (idx > 0 ? '<span class="csep">&gt;</span>' : '') + (s.onClick
    ? `<a class="clink" data-ci="${idx}" ${s.href ? `href="${escHTML(s.href)}"` : 'role="link" tabindex="0"'}>${escHTML(s.label)}</a>`
    : `<span class="ccur"${idx === segs.length - 1 ? ' aria-current="page"' : ''}>${escHTML(s.label)}</span>`)).join('');
  c.querySelectorAll<HTMLAnchorElement>('.clink').forEach(a => {
    a.onclick = e => {
      if (a.hasAttribute('href') && (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) return;
      e.preventDefault();
      at(segs, +String(a.dataset.ci)).onClick?.();
    };
    if (!a.hasAttribute('href')) a.onkeydown = e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        a.click();
      }
    };
  });
}

export const PHASES = ['Plan', 'Configure', 'Download', 'Prepare', 'Assemble', 'Verify'] as const;
export type PhaseName = (typeof PHASES)[number];
export const isPhaseName = (value: unknown): value is PhaseName => typeof value === 'string' && (PHASES as readonly string[]).includes(value);
export const PARTS_PAGE = 'Parts & files';
const PARTS_PHASE: PhaseName = 'Download', PARTS_STEP = 'Source';
export const phaseLabel = (phase: string): string => phase === PARTS_PHASE ? PARTS_PAGE : phase;
export function journeySteps(active: string, phases: readonly string[] = PHASES, passed?: readonly string[], partsStep = PARTS_STEP): Map<string, string> {
  const steps: readonly string[] = PHASES.filter(p => phases.includes(p));
  const at = steps.indexOf(active);
  return new Map(steps.map((lbl, i) => {
    const now = lbl === active, done = !now && lbl !== PARTS_PHASE && (passed ? passed.includes(lbl) : i < at), cls = done ? 'jstep done' : now ? 'jstep active' : 'jstep';
    return [lbl, `<span class="${cls}"${now ? ' aria-current="step"' : ''}><span class="jn">${done ? '&#10003;' : i + 1}</span><span class="jlbl">${escHTML(lbl === PARTS_PHASE ? partsStep : lbl)}</span></span>`];
  }));
}
export const journeyHTML = (...given: Parameters<typeof journeySteps>): string => [...journeySteps(...given).values()].join('<span class="jsep"></span>');
export function setJourney(...given: Parameters<typeof journeySteps>) {
  document.querySelectorAll<HTMLElement>('.journey').forEach(el => {
    el.innerHTML = journeyHTML(...given);
  });
}

interface TileOptions {
  cls?: string;
  coverCls?: string;
  coverStyle?: string;
  coverInner?: string;
  mark?: string;
  ix?: string | number;
  name?: string;
  chip?: string | number;
  meta?: string;
  facts?: string | null;
  pv?: string;
  data?: Record<string, string | number>
}
export function tileCaptionHTML(o: { ix?: string | number; name?: string; chip?: string | number }) {
  return `<div class="nm">` + (o.ix != null ? `<span class="ix">${o.ix}</span>` : '') + `<span class="gname">${o.name || ''}</span>` + (o.chip != null ? `<span class="chip">${o.chip}</span>` : '') + `</div>`;
}
export function tileEl(o: TileOptions) {
  const t = makeEl('div', 'btile' + (o.cls ? ' ' + o.cls : ''));
  if (o.data) for (const [k, v] of Object.entries(o.data)) t.dataset[k] = String(v);
  t.innerHTML = `<div class="cover${o.coverCls ? ' ' + o.coverCls : ''}"${o.coverStyle ? ` style="${o.coverStyle}"` : ''}>${o.coverInner || ''}</div>`
    + `<div class="body">${o.mark ? `<span class="entrymark">${o.mark}</span>` : ''}${tileCaptionHTML(o)}<div class="meta">${o.meta || ''}</div>${o.facts != null ? `<div class="facts">${o.facts}</div>` : ''}<div class="pv">${o.pv || ''}</div></div>`;
  return t;
}

export const textBlockEl = (className = '', text = '') => makeEl('div', className, text);
export function clearEl<T extends Element>(el: T | null | undefined) {
  if (el) el.replaceChildren();
  return el;
}
export function htmlFragmentEl(html = '') {
  const tpl = document.createElement('template');
  tpl.innerHTML = html || '';
  return tpl.content;
}

export function actionDetailsEl({ className = '', title = '', message = '', rows = [], actionLabel = '', actionAttrs = {}, onAction }: { className?: string; title?: string; message?: string; rows?: { label?: string; value?: unknown }[]; actionLabel?: string; actionAttrs?: AttributeMap; onAction?: () => void } = {}) {
  const details = makeEl('details', 'action-details' + (className ? ' ' + className : ''));
  details.open = true;
  const summary = document.createElement('summary');
  summary.appendChild(makeEl('b', '', title));
  if (message) summary.appendChild(makeEl('span', '', message));
  const body = makeEl('div', 'action-details-body');
  for (const row of rows || []) {
    const item = makeEl('div', 'action-details-row');
    item.append(makeEl('span', '', row?.label || ''), makeEl('code', '', row?.value != null ? String(row.value) : ''));
    body.appendChild(item);
  }
  if (actionLabel) {
    const actions = makeEl('div', 'action-details-actions');
    const btn = makeEl('button', 'b', actionLabel);
    btn.type = 'button';
    for (const [key, value] of Object.entries(actionAttrs || {})) if (value != null && value !== false) btn.setAttribute(key, value === true ? '' : String(value));
    if (onAction) btn.addEventListener('click', onAction);
    actions.appendChild(btn);
    body.appendChild(actions);
  }
  details.append(summary, body);
  return details;
}

export function clickDownloadBlob(blob: Blob, filename = 'download', revokeMs = 2000) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), revokeMs);
}

interface DrawerElement extends HTMLElement {
  _drawerTe?: ((event: TransitionEvent) => void) | null;
  _drawerTo?: ReturnType<typeof setTimeout> | null;
  _drawerOpenTarget?: boolean
}
function drawerCancel(el: DrawerElement) {
  if (el._drawerTe) {
    el.removeEventListener('transitionend', el._drawerTe);
    el._drawerTe = null;
  }
  if (el._drawerTo) {
    clearTimeout(el._drawerTo);
    el._drawerTo = null;
  }
}
const clearDrawerInline = (el: DrawerElement) => Object.assign(el.style, { height: '', marginBottom: '', opacity: '', overflow: '' });

export function setDrawerOpen(el: DrawerElement | null | undefined, open: boolean, opts: { collapsedClass?: string; noanimClass?: string; marginBottom?: string; duration?: number; animate?: boolean } = {}) {
  if (!el) return;
  open = !!open;
  el.inert = !open;
  if (el._drawerTo && el._drawerOpenTarget === open) return;
  el._drawerOpenTarget = open;
  const collapsedClass = opts.collapsedClass || 'collapsed';
  const noanimClass = opts.noanimClass || 'noanim';
  const marginBottom = opts.marginBottom || '0px';
  const duration = opts.duration || 360;
  drawerCancel(el);
  if (!opts.animate) {
    el.classList.add(noanimClass);
    el.classList.toggle(collapsedClass, !open);
    clearDrawerInline(el);
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove(noanimClass)));
    return;
  }
  el.classList.add(noanimClass);
  el.classList.remove(collapsedClass);
  el.style.overflow = 'hidden';
  let h = el.scrollHeight;
  if (open) {
    el.style.height = 'auto';
    const box = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
    const edges = box && box.boxSizing !== 'border-box' ? parseFloat(box.paddingTop) + parseFloat(box.paddingBottom) + parseFloat(box.borderTopWidth) + parseFloat(box.borderBottomWidth) : 0;
    const measured = box ? el.getBoundingClientRect().height - (Number.isFinite(edges) ? edges : 0) : NaN;
    h = Number.isFinite(measured) && measured > 0 ? measured : el.scrollHeight;
  }
  const setFrame = (expanded: boolean) => {
    el.style.height = expanded ? h + 'px' : '0px';
    el.style.marginBottom = expanded ? marginBottom : '0px';
    el.style.opacity = expanded ? '1' : '0';
  };
  setFrame(!open);
  el.getBoundingClientRect();
  requestAnimationFrame(() => {
    el.classList.remove(noanimClass);
    setFrame(open);
  });
  const fin = () => {
    drawerCancel(el);
    if (!open) el.classList.add(collapsedClass);
    clearDrawerInline(el);
  };
  el._drawerTe = e => { if (e.target === el && e.propertyName === 'height') fin(); };
  el.addEventListener('transitionend', el._drawerTe);
  el._drawerTo = setTimeout(fin, duration);
}

export function wireActionTile(el: HTMLElement, onActivate: () => void, locked = false): HTMLElement {
  if (locked) {
    el.classList.add('locked');
    el.setAttribute('aria-disabled', 'true');
    return el;
  }
  el.setAttribute('role', 'button');
  el.tabIndex = 0;
  el.onclick = onActivate;
  el.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
      e.preventDefault();
      onActivate();
    }
  });
  return el;
}
