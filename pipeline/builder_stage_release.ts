import { readList, writeList, type About, type Guide, type GuidePage, type PageLay } from '../core/guide.ts';
import { isObject } from '../server/json_value.ts';

type Dict = Record<string, unknown>;
const COPY = 'tmpdup|';
const nameOf = (part: Guide['parts'][number] | undefined): string => typeof part === 'string' ? part : part?.[0] ?? '';
const partsOf = (guide: Guide, lists: readonly (number | undefined)[]): string[] => lists.flatMap(list => list === undefined ? [] : readList(guide.lists[list] ?? []).map(at => nameOf(guide.parts[at])));
export interface ReleasedGuide {
  guide: Guide;
  stages: string[];
  heldBack: Record<string, string>;
  reach: Guide['parts'];
}

export function stageReleased(settings: Dict | null | undefined, project: string, stageId: string): boolean {
  const all = settings?.stageReleases, own = isObject(all) ? all[project] : null;
  return isObject(own) && own[stageId] === true;
}

function stagesToLeaveOut(guide: Guide, released: (stageId: string) => boolean): { off: Set<number>; heldBack: Record<string, string> } {
  const off = new Set(guide.stages.flatMap(({ id }, at) => released(id) ? [] : [at])), heldBack: Record<string, string> = {};
  const stageOf = (page: number): number => guide.pages[page]?.stage ?? -1, label = (stage: number): string => { const own = guide.stages[stage]; return own ? `${own.label} (${own.id})` : ''; };
  const drawnIn = new Map([...guide.drawn.map(({ key, stage }) => [key, stage] as const), ...guide.copies.map(({ id, stage }) => [COPY + id, stage] as const)]);
  const shown = guide.stages.map((_, at) => new Set([...guide.pages.filter(({ stage }) => stage === at).flatMap(page => partsOf(guide, [page.shows, page.opens])), ...guide.copies.flatMap(({ stage, clip }) => stage === at && clip ? [clip] : [])].filter(key => drawnIn.has(key))));
  const carts = guide.carts.map(cart => {
    const around = guide.carts.flatMap(other => other.at.flatMap(([page, , inside], i) => inside === cart.id || other.at[i - 1]?.[2] === cart.id ? [page] : []));
    const shown = guide.pages.flatMap(({ stage, sets, moves }) => sets?.some(set => set.id === cart.id) || moves?.some(move => move.cart === cart.id || move.slot === cart.id) ? [stage] : []);
    return { name: cart.name ?? cart.id, changes: cart.at.map(([page]) => stageOf(page)), stages: new Set([...cart.at.map(([page]) => stageOf(page)), ...around.map(stageOf), ...shown]) };
  });
  const hold = (stage: number, reason: string): void => { off.add(stage); heldBack[guide.stages[stage]?.id ?? ''] = reason; };
  for (let size = -1; size !== off.size;) {
    size = off.size;
    shown.forEach((keys, stage) => {
      const owner = off.has(stage) ? undefined : [...keys].map(key => drawnIn.get(key) as number).find(at => off.has(at));
      if (owner !== undefined) hold(stage, `it shows what ${label(owner)} draws first`);
    });
    for (const { name, changes, stages } of carts) {
      const first = changes.find(stage => off.has(stage));
      for (const stage of stages) if (first !== undefined && stage > first && !off.has(stage)) hold(stage, `it uses cart ${name}, which ${label(first)} changes first`);
    }
  }
  return { off, heldBack };
}

interface Numbers { list: (at: number) => number; part: (at: number) => number; shift: (at: number) => number }
function renumbered(guide: Guide, { list, part, shift }: Numbers): Omit<Guide, 'parts' | 'lists' | 'shifts'> {
  const by = <T extends (number | null)[]>(edges: T): T => edges.map(at => at === null ? null : shift(at)) as T;
  const about = (own: About): About => ({ ...own, ...(own.on === undefined ? {} : { on: part(own.on) }) });
  const lay = (own: PageLay): PageLay => ({ ...own, of: list(own.of), ...(own.about ? { about: about(own.about) } : {}), ...(own.by === undefined ? {} : { by: shift(own.by) }), ...(own.aboutBy === undefined ? {} : { aboutBy: shift(own.aboutBy) }) });
  const pageOf = (page: GuidePage): GuidePage => ({
    ...page, shows: list(page.shows), moving: list(page.moving), ...(page.opens === undefined ? {} : { opens: list(page.opens) }), ...(page.acts === undefined ? {} : { acts: list(page.acts) }), ...(page.work === undefined ? {} : { work: list(page.work) }),
    ...(page.focus === undefined ? {} : { focus: list(page.focus) }), ...(page.cover?.focus === undefined ? {} : { cover: { ...page.cover, focus: list(page.cover.focus) } }), ...(page.lay ? { lay: page.lay.map(lay) } : {}),
    ...(page.moves ? { moves: page.moves.map(move => ({ ...move, of: list(move.of), ...(move.about ? { about: about(move.about) } : {}), ...(move.by ? { by: by(move.by) } : {}), ...(move.how?.order === undefined ? {} : { how: { ...move.how, order: list(move.how.order) } }) })) } : {}),
    ...(page.sets ? { sets: page.sets.map(set => ({ ...set, of: list(set.of) })) } : {}), ...(page.marks ? { marks: page.marks.map(mark => ({ ...mark, of: list(mark.of) })) } : {}),
    ...(page.drawn ? { drawn: page.drawn.map(([at, ...states]) => [part(at), ...states] as NonNullable<GuidePage['drawn']>[number]) } : {}),
  });
  const { parts: _parts, lists: _lists, shifts: _shifts, ...rest } = guide;
  return {
    ...rest, atoms: guide.atoms.map(([of, name]) => [list(of), name]), hidden: guide.hidden.map(own => ({ ...own, of: list(own.of) })), ...(guide.unlisted === undefined ? {} : { unlisted: list(guide.unlisted) }),
    carts: guide.carts.map(cart => ({ ...cart, at: cart.at.map(([page, of, inside]) => [page, list(of), inside]) })), stages: guide.stages.map(stage => ({ ...stage, entry: list(stage.entry) })), pages: guide.pages.map(pageOf),
    copies: guide.copies.map(copy => ({ ...copy, of: list(copy.of), ...(copy.lay ? { lay: copy.lay.map(lay) } : {}), ...(copy.by ? { by: by(copy.by) } : {}), ...(copy.standsFor === undefined ? {} : { standsFor: list(copy.standsFor) }) })),
  };
}

export function releaseStages(guide: Guide, released: (stageId: string) => boolean): ReleasedGuide {
  const { off, heldBack } = stagesToLeaveOut(guide, released);
  if (!off.size) return { guide, stages: [], heldBack, reach: [] };
  const copied = new Map(guide.copies.map(({ id, of }) => [COPY + id, of])), idsOf = (list: number | undefined): number[] => list === undefined ? [] : readList(guide.lists[list] ?? []);
  const reach = new Set(guide.pages.filter(page => off.has(page.stage)).flatMap(page => [...idsOf(page.acts ?? page.moving), ...idsOf(page.work)]).flatMap(at => { const of = copied.get(nameOf(guide.parts[at])); return of === undefined ? [at] : idsOf(of); }));
  const gone = new Set([...guide.copies.filter(copy => off.has(copy.stage)).map(copy => COPY + copy.id), ...guide.drawn.filter(object => off.has(object.stage)).map(object => object.key)]), stays = (at: number): boolean => !gone.has(nameOf(guide.parts[at]));
  const stageAt = new Map(guide.stages.flatMap((_, at) => off.has(at) ? [] : [at]).map((old, at) => [old, at])), pageAt = new Map(guide.pages.flatMap((page, at) => off.has(page.stage) ? [] : [at]).map((old, at) => [old, at]));
  const stage = <T extends { stage: number }>(own: T): T[] => { const at = stageAt.get(own.stage); return at === undefined ? [] : [{ ...own, stage: at }]; };
  const left: Guide = {
    ...guide, stages: guide.stages.filter((_, at) => !off.has(at)), drawn: guide.drawn.flatMap(stage), copies: guide.copies.flatMap(stage).map(copy => ({ ...copy, page: pageAt.get(copy.page) ?? 0 })),
    pages: guide.pages.flatMap(stage).map(page => page.drawn ? { ...page, drawn: page.drawn.filter(([at]) => stays(at)) } : page),
    carts: guide.carts.map(cart => ({ ...cart, at: cart.at.flatMap(([page, of, inside]) => { const at = pageAt.get(page); return at === undefined ? [] : [[at, of, inside] as [number, number, string | null]]; }) })).filter(cart => cart.at.length),
  };
  const lists = new Set<number>(), parts = new Set<number>(), shifts = new Set<number>(), note = (into: Set<number>) => (at: number): number => { into.add(at); return at; };
  renumbered(left, { list: note(lists), part: note(parts), shift: note(shifts) });
  for (const list of lists) for (const at of readList(guide.lists[list] ?? [])) if (stays(at)) parts.add(at);
  const order = (used: Set<number>): { kept: number[]; now: (at: number) => number } => { const kept = [...used].sort((a, b) => a - b), at = new Map(kept.map((old, i) => [old, i])); return { kept, now: old => at.get(old) as number }; };
  const list = order(lists), part = order(parts), shift = order(shifts);
  return {
    stages: [...off].sort((a, b) => a - b).map(at => guide.stages[at]?.id ?? ''), heldBack, reach: [...reach].sort((a, b) => a - b).map(at => guide.parts[at] as Guide['parts'][number]),
    guide: {
      ...renumbered(left, { list: list.now, part: part.now, shift: shift.now }), parts: part.kept.map(at => guide.parts[at] as Guide['parts'][number]),
      lists: list.kept.map(at => writeList(readList(guide.lists[at] ?? []).filter(stays).map(part.now))), ...(shifts.size ? { shifts: shift.kept.map(at => guide.shifts?.[at] ?? {}) } : {}),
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

export const releaseReport = (name: string, { stages, heldBack }: ReleasedGuide): string[] => stages.map(id => heldBack[id] ? `${name}: ${id} held back because ${heldBack[id]}` : `${name}: ${id} not released`);
