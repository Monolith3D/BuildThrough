import { GUIDE_FORMAT, type Guide } from '../core/guide.ts';
import { publishedParts, readList } from '../core/guide-lists.ts';
import { isObject } from './json_value.ts';

export const BEAT_MS = 500;
const BY_LINE = new Set(['parts', 'lists', 'atoms', 'carts', 'copies', 'drawn', 'stages', 'pages']);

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
  const cells = (only: unknown, where: string): void => { if (only !== undefined && !(isObject(only) && Object.values(only).every(marks => isObject(marks) && Object.values(marks).every(mark => mark === 'need' || mark === 'out')))) bad(`${where} must mark choices need or out`); };
  const { grid = {}, shifts = [] } = guide.sizes ?? {}, places = (dims: unknown): number => Array.isArray(dims) ? (dims as string[]).reduce((n, dim) => n * (grid[dim]?.length ?? 0), 1) : 0;
  shifts.forEach((tables, at) => { if (tables.length !== 3 || !tables.every(({ dims, values }) => Array.isArray(values) && values.length > 0 && values.length === places(dims) && values.every(Number.isFinite))) bad(`size step ${at} needs a table of its sizes for x, y and z`); });
  guide.parts.forEach((entry, at) => { const [key, only] = typeof entry === 'string' ? [entry] : entry; if (typeof key !== 'string' || !key) bad(`part ${at} needs a name`); cells(only, `part ${at}`); });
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
    page.order?.forEach(list => { listed(list, where); });
    const { approved } = page as { approved?: unknown };
    if (approved !== undefined && !(isObject(approved) && typeof approved.said === 'string' && approved.said.trim() && typeof approved.on === 'string' && /^\d{4}-\d\d-\d\d$/.test(approved.on) && page.order?.length)) bad(`${where} is approved without what was said, the day (2026-01-31) and the order it is about`);
    const legs = new Set((page.moves ?? []).filter(({ from, to, turn, by }) => JSON.stringify([from, by?.[0]]) !== JSON.stringify([to, by?.[1]]) || turn?.some(at => JSON.stringify(at) !== JSON.stringify(turn[0]))).flatMap(({ of, start, ms }) => publishedParts(guide, of).map(name => `${start + ms} ${name}`)));
    const ends = Math.max(0, ...(page.moves ?? []).map(({ start, ms }) => start + ms));
    if (page.moves?.length && page.ms !== BEAT_MS && page.ms !== ends && !page.drawn?.some(([, from, to]) => from !== to)) bad(`${where} takes ${page.ms} ms, its moves ${ends}: a page that moves something has a time of its own only while something drawn on it changes`);
    page.moves?.forEach((move, i) => {
      const at = `${where} move ${i}`, timed = [...Object.keys(move).filter(key => key === 'pool' || key === 'slot'), ...Object.keys(move.how ?? {}).filter(key => key === 'queue' || key === 'stagger' || key === 'order')];
      if (timed.length) bad(`${at} says when it goes (${timed.join(', ')}): name the pieces, page.order says what goes after what, the engine does the rest`);
      if (!(typeof move.ms === 'number' && move.ms > 0 && move.ms <= BEAT_MS)) bad(`${at} takes ${move.ms} ms: a move takes ${BEAT_MS} or less, a screw too, however many turns it makes`);
      if (move.start !== 0 && !(typeof move.start === 'number' && move.start > 0 && publishedParts(guide, move.of).every(name => legs.has(`${move.start} ${name}`)))) bad(`${at} starts at ${move.start} ms: a piece starts at 0, and only its own later legs follow, each when one that moves it ends`);
      listed(move.of, at);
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
  for (const { id, of, lay, standsFor, page, by } of guide.copies) {
    const where = `copy ${id}`;
    listed(of, where);
    listed(standsFor, where);
    lays(lay, where);
    if (page !== -1 && !guide.pages[page]) bad(`${where} names page ${page}, which is missing`);
    by?.forEach(([along, across, only]) => { shift(along, where); shift(across, where); cells(only, where); });
  }
  for (const { id, at } of guide.carts) for (const [page, of] of at) { listed(of, `cart ${id}`); if (!guide.pages[page]) bad(`cart ${id} names page ${page}, which is missing`); }
  for (const [of] of guide.atoms) listed(of, 'atoms');
  return problems;
}

export function readGuide(text: string, name: string): Guide {
  const doc: unknown = JSON.parse(text), problems = guideProblems(doc);
  if (problems.length) throw new Error(`${name} is not a guide: ${problems.join('; ')}`);
  return doc as Guide;
}

export const NO_GUIDE: Guide = Object.freeze({ format: GUIDE_FORMAT, rev: 0, parts: [], lists: [], atoms: [], carts: [], copies: [], drawn: [], stages: [], pages: [] });
