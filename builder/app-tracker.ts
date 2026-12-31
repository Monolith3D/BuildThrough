import { guideQuantities, sizedQuantity } from '../core/sizing.js';
import { onFlagArrival } from '../core/flags.js';
import { PLAYER_STATE } from '../core/state-player.js';
import { CURSOR_STATE } from '../core/state-cursor.js';
import { CONFIGURATION_STATE } from '../core/state-configuration.js';
import { SURFACES_STATE } from '../core/state-surfaces.js';
import { BUILDER_DOCS_STATE } from '../core/state-builder-docs.js';
import { displayedStep, GUIDE_STATE, pages } from '../core/state-guide.js';
import { MODEL_STATE } from '../core/state-model.js';
import { at } from '../core/checked.js';
import { BuildPage, type BuildCart } from '../core/guide.js';
import { unitsOf } from '../core/page-player.js';
import { COPY_PREFIX, copiedParts, copiesStandFor, isCopy } from '../core/copies.js';
import { manualNameForComp } from '../core/callout-name.js';
import { isTrackerCartKey, landingParts, stageTrackerState, trackerAppearingUnits, trackerCartId, trackerCartKey, trackerFittedOwners, trackerFold, trackerIntroductions, trackerParts, trackerRowsSame, trackerTintAfter, type TrackerAssembly, type TrackerRow, type TrackerTint } from '../core/stage-tracker.js';
import { bomCategoryFor, bomCategoryOrder, bomDonorId, bomIdentity, bomItemForOccurrence, bomUnitSources, linkedBomIdentities, REUSED_CATEGORY } from '../core/bom.js';
import { categoryDisplayName } from '../core/part-names.js';
import { $, readerSurfaces } from './app.js';
import { openPartDialog } from './bom-preview.js';
import { revealTrackerRows, stageEndReducedMotion as trackerReducedMotion } from './app-island.js';

const TRACKER_GLIDE_MS = 180;
const TRACKER_ARRIVED_MS = 1600;
const TRACKER_LINK_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M6.6 9.4a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-.9.9M9.4 6.6a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l.9-.9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
const trackerLinkEl = (): HTMLElement => Object.assign(document.createElement('span'), { className: 'pvtrack-link', innerHTML: TRACKER_LINK_SVG });

interface TrackerBomUnit { quantity: number; unit: string; item: string; detail: string; name: string; sizedName: string; category: string }
interface TrackerIntroducedRow { name: string; count: number; keys: string[]; assembly: boolean }
interface TrackerContentRow { name: string; count: number; units: string[] }
interface TrackerCache {
  quantities: ReturnType<typeof guideQuantities>;
  open: unknown;
  deliv: unknown;
  donor: string;
  introduced: Map<number, string[]>;
  assembled: Map<string, ReadonlySet<string>>;
  cartParts: Map<string, Set<string>>;
  byKey: Map<string, TrackerBomUnit | null>;
  byUnit: Map<string, TrackerBomUnit>;
  sources?: ReturnType<typeof bomUnitSources>;
  linked?: Set<string>;
}

let trackerCache: TrackerCache | null = null;
let trackerBomPending = false;
let trackerPartsListening = false;
let trackerRepaint = false;
let trackerStageShown: string | null = null;
let trackerStepShown = -1;
let trackerQuantitiesShown: ReturnType<typeof guideQuantities>;
let trackerRowsShown: TrackerRow[] = [];
let trackerContentsShown: ReadonlyMap<string, Iterable<string>> = new Map();
let trackerArrived: TrackerTint | null = null;
const trackerOpen = new Set<string>();
const trackerDecorated = new Map<HTMLElement, string[]>();
const trackerBomListeners: (() => void)[] = [];

const trackerLive = (key: string): boolean => sizedQuantity(key) > 0 && !MODEL_STATE.registry.get(key)?.narrationOnly;

function known(): TrackerCache {
  const { OPEN: open } = GUIDE_STATE, { _deliv: deliv } = BUILDER_DOCS_STATE, donor = bomDonorId(), quantities = guideQuantities();
  if (trackerCache?.open !== open || trackerCache.deliv !== deliv || trackerCache.donor !== donor || trackerCache.quantities !== quantities) {
    trackerCache = { quantities, open, deliv, donor, introduced: trackerIntroductions(readerSurfaces.buildMembers().map(index => at(pages(), index)), trackerLive), assembled: new Map(), cartParts: new Map(), byKey: new Map(), byUnit: new Map() };
  }
  return trackerCache;
}
const introducedOn = (page: BuildPage): string[] => known().introduced.get(page.index) ?? [];
const trackerCarried = (keys: readonly string[]): string[] => keys.filter(key => !isCopy(key) && !GUIDE_STATE.OPEN?.drawsItself(key));

function trackerBomUnit(key: string): TrackerBomUnit | null {
  const cache = known();
  let out = cache.byKey.get(key);
  if (out !== undefined) return out;
  const quantity = sizedQuantity(key);
  if (!quantity) return null;
  const hit = bomItemForOccurrence(String(MODEL_STATE.registry.get(key)?.occId || '')), unit = hit ? 'bom|' + hit.unit : '', config = CONFIGURATION_STATE.treeCfg;
  out = cache.byUnit.get(unit) ?? null;
  if (hit && !out) {
    cache.sources ??= bomUnitSources(config, readerSurfaces.buildMembers().map(index => at(pages(), index)).flatMap(page => [...introducedOn(page), ...landingParts(page)]).flatMap(part => MODEL_STATE.registry.get(part)?.occId || []));
    const cad = String(hit.row.name || ''), target = cache.sources.details.get(hit.unit);
    out = { quantity, unit, item: hit.item, detail: target === undefined ? hit.item : bomIdentity(target),
      name: manualNameForComp(cad) || cad, sizedName: target?.name || '',
      category: cache.sources.categories.get(hit.unit) || bomCategoryFor(target ?? hit.row, String(config?.material || '')) || '' };
    cache.byUnit.set(unit, out);
  }
  cache.byKey.set(key, out);
  return out;
}
const trackerBomUnits = (keys: readonly string[]): TrackerBomUnit[] => [...new Set(trackerCarried(keys).flatMap(key => trackerBomUnit(key) ?? []))];
export const trackerIsAssembly = (keys: readonly string[]): boolean => new Set(trackerBomUnits(keys).map(({ item }) => item)).size > 1;

function cartsBefore({ guide, page }: BuildPage): BuildCart[] {
  const written = guide.guide.pages, before = written[written.indexOf(page) - 1];
  return before ? guide.carts(new BuildPage(guide, before, -1)) : [];
}
const trackerCartLabel = (id: string): string => GUIDE_STATE.GUIDE?.carts.find(cart => cart.id === id)?.name || id;
const trackerUnitName = (unit: string): string => isTrackerCartKey(unit) ? trackerCartLabel(trackerCartId(unit)) : known().byUnit.get(unit)?.name || '';

export function trackerIntroducedRows(index: number): TrackerIntroducedRow[] {
  const page = SURFACES_STATE.builderPreview ? pages()[index] : undefined, introduced = page ? introducedOn(page) : [], rows: TrackerIntroducedRow[] = [], counted = new Set<TrackerBomUnit>();
  if (!page || !introduced.length) return [];
  if (!BUILDER_DOCS_STATE._deliv) {
    trackerEnsureBom();
    return [];
  }
  const add = (name: string, assembly: boolean, keys: readonly string[], count: number): void => {
    let row = rows.find(entry => entry.name === name && entry.assembly === assembly);
    if (!row) rows.push(row = { name, count: 0, keys: [], assembly });
    row.keys.push(...keys);
    row.count += count;
  };
  const before = cartsBefore(page).filter(cart => cart.unit).map(({ id, parts }) => ({ id, keys: parts.filter(trackerLive) }));
  const { units, rest } = trackerAppearingUnits(introduced, before);
  for (const { id, keys } of units) add(page.sets.find(set => set.cart && set.id === id)?.name || trackerCartLabel(id), true, keys, 1);
  for (const key of rest) {
    const unit = trackerBomUnit(key);
    if (!unit?.name) continue;
    add(unit.name, false, [key], counted.has(unit) ? 0 : unit.quantity);
    counted.add(unit);
  }
  return rows;
}

function trackerLandings(page: BuildPage): string[][] {
  const keys = landingParts(page), units = unitsOf(page, keys);
  return (units.length ? units.sort((a, b) => a.win[1] - b.win[1] || a.win[0] - b.win[0]).map(unit => unit.keys) : [[...keys]]).map(trackerCarried).filter(unit => unit.length > 0);
}

function trackerAssembled(): ReadonlySet<string> {
  const { assembled } = known(), stage = String(PLAYER_STATE.builderPlayGroup || '');
  let parts = assembled.get(stage);
  if (!parts) assembled.set(stage, parts = new Set(readerSurfaces.stageMembersBefore(stage).map(index => at(pages(), index)).flatMap(page =>
    [...introducedOn(page), ...trackerCarried(landingParts(page)), ...copiesStandFor(page), ...copiedParts(page)])));
  return parts;
}

function trackerCartOwners(page: BuildPage): Map<string, string> {
  const owners = new Map<string, string>(), { guide: { carts } } = page.guide;
  for (const { id, cart, parts } of page.sets) if (cart && !carts.some(own => own.unit && own.id === id)) for (const key of parts) if (!owners.has(key)) owners.set(key, id);
  return owners;
}

function trackerFoldKeys(page: BuildPage, keys: readonly string[], units?: ReadonlyMap<string, string>): string[] {
  const rows = trackerFold(keys.filter(sizedQuantity), trackerBomUnit, trackerCartOwners(page), trackerAssembled(), units), { cartParts } = known();
  for (const [row, parts] of rows) if (isTrackerCartKey(row)) cartParts.set(row, new Set([...cartParts.get(row) ?? [], ...parts]));
  return [...rows.keys()];
}

function trackerInSight(page: BuildPage): ReadonlySet<string> {
  const stands = new Map(page.guide.guide.copies.map(({ id, standsFor }) => [COPY_PREFIX + id, standsFor === undefined ? [] : page.guide.parts(standsFor)]));
  return new Set([...page.opens, ...page.shows].flatMap(key => stands.get(key) ?? [key]));
}

function trackerStepAssemblies(page: BuildPage): TrackerAssembly[] {
  const out = new Map<string, TrackerAssembly>(), owners = trackerCartOwners(page);
  for (const unit of trackerLandings(page)) {
    if (!trackerIsAssembly(unit)) continue;
    const [cart, ...others] = new Set(unit.filter(trackerBomUnit).map(key => owners.get(key)));
    if (cart && !others.length && !out.has(cart)) out.set(cart, { key: trackerCartKey(cart), members: trackerFoldKeys(page, unit) });
  }
  return [...out.values()];
}

function trackerContentRows(units: Iterable<string>): TrackerContentRow[] {
  const { byUnit } = known(), parts = [...units].flatMap(unit => byUnit.get(unit) ?? []);
  const variants = new Map<string, Set<string>>(), rows = new Map<string, Set<string>>();
  for (const { item, sizedName } of parts) if (sizedName) variants.set(item, (variants.get(item) ?? new Set<string>()).add(sizedName));
  for (const { item, unit, name, sizedName } of parts) {
    const label = sizedName && (variants.get(item)?.size ?? 0) > 1 ? sizedName : name;
    if (label) rows.set(label, (rows.get(label) ?? new Set<string>()).add(unit));
  }
  return [...rows].map(([name, own]) => ({ name, count: [...own].reduce((sum, unit) => sum + (byUnit.get(unit)?.quantity ?? 1), 0), units: [...own] }));
}
function trackerRowContents(row: TrackerRow): TrackerContentRow[] {
  const visited = new Set<string>();
  const walk = (token: string): void => {
    if (visited.has(token)) return;
    visited.add(token);
    for (const inner of trackerContentsShown.get(token) ?? []) walk(inner);
  };
  row.keys.forEach(walk);
  return trackerContentRows([...visited].filter(token => !isTrackerCartKey(token)));
}
onFlagArrival(spot => {
  if (!spot.startsWith('part:') || !SURFACES_STATE.builderPreview || document.querySelector('.partdlg') || !BUILDER_DOCS_STATE._deliv) return;
  const [step = '', item = '', category = '', name = ''] = JSON.parse(spot.slice(5)) as string[];
  openPartDialog({ step, item, category, name });
});
export const trackerKeysContents = (keys: readonly string[]): TrackerContentRow[] => trackerContentRows(trackerBomUnits(keys).map(({ unit }) => unit));

function trackerListenForParts(): void {
  if (trackerPartsListening) return;
  trackerPartsListening = true;
  const rowAt = (t: EventTarget | null) => {
    const el = t instanceof Element ? t.closest<HTMLElement>('.pvtrack-opens') : null;
    return el && !el.classList.contains('pvtrack-cart') && el.closest('#pvIsland') ? el : null;
  };
  const openRow = (el: HTMLElement, ev: Event) => {
    ev.preventDefault();
    ev.stopPropagation();
    const name = el.querySelector<HTMLElement>(':scope > .pvtrack-nm');
    if (name && document.activeElement !== name) name.focus({ preventScroll: true });
    openPartDialog({ item: el.dataset.partItem || '', category: el.dataset.partCategory || '', name: el.dataset.partName || '', step: pages()[displayedStep(CURSOR_STATE.cur)]?.id ?? '' });
  };
  document.addEventListener('click', ev => {
    const el = rowAt(ev.target);
    if (el) openRow(el, ev);
  }, true);
  document.addEventListener('keydown', ev => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const t = ev.target instanceof Element ? ev.target : null;
    const el = t?.matches('.pvtrack-nm[role="button"]') ? rowAt(t) : null;
    if (el && t?.parentElement === el) openRow(el, ev);
  }, true);
}

function buildTrackerListRow(className: string, countText: string, nameText: string, keys: readonly string[]): HTMLLIElement {
  const li = Object.assign(document.createElement('li'), { className });
  const count = document.createElement('span');
  count.className = 'pvtrack-n';
  count.textContent = countText;
  const name = Object.assign(document.createElement('span'), { className: 'pvtrack-nm' });
  name.append(document.createTextNode(nameText));
  li.append(count, name);
  trackerRowMark(li, keys);
  trackerRowOrigin(li, keys);
  return li;
}

function trackerContentsSync(el: HTMLElement, contents: () => TrackerContentRow[]): void {
  const open = trackerOpen.has(el.dataset.openId || '');
  el.classList.toggle('open', open);
  el.querySelector('.pvtrack-nm')?.setAttribute('aria-expanded', open ? 'true' : 'false');
  el.querySelector(':scope > .pvtrack-sub')?.remove();
  if (!open) return;
  const list = Object.assign(document.createElement('ul'), { className: 'pvtrack-sub' });
  list.setAttribute('role', 'list');
  contents().forEach(row => list.appendChild(buildTrackerListRow('pvtrack-subrow', trackerParts(row.name, row.count).count, row.name, row.units)));
  el.appendChild(list);
}

function trackerAttachContents(el: HTMLElement, contents: () => TrackerContentRow[], id: string): void {
  el.classList.add('pvtrack-cart');
  el.dataset.openId = id;
  const name = el.querySelector('.pvtrack-nm');
  if (name instanceof HTMLElement) {
    name.setAttribute('role', 'button');
    name.tabIndex = 0;
    name.setAttribute('aria-expanded', trackerOpen.has(id) ? 'true' : 'false');
    if (!name.querySelector('.pvtrack-chev')) {
      const chev = Object.assign(document.createElement('span'), { className: 'pvtrack-chev' });
      chev.setAttribute('aria-hidden', 'true');
      name.appendChild(chev);
    }
  }
  trackerContentsSync(el, contents);
  const toggle = (event: Event): void => {
    event.preventDefault();
    if (trackerOpen.has(id)) trackerOpen.delete(id);
    else trackerOpen.add(id);
    trackerContentsSync(el, contents);
  };
  el.onclick = toggle;
  if (name instanceof HTMLElement) name.onkeydown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') toggle(event);
  };
}

export function trackerEnsureBom(): void {
  if (BUILDER_DOCS_STATE._deliv || trackerBomPending) return;
  trackerBomPending = true;
  readerSurfaces.loadDeliverables().then(() => {
    trackerBomPending = false;
    trackerBomArrived();
  }).catch((error: unknown) => {
    trackerBomPending = false;
    console.warn('[tracker] the parts list did not arrive', error);
  });
}

function trackerBomArrived(): void {
  trackerCache = null;
  trackerRepaint = true;
  syncStageTracker();
  trackerDecorated.forEach((keys, el) => {
    if (el.isConnected) trackerRowDecorate(el, keys);
    else trackerDecorated.delete(el);
  });
  trackerBomListeners.forEach(listener => { listener(); });
}
export const onTrackerBomArrived = (listener: () => void): void => { trackerBomListeners.push(listener); };

function trackerRowMark(el: HTMLElement, keys: readonly string[]): void {
  const name = el.querySelector<HTMLElement>(':scope > .pvtrack-nm');
  if (!name) return;
  if (!BUILDER_DOCS_STATE._deliv && SURFACES_STATE.builderPreview) trackerEnsureBom();
  const cache = known(), linked = cache.linked ??= linkedBomIdentities(), units = keys.map(key => cache.byUnit.get(key));
  const part = units.every(unit => unit?.detail && unit.detail === units[0]?.detail) ? units[0] : undefined;
  const has = name.querySelector('.pvtrack-link'), want = part && linked.has(part.detail);
  if (want && !has) name.appendChild(trackerLinkEl());
  else if (!want) has?.remove();
  const isCart = el.classList.contains('pvtrack-cart');
  if (!part) {
    if (el.dataset.partItem === undefined) return;
    delete el.dataset.partItem;
    delete el.dataset.partCategory;
    delete el.dataset.partName;
    el.classList.remove('pvtrack-opens');
    if (!isCart) ['role', 'tabindex', 'aria-haspopup', 'title'].forEach(a => name.removeAttribute(a));
    return;
  }
  trackerListenForParts();
  el.dataset.partItem = part.detail;
  el.dataset.partCategory = part.category;
  el.dataset.partName = part.detail === part.item && !part.sizedName ? part.name : '';
  el.classList.add('pvtrack-opens');
  if (isCart) return;
  name.setAttribute('role', 'button');
  name.tabIndex = 0;
  name.setAttribute('aria-haspopup', 'dialog');
  name.title = 'Details and where to get it';
}

function trackerRowOrigin(el: HTMLElement, keys: readonly string[]): void {
  const name = el.querySelector('.pvtrack-nm');
  if (!name) return;
  const vocabulary = [...bomCategoryOrder(), REUSED_CATEGORY], counts = new Map<string, number>(), { byUnit } = known();
  for (const key of keys) {
    const part = byUnit.get(key), category = part?.category;
    if (category && vocabulary.includes(category)) counts.set(category, (counts.get(category) || 0) + part.quantity);
  }
  const want = counts.size < 2 ? (counts.size ? categoryDisplayName(at([...counts.keys()], 0)) : '') : [...counts].map(([c, n]) => n + ' ' + categoryDisplayName(c)).join(' + ');
  const has = name.querySelector('.pvtrack-cat');
  if (!want) {
    has?.remove();
    return;
  }
  const tag = has || Object.assign(document.createElement('span'), { className: 'pvtrack-cat' });
  if (!tag.closest('.pvtrack-tail')) {
    const nodes = [...name.childNodes];
    const idx = nodes.map(n => n.nodeType === Node.TEXT_NODE && /\S/.test(n.textContent || '')).lastIndexOf(true);
    const text = idx >= 0 ? nodes[idx] : null;
    const word = text ? /(\S+)\s*$/.exec(text.textContent || '') : null;
    if (!text || !word) name.appendChild(tag);
    else {
      const tail = Object.assign(document.createElement('span'), { className: 'pvtrack-tail' });
      text.textContent = (text.textContent || '').slice(0, word.index);
      tail.append(word[1] ?? '', ...nodes.slice(idx + 1), tag);
      name.appendChild(tail);
    }
  }
  if (tag.textContent !== want) tag.textContent = want;
}

export function trackerRowDecorate(el: HTMLElement, keys: readonly string[], contentsId = ''): void {
  if (contentsId) {
    trackerAttachContents(el, () => trackerKeysContents(keys), contentsId);
    return;
  }
  const units = trackerBomUnits(keys).map(({ unit }) => unit);
  trackerDecorated.set(el, [...keys]);
  trackerRowMark(el, units);
  trackerRowOrigin(el, el.dataset.partItem || !trackerIsAssembly(keys) ? units : []);
}

export const trackerForgetDecorated = (): void => { trackerDecorated.clear(); };
export const trackerListEl = (): HTMLElement | null => $('pvTrackList');

function trackerRowEl(row: TrackerRow): HTMLElement {
  const { count, name } = trackerParts(row.name, row.count), li = buildTrackerListRow('pvtrack-row', count, name, row.keys);
  li.dataset.part = row.name;
  if (row.keys.some(isTrackerCartKey)) trackerAttachContents(li, () => trackerRowContents(row), 'list:' + row.name);
  return li;
}

function paintTracker(rows: readonly TrackerRow[], glide = false): void {
  const list = trackerListEl();
  if (!list) return;
  const was = new Map<string, DOMRect>();
  if (glide) for (const el of list.children) if (el instanceof HTMLElement && el.dataset.part) was.set(el.dataset.part, el.getBoundingClientRect());
  list.replaceChildren(...rows.map(trackerRowEl));
  trackerRowsShown = [...rows];
  const moved: HTMLElement[] = [];
  const now = performance.now();
  const tint = trackerArrived;
  for (const el of list.children) {
    if (!(el instanceof HTMLElement)) continue;
    const name = el.dataset.part || '';
    if (tint && tint.names.includes(name)) {
      el.classList.add('pvtrack-landed');
      el.style.animationDelay = -(now - tint.at) + 'ms';
    }
    const from = was.get(name);
    if (!from) continue;
    const to = el.getBoundingClientRect();
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    if (!dx && !dy) continue;
    el.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
    moved.push(el);
  }
  if (!moved.length) return;
  list.getBoundingClientRect();
  for (const el of moved) {
    el.classList.add('pvtrack-glide');
    el.style.removeProperty('transform');
  }
  window.setTimeout(() => { for (const el of moved) el.classList.remove('pvtrack-glide'); }, TRACKER_GLIDE_MS);
}

const trackerClearLanded = (list: HTMLElement): void => {
  for (const el of list.querySelectorAll<HTMLElement>('.pvtrack-landed')) {
    el.classList.remove('pvtrack-landed');
    el.style.removeProperty('animation-delay');
  }
};

function installedOn(page: BuildPage): string[] {
  const parts = [...introducedOn(page), ...trackerLandings(page).flat()], { pages } = page.guide;
  if (!parts.length || !pages[page.index + 1]?.follows) return parts;
  const waiting = new Set<string>();
  for (let i = page.index + 1; pages[i]?.follows; i++) {
    for (const key of landingParts(at(pages, i))) waiting.add(key);
  }
  return parts.filter(key => !waiting.has(key));
}

export function trackerListed(page: BuildPage) {
  const done = pages().filter(other => other.stage === page.stage && other.index < page.index), units = trackerFittedOwners(cartsBefore(page)), inSight = trackerInSight(page);
  const stepKeys = new Map(done.map(other => [other.index, trackerFoldKeys(other, [...installedOn(other), ...copiesStandFor(other)].filter(key => inSight.has(key)), units)]));
  const { byUnit } = known();
  return { last: done.at(-1)?.index, ...stageTrackerState([...stepKeys.keys()], index => stepKeys.get(index) ?? [], trackerUnitName,
    index => trackerStepAssemblies(at(pages(), index)).filter(({ members }) => members.some(member => stepKeys.get(index)?.includes(member))),
    unit => byUnit.get(unit)?.quantity ?? 1) };
}

export function syncStageTracker(): void {
  const host = $('pvTracker'), list = trackerListEl();
  if (!host || !list) return;
  if (!SURFACES_STATE.builderPreview) {
    if (trackerStageShown === null && !trackerRowsShown.length) return;
    trackerStageShown = null;
    trackerStepShown = -1;
    trackerArrived = null;
    paintTracker([]);
    host.classList.remove('on');
    return;
  }
  const stage = String(PLAYER_STATE.builderPlayGroup || ''), step = CURSOR_STATE.cur, page = pages()[step], left = trackerStepShown;
  const sameStage = trackerStageShown === stage, sameStep = sameStage && left === step;
  if (!page || (sameStep && !trackerRepaint && trackerQuantitiesShown === guideQuantities())) return;
  trackerQuantitiesShown = guideQuantities();
  const { last, rows, before, deltas, contents } = trackerListed(page);
  trackerContentsShown = new Map<string, Iterable<string>>([...known().cartParts, ...contents]);
  if (!sameStage) trackerOpen.clear();
  trackerStageShown = stage;
  trackerStepShown = step;
  const unchanged = !trackerRepaint && trackerRowsSame(rows, trackerRowsShown);
  trackerRepaint = false;
  const arrived = !unchanged && sameStage && left === last && trackerRowsSame(before, trackerRowsShown) ? deltas.map(delta => delta.name) : [];
  const glide = arrived.length > 0 && PLAYER_STATE.animOn && !trackerReducedMotion();
  const tint = trackerTintAfter(trackerArrived, arrived, sameStep, performance.now(), TRACKER_ARRIVED_MS), dropped = !!trackerArrived && !tint;
  trackerArrived = tint;
  host.classList.toggle('on', rows.length > 0);
  if (unchanged) {
    if (dropped) trackerClearLanded(list);
    return;
  }
  paintTracker(rows, glide);
  if (arrived.length) revealTrackerRows(arrived, glide ? TRACKER_GLIDE_MS : 0);
}
