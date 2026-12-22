import type { StepSet, TimelineSegment, TimelineSequence } from './stage-timeline.ts';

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
type CartSequence = Pick<TimelineSequence, 'steps' | 'groups'> & Partial<Pick<TimelineSequence, 'stageTimelines'>> & { carts?: Cart[] };

const cartsOf = (seq: CartSequence) => Array.isArray(seq.carts) ? seq.carts : [];
const stepKeyOf = (step: unknown) => String((step && ((step as { key?: unknown; id?: unknown }).key || (step as { id?: unknown }).id)) || '');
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
  const own = cartFold(seq, id, stepKey);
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
      for (const atom of cartFold(seq, child, stepKey)) if (!held.has(atom)) {
        held.add(atom);
        members.push(atom);
      }
      collect(child);
    }
  };
  collect(id);
  return members;
}
export const cartParentAt = (seq: CartSequence | null | undefined, cartId: string, stepKey?: string | null): string | null => cartNesting(seq).parentAt(String(cartId), stepLimit(seq, stepKey));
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
  problems: string[];
}
const nestingCache = new WeakMap<object, CartNesting>();
function cartNesting(seq: CartSequence | null | undefined): CartNesting {
  if (!seq) return { everNested: new Set(), childrenEver: new Map(), parentAt: () => null, problems: [] };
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
    }
    const parentAt = (child: string, limit: number) => {
      let parent: string | null = null;
      for (const item of byChild.get(child) || []) { if (item.at <= limit) parent = item.parent; else break; }
      return parent;
    };
    return { everNested, childrenEver, parentAt, problems };
  });
}

function cartFold(seq: CartSequence | null | undefined, cartId: string, stepKey?: string | null): string[] {
  const order = stepOrderIndex(seq), limit = stepLimit(seq, stepKey), members = new Set<string>();
  for (const event of cartIndex(seq).get(cartId)?.history || []) {
    if (!event || (order.get(String(event.step)) ?? Infinity) > limit) continue;
    for (const atom of event.remove || []) members.delete(String(atom));
    for (const atom of event.add || []) members.add(String(atom));
  }
  return [...members];
}

export const isCarryEvent = (event: CartEvent | null | undefined): boolean => !!event && Array.isArray(event.carry) && event.carry.length > 0;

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
