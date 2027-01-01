import { type ScrewThread } from '../../core/motion-progress.js';
import { libraryHoles, libraryRevolved, screwInHole, type Library, type Revolved } from './faces.ts';
import type { Project, Seat } from './project.ts';
import { threadPartners } from './util.ts';
import { add, boxesOverlap, dot, invertRigid, round, scale, transformDir, transformPoint, unit, type Vec3 } from './vec.ts';

const COARSE_PITCH_MM = new Map([['1.6', 0.35], ['2', 0.4], ['2.5', 0.45], ['3', 0.5], ['4', 0.7], ['5', 0.8], ['6', 1], ['8', 1.25], ['10', 1.5], ['12', 1.75]]);
const CUT_BORE = 0.98, NAMED_BORE = 1.05, SHAFT_SPREAD = 0.25;

export interface ThreadMeeting { mate: string; origin: Vec3; thread: ScrewThread }
type Bore = { from: Vec3; to: Vec3; axis: Vec3; diameter: number };

export function metricThread(name: string): { diameter: number; pitchMm: number } | null {
  if (/self.?tap/i.test(name)) return null;
  for (const [, size = '', second] of name.matchAll(/(?<![A-Za-z0-9])M(\d+(?:\.\d+)?)(?:\s?[xX\u00d7]\s?(\d+(?:\.\d+)?)|(?![\d.A-Za-z]))/g)) {
    const coarse = COARSE_PITCH_MM.get(size), diameter = Number(size), pitch = Number(second);
    if (coarse) return { diameter, pitchMm: pitch > 0 && pitch < diameter / 4 ? pitch : coarse };
  }
  return null;
}

function shaftOf(library: Library, geomId: string, seat: Seat, out: Vec3, diameter: number): Revolved | null {
  const back = invertRigid(seat.world), head = seat.fastener?.head;
  const body = libraryRevolved(library, geomId, unit(transformDir(back, out)), head ? unit(transformDir(back, head)) : null);
  return body && Math.abs(2 * body.shaftRadius - diameter) <= SHAFT_SPREAD * diameter ? body : null;
}

export function threadMeeting(library: Library | null, project: Project, seatOf: (id: string) => Seat | undefined, mover: string, mates: Iterable<string>, out: Vec3, declared = false): ThreadMeeting | null {
  const moving = project.occ.get(mover), seat = seatOf(mover);
  if (!moving || !seat || !library) return null;
  const own = metricThread(moving.name), partners = threadPartners(project, mover);
  let met: ThreadMeeting | null = null;
  for (const mate of mates) {
    const part = project.occ.get(mate), at = seatOf(mate), size = part && (own ?? metricThread(part.name));
    if (!part || !at || !size || mate === mover || !boxesOverlap(seat.box, at.box, 0)) continue;
    const boresIn = (screw: Revolved, screwAt: Seat, holder: { geomId: string }, holderAt: Seat): Bore[] => {
      const bores = libraryHoles(library, holder.geomId).map(h => ({ from: transformPoint(holderAt.world, h.from), to: transformPoint(holderAt.world, h.to), axis: unit(transformDir(holderAt.world, h.axis)), diameter: h.diameter }))
        .filter(h => h.diameter < NAMED_BORE * size.diameter && screwInHole(h, screw, screwAt.world));
      const cut = bores.filter(h => h.diameter < CUT_BORE * size.diameter);
      const movingNut = holderAt === seat && seat.fastener?.head === null
      return cut.length ? cut : declared || partners.includes(mate) || movingNut ? bores : []
    };
    const ends = (bores: Bore[]): number[] => bores.flatMap(h => [dot(h.from, out), dot(h.to, out)]);
    const end = (screw: Revolved, screwAt: Seat, t: number): number => dot(transformPoint(screwAt.world, add(screw.centre, scale(screw.axis, t))), out);
    const screw = shaftOf(library, moving.geomId, seat, out, size.diameter), rod = screw ? null : shaftOf(library, part.geomId, at, out, size.diameter);
    const travel = screw ? screw.head === 'low' ? 0 : Math.max(...ends(boresIn(screw, seat, part, at))) - end(screw, seat, screw.low)
      : rod && rod.head !== 'high' ? end(rod, at, rod.high) - Math.min(...ends(boresIn(rod, at, moving, seat))) : 0;
    const body = screw ?? rod, travelMm = round(travel, 1);
    if (body && Number.isFinite(travelMm) && travelMm > (met?.thread.travelMm ?? 0)) met = { mate, origin: transformPoint((screw ? seat : at).world, body.centre), thread: { pitchMm: size.pitchMm, travelMm } };
  }
  return met;
}
