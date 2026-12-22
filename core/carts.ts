import { rowSelected } from './matrix-selection-domain.js';
import type { MatrixRow } from './matrix-selection-domain.js';
import type { TimelineSequence, TimelineSegment, StepSet } from './stage-timeline.js';
import { coupledAxisComponents, isIncludeField, matrixAxes, matrixBuildConfigs, matrixTabs, type BuildMatrix } from './build-lanes.js';
import { isRecord } from './doc-check.js';

export interface CartEvent {
  step: string;
  add?: string[];
  remove?: string[];
  into?: string;
  carry?: string[];
  nest?: string[];
  release?: string[]
}
export interface Cart {
  id: string;
  label?: string;
  history: CartEvent[];
  unit?: boolean;
  open?: boolean
}
export interface CartBuildModel {
  count: number;
  occurrence: (occurrenceKey: string) => Uint32Array;
  scope?: (token: string) => Uint32Array
}
export type CartStationResolver = ((occurrenceId: string) => string | null | undefined) & {
  row?: (occurrenceId: string) => string | null | undefined;
  stations?: () => ReadonlySet<string>;
  geometries?: (occurrenceId: string) => ReadonlySet<string>;
};
type CartSequence = Pick<TimelineSequence, 'steps' | 'groups'> & Partial<Pick<TimelineSequence, 'stageTimelines'>> & { carts?: Cart[] };

const cartsOf = (seq: CartSequence) => Array.isArray(seq.carts) ? seq.carts : [];
const stepKeyOf = (step: unknown) => String((step && ((step as { key?: unknown; id?: unknown }).key || (step as { id?: unknown }).id)) || '');
const segmentTracks = (segment: Partial<TimelineSegment> | null | undefined) => [...(segment?.tracks || []), ...(segment?.bridgeBefore?.tracks || [])];
const eachSegment = (seq: CartSequence, visit: (segment: Partial<TimelineSegment>, stageId: string, index: number) => void) => {
  for (const [stageId, stage] of Object.entries(seq.stageTimelines || {})) (stage?.segments || []).forEach((segment, index) => {
    if (segment) visit(segment, stageId, index);
  });
};
function pushUnique<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key) || [];
  if (!list.includes(value)) list.push(value);
  map.set(key, list);
}
function cachedBySeq<T>(cache: WeakMap<object, T>, seq: CartSequence, build: () => T): T {
  const hit = cache.get(seq);
  if (hit) return hit;
  const fresh = build();
  cache.set(seq, fresh);
  return fresh;
}

const cartIndexCache = new WeakMap<object, Map<string, Cart>>();
export function cartIndex(seq: CartSequence | null | undefined): Map<string, Cart> {
  return !seq ? new Map<string, Cart>() : cachedBySeq(cartIndexCache, seq, () => {
    const index = new Map<string, Cart>();
    for (const cart of cartsOf(seq)) if (cart && typeof cart.id === 'string' && cart.id) index.set(cart.id, cart);
    return index;
  });
}

const stepOrderCache = new WeakMap<object, Map<string, number>>();
export function stepOrderIndex(seq: CartSequence | null | undefined): Map<string, number> {
  return !seq ? new Map<string, number>() : cachedBySeq(stepOrderCache, seq, () => {
    const index = new Map<string, number>();
    (seq.steps || []).forEach((step, position) => {
      const key = stepKeyOf(step);
      if (key && !index.has(key)) index.set(key, position);
    });
    return index;
  });
}

export const isStableSetEntry = (set: Partial<StepSet> | null | undefined): boolean => !!set && typeof set === 'object' && !Array.isArray((set as { members?: unknown }).members);
const stepLimit = (seq: CartSequence | null | undefined, stepKey?: string | null): number => stepKey == null ? Infinity : (stepOrderIndex(seq).get(String(stepKey)) ?? Infinity);

export function cartAtomsAt(seq: CartSequence | null | undefined, cartId: string, stepKey?: string | null): string[] {
  const id = String(cartId);
  const own = cartFold(seq, id, stepKey).members;
  const nesting = cartNesting(seq);
  if (!nesting.everNested.has(id)) return own;
  const limit = stepLimit(seq, stepKey);
  const members = [...own];
  const held = new Set(own);
  const visiting = new Set<string>([id]);
  const collect = (parent: string) => {
    for (const child of nesting.childrenEver.get(parent) || []) {
      if (visiting.has(child) || nesting.parentAt(child, limit) !== parent) continue;
      visiting.add(child);
      for (const atom of cartFold(seq, child, stepKey).members) if (!held.has(atom)) {
        held.add(atom);
        members.push(atom);
      }
      collect(child);
    }
  };
  collect(id);
  return members;
}
export const cartOwnAtomsAt = (seq: CartSequence | null | undefined, cartId: string, stepKey?: string | null): string[] => cartFold(seq, cartId, stepKey).members;
export const cartParentAt = (seq: CartSequence | null | undefined, cartId: string, stepKey?: string | null): string | null => cartNesting(seq).parentAt(String(cartId), stepLimit(seq, stepKey));
export function foldedUnitsAt(seq: CartSequence | null | undefined, stepKey?: string | null): Cart[] {
  if (!seq) return [];
  const before = stepLimit(seq, stepKey) - 1;
  return cartsOf(seq).filter(cart => cart.unit && (!cart.open || cartNesting(seq).parentAt(cart.id, before) !== null));
}

interface NestingEvent {
  at: number;
  cart: number;
  event: number;
  child: string;
  by: string;
  kind: 'nest' | 'release'
}
interface CartNesting {
  everNested: Set<string>;
  childrenEver: Map<string, string[]>;
  parentAt: (child: string, limit: number) => string | null;
  transitions: { at: number; child: string; parent: string | null }[];
  problems: string[];
}
const nestingCache = new WeakMap<object, CartNesting>();
function cartNesting(seq: CartSequence | null | undefined): CartNesting {
  if (!seq) return { everNested: new Set(), childrenEver: new Map(), parentAt: () => null, transitions: [], problems: [] };
  return cachedBySeq(nestingCache, seq, () => {
    const order = stepOrderIndex(seq), raw: NestingEvent[] = [];
    cartsOf(seq).forEach((cart, cartAt) => {
      if (!cart || typeof cart.id !== 'string') return;
      (cart.history || []).forEach((event, eventAt) => {
        const at = event ? order.get(String(event.step)) : undefined;
        if (at === undefined) return;
        for (const kind of ['release', 'nest'] as const) {
          const list = event[kind];
          if (Array.isArray(list)) for (const child of list) if (typeof child === 'string' && child) raw.push({ at, cart: cartAt, event: eventAt, child, by: cart.id, kind });
        }
      });
    });
    raw.sort((a, b) => a.at - b.at || a.cart - b.cart || a.event - b.event || (a.kind === b.kind ? 0 : a.kind === 'release' ? -1 : 1));
    const known = cartIndex(seq);
    const current = new Map<string, string | null>();
    const byChild = new Map<string, { at: number; parent: string | null }[]>();
    const childrenEver = new Map<string, string[]>();
    const everNested = new Set<string>();
    const transitions: CartNesting['transitions'] = [];
    const problems: string[] = [];
    const inside = (cart: string, target: string) => {
      for (let walk: string | null | undefined = cart, guard = 0; walk && guard < 100000; walk = current.get(walk), guard++) if (walk === target) return true;
      return false;
    };
    for (const item of raw) {
      if (!known.has(item.child)) {
        problems.push('cart ' + item.by + ' ' + (item.kind === 'nest' ? 'nests' : 'releases') + ' unknown cart ' + item.child);
        continue;
      }
      if (item.kind === 'release') {
        if (current.get(item.child) !== item.by) {
          problems.push('cart ' + item.by + ' releases cart ' + item.child + ' at step position ' + item.at + ' where it is not inside it');
          continue;
        }
        current.set(item.child, null);
      } else {
        if (item.child === item.by || inside(item.by, item.child)) {
          problems.push('cart ' + item.by + ' nests cart ' + item.child + ', which would put a cart inside itself');
          continue;
        }
        current.set(item.child, item.by);
        pushUnique(childrenEver, item.by, item.child);
        everNested.add(item.by);
      }
      const parent = current.get(item.child) ?? null, list = byChild.get(item.child) || [];
      list.push({ at: item.at, parent });
      byChild.set(item.child, list);
      transitions.push({ at: item.at, child: item.child, parent });
    }
    const parentAt = (child: string, limit: number) => {
      let parent: string | null = null;
      for (const item of byChild.get(child) || []) { if (item.at <= limit) parent = item.parent; else break; }
      return parent;
    };
    return { everNested, childrenEver, parentAt, transitions, problems };
  });
}

export function cartCarriedAtomsAt(seq: CartSequence | null | undefined, cartId: string, stepKey?: string | null): string[] {
  const fold = cartFold(seq, cartId, stepKey);
  return fold.members.filter(atom => fold.carried.has(atom));
}

function cartFold(seq: CartSequence | null | undefined, cartId: string, stepKey?: string | null): { members: string[]; carried: Set<string> } {
  const cart = cartIndex(seq).get(String(cartId)), carried = new Set<string>();
  if (!cart) return { members: [], carried };
  const order = stepOrderIndex(seq);
  const limit = stepLimit(seq, stepKey);
  const members: string[] = [];
  const held = new Set<string>();
  for (const event of cart.history || []) {
    if (!event || (order.get(String(event.step)) ?? Infinity) > limit) continue;
    for (const atom of event.remove || []) {
      const id = String(atom);
      if (held.delete(id)) members.splice(members.indexOf(id), 1);
      carried.delete(id);
    }
    for (const atom of event.add || []) {
      const id = String(atom);
      carried.delete(id);
      if (!held.has(id)) {
        held.add(id);
        members.push(id);
      }
    }
    for (const id of cartCarriedAtoms(seq, event, cart.id)) if (!held.has(id)) {
      held.add(id);
      members.push(id);
      carried.add(id);
    }
  }
  return { members, carried };
}

let stationResolver: CartStationResolver | null = null;
let stationResolverVersion = 0;
export function setCartStationResolver(resolver: CartStationResolver | null) {
  stationResolver = resolver;
  stationResolverVersion++;
}
export function cartStationResolver(): CartStationResolver | null { return stationResolver; }
export const stationOfContainer = (value: unknown): string => String(value == null ? '' : value).replace(/:\d+$/, '');

interface StationPart {
  occId?: unknown;
  rel?: unknown;
  path?: unknown;
  geomId?: unknown
}
const partSegments = (part: StationPart): unknown[] => Array.isArray(part.rel) && part.rel.length ? part.rel : typeof part.path === 'string' && part.path ? part.path.split('+') : [];

export function cartStationResolverFromManifest(manifest: unknown): CartStationResolver {
  const stations = new Map<string, string>();
  const rows = new Map<string, string>();
  const geometries = new Map<string, Set<string>>();
  const visit = (parts: unknown) => {
    if (!Array.isArray(parts)) return;
    for (const raw of parts) {
      const part = raw as StationPart | null;
      if (!part || typeof part !== 'object' || typeof part.occId !== 'string' || !part.occId) continue;
      const segments = partSegments(part);
      const station = segments.length ? stationOfContainer(segments[0]) : '';
      if (station && !stations.has(part.occId)) stations.set(part.occId, station);
      if (!rows.has(part.occId)) rows.set(part.occId, segments.length > 2 ? stationOfContainer(segments[1]) : '');
      if (typeof part.geomId === 'string' && part.geomId) {
        let known = geometries.get(part.occId);
        if (!known) {
          known = new Set();
          geometries.set(part.occId, known);
        }
        known.add(part.geomId);
      }
    }
  };
  if (Array.isArray(manifest)) visit(manifest);
  else if (manifest && typeof manifest === 'object') for (const entry of Object.values(manifest as Record<string, unknown>)) if (isRecord(entry)) visit(entry.parts);
  const noGeometry: ReadonlySet<string> = new Set(), known = new Set(stations.values());
  const resolver: CartStationResolver = occurrenceId => stations.get(occurrenceId) ?? null;
  resolver.row = occurrenceId => rows.get(occurrenceId) ?? null;
  resolver.stations = () => known;
  resolver.geometries = occurrenceId => geometries.get(occurrenceId) ?? noGeometry;
  return resolver;
}

export function memberOccurrence(member: unknown): string {
  const text = String(member == null ? '' : member).split('#')[0] as string;
  return text.startsWith('occ|') ? text.slice(4) : text;
}
export const isCarryEvent = (event: CartEvent | null | undefined): boolean => !!event && Array.isArray(event.carry) && event.carry.length > 0;
export const cartCarries = (seq: CartSequence | null | undefined, cartId: string): boolean => (cartIndex(seq).get(String(cartId))?.history || []).some(isCarryEvent);

const occurrenceKey = (value: unknown): string => 'occ|' + memberOccurrence(value).trim().replace(/\s/g, '_').replace(/[\[\]\.:\/]/g, '');
const bitWords = (count: number) => Math.max(1, Math.ceil(count / 32));
const setBit = (bits: Uint32Array, i: number) => { bits[i >>> 5] = (bits[i >>> 5] as number) | (1 << (i & 31)); };
function bitsAll(count: number): Uint32Array {
  const bits = new Uint32Array(bitWords(count));
  for (let i = 0; i < count; i++) setBit(bits, i);
  return bits;
}
function bitsOr(into: Uint32Array, from: Uint32Array) {
  for (let i = 0; i < into.length; i++) into[i] = (into[i] as number) | (from[i] as number);
}
function bitsAnd(into: Uint32Array, from: Uint32Array) {
  for (let i = 0; i < into.length; i++) into[i] = (into[i] as number) & (from[i] as number);
}
const bitsAny = (bits: Uint32Array) => bits.some(Boolean);

function partBuildTree(tree: BuildMatrix, scopes: readonly string[] | undefined): { tree: BuildMatrix; leftOut: Map<string, Set<string>> } | null {
  const axes = matrixAxes(tree), rows = Array.isArray(tree.rows) ? tree.rows : [];
  const unchanged = { tree, leftOut: new Map<string, Set<string>>() };
  const components = scopes ? coupledAxisComponents(tree) : null;
  if (!scopes || !components) return unchanged;
  const relevant = new Set<string>();
  for (const row of rows) {
    if (!row || row.kind === 'option' || !Array.isArray(row.occurrences) || !row.occurrences.length) continue;
    for (const [target, marks] of Object.entries(row.cells || {})) if (Object.values(marks || {}).some(mark => mark === 'need' || mark === 'out')) relevant.add(target);
  }
  for (const token of scopes) if (token.startsWith('build:')) token.slice(6).split('|').forEach((code, index) => {
    if (code && axes[index]) relevant.add(axes[index].id);
  });
  const dropped = components.filter(members => !members.some(axis => relevant.has(axis.id)));
  if (!dropped.length) return unchanged;
  const leftOut = new Map<string, Set<string>>();
  for (const members of dropped) {
    const ids = new Set(members.map(axis => axis.id));
    const configs = matrixBuildConfigs({ axes: members, rows: rows.filter(row => row && row.kind === 'option' && ids.has(String(row.optAxis))) });
    if (!configs.length) return null;
    for (const axis of members) leftOut.set(axis.id, new Set(configs.map(config => String(config[axis.id] ?? ''))));
  }
  return { leftOut, tree: { ...tree, axes: axes.filter(axis => !leftOut.has(axis.id)), rows: rows.filter(row => !(row && row.kind === 'option' && leftOut.has(String(row.optAxis)))) } };
}

export function cartBuildModelFromMatrix(matrix: unknown, scopes?: readonly string[]): CartBuildModel | null {
  if (!matrix || typeof matrix !== 'object') return null;
  const combined = matrix as BuildMatrix;
  const guideTab = matrixTabs(combined).find(tab => tab.guide === true);
  const axesInGuide = guideTab ? matrixAxes(combined).filter(axis => axis.tab === guideTab.id && !isIncludeField(combined, axis.id)) : matrixAxes(combined);
  const ids = new Set(axesInGuide.map(axis => axis.id));
  const guide = guideTab ? { ...combined, axes: axesInGuide, rows: (combined.rows ?? []).filter(row => row.kind !== 'option' || ids.has(row.optAxis ?? '')) } : combined;
  const parts = partBuildTree(guide, scopes);
  if (!parts) return null;
  const tree = parts.tree, configs = matrixBuildConfigs(tree);
  if (!configs.length) return null;
  const axes = matrixAxes(tree);
  const count = configs.length;
  const all = bitsAll(count);
  const byOccurrence = new Map<string, Uint32Array>();
  const byValue = matrixAxes(guide).map(axis => {
    const taken = parts.leftOut.get(axis.id);
    if (taken) return new Map([...taken].map(code => [code, all]));
    const values = new Map<string, Uint32Array>();
    configs.forEach((config, index) => {
      const code = String(config[axis.id] || '');
      const bits = values.get(code) || new Uint32Array(all.length);
      setBit(bits, index);
      values.set(code, bits);
    });
    return values;
  });
  for (const raw of Array.isArray(tree.rows) ? tree.rows : []) {
    const row = raw as MatrixRow | null;
    if (!row || row.kind === 'option' || !Array.isArray(row.occurrences) || !row.occurrences.length) continue;
    const bits = new Uint32Array(all.length);
    configs.forEach((config, index) => { if (rowSelected(axes, row, config)) setBit(bits, index); });
    for (const occurrence of row.occurrences) {
      if (!String(occurrence ?? '').trim()) continue;
      const key = occurrenceKey(occurrence), known = byOccurrence.get(key);
      if (known) bitsOr(known, bits); else byOccurrence.set(key, bits.slice());
    }
  }
  const scopeCacheMap = new Map<string, Uint32Array>();
  return {
count, occurrence: key => byOccurrence.get(occurrenceKey(key)) || all, scope: token => {
      const text = String(token || ''), hit = scopeCacheMap.get(text);
      if (hit) return hit;
      const bits = all.slice();
      if (text.startsWith('build:')) {
        const codes = text.slice(6).split('|');
        byValue.forEach((values, index) => {
          const code = codes[index];
          if (code) bitsAnd(bits, values.get(code) || new Uint32Array(all.length));
        });
      }
      scopeCacheMap.set(text, bits);
      return bits;
    }
};
}

const EVERY_OCCURRENCE: CartBuildModel = { count: 1, occurrence: () => bitsAll(1) };
let explicitBuildModel: CartBuildModel | null = null;
let matrixSource: (() => unknown) | null = null;
let sourcedMatrix: unknown = null;
const sourcedModels = new Map<string, CartBuildModel | null>();
let buildModelVersion = 0;

export function setCartBuildModel(model: CartBuildModel | null) {
  if (model !== explicitBuildModel) {
    explicitBuildModel = model;
    buildModelVersion++;
  }
}
export function setCartMatrixSource(source: (() => unknown) | null) {
  matrixSource = source;
  sourcedMatrix = null;
  sourcedModels.clear();
  buildModelVersion++;
}
const scopeCache = new WeakMap<object, string[]>();
function sequenceScopes(seq: CartSequence): string[] {
  return cachedBySeq(scopeCache, seq, () => {
    const scopes = new Set<string>();
    eachSegment(seq, segment => {
      for (const track of segmentTracks(segment)) {
        const raw = String(track && track.target || ''), hash = raw.indexOf('#');
        if (hash >= 0 && raw.startsWith('build:', hash + 1)) scopes.add(raw.slice(hash + 1));
      }
    });
    return [...scopes].sort();
  });
}
function currentBuildModel(seq: CartSequence): CartBuildModel {
  if (explicitBuildModel) return explicitBuildModel;
  const matrix = matrixSource ? matrixSource() : null;
  const scopes = sequenceScopes(seq);
  const key = scopes.join('\n');
  if (matrix !== sourcedMatrix) {
    sourcedMatrix = matrix;
    sourcedModels.clear();
    buildModelVersion++;
  }
  if (!sourcedModels.has(key)) sourcedModels.set(key, matrix ? cartBuildModelFromMatrix(matrix, scopes) : null);
  return sourcedModels.get(key) || EVERY_OCCURRENCE;
}

export const sequenceCarries = (seq: CartSequence | null | undefined): boolean => !!seq && cartsOf(seq).some(cart => !!cart && Array.isArray(cart.history) && cart.history.some(isCarryEvent));

interface CarryCache {
  version: number;
  buildVersion: number;
  carts: unknown;
  groups: unknown;
  model: CartBuildModel;
  installed: Map<string, number> | null;
  installs: Map<string, number[]> | null;
  segments: Map<string, Partial<TimelineSegment>> | null;
  steps: Uint32Array[] | null;
  references: Map<string, number[]> | null;
  atomStations: Map<string, string[] | null>;
  byEvent: WeakMap<CartEvent, string[]>;
}
const carryCache = new WeakMap<object, CarryCache>();
function carryState(seq: CartSequence): CarryCache {
  const model = currentBuildModel(seq), cached = carryCache.get(seq);
  if (cached && cached.version === stationResolverVersion && cached.buildVersion === buildModelVersion && cached.model === model && cached.carts === seq.carts && cached.groups === seq.groups) return cached;
  const fresh: CarryCache = { version: stationResolverVersion, buildVersion: buildModelVersion, carts: seq.carts, groups: seq.groups, model, installed: null, installs: null, segments: null, steps: null, references: null, atomStations: new Map(), byEvent: new WeakMap() };
  carryCache.set(seq, fresh);
  return fresh;
}
export function invalidateCartCarry(seq: object | null | undefined) {
  if (seq) [carryCache, scopeCache, cartIndexCache, stepOrderCache, nestingCache].forEach(cache => cache.delete(seq));
}

export function cartInstallIndex(seq: CartSequence | null | undefined): Map<string, number> {
  if (!seq) return new Map();
  const state = carryState(seq);
  if (state.installed) return state.installed;
  const installed = new Map<string, number>();
  cartInstallSteps(seq).forEach((steps, atom) => { if (steps.length) installed.set(atom, steps[0] as number); });
  return state.installed = installed;
}

function cartInstallSteps(seq: CartSequence): Map<string, number[]> {
  const state = carryState(seq);
  if (state.installs) return state.installs;
  const order = stepOrderIndex(seq), installs = new Map<string, number[]>();
  for (const cart of cartsOf(seq)) for (const event of cart && Array.isArray(cart.history) ? cart.history : []) {
    const at = event && !isCarryEvent(event) ? order.get(String(event.step)) : undefined;
    if (at === undefined) continue;
    for (const atom of Array.isArray(event.add) ? event.add : []) pushUnique(installs, String(atom), at);
  }
  installs.forEach(list => list.sort((a, b) => a - b));
  return state.installs = installs;
}

function carrySegments(seq: CartSequence, state: CarryCache): Map<string, Partial<TimelineSegment>> {
  if (state.segments) return state.segments;
  const segments = new Map<string, Partial<TimelineSegment>>();
  eachSegment(seq, segment => { if (segment.stepKey) segments.set(String(segment.stepKey), segment); });
  return state.segments = segments;
}

function stepBuilds(seq: CartSequence, state: CarryCache): Uint32Array[] {
  if (state.steps) return state.steps;
  const model = state.model, width = bitWords(model.count);
  if (model === EVERY_OCCURRENCE) return state.steps = (seq.steps || []).map(() => bitsAll(1));
  const segments = carrySegments(seq, state);
  return state.steps = (seq.steps || []).map(step => {
    const bits = new Uint32Array(width), segment = segments.get(stepKeyOf(step));
    if (!segment) return bits;
    for (const track of segmentTracks(segment)) {
      const raw = String(track && track.target || ''), hash = raw.indexOf('#');
      const target = hash < 0 ? raw : raw.slice(0, hash), suffix = hash < 0 ? '' : raw.slice(hash + 1);
      if (!target.startsWith('occ|')) continue;
      if (!model.scope || !suffix.startsWith('build:')) {
        bitsOr(bits, model.occurrence(target));
        continue;
      }
      const scoped = model.occurrence(target).slice();
      bitsAnd(scoped, model.scope(suffix));
      bitsOr(bits, scoped);
    }
    return bits;
  });
}

function cartReferences(seq: CartSequence, state: CarryCache): Map<string, number[]> {
  if (state.references) return state.references;
  const order = stepOrderIndex(seq), references = new Map<string, number[]>();
  eachSegment(seq, segment => {
    const at = order.get(String(segment.stepKey || ''));
    if (at == null) return;
    for (const set of Array.isArray(segment.sets) ? segment.sets : []) if (set && set.id && isStableSetEntry(set)) pushUnique(references, String(set.id), at);
  });
  return state.references = references;
}

function carrierReach(seq: CartSequence, state: CarryCache, cartId: string, at: number): { builds: Uint32Array; moves: boolean } {
  const steps = seq.steps || [];
  const builds = stepBuilds(seq, state);
  const out = new Uint32Array(bitWords(state.model.count));
  const segments = carrySegments(seq, state), done = new Set<number>();
  const stageAt = (position: number) => String((steps[position] as { stageId?: string } | undefined)?.stageId ?? '');
  let moves = false;
  for (const start of [at, ...(cartReferences(seq, state).get(cartId) || []).filter(position => position > at)]) {
    const stage = stageAt(start);
    for (let position = start; position < steps.length && stageAt(position) === stage && !done.has(position); position++) {
      done.add(position);
      bitsOr(out, builds[position] as Uint32Array);
      const segment = segments.get(stepKeyOf(steps[position]));
      if (segment && !moves) moves = segmentTracks(segment).some(track => !!track && track.set === cartId);
    }
  }
  return { builds: out, moves };
}

function cartCarriedAtoms(seq: CartSequence | null | undefined, event: CartEvent | null | undefined, cartId: string): string[] {
  if (!seq || !event || !isCarryEvent(event) || !stationResolver) return [];
  const state = carryState(seq), hit = state.byEvent.get(event);
  if (hit) return hit;
  const out: string[] = [];
  state.byEvent.set(event, out);
  const limit = stepOrderIndex(seq).get(String(event.step));
  if (limit == null) return out;
  const resolver = stationResolver, stations = new Set((event.carry || []).map(String));
  const model = state.model;
  const builds = stepBuilds(seq, state);
  const installs = cartInstallSteps(seq);
  const { builds: reach, moves } = carrierReach(seq, state, cartId, limit);
  if (!bitsAny(reach)) return out;
  const seen = new Set<string>();
  for (const group of Array.isArray(seq.groups) ? seq.groups : []) {
    const id = String(group && group.id || '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const at = installs.get(id);
    if (!at || !at.length || !((at[0] as number) < limit)) continue;
    const members = Array.isArray(group.members) ? group.members : [];
    let atomStations = state.atomStations.get(id);
    if (atomStations === undefined) {
      const resolved = members.map(member => resolver(memberOccurrence(member)) || '');
      atomStations = !members.length || resolved.some(station => !station) ? null : [...new Set(resolved)];
      state.atomStations.set(id, atomStations);
    }
    if (!atomStations || !atomStations.every(station => stations.has(station))) continue;
    const before = new Uint32Array(reach.length);
    const after = new Uint32Array(reach.length);
    const present = new Uint32Array(reach.length);
    for (const position of at) bitsOr(position < limit ? before : after, builds[position] as Uint32Array);
    for (const member of members) bitsOr(present, model.occurrence(String(member)));
    if (moves && present.some((word, i) => (word & ~(reach[i] as number)) !== 0)) continue;
    if (present.some((word, i) => (word & (reach[i] as number) & (before[i] as number) & ~(after[i] as number)) !== 0)) out.push(id);
  }
  return out;
}

export function cartCreatedAt(seq: CartSequence | null | undefined, cartId: string): string | null {
  const first = (cartIndex(seq).get(String(cartId))?.history || []).find(event => event && ((Array.isArray(event.add) && event.add.length > 0) || isCarryEvent(event) || (Array.isArray(event.nest) && event.nest.length > 0)));
  return first ? String(first.step) : null;
}

export function setEntryAtoms(seq: CartSequence | null | undefined, set: Partial<StepSet> | null | undefined, stepKey?: string | null): string[] {
  return !set ? [] : isStableSetEntry(set) ? cartAtomsAt(seq, String(set.id || ''), stepKey) : (set.members || []).map(String);
}

const EVENT_KEYS = new Set(['step', 'add', 'remove', 'into', 'carry', 'nest', 'release']);
const isNonEmptyStringList = (list: unknown): list is string[] => Array.isArray(list) && list.length > 0 && !list.some(item => typeof item !== 'string' || !item);

export function validateCarts(seq: CartSequence & { stageTimelines?: TimelineSequence['stageTimelines'] }): string[] {
  if (seq.carts != null && !Array.isArray(seq.carts)) return ['seq.carts must be an array'];
  const errors: string[] = [];
  const carts = cartsOf(seq);
  const order = stepOrderIndex(seq);
  const atoms = new Set((seq.groups || []).map(group => String(group && group.id || '')));
  const occurrences = new Set<string>();
  const seen = new Set<string>();
  for (const group of seq.groups || []) for (const member of Array.isArray(group?.members) ? group.members : []) {
    const text = String(member);
    if (text.startsWith('occ|')) occurrences.add(text);
  }
  carts.forEach((cart, index) => {
    const prefix = 'seq.carts[' + index + ']';
    if (!cart || typeof cart !== 'object') {
      errors.push(prefix + ' must be object');
      return;
    }
    if (typeof cart.id !== 'string' || !cart.id) errors.push(prefix + '.id must be non-empty string');
    else if (seen.has(cart.id)) errors.push(prefix + '.id duplicates cart ' + cart.id);
    else seen.add(cart.id);
    if (cart.label != null && typeof cart.label !== 'string') errors.push(prefix + '.label must be string');
    if (!Array.isArray(cart.history) || !cart.history.length) {
      errors.push(prefix + '.history must be a non-empty array of events');
      return;
    }
    let lastAt = -1;
    cart.history.forEach((event, eventIndex) => {
      const ep = prefix + '.history[' + eventIndex + ']';
      if (!event || typeof event !== 'object') {
        errors.push(ep + ' must be object');
        return;
      }
      const extra = Object.keys(event).filter(key => !EVENT_KEYS.has(key));
      if (extra.length) errors.push(ep + ' has unknown fields ' + extra.join(','));
      const at = typeof event.step === 'string' ? order.get(event.step) : undefined;
      if (at === undefined) errors.push(ep + '.step must identify a step');
      else {
        if (at < lastAt) errors.push(ep + '.step is out of step order');
        lastAt = at;
      }
      if (event.add == null && event.remove == null && event.carry == null && event.nest == null && event.release == null) errors.push(ep + ' must add, remove or carry atoms, or nest or release carts');
      for (const field of ['nest', 'release'] as const) if (event[field] != null && !isNonEmptyStringList(event[field])) errors.push(ep + '.' + field + ' must be a non-empty list of cart ids');
      if (event.carry != null && !isNonEmptyStringList(event.carry)) errors.push(ep + '.carry must be a non-empty list of station names');
      for (const field of ['add', 'remove'] as const) {
        const list = event[field];
        if (list == null) continue;
        if (!isNonEmptyStringList(list)) errors.push(ep + '.' + field + ' must be a non-empty list of atom ids');
        else for (const atom of list) if (!atoms.has(atom) && !(cart.unit === true && occurrences.has(atom))) errors.push(ep + '.' + field + ' names unknown atom ' + atom);
      }
      if (event.into != null && (typeof event.into !== 'string' || !event.into)) errors.push(ep + '.into must be a cart id');
    });
  });
  for (const cart of carts) for (const event of cart?.history || []) if (event?.into && !seen.has(event.into)) errors.push('cart ' + cart.id + ' inserts into unknown cart ' + event.into);
  errors.push(...cartNesting(seq).problems);
  eachSegment(seq, (segment, stageId, segmentIndex) => {
    (Array.isArray(segment.sets) ? segment.sets : []).forEach((set, setIndex) => {
      if (!isStableSetEntry(set)) return;
      const sp = 'seq.stageTimelines[' + stageId + '].segments[' + segmentIndex + '].sets[' + setIndex + ']';
      if (!seen.has(String(set.id))) errors.push(sp + ' names no cart and lists no members');
      else if (!cartAtomsAt(seq, String(set.id), segment.stepKey).length) errors.push(sp + ' cart ' + set.id + ' holds nothing at step ' + segment.stepKey);
    });
  });
  return errors;
}
