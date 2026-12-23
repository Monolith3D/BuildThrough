import { BuildGuide, type BuildPage, type Guide, type PartState } from '../../core/guide.ts';
import { readList } from '../../core/guide-lists.ts';
import { qrotate, viewTurn } from '../../core/gizmo-views.ts';
import { cellsSelected } from '../../core/matrix-selection-domain.ts';
import { placeAt, runMs } from '../../core/motion.ts';
import { boxCorners, builderCamera, CAMERA_CLEAR_MM, clearZoom, partCorners, pointInGrown, type CameraFit } from './framing.ts';
import type { Problem } from './model.ts';
import type { Project, Seat } from './project.ts';
import type { SampleModel } from './resolve.ts';
import { into, occName } from './util.ts';
import { add, type Box, sub, type Vec3 } from './vec.ts';

export const openBuild = (guide: Guide, { sample }: SampleModel): BuildGuide => new BuildGuide(guide, {
  config: Object.fromEntries(Object.entries(sample.params).map(([axis, value]) => [axis, String(value)])),
  has: key => key.startsWith('occ|') ? sample.occIds.has(key.slice(4)) || !!sample.narration?.has(key.slice(4)) : !sample.without?.has(key),
});

export const placed = (corners: readonly Vec3[], { at, turn, about }: PartState): Vec3[] => corners.map(p => add(turn ? add(qrotate(turn, sub(p, about)), about) : p, at));

interface Place { corners: Vec3[]; box: Box }
interface Camera { fit: CameraFit | null; flat: boolean }
const MOMENTS = [0, 0.5, 1];
const placeOf = (corners: Vec3[]): Place => ({ corners, box: { min: corners.reduce((a, b) => a.map((v, i) => Math.min(v, b[i] as number)) as Vec3), max: corners.reduce((a, b) => a.map((v, i) => Math.max(v, b[i] as number)) as Vec3) } });

class PartBits {
  readonly words: Uint32Array;
  constructor(words: Uint32Array) { this.words = words; }
  static of(ids: Iterable<number>, count: number): PartBits { const words = new Uint32Array(Math.ceil(count / 32)); for (const at of ids) words[at >>> 5] = (words[at >>> 5] as number) | 1 << (at & 31); return new PartBits(words); }
  and(other: PartBits): PartBits { return new PartBits(this.words.map((word, i) => word & (other.words[i] as number))); }
  get empty(): boolean { return this.words.every(word => !word); }
  get ids(): number[] { return [...this.words].flatMap((word, i) => { const out: number[] = []; for (let left = word; left; left &= left - 1) out.push(i * 32 + 31 - Math.clz32(left & -left)); return out; }); }
}

class PagePlaces {
  readonly cameras = new Map<string, Camera>();
  private readonly places = MOMENTS.map(() => new Map<number, Place | null>());
  private readonly holders = new Map<Camera, (PartBits | undefined)[]>();
  private readonly page: BuildPage;
  private readonly seat: (key: string) => Place | null;
  private readonly nameOf: (at: number) => string;
  private readonly shown: PartBits;
  private readonly span: number;
  constructor(page: BuildPage, span: number, shown: PartBits, seat: (key: string) => Place | null, nameOf: (at: number) => string) { this.page = page; this.span = span; this.shown = shown; this.seat = seat; this.nameOf = nameOf; }
  at(part: number, moment: number): Place | null {
    return into(this.places[moment] as Map<number, Place | null>, part, () => { const key = this.nameOf(part), seat = this.seat(key), state = seat && placeAt(this.page, key, this.span * (MOMENTS[moment] as number)); return state && (state.turn || state.at.some(v => v)) ? placeOf(placed(seat.corners, state)) : seat; });
  }
  corners(parts: PartBits): Vec3[] { return [0, 2].flatMap(moment => parts.ids.flatMap(part => this.at(part, moment)?.corners ?? [])); }
  around(camera: Camera, moment: number): PartBits {
    const own = into(this.holders, camera, () => []), [x, y, z] = camera.fit?.camera ?? [NaN, NaN, NaN];
    return own[moment] ??= PartBits.of(this.shown.ids.filter(part => { const box = this.at(part, moment)?.box; return box && pointInGrown(x, y, z, box); }), this.shown.words.length * 32);
  }
}

export function camerasInside(guide: Guide, project: Pick<Project, 'occ'>, builds: readonly SampleModel[], joinOf: ReadonlyMap<string, string>, only?: ReadonlySet<string>): Problem[] {
  const count = guide.parts.length, nameOf = (at: number): string => { const part = guide.parts[at]; return typeof part === 'string' ? part : part?.[0] ?? ''; }, lists = new Map<number, PartBits>(), listed = (list: number): PartBits => into(lists, list, () => PartBits.of(readList(guide.lists[list] ?? []), count));
  const alike = new Map<string, { id: number; whole: BuildGuide; seat: (key: string) => Place | null }>(), found: Problem[] = [], seated = new Map<string, Seat>(), apart: string[] = [];
  const texts = new Map<Seat, string>(), textOf = (seat: Seat): string => into(texts, seat, () => JSON.stringify([seat.world, seat.local]));
  for (const id of new Set(guide.parts.map((_, at) => nameOf(at)).filter(key => key.startsWith('occ|')).map(key => key.slice(4)))) {
    const own = new Set(builds.flatMap(({ sample }) => sample.seat(id) ?? [])), [any] = own;
    if (any) seated.set(id, any);
    if (own.size > 1 && new Set([...own].map(textOf)).size > 1) apart.push(id);
  }
  const opened = builds.map(sm => {
    const { sample } = sm, own = openBuild(guide, sm), { config } = own.build, contexts = new Map(guide.drawn.flatMap(({ key, id }) => { const member = sm.nodes.get(id)?.context?.participants.find(one => one.kind === 'generated' && one.target === key); return member?.kind === 'generated' ? [[key, member.frame.box] as const] : []; }));
    const same = into(alike, JSON.stringify([guide.parts.map(part => typeof part === 'string' || cellsSelected(part[1], config) ? 1 : 0).join(''), apart.map(id => { const seat = sample.seat(id); return seat && textOf(seat); }), [...contexts]]), () => {
      const seats = new Map<string, Place | null>();
      return { id: alike.size, whole: new BuildGuide(guide, { config, has: () => true }), seat: key => into(seats, key, () => {
        const id = key.slice(4), seat = key.startsWith('occ|') ? sample.seat(id) ?? seated.get(id) : undefined, local = seat?.local ?? project.occ.get(id)?.local, context = contexts.get(key);
        return seat ? placeOf(local ? partCorners(local, seat.world, [0, 0, 0]) : boxCorners(seat.box)) : context ? placeOf(boxCorners(context)) : null;
      }) };
    });
    return { own, same, label: sample.label, has: PartBits.of(guide.parts.flatMap((_, at) => own.part(at) === null ? [] : [at]), count), tiled: new Set<string>(), held: null as Camera | null };
  });
  for (const { id, shows: list } of guide.pages) {
    const pages = new Map<string, PagePlaces>();
    let asked = !only || only.has(id);
    for (const build of opened) {
      const { own, same, has, tiled, label } = build, page = own.find(id), whole = same.whole.find(id);
      if (!page || !whole) continue;
      const span = Math.max(page.ms, ...page.moves.map(move => move.start + runMs(move))), places = into(pages, `${same.id} ${span}`, () => new PagePlaces(whole, span, listed(list), same.seat, nameOf)), shown = listed(list).and(has);
      for (const cover of [false, true]) {
        if (cover && (!page.page.tile || tiled.has(page.stage.id))) continue;
        if (cover) tiled.add(page.stage.id);
        const focus = cover && page.page.cover ? page.page.cover.focus : page.page.focus, aim = focus === undefined ? shown : listed(focus).and(shown), target = places.corners(aim).length ? aim : shown, view = page.view(cover), flat = view?.projection === 'orthographic';
        const camera = !cover && page.follows && !page.page.keyed ? build.held : into(places.cameras, `${cover}|${target.words.join()}`, () => ({ fit: builderCamera(places.corners(target), viewTurn(view ?? { r: [0, 0, 0, 1] }), view?.z ?? 1, flat), flat }));
        if (!cover) build.held = camera;
        const { fit } = camera ?? {};
        if (!asked || !camera || !fit || camera.flat) continue;
        const moment = (cover ? [2] : [0, 1, 2]).find(at => !places.around(camera, at).and(shown).empty);
        if (moment === undefined) continue;
        const part = nameOf(places.around(camera, moment).and(shown).ids[0] as number), join = joinOf.get(id), zoom = clearZoom(fit, shown.ids.flatMap(at => places.at(at, moment)?.box ?? []));
        found.push({ code: 'CAMERA_INSIDE_PART', ...(join ? { join } : {}), sample: label, subject: id, message: `the camera of ${id} stands inside ${part.startsWith('occ|') ? occName(project, part.slice(4)) : part}, or within ${CAMERA_CLEAR_MM} mm of it, when its view fits what it looks at: the reader sees a flat fill (a zoom of ${zoom.toFixed(3)} keeps it clear)`, alternatives: [`zoom ${Math.floor(zoom * 100) / 100}`] });
        asked = false;
      }
    }
  }
  return found;
}
