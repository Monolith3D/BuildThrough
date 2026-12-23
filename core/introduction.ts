import { at } from './checked.ts';

export interface IntroductionChoice { id: string; label: string; fields: string[]; values: { code: string; label: string; parts: string[] }[] }
export interface IntroductionPage {
  kicker?: string;
  title: string;
  body: string;
  deeper?: string;
  reveal?: string;
  route?: true;
  selectors?: string[];
  cta?: string
}
export interface IntroductionDocument {
  version: 4;
  groups: Record<string, string[]>;
  choices?: IntroductionChoice[];
  anchor?: string;
  pages: IntroductionPage[]
}
export interface Shown { groups: ReadonlySet<string>; routed: boolean }

const DOC_KEYS = new Set(['version', 'pages', 'groups', 'choices', 'anchor']);
const PAGE_KEYS = new Set(['kicker', 'title', 'body', 'deeper', 'reveal', 'route', 'selectors', 'cta']);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const texts = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(isText);
const unique = (list: readonly string[]): boolean => new Set(list).size === list.length;

const choiceValid = (v: unknown): boolean => isObj(v) && isText(v.id) && isText(v.label) && texts(v.fields) && Array.isArray(v.values) && v.values.length > 0
  && v.values.every(value => isObj(value) && isText(value.code) && isText(value.label) && texts(value.parts) && value.parts.length === (v.fields as string[]).length)
  && unique(v.fields) && ['code', 'parts'].every(key => unique((v.values as Record<string, unknown>[]).map(value => JSON.stringify(value[key]))));
const pageValid = (v: unknown): v is IntroductionPage => isObj(v) && Object.keys(v).every(key => PAGE_KEYS.has(key)) && isText(v.title) && isText(v.body)
  && [v.kicker, v.deeper, v.cta].every(text => text === undefined || typeof text === 'string')
  && (v.reveal === undefined || isText(v.reveal)) && (v.route === undefined || v.route === true) && (v.selectors === undefined || texts(v.selectors));

export function introductionDocValid(document: unknown): document is IntroductionDocument {
  if (!isObj(document) || document.version !== 4 || Object.keys(document).some(key => !DOC_KEYS.has(key))) return false;
  const { groups, choices, anchor, pages } = document;
  if (!isObj(groups) || !Object.keys(groups).length || !Object.values(groups).every(texts)) return false;
  if (choices !== undefined && !(Array.isArray(choices) && choices.every(choiceValid) && unique(choices.map((choice: IntroductionChoice) => choice.id)))) return false;
  if ((anchor !== undefined && !isText(anchor)) || !Array.isArray(pages) || pages.length < 2 || !pages.every(pageValid)) return false;
  const first = at(pages, 0), reveals = pages.flatMap(page => page.reveal ?? []);
  return !first.reveal && !first.route && !first.selectors && reveals.every(group => Object.hasOwn(groups, group)) && unique(reveals)
    && unique(pages.flatMap(page => page.selectors ?? [])) && pages.filter(page => page.route).length < 2 && pages.slice(0, -1).every(page => !page.cta);
}

export const introductionConcludes = (doc: IntroductionDocument | null | undefined): boolean => !!doc?.pages.some(page => page.selectors);
export const choiceOf = (doc: IntroductionDocument | null, id: string): IntroductionChoice | undefined => doc?.choices?.find(choice => choice.id === id);
export function fieldsOf(doc: IntroductionDocument | null, id: string, code: string): Record<string, string> {
  const choice = choiceOf(doc, id), value = choice?.values.find(own => own.code === code);
  return choice && value ? Object.fromEntries(choice.fields.map((field, i) => [field, at(value.parts, i)])) : { [id]: code };
}
export const codeOfChoice = ({ values, fields }: IntroductionChoice, config: Readonly<Record<string, string | undefined>>): string =>
  (values.find(value => fields.every((field, i) => config[field] === value.parts[i])) ?? at(values, 0)).code;

export const pageSkipped = (page: IntroductionPage, settled: (axis: string) => boolean, empty: (group: string) => boolean): boolean =>
  !!page.selectors?.every(settled) && !page.route && (!page.reveal || empty(page.reveal));
export function nextOffered(pages: readonly IntroductionPage[], from: number, delta: number, skipped: (index: number) => boolean): number {
  const dir = delta < 0 ? -1 : 1;
  let left = Math.abs(Math.round(delta)), pos = from;
  for (let i = from + dir; i >= 0 && i < pages.length && left > 0; i += dir) if (!skipped(i)) {
    pos = i;
    left--;
  }
  return pos;
}
export function shownAt(pages: readonly IntroductionPage[], index: number): Shown {
  const seen = pages.slice(0, index + 1);
  return { groups: new Set(seen.flatMap(page => page.reveal ?? [])), routed: seen.some(page => page.route) };
}
