import { at } from './checked.js';

type IntroReveal = 'rails' | 'hardware' | 'endstops' | 'zjoints' | 'belts' | 'routing';
export const INTRO_REVEALS: readonly IntroReveal[] = ['rails', 'hardware', 'endstops', 'zjoints', 'belts', 'routing'];
export type IntroGroup = 'rails' | 'hardware' | 'endstops' | 'zjoints' | 'belts' | 'cta';
export const INTRO_GROUPS: readonly IntroGroup[] = ['rails', 'hardware', 'endstops', 'zjoints', 'belts', 'cta'];

const SELECTOR_AFTER: Record<string, IntroReveal> = { belt: 'belts', endstops: 'endstops', zmat: 'zjoints', ztype: 'zjoints', protrusion: 'hardware' };
const DECLARED_GROUPS = new Set<string>(['rails', 'hardware', 'endstops', 'zjoints', 'belts']);
const PAGE_KEYS = new Set(['kicker', 'title', 'body', 'deeper', 'reveal', 'selectors', 'cta']);
const DOC_KEYS = new Set(['version', 'pages', 'groups', 'anchor']);

interface IntroCompoundAxis {
  id: string;
  label: string;
  fields: string[];
  values: { code: string; label: string; parts: string[] }[]
}
export const INTRO_COMPOUND_AXES: readonly IntroCompoundAxis[] = [
  { id: 'endstops', label: 'Endstops', fields: ['xend', 'yend'], values: [{ code: 'Y', label: 'Switches', parts: ['Y', 'Y'] }, { code: 'N', label: 'Sensorless', parts: ['N', 'N'] }] },
];

export const compoundAxis = (id: string): IntroCompoundAxis | null => INTRO_COMPOUND_AXES.find(a => a.id === id) || null;
export function expandChoice<T extends string | undefined>(choice: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [key, pick] of Object.entries(choice)) {
    const compound = compoundAxis(key);
    if (!compound) {
      out[key] = pick;
      continue;
    }
    const value = compound.values.find(v => v.code === pick);
    if (value) compound.fields.forEach((field, i) => { out[field] = value.parts[i] as T; });
  }
  return out;
}
export const compoundCodeOf = (axis: IntroCompoundAxis, config: Record<string, string | undefined>): string =>
  (axis.values.find(v => axis.fields.every((f, i) => config[f] === v.parts[i])) || at(axis.values, 0)).code;

export interface IntroductionPage {
  kicker?: string;
  title: string;
  body: string;
  deeper?: string;
  reveal?: IntroReveal;
  selectors?: string[];
  cta?: string
}
export interface IntroductionDocument {
  version: 3;
  groups: Partial<Record<Exclude<IntroGroup, 'cta'>, string[]>>;
  anchor?: string;
  pages: IntroductionPage[]
}
export interface GroupState { flight: number; reveal: number; tail: number }
export type IntroState = Record<IntroGroup, GroupState>;
type TweenKey = keyof GroupState;
export interface TweenStep {
  group: IntroGroup;
  key: TweenKey;
  from: number;
  to: number;
  ms: number;
  ease?: 'in' | 'out'
}
export const TWEEN_MS: Record<TweenKey, number> = { flight: 1700, reveal: 90, tail: 2200 };

export const pageSelectors = (page: IntroductionPage | null | undefined): string[] => page && Array.isArray(page.selectors) ? page.selectors : [];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const nonEmptyStrings = (v: unknown): boolean => Array.isArray(v) && v.length > 0 && v.every(s => typeof s === 'string' && s.trim().length > 0);
const textField = (r: Record<string, unknown>, f: string, req: boolean): boolean => {
  const v = r[f];
  return v == null ? !req : typeof v === 'string' && (!req || v.trim().length > 0);
};

function pageValid(value: unknown): value is IntroductionPage {
  if (!isObj(value) || Object.keys(value).some(k => !PAGE_KEYS.has(k))) return false;
  if (!textField(value, 'title', true) || !textField(value, 'body', true) || !textField(value, 'deeper', false) || !textField(value, 'kicker', false) || !textField(value, 'cta', false)) return false;
  return (value.reveal == null || INTRO_REVEALS.includes(value.reveal as IntroReveal)) && (value.selectors == null || nonEmptyStrings(value.selectors));
}

export function introductionDocValid(document: unknown): document is IntroductionDocument {
  if (!isObj(document) || document.version !== 3 || Object.keys(document).some(k => !DOC_KEYS.has(k))) return false;
  if (!isObj(document.groups)) return false;
  const gKeys = Object.keys(document.groups);
  if (!gKeys.length || gKeys.some(k => !DECLARED_GROUPS.has(k) || !nonEmptyStrings((document.groups as Record<string, unknown>)[k]))) return false;
  if (document.anchor != null && (typeof document.anchor !== 'string' || !document.anchor.trim())) return false;
  if (!Array.isArray(document.pages) || document.pages.length < 2 || !document.pages.every(pageValid)) return false;
  const pages = document.pages;
  if (at(pages, 0).reveal) return false;
  let last = -1;
  const seen = new Set<IntroReveal>(), asked = new Set<string>();
  for (const [i, page] of pages.entries()) {
    if (page.reveal) {
      const order = INTRO_REVEALS.indexOf(page.reveal);
      if (order <= last || !Object.prototype.hasOwnProperty.call(document.groups, page.reveal === 'routing' ? 'belts' : page.reveal) || (page.reveal === 'routing' && !seen.has('belts'))) return false;
      last = order;
      seen.add(page.reveal);
    }
    for (const axis of pageSelectors(page)) {
      if (asked.has(axis) || i === 0 || (SELECTOR_AFTER[axis] && !seen.has(SELECTOR_AFTER[axis]))) return false;
      asked.add(axis);
    }
    if (page.cta && i !== pages.length - 1) return false;
  }
  return true;
}

export const introductionConcludes = (doc: IntroductionDocument | null | undefined): boolean => !!doc && doc.pages.some(p => pageSelectors(p).length > 0);
export function pageSkipped(page: IntroductionPage, settled: (axis: string) => boolean, empty: (group: IntroGroup) => boolean): boolean {
  const sels = pageSelectors(page);
  return sels.length > 0 && sels.every(settled) && (!page.reveal || (page.reveal !== 'routing' && empty(page.reveal)));
}
export function nextOffered(pages: readonly IntroductionPage[], from: number, delta: number, skipped: (index: number) => boolean): number {
  const dir = delta < 0 ? -1 : 1;
  let left = Math.abs(Math.round(delta)), pos = from;
  for (let i = from + dir; i >= 0 && i < pages.length && left > 0; i += dir) if (!skipped(i)) {
    pos = i;
    left--;
  }
  return pos;
}

export const emptyState = (): IntroState => Object.fromEntries(INTRO_GROUPS.map(g => [g, { flight: 0, reveal: 0, tail: 0 }])) as IntroState;
export const copyState = (state: IntroState): IntroState => Object.fromEntries(INTRO_GROUPS.map(g => [g, { ...state[g] }])) as IntroState;

export function pageState(pages: readonly IntroductionPage[], index: number): IntroState {
  const state = emptyState();
  for (let i = 0; i <= Math.min(index, pages.length - 1); i++) {
    const page = at(pages, i), reveal = page.reveal;
    if (reveal === 'routing') {
      state.belts.tail = 1;
      state.cta = { flight: 1, reveal: 1, tail: 1 };
    }
    else if (reveal) state[reveal] = { flight: 1, reveal: 1, tail: reveal === 'belts' ? 0 : 1 };
    if (page.cta) state.cta = { flight: 1, reveal: 1, tail: 1 };
  }
  return state;
}

export const revealPage = (pages: readonly IntroductionPage[], reveal: IntroReveal): number => pages.findIndex(p => p.reveal === reveal);

export function planSteps(from: IntroState, to: IntroState, unwind = false): TweenStep[] {
  const steps: TweenStep[] = [];
  const push = (group: IntroGroup, key: TweenKey, animated: boolean) => {
    const a = from[group][key], b = to[group][key];
    steps.push({ group, key, from: a, to: b, ms: animated && (key !== 'tail' || group === 'belts') ? TWEEN_MS[key] * Math.abs(b - a) : 0 });
  };
  for (const group of [...INTRO_GROUPS].reverse()) {
    if (unwind && to[group].tail < from[group].tail) push(group, 'tail', true);
    for (const key of ['reveal', 'flight'] as const) if (to[group][key] < from[group][key]) push(group, key, true);
    if (!unwind && to[group].tail < from[group].tail) push(group, 'tail', false);
  }
  for (const group of INTRO_GROUPS) for (const key of ['flight', 'reveal', 'tail'] as const) if (to[group][key] > from[group][key]) push(group, key, true);
  return steps;
}

export function easeInOutCubic(t: number): number {
  const q = Math.max(0, Math.min(1, t));
  return q < 0.5 ? 4 * q * q * q : 1 - Math.pow(-2 * q + 2, 3) / 2;
}
export function stepValue(step: TweenStep, t: number): number {
  const q = Math.max(0, Math.min(1, t));
  return step.from + (step.to - step.from) * (step.key !== 'flight' ? easeInOutCubic(q) : step.ease === 'in' ? q * q : step.ease === 'out' ? 1 - (1 - q) * (1 - q) : q);
}
export const sequentialSlot = (t: number, index: number, count: number): number => {
  const n = Math.max(1, count);
  return Math.max(0, Math.min(1, t * n - Math.max(0, Math.min(n - 1, index))));
};
export function hash01(seed: number, salt = 0): number {
  let h = (seed * 374761393 + salt * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
