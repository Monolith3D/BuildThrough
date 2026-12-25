import type { About, Guide, GuideCart, GuidePage, PageLay } from '../core/guide.ts';
import { readList, writeList } from '../core/guide-lists.ts';
import { OperationError } from '../server/errors.ts';
import { isObject } from '../server/json_value.ts';

type Dict = Record<string, unknown>;
export interface ReleasedGuide { guide: Guide; stages: string[]; reach: Guide['parts'] }

export function stageReleased(settings: Dict | null | undefined, project: string, stageId: string): boolean {
  const all = settings?.stageReleases, own = isObject(all) ? all[project] : null;
  return isObject(own) && own[stageId] === true;
}

interface Numbers { list: (at: number) => number; part: (at: number) => number; shift: (at: number) => number }
function renumbered(guide: Guide, { list, part, shift }: Numbers): Omit<Guide, 'parts' | 'lists' | 'sizes'> {
  const by = <T extends (number | null)[]>(edges: T): T => edges.map(at => at === null ? null : shift(at)) as T;
  const about = (own: About): About => ({ ...own, ...(own.on === undefined ? {} : { on: part(own.on) }) });
  const lay = (own: PageLay): PageLay => ({ ...own, of: list(own.of), ...(own.about ? { about: about(own.about) } : {}), ...(own.by === undefined ? {} : { by: shift(own.by) }), ...(own.aboutBy ? { aboutBy: by(own.aboutBy) } : {}) });
  const pageOf = (page: GuidePage): GuidePage => ({
    ...page, shows: list(page.shows), moving: list(page.moving), ...(page.opens === undefined ? {} : { opens: list(page.opens) }), ...(page.acts === undefined ? {} : { acts: list(page.acts) }), ...(page.work === undefined ? {} : { work: list(page.work) }),
    ...(page.focus === undefined ? {} : { focus: list(page.focus) }), ...(page.cover?.focus === undefined ? {} : { cover: { ...page.cover, focus: list(page.cover.focus) } }), ...(page.lay ? { lay: page.lay.map(lay) } : {}),
    ...(page.moves ? { moves: page.moves.map(move => ({ ...move, of: list(move.of), ...(move.about ? { about: about(move.about) } : {}), ...(move.by ? { by: by(move.by) } : {}), ...(move.how?.order === undefined ? {} : { how: { ...move.how, order: list(move.how.order) } }) })) } : {}),
    ...(page.sets ? { sets: page.sets.map(set => ({ ...set, of: list(set.of) })) } : {}), ...(page.marks ? { marks: page.marks.map(mark => ({ ...mark, of: list(mark.of) })) } : {}),
    ...(page.drawn ? { drawn: page.drawn.map(([at, ...states]) => [part(at), ...states] as NonNullable<GuidePage['drawn']>[number]) } : {}),
  });
  const { parts: _parts, lists: _lists, sizes: _sizes, ...rest } = guide;
  return {
    ...rest, atoms: guide.atoms.map(([of, name]) => [list(of), name]),
    carts: guide.carts.map(cart => ({ ...cart, at: cart.at.map(([page, of, inside]) => [page, list(of), inside]) })), pages: guide.pages.map(pageOf),
    copies: guide.copies.map(copy => ({ ...copy, of: list(copy.of), ...(copy.lay ? { lay: copy.lay.map(lay) } : {}), ...(copy.by ? { by: copy.by.map(([along, across, ...only]) => [...by([along, across]), ...only] as NonNullable<typeof copy.by>[number]) } : {}), ...(copy.standsFor === undefined ? {} : { standsFor: list(copy.standsFor) }) })),
  };
}

const counted = (kept: readonly boolean[]): ((at: number) => number) => {
  let next = 0;
  const now = kept.map(stays => stays ? next++ : next);
  return at => now[at] ?? next;
};

export function releaseStages(guide: Guide, released: (stageId: string) => boolean): ReleasedGuide {
  const on = guide.stages.map(({ id }) => released(id)), stays = guide.pages.map(({ stage }) => on[stage] === true), stageAt = counted(on), pageAt = counted(stays), pages = guide.pages.filter((_, at) => stays[at]);
  if (on.every(Boolean)) return { guide, stages: [], reach: [] };
  const partOf = (at: number): Guide['parts'][number] => guide.parts[at] as Guide['parts'][number], nameOf = (at: number): string => { const part = partOf(at); return typeof part === 'string' ? part : part[0]; };
  const idsOf = (list: number | undefined): number[] => list === undefined ? [] : readList(guide.lists[list] ?? []), namesOf = (list: number | undefined): string[] => idsOf(list).map(nameOf), decides = (page: GuidePage): number[] => [...idsOf(page.acts ?? page.moving), ...idsOf(page.work)];
  const shown = new Set(pages.flatMap(page => [...namesOf(page.shows), ...namesOf(page.opens)])), copied = new Map(guide.copies.map(copy => ['tmpdup|' + copy.id, copy] as const));
  const ours = new Set([...shown, ...[...copied].flatMap(([key, copy]) => shown.has(key) ? [...namesOf(copy.of), ...namesOf(copy.standsFor)] : [])]), oursIn = (list: number): number[] => idsOf(list).filter(at => ours.has(nameOf(at)));
  for (const page of pages) for (const at of decides(page)) if (!ours.has(nameOf(at))) {
    const from = guide.pages.find((other, i) => !stays[i] && namesOf(other.shows).includes(nameOf(at)))?.stage ?? on.indexOf(false);
    throw new OperationError(`the stage "${guide.stages[from]?.label ?? ''}" cannot be left out: in some builds the page "${page.title}" (${page.id}) of a released stage may play only with its parts`);
  }
  const reach = new Set(guide.pages.filter((_, at) => !stays[at]).flatMap(decides).flatMap(at => { const copy = copied.get(nameOf(at)); return copy ? idsOf(copy.of) : [at]; }));
  const left = <T extends { of: number; about?: About }>(rows: readonly T[]): T[] => rows.flatMap(row => !oursIn(row.of).length ? [] : row.about?.on === undefined || ours.has(nameOf(row.about.on)) ? [row] : [{ ...row, about: { at: row.about.at } }]);
  const pageOf = (page: GuidePage): GuidePage => {
    const { lay, moves, sets, marks, drawn } = page;
    return { ...page, stage: stageAt(page.stage), ...(lay ? { lay: left(lay) } : {}), ...(moves ? { moves: left(moves) } : {}), ...(sets ? { sets: left(sets) } : {}), ...(drawn ? { drawn: drawn.filter(([at]) => ours.has(nameOf(at))) } : {}),
      ...(marks ? { marks: left(marks).map(mark => mark.faces ? { ...mark, faces: mark.faces.filter(face => isObject(face) && ours.has(String(face.target))) } : mark) } : {}) };
  };
  const entries = (cart: GuideCart): GuideCart => ({ ...cart, at: cart.at.flatMap(([page, of, inside]): GuideCart['at'] => pageAt(page) < pages.length && (oursIn(of).length || !idsOf(of).length) ? [[pageAt(page), of, inside]] : []).filter(([page, , inside], i, all) => all[i + 1]?.[0] !== page || inside !== null) });
  const ships = ({ at }: GuideCart): boolean => at.some(([page, of]) => stays[page] && namesOf(of).some(name => shown.has(name))) || at.every(([page, of]) => pageAt(page) >= pages.length || namesOf(of).every(name => shown.has(name)));
  const filled = ({ at }: GuideCart): boolean => at.some(([, of]) => idsOf(of).length), units = guide.carts.filter(ships).map(entries).filter(filled), named = new Set(units.map(({ id }) => id));
  const into = new Set(units.flatMap(({ at }) => at.map(([, , inside]) => inside))), holders = guide.carts.filter(({ id }) => into.has(id) && !named.has(id)).map(entries).filter(filled), idOf = new Map([...[...named].map(id => [id, id] as const), ...holders.map(({ id }, i) => [id, `unit ${i + 1}`] as const)]);
  const kept: Guide = {
    ...guide, atoms: guide.atoms.filter(([of]) => namesOf(of).some(name => shown.has(name))), stages: guide.stages.filter((_, at) => on[at]), pages: pages.map(pageOf),
    carts: [...units, ...holders.map(({ id, at }) => ({ id: idOf.get(id) as string, at }))].map(cart => ({ ...cart, at: cart.at.map(([page, of, inside]) => [page, of, idOf.get(inside ?? '') ?? null]) })),
    drawn: guide.drawn.flatMap(thing => ours.has(thing.key) ? [thing.represents ? { ...thing, represents: thing.represents.filter(name => ours.has(name)) } : thing] : []),
    copies: [...copied].flatMap(([key, copy]) => shown.has(key) ? [{ ...copy, page: stays[copy.page] ? pageAt(copy.page) : -1, ...(copy.lay ? { lay: left(copy.lay) } : {}), ...(copy.destinations ? { destinations: copy.destinations.filter(({ source }) => ours.has(source)) } : {}) }] : []),
  };
  const lists = new Set<number>(), parts = new Set<number>(), shifts = new Set<number>(), note = (into: Set<number>) => (at: number): number => { into.add(at); return at; };
  renumbered(kept, { list: note(lists), part: note(parts), shift: note(shifts) });
  for (const list of lists) for (const at of oursIn(list)) parts.add(at);
  const order = (used: Set<number>): { used: number[]; now: (at: number) => number } => { const all = [...used].sort((a, b) => a - b), at = new Map(all.map((old, i) => [old, i])); return { used: all, now: old => at.get(old) as number }; };
  const list = order(lists), part = order(parts), shift = order(shifts);
  return {
    stages: guide.stages.flatMap(({ id }, at) => on[at] ? [] : [id]), reach: [...reach].sort((a, b) => a - b).map(partOf),
    guide: {
      ...renumbered(kept, { list: list.now, part: part.now, shift: shift.now }), parts: part.used.map(partOf), lists: list.used.map(at => writeList(oursIn(at).map(part.now))),
      ...(guide.sizes && shifts.size ? { sizes: { ...guide.sizes, shifts: shift.used.map(at => guide.sizes?.shifts[at] as NonNullable<Guide['sizes']>['shifts'][number]) } } : {}),
    },
  };
}

export function applyToBundleSettings(settings: Dict, reach: Readonly<Record<string, Guide['parts']>>): Dict {
  delete settings.stageReleases;
  delete settings.unreleasedParts;
  const parts = Object.entries(reach).filter(([, own]) => own.length);
  if (parts.length) settings.unreleasedParts = Object.fromEntries(parts);
  return settings;
}
