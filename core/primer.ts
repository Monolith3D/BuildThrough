import { matrixAxes, type BuildMatrix } from './build-lanes.ts';
import { isRecord } from './doc-check.ts';

export const PRIMER_TAGS = ['Decide', 'Buy', 'Print', 'Check', 'Know'] as const;
export type PrimerTag = (typeof PRIMER_TAGS)[number];
export type PrimerTarget = 'config' | 'deliv' | 'stage';
export interface PrimerLink {
  label: string;
  to?: PrimerTarget;
  stage?: string;
  href?: string
}
export interface PrimerItem {
  id: string;
  tag: PrimerTag;
  title: string;
  short: string;
  body?: string;
  scope?: string;
  when?: Record<string, string[]>;
  links?: PrimerLink[]
}
export interface PrimerSection {
  id: string;
  title: string;
  note?: string;
  items: PrimerItem[]
}
export interface PrimerGlance {
  label: string;
  value: string;
  scope?: string;
  when?: Record<string, string[]>
}
export interface PrimerDocument {
  version: 1;
  title: string;
  lead: string;
  sections: PrimerSection[];
  glance?: PrimerGlance[];
  help?: { label: string; note?: string; href: string }[];
}

type Rec = Record<string, unknown>;
const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const TARGETS: readonly string[] = ['config', 'deliv', 'stage'], HREF = /^https?:\/\/\S+$/;

export function primerProblems(doc: unknown, matrix?: BuildMatrix | null): string[] {
  if (!isRecord(doc)) return ['the document is not an object'];
  const out: string[] = [];
  const keys = (rec: Rec, where: string, required: readonly string[], optional: readonly string[] = []) => {
    for (const key of Object.keys(rec)) if (!required.includes(key) && !optional.includes(key)) out.push(`${where}: unknown key "${key}"`);
    for (const key of required) if (!(key in rec)) out.push(`${where}: missing "${key}"`);
  };
  const str = (rec: Rec, where: string, names: readonly string[], empty = false) => {
    for (const key of names) if (key in rec && (empty ? typeof rec[key] !== 'string' : !text(rec[key]))) out.push(`${where}: "${key}" must be ${empty ? 'a string' : 'non-empty text'}`);
  };
  const list = (value: unknown, where: string): Rec[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || !value.every(isRecord)) {
      out.push(`${where} must be a list of objects`);
      return [];
    }
    return value;
  };
  const axes = matrix ? new Map(matrixAxes(matrix).map(a => [a.id, new Set(a.values.map(v => v.code))])) : null;
  const when = (rec: Rec, at: string) => {
    if (!('when' in rec)) return;
    if (!isRecord(rec.when) || !Object.keys(rec.when).length) out.push(`${at}: "when" must map fields to codes`);
    else for (const [field, codes] of Object.entries(rec.when)) {
      if (!Array.isArray(codes) || !codes.length || !codes.every(text)) {
        out.push(`${at}: when.${field} must be a list of codes`);
        continue;
      }
      const known = axes?.get(field);
      if (axes && !known) out.push(`${at}: when.${field} is not a decision-matrix field`);
      else if (known) for (const code of codes) if (!known.has(code)) out.push(`${at}: when.${field} has no option "${code}"`);
    }
  };
  keys(doc, 'document', ['version', 'title', 'lead', 'sections'], ['glance', 'help']);
  if (doc.version !== 1) out.push('document: version must be 1');
  str(doc, 'document', ['title', 'lead']);
  list(doc.glance, 'glance').forEach((row, i) => {
    const w = `glance ${i + 1}`;
    keys(row, w, ['label', 'value'], ['scope', 'when']);
    str(row, w, ['label', 'value', 'scope']);
    when(row, w);
  });
  list(doc.help, 'help').forEach((row, i) => {
    const w = `help ${i + 1}`;
    keys(row, w, ['label', 'href'], ['note']);
    str(row, w, ['label', 'note']);
    if (typeof row.href !== 'string' || !HREF.test(row.href)) out.push(`${w}: "href" must be an http(s) address`);
  });
  const sectionIds = new Set<string>();
  const itemIds = new Set<string>();
  const sections = list(doc.sections, 'sections');
  if (Array.isArray(doc.sections) && !sections.length) out.push('sections: at least one section');
  for (const section of sections) {
    const where = `section ${String(section.id)}`;
    keys(section, where, ['id', 'title', 'items'], ['note']);
    str(section, where, ['id', 'title', 'note']);
    if (sectionIds.has(String(section.id))) out.push(`${where}: id repeated`);
    sectionIds.add(String(section.id));
    const items = list(section.items, `${where} items`);
    if (Array.isArray(section.items) && !items.length) out.push(`${where}: at least one item`);
    for (const item of items) {
      const at = `item ${String(item.id)}`;
      keys(item, at, ['id', 'tag', 'title', 'short'], ['body', 'scope', 'when', 'links']);
      str(item, at, ['id', 'title', 'short', 'scope']);
      str(item, at, ['body'], true);
      if (itemIds.has(String(item.id))) out.push(`${at}: id repeated`);
      itemIds.add(String(item.id));
      if (!(PRIMER_TAGS as readonly unknown[]).includes(item.tag)) out.push(`${at}: tag "${String(item.tag)}" is not one of ${PRIMER_TAGS.join(', ')}`);
      when(item, at);
      list(item.links, `${at} links`).forEach((link, i) => {
        const w = `${at} link ${i + 1}`;
        keys(link, w, ['label'], ['to', 'stage', 'href']);
        str(link, w, ['label']);
        if (('to' in link) === ('href' in link)) out.push(`${w}: give exactly one of "to" and "href"`);
        if ('href' in link && (typeof link.href !== 'string' || !HREF.test(link.href))) out.push(`${w}: "href" must be an http(s) address`);
        if ('to' in link && (typeof link.to !== 'string' || !TARGETS.includes(link.to))) out.push(`${w}: "to" must be one of ${TARGETS.join(', ')}`);
        if ((link.to === 'stage') !== ('stage' in link)) out.push(`${w}: "stage" goes with to "stage", and only there`);
        else if ('stage' in link) str(link, w, ['stage']);
      });
    }
  }
  return out;
}

export const primerApplies = ({ when }: { when?: Record<string, string[]> }, config: Readonly<Record<string, unknown>> | null): boolean =>
  !config || !when || Object.entries(when).every(([field, codes]) => codes.includes(String(config[field] ?? '')));
export const primerGlance = (doc: PrimerDocument, config: Readonly<Record<string, unknown>> | null): PrimerGlance[] => (doc.glance ?? []).filter(row => primerApplies(row, config));
export const primerSections = (doc: PrimerDocument, config: Readonly<Record<string, unknown>> | null): PrimerSection[] =>
  doc.sections.map(s => ({ ...s, items: s.items.filter(item => primerApplies(item, config)) })).filter(s => s.items.length > 0);
export const primerParagraphs = (body: string | undefined): string[] => String(body || '').split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
