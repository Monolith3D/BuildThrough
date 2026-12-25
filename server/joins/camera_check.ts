import { BuildGuide, SEATED, type BuildPage, type Guide, type PartState } from '../../core/guide.ts';
import { readList } from '../../core/guide-lists.ts';
import { COPY_PREFIX, spotOfCopy } from '../../core/copies.js';
import { qrotate, viewTurn } from '../../core/gizmo-views.ts';
import { cellsSelected } from '../../core/matrix-selection-domain.js';
import { courseOf, planPage, standsAt } from '../../core/motion.ts';
import { cornersOf, shifted } from '../../core/arrivals.ts';
import type { OrderingBox } from '../../core/playback-ordering.ts';
import { boxCorners, builderCamera, CAMERA_CLEAR_MM, clearZoom, partCorners, pointInGrown, solidBoxes, type CameraFit } from './framing.ts';
import type { Problem } from './model.ts';
import type { Project, Seat } from './project.ts';
import type { SampleModel } from './resolve.ts';
import { into, occName } from './util.ts';
import { add, type Box, sub, type Vec3 } from './vec.ts';

export const openBuild = (guide: Guide, { sample }: SampleModel): BuildGuide => new BuildGuide(guide, {
  config: Object.fromEntries(Object.entries(sample.params).map(([axis, value]) => [axis, String(value)])),
  has: key => key.startsWith('occ|') ? sample.occIds.has(key.slice(4)) || !!sample.narration?.has(key.slice(4)) : !sample.without?.has(key),
  ...(guide.sizes ? { size: Object.fromEntries(Object.keys(guide.sizes.grid).map(dim => [dim, Number(sample.params[dim])])) } : {}),
});

export const placed = (corners: readonly Vec3[], { at, turn, about }: PartState): Vec3[] => corners.map(p => add(turn ? add(qrotate(turn, sub(p, about)), about) : p, at));

interface Place { corners: Vec3[]; box: Box }
interface Inside { part: string; zoom: number }
interface Look { fit: CameraFit | null; flat: boolean; from: string }
const MOMENTS = [0, 0.5, 1] as const;
function placeOf(corners: Vec3[]): Place {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const p of corners) for (const a of [0, 1, 2] as const) { if (p[a] < min[a]) min[a] = p[a]; if (p[a] > max[a]) max[a] = p[a]; }
  return { corners, box: { min, max } };
}

class PagePlaces {
  private readonly page: BuildPage;
  private readonly seatOf: (part: string) => Place | null;
  private readonly plan: ReturnType<typeof planPage>;
  private readonly moving: ReadonlySet<string>;
  private readonly known = MOMENTS.map(() => new Map<string, Place | null>());
  constructor(page: BuildPage, seatOf: (part: string) => Place | null) {
    this.page = page;
    this.seatOf = seatOf;
    this.moving = new Set(page.moving);
    this.plan = planPage(page, (part, { at }) => { const { box, corners } = seatOf(part) ?? {}; return box && corners ? shifted([box.min, box.max, corners], at) : null; });
  }
  at(part: string, moment: 0 | 1 | 2): Place | null {
    const plan = this.moving.has(part) ? this.plan.parts.get(part) : undefined;
    return into(this.known[plan ? moment : 0] as Map<string, Place | null>, part, () => {
      const seat = this.seatOf(part), state = !seat ? SEATED : plan ? standsAt(this.page, part, courseOf(this.page, part, plan), this.plan.span * MOMENTS[moment]) : this.page.start(part);
      return !seat || state === SEATED ? seat : placeOf(placed(seat.corners, state));
    });
  }
  look(cover: boolean): Omit<Look, 'from'> {
    const { page } = this, aim = page.focus(cover), corners = (parts: Iterable<string>): Vec3[] => [...parts].flatMap(part => ([0, 2] as const).flatMap(moment => this.at(part, moment)?.corners ?? [])), own = corners(aim ?? page.shows), view = page.view(cover), flat = view?.projection === 'orthographic';
    return { fit: builderCamera(own.length ? own : corners(page.shows), viewTurn(view ?? { r: [0, 0, 0, 1] }), view?.z ?? 1, flat), flat };
  }
  inside({ fit, flat }: Omit<Look, 'from'>, moments: readonly (0 | 1 | 2)[]): Inside | null {
    if (!fit || flat) return null;
    for (const moment of moments) for (const part of this.page.shows) {
      const place = this.at(part, moment);
      if (place && pointInGrown(...fit.camera, place.box) && solidBoxes(place.corners).some(box => pointInGrown(...fit.camera, box))) return { part, zoom: clearZoom(fit, this.page.shows.flatMap(other => solidBoxes(this.at(other, moment)?.corners ?? []))) };
    }
    return null;
  }
}

export const copyOutline = (open: BuildGuide, key: string, seatOf: (part: string) => OrderingBox | null): OrderingBox | null => { const corners = copiedCorners(open, key, part => { const box = seatOf(part); return box && placeOf([...cornersOf(box)] as Vec3[]); }), { box: { min, max } } = placeOf(corners); return corners.length ? [min, max, corners] : null; };
function copiedCorners(open: BuildGuide, key: string, seatOf: (part: string) => Place | null): Vec3[] {
  const copy = open.guide.copies.find(({ id }) => COPY_PREFIX + id === key), lay = open.lays(copy?.lay);
  if (!copy) return [];
  return open.parts(copy.of).flatMap(part => {
    const own = copy.destinations?.filter(({ source }) => source === part).map(({ target }) => placed(seatOf(target)?.corners ?? [], lay(part))), corners = own ? [] : placed(seatOf(part)?.corners ?? [], lay(part));
    return own?.flat() ?? Array.from({ length: copy.copies }, (_, i) => spotOfCopy(copy, open, i + 1)).flatMap(by => corners.map(corner => add(corner, by)));
  });
}

export function camerasInside(guide: Guide, project: Pick<Project, 'occ'>, builds: readonly SampleModel[], joinOf: ReadonlyMap<string, string>, only?: ReadonlySet<string>): Problem[] {
  const names = guide.parts.map(entry => typeof entry === 'string' ? entry : entry[0]), seated = new Map<string, Seat>(), apart: string[] = [], texts = new Map<Seat, string>(), textOf = (seat: Seat): string => into(texts, seat, () => JSON.stringify([seat.world, seat.local]));
  for (const id of new Set(names.filter(key => key.startsWith('occ|')).map(key => key.slice(4)))) {
    const own = new Set(builds.flatMap(({ sample }) => sample.seat(id) ?? [])), [any] = own;
    if (any) seated.set(id, any);
    if (own.size > 1 && new Set([...own].map(textOf)).size > 1) apart.push(id);
  }
  const alike = new Map<string, { id: number; seat: (key: string) => Place | null }>(), opened = builds.map(sm => {
    const { sample } = sm, own = openBuild(guide, sm);
    const { id, seat } = into(alike, JSON.stringify([guide.parts.map(part => typeof part === 'string' || cellsSelected(part[1], own.build.config) ? 1 : 0).join(''), apart.map(part => { const where = sample.seat(part); return where && textOf(where); })]), () => {
      const seats = new Map<string, Place | null>();
      const seatOf = (key: string): Place | null => into(seats, key, () => {
        const part = key.slice(4), where = key.startsWith('occ|') ? sample.seat(part) ?? seated.get(part) : undefined, local = where?.local ?? project.occ.get(part)?.local;
        return where ? placeOf(local ? partCorners(local, where.world, [0, 0, 0]) : boxCorners(where.box)) : null;
      });
      return { id: alike.size, seat: seatOf };
    });
    const repeats = new Map<string, Place | null>(), seatOf = (key: string): Place | null => key.startsWith(COPY_PREFIX) ? into(repeats, key, () => { const corners = copiedCorners(own, key, seat); return corners.length ? placeOf(corners) : null; }) : seat(key);
    return { own, id, seat: seatOf, label: sample.label, tiled: new Set<string>(), held: null as Look | null };
  });
  const found: Problem[] = [], copied = new Set(guide.copies.map(({ page }) => guide.pages[page]?.id));
  for (const { id, shows, tile } of guide.pages) {
    const parts = readList(guide.lists[shows] ?? []), pages = new Map<string, PagePlaces>(), looks = new Map<string, Look>(), answers = new Map<string, Inside | null>();
    let asked = !only || only.has(id);
    for (const build of opened) {
      const page = build.own.find(id);
      if (!page) continue;
      const name = `${build.id}|${copied.has(id) ? build.label : ''}|${parts.map(at => build.own.part(at) === null ? 0 : 1).join('')}`, places = into(pages, name, () => new PagePlaces(page, build.seat)), covers = tile && !build.tiled.has(page.stage.id);
      const look = page.follows && !page.page.keyed && build.held ? build.held : into(looks, name, () => ({ ...places.look(false), from: `${id}|${name}` }));
      build.held = look;
      if (covers) build.tiled.add(page.stage.id);
      const inside = !asked ? null : into(answers, `${name}|${look.from}`, () => places.inside(look, [0, 1, 2])) ?? (covers ? into(answers, `${name}|cover`, () => places.inside(places.look(true), [2])) : null);
      if (!inside) continue;
      const join = joinOf.get(id), { part, zoom } = inside;
      found.push({ code: 'CAMERA_INSIDE_PART', ...(join ? { join } : {}), sample: build.label, subject: id, message: `the camera of ${id} stands inside ${part.startsWith('occ|') ? occName(project, part.slice(4)) : part}, or within ${CAMERA_CLEAR_MM} mm of it, when its view fits what it looks at: the reader sees a flat fill (a zoom of ${zoom.toFixed(3)} keeps it clear)`, alternatives: [`zoom ${Math.floor(zoom * 100) / 100}`] });
      asked = false;
    }
  }
  return found;
}
