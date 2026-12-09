import { at } from './checked.js';

type IntroReveal = 'rails' | 'hardware' | 'endstops' | 'zjoints' | 'belts' | 'routing';
export const INTRO_REVEALS: readonly IntroReveal[] = ['rails', 'hardware', 'endstops', 'zjoints', 'belts', 'routing'];
export type IntroGroup = 'rails' | 'hardware' | 'endstops' | 'zjoints' | 'belts' | 'cta';
export const INTRO_GROUPS: readonly IntroGroup[] = ['rails', 'hardware', 'endstops', 'zjoints', 'belts', 'cta'];

const SELECTOR_AFTER: Record<string, IntroReveal> = { belt: 'belts', endstops: 'endstops', zmat: 'zjoints', ztype: 'zjoints', protrusion: 'hardware' };

interface IntroCompoundValue { code: string; label: string; parts: string[] }
interface IntroCompoundAxis { id: string; label: string; fields: string[]; values: IntroCompoundValue[] }
export const INTRO_COMPOUND_AXES: readonly IntroCompoundAxis[] = [
  { id: 'endstops', label: 'Endstops', fields: ['xend', 'yend'], values: [{ code: 'Y', label: 'Switches', parts: ['Y', 'Y'] }, { code: 'N', label: 'Sensorless', parts: ['N', 'N'] }] }
];

export function compoundAxis(id: string): IntroCompoundAxis | null {
  return INTRO_COMPOUND_AXES.find(axis => axis.id === id) || null;
}

export function expandChoice<T extends string | undefined>(choice: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [key, pick] of Object.entries(choice)) {
    const compound = compoundAxis(key);
    if (!compound) { out[key] = pick; continue; }
    const value = compound.values.find(v => v.code === pick);
    if (value) compound.fields.forEach((field, i) => { out[field] = value.parts[i] as T; });
  }
  return out;
}

export function compoundCodeOf(axis: IntroCompoundAxis, config: Record<string, string | undefined>): string {
  const match = axis.values.find(value => axis.fields.every((field, i) => config[field] === value.parts[i]));
  return (match || at(axis.values, 0)).code;
}

export interface IntroductionPage {
  kicker?: string;
  title: string;
  body: string;
  deeper?: string;
  reveal?: IntroReveal;
  selectors?: string[];
  cta?: string;
}

export interface IntroductionDocument {
  version: 3;
  groups: Partial<Record<Exclude<IntroGroup, 'cta'>, string[]>>;
  anchor?: string;
  pages: IntroductionPage[];
}

const INTRO_DECLARED_GROUPS: readonly Exclude<IntroGroup, 'cta'>[] = INTRO_GROUPS.filter((group): group is Exclude<IntroGroup, 'cta'> => group !== 'cta');

function groupsValid(groups: unknown): boolean {
  if (!groups || typeof groups !== 'object' || Array.isArray(groups)) return false;
  const record = groups as Record<string, unknown>;
  const keys = Object.keys(record);
  if (!keys.length || keys.some(key => !(INTRO_DECLARED_GROUPS as readonly string[]).includes(key))) return false;
  return keys.every(group => {
    const sections = record[group];
    return Array.isArray(sections) && sections.length > 0 && sections.every(section => typeof section === 'string' && section.trim().length > 0);
  });
}

function introductionDeclares(document: Pick<IntroductionDocument, 'groups'>, reveal: IntroReveal): boolean {
  const group = reveal === 'routing' ? 'belts' : reveal;
  return !!document.groups && Object.prototype.hasOwnProperty.call(document.groups, group);
}

export function pageSelectors(page: IntroductionPage | null | undefined): string[] {
  return page && Array.isArray(page.selectors) ? page.selectors : [];
}

function textField(record: Record<string, unknown>, field: string, required: boolean): boolean {
  const value = record[field];
  if (value == null) return !required;
  return typeof value === 'string' && (!required || value.trim().length > 0);
}

function pageValid(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  const allowed = new Set(['kicker', 'title', 'body', 'deeper', 'reveal', 'selectors', 'cta']);
  if (Object.keys(record).some(key => !allowed.has(key))) return false;
  if (!textField(record, 'title', true) || !textField(record, 'body', true) || !textField(record, 'deeper', false) || !textField(record, 'kicker', false) || !textField(record, 'cta', false)) return false;
  if (record.reveal != null && !INTRO_REVEALS.includes(record.reveal as IntroReveal)) return false;
  if (record.selectors != null && (!Array.isArray(record.selectors) || !record.selectors.length || !record.selectors.every(axis => typeof axis === 'string' && axis.trim()))) return false;
  return true;
}

export function introductionDocValid(document: unknown): document is IntroductionDocument {
  if (!document || typeof document !== 'object' || Array.isArray(document)) return false;
  const record = document as Record<string, unknown>;
  if (record.version !== 3) return false;
  if (Object.keys(record).some(key => key !== 'version' && key !== 'pages' && key !== 'groups' && key !== 'anchor')) return false;
  if (!groupsValid(record.groups)) return false;
  if (record.anchor != null && (typeof record.anchor !== 'string' || !record.anchor.trim())) return false;
  const pages = record.pages;
  if (!Array.isArray(pages) || pages.length < 2 || !pages.every(pageValid)) return false;
  const typed = pages as unknown as IntroductionPage[];
  if (at(typed, 0).reveal) return false;
  let last = -1;
  const seen = new Set<IntroReveal>();
  const asked = new Set<string>();
  for (const [i, page] of typed.entries()) {
    if (page.reveal) {
      const order = INTRO_REVEALS.indexOf(page.reveal);
      if (order <= last) return false;
      if (!introductionDeclares(record as unknown as IntroductionDocument, page.reveal)) return false;
      if (page.reveal === 'routing' && !seen.has('belts')) return false;
      last = order;
      seen.add(page.reveal);
    }
    for (const axis of pageSelectors(page)) {
      if (asked.has(axis) || i === 0) return false;
      const after = SELECTOR_AFTER[axis];
      if (after && !seen.has(after)) return false;
      asked.add(axis);
    }
    if (page.cta && i !== typed.length - 1) return false;
  }
  return true;
}

export function introductionConcludes(document: IntroductionDocument | null | undefined): boolean {
  return !!document && document.pages.some(page => pageSelectors(page).length > 0);
}

export function pageSkipped(page: IntroductionPage, settled: (axis: string) => boolean, empty: (group: IntroGroup) => boolean): boolean {
  const selectors = pageSelectors(page);
  if (!selectors.length || !selectors.every(settled)) return false;
  if (!page.reveal) return true;
  return page.reveal !== 'routing' && empty(page.reveal);
}

export function nextOffered(pages: readonly IntroductionPage[], from: number, delta: number, skipped: (index: number) => boolean): number {
  const dir = delta < 0 ? -1 : 1;
  let left = Math.abs(Math.round(delta));
  let at = from;
  for (let i = from + dir; i >= 0 && i < pages.length && left > 0; i += dir) {
    if (skipped(i)) continue;
    at = i;
    left--;
  }
  return at;
}

export interface GroupState { flight: number; reveal: number; tail: number }
export type IntroState = Record<IntroGroup, GroupState>;

export function emptyState(): IntroState {
  return { rails: { flight: 0, reveal: 0, tail: 0 }, hardware: { flight: 0, reveal: 0, tail: 0 }, belts: { flight: 0, reveal: 0, tail: 0 }, endstops: { flight: 0, reveal: 0, tail: 0 }, zjoints: { flight: 0, reveal: 0, tail: 0 }, cta: { flight: 0, reveal: 0, tail: 0 } };
}

export function copyState(state: IntroState): IntroState {
  return { rails: { ...state.rails }, hardware: { ...state.hardware }, belts: { ...state.belts }, endstops: { ...state.endstops }, zjoints: { ...state.zjoints }, cta: { ...state.cta } };
}

export function pageState(pages: readonly IntroductionPage[], index: number): IntroState {
  const state = emptyState();
  for (let i = 0; i <= Math.min(index, pages.length - 1); i++) {
    const page = at(pages, i), reveal = page.reveal;
    if (reveal === 'routing') { state.belts.tail = 1; state.cta = { flight: 1, reveal: 1, tail: 1 }; }
    else if (reveal) state[reveal] = { flight: 1, reveal: 1, tail: reveal === 'belts' ? 0 : 1 };
    if (page.cta) state.cta = { flight: 1, reveal: 1, tail: 1 };
  }
  return state;
}

export function revealPage(pages: readonly IntroductionPage[], reveal: IntroReveal): number {
  return pages.findIndex(page => page.reveal === reveal);
}

type TweenKey = keyof GroupState;
export interface TweenStep { group: IntroGroup; key: TweenKey; from: number; to: number; ms: number; ease?: 'in' | 'out' }

export const TWEEN_MS: Record<TweenKey, number> = { flight: 1700, reveal: 90, tail: 2200 };
const KEYS_FORWARD: TweenKey[] = ['flight', 'reveal', 'tail'];

export function planSteps(from: IntroState, to: IntroState, unwind = false): TweenStep[] {
  const steps: TweenStep[] = [];
  const plays = (group: IntroGroup, key: TweenKey) => key !== 'tail' || group === 'belts';
  for (let g = INTRO_GROUPS.length - 1; g >= 0; g--) {
    const group = at(INTRO_GROUPS, g);
    if (unwind && to[group].tail < from[group].tail) steps.push({ group, key: 'tail', from: from[group].tail, to: to[group].tail, ms: plays(group, 'tail') ? TWEEN_MS.tail * (from[group].tail - to[group].tail) : 0 });
    for (let k = KEYS_FORWARD.length - 1; k >= 0; k--) {
      const key = at(KEYS_FORWARD, k);
      if (key === 'tail') continue;
      if (to[group][key] < from[group][key]) steps.push({ group, key, from: from[group][key], to: to[group][key], ms: plays(group, key) ? TWEEN_MS[key] * (from[group][key] - to[group][key]) : 0 });
    }
    if (!unwind && to[group].tail < from[group].tail) steps.push({ group, key: 'tail', from: from[group].tail, to: to[group].tail, ms: 0 });
  }
  for (const group of INTRO_GROUPS) {
    for (const key of KEYS_FORWARD) {
      if (to[group][key] > from[group][key]) steps.push({ group, key, from: from[group][key], to: to[group][key], ms: plays(group, key) ? TWEEN_MS[key] * (to[group][key] - from[group][key]) : 0 });
    }
  }
  return steps;
}

export function stepValue(step: TweenStep, t: number): number {
  const q = Math.max(0, Math.min(1, t));
  const eased = step.key !== 'flight' ? easeInOutCubic(q) : step.ease === 'in' ? q * q : step.ease === 'out' ? 1 - (1 - q) * (1 - q) : q;
  return step.from + (step.to - step.from) * eased;
}

export function sequentialSlot(t: number, index: number, count: number): number {
  const n = Math.max(1, count);
  return Math.max(0, Math.min(1, t * n - Math.max(0, Math.min(n - 1, index))));
}

export function easeInOutCubic(t: number): number {
  const q = Math.max(0, Math.min(1, t));
  return q < 0.5 ? 4 * q * q * q : 1 - Math.pow(-2 * q + 2, 3) / 2;
}

export function hash01(seed: number, salt = 0): number {
  let h = (seed * 374761393 + salt * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
