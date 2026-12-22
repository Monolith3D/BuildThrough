import { GUIDE_FORMAT, type Guide } from '../core/guide.ts';
import { readList } from '../core/guide-lists.ts';
import { isObject } from './json_value.ts';

const BY_LINE = new Set(['parts', 'lists', 'atoms', 'hidden', 'carts', 'copies', 'drawn', 'stages', 'pages']);

export function guideText(guide: Guide): string {
  const fields = Object.entries(guide).filter(([, value]) => value !== undefined).map(([name, value]) => `${JSON.stringify(name)}: ${BY_LINE.has(name) && (value as unknown[]).length ? '[\n' + (value as unknown[]).map(row => JSON.stringify(row)).join(',\n') + '\n]' : JSON.stringify(value)}`);
  return `{\n${fields.join(',\n')}\n}\n`;
}

export function guideProblems(doc: unknown): string[] {
  if (!isObject(doc) || doc.format !== GUIDE_FORMAT) return [`format must be ${GUIDE_FORMAT}`];
  const guide = doc as unknown as Guide, problems: string[] = [], bad = (what: string): void => { if (problems.length < 20) problems.push(what); };
  for (const field of BY_LINE) if (!Array.isArray((doc as Record<string, unknown>)[field])) bad(`${field} must be a list`);
  if (problems.length) return problems;
  const listed = (at: number | undefined, where: string): void => { if (at !== undefined && !Array.isArray(guide.lists[at])) bad(`${where} names list ${at}, which is missing`); }, part = (at: number | undefined, where: string): void => { if (at !== undefined && guide.parts[at] === undefined) bad(`${where} names part ${at}, which is missing`); }, shift = (at: number | null | undefined, where: string): void => { if (at != null && !guide.sizes?.shifts[at]) bad(`${where} names size step ${at}, which is missing`); };
  const vector = (v: unknown, size: number, where: string): void => { if (v !== undefined && !(Array.isArray(v) && v.length === size && v.every(n => typeof n === 'number' && Number.isFinite(n)))) bad(`${where} must be ${size} numbers`); };
  guide.lists.forEach((list, at) => { for (const id of readList(list)) part(id, `list ${at}`); });
  const lays = (own: Guide['pages'][number]['lay'], where: string): void => { own?.forEach((lay, i) => { const at = `${where} lay ${i}`; listed(lay.of, at); vector(lay.at, 3, at); vector(lay.turn, 4, at); vector(lay.about?.at, 3, at); part(lay.about?.on, at); shift(lay.by, at); lay.aboutBy?.forEach(by => { shift(by, at); }); }); }, ids = new Set<string>();
  guide.pages.forEach(page => {
    const where = `page ${page.id}`;
    if (!page.id || ids.has(page.id)) bad(`${where} needs an id of its own`);
    ids.add(page.id);
    if (!guide.stages[page.stage]) bad(`${where} names stage ${page.stage}, which is missing`);
    if (typeof page.title !== 'string' || !(page.ms >= 0) || !(page.lead >= 0)) bad(`${where} needs a title, ms and lead`);
    for (const field of ['shows', 'moving'] as const) if (page[field] === undefined) bad(`${where} needs ${field}`);
    for (const at of [page.opens, page.shows, page.moving, page.acts, page.work, page.focus, page.cover?.focus]) listed(at, where);
    vector(page.view?.r, 4, `${where} view`);
    vector(page.cover?.view?.r, 4, `${where} cover`);
    lays(page.lay, where);
    page.moves?.forEach((move, i) => {
      const at = `${where} move ${i}`;
      listed(move.of, at);
      listed(move.how?.order, at);
      part(move.about?.on, at);
      vector(move.from, 3, at);
      vector(move.to, 3, at);
      move.turn?.forEach(turn => { vector(turn, 4, at); });
      move.by?.forEach(by => { shift(by, at); });
      if (!(move.turn ? move.about : move.from && move.to)) bad(`${at} needs from and to, or a turn about a point`);
    });
    for (const set of page.sets ?? []) listed(set.of, where);
    for (const mark of page.marks ?? []) listed(mark.of, where);
    for (const [at] of page.drawn ?? []) part(at, where);
  });
  for (const { id, of, lay, standsFor } of guide.copies) { listed(of, `copy ${id}`); listed(standsFor, `copy ${id}`); lays(lay, `copy ${id}`); }
  for (const { id, at } of guide.carts) for (const [page, of] of at) { listed(of, `cart ${id}`); if (!guide.pages[page]) bad(`cart ${id} names page ${page}, which is missing`); }
  for (const [of] of guide.atoms) listed(of, 'atoms');
  for (const { group, of } of guide.hidden) listed(of, `hidden ${group}`);
  return problems;
}

export function readGuide(text: string, name: string): Guide {
  const doc: unknown = JSON.parse(text), problems = guideProblems(doc);
  if (problems.length) throw new Error(`${name} is not a guide: ${problems.join('; ')}`);
  return doc as Guide;
}

export const NO_GUIDE: Guide = Object.freeze({ format: GUIDE_FORMAT, rev: 0, parts: [], lists: [], atoms: [], hidden: [], carts: [], copies: [], drawn: [], stages: [], pages: [] });
