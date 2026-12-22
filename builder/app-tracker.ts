import { PLAYER_STATE } from '../core/state-player.js';
import { CURSOR_STATE } from '../core/state-cursor.js';
import { CONFIGURATION_STATE } from '../core/state-configuration.js';
import { SURFACES_STATE } from '../core/state-surfaces.js';
import { BUILDER_DOCS_STATE } from '../core/state-builder-docs.js';
import { SEQUENCE_STATE } from '../core/state-sequence.js';
import { MODEL_STATE } from '../core/state-model.js';
import { at } from '../core/checked.js';
import { consumerStepTiming } from '../core/consumer-player.js';
import { playbackSubstepUnits } from '../core/playback-units.js';
import { manualNameForComp } from '../core/callout-name.js';
import { isTrackerCartKey, stageTrackerState, trackerAssembledBefore, trackerInSightKeys, trackerAppearingUnits, trackerIntroductions, trackerRowsSame as trackerRowsEqual, trackerOutermostOwners, trackerCartId, trackerCartKey, trackerParts, trackerRowParts, trackerSplitKeys, trackerTintAfter, trackerUnitOrder, type TrackerAssembly, type TrackerLanding, type TrackerTint, type TrackerRow, type TrackerRowParts, type TrackerUnitBefore } from '../core/stage-tracker.js';
import { bomCategoryFor, bomCategoryOrder, bomItemForOccurrence, bomUnitCategories, linkedBomIdentities } from '../core/bom.js';
import { categoryDisplayName } from '../core/part-names.js';
import { inBuild, stepInvolved, stepMotionInvolved } from '../core/sequence.js';
import { stepHasResolvedFaceHighlights } from '../core/scoped-operations.js';
import { groupMemberIndex, isNarrationDuplicateTarget, makeVisibilityExpander, narrationDuplicatePattern, segmentSetMembers, smartObjectTargets, timelineBoundary, timelineMovingTargets, timelineRecord } from '../core/stage-timeline.js';
import { narrationStepStandsFor } from '../core/narration-duplicates.js';
import { cartAtomsAt, cartIndex, cartParentAt, foldedUnitsAt, isStableSetEntry } from '../core/carts.js';
import { $, readerSurfaces } from './app.js';
import { openPartDialog } from './bom-preview.js';
import { revealTrackerRows, stageEndReducedMotion as trackerReducedMotion } from './app-island.js';
import { previewStepIndexes, displayedStep, chainNext } from './app-stage-nav.js';

const TRACKER_GLIDE_MS = 180;
const TRACKER_ARRIVED_MS = 1600;
const TRACKER_NOTHING_ASSEMBLED: ReadonlySet<string> = new Set();
const TRACKER_LINK_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M6.6 9.4a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-.9.9M9.4 6.6a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l.9-.9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
const tryOr = <T>(fn: () => T, fallback: T): T => { try { return fn(); } catch (_) { return fallback; } };
const timelineRec = (index: number) => {
  const seq = SEQUENCE_STATE.SEQ;
  return seq ? tryOr(() => timelineRecord(seq, index), null) : null;
};
const trackerLinkEl = (): HTMLElement => Object.assign(document.createElement('span'), { className: 'pvtrack-link', innerHTML: TRACKER_LINK_SVG });

interface TrackerUnit { keys: string[]; win: [number, number] }
interface TrackerKeyCache {
  sequence: unknown;
  seqRev: number;
  variant: number;
  build: unknown;
  units: Map<number, TrackerUnit[]>;
  assembled: Map<string, Set<string>>;
  owners: Map<number, Map<string, string>>;
  setNames: Map<string, string>;
  introduced: Map<number, string[]> | null;
  assemblies: Map<number, TrackerAssembly[]>;
  cartParts: Map<string, Set<string>>;
  unitOwners: Map<number, Map<string, string>>
}
interface TrackerBomUnit {
  unit: string;
  item: string;
  name: string;
  category: string
}
interface TrackerBomCache {
  deliv: unknown;
  registry: unknown;
  build: string;
  byKey: Map<string, TrackerBomUnit | null>;
  byUnit: Map<string, TrackerBomUnit>
}
interface TrackerIntroducedRow {
  name: string;
  count: number;
  keys: string[];
  assembly?: boolean
}
interface TrackerContentRow { name: string; count: number; units: string[] }

let trackerKeyCache: TrackerKeyCache | null = null, trackerBomCache: TrackerBomCache | null = null;
let trackerOrderCache: { seq: unknown; variant: unknown; build: string; order: string[] } | null = null;
let trackerLinkCache: { deliv: unknown; build: unknown; cfg: unknown; linked: Set<string> } | null = null;
let trackerBomPending = false;
let trackerPartsListening = false;
let trackerRepaint = false;
let trackerStageShown: string | null = null;
let trackerStepShown = -1;
let trackerLandedShown = -1;
let trackerRowsShown: TrackerRow[] = [];
let trackerContentsShown = new Map<string, string[]>();
let trackerArrived: TrackerTint | null = null;
const trackerOpen = new Set<string>();
const trackerDecorated = new Map<HTMLElement, string[]>();
const trackerBomListeners: (() => void)[] = [];

function trackerCache(): TrackerKeyCache | null {
  const sequence = SEQUENCE_STATE.SEQ;
  if (!sequence || CURSOR_STATE.previewVariant == null) return null;
  const seqRev = SEQUENCE_STATE.seqRev || 0;
  const variant = CURSOR_STATE.previewVariant;
  const build = MODEL_STATE.BUILD;
  if (!trackerKeyCache || trackerKeyCache.sequence !== sequence || trackerKeyCache.seqRev !== seqRev || trackerKeyCache.variant !== variant || trackerKeyCache.build !== build) {
    trackerKeyCache = { sequence, seqRev, variant, build, units: new Map(), assembled: new Map(), owners: new Map(), setNames: new Map(), introduced: null, assemblies: new Map(), cartParts: new Map(), unitOwners: new Map() };
  }
  return trackerKeyCache;
}

function trackerStepRawKeys(index: number): string[] {
  const step = SEQUENCE_STATE.SEQ?.steps?.[index];
  if (!step || CURSOR_STATE.previewVariant == null) return [];
  const variant = CURSOR_STATE.previewVariant;
  try {
    const moving = stepMotionInvolved(step, variant);
    return step.inspection === true || moving.length || stepHasResolvedFaceHighlights(step, MODEL_STATE.BUILD) ? moving : stepInvolved(step, variant);
  } catch (_) { return []; }
}

function trackerCarried(keys: readonly string[]): string[] {
  const riders = smartObjectTargets(SEQUENCE_STATE.SEQ);
  return keys.filter(key => !riders.has(key) && !isNarrationDuplicateTarget(key));
}

function trackerLivePart(key: string): boolean {
  const entry = MODEL_STATE.registry.get(key);
  if (!entry || entry.narrationOnly || isNarrationDuplicateTarget(key)) return false;
  try { return inBuild(key); } catch (_) { return false; }
}

function trackerIntroducedIndex(cache: TrackerKeyCache): Map<number, string[]> {
  if (cache.introduced) return cache.introduced;
  const introduced = new Map<number, string[]>(), sequence = SEQUENCE_STATE.SEQ;
  cache.introduced = introduced;
  if (!sequence) return introduced;
  let steps: number[] = [];
  try { steps = readerSurfaces.buildMembers(); } catch (_) { steps = []; }
  const boundaries = steps.map(index => {
    let record: ReturnType<typeof timelineRecord> | null = null;
    try { record = timelineRecord(sequence, index); } catch (_) { record = null; }
    const step = sequence.steps[index];
    return { index, movers: trackerStepRawKeys(index), ...(step ? { step } : {}), ...(record ? { opening: record.bridgeStart } : {}), boundaries: record ? [record.bridgeFinish, record.finish] : [] };
  });
  trackerIntroductions(boundaries, trackerLivePart, smartObjectTargets(sequence)).forEach((keys, index) => introduced.set(index, keys));
  return introduced;
}

const trackerStepIntroduced = (index: number): string[] => {
  const c = trackerCache();
  return c ? trackerIntroducedIndex(c).get(index) || [] : [];
};
const trackerStepCartName = (index: number, cartId: string): string => {
  const entry = (timelineRec(index)?.segment.sets || []).find(set => isStableSetEntry(set) && String(set.id || '') === cartId);
  return entry?.name ? String(entry.name) : '';
};
const trackerCartLabel = (id: string): string => {
  const label = cartIndex(SEQUENCE_STATE.SEQ).get(id)?.label;
  return label ? String(label) : trackerCache()?.setNames.get(id) || id;
};

export function trackerIntroducedRows(index: number): TrackerIntroducedRow[] {
  const introduced = trackerStepIntroduced(index);
  if (!introduced.length) return [];
  if (!BUILDER_DOCS_STATE._deliv) {
    trackerEnsureBom();
    return [];
  }
  const rows: TrackerIntroducedRow[] = [];
  const units = new Set<string>();
  const whole = trackerAppearingUnits(introduced, trackerUnitsBefore(index));
  const rowFor = (name: string, assembly: boolean): TrackerIntroducedRow => {
    let row = rows.find(e => e.name === name && !!e.assembly === assembly);
    if (!row) {
      row = assembly ? { name, count: 0, keys: [], assembly: true } : { name, count: 0, keys: [] };
      rows.push(row);
    }
    return row;
  };
  whole.units.forEach(unit => {
    const row = rowFor(trackerStepCartName(index, unit.id) || trackerCartLabel(unit.id), true);
    row.keys.push(...unit.keys);
    row.count++;
  });
  whole.rest.forEach(key => {
    const hit = trackerBomUnit(key);
    const name = hit ? trackerUnitName(hit.unit) : '';
    if (!hit || !name) return;
    const row = rowFor(name, false);
    row.keys.push(key);
    if (!units.has(hit.unit)) {
      units.add(hit.unit);
      row.count++;
    }
  });
  return rows;
}

function trackerUnitsBefore(index: number): TrackerUnitBefore[] {
  const sequence = SEQUENCE_STATE.SEQ;
  const previous = sequence && index > 0 ? sequence.steps[index - 1] : null;
  if (!sequence || !previous) return [];
  const stepKey = String(previous.key || previous.id || '');
  const members = groupMemberIndex(sequence);
  return [...cartIndex(sequence).values()].filter(cart => cart.unit).map(cart => ({
    id: cart.id, keys: [...new Set(cartAtomsAt(sequence, cart.id, stepKey).flatMap(atom => members.get(atom) || [atom]))].filter(trackerLivePart),
  }));
}

function trackerStepUnits(index: number): TrackerUnit[] {
  const cache = trackerCache();
  if (!cache) return [];
  const cached = cache.units.get(index);
  if (cached) return cached;
  const keys = trackerStepRawKeys(index);
  let out: TrackerUnit[] = [];
  if (keys.length) {
    let units: TrackerUnit[] = [];
    try {
      units = playbackSubstepUnits(index, cache.variant, keys).map(unit => ({ keys: trackerCarried(unit.keys), win: [unit.win[0], unit.win[1]] as [number, number] }));
    } catch (_) {
      units = [];
    }
    if (!units.length) units = [{ keys: trackerCarried(keys), win: [0, tryOr(() => consumerStepTiming(index).span, 1)] }];
    out = trackerUnitOrder(units).filter(unit => unit.keys.length > 0);
  }
  cache.units.set(index, out);
  return out;
}

function trackerStepStandsFor(index: number): string[] {
  const sequence = SEQUENCE_STATE.SEQ, out: string[] = [];
  if (!sequence) return out;
  [...trackerStepRawKeys(index), ...tryOr(() => timelineMovingTargets(sequence, index), [])].forEach(key => {
    if (!isNarrationDuplicateTarget(key)) return;
    [...(MODEL_STATE.registry.get(key)?.narrationSourceKeys || []), ...(tryOr(() => narrationDuplicatePattern(sequence, key)?.pattern.standsFor, []) || [])]
      .forEach(real => { if (real && real !== key && !out.includes(real)) out.push(real); });
  });
  return out;
}

function trackerAssembled(): ReadonlySet<string> {
  const cache = trackerCache();
  if (!cache || !SURFACES_STATE.builderPreview) return TRACKER_NOTHING_ASSEMBLED;
  const stage = String(PLAYER_STATE.builderPlayGroup || '');
  let assembled = cache.assembled.get(stage);
  if (!assembled) {
    assembled = trackerAssembledBefore(tryOr(() => readerSurfaces.stageMembersBefore(stage), []), index => [...trackerStepIntroduced(index), ...trackerCarried(trackerStepRawKeys(index))], trackerStepStandsFor);
    cache.assembled.set(stage, assembled);
  }
  return assembled;
}

function trackerCartOwners(index: number): Map<string, string> {
  const cache = trackerCache(), known = cache?.owners.get(index);
  if (known) return known;
  const owners = new Map<string, string>();
  const sequence = SEQUENCE_STATE.SEQ;
  const segment = timelineRec(index)?.segment || null;
  if (segment && sequence) {
    const members = segmentSetMembers(segment, sequence), carts = cartIndex(sequence);
    (segment.sets || []).forEach(set => {
      const id = isStableSetEntry(set) ? String(set.id || '') : '';
      if (!id || carts.get(id)?.unit) return;
      if (cache && set.name && !cache.setNames.has(id)) cache.setNames.set(id, String(set.name));
      (members.get(id) || []).forEach(key => { if (!owners.has(key)) owners.set(key, id); });
    });
  }
  cache?.owners.set(index, owners);
  return owners;
}

function trackerFoldKeys(index: number, keys: readonly string[], units?: ReadonlyMap<string, string>): string[] {
  const assembled = trackerAssembled();
  const owners = trackerCartOwners(index);
  const cache = trackerCache();
  const items = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, key: string, val: string): void => {
    let s = map.get(key);
    if (!s) {
      s = new Set();
      map.set(key, s);
    }
    s.add(val);
  };
  keys.forEach(key => {
    const owner = owners.get(key);
    const hit = owner ? trackerBomUnit(key) : null;
    if (owner && hit) add(items, owner, hit.item);
  });
  const cartOf = (key: string): string | null => {
    const owner = assembled.has(key) ? owners.get(key) : undefined;
    return units?.get(key) ?? (owner && (items.get(owner)?.size ?? 0) > 1 ? owner : null);
  };
  const folded = new Set(keys.filter(key => !!cartOf(key)));
  if (cache) keys.forEach(key => {
    const owner = cartOf(key);
    const hit = owner ? trackerBomUnit(key) : null;
    if (owner && hit) add(cache.cartParts, trackerCartKey(owner), hit.unit);
  });
  return trackerSplitKeys(keys, folded, cartOf, key => {
    const hit = trackerBomUnit(key);
    return hit ? hit.unit : null;
  });
}

function trackerUnitOwners(index: number): ReadonlyMap<string, string> {
  const cache = trackerCache(), known = cache?.unitOwners.get(index);
  if (known) return known;
  const sequence = SEQUENCE_STATE.SEQ;
  const step = sequence?.steps[index];
  const stepKey = String(step?.key || '');
  const units = foldedUnitsAt(sequence, stepKey);
  let owners = new Map<string, string>();
  if (sequence && step && units.length) {
    const members = groupMemberIndex(sequence);
    owners = trackerOutermostOwners(units.map(cart => ({ id: cart.id, keys: cartAtomsAt(sequence, cart.id, stepKey).flatMap(atom => members.get(atom) || [atom]), parent: cartParentAt(sequence, cart.id, stepKey) })));
  }
  cache?.unitOwners.set(index, owners);
  return owners;
}

export const trackerIsAssembly = (keys: readonly string[]): boolean => {
  const items = new Set<string>();
  trackerCarried(keys).forEach(key => {
    const hit = trackerBomUnit(key);
    if (hit) items.add(hit.item);
  });
  return items.size > 1;
};

function trackerStepAssemblies(index: number): TrackerAssembly[] {
  const cache = trackerCache();
  if (!cache) return [];
  const known = cache.assemblies.get(index);
  if (known) return known;
  const out: TrackerAssembly[] = [], owners = trackerCartOwners(index);
  trackerStepUnits(index).forEach(unit => {
    if (!trackerIsAssembly(unit.keys)) return;
    const carts = new Set<string>();
    unit.keys.forEach(key => { if (trackerBomUnit(key)) carts.add(owners.get(key) || ''); });
    if (carts.size !== 1 || carts.has('')) return;
    const key = trackerCartKey(at([...carts], 0));
    if (!out.some(entry => entry.key === key)) out.push({ key, members: trackerFoldKeys(index, unit.keys) });
  });
  if (BUILDER_DOCS_STATE._deliv) cache.assemblies.set(index, out);
  return out;
}

function trackerContentRows(units: Iterable<string>): TrackerContentRow[] {
  const rows: TrackerContentRow[] = [];
  for (const unit of units) {
    const name = trackerUnitName(unit);
    if (!name) continue;
    let row = rows.find(entry => entry.name === name);
    if (!row) {
      row = { name, count: 0, units: [] };
      rows.push(row);
    }
    if (!row.units.includes(unit)) {
      row.units.push(unit);
      row.count++;
    }
  }
  return rows;
}
function trackerRowContents(row: TrackerRow): TrackerContentRow[] {
  const cache = trackerCache();
  const units: string[] = [];
  const visited = new Set<string>();
  const walk = (token: string): void => {
    if (visited.has(token)) return;
    visited.add(token);
    if (!isTrackerCartKey(token)) {
      if (!units.includes(token)) units.push(token);
      return;
    }
    (trackerContentsShown.get(token) || cache?.cartParts.get(token) || []).forEach(walk);
  };
  (row.keys || []).forEach(walk);
  return trackerContentRows(units);
}
export function trackerKeysContents(keys: readonly string[]): TrackerContentRow[] {
  const units: string[] = [];
  trackerCarried(keys).forEach(key => {
    const hit = trackerBomUnit(key);
    if (hit && !units.includes(hit.unit)) units.push(hit.unit);
  });
  return trackerContentRows(units);
}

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
    openPartDialog({ item: el.dataset.partItem || '', category: el.dataset.partCategory || '', name: el.dataset.partName || '' });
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

export function trackerAttachContents(el: HTMLElement, contents: () => TrackerContentRow[], id: string): void {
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

const trackerStepCopies = (index: number): string[] => narrationStepStandsFor(SEQUENCE_STATE.SEQ, index, trackerLivePart);
function trackerStepKeys(index: number, inSight: (key: string) => boolean = () => true, units?: ReadonlyMap<string, string>): string[] {
  return trackerFoldKeys(index, [...trackerStepIntroduced(index), ...trackerStepUnits(index).flatMap(unit => unit.keys), ...trackerStepCopies(index)].filter(inSight), units);
}
function trackerStagePrefix(): number[] {
  if (!SEQUENCE_STATE.SEQ || !SURFACES_STATE.builderPreview) return [];
  const shown = previewStepIndexes();
  const head = displayedStep(CURSOR_STATE.cur);
  const pos = shown.indexOf(head);
  if (pos < 0) return [];
  const out: number[] = [];
  shown.slice(0, pos).forEach(earlier => {
    let member: number | null = earlier;
    while (member != null) {
      out.push(member);
      member = chainNext(member);
    }
  });
  let member: number | null = head;
  while (member != null && member !== CURSOR_STATE.cur) {
    out.push(member);
    member = chainNext(member);
  }
  out.push(CURSOR_STATE.cur);
  return out;
}
function trackerLanding(): TrackerLanding { return { units: [], landed: 0 }; }

function trackerInSight(index: number): (key: string) => boolean {
  const sequence = SEQUENCE_STATE.SEQ;
  if (!sequence) return () => true;
  const expand = makeVisibilityExpander(sequence);
  const shown = trackerInSightKeys([...timelineBoundary(sequence, index, 'start').visible || [], ...timelineBoundary(sequence, index, 'finish').visible || []],
    target => expand(target), target => isNarrationDuplicateTarget(target) ? narrationDuplicatePattern(sequence, target)?.pattern.standsFor || [] : null);
  return key => shown.has(key);
}

function trackerBomIndex(): TrackerBomCache {
  const deliv = BUILDER_DOCS_STATE._deliv || null;
  const registry = MODEL_STATE.registry;
  const build = JSON.stringify(CONFIGURATION_STATE.treeCfg || {});
  if (!trackerBomCache || trackerBomCache.deliv !== deliv || trackerBomCache.registry !== registry || trackerBomCache.build !== build) trackerBomCache = { deliv, registry, build, byKey: new Map(), byUnit: new Map() };
  return trackerBomCache;
}

function trackerInstallOrder(): string[] {
  const build = JSON.stringify(CONFIGURATION_STATE.treeCfg || {});
  if (trackerOrderCache && trackerOrderCache.seq === SEQUENCE_STATE.SEQ && trackerOrderCache.variant === CURSOR_STATE.previewVariant && trackerOrderCache.build === build) return trackerOrderCache.order;
  const order: string[] = [], seen = new Set<string>();
  tryOr(() => readerSurfaces.buildMembers(), []).forEach(index => [...trackerStepIntroduced(index), ...trackerStepRawKeys(index)].forEach(key => {
    const occId = String(MODEL_STATE.registry.get(key)?.occId || '');
    if (occId && !seen.has(occId)) {
      seen.add(occId);
      order.push(occId);
    }
  }));
  return (trackerOrderCache = { seq: SEQUENCE_STATE.SEQ, variant: CURSOR_STATE.previewVariant, build, order }).order;
}

function trackerBomUnit(key: string): TrackerBomUnit | null {
  const cache = trackerBomIndex(), known = cache.byKey.get(key);
  if (known !== undefined) return known;
  let out: TrackerBomUnit | null = null;
  const occId = String(MODEL_STATE.registry.get(key)?.occId || '');
  const hit = occId ? tryOr(() => bomItemForOccurrence(occId), null) : null;
  if (hit) {
    const unit = 'bom|' + hit.unit;
    out = cache.byUnit.get(unit) || null;
    if (!out) {
      const cad = String(hit.row.name || '');
      const material = String(CONFIGURATION_STATE.treeCfg?.material || '');
      out = { unit, item: hit.item, name: manualNameForComp(cad) || cad, category: String(bomUnitCategories(CONFIGURATION_STATE.treeCfg, trackerInstallOrder()).get(hit.unit) || bomCategoryFor(hit.row, material) || '') };
      cache.byUnit.set(unit, out);
    }
  }
  cache.byKey.set(key, out);
  return out;
}

const trackerUnitName = (unit: string): string => isTrackerCartKey(unit) ? trackerCartLabel(trackerCartId(unit)) : trackerBomIndex().byUnit.get(unit)?.name || '';

export function trackerEnsureBom(): void {
  if (BUILDER_DOCS_STATE._deliv || trackerBomPending) return;
  trackerBomPending = true;
  try {
    Promise.resolve(readerSurfaces.loadDeliverables()).then(() => {
      trackerBomPending = false;
      trackerBomArrived();
    }).catch(() => {
      trackerBomPending = false;
    });
  } catch (_) {
    trackerBomPending = false;
  }
}

function trackerBomArrived(): void {
  trackerBomCache = null;
  trackerLinkCache = null;
  trackerLandedShown = -1;
  trackerRepaint = true;
  syncStageTracker();
  trackerDecorated.forEach((keys, el) => {
    if (el.isConnected) trackerRowDecorate(el, keys);
    else trackerDecorated.delete(el);
  });
  trackerBomListeners.forEach(l => {
    try {
      l();
    } catch (error) {
      console.warn('[tracker] a BOM listener failed', error);
    }
  });
}
export const onTrackerBomArrived = (listener: () => void): void => { trackerBomListeners.push(listener); };

function trackerRowLinked(keys: readonly string[]): boolean {
  const deliv = BUILDER_DOCS_STATE._deliv || null;
  const build = MODEL_STATE.BUILD;
  const cfg = CONFIGURATION_STATE.treeCfg;
  if (!deliv) {
    if (SURFACES_STATE.builderPreview) trackerEnsureBom();
    return false;
  }
  if (!trackerLinkCache || trackerLinkCache.deliv !== deliv || trackerLinkCache.build !== build || trackerLinkCache.cfg !== cfg) trackerLinkCache = { deliv, build, cfg, linked: tryOr(() => linkedBomIdentities(), new Set<string>()) };
  const linked = trackerLinkCache.linked;
  if (!linked.size) return false;
  const index = trackerBomIndex();
  return keys.some(unit => {
    const hit = index.byUnit.get(unit);
    return !!hit && linked.has(hit.item);
  });
}

function trackerRowMark(el: HTMLElement, keys: readonly string[]): void {
  const name = el.querySelector<HTMLElement>(':scope > .pvtrack-nm');
  if (!name) return;
  const has = name.querySelector('.pvtrack-link'), want = trackerRowLinked(keys);
  if (want && !has) name.appendChild(trackerLinkEl());
  else if (!want && has) has.remove();
  const isCart = el.classList.contains('pvtrack-cart'), index = trackerBomIndex();
  let part: TrackerBomUnit | null = null;
  if (keys.length && !keys.some(isTrackerCartKey)) {
    for (const key of keys) {
      const hit = index.byUnit.get(key);
      if (!hit || (part && hit.item !== part.item)) {
        part = null;
        break;
      }
      part ||= hit;
    }
  }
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
  el.dataset.partItem = part.item;
  el.dataset.partCategory = part.category;
  el.dataset.partName = part.name;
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
  const vocabulary = bomCategoryOrder();
  const counts = new Map<string, number>();
  const index = trackerBomIndex();
  if (vocabulary.length) for (const key of keys) {
    const c = index.byUnit.get(key)?.category || '';
    if (c && vocabulary.includes(c)) counts.set(c, (counts.get(c) || 0) + 1);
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

export function trackerRowDecorate(el: HTMLElement, keys: readonly string[]): void {
  const units: string[] = [], items = new Set<string>();
  trackerCarried(keys).forEach(key => {
    const hit = trackerBomUnit(key);
    if (!hit) return;
    items.add(hit.item);
    if (!units.includes(hit.unit)) units.push(hit.unit);
  });
  trackerDecorated.set(el, [...keys]);
  const part = items.size <= 1 ? units : [];
  trackerRowMark(el, part);
  trackerRowOrigin(el, part);
}

export const trackerForgetDecorated = (): void => { trackerDecorated.clear(); };
export const trackerListEl = (): HTMLElement | null => $('pvTrackList');

function trackerRowEl(row: TrackerRow, parts: TrackerRowParts = trackerRowParts(row)): HTMLElement {
  const keys = row.keys || [];
  const li = buildTrackerListRow('pvtrack-row', parts.count, parts.name, keys);
  li.dataset.part = row.name;
  if (keys.some(isTrackerCartKey)) trackerAttachContents(li, () => trackerRowContents(row), 'list:' + row.name);
  return li;
}

function paintTracker(rows: readonly TrackerRow[], glide = false): void {
  const list = trackerListEl();
  if (!list) return;
  const was = new Map<string, DOMRect>();
  if (glide) for (const el of list.children) if (el instanceof HTMLElement && el.dataset.part) was.set(el.dataset.part, el.getBoundingClientRect());
  list.replaceChildren(...rows.map(row => trackerRowEl(row)));
  trackerRowsShown = rows.map(row => ({ ...row, keys: [...(row.keys || [])] }));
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

export function syncStageTracker(): void {
  const host = $('pvTracker'), list = trackerListEl();
  if (!host || !list) return;
  if (!SURFACES_STATE.builderPreview) {
    if (trackerStageShown === null && !trackerRowsShown.length) return;
    trackerStageShown = null;
    trackerStepShown = -1;
    trackerLandedShown = -1;
    trackerArrived = null;
    paintTracker([]);
    host.classList.remove('on');
    return;
  }
  const stage = String(PLAYER_STATE.builderPlayGroup || '');
  const step = CURSOR_STATE.cur;
  const landing = trackerLanding();
  const sameStep = trackerStageShown === stage && trackerStepShown === step;
  if (sameStep && trackerLandedShown === landing.landed) return;
  const prefix = trackerStagePrefix();
  const inSight = trackerInSight(step);
  const units = trackerUnitOwners(step);
  const stepKeys = (index: number) => trackerStepKeys(index, inSight, units);
  const stepAssemblies = (index: number) => {
    const keys = stepKeys(index);
    return trackerStepAssemblies(index).filter(a => a.members.some(m => keys.includes(m)));
  };
  const state = stageTrackerState(prefix, stepKeys, trackerUnitName, landing, stepAssemblies);
  trackerContentsShown = state.contents;
  if (trackerStageShown !== stage) trackerOpen.clear();
  const left = trackerStepShown;
  const advanced = trackerStageShown === stage && !sameStep && prefix.length >= 2 && prefix[prefix.length - 2] === left;
  trackerStageShown = stage;
  trackerStepShown = step;
  trackerLandedShown = landing.landed;
  const unchanged = !trackerRepaint && trackerRowsEqual(state.rows, trackerRowsShown);
  trackerRepaint = false;
  const arrival = !unchanged && advanced ? stageTrackerState(prefix.slice(0, -1), stepKeys, trackerUnitName, { units: [stepKeys(left)], landed: 1 }, stepAssemblies) : null;
  const arrived = arrival && trackerRowsEqual(arrival.before, trackerRowsShown) && trackerRowsEqual(arrival.rows, state.rows) ? arrival.deltas.map(delta => delta.name) : [];
  const glide = arrived.length > 0 && PLAYER_STATE.animOn && !trackerReducedMotion();
  const tint = trackerTintAfter(trackerArrived, arrived, sameStep, performance.now(), TRACKER_ARRIVED_MS);
  const dropped = !!trackerArrived && !tint;
  trackerArrived = tint;
  host.classList.toggle('on', state.rows.length > 0);
  if (unchanged) {
    if (dropped) trackerClearLanded(list);
    return;
  }
  paintTracker(state.rows, glide);
  if (arrived.length) revealTrackerRows(arrived, glide ? TRACKER_GLIDE_MS : 0);
}
