import type { GizmoFace } from './gizmo-views.js';
import { markList, readList } from './guide-lists.js';
import type { ScrewThread } from './motion-progress.js';
import { cellsSelected, type MatrixConfig } from './matrix-selection-domain.js';
import { sizeTableAt, type Box3, type SizeTable } from './size-recipe.js';

export const GUIDE_FORMAT = 'buildthrough-guide-v1';

export type Vec = [number, number, number];
export type Quat = [number, number, number, number];
export type Cells = Record<string, Record<string, 'need' | 'out'>>;

export interface About { at: Vec; on?: number; point?: Vec }
export interface PageLay { of: number; at?: Vec; turn?: Quat; about?: About; by?: number; aboutBy?: [at: number | null, point: number | null] }
export interface MoveHow {
  screw?: true;
  thread?: ScrewThread;
  ease?: 'linear' | 'smooth' | 'screw';
  feed?: true;
  gap?: number;
}
export interface PageMove {
  of: number;
  start: number;
  ms: number;
  from?: Vec;
  to?: Vec;
  turn?: [Quat, Quat] | [Quat, Quat, Quat];
  about?: About;
  by?: [number | null, number | null, number | null, number | null];
  how?: MoveHow;
  cart?: string;
  name?: string;
  owner?: string;
}
export interface PageMark { id?: string; of: number; faces?: unknown[] }
export interface PageSet { id: string; of: number; name?: string; cart?: true }
export interface PageView { r: Quat; f?: number; z?: number; projection?: 'orthographic' }
export interface GuidePage {
  id: string;
  stage: number;
  title: string;
  text?: string;
  follows?: true;
  look?: true;
  ms: number;
  lead: number;
  opens?: number;
  shows: number;
  lay?: PageLay[];
  moves?: PageMove[];
  sets?: PageSet[];
  moving: number;
  order?: number[];
  acts?: number;
  work?: number;
  marks?: PageMark[];
  drawn?: [part: number, from: string, to: string, start?: number, ms?: number][];
  view?: PageView;
  focus?: number;
  keyed?: true;
  rests?: GizmoFace;
  tile?: true | 'else';
  cover?: { view?: PageView; focus?: number };
  approved?: { said: string; on: string };
}
export interface GuideStage { id: string; label: string; phase?: string; graph?: true }
export interface GuideCart { id: string; name?: string; unit?: true; at: [page: number, of: number, inside: string | null][] }
export interface GuideCopy {
  id: string;
  of: number;
  lay?: PageLay[];
  name?: string;
  title?: string;
  page: number;
  copies: number;
  offset: Vec;
  columns?: number;
  rowOffset?: Vec;
  slot?: number;
  by?: [offset: number | null, rowOffset: number | null, only?: Cells][];
  destinations?: { source: string; target: string }[];
  standsFor?: number;
  context?: true;
}
export interface DrawnThing {
  key: string;
  id: string;
  kind: string;
  descriptor: string;
  initialState: string;
  role?: 'build' | 'narration';
  represents?: string[];
}

export interface Guide {
  format: typeof GUIDE_FORMAT;
  rev: number;
  dataset?: string;
  parts: (string | [part: string, cells: Cells])[];
  lists: number[][];
  sizes?: { grid: Record<string, number[]>; shifts: [SizeTable, SizeTable, SizeTable][] };
  atoms: [of: number, name: string][];
  carts: GuideCart[];
  copies: GuideCopy[];
  drawn: DrawnThing[];
  stages: GuideStage[];
  pages: GuidePage[];
}

export interface GuideBuild {
  quantities?: ReadonlyMap<string, number> | undefined;
  guided?: boolean;
  has: (part: string) => boolean;
  config: MatrixConfig;
  size?: Readonly<Record<string, number>> | null | undefined;
  spot?: ((part: string, point: Vec) => readonly number[] | null) | undefined;
  grown?: ((part: string) => Box3 | null) | undefined;
}
export interface BuildMove extends Omit<PageMove, 'of' | 'about' | 'by' | 'how'> { parts: readonly string[]; about?: Vec; how: MoveHow; further?: true }
export interface PartState { at: Vec; turn: Quat | null; about: Vec }
export interface BuildCart { id: string; name: string; unit: boolean; parts: readonly string[]; inside: string | null }
interface Ending { at: Vec; turn: Quat | null; about: Vec }

const ZERO: Vec = Object.freeze([0, 0, 0]) as unknown as Vec;
export const SEATED: PartState = Object.freeze({ at: ZERO, turn: null, about: ZERO });
const plus = (v: Vec, by: readonly number[] | null | undefined): Vec => by ? v.map((n, i) => Math.round((n + (by[i] ?? 0)) * 1e4) / 1e4) as Vec : v;

export class BuildPage {
  readonly guide: BuildGuide;
  readonly page: GuidePage;
  readonly index: number;
  readonly id: string;
  readonly title: string;
  readonly text: string;
  readonly stage: GuideStage;
  readonly follows: boolean;
  private memo: Partial<{ moves: BuildMove[]; byPart: Map<string, BuildMove[]>; lay: (part: string) => PartState; ends: Map<string, Ending>; focus: ReadonlySet<string>; cover: ReadonlySet<string> }> = {};

  constructor(guide: BuildGuide, page: GuidePage, index: number, follows = false) {
    this.guide = guide;
    this.page = page;
    this.index = index;
    this.follows = follows;
    this.id = page.id;
    this.title = page.title;
    this.text = page.text ?? '';
    this.stage = guide.stageOf(page);
  }
  get first(): boolean { return this.index === 0; }
  get ms(): number { return this.page.ms; }
  get lead(): number { return this.page.lead; }
  get shows(): readonly string[] { return this.guide.parts(this.page.shows); }
  get opens(): readonly string[] { return this.guide.parts(this.page.opens ?? this.page.shows); }
  get moving(): readonly string[] { return this.guide.parts(this.page.moving); }
  get order(): readonly (readonly string[])[] { return (this.page.order ?? []).map(list => this.guide.parts(list)); }
  get about(): readonly string[] {
    const acts = this.guide.parts(this.page.acts ?? this.page.moving);
    return acts.length || !this.first || this.page.marks ? acts : this.shows;
  }
  get marks(): { id: string; parts: readonly string[]; faces: readonly unknown[] }[] {
    return (this.page.marks ?? []).flatMap(mark => { const parts = this.guide.parts(mark.of); return parts.length ? [{ id: mark.id ?? '', parts, faces: mark.faces ?? [] }] : []; });
  }
  get sets(): { id: string; name: string; cart: boolean; parts: readonly string[] }[] {
    return (this.page.sets ?? []).map(set => ({ id: set.id, name: set.name ?? '', cart: set.cart === true, parts: this.guide.parts(set.of) }));
  }
  get drawn(): { key: string; from: string; to: string; start: number; ms: number }[] {
    return (this.page.drawn ?? []).flatMap(([part, from, to, start = 0, ms = 0]) => { const key = this.guide.part(part); return key ? [{ key, from, to, start, ms }] : []; });
  }
  get moves(): readonly BuildMove[] {
    return this.memo.moves ??= this.guide.further((this.page.moves ?? []).flatMap(({ of, about, by, how = {}, ...move }) => {
      const parts = this.guide.parts(of);
      if (!parts.length) return [];
      const [from, to, turn, point] = (by ?? []).map(at => this.guide.shift(at));
      return [{ ...move, ...(move.from ? { from: plus(move.from, from) } : {}), ...(move.to ? { to: plus(move.to, to) } : {}), parts, ...(about ? { about: this.guide.spot(about, turn, point) } : {}), how }];
    }));
  }
  movesOf(part: string): readonly BuildMove[] {
    const byPart = this.memo.byPart ??= [...this.moves].sort((a, b) => a.start - b.start).reduce((map, move) => { for (const key of move.parts) { const list = map.get(key); if (list) list.push(move); else map.set(key, [move]); } return map; }, new Map<string, BuildMove[]>());
    return byPart.get(part) ?? [];
  }
  start(part: string): PartState {
    const lay = (this.memo.lay ??= this.guide.lays(this.page.lay))(part), from = this.guide.build.grown && this.movesOf(part).find(move => move.further)?.from;
    return from ? { ...lay, at: from } : lay;
  }
  end(part: string): PartState {
    const moves = this.movesOf(part);
    if (!moves.length) return this.start(part);
    const ends = this.memo.ends ??= new Map<string, Ending>();
    let end = ends.get(part);
    if (!end) {
      end = { ...this.start(part) };
      for (const move of moves) if (move.turn) { end.turn = move.turn[1]; end.about = move.about ?? ZERO; } else if (move.to) end.at = move.to;
      ends.set(part, end);
    }
    return end;
  }
  get inPlace(): boolean { return this.stage.phase !== 'Prepare' && this.shows.some(part => { const { at, turn } = this.end(part); return part.startsWith('occ|') && !turn && at.every(n => !n); }); }
  focus(cover = false): ReadonlySet<string> | null {
    const own = cover && this.page.cover ? this.page.cover.focus : this.page.focus, name = cover && this.page.cover ? 'cover' : 'focus';
    if (own === undefined) return null;
    return this.memo[name] ??= (here => new Set(this.guide.parts(own).filter(part => here.has(part))))(new Set([...this.shows, ...this.opens]));
  }
  view(cover = false): PageView | null { return (cover && this.page.cover ? this.page.cover.view : this.page.view) ?? null; }
}

export class BuildGuide {
  readonly guide: Guide;
  readonly build: GuideBuild;
  readonly pages: readonly BuildPage[];
  private readonly present: (string | null)[];
  private readonly read: (readonly string[] | undefined)[] = [];
  private readonly sets: (ReadonlySet<string> | undefined)[] = [];
  private readonly shifts: Vec[] = [];
  private readonly byId: Map<string, BuildPage>;
  private shown: ReadonlySet<string> | undefined;

  constructor(guide: Guide, build: GuideBuild) {
    this.guide = guide;
    this.build = build;
    this.present = guide.parts.map(entry => { const [key, cells] = typeof entry === 'string' ? [entry] : entry; return this.quantity(key) && build.has(key) && cellsSelected(cells, build.config) ? key : null; });
    for (const copy of guide.copies) if (!this.parts(copy.of).length) guide.parts.forEach((entry, at) => { if ((typeof entry === 'string' ? entry : entry[0]) === 'tmpdup|' + copy.id) this.present[at] = null; });
    const plays = (page: GuidePage): boolean => [page.acts ?? page.moving, page.work].some(list => list !== undefined && this.parts(list).length > 0);
    const pages: BuildPage[] = [];
    let before: GuidePage | undefined, chained = false;
    for (const page of build.guided === false ? [] : guide.pages) {
      chained &&= page.follows === true && page.stage === before?.stage;
      if (plays(page)) { pages.push(new BuildPage(this, page, pages.length, chained)); chained = true; }
      before = page;
    }
    this.pages = pages;
    this.byId = new Map(pages.map(page => [page.id, page]));
  }
  quantity(key: string): number {
    const n = this.build.quantities?.get(key) ?? 1;
    return Number.isSafeInteger(n) && n > 0 ? n : 0;
  }
  count(keys: readonly string[]): number { return keys.reduce((sum, key) => sum + this.quantity(key), 0); }
  holds(key: string): boolean {
    const own = this.guide.drawn.find(object => object.key === key);
    return own && own.role !== 'narration' ? this.present.includes(key) : (this.shown ??= this.onPages()).has(key);
  }
  private onPages(): ReadonlySet<string> {
    const on = new Uint8Array(this.present.length);
    for (const list of new Set(this.pages.flatMap(({ page }) => page.opens === undefined ? page.shows : [page.shows, page.opens]))) markList(this.guide.lists[list] ?? [], on);
    return new Set(this.present.filter((key, at): key is string => on[at] === 1 && key !== null));
  }
  drawsItself(key: string): boolean { return this.guide.drawn.some(object => object.key === key); }
  part(at: number): string | null { return this.present[at] ?? null; }
  parts(list: number): readonly string[] {
    return this.read[list] ??= Object.freeze(readList(this.guide.lists[list] ?? []).flatMap(at => this.present[at] ?? []));
  }
  private within(list: number): ReadonlySet<string> { return this.sets[list] ??= new Set(this.parts(list)); }
  stageOf(page: GuidePage): GuideStage { return this.guide.stages[page.stage] as GuideStage; }
  get tiles(): readonly BuildPage[] {
    const tiles = new Map<string, BuildPage>();
    for (const page of this.pages) {
      const held = tiles.get(page.stage.id)?.page.tile;
      if (!held || (held === 'else' && page.page.tile)) tiles.set(page.stage.id, page);
    }
    return [...tiles.values()];
  }
  find(id: string): BuildPage | null { return this.byId.get(id) ?? null; }
  shift(by: number | null | undefined): Vec | null {
    const { guide: { sizes }, build: { size } } = this;
    return by == null || !size || !sizes ? null : this.shifts[by] ??= (sizes.shifts[by] ?? []).map(table => Math.round(sizeTableAt(table, sizes.grid, size) * 1e4) / 1e4) as Vec;
  }
  further(moves: BuildMove[]): BuildMove[] {
    const { grown } = this.build;
    if (!grown) return moves;
    const uses = new Map<string, number>(), more = new Map<string, number>(), way = ({ start, from }: BuildMove): string => JSON.stringify([start, from]);
    for (const part of moves.flatMap(move => move.parts)) uses.set(part, (uses.get(part) ?? 0) + 1);
    const enters = new Set(moves.filter(({ parts, from, to }) => from?.some(n => n) && to?.every(n => !n) && parts.every(part => uses.get(part) === 1)));
    for (const move of enters) {
      const from = move.from as Vec, far = Math.hypot(...from), end = ({ min, max }: Box3, front: boolean): number => from.reduce((sum, n, i) => sum - n / far * ((n < 0 === front ? max : min)[i] as number), 0);
      for (const box of move.parts.flatMap(part => grown(part) ?? [])) more.set(way(move), Math.max(more.get(way(move)) ?? 0, Math.min(end(box, true), end(box, true) - end(box, false))));
    }
    return moves.map(move => {
      const by = enters.has(move) ? more.get(way(move)) ?? 0 : 0, from = move.from as Vec;
      return by > 1e-3 ? { ...move, from: plus(from, from.map(n => n / Math.hypot(...from) * by)), further: true as const } : move;
    });
  }
  lays(list: readonly PageLay[] | undefined): (part: string) => PartState {
    const lay = new Map<string, PartState>();
    for (const { of, at, turn, about, by, aboutBy } of list ?? []) {
      const state: PartState = { at: plus(at ?? ZERO, this.shift(by)), turn: turn ?? null, about: turn ? this.spot(about, this.shift(aboutBy?.[0]), this.shift(aboutBy?.[1])) : ZERO };
      for (const key of this.parts(of)) lay.set(key, state);
    }
    return part => lay.get(part) ?? SEATED;
  }
  copyShift({ by }: GuideCopy): (Vec | null)[] {
    const own = by?.find(([, , only]) => cellsSelected(only, this.build.config));
    return [this.shift(own?.[0]), this.shift(own?.[1])];
  }
  spot(about: About | undefined, by?: readonly number[] | null, pointBy?: readonly number[] | null): Vec {
    if (!about) return ZERO;
    const on = about.on === undefined ? undefined : this.guide.parts[about.on], part = typeof on === 'string' ? on : on?.[0];
    const found = part && about.point ? this.build.spot?.(part, plus(about.point, pointBy)) : null;
    return found ? found as Vec : plus(about.at, by);
  }
  carts(page: BuildPage | null): BuildCart[] {
    const upTo = page ? this.guide.pages.indexOf(page.page) : -1, listOf = new Map<string, number>(), carts = this.guide.carts.flatMap(({ id, name, unit, at }) => {
      const past = at.filter(([from]) => from <= upTo), list = past.at(-1)?.[1], parts = list === undefined ? [] : this.parts(list);
      if (list === undefined || !parts.length) return [];
      listOf.set(id, list);
      return [{ cart: { id, name: name ?? id, unit: unit === true, parts }, into: past.map(([, , inside]) => inside) }];
    }), holds = (id: string, parts: readonly string[]): boolean => { const list = listOf.get(id); return list !== undefined && parts.every(part => this.within(list).has(part)); }, sizeOf = (id: string | null): number => this.parts(listOf.get(id ?? '') ?? -1).length;
    return carts.map(({ cart, into }) => ({ ...cart, inside: into.filter(id => id !== null && holds(id, cart.parts)).sort((a, b) => sizeOf(a) - sizeOf(b))[0] ?? null }));
  }
}
