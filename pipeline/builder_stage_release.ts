import type { About, Guide, GuideCart, GuidePage, PageLay } from '../core/guide.ts';
import { readList, writeList } from '../core/guide-lists.ts';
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
  const idsOf = (list: number | undefined): number[] => list === undefined ? [] : readList(guide.lists[list] ?? []), nameOf = (at: number): string => { const part = guide.parts[at]; return typeof part === 'string' ? part : part?.[0] ?? ''; };
  const shown = new Set(pages.flatMap(page => [...idsOf(page.shows), ...idsOf(page.opens)]).map(nameOf)), copied = new Map(guide.copies.map(copy => ['tmpdup|' + copy.id, copy] as const));
  for (const [key, copy] of copied) if (shown.has(key)) for (const at of [...idsOf(copy.of), ...idsOf(copy.standsFor)]) shown.add(nameOf(at));
  const shownIn = (list: number | undefined): number[] => idsOf(list).filter(at => shown.has(nameOf(at))), plays = (page: GuidePage): boolean => [page.acts ?? page.moving, page.work].some(list => shownIn(list).length > 0);
  const reach = new Set(guide.pages.filter((_, at) => !stays[at]).flatMap(page => [...idsOf(page.acts ?? page.moving), ...idsOf(page.work)]).flatMap(at => { const copy = copied.get(nameOf(at)); return copy ? idsOf(copy.of) : [at]; }));
  const left: Guide = {
    ...guide, atoms: guide.atoms.filter(([of]) => shownIn(of).length), stages: guide.stages.filter((_, at) => on[at]), drawn: guide.drawn.filter(({ key }) => shown.has(key)),
    pages: pages.map(page => ({ ...page, stage: stageAt(page.stage), ...(plays(page) ? {} : { acts: page.moving }), ...(page.marks ? { marks: page.marks.map(mark => ({ ...mark, ...(mark.faces ? { faces: mark.faces.filter(face => isObject(face) && shown.has(String(face.target))) } : {}) })) } : {}) })),
    copies: [...copied].flatMap(([key, copy]) => shown.has(key) ? [{ ...copy, page: stays[copy.page] ? pageAt(copy.page) : -1 }] : []),
    carts: guide.carts.map(cart => ({ ...cart, at: cart.at.map(([page, of, inside]) => [pageAt(page), of, inside] as GuideCart['at'][number]).filter(([page, , inside], i, all) => page < pages.length && (all[i + 1]?.[0] !== page || inside !== null)) })).filter(cart => cart.at.some(([, of]) => shownIn(of).length)),
  };
  const lists = new Set<number>(), parts = new Set<number>(), shifts = new Set<number>(), note = (into: Set<number>) => (at: number): number => { into.add(at); return at; };
  renumbered(left, { list: note(lists), part: note(parts), shift: note(shifts) });
  for (const list of lists) for (const at of shownIn(list)) parts.add(at);
  const order = (used: Set<number>): { kept: number[]; now: (at: number) => number } => { const kept = [...used].sort((a, b) => a - b), at = new Map(kept.map((old, i) => [old, i])); return { kept, now: old => at.get(old) as number }; };
  const list = order(lists), part = order(parts), shift = order(shifts), partOf = (at: number): Guide['parts'][number] => guide.parts[at] as Guide['parts'][number];
  return {
    stages: guide.stages.flatMap(({ id }, at) => on[at] ? [] : [id]), reach: [...reach].sort((a, b) => a - b).map(partOf),
    guide: {
      ...renumbered(left, { list: list.now, part: part.now, shift: shift.now }), parts: part.kept.map(partOf), lists: list.kept.map(at => writeList(shownIn(at).map(part.now))),
      ...(guide.sizes && shifts.size ? { sizes: { ...guide.sizes, shifts: shift.kept.map(at => guide.sizes?.shifts[at] as NonNullable<Guide['sizes']>['shifts'][number]) } } : {}),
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
