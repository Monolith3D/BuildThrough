import type { BuildMatrix } from './build-lanes.js';
import { matrixAxes } from './build-lanes.js';

export const PRIMER_TAGS = ['Decide', 'Buy', 'Print', 'Check', 'Know'] as const;
export type PrimerTag = (typeof PRIMER_TAGS)[number];
export type PrimerTarget = 'config' | 'deliv' | 'stage';
export interface PrimerLink { label: string; to?: PrimerTarget; stage?: string; href?: string }
export interface PrimerItem {
  id: string; tag: PrimerTag; title: string; short: string;
  body?: string; scope?: string; when?: Record<string, string[]>; links?: PrimerLink[];
}
export interface PrimerSection { id: string; title: string; note?: string; items: PrimerItem[] }
export interface PrimerDocument {
  version: 1; title: string; lead: string; sections: PrimerSection[];
  glance?: { label: string; value: string }[];
  help?: { label: string; note?: string; href: string }[];
}

type Rec = Record<string, unknown>;
const isRec = (value: unknown): value is Rec => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const TARGETS: readonly string[] = ['config', 'deliv', 'stage'];
const HREF = /^https?:\/\/\S+$/;

export function primerProblems(doc: unknown, matrix?: BuildMatrix | null): string[] {
  const out: string[] = [];
  const keys = (rec: Rec, where: string, required: readonly string[], optional: readonly string[]) => {
    for (const key of Object.keys(rec)) if (!required.includes(key) && !optional.includes(key)) out.push(`${where}: unknown key "${key}"`);
    for (const key of required) if (!(key in rec)) out.push(`${where}: missing "${key}"`);
  };
  const str = (rec: Rec, key: string, where: string, empty = false) => {
    if (!(key in rec)) return;
    if (empty ? typeof rec[key] !== 'string' : !text(rec[key])) out.push(`${where}: "${key}" must be ${empty ? 'a string' : 'non-empty text'}`);
  };
  const list = (value: unknown, where: string): Rec[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || !value.every(isRec)) { out.push(`${where} must be a list of objects`); return []; }
    return value;
  };
  if (!isRec(doc)) return ['the document is not an object'];
  keys(doc, 'document', ['version', 'title', 'lead', 'sections'], ['glance', 'help']);
  if (doc.version !== 1) out.push('document: version must be 1');
  str(doc, 'title', 'document'); str(doc, 'lead', 'document');
  list(doc.glance, 'glance').forEach((row, i) => { keys(row, `glance ${i + 1}`, ['label', 'value'], []); str(row, 'label', `glance ${i + 1}`); str(row, 'value', `glance ${i + 1}`); });
  list(doc.help, 'help').forEach((row, i) => {
    const where = `help ${i + 1}`;
    keys(row, where, ['label', 'href'], ['note']); str(row, 'label', where); str(row, 'note', where);
    if (typeof row.href !== 'string' || !HREF.test(row.href)) out.push(`${where}: "href" must be an http(s) address`);
  });
  const axes = matrix ? new Map(matrixAxes(matrix).map(axis => [axis.id, new Set(axis.values.map(value => value.code))])) : null;
  const sectionIds = new Set<string>(), itemIds = new Set<string>();
  const sections = list(doc.sections, 'sections');
  if (Array.isArray(doc.sections) && !sections.length) out.push('sections: at least one section');
  for (const section of sections) {
    const where = `section ${String(section.id)}`;
    keys(section, where, ['id', 'title', 'items'], ['note']); str(section, 'id', where); str(section, 'title', where); str(section, 'note', where);
    if (sectionIds.has(String(section.id))) out.push(`${where}: id repeated`);
    sectionIds.add(String(section.id));
    const items = list(section.items, `${where} items`);
    if (Array.isArray(section.items) && !items.length) out.push(`${where}: at least one item`);
    for (const item of items) {
      const at = `item ${String(item.id)}`;
      keys(item, at, ['id', 'tag', 'title', 'short'], ['body', 'scope', 'when', 'links']);
      str(item, 'id', at); str(item, 'title', at); str(item, 'short', at); str(item, 'body', at, true); str(item, 'scope', at);
      if (itemIds.has(String(item.id))) out.push(`${at}: id repeated`);
      itemIds.add(String(item.id));
      if (!(PRIMER_TAGS as readonly unknown[]).includes(item.tag)) out.push(`${at}: tag "${String(item.tag)}" is not one of ${PRIMER_TAGS.join(', ')}`);
      if ('when' in item) {
        if (!isRec(item.when) || !Object.keys(item.when).length) out.push(`${at}: "when" must map fields to codes`);
        else for (const [field, codes] of Object.entries(item.when)) {
          if (!Array.isArray(codes) || !codes.length || !codes.every(text)) { out.push(`${at}: when.${field} must be a list of codes`); continue; }
          const known = axes?.get(field);
          if (axes && !known) out.push(`${at}: when.${field} is not a decision-matrix field`);
          else if (known) for (const code of codes) if (!known.has(code)) out.push(`${at}: when.${field} has no option "${code}"`);
        }
      }
      list(item.links, `${at} links`).forEach((link, i) => {
        const where = `${at} link ${i + 1}`;
        keys(link, where, ['label'], ['to', 'stage', 'href']); str(link, 'label', where);
        if (('to' in link) === ('href' in link)) out.push(`${where}: give exactly one of "to" and "href"`);
        if ('href' in link && (typeof link.href !== 'string' || !HREF.test(link.href))) out.push(`${where}: "href" must be an http(s) address`);
        if ('to' in link && (typeof link.to !== 'string' || !TARGETS.includes(link.to))) out.push(`${where}: "to" must be one of ${TARGETS.join(', ')}`);
        if ((link.to === 'stage') !== ('stage' in link)) out.push(`${where}: "stage" goes with to "stage", and only there`);
        else if ('stage' in link) str(link, 'stage', where);
      });
    }
  }
  return out;
}

export function primerValid(doc: unknown, matrix?: BuildMatrix | null): doc is PrimerDocument {
  return primerProblems(doc, matrix).length === 0;
}

export function primerItemApplies(item: PrimerItem, config: Readonly<Record<string, unknown>> | null): boolean {
  if (!config || !item.when) return true;
  return Object.entries(item.when).every(([field, codes]) => codes.includes(String(config[field] ?? '')));
}

export function primerSections(doc: PrimerDocument, config: Readonly<Record<string, unknown>> | null): PrimerSection[] {
  return doc.sections
    .map(section => ({ ...section, items: section.items.filter(item => primerItemApplies(item, config)) }))
    .filter(section => section.items.length > 0);
}

export function primerParagraphs(body: string | undefined): string[] {
  return String(body || '').split(/\n\s*\n/).map(paragraph => paragraph.trim()).filter(Boolean);
}
