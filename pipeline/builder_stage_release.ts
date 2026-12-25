import { builtParts, cellSelected, type MatrixRow } from '../core/matrix-selection-domain.ts';
import type { MatrixDocument } from '../core/matrix-document.ts';
import type { About, Cells, Guide, GuideCart, GuidePage, PageLay } from '../core/guide.ts';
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

type Rows = Pick<MatrixDocument, 'axes' | 'rows'>;
const BUILD = 'build';
function buildsOfParts({ axes, rows }: Rows): (part: Guide['parts'][number]) => string[] {
  const rowsOf = new Map<string, MatrixRow[]>();
  for (const row of rows) if (row.kind !== 'option') for (const id of [...builtParts(row).map(own => 'occ|' + own), ...row.smartObjects ?? []]) rowsOf.set(id, [...rowsOf.get(id) ?? [], row]);
  return part => {
    const [key, cells = {}] = typeof part === 'string' ? [part] : part;
    const builds = rowsOf.get(key)?.map(row => Object.fromEntries(axes.flatMap(({ id, values }) => { const open = values.filter(({ code }) => cellSelected(cells[id], code) && cellSelected(row.cells?.[id], code)); return open.length === values.length ? [] : [[id, Object.fromEntries(open.map(({ code }) => [code, 'need']))]]; }))) ?? [cells];
    return builds.filter(marks => Object.values(marks).every(codes => Object.keys(codes).length)).map(marks => JSON.stringify(marks));
  };
}

const into = <K, V>(map: Map<K, V>, key: K, make: () => V): V => { const own = map.get(key) ?? make(); map.set(key, own); return own; };

export function releaseStages(guide: Guide, released: (stageId: string) => boolean, matrix: Rows = { axes: [], rows: [] }): ReleasedGuide {
  const on = guide.stages.map(({ id }) => released(id)), stays = guide.pages.map(({ stage }) => on[stage] === true), stageAt = counted(on), pageAt = counted(stays), pages = guide.pages.filter((_, at) => stays[at]);
  if (on.every(Boolean)) return { guide, stages: [], reach: [] };
  const allParts = [...guide.parts], allLists = [...guide.lists], partOf = (at: number): Guide['parts'][number] => allParts[at] as Guide['parts'][number], nameOf = (at: number): string => { const part = partOf(at); return typeof part === 'string' ? part : part[0]; };
  const idsOf = (list: number | undefined): number[] => list === undefined ? [] : readList(allLists[list] ?? []), namesOf = (list: number | undefined): string[] => idsOf(list).map(nameOf);
  const shown = new Set(pages.flatMap(page => [...namesOf(page.shows), ...namesOf(page.opens)])), copied = new Map(guide.copies.map(copy => ['tmpdup|' + copy.id, copy] as const));
  const ours = new Set([...shown, BUILD, ...[...copied].flatMap(([key, copy]) => shown.has(key) ? [...namesOf(copy.of), ...namesOf(copy.standsFor), ...(copy.destinations ?? []).map(({ target }) => target)] : [])]);
  const cut = new Map<number, number[]>(), oursIn = (list: number | undefined): number[] => list === undefined ? [] : into(cut, list, () => idsOf(list).filter(at => ours.has(nameOf(at)))), left = <T extends { of: number; about?: About }>(rows: readonly T[]): T[] =>
    rows.flatMap(row => !oursIn(row.of).length ? [] : row.about?.on === undefined || ours.has(nameOf(row.about.on)) ? [row] : [{ ...row, about: { at: row.about.at } }]);
  const reach = new Set(guide.pages.filter((_, at) => !stays[at]).flatMap(page => [...idsOf(page.acts ?? page.moving), ...idsOf(page.work)]).flatMap(at => { const copy = copied.get(nameOf(at)); return copy ? idsOf(copy.of) : [at]; }));
  const known = new Map<number, string[]>(), markers = new Map<string, number>();
  const tell = buildsOfParts(matrix), buildsOf = (at: number): string[] => into(known, at, () => tell(partOf(at)));
  const workOf = (page: GuidePage): number | undefined => {
    const decide = [...idsOf(page.acts ?? page.moving), ...idsOf(page.work)], told = new Set(decide.filter(at => ours.has(nameOf(at))).flatMap(buildsOf)), gone = told.has('{}') ? [] : [...new Set(decide.filter(at => !ours.has(nameOf(at))).flatMap(buildsOf))].filter(cells => !told.has(cells));
    return gone.length ? allLists.push(writeList([...oursIn(page.work), ...gone.map(cells => into(markers, cells, () => allParts.push([BUILD, JSON.parse(cells) as Cells]) - 1))].sort((a, b) => a - b))) - 1 : page.work;
  };
  const pageOf = (page: GuidePage): GuidePage => {
    const { lay, moves, sets, marks, drawn } = page, work = workOf(page);
    return { ...page, stage: stageAt(page.stage), ...(work === undefined ? {} : { work }), ...(lay ? { lay: left(lay) } : {}), ...(moves ? { moves: left(moves) } : {}), ...(sets ? { sets: left(sets) } : {}), ...(drawn ? { drawn: drawn.filter(([at]) => ours.has(nameOf(at))) } : {}),
      ...(marks ? { marks: left(marks).map(mark => mark.faces ? { ...mark, faces: mark.faces.filter(face => isObject(face) && ours.has(String(face.target))) } : mark) } : {}) };
  };
  const seen = new Map<number, Set<string>>(), onPage = ({ shows }: GuidePage): Set<string> => into(seen, shows, () => new Set(namesOf(shows)));
  const units = new Set(guide.carts.flatMap(({ id, at }) => at.some(([from, of], i) => {
    if (stays[from] || !oursIn(of).length) return oursIn(of).length > 0;
    const names = namesOf(of);
    return guide.pages.slice(from, at[i + 1]?.[0]).some((page, n) => stays[from + n] && names.every(name => onPage(page).has(name)));
  }) ? [id] : []));
  const holders = [...new Set(guide.carts.flatMap(({ id, at }) => units.has(id) ? at.flatMap(([, , inside]) => inside === null || units.has(inside) ? [] : [inside]) : []))], idOf = (id: string): string | null => units.has(id) ? id : holders.includes(id) ? `unit ${holders.indexOf(id) + 1}` : null;
  const carts = guide.carts.flatMap((cart): GuideCart[] => {
    const id = idOf(cart.id), at = cart.at.flatMap(([page, of, inside]): GuideCart['at'] => pageAt(page) < pages.length && (oursIn(of).length || !idsOf(of).length) ? [[pageAt(page), of, inside && idOf(inside)]] : []).filter(([page, , inside], i, all) => all[i + 1]?.[0] !== page || inside !== null);
    return id === null || !at.some(([, of]) => idsOf(of).length) ? [] : [units.has(cart.id) ? { ...cart, at } : { id, at }];
  });
  const kept: Guide = {
    ...guide, atoms: guide.atoms.filter(([of]) => namesOf(of).some(name => shown.has(name))), stages: guide.stages.filter((_, at) => on[at]), pages: pages.map(pageOf), carts,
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
