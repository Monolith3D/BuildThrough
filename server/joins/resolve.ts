import { listKey, type ShapedNode, shapeText } from './shape.ts';
import { admittedOccurrences, bodiesOf, cadOf, hardwareOf, modelsAt, outlineOf, sampleHasOccurrence, type Connection, type Occurrence, type Project, type Sample, type Seat, registrationOf } from './project.ts';
import { asOne, AT_ONCE, boltsOf, GAP_MM, inTheWay, mustGoFirst, oneByOne, type Body as Piece } from '../../core/arrivals.ts';
import { moved } from '../../core/outlines.ts';
import { narrationContextId, narrationDuplicateTarget } from '../../core/narration-identity.js';
import type { ScrewThread } from '../../core/motion-progress.js';
import { faceLibrary, receiverEnclosure, seatedWithin, type PartMesh } from './faces.ts';
import { type SizedDistance, AXES, SUPPLIED_TOUCH_MM, benchInspection, borrowsScene, buildsUnit, continues, globMatch, inspectsUnit, isRest, literalOf, presentationOf, presentationReferences, restJoinOf, resultUses, statesUnit, teachingOf, withRest, type Approach, type Axis, type ForwardIdentity, type Graph, type How, type Input, type Join, type Motion, type Pivot, type Problem, type Rock, type Selector, type Teaching, type WorkingFrame, sizedDistanceProblems } from './model.ts';
import { resolveCameras, resolveMechanics } from './vars.ts';
import { add, asVec3, boxCenter, boxCorners, boxDistance, boxOf, boxVolume, boxesOverlap, cross, dot, extentAlong, growBoxBy, invertRigid, len, orthoBasis, parseDirection, round, roundVec, scale, sub, transformBox, transformDir, transformPoint, turnPoint, unit, type Box, type Vec3 } from './vec.ts';
import { transformedBox, turnMatrix, type FrameRotation } from './working.ts';
import { createBeatPlanner, displacedOf, presentOf, sampleOperations, type Operation, type Playback, type PlayFacts, type SegmentOf, type Written } from './operations.ts';
import { must, numAt } from '../checked.ts';
import { threadMeeting } from './threads.ts';
import { addTo, fastenerTransition, into, isRecord, isStandIn, keepNew, looseFastener, memoWeak, occName, pushTo, realOf, sha256, smartDescriptor, smartExists, smartTarget, standInId, threadPartners, tooOld, toolOf, type FastenerState } from './util.ts';
import { copiesFrom, copiesOf, freshCopies, type Copies, type JoinCopies, type KnownCopies } from './repeat.ts';
import { GuideState, guideSteps, planBeats, playedArrivals, playsIn, stepPlanOf, stepStates, type GuideStep, type StepPlan, type StepState } from './guide.ts';
import { BitBuilder, occTable, partsListed, sharingParts, spansOverlap, type PartSet, type PartTable } from './part_set.ts';

export type ContextMemberAt = { kind: 'occurrence'; id: string; target: string; sources: string[]; offset: Vec3 } | { kind: 'smart'; id: string; target: string; source: string; descriptor: string };
export interface ContextAt { participants: ContextMemberAt[] }
export interface Hinged {
  axis: Vec3;
  origin: Vec3;
  angle: number;
  through: string[]
}
export interface Arrival {
  input: number;
  kind: How['kind'] | 'unit' | 'actuate' | 'unscrew' | 'retighten' | 'leave' | 'push'
  occ: string[];
  dir: Vec3 | null;
  distance: number;
  legs: Vec3[];
  startLegs?: number;
  screw: boolean
  threadedOnto?: string;
  threadAxis?: Vec3;
  threadDriver?: string;
  threadOrigin?: Vec3;
  thread?: ScrewThread;
  order: number;
  sub: number;
  unit: string | null;
  stackScrew: string | null
  blind: boolean;
  authoredDistance: boolean;
  hinge: Hinged | null;
  alignment?: boolean;
  rocking?: boolean
  slideIn?: boolean;
  held?: boolean;
  short?: number;
  coupled?: boolean | 'entry';
  approach?: true;
  entry?: number
}
export interface Instance {
  id: string;
  index: number;
  origin: string[];
  startParts: string[];
  baseParts: string[];
  arrivals: Arrival[];
  partsAfter: string[];
  waits?: Arrival[]
}
export interface Preparation { id: string; instance: string; faces: [string, string[]][] }
export interface NodeModel {
  join: Join;
  exists: boolean;
  instances: Instance[];
  preparation?: Preparation[];
  context?: ContextAt;
  worked?: Map<string, string[]>;
  label: string;
  chapter: string;
  lifetime?: 'result' | 'step'
}
export interface ResultFrame {
  kind: 'seat' | 'bench';
  offset: Vec3;
  installedBy: string | null;
  rotation?: FrameRotation;
  authoredOffset?: true
}
type SeatOf = (occId: string) => Seat | undefined;
export interface SampleModel {
  sample: Sample;
  nodes: Map<string, NodeModel>;
  walk: string[]
  owner: Map<string, { join: string; role: 'base' | 'input' | 'given' | 'reference'; where?: string }>
  frames: Map<string, ResultFrame>;
  instanceOf: Map<string, string>;
  problems: Problem[]
  present: Map<string, ReadonlySet<string>>;
  installedInto: Map<string, { join: string; into: string; arrival: Arrival }>
  filterHits: Map<string, number>;
  operations: ReadonlyMap<string, Operation[]>;
  initialPose: (occId: string) => Vec3
  posesAfter: ReadonlyMap<string, ReadonlyMap<string, Vec3>>;
  posesBefore: ReadonlyMap<string, ReadonlyMap<string, Vec3>>
  rotationsBefore?: ReadonlyMap<string, ReadonlyMap<string, FrameRotation>>;
  rotationsAfter?: ReadonlyMap<string, ReadonlyMap<string, FrameRotation>>
  playback?: Playback;
  shape?: string;
  optionalRoot?: string | null;
  copies: Copies;
  states: Map<string, StepState>
}
export interface Use { join: string; role: 'base' | 'input'; index: number }
export interface GraphModel {
  graph: Graph;
  project: Project;
  samples: SampleModel[];
  walk: string[];
  uses: Map<string, Use[]>
  chainStart: Map<string, string>;
  branchParent: Map<string, string>;
  chapterOf: Map<string, string | null>
  steps: GuideStep[];
  problems: Problem[]
}

export const stateMove = (a: Pick<Arrival, 'kind'>): boolean => a.kind === 'actuate' || a.kind === 'unscrew' || a.kind === 'retighten' || a.kind === 'push';
export const insertionDir = (a: Pick<Arrival, 'legs' | 'dir'>): Vec3 | null => {
  const last = a.legs[a.legs.length - 1];
  return last && len(last) > 1e-9 ? unit(last) : a.dir;
};
const rawDirOf = new WeakMap<Arrival, Vec3 | null>();
const rawInsertionDir = (a: Arrival): Vec3 | null => rawDirOf.has(a) ? (rawDirOf.get(a) ?? null) : insertionDir(a);

const BIND_TIE_MM = 1.0;
const FASTENER_AXIS_TOL_DEG = 5;
const COAXIAL_NEAR_MM = 25;
const COAXIAL_CANDIDATES = 32;
const COAXIAL_READS = 12;
const SIDE_PLANE_MM = 0.1;
export const STACK_AXIS_TOL_MM = 1.6;

const tell = {
  hit: (key: string, n: number) => ({ filterHits }: At): void => { filterHits.set(key, (filterHits.get(key) ?? 0) + n); }, problem: (problem: Problem) => ({ problems, sample }: At): void => { problems.push(problem.sample === undefined ? problem : { ...problem, sample: sample.label }); },
  taken: (key: string, by: { join: string; role: 'base' | 'input'; where: string }) => ({ consumedBy }: At): void => { consumedBy.set(key, by); }, tip: (instance: string, join: string) => ({ tip }: At): void => { tip.set(instance, join); },
};
const incHit = (ctx: Ctx, key: string, n: number): void => { ctx.act(tell.hit(key, n)); };
const ARRIVAL_BASE = { input: 0, dir: null, distance: 0, screw: false, order: 0, sub: 0, unit: null, stackScrew: null, blind: false, authoredDistance: true, hinge: null } as const;
const arrival = (fields: Pick<Arrival, 'kind' | 'occ'> & Partial<Arrival>): Arrival => ({ ...ARRIVAL_BASE, legs: [], ...fields });
const rockFields = (rock: ReturnType<typeof rockOf>, rocking: (FrameRotation & { axis: Vec3 }) | null, through?: string[]): Partial<Arrival> =>
  rock && rocking ? { rocking: true, ...(rock.coupled ? { coupled: rock.coupled } : {}), ...(rock.slideIn ? { slideIn: true } : {}), hinge: { axis: rocking.axis, origin: rocking.pivot, angle: rock.angle, through: through ?? [rocking.part] } } : {};
const report = (ctx: Ctx, problem: Problem): void => {
  ctx.problems.push(problem);
  ctx.act(tell.problem(problem));
};
const THIS_BUILD = 'the build it is told in';
const fail = (ctx: Ctx, join: Join, code: string, message: string, extra?: Partial<Problem>): void => { report(ctx, { code, join: join.id, sample: THIS_BUILD, message, ...extra }); };
const failJoin = (ctx: Ctx, join: Join, code: string, message: string, extra?: Partial<Problem>): void => { report(ctx, { code, join: join.id, message, ...extra }); };
const say = (at: { sample: Pick<Sample, 'label'>; problems: Problem[] }, join: string, code: string, message: string, extra?: Partial<Problem>): void => { at.problems.push({ code, join, sample: at.sample.label, message, ...extra }); };
const byAlong = (ctx: Ctx, dir: Vec3) => (a: string, b: string): number => dot(ctx.seat(a)?.center ?? [0, 0, 0], dir) - dot(ctx.seat(b)?.center ?? [0, 0, 0], dir);

export function selectorText(selector: Selector): string {
  if (selector.position) return `@${selector.position}`;
  if (selector.occ) return selector.occ.length === 1 ? `occ ${selector.occ[0]}` : `${selector.occ.length} occurrences`;
  return `${selector.name ?? '*'}${selector.in ? ' in ' + selector.in.join(', ') : ''}${selector.parent ? ' directly under ' + selector.parent : ''}${selector.side ? ' on the ' + selector.side + ' side' : ''}${selector.seatedIn ? ' seated in ' + selectorText(selector.seatedIn) : ''}${selector.along ? ' along ' + selector.along : ''}${selector.with?.length ? ' with ' + selector.with.map(selectorText).join(', ') + ' installed' : ''}${selector.supplied?.length ? ' supplied with ' + selector.supplied.map(selectorText).join(', ') : ''}`;
}

const EMPTY_LIST: readonly string[] = Object.freeze([]);
const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const selectorKeys = new WeakMap<Selector, string>(), coreKeys = new WeakMap<Selector, string>();
const selectorKey = (sel: Selector): string => memoWeak(selectorKeys, sel, () => sel.occ ? 'o:' + JSON.stringify(sel.occ) : JSON.stringify([sel.name ?? null, sel.parent ?? null, sel.in?.length ? sel.in : null, sel.along ?? null, sel.seatedIn ? selectorKey(sel.seatedIn) : null]));
const coreKeyOf = (sel: Selector): string => memoWeak(coreKeys, sel, () => JSON.stringify([sel.name ?? null, sel.parent ?? null, sel.in?.length ? sel.in : null]));
const seatFnOf = (sample: Sample): unknown => (sample as { readonly seat: unknown }).seat;
interface SampleView { project: Project; seat: unknown; counts: string; known: Map<string, readonly string[]>; here: PartSet; placed: ReadonlySet<string>; elsewhere?: readonly string[]; order?: ReadonlyMap<string, number> }
const sampleViews = new WeakMap<Sample, SampleView>();
export function viewOf(project: Project, sample: Sample): SampleView {
  const seat = seatFnOf(sample), counts = [project.occ.size, sample.occIds.size, sample.narration?.size ?? 0].join();
  let view = sampleViews.get(sample);
  if (view?.project !== project || view.seat !== seat || view.counts !== counts) {
    const ids = [...admittedOccurrences(sample)];
    sampleViews.set(sample, view = { project, seat, counts, known: new Map(), here: new BitBuilder(ids, occTable(project)).freeze(), placed: new Set(ids.filter(id => sample.seat(id) !== project.occ.get(id))) });
  }
  return view;
}
const selections = new WeakMap<Project, Map<string, readonly string[]>>();
const resolveCached = (project: Project, sample: Sample, selector: Selector): readonly string[] => into(viewOf(project, sample).known, selectorKey(selector), () => {
  const ids = resolveFresh(project, sample, selector);
  return into(memoWeak(selections, project, () => new Map<string, readonly string[]>()), ids.join('\0'), () => ids);
});
function resolveIds(project: Project, graph: Graph, sample: Sample, selector: Selector, depth = 0): readonly string[] {
  if (selector.position) {
    const named = graph.positions[selector.position];
    return named && depth === 0 ? resolveIds(project, graph, sample, named, 1) : EMPTY_LIST;
  }
  return resolveCached(project, sample, selector);
}
const read = {
  seat: (id: string) => ({ sample }: At) => sample.seat(id), here: (id: string) => ({ sample }: At) => sample.occIds.has(id), anyHere: (ids: readonly string[]) => ({ sample }: At) => ids.some(id => sample.occIds.has(id)),
  lent: (id: string) => ({ sample }: At) => sample.narration?.get(id), isLent: (id: string) => ({ sample }: At) => !!sample.narration?.has(id), reference: ({ sample }: At) => sample.reference, label: ({ sample }: At) => sample.label,
  join: (id: string) => ({ joins }: At) => joins.get(id), node: (id: string) => ({ nodes }: At) => nodes.get(id), hasTool: ({ hasTool }: At) => hasTool, taken: (key: string) => ({ consumedBy }: At) => consumedBy.get(key),
  short: (id: string) => ({ short, waits }: At) => short.get(id) ?? waits.get(id), past: (id: string) => ({ past }: At) => past.get(id), page: (id: string) => ({ graph }: At) => presentationOf(graph, id).continues,
  labels: (id: string) => ({ graph }: At) => JSON.stringify(presentationOf(graph, id).labels ?? {}), parts: (project: Project, selector: Selector) => ({ graph, sample }: At) => resolveIds(project, graph, sample, selector),
  sized: (distance: SizedDistance) => ({ sample }: At) => sizedDistance(distance, sample), position: (name: string) => ({ graph: { positions } }: At) => positions[name] ? '' : Object.keys(positions).slice(0, 8).map(n => '@' + n).join(' ') || 'none', drawn: (project: Project, join: Join) => ({ sample }: At) => smartExists(project, join, sample),
};
const pick = ({ project, look }: Ctx, selector: Selector): readonly string[] => look(read.parts(project, selector));
export const resolveSelector = (project: Project, graph: Graph, sample: Sample, selector: Selector, depth = 0): string[] => [...resolveIds(project, graph, sample, selector, depth)];

const matchesCore = (occ: Occurrence, selector: Selector): boolean =>
  (selector.name === undefined || globMatch(selector.name, occ.name))
  && (selector.parent === undefined || globMatch(selector.parent, occ.scope[occ.scope.length - 1] ?? ''))
  && (!selector.in?.length || selector.in.every(glob => occ.scope.some(segment => globMatch(glob, segment))));

const selectorPools = new WeakMap<Project, { size: number; ordered: string[]; pools: Map<string, { ids: readonly string[]; bits: PartSet }> }>();
function selectorPool(project: Project, selector: Selector): { ids: readonly string[]; bits: PartSet } {
  let index = selectorPools.get(project);
  if (index?.size !== project.occ.size) selectorPools.set(project, index = { size: project.occ.size, ordered: byCentre(project.occ.keys(), id => project.occ.get(id)), pools: new Map() });
  const { ordered, pools } = index;
  return into(pools, coreKeyOf(selector), () => {
    const scopes = (selector.in ?? []).map(glob => glob.toLowerCase());
    const ids = ordered.filter(id => {
      const occ = project.occ.get(id);
      return !!occ && (!occ.narration || scopes.includes(occ.narration.descriptor)) && matchesCore(occ, selector);
    });
    return { ids, bits: new BitBuilder(ids, occTable(project)).freeze() };
  });
}
const kept = (ids: readonly string[], keep: (id: string) => boolean): readonly string[] => {
  const out = ids.filter(keep);
  return out.length === ids.length ? ids : out.length ? out : EMPTY_LIST;
};

function resolveFresh(project: Project, sample: Sample, selector: Selector): readonly string[] {
  if (selector.occ) return kept(selector.occ, id => sampleHasOccurrence(sample, id));
  const pool = selectorPool(project, selector), { here, placed } = viewOf(project, sample);
  let ids = pool.bits.isSubsetOf(here) ? pool.ids : kept(pool.ids, id => here.has(id));
  if (ids.length > 1 && placed.size && ids.some(id => placed.has(id))) {
    const order = orderOf(project, sample);
    ids = [...ids].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0) || (a < b ? -1 : 1));
  }
  if (selector.along) ids = kept(ids, id => longestAxis(sample.seat(id)) === selector.along);
  if (!selector.seatedIn || !ids.length) return ids;
  const at = sample.reference ?? sample, holders = resolveCached(project, at, selector.seatedIn);
  return kept(ids, id => holders.some(h => h !== id && seatedIn(project, at, id, h)));
}

const ALONG_MARGIN_MM = 0.1, longestAxisMemo = new WeakMap<Seat, Axis | null>();
export const longestAxis = (seat: Seat | undefined): Axis | null => seat ? memoWeak(longestAxisMemo, seat, () => {
  const size = [0, 1, 2].map(k => (seat.box.max[k] ?? 0) - (seat.box.min[k] ?? 0));
  const k = size.indexOf(Math.max(...size));
  return size.every((v, i) => i === k || (size[k] ?? 0) - v > ALONG_MARGIN_MM) ? (AXES[k] ?? null) : null;
}) : null;

const shapes = (project: Project): ReturnType<typeof faceLibrary> => { try { return faceLibrary(project); } catch { return null; } };
function holderMeshes(project: Project, id: string): readonly PartMesh[] {
  const geomId = project.occ.get(id)?.geomId;
  if (!geomId) return [];
  try { return faceLibrary(project)?.meshes(geomId) ?? []; } catch { return []; }
}
const hasHolderMeshes = (project: Project, id: string): boolean => holderMeshes(project, id).length > 0;
export function seatedIn(project: Project, sample: Pick<Sample, 'seat'>, id: string, holder: string): boolean {
  const part = sample.seat(id), around = sample.seat(holder);
  return !!part && !!around && boxesOverlap(part.box, around.box, 1) && seatedWithin(part, around, holderMeshes(project, holder));
}

const byCentre = (ids: Iterable<string>, seat: SeatOf): string[] => {
  const centre = (id: string): Vec3 => seat(id)?.center ?? [0, 0, 0];
  return [...ids].sort((a, b) => {
    const ca = centre(a), cb = centre(b);
    return ca[0] - cb[0] || ca[1] - cb[1] || ca[2] - cb[2] || (a < b ? -1 : 1);
  });
};
function orderOf(project: Project, sample: Sample): ReadonlyMap<string, number> {
  return viewOf(project, sample).order ??= new Map(byCentre(admittedOccurrences(sample), id => sample.seat(id)).map((id, i) => [id, i]));
}

function levenshtein(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0] ?? 0;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j] ?? 0;
      row[j] = Math.min(tmp + 1, (row[j - 1] ?? 0) + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length] ?? 0;
}

export function closeNames(project: Project, selector: Selector, limit = 6): string[] {
  const wanted = (selector.name ?? '').toLowerCase().replace(/\*/g, '');
  const names = new Map<string, number>();
  for (const occ of project.occ.values()) if (!selector.in || selector.in.every(glob => occ.scope.some(segment => globMatch(glob, segment)))) names.set(occ.name, (names.get(occ.name) ?? 0) + 1);
  return [...names.keys()].map(name => {
    const lower = name.toLowerCase();
    return { name, score: wanted && lower.includes(wanted) ? 0 : levenshtein(wanted, lower) / Math.max(1, wanted.length, lower.length) };
  })
    .sort((a, b) => a.score - b.score || (a.name < b.name ? -1 : 1)).slice(0, limit).map(s => `${s.name} (${names.get(s.name)} placed)`);
}

export function partsText(project: Project, ids: Iterable<string>): string {
  const counts = new Map<string, number>();
  for (const id of ids) {
    const n = occName(project, id);
    counts.set(n, (counts.get(n) ?? 0) + 1);
  }
  return [...counts].map(([name, n]) => n > 1 ? `${n}x ${name}` : name).join(', ');
}
const boxOfIds = (seat: SeatOf, ids: Iterable<string>): Box => boxOf([...ids].flatMap(id => {
  const at = seat(id);
  return at ? [at.box] : [];
}));

function setDistance(seat: SeatOf, a: readonly string[], b: readonly string[]): number {
  let best = Infinity;
  for (const x of a) {
    const bx = seat(x)?.box;
    if (bx) for (const y of b) {
      const by = seat(y)?.box;
      if (by && (best = Math.min(best, boxDistance(bx, by))) === 0) return 0;
    }
  }
  return best;
}

const toolSampleOf = (given: Sample): Sample => {
  const sample = Object.defineProperties({}, Object.getOwnPropertyDescriptors(given)) as Sample;
  sample.seat = id => given.seat(realOf(id));
  return sample;
};
interface StandingState { positions: Map<string, Vec3>; short: Map<string, boolean>; turned: Set<string> }
interface Step { order: number; occ: readonly string[]; set: PartSet; first: number; unit: boolean }
type PastArrival = Pick<Arrival, 'kind' | 'order' | 'occ' | 'unit' | 'held' | 'screw' | 'short'> & { into?: Vec3 | null; moved?: Pick<Arrival, 'dir' | 'distance'> };
interface PastWork { join: Pick<Join, 'id' | 'verb' | 'motion' | 'returns'> & { partly: boolean }; inst: Pick<Instance, 'id' | 'origin' | 'startParts' | 'baseParts' | 'partsAfter'> & { arrivals: PastArrival[] } }
const pastWork = ({ id, verb, motion, returns, parts }: Join, { arrivals, ...inst }: Instance): PastWork => ({
  join: { id, verb, ...(motion ? { motion } : {}), ...(returns !== undefined ? { returns } : {}), partly: !!parts?.length },
  inst: { id: inst.id, origin: inst.origin, startParts: inst.startParts, baseParts: inst.baseParts, partsAfter: inst.partsAfter, arrivals: arrivals.map(({ kind, order, occ, unit, held, screw, short, ...a }, i) => ({ kind, order, occ, unit, screw, ...(held !== undefined ? { held } : {}), ...(short !== undefined ? { short, into: rawInsertionDir(arrivals[i] as Arrival) } : {}), ...(kind === 'actuate' ? { moved: { dir: a.dir, distance: a.distance } } : {}) })) },
});
interface UnitPast extends PastWork { state: number; turn: number; place: number; prev: UnitPast | undefined; units: UnitPast[]; start: PartSet; base: PartSet; steps: Step[]; fastenings: { occ: readonly string[]; state: FastenerState }[]; standing?: StandingState; history?: { state: number; units: readonly UnitPast[] } }
interface Behind { state: number; own: UnitPast | undefined; history: readonly UnitPast[]; joined: readonly UnitPast[] }

const sameList = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
const oneOf = <T extends { state: number }>(list: T[], same: (was: T) => boolean, make: () => T, state: number): T => {
  const known = list.find(same) ?? make();
  known.state = state;
  if (!list.includes(known)) keepNew(list, known, state);
  return known;
};
function behindOf(kept: Kept, project: Project, instance: string, partsAfter: readonly string[]): (at: At) => Behind {
  const parts = partsListed(partsAfter, occTable(project)), reached = new WeakMap<object, number>();
  const lands = ({ steps }: UnitPast): number => steps.reduce((n, { first }) => parts.hasId(first) ? n + 1 : n, 0);
  return ({ past, landed, went }) => {
    const own = past.get(instance), history = historyOf(own, kept.state), mine = memoWeak(reached, own ?? NO_PAST, () => history.reduce((n, unit) => n + lands(unit), 0));
    let all = 0;
    for (const first of landed) if (parts.hasId(first)) all++;
    const held = all === mine ? null : new Set(history), joined = held ? inTurn([...history, ...went.filter(unit => !held.has(unit) && lands(unit) > 0)]) : history;
    return oneOf(memoWeak(kept.behinds, own ?? NO_PAST, () => []), was => was.history === history && sameList(was.joined, joined), () => ({ state: kept.state, own, history, joined }), kept.state);
  };
}
const NO_PAST = {}, NO_HISTORY: readonly UnitPast[] = [];
function historyOf(own: UnitPast | undefined, state: number): readonly UnitPast[] {
  if (!own) return NO_HISTORY;
  if (own.history?.state === state) return own.history.units;
  const seen = new Set<UnitPast>(), queue: (UnitPast | undefined)[] = [own];
  while (queue.length) for (let unit = queue.pop(); unit && !seen.has(unit); unit = unit.prev) {
    seen.add(unit);
    queue.push(...unit.units);
  }
  const units = inTurn([...seen]), was = own.history?.units;
  own.history = { state, units: was && sameList(was, units) ? was : units };
  return own.history.units;
}
const inTurn = (units: UnitPast[]): UnitPast[] => units.sort((a, b) => a.turn - b.turn || a.place - b.place);
const inOrder = <A extends Pick<Arrival, 'order'>>(arrivals: readonly A[]): A[] => [...arrivals].sort((x, y) => x.order - y.order);

function grow({ kept: { lists, state } }: Ctx, base: readonly string[], added: readonly string[]): string[] {
  const grown = into(into(lists, base, () => new Map<string, Grown>()), added.join('\0'), () => {
    const held = new Set(base), more = added.filter(p => !held.has(p) && held.add(p));
    return { state, list: more.length ? [...base, ...more] : base as string[] };
  });
  grown.state = state;
  return grown.list;
}

function standingOf(project: Project, unit: UnitPast | undefined): StandingState {
  if (!unit) return { positions: new Map(), short: new Map(), turned: new Set() };
  return unit.standing ??= (() => {
    const { positions, short, turned } = standingOf(project, unit.prev), st: StandingState = { positions: new Map(positions), short: new Map(short), turned: new Set(turned) }, { join, inst } = unit;
    for (const a of inOrder(inst.arrivals)) {
      const intoDir = a.into;
      if (intoDir) for (const q of a.occ) {
        st.short.set(q, !a.unit);
        st.positions.set(q, scale(intoDir, a.short ?? 0));
      }
      else if (a.kind === 'push') { for (const q of a.occ) if (st.short.delete(q)) st.positions.delete(q); }
      else if (a.kind === 'retighten') {
        for (const q of a.occ) if (st.short.get(q)) {
          const [thread, ...more] = threadPartners(project, q);
          st.short.set(q, false);
          st.positions.set(q, (!more.length && thread && st.positions.get(thread)) || [0, 0, 0]);
        }
      }
      else if (a.kind === 'actuate' && join.returns === false) for (const q of a.occ) {
        const at = join.motion?.kind === 'translate' && a.moved?.dir && !st.turned.has(q) ? add(st.positions.get(q) ?? [0, 0, 0], scale(a.moved.dir, a.moved.distance)) : null;
        if (!at) {
          st.positions.delete(q);
          st.turned.add(q);
        }
        else {
          st.positions.set(q, at);
          if (len(at) <= 1e-6 && st.short.has(q)) st.short.set(q, false);
        }
      }
    }
    return st;
  })();
}

const unitIds = new WeakMap<UnitPast, number>();
let unitCount = 0;
const unitKey = (unit: UnitPast | undefined): number => unit ? memoWeak(unitIds, unit, () => ++unitCount) : 0;
const pastKey = ({ join, inst: { origin, startParts, baseParts, partsAfter, arrivals, id } }: PastWork, place: number, prev: UnitPast | undefined, units: readonly UnitPast[]): string => sha256(JSON.stringify([join, id, place, unitKey(prev), units.map(unitKey), [origin, startParts, baseParts, partsAfter].map(listKey), arrivals.map(({ occ, ...a }) => [listKey(occ), a])]));

const works = new WeakMap<Instance, PastWork>();
function recordNode({ project, kept: { pasts, state, units: known } }: Shared, at: At, node: NodeModel, turn: number): void {
  const table = occTable(project);
  for (const [place, inst] of node.instances.entries()) {
    for (const a of inst.waits ?? []) for (const p of a.occ) at.waits.set(p, a);
    if (!inst.arrivals.length) continue;
    for (const a of inst.arrivals) if (a.short && rawInsertionDir(a)) for (const p of a.occ) at.short.set(p, a);
    const prev = at.past.get(inst.id), units = inst.arrivals.flatMap(a => a.kind === 'unit' && a.unit ? at.past.get(a.unit) ?? [] : []), work = memoWeak(works, inst, () => pastWork(node.join, inst));
    const unit = oneOf(memoWeak(pasts, inst, () => []), was => was.prev === prev && sameList(was.units, units), () => into(known, pastKey(work, place, prev, units), () => ({
      ...work, state: 0, turn, place, prev, units, start: partsListed(inst.startParts, table), base: partsListed(inst.baseParts, table),
      steps: inst.arrivals.flatMap(({ kind, order, occ }) => kind === 'actuate' || kind === 'unscrew' || kind === 'retighten' ? [] : [{ order, occ, set: partsListed(occ, table), first: table.tryId(occ[0] ?? ''), unit: kind === 'unit' && occ.length >= 2 }]),
      fastenings: inOrder(inst.arrivals).flatMap(a => { const state = fastenerTransition(a); return state ? [{ occ: a.occ, state }] : []; }),
    })), state);
    unit.turn = turn;
    at.past.set(inst.id, unit);
    if (unit.steps.length) at.went.push(unit);
    for (const { first } of unit.steps) at.landed.push(first);
  }
}

interface Link { at: number; id: string; slides: boolean; members: { part: number; role: string; screw: boolean }[]; screws: { part: number; id: string }[] }
interface Linkage { ids: PartTable; near: number[][]; links: Link[][]; boxes: Float64Array; now: Float64Array; count: number; listed: WeakMap<readonly string[], readonly number[]>; unscrewed: WeakMap<readonly string[], Link[]> }
const linkages = new WeakMap<Project, Linkage>();
const linkageOf = (project: Project): Linkage => memoWeak(linkages, project, () => readLinkage(project));
function readLinkage(project: Project): Linkage {
  const ids = occTable(project), grid = spatialGrid3d<{ part: number; box: Box }>(25, (dx, dy, dz) => dx * dy * dz > 512), all = [...project.occ].map(([id, { box }]) => ({ part: ids.idOf(id), box }));
  for (const at of all) grid.add(at, at.box);
  const boxes = new Float64Array(ids.size * 6);
  for (const { part, box } of all) boxes.set([...box.min, ...box.max], part * 6);
  const near: number[][] = [], links: Link[][] = [], read = new Map<Connection, Link>();
  for (const { part, box } of all) near[part] = [...new Set((grid.query(box, 1e-2, 512) ?? all).flatMap(other => other.part !== part && boxDistance(box, other.box) <= 1e-3 ? [other.part] : []))];
  for (const [id, list] of project.connectionsOf) links[ids.idOf(id)] = list.map(c => into(read, c, () => {
    const members = c.members.map(m => ({ part: ids.idOf(m.occId), role: m.role, screw: m.role === 'fastener' || !!project.occ.get(m.occId)?.fastener }));
    return { at: read.size, id: c.id, slides: c.kind === 'slides-on', members, screws: c.members.flatMap(m => m.role !== 'threaded-into' && project.occ.get(m.occId)?.fastener ? [{ part: ids.idOf(m.occId), id: m.occId }] : []) };
  }));
  return { ids, near, links, boxes, now: boxes.slice(), count: read.size, listed: new WeakMap(), unscrewed: new WeakMap() };
}
const UNIT = 1, MOVER = 2, LINKED = 4, STILL = 8, PENDING = 16, STAY = 32, ASKED = 64;

function cargoOf(ctx: Ctx, inst: Instance, moving: readonly string[], motion?: Motion): { rides: string[]; unknown: string[]; fastened: string[] } {
  type Test = (part: number) => boolean;
  const linkage = linkageOf(ctx.project), { ids, near, links, boxes, count } = linkage, straight = motion?.kind === 'translate';
  const idsOf = (list: readonly string[]): readonly number[] => memoWeak(linkage.listed, list, () => list.map(id => ids.idOf(id)));
  const setOf = (list: readonly string[]): PartSet => partsListed(list, ids);
  const unit = idsOf(inst.partsAfter), mover = idsOf(moving), flags = new Uint8Array(ids.size), rides = new Set<number>(), unknown = new Set<number>();
  const is = (part: number, flag: number): boolean => ((flags[part] as number) & flag) !== 0, mark = (part: number, flag: number): void => { flags[part] = (flags[part] as number) | flag; }, drop = (part: number, flag: number): void => { flags[part] = (flags[part] as number) & ~flag; };
  for (const p of unit) mark(p, UNIT);
  for (const p of mover) mark(p, MOVER);
  const inUnit: Test = p => is(p, UNIT), moves: Test = p => is(p, MOVER), isFixed: Test = p => ((flags[p] as number) & (UNIT | MOVER)) === UNIT, linksOf = (p: number): readonly Link[] => links[p] ?? [];
  const pivots = pivotPairs(ctx, inst, new Set(moving), motion), pivoted = (link: Link, a: number, b: number): boolean => pivots.size > 0 && pivots.has(pivotPair(link.id, ids.nameOf(a), ids.nameOf(b)));
  const { own, history, joined } = ctx.look(behindOf(ctx.kept, ctx.project, inst.id, inst.partsAfter));
  const { positions, short } = standingOf(ctx.project, own), shorted = new Set([...short].flatMap(([id, is]) => is ? [ids.idOf(id)] : [])), loose = new Set<number>();
  for (const { fastenings } of history) for (const { occ, state } of fastenings) for (const p of idsOf(occ)) if (looseFastener(state)) loose.add(p); else loose.delete(p);
  const tight: Test = p => !loose.has(p) && !shorted.has(p);
  let requestedAxis = straight ? parseDirection(motion?.dir) : null;
  if (straight && typeof motion?.dir === 'string' && motion.dir.startsWith('part:') && motion.through) {
    const anchors = moving.filter(q => matches(ctx, motion.through as Selector, q));
    if (anchors.length === 1) requestedAxis = relativeDir(ctx, motion.dir, anchors, moving);
  }
  const travelled = new Set<string>();
  if (requestedAxis) for (const { join, inst: { id, arrivals: all, partsAfter } } of history) if (id === inst.id && join.verb === 'actuate') {
    const { motion: went, returns } = join, arrivals = all.filter(a => a.kind === 'actuate'), whole = !join.partly || new Set(arrivals.flatMap(a => a.occ)).size >= partsAfter.length;
    if (went?.kind !== 'translate') { if (returns === false) for (const a of arrivals) for (const q of a.occ) travelled.delete(q); }
    else if (!whole) for (const { moved, occ } of arrivals) if (moved?.dir && moved.distance > 1e-6 && Math.abs(dot(moved.dir, requestedAxis)) > (1 - 1e-6) * len(moved.dir) * len(requestedAxis)) for (const q of occ) travelled.add(q);
  }
  const articulated = (p: number, test: Test): boolean => linksOf(p).some(link => (link.slides || pivots.size > 0) && link.members.some(m => test(m.part) && (link.slides || pivoted(link, p, m.part))));
  const separatesMechanism = straight && (mover.some(p => articulated(p, isFixed)) || moving.some(q => len(positions.get(q) ?? [0, 0, 0]) > 1e-6 || travelled.has(q)));
  const threaded = (a: Link['members'][number], b: Link['members'][number]): boolean => (a.screw && !shorted.has(a.part) && b.role === 'threaded-into') || (a.role === 'threaded-into' && b.screw && !shorted.has(b.part));
  const released = new Set<Link>();
  if (straight) {
    const seen = new Uint8Array(count), freed = (link: Link): boolean => !link.screws.some(m => inUnit(m.part) && tight(m.part)) && link.screws.some(m => inUnit(m.part) || ctx.here(m.id));
    for (const link of [...memoWeak(linkage.unscrewed, inst.partsAfter, () => unit.flatMap(p => linksOf(p).filter(link => link.screws.length > 0 && !link.screws.some(m => inUnit(m.part))))), ...[...loose, ...shorted].flatMap(p => inUnit(p) ? linksOf(p) : [])]) {
      if (seen[link.at] || !link.screws.length) continue;
      seen[link.at] = 1;
      if (!freed(link)) continue;
      released.add(link);
      for (const m of link.members) if (!moves(m.part) && !link.members.some(o => moves(o.part) && threaded(m, o))) mark(m.part, STAY);
    }
  }
  const fastened = (p: number, test: Test): boolean => linksOf(p).some(link => {
    if (link.slides) return false;
    const self = released.has(link) ? link.members.find(m => m.part === p) : null;
    return link.members.some(m => test(m.part) && !pivoted(link, p, m.part) && (!self || threaded(self, m)));
  });
  const linked = new Set(mover.flatMap(p => linksOf(p).flatMap(link => link.members.flatMap(m => isFixed(m.part) ? [m.part] : []))));
  for (const p of linked) if (fastened(p, moves)) mark(p, LINKED);
  const fastenedMover = linked.size ? unit.filter(p => is(p, LINKED)) : [], unitSet = setOf(inst.partsAfter), moverSet = setOf(moving);
  const names = (parts: Iterable<number>): string[] => [...parts].map(p => ids.nameOf(p)), answer = (): ReturnType<typeof cargoOf> => {
    const bridges = new Set(fastenedMover.filter(p => fastened(p, q => q !== p && isFixed(q)) || !rides.add(p)));
    return { rides: names(rides), unknown: names([...unknown].filter(p => !rides.has(p) && !bridges.has(p))), fastened: names([...bridges].filter(p => !rides.has(p))) };
  };
  let asked = 0;
  const asks: { prior: PastWork['inst']; parts: number[]; received: Test }[] = [];
  for (const { inst: prior, start, base, steps } of joined) {
    let onto: boolean | undefined;
    for (const { order, occ, set, first } of steps) {
      if (!inUnit(first) || !set.isSubsetOf(unitSet)) continue;
      const earlier = steps.filter(step => step.order < order);
      if (!(onto ??= spansOverlap(start, moverSet) || spansOverlap(base, moverSet)) && !earlier.some(step => spansOverlap(step.set, moverSet))) continue;
      const parts = idsOf(occ).filter(p => !is(p, MOVER | STAY));
      for (const p of parts) if (!is(p, ASKED | LINKED)) { mark(p, ASKED); asked++; }
      if (parts.length) asks.push({ prior, parts, received: p => start.hasId(p) || base.hasId(p) || (inUnit(p) && earlier.some(step => step.set.hasId(p))) });
    }
  }
  if (!asks.length) return answer();
  if (linkage.now.length < ids.size * 6) linkage.now = new Float64Array(ids.size * 6);
  const { now } = linkage, group = new Int32Array(flags.length), groups = new Map<string, number>(), lists: number[][] = [[]];
  for (const p of unit) for (let k = p * 6; k < p * 6 + 6; k++) now[k] = boxes[k] as number;
  const put = (id: string, name: string, off: Vec3, box: Box | null | undefined): void => {
    const p = ids.idOf(id);
    if (!inUnit(p)) return;
    group[p] = into(groups, name, () => lists.push([]) - 1);
    for (let k = 0; k < 6; k++) now[p * 6 + k] = box ? numAt(k < 3 ? box.min : box.max, k % 3) + numAt(off, k % 3) : NaN;
  };
  for (const [id, off] of positions) if (off[0] !== 0 || off[1] !== 0 || off[2] !== 0) put(id, off.join(), off, ctx.seat(id)?.box);
  for (const id of inst.partsAfter) if (isStandIn(id) || ctx.seat(id) !== ctx.project.occ.get(id)) put(id, id, positions.get(id) ?? [0, 0, 0], ctx.seat(id)?.box);
  for (const p of unit) (lists[group[p] as number] as number[]).push(p);
  const seated = (p: number): boolean => !Number.isNaN(now[p * 6]), around = lists.map(list => [0, 1, 2, 3, 4, 5].map(k => list.reduce((far, p) => Number.isNaN(now[p * 6]) ? far : k < 3 ? Math.min(far, now[p * 6 + k] as number) : Math.max(far, now[p * 6 + k] as number), k < 3 ? Infinity : -Infinity)));
  const nearList = (p: number, g: number): boolean => [0, 1, 2].every(k => (now[p * 6 + k] as number) <= (around[g]?.[k + 3] ?? 0) + 2e-3 && (now[p * 6 + k + 3] as number) >= (around[g]?.[k] ?? 0) - 2e-3);
  const meets = (a: number, b: number): boolean => {
    const gap = (k: number): number => Math.max(0, (now[b * 6 + k] as number) - (now[a * 6 + k + 3] as number), (now[a * 6 + k] as number) - (now[b * 6 + k + 3] as number)), x = gap(0);
    if (!(x <= 1e-3)) return false;
    const y = gap(1), z = y <= 1e-3 ? gap(2) : 1;
    return z <= 1e-3 && Math.hypot(x, y, z) <= 1e-3;
  };
  const touches = (p: number, test: Test): boolean => (test(p) && seated(p)) || (near[p] ?? []).some(q => group[q] === group[p] && inUnit(q) && test(q)) || lists.some((list, g) => g !== group[p] && nearList(p, g) && list.some(q => test(q) && meets(p, q)));
  const still: number[] = [], open = lists.map(() => 0), hold = (p: number): void => {
    if (is(p, STILL)) return;
    if (is(p, PENDING)) (open[group[p] as number] as number)--;
    if (is(p, ASKED)) asked--;
    drop(p, PENDING);
    mark(p, STILL);
    still.push(p);
  };
  for (const p of linked) if (!is(p, LINKED) && articulated(p, moves)) hold(p);
  for (const { inst: prior, start, base, steps } of joined) for (const { order, occ: arrived, set: piece, first, unit: arrivesWhole } of steps) {
    if (!arrivesWhole || !isFixed(first) || is(first, LINKED)) continue;
    const occ = idsOf(arrived), inPiece: Test = p => piece.hasId(p);
    if (occ.every(p => is(p, STILL)) || !occ.every(isFixed) || occ.some(p => is(p, LINKED))) continue;
    if (occ.some(p => linksOf(p).some(link => (link.slides || released.has(link)) && link.members.filter(m => inPiece(m.part)).length > 1))) continue;
    if (!occ.some(p => fastened(p, q => isFixed(q) && !inPiece(q)))) {
      const earlier = new Set(prior.arrivals.flatMap(before => before.order < order ? idsOf(before.occ).filter(p => inUnit(p) && !inPiece(p)) : []));
      const received: Test = p => start.hasId(p) || base.hasId(p) || earlier.has(p), onMover: Test = p => moves(p) && inUnit(p) && received(p), onRest: Test = p => isFixed(p) && !inPiece(p) && received(p);
      if (mover.some(onMover)) { if (occ.some(p => touches(p, onMover)) || !occ.some(p => touches(p, onRest))) continue; }
      else if (!earlier.size && ![prior.startParts, prior.baseParts].some(list => idsOf(list).some(p => inUnit(p) && !inPiece(p)))) continue;
    }
    occ.forEach(hold);
  }
  for (const p of unit) if (((flags[p] as number) & (MOVER | STILL | LINKED)) === 0) { mark(p, PENDING); (open[group[p] as number] as number)++; }
  const onMover = new Map<number, boolean>(), touchesMover = (p: number): boolean => into(onMover, p, () => touches(p, moves));
  while (still.length && asked) {
    const p = still.pop() as number;
    for (const link of linksOf(p)) if (!link.slides) {
      const self = released.has(link) ? link.members.find(m => m.part === p) : null;
      for (const m of link.members) if (is(m.part, PENDING) && !pivoted(link, m.part, p) && (!self || threaded(m, self))) hold(m.part);
    }
    for (const q of near[p] ?? []) if (is(q, PENDING) && group[q] === group[p] && !touchesMover(q)) hold(q);
    for (const [g, list] of lists.entries()) if (open[g] && g !== group[p] && nearList(p, g)) for (const q of list) if (is(q, PENDING) && meets(p, q) && !touchesMover(q)) hold(q);
  }
  for (const { prior, parts, received } of asks) {
    const held: Test = p => moves(p) && received(p), rest: Test = p => isFixed(p) && received(p);
    let anyRest: boolean | undefined;
    for (const p of parts) if (is(p, LINKED) ? !is(p, STILL) : is(p, PENDING) && !articulated(p, moves)) {
      if (!(anyRest ??= unit.some(rest))) { rides.add(p); continue; }
      const toMover = fastened(p, held), toRest = fastened(p, rest);
      if (toMover !== toRest) { if (toMover) rides.add(p); continue; }
      const onHeld = touches(p, held), onRest = touches(p, rest);
      if (onHeld !== onRest) { if (onHeld) rides.add(p); continue; }
      if (!onHeld && !onRest && separatesMechanism && prior.origin.length && prior.origin.every(id => !moves(ids.idOf(id)))) continue;
      unknown.add(p);
    }
  }
  return answer();
}

const pivotPair = (connection: string, a: string, b: string): string => `${connection}|${a < b ? `${a}|${b}` : `${b}|${a}`}`;
function pivotPairs(ctx: Ctx, inst: Instance, mover: ReadonlySet<string>, motion?: Motion): ReadonlySet<string> {
  const axis = motion?.kind === 'hinge' && Number(motion.angle) && motion.through ? parseDirection(motion.axis) : null;
  if (!axis || !motion?.through) return EMPTY_STRING_SET;
  const out = new Set<string>();
  const eligible = ctx.project.connections.filter(c => c.kind === 'pivots-on' && c.status === 'verified' && c.axis && Math.abs(dot(unit(c.axis), axis)) > 1 - 1e-6 && c.members.filter(m => m.role === 'bearing').length === 1 && c.members.some(m => m.role === 'fastener'));
  const installed = new Set(inst.partsAfter);
  const through = pick(ctx, motion.through).filter(id => installed.has(id));
  if (!through.length || !through.every(id => eligible.some(c => c.members.some(m => m.role === 'fastener' && m.occId === id)))) return out;
  const origin = ctx.seat(must(through[0], 'through'))?.center;
  if (!origin || through.some(id => {
    const c = ctx.seat(id)?.center;
    return !c || len(cross(sub(c, origin), axis)) > HINGE_LINE_MM;
  })) return out;
  for (const c of eligible) {
    const bearing = must(c.members.find(m => m.role === 'bearing'), 'bearing');
    if (mover.has(bearing.occId)) for (const m of c.members) if (m !== bearing) out.add(pivotPair(c.id, bearing.occId, m.occId));
  }
  return out;
}

function connected(project: Project, a: readonly string[], b: ReadonlySet<string>): boolean {
  for (const id of a) for (const connection of project.connectionsOf.get(id) ?? []) if (connection.members.some(m => b.has(m.occId))) return true;
  return false;
}
function sharedPath(project: Project, a: string, b: string): number {
  const pa = project.occ.get(a)?.path ?? [], pb = project.occ.get(b)?.path ?? [];
  let n = 0;
  while (n < pa.length - 1 && n < pb.length - 1 && pa[n] === pb[n]) n++;
  return n;
}

interface InstanceRank { at: number; linked: number; depth: number; distance: number }
function rankInstances(project: Project, seat: SeatOf, target: readonly string[], instances: readonly { parts: readonly string[]; origin?: readonly string[]; index?: number }[]): InstanceRank[] {
  const wanted = new Set(target), scored = instances.map(({ parts, origin, index = 0 }, at) => ({
    at, index, linked: (parts.length <= target.length ? connected(project, parts, wanted) : connected(project, target, new Set(parts))) ? 1 : 0,
    depth: Math.max(0, ...target.flatMap(m => (origin ?? parts).map(o => sharedPath(project, m, o)))), get distance() { const d = setDistance(seat, target, parts); Object.defineProperty(this, 'distance', { value: d }); return d; },
  }));
  return scored.sort((a, b) => b.linked - a.linked || b.depth - a.depth || a.distance - b.distance || a.index - b.index || a.at - b.at);
}

function bindInstance(project: Project, seat: SeatOf, moving: readonly string[], instances: readonly { parts: string[]; origin?: string[] }[]): { index: number } | { tie: [number, number] } | { none: true } {
  if (instances.length <= 1) return instances.length ? { index: 0 } : { none: true };
  const [best, second] = rankInstances(project, seat, moving, instances) as [InstanceRank, InstanceRank];
  if (second.linked !== best.linked || second.depth !== best.depth) return { index: best.at };
  if (!Number.isFinite(best.distance)) return { none: true };
  return second.distance - best.distance < BIND_TIE_MM ? { tie: [best.at, second.at] } : { index: best.at };
}

function axisPierces(box: Box, point: Vec3, axis: Vec3, tol: number): boolean {
  let t0 = -Infinity, t1 = Infinity;
  for (let i = 0; i < 3; i++) {
    const lo = (box.min[i] ?? 0) - tol;
    const hi = (box.max[i] ?? 0) + tol;
    const p = point[i] ?? 0;
    const d = axis[i] ?? 0;
    if (Math.abs(d) < 1e-12) {
      if (p < lo || p > hi) return false;
      continue;
    }
    let a = (lo - p) / d, b = (hi - p) / d;
    if (a > b) [a, b] = [b, a];
    if ((t0 = Math.max(t0, a)) > (t1 = Math.min(t1, b))) return false;
  }
  return true;
}

const angleDeg = (a: Vec3, b: Vec3): number => Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b))))) * 180 / Math.PI;

interface At {
  graph: Graph;
  joins: ReadonlyMap<string, Join>;
  hasTool: boolean;
  sample: Sample;
  nodes: Map<string, NodeModel>;
  claims: SampleModel['owner']
  consumedBy: Map<string, { join: string; role: 'base' | 'input'; where: string }>
  tip: Map<string, string>;
  filterHits: Map<string, number>;
  problems: Problem[];
  past: Map<string, UnitPast>;
  went: UnitPast[];
  landed: number[];
  short: Map<string, Arrival>;
  waits: Map<string, Arrival>;
  rest?: string[];
  taken?: Set<string>
}
interface Kept { state: number; graph: Graph | null; movable: PartSet; joins: Map<string, { state: number; text: string; join: Join }>; forks: Map<Join, Forks>; lists: Map<readonly string[], Map<string, Grown>>; pasts: WeakMap<Instance, UnitPast[]>; units: Map<string, UnitPast>; behinds: WeakMap<object, Behind[]>; settled: WeakMap<NodeModel, Map<string, NodeModel>>; written: Map<Join, Map<string, Written>>; facts: PlayFacts; copies: KnownCopies; builds: Map<Sample, Built>; plans: Map<string, StepPlan> }
interface Laid { present: Map<string, ReadonlySet<string>>; instanceOf: Map<string, string>; problems: Problem[] }
interface Built { model: SampleModel; shape: string; laid: Laid; copies?: Map<string, JoinCopies>; plan?: string }
interface Shared { project: Project; kept: Kept }
interface Ctx extends Shared {
  sample: SeenSample;
  readonly label: string;
  readonly hasTool: boolean;
  joins: Pick<ReadonlyMap<string, Join>, 'get'>;
  seat: SeatOf;
  here: (part: string) => boolean;
  node: (join: string) => NodeModel | undefined;
  problems: Problem[];
  shared: boolean;
  look: <T>(read: (at: At) => T) => T;
  act: (change: (at: At) => void) => void
}
interface SeenSample { seat: SeatOf; readonly reference: Sample | undefined; narration: Pick<ReadonlyMap<string, Occurrence>, 'get' | 'has'> }
interface Grown { state: number; list: string[] }
type Read = readonly [read: (at: At) => unknown, seen: unknown];
interface Fork { state: number; trail: readonly Read[]; read?: (at: At) => unknown; next?: Map<unknown, Fork>; done?: { node: NodeModel; acts: ((at: At) => void)[] } }
interface Forks { from: Fork | null; nodes: Map<string, NodeModel> }

const inventoryOf = (project: Project, sample: Sample): string[] => [...sample.occIds].filter(id => !project.background.has(id) && !isStandIn(id));

function claim(ctx: Ctx, join: Join, named: readonly string[], role: 'base' | 'input' | 'given' | 'reference', where: string = role): void {
  ctx.act(claiming(ctx.project, join, [...named], role, where));
}
function claiming(project: Project, join: Join, ids: readonly string[], role: 'base' | 'input' | 'given' | 'reference', where: string): (at: At) => void {
  const owner = { join: join.id, role, where };
  return at => {
    if (at.taken && !isRest(join)) for (const id of ids) at.taken.add(id);
    for (const id of ids) {
      const claimed = at.claims.get(id);
      const prior = at.sample.occIds.has(id) || claimed?.join === join.id ? claimed : undefined;
      if (prior && prior.join !== join.id) say(at, join.id, 'JOINED_TWICE', `${occName(project, id)} (${id}) is already ${prior.role === 'reference' ? 'a reference' : prior.role === 'given' ? 'given' : 'joined'} in ${prior.join}, so ${join.id} cannot join it again`, { alternatives: [`remove it from ${join.id}`, `remove it from ${prior.join}`, 'later motion of an installed unit is an actuate of the whole unit'] });
      else if (prior) say(at, join.id, 'JOINED_TWICE', `${occName(project, id)} (${id}) is named twice in ${join.id}, by ${prior.where ?? prior.role} and by ${where}: a part arrives once`, { alternatives: [`narrow ${where} or ${prior.where ?? prior.role} so only one names it`] });
      else at.claims.set(id, owner);
    }
  };
}

function selectorParts(ctx: Ctx, join: Join, selector: Selector, where: string): readonly string[] {
  const ids = pick(ctx, selector);
  const { position } = selector, known = position && ctx.look(read.position(position));
  if (known) failJoin(ctx, join, 'UNKNOWN_POSITION', `${where} names position ${position}, which is not defined`, { alternatives: known === 'none' ? [] : known.split(' ') });
  if (selector.seatedIn) {
    const unread = pick(ctx, selector.seatedIn).filter(h => !hasHolderMeshes(ctx.project, h));
    if (unread.length) fail(ctx, join, 'GEOMETRY_UNAVAILABLE', `${where}.seatedIn: ${partsText(ctx.project, unread)} ${unread.length === 1 ? 'has' : 'have'} no Builder mesh in ${ctx.project.dataset}'s library, so which parts are seated in ${unread.length === 1 ? 'it' : 'them'} is not decided`);
  }
  for (const key of ['seatedIn', 'along'] as const) if (selector[key]) {
    if (ids.length > 0) incHit(ctx, `${join.id}|${where}.${key}`, ids.length);
    else {
      const { [key]: _dropped, ...unfiltered } = selector;
      if (pick(ctx, unfiltered).length) incHit(ctx, `${join.id}|${where}.${key}`, 0);
    }
  }
  return ids;
}

function connectedMembers(sample: { seat: SeatOf; readonly reference?: Sample | undefined }, part: string, candidates: readonly string[]): string[] {
  const at = sample.reference ?? sample;
  const left = new Set(candidates.filter(id => id !== part));
  const reached = new Set<string>();
  for (const queue = [part]; queue.length;) {
    const box = at.seat(queue.pop() as string)?.box;
    if (box) for (const id of [...left]) {
      const other = at.seat(id)?.box;
      if (other && boxDistance(box, other) <= SUPPLIED_TOUCH_MM) {
        left.delete(id);
        reached.add(id);
        queue.push(id);
      }
    }
  }
  return candidates.filter(id => reached.has(id));
}

function preinstalled(ctx: Ctx, join: Join, selector: Selector, holder: string, where: string, role: 'base' | 'input'): string[] {
  if (!selector.with?.length && !selector.supplied?.length) return [];
  const at = ctx.sample.reference ?? ctx.sample, seated: string[] = [];
  if (selector.with?.length) {
    if (!hasHolderMeshes(ctx.project, holder)) fail(ctx, join, 'GEOMETRY_UNAVAILABLE', `${where}.with: ${occName(ctx.project, holder)} has no Builder mesh in ${ctx.project.dataset}'s library, so which parts are installed in it is not decided`);
    selector.with.forEach((entry, i) => {
      const kept = pick(ctx, entry).filter(id => id !== holder && seatedIn(ctx.project, at, id, holder));
      incHit(ctx, `${join.id}|${where}.with[${i}]`, kept.length);
      seated.push(...kept);
    });
  }
  const cargo = [...new Set(seated)];
  claim(ctx, join, cargo, role, `${where}.with`);
  if (selector.supplied?.length) {
    const own = new Set(pick(ctx, selector));
    const named = selector.supplied.map(entry => pick(ctx, entry).filter(id => !own.has(id)));
    const members = new Set(connectedMembers(ctx.sample, holder, [...new Set(named.flat())]));
    const supplied: string[] = [];
    named.forEach((ids, i) => {
      const kept = ids.filter(id => members.has(id));
      incHit(ctx, `${join.id}|${where}.supplied[${i}]`, kept.length);
      for (const id of kept) if (!cargo.includes(id) && !supplied.includes(id)) supplied.push(id);
    });
    claim(ctx, join, supplied, role, `${where}.supplied`);
    cargo.push(...supplied);
  }
  return cargo;
}

function suppliedSelection(project: Project, graph: Graph, sample: Sample, form: Selector): Set<string> | null {
  const own = resolveIds(project, graph, sample, form);
  const named = [...new Set((form.supplied ?? []).flatMap(entry => resolveIds(project, graph, sample, entry)))].filter(id => !own.includes(id));
  const out = new Set(own);
  for (const part of own) for (const id of connectedMembers(sample, part, named)) {
    if (out.has(id)) return null;
    out.add(id);
  }
  return out;
}

export function suppliedFormOf(project: Project, graph: Graph, join: Join): string[] {
  if (join.verb !== 'given' || !join.parts?.length) return [];
  const samples = project.samples;
  const listed = new Map(samples.map(sample => [sample, new Set((join.parts ?? []).flatMap(sel => resolveIds(project, graph, sample, sel)))]));
  const nameOf = (id: string): string => project.occ.get(id)?.name ?? id;
  const strip = (segment: string): string => segment.replace(/:\d+$/, '');
  const takes = (form: Selector, sample: Sample): boolean => resolveIds(project, graph, sample, form).length > 0;
  const exact = (form: Selector): boolean => [...listed].every(([sample, ids]) => {
    const own = resolveIds(project, graph, sample, form);
    if (!own.length) return true;
    const taken = own.length === 1 ? suppliedSelection(project, graph, sample, form) : null;
    return !!taken && taken.size === ids.size && [...taken].every(id => ids.has(id));
  });
  const forms: Selector[] = [];
  for (const [sample, set] of listed) {
    const ids = [...set];
    if (ids.length < 2 || forms.some(form => takes(form, sample))) continue;
    const volume = (id: string): number => {
      const b = sample.seat(id)?.box;
      return b ? boxVolume(b) : 0;
    };
    const unique = ids.filter(id => ids.filter(other => nameOf(other) === nameOf(id)).length === 1);
    const primary = [...(unique.length ? unique : ids)].sort((a, b) => volume(b) - volume(a) || (a < b ? -1 : 1))[0] as string;
    if (connectedMembers(sample, primary, ids).length !== ids.length - 1) return [];
    const paths = ids.map(id => project.occ.get(id)?.path ?? []);
    let depth = 0;
    while (paths.every(p => p.length - 1 > depth && p[depth] === paths[0]?.[depth])) depth++;
    const holder = paths[0]?.slice(0, depth) ?? [];
    const scope = holder.length ? [strip(holder[holder.length - 1] ?? '')] : undefined;
    const under = holder.length ? [...admittedOccurrences(sample)].filter(id => {
      const p = project.occ.get(id)?.path ?? [];
      return p.length > depth && holder.every((seg, i) => p[i] === seg);
    }) : [];
    const whole = !!scope && under.length === ids.length && under.every(id => ids.includes(id));
    const named = (id: string): Selector => ({ name: nameOf(id), ...(scope ? { in: scope } : {}) });
    const entries = whole ? [{ name: '*', in: scope } as Selector] : [...new Map(ids.filter(id => id !== primary).map(id => [JSON.stringify(named(id)), named(id)])).values()];
    const above = (project.occ.get(primary)?.path ?? []).slice(0, -1).map(strip);
    const scopes: Selector[] = [scope ? { in: scope } : {}, ...(above.length ? [{ parent: above[above.length - 1] as string }, { in: [...new Set(above)] }] : [])];
    const axis = longestAxis(sample.seat(primary));
    const at = sample.reference ?? sample;
    const box = at.seat(primary)?.box;
    const seat = box ? [...admittedOccurrences(sample)].filter(id => id !== primary && !set.has(id) && !!at.seat(id) && boxesOverlap(box, (at.seat(id) as Seat).box) && seatedIn(project, at, primary, id)).sort((a, b) => volume(a) - volume(b))[0] : undefined;
    const seatScope = seat ? (project.occ.get(seat)?.path ?? []).slice(0, -1).map(strip) : [];
    const narrowings: Selector[] = [{}, ...(axis ? [{ along: axis }] : []), ...(seat ? [{ seatedIn: { name: nameOf(seat), ...(seatScope.length ? { in: [...new Set(seatScope)] } : {}) } }] : [])];
    const form = [...new Map(narrowings.flatMap(narrow => scopes.map(where => ({ name: nameOf(primary), ...where, ...narrow, supplied: entries }))).map(f => [JSON.stringify(f), f])).values()].find(exact);
    if (!form) return [];
    forms.push(form);
    if (forms.length > 4) return [];
  }
  for (const [sample, ids] of listed) if (ids.size && forms.filter(form => takes(form, sample)).length !== 1) return [];
  return forms.map(form => `{"part": ${JSON.stringify(form)}}`);
}

const headSide = (seat: Seat | undefined): Vec3 | null => seat?.fastener?.head ?? null;

function warnLeadingSide(ctx: Ctx, join: Join, sample: string, where: string, id: string, approach: Vec3 | null | undefined, receivers: readonly string[] = []): void {
  const piece = ctx.seat(id), turned = piece?.directional;
  if (!piece || !turned || headSide(piece) || !approach || len(approach) < 1e-9) return;
  const from = unit(approach);
  if (angleDeg(from, scale(turned.trailing, -1)) > FASTENER_AXIS_TOL_DEG) return;
  const boundaries = receivers.filter(p => p !== id && carrierSurrounds(ctx.seat(p), piece, from) && boxesOverlap(piece.box, must(ctx.seat(p), 'receiver').box, 1)).map(p => receiverEnclosure(piece, must(ctx.seat(p), 'receiver'), holderMeshes(ctx.project, p), from));
  const boundary = boundaries.includes('bore') ? 'bore' : boundaries.length && boundaries.every(s => s === 'open') ? 'open' : 'unproven';
  if (boundary === 'open') {
    fail(ctx, join, 'ENTRY_THROUGH_OPEN_GAP', `${where}: the receiver has an open lateral gap, not a closed bore at ${occName(ctx.project, id)}; leading-end classification establishes no collision or clearance`, { sample, warning: true, subject: id });
    return;
  }
  if (boundary === 'unproven') fail(ctx, join, 'ENTRY_SIDE_UNPROVEN', `${where}: receiver geometry does not establish whether ${occName(ctx.project, id)} enters a closed bore or an open gap; its directional warning is unproven`, { sample, warning: true, subject: id });
  fail(ctx, join, 'ARRIVAL_FROM_LEADING_SIDE', `${where}: ${occName(ctx.project, id)} arrives from ${dirText(from)}, its narrow end's side, so its wide end (knurl or flange) would go in first. It arrives from its wide end's side, ${dirText(turned.trailing)}`, { sample, warning: true, subject: id, alternatives: [`how.dir: "${dirText(turned.trailing)}"`] });
}

function carrierSurrounds(carrier: Seat | undefined, piece: Seat | undefined, axis: Vec3): boolean {
  if (!carrier || !piece) return false;
  const body = piece.directional?.leadingRadius;
  return orthoBasis(axis).every(d => {
    const [c0, c1] = extentAlong(carrier.box, d);
    const [p0, p1] = extentAlong(piece.box, d);
    return c1 - c0 >= (body !== undefined ? 2 * body : p1 - p0) - 1e-6;
  });
}

const CARDINAL_AXES: readonly [string, Vec3][] = [['+x', [1, 0, 0]], ['-x', [-1, 0, 0]], ['+y', [0, 1, 0]], ['-y', [0, -1, 0]], ['+z', [0, 0, 1]], ['-z', [0, 0, -1]]];
export function directionsWithHead(head: Vec3 | null, digits?: number): [string, Vec3][] {
  const dirs: [string, Vec3][] = [...CARDINAL_AXES];
  if (head && !dirs.some(([, v]) => len(sub(v, head)) < 1e-6)) dirs.push([`head ${dirText(digits === undefined ? head : roundVec(head, digits))}`, head]);
  return dirs;
}

export function relativeDirection(
  token: string,
  opts: { seat?: Seat | undefined; base?: Seat | undefined; moving?: readonly string[]; baseParts?: readonly string[]; seatOf?: SeatOf; rot?: FrameRotation | undefined; baseRot?: FrameRotation | undefined; inferredHead?: boolean },
): Vec3 | null {
  const trimmed = token.trim(), m = /^(-?)(head|axis)$/.exec(trimmed);
  if (m) {
    const fact = opts.seat?.fastener;
    const v = m[2] === 'head' ? (fact?.head ?? (opts.inferredHead ? fact?.inferredHead : null) ?? null) : (fact?.axis ?? null);
    if (!v) return null;
    const dir = m[1] === '-' ? scale(v, -1) : v;
    return opts.rot ? unit(transformDir(opts.rot.matrix, dir)) : dir;
  }
  if (trimmed.startsWith('base:') || trimmed.startsWith('part:')) {
    const isPart = trimmed.startsWith('part:');
    const local = parseDirection(trimmed.slice(5));
    const target = isPart ? opts.seat : opts.base;
    const r = isPart ? opts.rot : opts.baseRot;
    if (!local || !target) return null;
    const world = unit(transformDir(target.world, local));
    return r ? unit(transformDir(r.matrix, world)) : world;
  }
  if ((trimmed === 'outward' || trimmed === 'inward') && opts.seatOf && opts.moving && opts.baseParts) {
    const out = sub(boxCenter(boxOfIds(opts.seatOf, opts.moving)), boxCenter(boxOfIds(opts.seatOf, opts.baseParts)));
    return len(out) < 1e-6 ? null : trimmed === 'inward' ? scale(unit(out), -1) : unit(out);
  }
  return null;
}

const RELATIVE = new Set(['outward', 'inward', 'axis', '-axis']);
const isRelative = (dir: unknown): dir is string => typeof dir === 'string' && (RELATIVE.has(dir) || dir.startsWith('base:') || dir.startsWith('part:'));
const relativeDir = (ctx: Ctx, token: string, moving: readonly string[], baseParts: readonly string[], origin: readonly string[] = baseParts): Vec3 | null =>
  relativeDirection(token, { seat: ctx.seat(moving[0] ?? ''), base: ctx.seat(origin[0] ?? ''), moving, baseParts, seatOf: ctx.seat });

function sizedDistance({ size, times = 1, plus = 0, least = -Infinity }: SizedDistance, { sizes = {}, params }: Sample): number | string {
  const range = Object.hasOwn(sizes, size) ? sizes[size] : undefined, at = Number(params[size] ?? range?.written);
  if (!range || !Number.isFinite(at)) return `how.distance follows "${size}", which is no size this build is offered in. ${Object.keys(sizes).length ? `It can follow ${Object.keys(sizes).join(', ')}` : 'It is offered in one size only, so give the distance in mm'}`;
  const { written, lowest, highest, first, last, step } = range, bend = (least - plus) / times, onStep = (value: number): boolean => value > first - 1e-6 && value < last + 1e-6 && Math.abs(value - first - Math.round((value - first) / step) * step) < 1e-6;
  const off = ([[written, 'the size the CAD is drawn at'], [lowest, 'the lowest size'], [highest, 'the highest size'], [bend > lowest && bend < highest ? bend : first, 'where least begins']] as const).find(([value]) => !onStep(value));
  if (off) return `how.distance follows "${size}", which the guide knows from ${first} in steps of ${step}. ${round(off[0], 3)}, ${off[1]}, is not on a step, so the start would be wrong near it. Put it on a step, or give the distance in mm`;
  const start = (value: number): number => Math.max(least, plus + times * value), bad = [lowest, highest].find(value => !(start(value) > 0 && start(value) < Infinity));
  return bad === undefined ? start(Math.min(highest, Math.max(lowest, at))) : `how.distance comes to ${start(bad)} at ${size} ${bad}. It must be a positive number of millimetres at every size`;
}
function distanceOf(ctx: Ctx, join: Join, { distance }: Pick<How, 'distance'>): number {
  const own = literalOf(distance) ?? 0, mm = typeof own === 'number' ? own : ctx.look(read.sized(own));
  if (typeof mm === 'number') return mm;
  if (!ctx.problems.some(known => known.join === join.id && known.message === mm)) failJoin(ctx, join, 'SIZED_DISTANCE', mm);
  return NaN;
}

function resolveDirection(ctx: Ctx, join: Join, how: How, moving: readonly string[], where: string, baseParts: readonly string[] = [], fastenerCheck = true, origin: readonly string[] = baseParts): Vec3 | null {
  if (how.kind === 'screw' || how.kind === 'stack' || how.kind === 'path') return null;
  const distance = distanceOf(ctx, join, how);
  if (how.distance !== undefined && !(distance > 0)) {
    if (!Number.isNaN(distance)) failJoin(ctx, join, 'ZERO_MOVE', `${where}: distance ${distance} moves nothing. Give a positive distance in mm`);
    return null;
  }
  const d = isRelative(how.dir) ? relativeDir(ctx, how.dir, moving, baseParts, origin) : parseDirection(how.dir);
  if (!d) {
    failJoin(ctx, join, 'BAD_DIRECTION', `${where}: dir ${JSON.stringify(how.dir)} is not a direction. Use an axis such as "+z" or "-x", "outward" or "inward" (relative to the base), "axis" or "-axis" (the part's own axis), "base:-y" (the base part's frame), "part:+x" (the arriving part or unit's frame), or a non-zero [x, y, z] in the CAD frame`);
    return null;
  }
  if (fastenerCheck) for (const id of moving) {
    const head = headSide(ctx.seat(id));
    if (head && typeof literalOf(how.distance) === 'object') {
      failJoin(ctx, join, 'SIZED_DISTANCE', `${where}.how.distance follows a size, and ${ctx.project.occ.get(id)?.name} is a fastener, which turns on its way in. Give the distance in mm`);
      break;
    }
    if (head && angleDeg(d, head) > FASTENER_AXIS_TOL_DEG) {
      fail(ctx, join, 'FASTENER_OFF_AXIS', `${where}: ${ctx.project.occ.get(id)?.name} is a fastener and arrives along its own axis from its head side (${dirText(head)}), not ${dirText(d)}`, { alternatives: ['how: {kind: "screw"}', `how: {kind: "${how.kind}", dir: "${dirText(head)}"}`] });
      break;
    }
  }
  return d;
}

function dirText(d: Vec3): string {
  const names = ['x', 'y', 'z'];
  for (let i = 0; i < 3; i++) if (Math.abs(Math.abs(d[i] ?? 0) - 1) < 1e-3) return ((d[i] ?? 0) > 0 ? '+' : '-') + names[i];
  return '[' + d.map(x => Math.round(x * 1000) / 1000).join(', ') + ']';
}

const mm = (v: number): string => String(round(v, 2));
const pointText = (p: Vec3): string => `(${p.map(mm).join(', ')})`;
const offLine = (p: Vec3, point: Vec3, dir: Vec3): number => len(cross(sub(p, point), unit(dir)));
function lineMiss(box: Box, point: Vec3, dir: Vec3): number {
  if (axisPierces(box, point, dir, 0)) return 0;
  let lo = 0, hi = 1;
  while (!axisPierces(box, point, dir, hi) && hi < 1e5) hi *= 2;
  for (let n = 0; n < 30; n++) {
    const mid = (lo + hi) / 2;
    if (axisPierces(box, point, dir, mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}
interface SpatialGrid<T> {
  add(item: T, box: Box): void;
  query(box: Box, grow?: number, maxVolume?: number): T[] | null
}
function spatialGrid3d<T>(cellSize: number, tooWide: (dx: number, dy: number, dz: number) => boolean): SpatialGrid<T> {
  const cells = new Map<string, T[]>(), wide: T[] = [];
  const bounds = (box: Box, grow = 0): [number, number, number, number, number, number] | null => {
    const b: [number, number, number, number, number, number] = [Math.floor((box.min[0] - grow) / cellSize), Math.floor((box.min[1] - grow) / cellSize), Math.floor((box.min[2] - grow) / cellSize), Math.floor((box.max[0] + grow) / cellSize), Math.floor((box.max[1] + grow) / cellSize), Math.floor((box.max[2] + grow) / cellSize)];
    return b.every(Number.isFinite) ? b : null;
  };
  return {
    add(item, box) {
      const b = bounds(box);
      if (!b || tooWide(b[3] - b[0] + 1, b[4] - b[1] + 1, b[5] - b[2] + 1)) {
        wide.push(item);
        return;
      }
      for (let x = b[0]; x <= b[3]; x++) for (let y = b[1]; y <= b[4]; y++) for (let z = b[2]; z <= b[5]; z++) pushTo(cells, `${x},${y},${z}`, item);
    },
    query(box, grow = 0, maxVolume = Infinity) {
      const b = bounds(box, grow);
      if (!b || (b[3] - b[0] + 1) * (b[4] - b[1] + 1) * (b[5] - b[2] + 1) > maxVolume) return null;
      const out = [...wide];
      for (let x = b[0]; x <= b[3]; x++) for (let y = b[1]; y <= b[4]; y++) for (let z = b[2]; z <= b[5]; z++) {
        const list = cells.get(`${x},${y},${z}`);
        if (list) out.push(...list);
      }
      return out;
    },
  };
}
const PLACE_CELL_MM = 64;
const PLACE_SPAN_CELLS = 4;
const placesOf = new WeakMap<Sample, SpatialGrid<{ id: string; box: Box }>>();
function placesNear(sample: Sample, seat: SeatOf, region: Box): { id: string; box: Box }[] {
  const grid = memoWeak(placesOf, sample, () => {
    const g = spatialGrid3d<{ id: string; box: Box }>(PLACE_CELL_MM, (dx, dy, dz) => dx > PLACE_SPAN_CELLS || dy > PLACE_SPAN_CELLS || dz > PLACE_SPAN_CELLS);
    for (const id of sample.occIds) {
      const box = seat(id)?.box;
      if (box) g.add({ id, box }, box);
    }
    return g;
  }), found = new Map<string, Box>();
  for (const c of grid.query(region) ?? []) if (!found.has(c.id) && boxesOverlap(c.box, region)) found.set(c.id, c.box);
  return [...found].map(([id, box]) => ({ id, box }));
}
const ownAxes = new WeakMap<Seat, Vec3 | null>();
const ownAxis = (seat: Seat | undefined): Vec3 | null => seat ? memoWeak(ownAxes, seat, () => readOwnAxis(seat)) : null;
function readOwnAxis(seat: Seat): Vec3 | null {
  if (seat.fastener) return unit(seat.fastener.axis);
  const bounds = seat.local ?? transformBox(invertRigid(seat.world), seat.box);
  const e = [0, 1, 2].map(i => (bounds.max[i] ?? 0) - (bounds.min[i] ?? 0));
  const same = (a: number, b: number): boolean => Math.abs(a - b) <= Math.max(0.05, 0.02 * Math.max(a, b));
  for (let i = 0; i < 3; i++) {
    const [a, b] = [0, 1, 2].filter(j => j !== i).map(j => e[j] as number) as [number, number];
    if (same(a, b) && !same(a, e[i] as number)) return unit(transformDir(seat.world, [i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0]));
  }
  return null;
}
const axisAngle = (a: Vec3, b: Vec3): number => Math.min(angleDeg(a, b), angleDeg(a, scale(b, -1)));
const pivotText = (pivot: Pivot): string => `${selectorText(pivot.part)} ${pivot.at ? `at ${JSON.stringify(pivot.at)}` : `point ${JSON.stringify(pivot.point)}`}`;
const isTriple = (point: unknown): point is Vec3 => asVec3(point) !== null;
const nodeOf = (ctx: Ctx, id: string): NodeModel | undefined => ctx.node(id);
const relativeVia = (how: How): boolean => (how.via ?? []).some(point => !isTriple(point));

function pathLegs(ctx: Ctx, join: Join, how: How, where: string, moving: readonly string[] = [], baseParts: readonly string[] = [], origin: readonly string[] = baseParts): Vec3[] | null {
  const legs: Vec3[] = [];
  const bad = (message: string, code = 'BAD_DIRECTION'): null => {
    failJoin(ctx, join, code, `${where}: ${message}`);
    return null;
  };
  let seatRelative = false;
  for (const point of how.via ?? []) {
    if (isRecord(point)) {
      if (point['from'] !== 'start' || !isTriple(point['at']) || Object.keys(point).some(k => k !== 'from' && k !== 'at')) return bad('a pickup waypoint is {from: "start", at: [x, y, z]} in mm');
      if (seatRelative) return bad('start-relative waypoints must precede all seat-relative waypoints');
      legs.push(point['at']);
      continue;
    }
    seatRelative = true;
    if (isTriple(point)) {
      legs.push(point);
      continue;
    }
    if (!Array.isArray(point) || !point.length) return bad('path waypoints are [x, y, z] offsets from the seat in mm, or lists of moves [{dir, distance}]');
    let sum: Vec3 = [0, 0, 0];
    for (const move of point) {
      const term = move as { dir?: unknown; distance?: unknown };
      const distance = Number(term?.distance);
      if (!term || typeof term !== 'object' || !Number.isFinite(distance)) return bad('a waypoint move is {dir, distance: mm}');
      const d = term.dir === 'head' || isRelative(term.dir) ? relativeDir(ctx, term.dir, moving, baseParts, origin) : parseDirection(term.dir);
      if (!d) return bad(`waypoint move dir ${JSON.stringify(term.dir)} is not a direction here (head needs a fastener, base:<axis> a base part, part:<axis> an arriving part or unit)`);
      sum = add(sum, scale(d, distance));
    }
    legs.push(sum);
  }
  if (!legs.length) return bad('a path needs at least one waypoint away from the seat', 'ZERO_MOVE');
  return legs.some(v => len(v) < 1e-6) ? bad('a waypoint at the seat moves nothing, the seat is the implicit last point', 'ZERO_MOVE') : legs;
}

function joinLabel(ctx: Ctx, join: Join, startParts: readonly string[]): string {
  if (join.name) return join.name;
  const cont = continues(join);
  return cont ? nodeOf(ctx, cont)?.label ?? cont : startParts[0] ? occName(ctx.project, startParts[0]) : join.id;
}

const matches = (ctx: Ctx, selector: Selector, id: string): boolean => partsListed(pick(ctx, selector), occTable(ctx.project)).has(id);

function takeInstances(ctx: Ctx, join: Join, result: string, choice: { count?: number | undefined; in?: string[] | undefined; origin?: Selector | undefined }, role: 'base' | 'input', where: string, target: readonly string[] = []): Instance[] {
  const node = nodeOf(ctx, result);
  if (!node?.exists) return [];
  if (role === 'input' && node.join.verb === 'reference' && node.instances.some(i => ctx.look(read.anyHere(i.partsAfter)))) {
    fail(ctx, join, 'REFERENCE_MOVES', `${result} is a reference (shown, never installed), so ${join.id} cannot move it as an input`, { alternatives: [`use it as the base: base: {result: "${result}"}`] });
    return [];
  }
  const { in: within, origin } = choice;
  const scoped = within ? node.instances.filter(inst => inst.origin.some(id => matches(ctx, { in: within }, id))) : origin ? node.instances.filter(inst => inst.origin.some(id => matches(ctx, origin, id))) : node.instances;
  const free: Instance[] = [];
  for (const inst of scoped) {
    const prior = ctx.look(read.taken(`${result}|${inst.id}`));
    if (prior?.join === join.id) fail(ctx, join, 'JOINED_TWICE', `${node.label} (${partsText(ctx.project, inst.origin)}) from ${result} is named twice in ${join.id}, by ${prior.where} and by ${where}: a unit is used once`, { subject: inst.id, alternatives: [`give ${where} or ${prior.where} its own in, so they take different instances`, 'remove one of them'] });
    else if (prior) {
      if (choice.count === undefined) fail(ctx, join, 'RESULT_CONSUMED', `${where}: ${node.label} (${partsText(ctx.project, inst.origin)}) from ${result} is already ${prior.role === 'base' ? 'continued' : 'installed'} by ${prior.join}, and each unit is used once`, { subject: inst.id, alternatives: [`use the result of ${ctx.look(at => at.tip.get(inst.id)) ?? prior.join}, the current end of that branch`, 'take whole instances with count or in'] });
    }
    else free.push(inst);
  }
  let picked = free;
  if (choice.count !== undefined) {
    const ranked = target.length ? rankInstances(ctx.project, ctx.seat, target, free.map(inst => ({ parts: inst.partsAfter, origin: inst.origin, index: inst.index }))).map(rank => ({ ...rank, inst: free[rank.at] as Instance })) : [...free].sort((a, b) => a.index - b.index).map(inst => ({ inst, linked: 0, depth: 0, distance: inst.index }));
    const last = ranked[choice.count - 1], next = ranked[choice.count];
    if (ranked.length < choice.count) fail(ctx, join, 'RESULT_CONSUMED', `${where} takes ${choice.count} of ${result}, and ${ranked.length} of its instances are left in ${ctx.label}`, { alternatives: ['take fewer', `check which joins take ${result} (brief)`] });
    else if (last && next && last.linked === next.linked && last.depth === next.depth && last.distance === next.distance) fail(ctx, join, 'AMBIGUOUS_INSTANCE', `${where} takes ${choice.count} of ${result}, and ${describeInstance(ctx, last.inst)} and ${describeInstance(ctx, next.inst)} are tied to it alike: which one is not decided`, { alternatives: ['name the CAD subassemblies the instances sit in with in'] });
    picked = ranked.slice(0, choice.count).map(r => r.inst);
  }
  for (const inst of picked) {
    ctx.act(tell.taken(`${result}|${inst.id}`, { join: join.id, role, where }));
  }
  if (choice.in || choice.count !== undefined || origin) incHit(ctx, `${join.id}|${where}`, picked.length);
  return picked;
}

function preparationOf(ctx: Ctx, join: Join, instances: readonly Instance[]): NonNullable<NodeModel['preparation']> {
  const out: NonNullable<NodeModel['preparation']> = [];
  for (const op of join.operations ?? []) for (const inst of instances) {
    const faces: [string, string[]][] = [];
    op.faces.forEach((f, i) => {
      for (const p of selectorParts(ctx, join, f.part, `operations.${op.id}.faces[${i}]`)) if (inst.partsAfter.includes(p)) faces.push([p, f.groups]);
    });
    if (faces.length) out.push({ id: op.id, instance: inst.id, faces });
  }
  return out;
}

function inspectionContext(ctx: Ctx, join: Join): ContextAt | undefined {
  if (!join.context) return undefined;
  const participants: ContextAt['participants'] = [];
  for (const p of join.context.participants) {
    const source = p.source, id = narrationContextId(join.id, p.id);
    let sources: string[];
    if ('result' in source) {
      const from = nodeOf(ctx, source.result);
      const declared = ctx.joins.get(source.result);
      if (declared?.verb === 'smart') {
        if (!from?.exists) continue;
        if (p.offset?.some(v => v !== 0)) {
          failJoin(ctx, join, 'CONTEXT_SMART_VIEW', `${p.id}: a native smart view keeps its driver's placement; an offset applies to occurrence views`);
          continue;
        }
        participants.push({ kind: 'smart', id, target: smartTarget(String(smartDescriptor(ctx.project, declared.descriptor ?? '')?.kind ?? 'smart'), id), source: source.result, descriptor: declared.descriptor ?? '' });
        continue;
      }
      if (borrowsScene(declared, ctx.joins)) {
        failJoin(ctx, join, 'INSPECTION_HAS_NO_RESULT', `${source.result} is an inspection, not a context source result`);
        continue;
      }
      sources = [...new Set(from?.instances.flatMap(i => i.partsAfter) ?? [])];
    } else sources = [...selectorParts(ctx, join, source.part, `context.${p.id}.source`)];
    if (sources.length) participants.push({ kind: 'occurrence', id, target: narrationDuplicateTarget(id), sources, offset: p.offset ?? [0, 0, 0] });
  }
  return participants.length ? { participants } : undefined;
}
const sceneContext = (ctx: Ctx, { base }: Join): ContextAt | undefined => {
  const before = base && 'result' in base ? nodeOf(ctx, base.result) : undefined;
  return before && (before.context ?? sceneContext(ctx, before.join));
};
const lentParts = (member: ContextMemberAt): string[] => member.kind === 'smart' ? [member.source] : member.sources;
const lentWithout = (members: ContextMemberAt[], leaves: (member: ContextMemberAt, source: string) => boolean): ContextMemberAt[] => members.flatMap((member): ContextMemberAt[] => {
  const sources = lentParts(member).filter(source => !leaves(member, source));
  return !sources.length ? [] : member.kind === 'smart' ? [member] : [{ ...member, sources }];
});
function sceneWith(scene: ContextMemberAt[], own: ContextMemberAt[]): ContextMemberAt[] {
  const placed = (member: ContextMemberAt, source: string): string => `${source}|${member.kind === 'smart' ? '' : member.offset.join()}`, shown = new Set(scene.flatMap(member => lentParts(member).map(source => placed(member, source))));
  const added = lentWithout(own, (member, source) => shown.has(placed(member, source))), again = new Set(added.flatMap(lentParts));
  return [...lentWithout(scene, (_, source) => again.has(source)), ...added];
}
const attachContext = (ctx: Ctx, join: Join, node: NodeModel, when = true): void => {
  const participants = when ? sceneWith((node.lifetime === 'step' ? sceneContext(ctx, join)?.participants : undefined) ?? [], inspectionContext(ctx, join)?.participants ?? []) : [];
  if (participants.length) node.context = { participants };
};

function expandJoin(ctx: Ctx, join: Join): NodeModel {
  const node: NodeModel = { join, exists: false, instances: [], label: join.id, chapter: join.chapter ?? '', lifetime: borrowsScene(join, ctx.joins) ? 'step' : 'result' };
  if (benchInspection(join)) {
    const unique = [...new Set((join.parts ?? []).flatMap((sel, i) => selectorParts(ctx, join, sel, `parts[${i}]`)))];
    attachContext(ctx, join, node, unique.length > 0 || !join.parts?.length);
    node.exists = unique.length > 0 || !!node.context;
    node.label = joinLabel(ctx, join, unique);
    node.chapter = join.chapter ?? node.label;
    if (!node.exists) return node;
    node.instances = [{ id: `${join.id}#0`, index: 0, origin: unique, startParts: unique, baseParts: [], arrivals: [], partsAfter: unique }];
    node.preparation = preparationOf(ctx, join, node.instances);
    return node;
  }
  if (join.verb === 'given' || join.verb === 'reference') {
    const ids = isRest(join) ? [...ctx.look(at => grow(ctx, EMPTY_LIST, at.rest ?? inventoryOf(ctx.project, at.sample)))] : [];
    (join.parts ?? []).forEach((sel, i) => ids.push(...selectorParts(ctx, join, sel, `parts[${i}]`)));
    const unique = [...new Set(ids)];
    claim(ctx, join, unique, join.verb === 'given' ? 'given' : 'reference', 'parts');
    node.exists = unique.length > 0;
    const datum = isRest(join) && join.workingFrame?.pivot ? pick(ctx, join.workingFrame.pivot.part).filter(id => unique.includes(id)) : [];
    const origin = datum.length === 1 ? [...datum, ...unique.filter(id => id !== datum[0])] : unique;
    if (node.exists) node.instances.push({ id: `${join.id}#0`, index: 0, origin, startParts: unique, baseParts: [], arrivals: [], partsAfter: unique });
    if (join.how && node.instances[0]) node.instances[0].waits = waitsOf(ctx, join, join.how, node.instances[0]);
    node.label = joinLabel(ctx, join, unique);
    node.chapter = join.chapter ?? node.label;
    return node;
  }
  if (join.verb === 'smart') {
    node.exists = !!join.descriptor && ctx.look(read.drawn(ctx.project, join));
    node.chapter = join.chapter ?? '';
    return node;
  }
  if (join.verb === 'state' && !join.base) {
    node.exists = Object.keys(join.sets ?? {}).some(k => {
      const o = ctx.joins.get(k);
      return o?.verb === 'smart' && !!o.descriptor && ctx.look(read.drawn(ctx.project, o));
    });
    return node;
  }
  const base = join.base;
  let instances: Instance[] = [];
  if (base && 'part' in base) {
    const ids = selectorParts(ctx, join, base.part, 'base');
    claim(ctx, join, ids, 'base', 'base');
    instances = ids.map((pid, i) => {
      const start = [pid, ...preinstalled(ctx, join, base.part, pid, 'base', 'base')];
      return { id: `${join.id}#${i}`, index: i, origin: [pid], startParts: start, baseParts: [], arrivals: [], partsAfter: grow(ctx, EMPTY_LIST, start) };
    });
  } else if (base) instances = takeInstances(ctx, join, base.result, base, 'base', 'base').map(inst => ({ id: inst.id, index: inst.index, origin: inst.origin, startParts: [], baseParts: inst.partsAfter, arrivals: [], partsAfter: inst.partsAfter }));
  node.exists = instances.length > 0;
  node.label = joinLabel(ctx, join, instances.flatMap(i => i.startParts));
  node.chapter = join.chapter ?? node.label;
  if (!node.exists) return node;
  for (const inst of instances) ctx.act(tell.tip(inst.id, join.id));
  const order = new Map<string, number>(instances.map(inst => [inst.id, 0]));
  const bump = (inst: Instance, by: number): number => {
    const at = order.get(inst.id) ?? 0;
    order.set(inst.id, at + by);
    return at;
  };
  const checkInstalled = (ids: Iterable<string>, action: string, alternatives?: (id: string) => string[]): void => {
    for (const id of ids) if (!instances.some(inst => inst.partsAfter.includes(id))) fail(ctx, join, 'NOT_INSTALLED', `${occName(ctx.project, id)} is not joined in ${node.label} at ${join.id}, so it cannot ${action}`, alternatives ? { alternatives: alternatives(id) } : undefined);
  };
  node.instances = instances;
  if (join.verb === 'prepare') {
    node.preparation = preparationOf(ctx, join, instances);
    attachContext(ctx, join, node, node.preparation.length > 0);
    return node;
  }
  if (statesUnit(join)) return node;
  if (inspectsUnit(join)) {
    const { named, of } = partsInUnit(ctx, join, instances);
    checkInstalled(new Set(named), 'be worked on there', id => [`move ${join.id} after the join that brings ${occName(ctx.project, id)} into the unit`, 'narrow parts to the unit with in']);
    node.worked = new Map(instances.flatMap(inst => {
      const parts = [...new Set(of(inst))];
      return parts.length ? [[inst.id, parts] as [string, string[]]] : [];
    }));
    node.preparation = preparationOf(ctx, join, instances);
    attachContext(ctx, join, node, node.worked.size > 0 || node.preparation.length > 0 || !join.parts?.length);
    return node;
  }
  if (join.verb === 'unscrew' || join.verb === 'retighten') {
    const { named: wanted, groupsOf } = partsInUnit(ctx, join, instances);
    const action = `be ${join.verb === 'unscrew' ? 'unscrewed' : 'retightened'}`;
    for (const inst of instances) {
      checkInstalled(wanted, action);
      for (const [input, ids] of groupsOf(inst).entries()) {
        const distance = join.distance ?? 6, screws = ids.flatMap(id => {
          const head = headSide(ctx.seat(id));
          if (!head) fail(ctx, join, 'NOT_A_FASTENER', `${occName(ctx.project, id)} has no fastener axis and head side, so it cannot ${action}`);
          return head ? [arrival({ input, kind: join.verb as 'unscrew' | 'retighten', occ: [id], dir: head, distance, legs: [scale(head, distance)], screw: true, order: 0 })] : [];
        });
        for (const screw of join.verb === 'retighten' ? piecesInTurn(ctx, screws) : screws) inst.arrivals.push(Object.assign(screw, { order: bump(inst, 1) }));
      }
    }
    readThreads(ctx, join, instances);
    attachContext(ctx, join, node, instances.some(i => i.arrivals.length > 0));
    return node;
  }
  if (join.verb === 'push') {
    const { named: wanted, of } = partsInUnit(ctx, join, instances);
    for (const inst of instances) {
      checkInstalled(wanted, 'be pushed home');
      const sets = new Map<Arrival, string[]>();
      for (const id of of(inst)) {
        const a = ctx.look(read.short(id));
        if (a) sets.set(a, a.occ.filter(p => inst.partsAfter.includes(p)));
        else fail(ctx, join, 'NOT_SHORT', `${join.id} pushes ${occName(ctx.project, id)} home, which did not go in short of its seat`, { alternatives: ['give its input short: <mm>', 'give its given the approach it waits at: how', 'remove it from parts'] });
      }
      if (!sets.size) continue;
      const now = standingOf(ctx.project, ctx.look(read.past(inst.id))), pushed = [...sets].flatMap(([a, occ]): Arrival[] => {
        const screws = occ.some(id => headSide(ctx.seat(id))) && !registrationOf(ctx.sample, occ[0] ?? '');
        if (!a.short) return (screws ? occ.map(id => [id]) : [occ]).map(own => ({ ...a, input: 0, kind: 'push', occ: own, order: 0, sub: 0, unit: null, approach: true, ...entryOf(ctx, join, own) }));
        const dir = rawInsertionDir(a) as Vec3;
        const left = now.short.has(occ[0] ?? '') && now.positions.get(occ[0] ?? '');
        const distance = left ? len(left) : a.short ?? 0;
        return [arrival({ kind: 'push', occ, dir, distance, legs: [scale(dir, distance)], screw: a.screw, order: 0, unit: a.kind === 'unit' ? a.unit : null, ...entryOf(ctx, join, occ) })];
      });
      const pieces = piecesOf(ctx, pushed), ways = new Map<string, Piece[]>(), named = (group: readonly Piece[]): number => Math.min(...group.map(({ listed }) => listed)), free = (piece: Piece): boolean => ![...pieces.keys()].some(other => other.screw && (other === piece || mustGoFirst(piece, other) || mustGoFirst(other, piece)));
      for (const [piece, { approach, distance }] of pieces) pushTo(ways, approach ? 'air' : JSON.stringify([distance, ...piece.way ?? []].map(v => Math.round(v * 100))), piece);
      const groups = [...ways].flatMap(([key, own]): Piece[][] => { const hung = key === 'air' ? own.map(piece => [piece]) : boltsOf(own), [a = [], b = []] = hung; return hung.length <= AT_ONCE && own.every(free) && !a.some(one => b.some(other => inTheWay(one, other))) ? [own] : hung; }).sort((a, b) => named(a) - named(b));
      const turns = new Map(groups.map(group => {
        const own = group.map(piece => pieces.get(piece) as Arrival), [first] = own as [Arrival];
        return [own.length > 1 ? { ...first, occ: own.flatMap(({ occ }) => occ), screw: group.filter(({ screw }) => screw).length === 1 } : first, own];
      }));
      for (const turn of piecesInTurn(ctx, [...turns.keys()])) { const order = bump(inst, 1); for (const one of turns.get(turn) ?? []) inst.arrivals.push(Object.assign(one, { order })); }
    }
    pushOut(ctx, instances);
    attachContext(ctx, join, node, instances.some(i => i.arrivals.length > 0));
    return node;
  }
  if (join.verb === 'actuate') {
    const page = ctx.look(read.page(join.id));
    if (page && !playsIn(nodeOf(ctx, page))) return node;
    const { named, of } = partsInUnit(ctx, join, instances);
    checkInstalled(named, 'move in it');
    for (const inst of instances) {
      const motion = join.motion;
      const own = new Set(of(inst));
      const moving = join.parts?.length ? inst.partsAfter.filter(p => own.has(p)) : [...inst.partsAfter];
      if (!moving.length) continue;
      if (join.parts?.length) {
        const { rides, unknown, fastened } = cargoOf(ctx, inst, moving, motion);
        const apart = (parts: readonly string[], message: string, alternatives: string[]): void => {
          if (parts.length) fail(ctx, join, 'PARTIAL_MOVER', message, { warning: true, alternatives });
        };
        apart(fastened, `${partsText(ctx.project, fastened)} ${fastened.length === 1 ? 'fastens' : 'fasten'} what ${join.id} moves in ${node.label} to parts that stay, by a CAD connection`, [`add ${partsText(ctx.project, fastened)} and what ${fastened.length === 1 ? 'it holds' : 'they hold'} to the parts of ${join.id}`, 'loosen the fastener first', 'say in the reason why they part here']);
        apart(rides, `${partsText(ctx.project, rides)} ${rides.length === 1 ? 'is' : 'are'} joined onto what ${join.id} moves in ${node.label} and ${rides.length === 1 ? 'stays' : 'stay'} behind`, [`add ${partsText(ctx.project, rides)} to the parts of ${join.id}`, 'say in the reason why they part here']);
        apart(unknown, `whether ${partsText(ctx.project, unknown)} ${unknown.length === 1 ? 'rides' : 'ride'} with what ${join.id} moves in ${node.label} is not established: no CAD connection, and ${unknown.length === 1 ? 'its seat touches' : 'their seats touch'} both sides or neither`, [`add ${partsText(ctx.project, unknown)} to the parts of ${join.id} if ${unknown.length === 1 ? 'it rides' : 'they ride'} along`]);
      }
      const moves: Arrival[] = [];
      for (const body of bodiesOf(ctx.sample, moving).flatMap(one => ownFrames(ctx, join, one))) {
        const physical = motion?.kind === 'turn' && motion.pivot ? turnOf(ctx, join, { axis: motion.axis, pivot: motion.pivot, angle: Number(motion.angle) }, body) : null;
        const pin = motion?.kind === 'hinge' ? motion.through : undefined;
        const anchors = pin && !body.some(id => matches(ctx, pin, id)) ? inst.partsAfter : body;
        const hinge = physical ? { axis: physical.axis, origin: physical.pivot, angle: Number(motion?.angle), through: [physical.part] } : motion?.kind === 'hinge' && motion.through ? resolveHinge(ctx, join, { kind: 'place', open: { axis: motion.axis, through: motion.through, angle: Number(motion.angle) } }, anchors, 'motion') : null;
        const d = motion?.kind === 'translate' ? straightDirection(ctx, join, motion, body) : null;
        const refused = !d && typeof motion?.dir === 'string' && motion.dir.startsWith('part:');
        if (motion?.kind === 'translate' && !refused && (!d || !(Number(motion.distance) > 0))) failJoin(ctx, join, 'ZERO_MOVE', 'a translate actuate needs dir and a positive distance');
        if (((motion?.kind === 'hinge' || motion?.kind === 'turn') && !hinge) || refused) continue;
        moves.push(arrival({ kind: 'actuate', occ: body, screw: !!d && turnsAlone(ctx, join, body, d), dir: d, distance: Number(motion?.distance ?? 0), legs: d ? [scale(d, Number(motion?.distance ?? 0))] : [], unit: inst.id, hinge, ...entryOf(ctx, join, body) }));
      }
      if (!moves.length) continue;
      const at = bump(inst, 1);
      for (const a of moves) {
        a.order = at;
        inst.arrivals.push(a);
      }
    }
    attachContext(ctx, join, node, instances.some(i => i.arrivals.length > 0));
    return node;
  }
  if (join.verb === 'tool') {
    (join.inputs ?? []).forEach((input, k) => {
      const where = `inputs[${k}]`;
      const reals = input.part ? selectorParts(ctx, join, input.part, where) : [];
      const window = new Map<string, number>();
      const side = input.part?.side;
      let sided = 0;
      for (const real of reals) {
        const found = bindInstance(ctx.project, ctx.seat, [real], instances.map(inst => ({ parts: inst.partsAfter, origin: inst.origin })));
        const target = 'index' in found ? instances[found.index] : instances.length === 1 ? instances[0] : undefined;
        if (!target) {
          fail(ctx, join, 'INSTANCE_UNBOUND', `${where}: the stand-in for ${occName(ctx.project, real)} has no base instance to go into`);
          continue;
        }
        if (side) {
          if (!onSideOf(ctx, join, target, side, real, where + '.part')) continue;
          sided++;
        }
        if (!['place', 'slide', 'path'].includes(input.how.kind)) {
          fail(ctx, join, 'BAD_SHAPE', `${where}: a stand-in goes in by place, slide or path, not ${input.how.kind}`);
          continue;
        }
        const path = input.how.kind === 'path' ? pathLegs(ctx, join, input.how, where, [real], target.partsAfter, target.origin) : null;
        if (input.how.kind === 'path' && !path) continue;
        const dir = path ? null : resolveDirection(ctx, join, input.how, [real], where, target.partsAfter, isRelative(input.how.dir), target.origin);
        const distance = path ? len(path[0] ?? [0, 0, 0]) : distanceOf(ctx, join, input.how);
        target.arrivals.push(arrival({ input: k, kind: path ? 'path' : input.how.kind, occ: [standInId(real, join.id)], dir, distance, legs: path ?? (dir ? [scale(dir, distance)] : []), order: into(window, target.id, () => bump(target, 1)), authoredDistance: input.how.distance !== undefined, ...(input.short ? { short: input.short } : {}) }));
      }
      if (side) sideHits(ctx, join, where + '.part', reals.length, sided);
    });
    shortOnLastLeg(ctx, join, instances);
    for (const inst of instances) inst.partsAfter = grow(ctx, inst.baseParts, [...inst.startParts, ...inst.arrivals.flatMap(a => a.occ)]);
    return node;
  }
  (join.inputs ?? []).forEach((input, k) => expandInput(ctx, join, instances, input, k, bump));
  shortOnLastLeg(ctx, join, instances);
  readThreads(ctx, join, instances);
  pushOut(ctx, instances);
  return node;
}

function besides(ctx: Ctx, part: string, there: readonly (readonly string[])[]): readonly string[] {
  const moved = (id: string): boolean => ctx.kept.movable.has(id) && ctx.seat(id) !== ctx.project.occ.get(id);
  if (isStandIn(part) || moved(part)) return there.flat();
  const { ids, near } = linkageOf(ctx.project), sets = there.map(list => partsListed(list, ids)), all = [...new Set(there.flat())];
  const beside = [...(near[ids.idOf(part)] ?? []).map(id => ids.nameOf(id)).filter(id => sets.some(set => set.has(id)) && !moved(id)), ...all.filter(moved)];
  const placeOf = (id: string): [number, number] => { const n = sets.findIndex(set => set.has(id)); return [n, there[n]?.indexOf(id) ?? 0]; };
  return beside.length > 1 ? beside.map(id => ({ id, at: placeOf(id) })).sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1]).map(({ id }) => id) : beside;
}
function readThreads(ctx: Ctx, join: Join, instances: readonly Instance[]): void {
  for (const inst of instances) for (const a of inst.arrivals) {
    const told = join.verb === 'join' ? join.inputs?.[a.input]?.how.thread : undefined, out = insertionDir(a);
    if (!a.screw || !out) continue;
    const driver = a.threadDriver ?? a.occ[0] ?? '', before = (): string[] => inst.arrivals.filter(b => b.order < a.order || (b.order === a.order && b.sub < a.sub)).flatMap(b => b.occ);
    const read = told?.pitch && told.length ? null : threadMeeting(shapes(ctx.project), ctx.project, ctx.seat, driver, a.threadedOnto ? [a.threadedOnto] : besides(ctx, driver, [inst.baseParts, inst.startParts, before()]), unit(out), !!a.threadedOnto)?.thread;
    const pitchMm = told?.pitch ?? read?.pitchMm, met = told?.length ?? read?.travelMm;
    const travelMm = a.kind === 'unscrew' ? a.distance : (met ?? 0) - (a.short ?? 0);
    if (pitchMm && met && travelMm > 0) a.thread = { pitchMm, travelMm };
    else if (told && !(pitchMm && met)) fail(ctx, join, 'BAD_SHAPE', `inputs[${a.input}].how.thread needs ${pitchMm ? 'its length' : met ? 'its pitch' : 'its pitch and length'} too: the part names and the CAD do not say it`);
  }
  (join.verb === 'join' ? join.inputs ?? [] : []).forEach((input, k) => {
    const mine = instances.flatMap(inst => inst.arrivals.filter(a => a.input === k));
    if (input.how.thread && mine.length && !mine.some(a => a.screw)) fail(ctx, join, 'BAD_SHAPE', `inputs[${k}].how.thread: nothing this input brings in is screwed in`);
  });
}

function unitThread(ctx: Ctx, join: Join, input: Input, where: string, parts: readonly string[], target: Instance, legs: readonly Vec3[] | null): Pick<Arrival, 'threadedOnto' | 'threadAxis' | 'threadDriver' | 'threadOrigin' | 'dir'> | null {
  const field = input.threadedInto ? 'threadedInto' : 'threadedOnto', last = legs?.at(-1);
  const mates = selectorParts(ctx, join, must(input.threadedInto ?? input.threadedOnto, 'a declared thread'), `${where}.${field}`).filter(p => target.partsAfter.includes(p));
  const given = last ? unit(last) : input.how.dir === undefined || input.how.dir === 'head' ? null : resolveDirection(ctx, join, { ...input.how, kind: 'place' }, parts, where, target.partsAfter, false, target.origin);
  if (!last && input.how.dir !== undefined && input.how.dir !== 'head' && !given) return null;
  const found = parts.flatMap(driver => {
    const at = ctx.seat(driver), out = given ?? headSide(at);
    const met = out ? threadMeeting(shapes(ctx.project), ctx.project, ctx.seat, driver, mates, out, true) : null;
    if (met && out) return [{ threadedOnto: met.mate, threadAxis: out, threadDriver: driver, threadOrigin: met.origin, dir: out }];
    const on = input.how.thread && out && at?.fastener && axisAngle(at.fastener.axis, out) <= FASTENER_AXIS_TOL_DEG ? mates.find(p => len(cross(sub(ctx.seat(p)?.center ?? at.box.max, at.center), out)) <= STACK_AXIS_TOL_MM) : undefined;
    return on && at && out ? [{ threadedOnto: on, threadAxis: out, threadDriver: driver, threadOrigin: at.center, dir: out }] : [];
  });
  if (found.length === 1) return found[0] ?? null;
  fail(ctx, join, found.length ? 'THREAD_AMBIGUOUS' : mates.length ? 'THREAD_NOT_COAXIAL' : 'THREAD_NOT_INSTALLED', `${where}.${field} must name one installed thread that one part of the unit turns in${given ? ` along ${dirText(given)}` : ''}, found ${found.length ? found.map(f => `${occName(ctx.project, f.threadDriver)} in ${occName(ctx.project, f.threadedOnto)}`).join(' and ') : 'none'}`);
  return null;
}

function shortOnLastLeg(ctx: Ctx, join: Join, instances: readonly Instance[]): void {
  for (const inst of instances) for (const a of inst.arrivals) if (a.short) {
    const last = a.legs[a.legs.length - 1] ?? (a.dir ? scale(a.dir, a.distance) : null);
    if (!last || len(last) < a.short - 1e-9 || (Math.abs(len(last) - a.short) <= 1e-9 && a.legs.length < 2)) fail(ctx, join, 'BAD_SHAPE', `inputs[${a.input}].short: ${a.short} mm short of its seat is not on its last leg into the seat (${last ? `${Math.round(len(last) * 10) / 10} mm long` : 'none'})`, { alternatives: ['a shorter short', 'start the last leg farther out'] });
  }
}

function pushOut(ctx: Ctx, instances: Instance[]): void {
  const left = new Set<string>();
  if (ctx.hasTool) for (const inst of instances) {
    const standIns = inst.baseParts.filter(isStandIn);
    if (!standIns.length) continue;
    for (const a of [...inst.arrivals]) for (const real of a.occ) for (const s of standIns) {
      if (realOf(s) !== real || left.has(s)) continue;
      const candidate = nodeOf(ctx, toolOf(s) ?? '');
      const tool = candidate?.join.verb === 'tool' ? candidate : undefined;
      const intoArr = tool?.instances.flatMap(i => i.arrivals).find(b => b.occ.includes(s));
      const out = intoArr?.legs.at(-1) ?? (intoArr?.dir ? scale(intoArr.dir, intoArr.distance) : null);
      if (!intoArr || !out || !tool) continue;
      const leave = tool.join.inputs?.[intoArr.input]?.leave;
      const dir = leave ? resolveDirection(ctx, tool.join, leave, [real], `inputs[${intoArr.input}].leave`, inst.baseParts, isRelative(leave.dir), inst.origin) : intoArr.dir;
      const distance = leave ? distanceOf(ctx, tool.join, leave) : intoArr.distance;
      left.add(s);
      inst.arrivals.push(arrival({ input: a.input, kind: 'leave', occ: [s], dir, distance, legs: leave && dir ? [scale(dir, distance)] : [out], order: a.order }));
    }
  }
  for (const inst of instances) {
    const all = grow(ctx, inst.baseParts, [...inst.startParts, ...inst.arrivals.flatMap(a => a.occ)]);
    inst.partsAfter = left.size ? grow(ctx, EMPTY_LIST, all.filter(p => !left.has(p))) : all;
  }
}

function entryOf(ctx: Ctx, join: Join, body: readonly string[]): Pick<Arrival, 'entry'> {
  const entry = (join.parts ?? []).findIndex(selector => body.some(id => matches(ctx, selector, id)));
  return entry < 0 ? {} : { entry };
}

function ownFrames(ctx: Ctx, join: Join, body: readonly string[]): string[][] {
  const { kind, dir, through } = join.motion ?? {};
  const labels = JSON.parse(ctx.look(read.labels(join.id))) as Record<string, string>;
  const named = kind === 'translate' && new Set(Object.keys(labels).filter(key => /^\d+$/.test(key)).map(key => labels[key])).size > 1;
  const framed = through && typeof dir === 'string' && dir.startsWith('part:') ? through : null;
  if (!named && !framed) return [[...body]];
  const groups = (join.parts ?? []).map(entry => body.filter(id => matches(ctx, entry, id))).filter(group => group.length);
  const whole = groups.flat().length === body.length && new Set(groups.flat()).size === body.length;
  return whole && (!framed || groups.every(group => group.filter(id => matches(ctx, framed, id)).length === 1)) ? groups : [[...body]];
}

function turnsAlone(ctx: Ctx, join: Join, body: readonly string[], dir: Vec3): boolean {
  return (join.parts?.length ?? 0) > 1 && body.every(id => {
    const seat = ctx.seat(id), axis = seat?.fastener?.axis;
    return !!axis && !!headSide(seat) && axisAngle(axis, dir) <= FASTENER_AXIS_TOL_DEG;
  });
}

function straightDirection(ctx: Ctx, join: Join, motion: Motion, body: readonly string[]): Vec3 | null {
  if (!(typeof motion.dir === 'string' && motion.dir.startsWith('part:'))) return parseDirection(motion.dir);
  const through = motion.through ? body.filter(id => matches(ctx, motion.through as Selector, id)) : [];
  if (through.length !== 1) {
    fail(ctx, join, 'BAD_DIRECTION', `motion: ${motion.dir} is read in the own frame of one part of each body it moves, and through names ${through.length} parts of ${partsText(ctx.project, body)}`, { alternatives: ['through: the one part of each moving body whose own frame the direction is in'] });
    return null;
  }
  const d = relativeDir(ctx, motion.dir, through, body);
  if (!d) fail(ctx, join, 'BAD_DIRECTION', `motion: ${JSON.stringify(motion.dir)} is not a direction in the own frame of ${partsText(ctx.project, through)}`, { alternatives: ['part:+x, part:-y and the like: an axis of the through part\'s own frame'] });
  return d;
}

function waitsOf(ctx: Ctx, join: Join, approaches: How | Approach[], inst: Instance): Arrival[] {
  const out: Arrival[] = [];
  for (const body of bodiesOf(ctx.sample, inst.startParts)) {
    const own = Array.isArray(approaches) ? approaches.filter(entry => body.some(id => matches(ctx, entry.part, id))) : [{ how: approaches }];
    if (own.length > 1) {
      fail(ctx, join, 'APPROACH_AMBIGUOUS', `how names ${own.length} approaches for one body, ${partsText(ctx.project, body)}: each body waits at the start of one`, { alternatives: ['name each body\'s approach by a part of that body only'] });
      continue;
    }
    const how = own[0]?.how;
    if (!how) continue;
    const legs = how.kind === 'path' ? pathLegs(ctx, join, how, 'how', body, inst.partsAfter, inst.origin) : null;
    if (how.kind === 'path' && !legs) continue;
    const d = how.kind === 'path' ? null : resolveDirection(ctx, join, how, body, 'how', inst.partsAfter, false, inst.origin);
    if (how.kind !== 'path' && !d) continue;
    const rock = rockOf(how);
    const rocking = rock ? turnOf(ctx, join, rock, body) : null;
    if (rock && !rocking) continue;
    const approach = legs ?? (d ? [scale(d, distanceOf(ctx, join, how))] : []);
    out.push(arrival({ kind: how.kind, occ: [...body], dir: d, distance: len(approach[0] ?? [0, 0, 0]), legs: approach, ...rockFields(rock, rocking) }));
  }
  return out;
}

function resolveHinge(ctx: Ctx, join: Join, how: How, unitParts: readonly string[], where: string): Hinged | null {
  const open = how.open;
  if (!open) return null;
  const axis = parseDirection(open.axis);
  const through = unitParts.filter(id => matches(ctx, open.through, id));
  if (!axis || !through.length) {
    fail(ctx, join, 'HINGE_UNRESOLVED', `${where}: open needs an axis direction and a hinge part inside the arriving unit, and ${!axis ? `axis ${JSON.stringify(open.axis)} is not a direction` : `${selectorText(open.through)} names no part of it`}`, { alternatives: ['through: the pin or knuckle the hinge axis passes through, for example {name: "24mm_pivot_pin"}'] });
    return null;
  }
  const origin = boxCenter(boxOfIds(ctx.seat, through));
  const off = through.map(id => ({ id, d: len(cross(sub(ctx.seat(id)?.center ?? origin, origin), axis)) })).filter(x => x.d > HINGE_LINE_MM);
  if (off.length) {
    fail(ctx, join, 'HINGE_UNRESOLVED', `${where}: ${selectorText(open.through)} names ${through.length} parts that are not on one ${dirText(axis)} line (${off.slice(0, 3).map(x => `${occName(ctx.project, x.id)} ${x.d.toFixed(1)} mm off`).join(', ')}): the turn would not be about the hinge`, { alternatives: ['narrow through to the pins or knuckles of one hinge line'] });
    return null;
  }
  return { axis, origin, angle: open.angle, through };
}

const HINGE_LINE_MM = 1;
function turnSweptBox(box: Box, axis: Vec3, origin: Vec3, degrees: number): Box {
  const n = 12;
  const rad = degrees * Math.PI / 180;
  const pts: Vec3[] = [];
  let reach = 0;
  for (const c of boxCorners(box)) {
    reach = Math.max(reach, len(cross(sub(c, origin), axis)));
    for (let i = 0; i <= n; i++) pts.push(turnPoint(c, axis, origin, rad * i / n));
  }
  return growBoxBy(boxOf(pts.map(p => ({ min: p, max: p }))), reach * Math.abs(rad) / n);
}

type Binding = ReturnType<typeof bindInstance>;
function onSideOf(ctx: Ctx, join: Join, inst: Instance, side: string, id: string, selector: string): boolean {
  const receiver = ctx.seat(inst.origin[0] ?? '');
  const at = ctx.seat(id);
  const d = relativeDir(ctx, side, [id], inst.partsAfter, inst.origin);
  if (!receiver || !at || !d) {
    fail(ctx, join, 'BAD_DIRECTION', `${selector}.side: ${side} cannot be read for ${occName(ctx.project, id)}, its instance has no seated base part`);
    return false;
  }
  const along = dot(sub(at.center, receiver.center), d);
  if (Math.abs(along) < SIDE_PLANE_MM) {
    fail(ctx, join, 'SIDE_UNDECIDED', `${selector}.side: ${occName(ctx.project, id)} sits ${Math.abs(along).toFixed(2)} mm from the plane through ${occName(ctx.project, inst.origin[0] ?? '')}'s centre across ${side}, so which side it is on is not decided`, { subject: id, alternatives: ['choose a side direction that separates the pockets clearly', 'narrow the selector with in or parent'] });
    return false;
  }
  return along > 0;
}
const sideHits = (ctx: Ctx, join: Join, selector: string, matched: number, kept: number): void => {
  if (matched) incHit(ctx, `${join.id}|${selector}.side`, kept);
};

function partsInUnit(ctx: Ctx, join: Join, instances: readonly Instance[]): { named: string[]; of: (inst: Instance) => string[]; groupsOf: (inst: Instance) => string[][] } {
  const named: string[] = [];
  const own = new Map<string, string[]>(instances.map(inst => [inst.id, []]));
  const groups = new Map(instances.map(inst => [inst.id, (join.parts ?? []).map(() => [] as string[])]));
  (join.parts ?? []).forEach((sel, i) => {
    const where = `parts[${i}]`, ids = selectorParts(ctx, join, sel, where);
    named.push(...ids);
    let matched = 0, kept = 0;
    for (const inst of instances) for (const id of ids) {
      if (!inst.partsAfter.includes(id)) continue;
      matched++;
      if (sel.side && !onSideOf(ctx, join, inst, sel.side, id, where)) continue;
      kept++;
      own.get(inst.id)?.push(id);
      groups.get(inst.id)?.[i]?.push(id);
    }
    if (sel.side) sideHits(ctx, join, where, matched, kept);
  });
  return { named, of: inst => own.get(inst.id) ?? [], groupsOf: inst => groups.get(inst.id) ?? [] };
}

function onSide(ctx: Ctx, join: Join, instances: readonly Instance[], side: string, ids: readonly string[], where: string): Map<string, Binding> {
  const kept = new Map<string, Binding>();
  const bound = new Map<string, string[]>(instances.map(inst => [inst.id, []]));
  for (const id of ids) {
    const found = bindInstance(ctx.project, ctx.seat, [id], instances.map(inst => ({ parts: [...inst.partsAfter, ...(bound.get(inst.id) ?? [])], origin: inst.origin })));
    const inst = 'index' in found ? instances[found.index] : undefined;
    if (!inst) {
      kept.set(id, found);
      continue;
    }
    bound.get(inst.id)?.push(id);
    if (onSideOf(ctx, join, inst, side, id, where + '.part')) kept.set(id, found);
  }
  sideHits(ctx, join, where + '.part', ids.length, kept.size);
  return kept;
}

function checkStackOrder(ctx: Ctx, join: Join, where: string, ordered: readonly string[], direction: Vec3): void {
  for (let n = 1; n < ordered.length; n++) {
    const a = ctx.seat(ordered[n - 1] ?? ''), b = ctx.seat(ordered[n] ?? '');
    if (!a || !b || dot(sub(b.center, a.center), direction) >= -STACK_AXIS_TOL_MM) continue;
    const separated = extentAlong(b.box, direction)[1] < extentAlong(a.box, direction)[0] - STACK_AXIS_TOL_MM;
    fail(ctx, join, separated ? 'STACK_ORDER' : 'STACK_ORDER_UNPROVEN', separated ? `${where}: the physical stack must load its deepest piece first`
      : `${where}: the axial envelopes of ${occName(ctx.project, ordered[n - 1] ?? '')} and ${occName(ctx.project, ordered[n] ?? '')} overlap; their centers cannot establish loading order. Keep the authored order pending contact-face and native route evidence`, separated ? undefined : { warning: true });
  }
}

function declaredThread(ctx: Ctx, join: Join, input: Input, where: string, id: string, target: Instance): { mate: string; axis: Vec3 } | null | 'no direction' {
  const threadSelector = must(input.threadedOnto ?? input.threadedInto, 'a declared thread');
  const threadField = input.threadedInto ? 'threadedInto' : 'threadedOnto';
  const undeclared = (code: string, message: string): null => {
    fail(ctx, join, code, `${message}: ${occName(ctx.project, id)} arrives as written, without this thread`, { warning: true });
    return null;
  };
  const named = selectorParts(ctx, join, threadSelector, where + '.' + threadField);
  const installed = named.filter(p => p !== id && target.partsAfter.includes(p));
  const nut = ctx.seat(id);
  const candidates = installed.flatMap(p => {
    const r = ctx.seat(p);
    const axis = ownAxis(r);
    return r && axis && nut && len(cross(sub(nut.center, r.center), axis)) <= STACK_AXIS_TOL_MM ? [{ id: p, axis }] : [];
  });
  if (named.length > 1 && candidates.length !== 1) return undeclared('THREAD_AMBIGUOUS', `${where}.${threadField} must resolve to one installed coaxial mate, found ${candidates.length}`);
  const mate = candidates[0];
  if (!mate) return undeclared(installed.length ? 'THREAD_NOT_COAXIAL' : 'THREAD_NOT_INSTALLED', `${where}.${threadField} names no installed mate with a physical axis through it`);
  if (input.how.dir === undefined && !input.threadedInto) {
    fail(ctx, join, 'THREAD_DIRECTION_REQUIRED', `${where}: name the free end from which the headless part threads onto its mate with how.dir`);
    return 'no direction';
  }
  const head = headSide(ctx.seat(id)), knownAxis = ctx.seat(id)?.fastener?.axis;
  if (input.threadedInto) {
    if (!head) return undeclared('THREAD_NO_HEAD', `${where}.threadedInto needs a headed screw with its own axis and head side`);
    const requested = input.how.dir === undefined || input.how.dir === 'head' ? head : resolveDirection(ctx, join, { ...input.how, kind: 'place' }, [id], where, target.partsAfter, false, target.origin);
    if (!requested || angleDeg(requested, head) > FASTENER_AXIS_TOL_DEG) return undeclared('FASTENER_OFF_AXIS', `${where}.threadedInto enters along the headed screw's own head side`);
  } else if (head) return undeclared('THREAD_HAS_HEAD', `${where}.threadedOnto is for a headless part, a headed fastener keeps its own head-side installation`);
  return knownAxis && axisAngle(knownAxis, mate.axis) > FASTENER_AXIS_TOL_DEG ? undeclared('FASTENER_OFF_AXIS', `${where}.${threadField} does not agree with the arriving part's own fastener axis`) : { mate: mate.id, axis: mate.axis };
}

function lintScrewAxis(ctx: Ctx, join: Join, where: string, id: string, threadedOn: Vec3 | null, axisOf: Vec3 | undefined): void {
  if (threadedOn && axisOf && axisAngle(threadedOn, axisOf) > FASTENER_AXIS_TOL_DEG)
    fail(ctx, join, 'FASTENER_OFF_AXIS', `${where}: ${occName(ctx.project, id)} has its own axis along ${dirText(axisOf)} and is written to screw on along ${dirText(threadedOn)}: it plays as written`, { warning: true, alternatives: ['how: {kind: "screw", dir: "axis"}', 'how: {kind: "screw", dir: "-axis"}'] });
}

function screwDirected(ctx: Ctx, join: Join, input: Input, where: string, id: string): boolean {
  const at = ctx.seat(id), axis = at?.fastener?.axis;
  if (input.how.kind !== 'screw' || input.threadedOnto || input.threadedInto || headSide(at)) return true;
  const directed = input.how.dir !== undefined || (!!axis && !!at?.fastener?.threadedOnto);
  if (directed && axis) return true;
  fail(ctx, join, 'NOT_A_FASTENER', `${where}: ${occName(ctx.project, id)} has no ${axis ? 'head side' : 'fastener axis and head side'}, ${directed ? 'so it screws in along the direction as written' : `so it cannot be screwed${axis ? ' without a direction along its axis' : ''}`}`, { ...(directed ? { warning: true } : {}), alternatives: axis ? ['how: {kind: "screw", dir: "axis"}', 'how: {kind: "screw", dir: "-axis"}', `how: {kind: "place", dir: "${dirText(axis)}"}`] : ['how: {kind: "place", dir: ...}'] });
  return directed;
}

function lintListedOrder(ctx: Ctx, join: Join, where: string, selectors: readonly Selector[], screwName: string, loaded: readonly string[]): void {
  const pieces = selectors.slice(0, -1);
  const kindsOrder = pieces.map(selectorText);
  const seen: number[] = [];
  for (const id of loaded) {
    const idx = pieces.findIndex(sel => matches(ctx, sel, id));
    if (!seen.includes(idx)) seen.push(idx);
  }
  if (seen.some((v, i) => i > 0 && v < (seen[i - 1] ?? 0)))
    fail(ctx, join, 'STACK_ORDER', `${where}: along the axis of ${screwName} the pieces load ${seen.map(i => kindsOrder[i]).join(' then ')}, not in the listed order`, { alternatives: [`stack: [${seen.map(i => JSON.stringify(kindsOrder[i])).join(', ')}, ${JSON.stringify(selectorText(must(selectors[selectors.length - 1], 'the stack screw')))}]`] });
}

function lintCarrierStack(ctx: Ctx, join: Join, where: string, carrier: string, placed: readonly string[], terminal: readonly string[], direction: Vec3, physical: boolean): void {
  for (const p of placed) if (carrierSurrounds(ctx.seat(carrier), ctx.seat(p), direction)) warnLeadingSide(ctx, join, ctx.label, where, p, direction, [carrier]);
  if (terminal.length > 1) fail(ctx, join, 'STACK_ORDER', `${where}: ${occName(ctx.project, carrier)} has more than one terminal screw`);
  for (const p of terminal) if (!headSide(ctx.seat(p))) fail(ctx, join, 'NOT_A_FASTENER', `${where}: ${occName(ctx.project, p)} is not a terminal screw with a head side`);
  for (const p of terminal) {
    const h = headSide(ctx.seat(p));
    if (h && angleDeg(direction, h) > FASTENER_AXIS_TOL_DEG) fail(ctx, join, 'FASTENER_OFF_AXIS', `${where}: ${occName(ctx.project, p)} must arrive from its own head side`);
  }
  if (physical) checkStackOrder(ctx, join, where, placed, direction);
}

type StackLine = { target: Instance; direction: Vec3; physical: ReturnType<typeof physicalRotation>; point: Vec3; box: Box };

function stackRefusals(ctx: Ctx, join: Join, input: Input, where: string, stack: {
  instances: readonly Instance[]; carriers: readonly string[]; pieces: readonly string[]; screws: readonly string[]; selectors: readonly Selector[]; entries: readonly (readonly string[])[]
  lines: ReadonlyMap<string, StackLine>; carrierOf: ReadonlyMap<string, string>; span: (carrier: string) => [number, number]
}) {
  const { instances, carriers, pieces, screws, selectors, entries, lines, carrierOf, span } = stack;
  const sample = ctx.label;
  const name = (id: string): string => occName(ctx.project, id);
  const centreOf = (id: string): Vec3 => ctx.seat(id)?.center ?? [0, 0, 0];
  const carrierSelector = input.carrier ?? must(input.axis, 'a carrier stack names a carrier or an axis').through.part;
  const lineWords = input.axis ? `authored axis ${JSON.stringify(input.axis.dir)} through ${pivotText(input.axis.through)}` : `carrier ${selectorText(carrierSelector)}`;
  const dirWhy = (from: readonly string[]): string => input.how.dir === undefined ? 'how.dir is not given' : isRelative(input.how.dir) ? `how.dir ${JSON.stringify(input.how.dir)} is relative, and reads no direction from ${from.length ? partsText(ctx.project, from) : 'no piece'} on it` : `how.dir ${JSON.stringify(input.how.dir)} is not a direction`;
  let present0: Set<string> | null = null;
  let pool: { id: string; box: Box }[] | null = null;
  let absentReads = 0;
  const presentNow = (): Set<string> => present0 ??= new Set(instances.flatMap(i => i.partsAfter));
  const nearPool = (): { id: string; box: Box }[] => {
    if (pool) return pool;
    const boxes = [...pieces, ...screws].flatMap(p => {
      const b = ctx.seat(p)?.box;
      return b ? [b] : [];
    });
    if (!boxes.length) return pool = [];
    const region = growBoxBy(boxOf(boxes), COAXIAL_NEAR_MM);
    pool = placesNear(ctx.look(at => at.sample), ctx.seat, region);
    const seen = new Set(pool.map(c => c.id));
    for (const c of [...presentNow(), ...pieces, ...screws]) {
      const b = seen.has(c) ? undefined : ctx.seat(c)?.box;
      if (b && boxesOverlap(b, region)) {
        seen.add(c);
        pool.push({ id: c, box: b });
      }
    }
    return pool;
  };
  const searchCut = new Set<string>();
  const coaxial = (p: string, dir: Vec3 | null): { id: string; off: number; axis: Vec3; span: [number, number]; covers: boolean; present: boolean } | null => {
    const at = ctx.seat(p);
    if (!at) return null;
    const mine = ownAxis(at);
    const line = mine ?? dir;
    const near: { id: string; d: number; across: number }[] = [];
    for (const c of nearPool()) {
      if (c.id === p || !boxesOverlap(c.box, at.box, COAXIAL_NEAR_MM)) continue;
      const d = boxDistance(c.box, at.box);
      if (d <= COAXIAL_NEAR_MM) near.push({ id: c.id, d, across: line ? offLine(boxCenter(c.box), at.center, line) : 0 });
    }
    const cut = near.length > COAXIAL_CANDIDATES;
    const read = cut ? near.sort((a, b) => a.across - b.across || a.d - b.d).slice(0, COAXIAL_CANDIDATES) : near;
    let best: { id: string; off: number; axis: Vec3; span: [number, number]; covers: boolean; present: boolean } | null = null;
    for (const { id: c } of read) {
      const sc = ctx.seat(c);
      const own = ownAxis(sc);
      const axis = own && dir && dot(own, dir) < 0 ? scale(own, -1) : own ?? dir;
      if (!sc || !axis || (mine && axisAngle(mine, axis) > FASTENER_AXIS_TOL_DEG)) continue;
      const off = offLine(at.center, sc.center, axis);
      if (off > STACK_AXIS_TOL_MM) continue;
      const sp = extentAlong(sc.box, unit(axis));
      const [p0, p1] = extentAlong(at.box, unit(axis));
      const covers = sp[0] <= p0 + STACK_AXIS_TOL_MM && sp[1] >= p1 - STACK_AXIS_TOL_MM;
      const here = presentNow().has(c);
      if (!best || (covers !== best.covers ? covers : here !== best.present ? here : sp[1] - sp[0] > best.span[1] - best.span[0])) best = { id: c, off, axis, span: sp, covers, present: here };
    }
    if (!best && cut) searchCut.add(p);
    return best;
  };
  const noCoaxial = (p: string): string => searchCut.has(p) ? `no coaxial part among the nearest ${COAXIAL_CANDIDATES} checked` : `coaxial with no part within ${COAXIAL_NEAR_MM} mm of it`;
  const coaxialText = (c: NonNullable<ReturnType<typeof coaxial>>): string => `coaxial with ${name(c.id)} (${mm(c.off)} mm, which spans ${mm(c.span[0])}..${mm(c.span[1])} along ${dirText(unit(c.axis))}${c.present ? '' : ', and is not present before this input'})`;
  const absent = (p: string): Problem => {
    const named = carriers.length ? `names ${partsText(ctx.project, carriers)} in this configuration, none of them present when this input plays` : 'names no part in this configuration';
    const fixed = input.axis ? parseDirection(input.axis.dir) : isRelative(input.how.dir) ? null : parseDirection(input.how.dir);
    const c = absentReads++ < COAXIAL_READS ? coaxial(p, fixed) : null;
    const selector = selectors.find((_sel, i) => entries[i]?.includes(p));
    return {
      code: 'STACK_CARRIER_UNRESOLVED', join: join.id, sample, message: `${where}: ${name(p)} needs one already present carrier: the ${lineWords} ${named}${c ? `, and ${name(p)} at ${pointText(centreOf(p))} is ${coaxialText(c)}` : ''}`,
      alternatives: [...(c?.present ? [`carrier: ${JSON.stringify({ name: name(c.id), ...(selector?.in ? { in: selector.in } : {}) })}`] : []), 'join the carrier before this input', 'name a carrier already present in the base']
    };
  };
  const noAxis = (carrier: string, why: string): Problem => ({ code: 'STACK_AXIS_UNRESOLVED', join: join.id, sample, message: `${where}: ${name(carrier)} needs an explicit loading direction or physical axis: ${why}`, alternatives: [`how.dir: "+x".."-z", the way the pieces load onto it`, `axis: {dir: "+x".."-z", through: {part: ${JSON.stringify({ name: name(carrier) })}, at: [0.5, 0.5, 0.5]}} (its centre)`] });
  const offAxis = (i: number, list: readonly string[]): { message: string; alternatives: string[] } => {
    const lineOf = (p: string): string => {
      const box = ctx.seat(p)?.box;
      const miss = (c: string): number => {
        const l = lines.get(c);
        return box && l ? lineMiss(box, l.point, l.direction) : 0;
      };
      return must([...lines.keys()].sort((a, b) => miss(a) - miss(b))[0], 'a refused stack entry has a line');
    };
    const used = [...new Set(list.map(lineOf))];
    const tol = `${STACK_AXIS_TOL_MM} mm`;
    const suggest: string[] = [];
    const withOf = new Map<string, string | null>();
    const entryIn = selectors[i]?.in;
    const lineText = (carrier: string): string => {
      const l = must(lines.get(carrier), 'the line of a carrier');
      const centre = ctx.seat(carrier)?.center;
      const off = centre ? offLine(centre, l.point, l.direction) : 0;
      const [a, b] = span(carrier);
      const away = input.axis && centre && off > STACK_AXIS_TOL_MM ? `, ${mm(off)} mm across it from the centre of ${name(carrier)} ${pointText(centre)}${input.axis.through.at ? ' (at is a fraction of the part\'s own bounds, [0.5, 0.5, 0.5] its centre)' : ''}` : '';
      return `the line along ${dirText(l.direction)} through ${pointText(l.point)}${away}, reaching ${mm(a)}..${mm(b)} along it (the length of ${name(carrier)}${screws.some(s => carrierOf.get(s) === carrier) ? ' and its terminal screw' : ''}, ${tol} tolerance at each end)`;
    };
    const copies = list.slice(0, 6).map(p => {
      const at = ctx.seat(p);
      const carrier = lineOf(p);
      const l = must(lines.get(carrier), 'the line of a carrier');
      if (!at) return name(p);
      const miss = lineMiss(at.box, l.point, l.direction);
      const mine = ownAxis(at);
      const [p0, p1] = extentAlong(at.box, l.direction);
      const [a, b] = span(carrier);
      const across = `${mm(offLine(at.center, l.point, l.direction))} mm from the line${miss > STACK_AXIS_TOL_MM ? `, which misses it by ${mm(miss)} mm (tolerance ${tol})` : miss > 0 ? `, which misses it by ${mm(miss)} mm, within the ${tol} tolerance` : ', which passes through it'}`;
      const angle = mine ? `, its own axis ${axisAngle(mine, l.direction).toFixed(1)} deg from it` : '';
      const outside = p1 < a - STACK_AXIS_TOL_MM || p0 > b + STACK_AXIS_TOL_MM ? `, at ${mm(p0)}..${mm(p1)} along it, ${mm(p1 < a ? a - p1 : p0 - b)} mm beyond the reach` : `, at ${mm(p0)}..${mm(p1)} along it`;
      const c = coaxial(p, l.direction);
      withOf.set(p, c ? `coaxial with ${name(c.id)}` : searchCut.has(p) ? noCoaxial(p) : null);
      if (c && c.id !== carrier) {
        const selector = { name: name(c.id), ...(entryIn ? { in: entryIn } : {}) };
        const shaftDir = dirText(unit(c.axis));
        const dirWords = shaftDir.startsWith('[') ? shaftDir : JSON.stringify(shaftDir);
        const line = input.axis ? `axis: {dir: ${dirWords}, through: {part: ${JSON.stringify(selector)}, at: [0.5, 0.5, 0.5]}}` : `carrier: ${JSON.stringify(selector)}${axisAngle(c.axis, l.direction) < 1e-3 ? '' : `, how.dir: ${dirWords}`}`;
        suggest.push(`coaxial with ${name(c.id)}|${line}${c.present ? '' : ' once it is present'}`);
      }
      return `${name(p)} at ${pointText(at.center)} is ${across}${angle}${outside}${c ? `, ${coaxialText(c)}` : `, and ${noCoaxial(p)}`}`;
    });
    const groups = new Map<string | null, string[]>();
    for (const [p, w] of withOf) pushTo(groups, w, p);
    const ranked = [...groups].sort((a, b) => b[1].length - a[1].length);
    const main = ranked[0]?.[0] ?? null;
    const split = groups.size > 1 ? ` Of the ${withOf.size} ${name(list[0] as string)}, ${ranked.map(([w, ps]) => `${ps.length} (${ps.map(q => pointText(centreOf(q))).join(', ')}) ${w ?? 'coaxial with nothing near'}`).join(', ')}.` : '';
    const alts = suggest.filter(x => x.split('|')[0] === main || !x.includes('|')).map(x => x.includes('|') ? x.slice(x.indexOf('|') + 1) : x);
    if (input.axis) {
      const first = must(used[0], 'a refused stack entry has a line');
      const l = must(lines.get(first), 'the line of a carrier');
      const centre = ctx.seat(first)?.center;
      if (centre && offLine(centre, l.point, l.direction) > STACK_AXIS_TOL_MM) alts.unshift(`axis.through: {part: ${JSON.stringify(input.axis.through.part)}, at: [0.5, 0.5, 0.5]}, the centre of ${name(first)}`);
    }
    return {
      message: `${where}.stack[${i}]: ${partsText(ctx.project, list)} ${list.length === 1 ? 'is' : 'are'} not on the stack's ${input.axis ? 'authored axis' : 'carrier'}, so the entry brings nothing. The ${lineWords} resolved to ${used.map(lineText).join(', and ')}. ${copies.join('. ')}${list.length > 6 ? `, and ${list.length - 6} more` : ''}.${split}`,
      alternatives: ['join it in its own input', `check the stack's ${input.axis ? 'axis' : 'carrier'}`, ...new Set(alts)],
    };
  };
  return { lineWords, dirWhy, noAxis, absent, offAxis };
}

function expandInput(ctx: Ctx, join: Join, instances: Instance[], input: Input, k: number, bump: (inst: Instance, by: number) => number): void {
  const where = `inputs[${k}]`;
  const sample = ctx.label;
  const bucket = new Map<string, Arrival[]>(instances.map(inst => [inst.id, []]));
  const bindAll = (moving: string[], label: string, given?: Binding): Instance | null => {
    const found = given ?? bindInstance(ctx.project, ctx.seat, moving, instances.map(inst => ({ parts: [...inst.partsAfter, ...(bucket.get(inst.id) ?? []).flatMap(a => a.occ)], origin: inst.origin })));
    if ('index' in found) return instances[found.index] ?? null;
    if ('tie' in found) fail(ctx, join, 'AMBIGUOUS_BINDING', `${where}: ${label} is as near to ${describeInstance(ctx, instances[found.tie[0]])} as to ${describeInstance(ctx, instances[found.tie[1]])}, so it is not clear which base instance it joins`, { alternatives: ['narrow the input selector with in: <CAD subassembly glob>', 'split the join per instance'] });
    else fail(ctx, join, 'INSTANCE_UNBOUND', `${where}: ${label} has no base instance to join`);
    return null;
  };
  const shared: Partial<Arrival> = { input: k, authoredDistance: input.how.distance !== undefined, ...(input.short ? { short: input.short } : {}) };
  if (input.result !== undefined) {
    const source = nodeOf(ctx, input.result);
    for (const unitInst of takeInstances(ctx, join, input.result, input, 'input', where, instances.flatMap(inst => inst.partsAfter))) {
      const target = bindAll(unitInst.partsAfter, `${source?.label ?? input.result} (${partsText(ctx.project, unitInst.origin)})`);
      if (!target) continue;
      const d = resolveDirection(ctx, join, input.how, unitInst.partsAfter, where, target.partsAfter, false, target.origin);
      const legs = input.how.kind === 'path' ? pathLegs(ctx, join, input.how, where, unitInst.partsAfter, target.partsAfter, target.origin) : null;
      if (input.how.kind === 'path' && !legs) continue;
      const startLegs = input.how.kind === 'path' ? (input.how.via ?? []).filter(isRecord).length : 0;
      const rock = rockOf(input.how);
      const rocking = rock ? turnOf(ctx, join, rock, unitInst.partsAfter) : null;
      if (rock && !rocking) continue;
      if (rock?.slideIn && !(legs ?? []).length && !(d && distanceOf(ctx, join, input.how) > 0)) {
        fail(ctx, join, 'BAD_DIRECTION', `${where}: a unit levelled before it slides in needs an approach to level at: a path, or a direction and distance`);
        continue;
      }
      const turned = input.threadedInto || input.threadedOnto ? unitThread(ctx, join, input, where, unitInst.partsAfter, target, legs) : null;
      if ((input.threadedInto || input.threadedOnto) && !turned) continue;
      const hinge = rocking && rock ? null : resolveHinge(ctx, join, input.how, unitInst.partsAfter, where);
      if (startLegs && (rocking || hinge)) {
        failJoin(ctx, join, 'BAD_DIRECTION', `${where}: pickup waypoints need an ordinary unit path, without open or rock`);
        continue;
      }
      for (const p of unitInst.origin) warnLeadingSide(ctx, join, sample, where, p, legs ? legs[legs.length - 1] : d, target.partsAfter);
      bucket.get(target.id)?.push(arrival({ ...shared, blind: !!input.blind, kind: 'unit', occ: unitInst.partsAfter, dir: d, distance: distanceOf(ctx, join, input.how), legs: legs ?? [], ...(startLegs ? { startLegs } : {}), unit: unitInst.id, hinge, ...rockFields(rock, rocking), ...(turned ? { ...turned, dir: legs ? d : turned.dir, screw: true } : {}) }));
    }
  } else if (input.part) {
    if ((input.how.via ?? []).some(isRecord)) {
      failJoin(ctx, join, 'BAD_DIRECTION', `${where}: pickup waypoints need a prepared result input`);
      return;
    }
    const matched = selectorParts(ctx, join, input.part, where);
    const sided = input.part.side ? onSide(ctx, join, instances, input.part.side, matched, where) : null;
    const ids = sided ? [...sided.keys()] : matched;
    claim(ctx, join, ids, 'input', where);
    const relative = isRelative(input.how.dir);
    const d = relative ? null : resolveDirection(ctx, join, input.how, ids, where);
    const perArrival = input.how.kind === 'path' && relativeVia(input.how);
    const legs = input.how.kind === 'path' && !perArrival ? pathLegs(ctx, join, input.how, where) : null;
    for (const id of ids) {
      if (!screwDirected(ctx, join, input, where, id)) continue;
      const target = bindAll([id], occName(ctx.project, id), sided?.get(id));
      if (!target) continue;
      const threadSelector = input.threadedOnto ?? input.threadedInto;
      const thread = threadSelector ? declaredThread(ctx, join, input, where, id, target) : null;
      if (thread === 'no direction') continue;
      const declaredMate = thread?.mate, declaredAxis = thread?.axis;
      const written = threadSelector && !declaredMate && input.how.kind === 'screw' && input.how.dir !== undefined && input.how.dir !== 'head' ? resolveDirection(ctx, join, { ...input.how, kind: 'place' }, [id], where, target.partsAfter, false, target.origin) : null;
      let threadedOn: Vec3 | null = null;
      if (input.how.kind === 'screw' && (!headSide(ctx.seat(id)) || declaredMate)) {
        if (declaredMate && input.threadedInto) threadedOn = headSide(ctx.seat(id));
        else if (input.how.dir === undefined) threadedOn = ctx.seat(id)?.fastener?.axis ?? null;
        else threadedOn = resolveDirection(ctx, join, { ...input.how, kind: 'place' }, [id], where, target.partsAfter, false, target.origin);
      }
      lintScrewAxis(ctx, join, where, id, threadedOn, declaredAxis ?? ctx.seat(id)?.fastener?.axis);
      const head = headSide(ctx.seat(id)) ?? threadedOn;
      const dir = input.how.kind === 'screw' ? written ?? head : relative ? resolveDirection(ctx, join, input.how, [id], where, target.partsAfter, true, target.origin) : d;
      const own = perArrival ? pathLegs(ctx, join, input.how, where, [id], target.partsAfter, target.origin) : legs;
      if (perArrival && !own) continue;
      const lastLeg = own?.[own.length - 1];
      const across = input.how.kind === 'path' && !!head && !!lastLeg && angleDeg(lastLeg, head) > FASTENER_AXIS_TOL_DEG;
      if (across && head && lastLeg) fail(ctx, join, 'FASTENER_OFF_AXIS', `${where}: ${occName(ctx.project, id)} is a fastener, and its path's last leg comes from ${dirText(unit(lastLeg))}, not along its own axis from its head side (${dirText(head)}): it plays as written, without a screw turn`, { warning: true, alternatives: [`end the path along the axis: make its last waypoint [{"dir": "head", "distance": ${Math.max(1, Math.round(len(lastLeg) * 10) / 10)}}]`, 'how: {kind: "screw"}'] });
      if (input.how.kind !== 'screw') warnLeadingSide(ctx, join, sample, where, id, input.how.kind === 'path' ? lastLeg : dir, target.partsAfter);
      const screwed = !!head && !across, rock = rockOf(input.how);
      if (rock && screwed) {
        fail(ctx, join, 'ROCK_FASTENER', `${where}: rock cannot install a headed fastener without its axial drive`, { alternatives: ['use a screw input, or align clear before its axial drive'] });
        continue;
      }
      const rocking = rock ? turnOf(ctx, join, rock, [id]) : null;
      if (rock && !rocking) continue;
      const alignment = input.how.align ? turnOf(ctx, join, input.how.align, [id]) : null;
      if (input.how.align && !alignment) continue;
      if (alignment && input.how.kind === 'path') {
        const axis = head ?? parseDirection(input.how.dir);
        if (!axis || !lastLeg || angleDeg(lastLeg, axis) > FASTENER_AXIS_TOL_DEG) {
          fail(ctx, join, 'ALIGNMENT_OFF_AXIS', `${occName(ctx.project, id)}: an alignment path needs its authored seat axis in how.dir and a final leg along that axis`);
          continue;
        }
      }
      if (input.held && !head) fail(ctx, join, 'NOT_A_FASTENER', `${where}: ${occName(ctx.project, id)} has no fastener axis and head side, so it arrives as written and is not held`, { warning: true, alternatives: ['remove held: true'] });
      const cargo = preinstalled(ctx, join, input.part, id, `${where}.part`, 'input');
      bucket.get(target.id)?.push(arrival({ ...shared, kind: input.how.kind, occ: [id, ...cargo], dir, distance: distanceOf(ctx, join, input.how), legs: own ?? [], screw: screwed && (!input.held || input.held === 'threaded'), ...(declaredMate && declaredAxis ? { threadedOnto: declaredMate, threadAxis: declaredAxis } : {}), blind: !!input.blind, ...(input.held && head ? { held: true } : {}), ...rockFields(rock, rocking, [id]), ...(alignment && input.how.align ? { alignment: true, hinge: { axis: alignment.axis, origin: alignment.pivot, angle: input.how.align.angle, through: [id] } } : {}) }));
    }
    if (input.part.count !== undefined && ids.length && ids.length !== input.part.count) fail(ctx, join, 'COUNT_MISMATCH', `${where}: ${selectorText(input.part)} names ${ids.length} parts in ${ctx.label}, the join says ${input.part.count}`, { alternatives: [`count: ${ids.length}`, 'remove count'] });
  } else if (input.stack) {
    const distance = distanceOf(ctx, join, input.how);
    const emitStack = (targetId: string, stackScrew: string, dir: Vec3, placed: readonly string[], terminal: readonly string[], lead = false): void => {
      const list = bucket.get(targetId);
      const spread = literalOf(input.how.spread) ?? GAP_MM;
      [...placed, ...terminal].forEach((p, n) => {
        const isScrew = terminal.includes(p);
        list?.push(arrival({ ...shared, kind: isScrew ? 'screw' : 'stack', occ: [p], dir, distance: isScrew || !lead ? distance : distance - magazineLead(ctx, placed, p, dir, spread, distance), screw: isScrew, sub: n, stackScrew }));
      });
    };
    if (input.carrier || input.axis) {
      const carrierSelector = input.carrier ?? must(input.axis, 'stack axis').through.part;
      const selectors = input.stack;
      const carriers = selectorParts(ctx, join, carrierSelector, where + '.carrier');
      const entries = selectors.map((sel, i) => selectorParts(ctx, join, sel, `${where}.stack[${i}]`));
      const pieces = [...new Set(entries.flat())];
      const screws = input.screw ? selectorParts(ctx, join, input.screw, where + '.screw') : [];
      const present = carriers.filter(c => instances.some(i => i.partsAfter.includes(c)));
      const nearest = (p: string, among: readonly string[]): string[] => {
        const sp = ctx.seat(p);
        const ranked = among.map(c => {
          const sc = ctx.seat(c);
          return { id: c, d: sc && sp ? boxDistance(sc.box, sp.box) : Infinity };
        }).filter(r => Number.isFinite(r.d)).sort((a, b) => a.d - b.d);
        return ranked[0] ? ranked.filter(r => r.d - (ranked[0] as { d: number }).d < BIND_TIE_MM).map(r => r.id) : [];
      };
      const lines = new Map<string, StackLine>();
      const carrierOf = new Map<string, string>();
      const unresolved = new Set<string>();
      const reach = (id: string, d: Vec3): [number, number] => {
        const b = ctx.seat(id)?.box;
        return b ? extentAlong(b, unit(d)) : [Infinity, -Infinity];
      };
      const own = (carrier: string): [number, number] => reach(carrier, lines.get(carrier)?.direction ?? [0, 0, 1]);
      const span = (carrier: string): [number, number] => screws.filter(s => carrierOf.get(s) === carrier).reduce<[number, number]>((acc, s) => {
        const [a, b] = reach(s, lines.get(carrier)?.direction ?? [0, 0, 1]);
        return [Math.min(acc[0], a), Math.max(acc[1], b)];
      }, own(carrier));
      const told = stackRefusals(ctx, join, input, where, { instances, carriers, pieces, screws, selectors, entries, lines, carrierOf, span });
      for (const carrier of present) {
        const datum = [...pieces, ...screws].filter(p => nearest(p, present).includes(carrier));
        const target = instances.find(i => i.partsAfter.includes(carrier));
        const at = ctx.seat(carrier);
        if (!datum.length || !target || !at) continue;
        const direction = input.axis ? parseDirection(input.axis.dir) : isRelative(input.how.dir) ? relativeDir(ctx, input.how.dir, datum, target.partsAfter, [carrier]) : parseDirection(input.how.dir);
        const before = ctx.problems.length;
        const physical = input.axis ? turnOf(ctx, join, { axis: input.axis.dir, pivot: input.axis.through, angle: 1 }, [carrier]) : null;
        if (!direction || (input.axis && !physical)) {
          const pivotWhy = ctx.problems.slice(before).map(p => p.message.replace(`${join.id}: `, '')).join(', and ');
          report(ctx, told.noAxis(carrier, input.axis ? !direction ? `axis.dir ${JSON.stringify(input.axis.dir)} is not a direction` : `the ${told.lineWords} does not resolve on it${pivotWhy ? `: ${pivotWhy}` : ''}` : told.dirWhy(datum)));
          continue;
        }
        lines.set(carrier, { target, direction, physical, point: physical ? physical.pivot : at.center, box: at.box });
      }
      const sits = (p: string, carrier: string, sp: [number, number]): boolean => {
        const l = lines.get(carrier), at = ctx.seat(p);
        if (!l || !at) return false;
        const [p0, p1] = reach(p, l.direction);
        return (axisPierces(at.box, l.point, l.direction, STACK_AXIS_TOL_MM) || (!input.axis && axisPierces(l.box, at.center, l.direction, STACK_AXIS_TOL_MM))) && p1 >= sp[0] - STACK_AXIS_TOL_MM && p0 <= sp[1] + STACK_AXIS_TOL_MM;
      };
      const seat = (p: string, spanOf: (carrier: string) => [number, number]): void => {
        const on = [...lines.keys()].filter(c => sits(p, c, spanOf(c)));
        if (!on.length) return;
        const near = nearest(p, on);
        if (near.length !== 1) {
          unresolved.add(p);
          fail(ctx, join, 'STACK_CARRIER_UNRESOLVED', `${where}: ${occName(ctx.project, p)} needs one already present carrier: its line passes through ${near.length} carriers the ${told.lineWords} names, equally near it (within ${BIND_TIE_MM} mm): ${near.map(c => `${occName(ctx.project, c)} at ${pointText(ctx.seat(c)?.center ?? [0, 0, 0])}`).join(', ')}`, { alternatives: ['narrow the carrier selector to one of them (in, parent or seatedIn)', 'join it in its own input'] });
        } else carrierOf.set(p, near[0] as string);
      };
      if (!present.length) for (const p of [...pieces, ...screws]) {
        unresolved.add(p);
        report(ctx, told.absent(p));
      }
      for (const s of screws) if (!unresolved.has(s)) seat(s, own);
      for (const p of pieces) if (!unresolved.has(p) && !screws.includes(p)) seat(p, span);
      const kept = entries.map((list, i) => {
        const on = list.filter(p => carrierOf.has(p) || unresolved.has(p));
        const side = selectors[i]?.side;
        if (list.length && !on.length && lines.size) {
          const { message, alternatives } = told.offAxis(i, list);
          fail(ctx, join, 'STACK_OFF_AXIS', message, { alternatives });
        }
        if (!side) return on;
        const sided = on.filter(p => {
          const target = lines.get(carrierOf.get(p) ?? '')?.target;
          return !!target && onSideOf(ctx, join, target, side, p, `${where}.stack[${i}]`);
        });
        sideHits(ctx, join, `${where}.stack[${i}]`, on.length, sided.length);
        return sided;
      });
      const members = new Set([...kept.flat(), ...screws.filter(s => carrierOf.has(s) || unresolved.has(s))]);
      claim(ctx, join, [...pieces, ...screws].filter(p => members.has(p)), 'input', where);
      for (const p of pieces) if (members.has(p) && !screws.includes(p) && headSide(ctx.seat(p))) fail(ctx, join, 'STACK_ORDER', `${where}: name ${occName(ctx.project, p)} as the optional terminal screw`);
      for (const [carrier, l] of lines) {
        const placed = pieces.filter(p => members.has(p) && !screws.includes(p) && carrierOf.get(p) === carrier).sort(byAlong(ctx, l.direction));
        const terminal = screws.filter(p => carrierOf.get(p) === carrier);
        if (!placed.length && !terminal.length) continue;
        const entryOf = new Map<string, number>();
        if (!placed.some(p => kept.filter(list => list.includes(p)).length > 1)) for (const p of placed) entryOf.set(p, kept.findIndex(list => list.includes(p)));
        else {
          let at = 0;
          for (const p of placed) {
            if (!kept[at]?.includes(p)) {
              const next = kept.findIndex((list, i) => i > at && list.includes(p));
              if (next < 0) fail(ctx, join, 'STACK_ORDER', `${where}: along the axis of ${occName(ctx.project, carrier)} the pieces load ${placed.map(q => occName(ctx.project, q)).join(' then ')}, not in the listed order`);
              at = next < 0 ? kept.findIndex(list => list.includes(p)) : next;
            }
            entryOf.set(p, at);
          }
        }
        const sortedPlaced = placed.sort((a, b) => (entryOf.get(a) ?? 0) - (entryOf.get(b) ?? 0));
        const direction = input.axis || !isRelative(input.how.dir) ? l.direction : relativeDir(ctx, input.how.dir, [...sortedPlaced, ...terminal], l.target.partsAfter, [carrier]);
        if (!direction) {
          report(ctx, told.noAxis(carrier, told.dirWhy([...sortedPlaced, ...terminal])));
          continue;
        }
        lintCarrierStack(ctx, join, where, carrier, sortedPlaced, terminal, direction, !!l.physical);
        emitStack(l.target.id, carrier, direction, sortedPlaced, terminal, true);
      }
    } else {
      const selectors = input.stack, screwSel = selectors[selectors.length - 1];
      if (!screwSel) return;
      const screws = selectorParts(ctx, join, screwSel, `${where}.stack[last]`);
      const pieces = selectors.slice(0, -1).flatMap((sel, i) => selectorParts(ctx, join, sel, `${where}.stack[${i}]`));
      claim(ctx, join, [...screws, ...pieces], 'input', where);
      const byScrew = new Map<string, string[]>(screws.map(id => [id, []]));
      for (const id of screws) if (!headSide(ctx.seat(id))) {
        const screwAt = selectors.findIndex(sel => selectorParts(ctx, join, sel, where).some(p => !!headSide(ctx.seat(p))));
        const reordered = screwAt >= 0 ? [...selectors.filter((_, i) => i !== screwAt), selectors[screwAt] as Selector] : null;
        fail(ctx, join, 'NOT_A_FASTENER', `${where}: the last stack entry is the screw, and ${occName(ctx.project, id)} has no fastener axis and head side`, reordered ? { alternatives: [`stack: ${JSON.stringify(reordered)} (pieces in loading order, the screw last)`] } : undefined);
      }
      for (const id of pieces) {
        const at = ctx.seat(id);
        if (!at) continue;
        let best: string | null = null, bestOff = Infinity;
        for (const screw of screws) {
          const s = ctx.seat(screw);
          if (!s?.fastener) continue;
          const off = axisPierces(at.box, s.center, s.fastener.axis, STACK_AXIS_TOL_MM) ? 0 : len(cross(sub(at.center, s.center), s.fastener.axis));
          if (off < bestOff) {
            bestOff = off;
            best = screw;
          }
        }
        if (!best || bestOff > STACK_AXIS_TOL_MM) fail(ctx, join, 'STACK_OFF_AXIS', `${where}: ${occName(ctx.project, id)} is ${Number.isFinite(bestOff) ? bestOff.toFixed(1) + ' mm' : 'far'} off the axis of the nearest stack screw${best ? ': it loads with that screw\'s stack as written' : ', so it is not on this stack'}`, { ...(best ? { warning: true } : {}), alternatives: ['join it in its own input', 'check the stack screw selector'] });
        if (best) byScrew.get(best)?.push(id);
      }
      for (const screw of screws) {
        const s = ctx.project.occ.get(screw), head = headSide(ctx.seat(screw));
        if (!s || !head) continue;
        const mine = (byScrew.get(screw) ?? []).sort(byAlong(ctx, head));
        lintListedOrder(ctx, join, where, selectors, s.name, mine);
        const target = bindAll([screw, ...mine], `the stack of ${s.name}`);
        if (target) emitStack(target.id, screw, head, mine, [screw]);
      }
    }
  }
  for (const inst of instances) {
    const list = bucket.get(inst.id) ?? [];
    if (!list.length) continue;
    const turns = piecesInTurn(ctx, list);
    if (input.together) {
      const windows: number[] = [], copies = new Map<string, number>();
      for (const a of turns) {
        const part = a.occ.map(id => ctx.project.occ.get(id)?.geomId ?? id).sort().join('+');
        const n = copies.get(part) ?? 0;
        copies.set(part, n + 1);
        while (windows.length <= n) windows.push(bump(inst, 1));
        a.order = windows[n] ?? 0;
        inst.arrivals.push(a);
      }
    } else if (input.stack) {
      for (const screw of new Set([...turns.filter(a => a.screw), ...turns].map(a => a.stackScrew ?? ''))) {
        const order = bump(inst, 1);
        for (const a of list) if ((a.stackScrew ?? '') === screw) inst.arrivals.push(Object.assign(a, { order }));
      }
    } else for (const a of turns) {
      a.order = bump(inst, 1);
      inst.arrivals.push(a);
    }
  }
}

function piecesOf(ctx: Pick<Ctx, 'project' | 'seat'>, list: readonly Arrival[]): Map<Piece, Arrival> {
  return new Map(list.map((a, listed): [Piece, Arrival] => {
    const out = insertionDir(a), stop: Vec3 = out && a.short ? scale(out, a.short) : [0, 0, 0], from = [...a.legs].reverse().find(leg => len(sub(leg, stop)) > 1e-3) ?? out, way = from && unit(sub(stop, from)), one = asOne(a.occ.map((id): Piece => { const seat = ctx.seat(id), screw = !!headSide(seat) || (a.screw && a.occ.length === 1); return { parts: [`occ|${id}`], arrives: true, screw, listed, way, seat: seat ? moved(outlineOf(seat), corner => add(corner, stop)) : null, starts: null, gap: null, ...cadOf(ctx.project, [`occ|${id}`], screw) }; }));
    return [{ ...one, screw: a.screw || one.screw }, a];
  }));
}
function piecesInTurn(ctx: Pick<Ctx, 'project' | 'seat'>, list: readonly Arrival[]): Arrival[] {
  const pieces = piecesOf(ctx, list);
  return oneByOne([...pieces.keys()]).flatMap(piece => pieces.get(piece) ?? []);
}

function describeInstance({ project }: { project: Project }, inst: Pick<Instance, 'id' | 'origin'> | undefined): string {
  if (!inst) return 'an instance';
  const occ = inst.origin[0] ? project.occ.get(inst.origin[0]) : undefined;
  return occ ? `${occ.name} in ${occ.path.slice(-2, -1)[0] ?? ''} (${occ.occId})` : inst.id;
}

export function looseInstanceProblems(model: Members): Problem[] {
  const rest = restJoinOf(model.graph)?.id ?? 'rest';
  const loose = new Map<string, { join: string; instance: string; origin: string[]; samples: string[] }>();
  for (const l of looseInstances(model)) into(loose, `${l.join}|${l.instance}`, () => ({ join: l.join, instance: l.instance, origin: l.origin, samples: [] })).samples.push(l.sample.label);
  return [...loose.values()].map(l => ({
    code: 'REVERSE_AUTHORING_REQUIRED', join: l.join, sample: l.samples.join(', '), subject: l.instance,
    message: `${l.join}: instance ${l.instance} (${partsText(model.project, l.origin)}) is built from loose parts that never come off the assembled machine at ${l.samples.join(', ')}: no join installs it back into the rest of the machine (${rest})`,
    alternatives: [`install every instance of it: take {"result": "${l.join}"} without count, in or origin, or install the others in joins of their own`, `or take it off the rest: base the first join of its chain on {"result": "${rest}"}`],
  }));
}

type Members = Pick<GraphModel, 'graph' | 'samples' | 'walk' | 'project'>;
const givenParts = ({ graph }: Members): Join[] => graph.joins.filter(j => j.verb === 'given' && !!j.parts?.length);
export const startsLoose = (model: Members): boolean => looseInstances(model).length > 0 || givenParts(model).some(({ id }) => model.samples.some(sm => sm.nodes.get(id)?.exists));
export function forwardMemberIdentities(all: Members, than?: Members): ForwardIdentity[] {
  const known = new Map(than?.samples.map(sm => [sm.present, sm.optionalRoot])), model = { ...all, samples: all.samples.filter(sm => !known.has(sm.present) || known.get(sm.present) !== sm.optionalRoot) }, givens = givenParts(model);
  const held = model.samples.flatMap(sm => givens.flatMap(join => {
    const node = sm.nodes.get(join.id);
    return node?.exists ? [...new Set(node.instances.flatMap(i => i.origin))].sort().map(p => ({ identity: `given|${sm.sample.key}|${join.id}|part:${p}`, join: join.id, what: `${partsText(model.project, [p])} held by ${join.id} at ${sm.sample.label}` })) : [];
  }));
  return [...held, ...looseInstances(model).flatMap(l => {
    const at = `${l.sample.key}|${l.instance}`, where = `${l.instance} at ${l.sample.label}`;
    return [
      { identity: `loose|${at}`, join: l.join, subject: l.instance, what: `the loose instance ${where}` },
      ...l.joins.map(j => ({ identity: `loose|${at}|join:${j}`, join: l.join, subject: l.instance, what: `the join ${j} working the loose instance ${where}` })),
      ...l.parts.map(p => ({ identity: `loose|${at}|part:${p}`, join: l.join, subject: l.instance, what: `${partsText(model.project, [p])} in the loose instance ${where}` })),
    ];
  })];
}

function optionalRestRoot(graph: Graph, sm: SampleModel, project: Project, allSamples: readonly SampleModel[]): string | null {
  const rests = new Set([...graph.joins.filter(isRest).map(j => j.id), ...(restJoinOf(graph) ? [restJoinOf(graph)?.id as string] : [])]);
  if (!rests.size) return null;
  const onRest = new Set(rests);
  let grew = true;
  while (grew) {
    grew = false;
    for (const join of graph.joins) if (!onRest.has(join.id) && join.base && 'result' in join.base && onRest.has(join.base.result)) { onRest.add(join.id); grew = true; }
  }
  for (const id of onRest) if (!rests.has(id) && sm.nodes.get(id)?.exists) return null;
  const inventory = inventoryOf(project, sm.sample);
  if (!inventory.length) return null;
  const consumed = new Set<string>();
  for (const join of graph.joins) {
    if (!onRest.has(join.id) || rests.has(join.id)) continue;
    for (const input of join.inputs ?? []) {
      const target = input.result;
      if (target && allSamples.some(other => other !== sm && other.nodes.get(join.id)?.exists && other.nodes.get(target)?.exists)) consumed.add(target);
    }
  }
  for (const id of consumed) for (const inst of sm.nodes.get(id)?.exists ? (sm.nodes.get(id) as NodeModel).instances : []) {
    const held = new Set(inst.partsAfter);
    if (inventory.every(part => held.has(part))) return inst.id;
  }
  return null;
}

interface Loose { sample: Sample; join: string; instance: string; origin: string[]; joins: string[]; parts: string[] }
const looseIn = new WeakMap<SampleModel['present'], Map<string, Loose[]>>();
function looseInstances(model: Members): Loose[] {
  const graph = model.graph;
  const rests = new Set([...graph.joins.filter(isRest).map(j => j.id), ...(restJoinOf(graph) ? [restJoinOf(graph)?.id as string] : [])]);
  const units = new Set(graph.joins.filter(buildsUnit).map(j => j.id)), table = occTable(model.project);
  const order = [...model.walk, ...graph.joins.map(j => j.id).filter(id => !model.walk.includes(id))];
  const startOf = (instance: string): string => instance.slice(0, instance.lastIndexOf('#'));
  return model.samples.flatMap(sm => {
    const optRoot = sm.optionalRoot ?? null;
    return into(memoWeak(looseIn, sm.present, () => new Map<string, Loose[]>()), optRoot ?? '', () => {
      const conn = new Map<string, boolean>();
      const connected = (instance: string): boolean => {
        const hit = conn.get(instance);
        if (hit !== undefined) return hit;
        let ok = false;
        for (let at: string | undefined = instance, seen = new Set<string>(); at && !seen.has(at); at = sm.installedInto.get(at)?.into) {
          const cached = conn.get(at);
          if (cached !== undefined) {
            ok = cached;
            break;
          }
          if (rests.has(startOf(at)) || at === optRoot) {
            ok = true;
            break;
          }
          seen.add(at);
        }
        conn.set(instance, ok);
        return ok;
      };
      const last = new Map<string, { join: string; origin: string[]; joins: string[]; parts: BitBuilder }>();
      for (const id of order) if (units.has(id)) for (const inst of sm.nodes.get(id)?.exists ? (sm.nodes.get(id) as NodeModel).instances : []) {
        if (connected(inst.id)) continue;
        const held = into(last, inst.id, () => ({ join: id, origin: inst.origin, joins: [], parts: new BitBuilder(undefined, table) }));
        held.join = id;
        held.origin = inst.origin;
        held.joins.push(id);
        held.parts.addAll(partsListed(inst.origin, table)).addAll(partsListed(inst.partsAfter, table));
      }
      return [...last].map(([instance, at]) => ({ sample: sm.sample, join: at.join, instance, origin: at.origin, joins: at.joins, parts: at.parts.freeze().sorted() }));
    });
  });
}

function presentationReferenceProblems(graph: Graph): Problem[] {
  const byId = new Set(graph.joins.map(j => j.id));
  return presentationReferences(graph).filter(r => !r.from.endsWith('.camera.orientationLink') && !byId.has(r.join))
    .map(r => ({ code: 'UNKNOWN_RESULT', join: r.join, message: `${r.from} refers to ${r.join}, which is not a join`, alternatives: graph.joins.slice(-6).map(j => j.id) }));
}

export function structure(written: Graph): { uses: Map<string, Use[]>; walk: string[]; chainStart: Map<string, string>; branchParent: Map<string, string>; chapterOf: Map<string, string | null>; problems: Problem[] } {
  const graph = withRest(written), own = structureMechanics(graph);
  return { ...own, problems: [...presentationReferenceProblems(graph), ...own.problems] };
}

function topoOrder(nodes: readonly string[], edges: ReadonlyMap<string, ReadonlySet<string>>, fallback = false): string[] {
  const waiting = new Map(nodes.map(id => [id, 0]));
  const placed = new Set<string>();
  const out: string[] = [];
  for (const tos of edges.values()) for (const to of tos) if (waiting.has(to)) waiting.set(to, (waiting.get(to) ?? 0) + 1);
  while (out.length < nodes.length) {
    const next = nodes.find(id => !placed.has(id) && waiting.get(id) === 0) ?? (fallback ? nodes.find(id => !placed.has(id)) : undefined);
    if (next === undefined) break;
    placed.add(next);
    out.push(next);
    for (const to of edges.get(next) ?? []) waiting.set(to, (waiting.get(to) ?? 0) - 1);
  }
  return out;
}

function structureMechanics(graph: Graph): { uses: Map<string, Use[]>; walk: string[]; chainStart: Map<string, string>; branchParent: Map<string, string>; chapterOf: Map<string, string | null>; problems: Problem[] } {
  const problems: Problem[] = [];
  const byId = new Map(graph.joins.map(j => [j.id, j]));
  const uses = new Map<string, Use[]>();
  const bad = (code: string, join: string | undefined, message: string, alternatives?: string[]): void => {
    problems.push({ code, ...(join ? { join } : {}), message, ...(alternatives ? { alternatives } : {}) });
  };
  for (const join of graph.joins) for (const use of resultUses(join)) {
    if (!byId.has(use.result)) {
      bad('UNKNOWN_RESULT', join.id, `${join.id} uses the result of ${use.result}, which is not a join`, graph.joins.slice(-6).map(j => j.id));
      continue;
    }
    if (use.result === join.id) {
      bad('CYCLE', join.id, `${join.id} cannot use its own result`);
      continue;
    }
    if (borrowsScene(byId.get(use.result), byId) && !((join.verb === 'actuate' || inspectsUnit(join)) && use.role === 'base')) {
      bad('INSPECTION_HAS_NO_RESULT', join.id, benchInspection(byId.get(use.result)) ? `${use.result} is an inspection on the bench (shown, never built), so ${join.id} cannot continue or install it` : `${use.result} moves parts of a scene on the bench (shown, never built), so ${join.id} cannot continue or install it: only a further actuate or inspect continues it`, ['name the parts again in the join that builds them', `to work on a unit in its chain, move ${use.result} after the join whose unit it works on (it takes base: {result: <that join>}), then ${join.id} continues it`]);
      continue;
    }
    const unfiltered = (uses.get(use.result) ?? []).find(prior => prior.join !== join.id);
    const priorJoin = unfiltered ? byId.get(unfiltered.join) : undefined;
    if (unfiltered && !use.choice && !(priorJoin ? resultUses(priorJoin).some(u => u.result === use.result && u.choice) : false)) {
      bad('RESULT_CONSUMED', join.id, `the result of ${use.result} is already ${unfiltered.role === 'base' ? 'continued' : 'used'} by ${unfiltered.join}, and each unit is used once`, [`use the result of ${tipOf(uses, use.result)} (the current end of that branch)`, 'take whole instances of it with count or in']);
      continue;
    }
    pushTo(uses, use.result, { join: join.id, role: use.role, index: use.index });
  }
  for (const join of graph.joins) for (const id of Object.keys(join.sets ?? {})) if (byId.get(id)?.verb !== 'smart') bad('UNKNOWN_SMART', join.id, `${join.id} sets the state of ${id}, which is not a smart object of the graph`, graph.joins.filter(j => j.verb === 'smart').map(j => j.id).slice(0, 6));
  const state = new Map<string, number>();
  const contextDeps = (j: Join): string[] => (j.context?.participants ?? []).flatMap(p => 'result' in p.source ? [p.source.result] : []);
  for (const j of graph.joins) for (const id of contextDeps(j)) {
    if (!byId.has(id)) bad('UNKNOWN_RESULT', j.id, `${j.id} borrows unknown context result ${id}`);
    if (id === j.id) bad('CYCLE', j.id, `${j.id} cannot borrow itself as context`);
  }
  const deps = (j: Join): string[] => [...resultUses(j).map(u => u.result), ...contextDeps(j)].filter(id => byId.has(id) && id !== j.id);
  const cyc = (id: string, trail: string[]): boolean => {
    const s = state.get(id);
    if (s === 1) {
      bad('CYCLE', id, `the joins ${[...trail, id].join(' -> ')} form a cycle: a result cannot be built from itself`);
      return true;
    }
    if (s === 2) return false;
    state.set(id, 1);
    const j = byId.get(id);
    if (j) for (const dep of deps(j)) if (cyc(dep, [...trail, id])) {
      state.set(id, 2);
      return true;
    }
    state.set(id, 2);
    return false;
  };
  for (const j of graph.joins) cyc(j.id, []);
  const chainStart = new Map<string, string>(), branchParent = new Map<string, string>();
  if (problems.some(p => p.code === 'CYCLE')) return { uses, walk: [], chainStart, branchParent, chapterOf: new Map(), problems };
  const startOf = (id: string, seen = new Set<string>()): string => into(chainStart, id, () => {
    const j = byId.get(id);
    const cont = j ? continues(j) : null;
    return cont && byId.has(cont) && !seen.has(id) ? startOf(cont, new Set([...seen, id])) : id;
  });
  for (const j of graph.joins) startOf(j.id);
  for (const j of graph.joins) for (const use of resultUses(j)) if (byId.has(use.result) && use.role === 'input') branchParent.set(startOf(use.result), startOf(j.id));

  const index = new Map(graph.joins.map((j, i) => [j.id, i]));
  const stepJoin = (id: string): boolean => {
    const j = byId.get(id);
    return !!j && j.verb !== 'given' && j.verb !== 'reference' && j.verb !== 'smart';
  };
  const chapterOf = new Map<string, string | null>();
  const chapterFrom = (id: string): string | null => into(chapterOf, id, () => {
    const j = byId.get(id);
    const cont = j ? continues(j) : null;
    return j?.chapter ?? (cont && byId.has(cont) ? chapterFrom(cont) : null);
  });
  for (const j of graph.joins) chapterFrom(j.id);
  const keyOf = (id: string): string => chapterOf.get(id) ?? '\u0000' + startOf(id);
  const chapterName = (id: string): string => chapterOf.get(id) ? `the stage "${chapterOf.get(id)}"` : `the unnamed stage of the branch ${startOf(id)}`;
  const firstStep = new Map<string, number>(), firstAny = new Map<string, number>();
  graph.joins.forEach((j, i) => {
    const key = keyOf(j.id);
    if (!firstAny.has(key)) firstAny.set(key, i);
    if (stepJoin(j.id) && !firstStep.has(key)) firstStep.set(key, i);
  });
  const authored = graph.presentation?.chapterOrder ?? [];
  const writeRank = (key: string): number => authored.includes(key) ? authored.indexOf(key) - authored.length - graph.joins.length * 2 : firstStep.get(key) ?? graph.joins.length + (firstAny.get(key) ?? 0);
  const keys = [...firstAny.keys()].sort((a, b) => writeRank(a) - writeRank(b));
  const feeds = new Map<string, Set<string>>();
  for (const j of graph.joins) if (stepJoin(j.id)) for (const dep of deps(j)) {
    const from = keyOf(dep);
    const to = keyOf(j.id);
    if (stepJoin(dep) && from !== to) addTo(feeds, from, to);
  }
  const chapterOrder = topoOrder(keys, feeds, true);
  const rank = new Map(chapterOrder.map((k, i) => [k, i]));
  for (const j of graph.joins) if (stepJoin(j.id)) for (const dep of deps(j)) if (stepJoin(dep) && (rank.get(keyOf(dep)) ?? 0) > (rank.get(keyOf(j.id)) ?? 0))
    bad('CHAPTER_ORDER', j.id, `${j.id} is in ${chapterName(j.id)} and uses the result of ${dep}, in ${chapterName(dep)}, which also takes from ${chapterName(j.id)}: each stage is walked whole before the next, so one of the two has to move`, [`put ${dep} in ${chapterName(j.id)}`, `put ${j.id} in ${chapterName(dep)}`]);

  const nextInChain = (id: string): string | null => (uses.get(id) ?? []).find(u => u.role === 'base' && continues(byId.get(u.join) as Join) === id)?.join ?? null;
  const segStart = new Map<string, string>();
  const segOf = (id: string): string => into(segStart, id, () => {
    const j = byId.get(id);
    const cont = j ? continues(j) : null;
    return cont && byId.has(cont) && keyOf(cont) === keyOf(id) && nextInChain(cont) === id ? segOf(cont) : id;
  });
  const segment = (start: string): string[] => {
    const out = [start];
    for (let next = nextInChain(start); next && !out.includes(next) && keyOf(next) === keyOf(start); next = nextInChain(next)) out.push(next);
    return out;
  };
  const firstWrite = (start: string): number => Math.min(...segment(start).map(id => index.get(id) ?? 0));

  const after = new Map<string, string>(), stepAfter = new Map<string, string>();
  for (const j of graph.joins) {
    const hint = j.walk;
    if (!hint || hint === 'early') continue;
    if (hint.scope === 'step') {
      if (!byId.has(hint.after)) bad('UNKNOWN_RESULT', j.id, `${j.id} is walked after ${hint.after}, which is not a join`);
      else if (!stepJoin(j.id) || !stepJoin(hint.after) || keyOf(hint.after) !== keyOf(j.id)) bad('WALK_HINT', j.id, `step order names two played steps in the same stage: ${j.id} after ${hint.after}`);
      else stepAfter.set(j.id, hint.after);
      continue;
    }
    const seg = segOf(j.id);
    if (seg !== j.id) {
      bad('WALK_HINT', j.id, `walk orders a branch, and ${j.id} is inside the branch that starts at ${seg}: its place in that branch is its base`, [`put walk: {after: "${hint.after}"} on ${seg}`, `remove the walk hint of ${j.id} and move it after the join of the branch it follows`]);
      continue;
    }
    if (!byId.has(hint.after)) {
      bad('UNKNOWN_RESULT', j.id, `${j.id} is walked after ${hint.after}, which is not a join`, graph.joins.slice(-6).map(x => x.id));
      continue;
    }
    if (keyOf(hint.after) !== keyOf(j.id)) {
      bad('WALK_HINT', j.id, `${j.id} is in ${chapterName(j.id)} and ${hint.after} in ${chapterName(hint.after)}: stages are walked in their order, so walk.after orders branches within one stage`, [`name a join of ${chapterName(j.id)}`, 'remove the walk hint']);
      continue;
    }
    if (segOf(hint.after) === seg) {
      bad('WALK_HINT', j.id, `${hint.after} is in ${j.id}'s own branch`, ['name a join of another branch in this stage']);
      continue;
    }
    after.set(seg, segOf(hint.after));
  }
  const circle = new Set<string>();
  for (const seg of after.keys()) {
    const trail = [seg];
    for (let cur = after.get(seg); cur; cur = after.get(cur)) {
      if (cur === seg) {
        circle.add(seg);
        bad('WALK_HINT', seg, `the walk hints ${[...trail, seg].join(' after ')} go round in a circle, so these branches are walked in write order`, [`remove the walk hint of ${seg}`]);
        break;
      }
      if (trail.includes(cur)) break;
      trail.push(cur);
    }
  }
  for (const seg of circle) after.delete(seg);
  const followers = new Map<string, string[]>();
  for (const [seg, target] of after) pushTo(followers, target, seg);
  for (const list of followers.values()) list.sort((a, b) => firstWrite(a) - firstWrite(b));

  const walk: string[] = [];
  const pushed = new Set<string>();
  const active = new Set<string>();
  const walked = new Set<string>();
  const walking = new Set<string>();
  const place = (id: string): void => {
    if (pushed.has(id) || active.has(id)) return;
    const j = byId.get(id);
    if (!j) return;
    active.add(id);
    for (const dep of deps(j)) {
      if (!pushed.has(dep) && stepJoin(dep) && keyOf(dep) === keyOf(id)) branch(segOf(dep));
      if (!pushed.has(dep)) place(dep);
    }
    active.delete(id);
    if (deps(j).every(dep => pushed.has(dep))) {
      walk.push(id);
      pushed.add(id);
    }
  };
  const branch = (seg: string): void => {
    if (walked.has(seg) || walking.has(seg)) return;
    walking.add(seg);
    const members = segment(seg);
    for (const m of members) for (const dep of deps(byId.get(m) as Join)) {
      const s = segOf(dep);
      if (s !== seg && keyOf(dep) === keyOf(seg) && byId.get(s)?.walk === 'early') branch(s);
    }
    for (const m of members) place(m);
    walking.delete(seg);
    walked.add(seg);
    for (const f of followers.get(seg) ?? []) branch(f);
  };
  const branches = new Map<string, string[]>();
  for (const j of graph.joins) if (segOf(j.id) === j.id && !after.has(j.id)) pushTo(branches, keyOf(j.id), j.id);
  for (const key of chapterOrder) for (const seg of (branches.get(key) ?? []).sort((a, b) => firstWrite(a) - firstWrite(b))) branch(seg);
  for (let round = 0; walk.length < graph.joins.length && round <= graph.joins.length; round++) for (const j of graph.joins) place(j.id);
  for (const key of new Set([...stepAfter.keys()].map(keyOf))) {
    const positions = walk.flatMap((id, i) => keyOf(id) === key ? [i] : []);
    const ids = positions.map(i => walk[i] as string);
    const local = new Set(ids);
    const outgoing = new Map<string, Set<string>>();
    const edge = (from: string, to: string): void => {
      if (local.has(from) && local.has(to)) addTo(outgoing, from, to);
    };
    for (const id of ids) for (const dep of deps(byId.get(id) as Join)) edge(dep, id);
    for (const [id, target] of stepAfter) edge(target, id);
    for (const [seg, target] of after) edge(segment(target).at(-1) as string, seg);
    const ordered = topoOrder(ids, outgoing);
    if (ordered.length !== ids.length) {
      const placed = new Set(ordered);
      const hint = [...stepAfter].find(([id]) => local.has(id) && !placed.has(id));
      bad('WALK_HINT', hint?.[0], `step order conflicts with a physical dependency or another teaching hint in ${chapterName(ids[0] as string)}; unfinished steps: ${ids.filter(id => !placed.has(id)).slice(0, 6).join(', ')}`);
    } else positions.forEach((at, i) => { walk[at] = ordered[i] as string; });
  }
  return { uses, walk, chainStart, branchParent, chapterOf, problems };
}

function tipOf(uses: Map<string, Use[]>, id: string): string {
  for (let cur = id, seen = new Set<string>(); ;) {
    const next = (uses.get(cur) ?? []).find(u => u.role === 'base');
    if (!next || seen.has(next.join)) return cur;
    seen.add(cur);
    cur = next.join;
  }
}

type Rotated = (FrameRotation & { axis: Vec3 }) | null;
export const physicalRotation = (project: Project, graph: Graph, sample: Sample, frame: WorkingFrame, members: readonly string[], join: string, problems: Problem[]): Rotated => rotationAbout(project, sample, resolveIds(project, graph, sample, frame.pivot.part), frame, members, join, problems);
function turnOf(ctx: Ctx, join: Join, frame: WorkingFrame, members: readonly string[]): Rotated {
  const problems: Problem[] = [], turn = rotationAbout(ctx.project, { seat: ctx.seat, label: ctx.label }, pick(ctx, frame.pivot.part), frame, members, join.id, problems);
  for (const problem of problems) report(ctx, problem);
  return turn;
}
function rotationAbout(project: Project, sample: Pick<Sample, 'seat' | 'label'>, named: readonly string[], frame: WorkingFrame, members: readonly string[], join: string, problems: Problem[]): Rotated {
  const parts = named.filter(p => members.includes(p));
  const part = parts[0];
  const seat = part ? sample.seat(part) : undefined;
  const compute = (s: Seat, p: string): { rot: FrameRotation & { axis: Vec3 }; offPart?: { outside: number; bounds: Box; centre: Vec3 } } | null => {
    const localAxis = typeof frame.axis === 'string' && frame.axis.startsWith('part:') ? parseDirection(frame.axis.slice(5)) : null;
    const axis = typeof frame.axis === 'string' && frame.axis.startsWith('part:') ? (localAxis ? unit(transformDir(s.world, localAxis)) : null) : parseDirection(frame.axis);
    if (!axis) return null;
    const bounds = s.local ?? transformBox(invertRigid(s.world), s.box);
    const local: Vec3 = frame.pivot.at ? frame.pivot.at.map((f, i) => numAt(bounds.min, i) + f * (numAt(bounds.max, i) - numAt(bounds.min, i))) as Vec3 : frame.pivot.point;
    const pivot = transformPoint(s.world, local), tol = 0.2;
    const offPart = pivot.some((v, i) => v < numAt(s.box.min, i) - tol || v > numAt(s.box.max, i) + tol)
      ? { outside: Math.max(...pivot.map((v, i) => Math.max((s.box.min[i] ?? v) - v, v - (s.box.max[i] ?? v), 0))), bounds, centre: bounds.min.map((v, i) => (v + (bounds.max[i] ?? v)) / 2) as Vec3 } : undefined;
    return { rot: { matrix: turnMatrix(axis, pivot, frame.angle * Math.PI / 180), pivot, part: p, local, axis }, ...(offPart ? { offPart } : {}) };
  };
  const resolved = parts.length === 1 && part && seat ? compute(seat, part) : null;
  if (!resolved || !part) {
    problems.push({ code: 'PIVOT_UNRESOLVED', join, sample: sample.label, message: `${join}: the physical pivot must name one participating CAD part and a valid rotation axis: a world axis such as "+z", an [x, y, z] vector, or "part:-z" in the pivot part's own CAD frame` });
    return null;
  }
  if (resolved.offPart) {
    const { outside, bounds, centre } = resolved.offPart;
    const written = frame.pivot.at ? `at ${JSON.stringify(frame.pivot.at)} (fractions of its own bounds)` : `point ${JSON.stringify(frame.pivot.point)} (mm in its own CAD frame)`;
    problems.push({ code: 'PIVOT_OFF_PART', join, sample: sample.label, warning: true, message: `${join}: the pivot is outside ${project.occ.get(part)?.name ?? part}: ${written} lands at ${pointText(resolved.rot.pivot)}, ${mm(outside)} mm outside it. Its own bounds run ${pointText(bounds.min)}..${pointText(bounds.max)}, so its centre is at: [0.5, 0.5, 0.5] or point: [${centre.map(mm).join(', ')}]` });
  }
  return resolved.rot;
}

function batchSegments(project: Project, graph: Graph, models: readonly SampleModel[], teachingByJoin?: ReadonlyMap<string, Teaching | undefined>): { segmentOf: SegmentOf; problems: Problem[] } {
  const hardware = hardwareOf(project);
  const joins = new Map(graph.joins.map(j => [j.id, j]));
  const kinds = new Map<string, string>();
  const plays = new Map<string, Set<SampleModel>>();
  for (const sm of models) for (const [id, node] of sm.nodes) for (const inst of node.instances) for (const a of inst.arrivals) {
    const key = `${id}|${a.input}`;
    const kind = joins.get(id)?.inputs?.[a.input]?.how.kind === 'stack' ? 'stack' : a.kind !== 'unit' && !stateMove(a) && a.occ.every(p => hardware.has(p)) ? 'loose' : 'part';
    const known = kinds.get(key);
    kinds.set(key, known === undefined || known === kind ? kind : known === 'stack' || kind === 'stack' ? 'stack' : 'part');
    addTo(plays, key, sm);
  }
  const segments = new Map<string, number>(), problems: Problem[] = [];
  for (const join of graph.joins) {
    const teaching = teachingByJoin ? teachingByJoin.get(join.id) : teachingOf(graph, join.id, join);
    if (!teaching || teaching.magazine === false) continue;
    teaching.batches.forEach((batch, k) => {
      const inputs = [...batch].sort((x, y) => x - y).filter(n => kinds.has(`${join.id}|${n}`));
      const kindOf = (n: number): string => kinds.get(`${join.id}|${n}`) as string;
      const runs = inputs.map((_n, i) => inputs.slice(1, i + 1).filter((m, j) => kindOf(m) !== kindOf(inputs[j] as number)).length);
      if (new Set(runs).size < 2 || teaching.concurrent?.some(group => group.includes(k))) return;
      const playing = new Set(inputs.flatMap(n => [...(plays.get(`${join.id}|${n}`) ?? [])]));
      const heads = new Set(inputs.filter((_n, i) => runs[i] === 0).flatMap(n => [...(plays.get(`${join.id}|${n}`) ?? [])]));
      const headless = [...playing].filter(sm => !heads.has(sm));
      if (headless.length) {
        const mixing = [...playing].filter(sm => {
          const own = inputs.filter(n => plays.get(`${join.id}|${n}`)?.has(sm));
          return own.length > 1 && own.some(n => kindOf(n) === 'stack');
        });
        if (mixing.length) problems.push({ code: 'BATCH_MIXES_MAGAZINE', join: join.id, message: `a teaching batch of ${join.id} puts a stack magazine with other inputs in ${mixing.map(sm => sm.sample.label).join(', ')}, and ${headless.map(sm => sm.sample.label).join(', ')} ${headless.length === 1 ? 'plays' : 'play'} it without its first inputs (${inputs.filter((_n, i) => runs[i] === 0).join(', ')}): the batch plays as one train, where the stack would be a step of its own`, alternatives: [`teach the stack in a batch of its own`, `teaching.magazine: false, so the batch plays its pieces as ordered slots`, `start the batch with inputs every configuration plays`] });
        return;
      }
      inputs.forEach((n, i) => segments.set(`${join.id}|${n}`, runs[i] as number));
    });
  }
  return { segmentOf: (join, input) => segments.get(`${join}|${input}`), problems };
}

const rockOf = (how: How): (WorkingFrame & Pick<Rock, 'coupled' | 'slideIn'>) | undefined => how.rock && typeof how.rock.angle === 'number' ? { ...how.rock, angle: how.rock.angle } : undefined;

const FILTER_EMPTY_RULES: { match: (w: string) => boolean; describe: (where: string, subject: (fallback: string) => string, join: string) => [string, string[]] }[] = [
  { match: w => w.endsWith('.side'), describe: (w, s) => [`${w}: no part its selector names lies on that side of its base part at any configuration, so the ${s('input brings')} nothing`, ["check the side against the base part's own frame (part reads), or remove it"]] },
  { match: w => w.endsWith('.along'), describe: (w, s) => [`${w}: no part its selector names has its longest extent along that world axis at any configuration, so the ${s('selector takes')} nothing`, ["along names the world axis of a part's longest extent in each configuration (brief facts give each size)", 'check the axis (x, y or z), or remove along']] },
  { match: w => /\.with\[\d+\]$/.test(w), describe: w => [`${w}: no part it names is seated in a part the selector takes (in a bore or pocket of it) at any configuration, so it names no part supplied installed in it`, ['the part read of the name lists, per unit, the part each occurrence is seated in', 'check the entry names the parts installed in that part, or remove it']] },
  { match: w => /\.supplied\[\d+\]$/.test(w), describe: w => [`${w}: no part it names is connected to a part the selector takes (touching it, or touching a member that does) at any configuration, so it names no member of a supplied assembly`, ['name the other bodies of the supplied assembly the part is one of (a CAD subassembly that is the whole unit: {"name": "*", "in": <that subassembly>})', 'or remove the entry']] },
  { match: w => w.endsWith('.seatedIn'), describe: (w, s) => [`${w}: no part its selector names is seated in a part seatedIn names (in a bore or pocket of it) at any configuration, so the ${s('selector takes')} nothing`, ['the part read of the name lists, per unit, the part each occurrence is seated in', 'check seatedIn names the part around them, or remove it']] },
];

function straightenArrivals(node: NodeModel): void {
  if (node.lifetime !== 'step') for (const inst of node.instances) for (const a of inst.arrivals) {
    if (a.kind === 'path') a.distance = len(a.legs[0] ?? [0, 0, 0]);
    else if (a.dir && !stateMove(a) && !a.legs.length && a.distance > 0) {
      if (a.short) rawDirOf.set(a, insertionDir(a));
      a.legs = straightLegs(a);
    }
  }
}

export interface MechanicsModel { model: GraphModel; structural: Problem[]; expansion: Problem[] }

export function buildMechanics(project: Project, authored: Graph, samples: readonly Sample[] = project.samples, optionalRoot?: string | null): MechanicsModel {
  const table = occTable(project);
  return sharingParts(() => {
    const graph = resolveMechanics(authored).graph;
    const { uses, walk, chainStart, branchParent, chapterOf, problems: structural } = structureMechanics(graph);
    const problems: Problem[] = [];
    for (const join of graph.joins) {
      if (join.verb === 'smart' && join.descriptor && !smartDescriptor(project, join.descriptor)) problems.push({ code: 'UNKNOWN_SMART', join: join.id, message: `${join.id} declares a smart object of descriptor ${join.descriptor}, which the project's smart_objects.json does not register` });
    }
    const models: SampleModel[] = [], steps: GuideStep[] = [];
    if (!structural.some(p => p.code === 'CYCLE')) {
      const kept = keptFor(project, graph, samples), guide = { graph, joins: joinsOf(kept, graph), hasTool: graph.joins.some(j => j.verb === 'tool') };
      const built = samples.map(sample => expandSample({ project, kept }, guide, sample, walk));
      models.push(...built.map(({ model }) => model));
      const rests = graph.joins.filter(isRest);
      if (rests.length) {
        for (const sm of models) {
          const empty = rests.find(r => !sm.nodes.get(r.id)?.instances.some(i => i.startParts.length));
          if (!empty) continue;
          const optRoot = optionalRoot ?? optionalRestRoot(graph, sm, project, models);
          if (optRoot) sm.optionalRoot = optRoot;
          else say(sm, empty.id, 'REST_EMPTY', `${empty.id}, the rest of the assembly, holds no part here: every part is taken off it, so the join built on it has no base`, { alternatives: ['leave the part the machine is built on in the rest: take one part fewer off it', `base the last join on that part ({part}) instead of ${empty.id}`] });
        }
      }
      oneMotionPerFamily(project, models, kept.settled);
      const teachingByJoin = new Map<string, Teaching | undefined>(graph.joins.map(j => [j.id, teachingOf(graph, j.id, j)])), { segmentOf, problems: batchProblems } = batchSegments(project, graph, models, teachingByJoin);
      batchesInTurn(project, models, teachingByJoin, segmentOf, kept);
      problems.push(...batchProblems);
      const base = { graph, project, walk, uses, chainStart, branchParent, chapterOf, problems, samples: models, steps };
      for (const own of built) {
        own.model.frames = framesOf(own.model, project, graph);
        own.copies = copiesOf(project, graph, own.model, kept);
        own.model.copies = copiesFrom(own.copies);
      }
      steps.push(...guideSteps(base, models));
      const plan = stepPlanOf(graph, walk, steps), planText = JSON.stringify(plan);
      for (const [i, own] of built.entries()) {
        const { model: m } = own, was = kept.builds.get(samples[i] as Sample);
        own.plan = `${planText}${JSON.stringify([...m.frames].map(([id, { kind }]) => [id, kind]))}`;
        const same = was?.shape === own.shape && was.plan === own.plan && was.copies?.size === own.copies?.size && [...own.copies ?? []].every(([id, one]) => was.copies?.get(id) === one) ? was.model : null;
        m.states = same ? new Map(same.states) : stepStates(plan, m);
        if (same) for (const step of steps) {
          const node = m.nodes.get(step.join), state = m.states.get(step.key);
          if (!node || node === same.nodes.get(step.join) || !(state instanceof GuideState)) continue;
          const played = state.played && node.instances.find(inst => inst.id === state.played?.id);
          m.states.set(step.key, state.with({ played: played ?? null, arrivals: played ? playedArrivals(m, step.join, played) : [], finished: state.finished.length ? [...node.instances] : [] }));
        }
      }
      const firstStepAt = new Map<string, number>();
      const written = writtenOf(kept, guide.joins, teachingByJoin, segmentOf), planner = createBeatPlanner((join, input) => written.get(join)?.segments[input]);
      steps.forEach((st, i) => { if (!firstStepAt.has(st.join)) firstStepAt.set(st.join, i); });
      const alignJoins = new Set(graph.joins.filter(j => j.inputs?.some(inp => !!inp.how.align)).map(j => j.id));
      for (const m of models) {
        const run = (): Playback => sampleOperations({ project, walk, steps, states: m.states, firstStepAt, planner, written, movable: kept.movable, facts: kept.facts }, m);
        let r = run();
        const levels = [...m.frames.values()].filter(f => f.kind === 'bench').length;
        for (let pass = 0; pass <= levels && r.gaps.size; pass++) {
          for (const [rid, gap] of r.gaps) {
            const frame = m.frames.get(rid);
            if (frame) m.frames.set(rid, { ...frame, offset: add(frame.offset, gap) });
          }
          r = run();
        }
        if (r.gaps.size) m.problems.push({ code: 'WAIT_UNRESOLVED', sample: m.sample.label, message: `${[...r.gaps.keys()].slice(0, 3).join(', ')} cannot be built where its installation begins: its bench work does not move with it` });
        Object.assign(m, { playback: r, operations: r.ops, initialPose: r.initial, posesAfter: r.after, posesBefore: r.before, rotationsAfter: r.turnsAfter, rotationsBefore: r.turnsBefore });
        for (const { play } of r.plays.values()) play.state = kept.state;
        m.problems.push(...r.problems);
        if (alignJoins.size) for (const id of alignJoins) for (const op of m.operations.get(id) ?? []) {
          const arrivalEntry = m.nodes.get(id)?.instances.find(i => i.id === op.instance)?.arrivals.find(a => a.input === op.input && a.order === op.order && a.sub === op.sub && a.occ[0] === op.movers[0]);
          const phase = op.phases[0];
          if (op.copy || !arrivalEntry?.alignment || !op.hinge || !phase) continue;
          const clear = sub(phase.from.offset, op.frame);
          const moving = boxOfIds(p => m.sample.seat(p), op.movers);
          const baseline = op.rotations?.get(op.movers[0] ?? '');
          const swept = turnSweptBox(baseline ? transformedBox(moving, baseline.matrix) : moving, op.hinge.axis, op.hinge.origin, must(arrivalEntry.hinge, 'hinge').angle);
          const placed = { min: add(swept.min, clear), max: add(swept.max, clear) };
          const displaced = new Map(displacedOf(op));
          const blockers = presentOf(op).filter(p => {
            const raw = m.sample.seat(p)?.box;
            if (!raw) return true;
            const rotation = op.rotations?.get(p);
            const b = rotation ? transformedBox(raw, rotation.matrix) : raw;
            const off = displaced.get(p) ?? [0, 0, 0] as Vec3;
            return boxesOverlap(placed, { min: add(b.min, off), max: add(b.max, off) }, 0.2);
          });
          if (blockers.length) m.problems.push({ code: 'ALIGNMENT_NOT_CLEAR', join: id, sample: m.sample.label, message: `${partsText(project, op.movers)} cannot be established clear of ${partsText(project, blockers)} for its alignment turn`, alternatives: ['author a farther clear position with how.distance or the first path waypoint', 'keep the turn clear, then enter along the seat axis'] });
        }
      }
      forgetOld(kept);
      planBeats(graph, models, steps, planner, written, kept);
      kept.builds = new Map(built.map((own, i) => [samples[i] as Sample, own]));
      const hits = new Map<string, number>();
      for (const m of models) for (const [k, n] of m.filterHits) hits.set(k, (hits.get(k) ?? 0) + n);
      for (const [k, n] of hits) if (n === 0) {
        const [join = '', where = ''] = k.split('|');
        const subject = (fallback: string): string => where.includes('.stack[') ? 'entry brings' : where.startsWith('parts[') ? 'selector names' : fallback;
        const rule = FILTER_EMPTY_RULES.find(r => r.match(where));
        const [message, alternatives] = rule ? rule.describe(where, subject, join) : [`${where}: its count, in or origin keeps none of the result's instances at any configuration, so ${join} would do nothing`, ['check in against where the instances sit (brief), or remove it']];
        problems.push({ code: 'FILTER_EMPTY', join, message, alternatives });
      }
    }
    return { model: { graph, project, samples: models, walk, uses, chainStart, branchParent, chapterOf, steps, problems: [] }, structural, expansion: problems };
  }, table);
}

export function finishModel(base: MechanicsModel, authored: Graph): GraphModel {
  const mechanics = resolveMechanics(authored);
  const cameras = resolveCameras(base.model, mechanics.graph);
  const sized = authored.joins.flatMap(join => sizedDistanceProblems(join).map(message => ({ code: 'SIZED_DISTANCE', join: join.id, message })));
  return { ...base.model, graph: cameras.graph, problems: [...presentationReferenceProblems(mechanics.graph), ...base.structural, ...mechanics.problems, ...sized, ...base.expansion, ...cameras.problems] };
}

export const buildModel = (project: Project, authored: Graph, samples: readonly Sample[] = project.samples, optionalRoot?: string | null): GraphModel => finishModel(buildMechanics(project, authored, samples, optionalRoot), authored);

function oneMotionPerFamily(project: Project, models: SampleModel[], known: Kept['settled']): void {
  const families = new Map<string, SampleModel[]>();
  const sameDir = (e: Vec3, d: Vec3): boolean => e === d || (e[0] === d[0] && e[1] === d[1] && e[2] === d[2]) || angleDeg(e, d) <= SAME_DIRECTION_DEG;
  for (const m of models) pushTo(families, m.sample.family, m);
  for (const group of families.values()) {
    const check = project.checkSamples.get(group[0]?.sample.family ?? '');
    const checked = (check && modelsAt(group, [check])[0]) ?? group[0];
    if (!checked) continue;
    const directions = new Map<string, Vec3[]>();
    for (const [id, node] of checked.nodes) for (const inst of node.instances) for (const a of inst.arrivals) if (a.dir && !stateMove(a)) {
      const list = into(directions, `${id}|${a.input}`, () => []);
      if (!list.some(e => sameDir(e, a.dir as Vec3))) list.push(a.dir);
    }
    if (!directions.size) continue;
    const settled = (id: string, a: Arrival): Vec3 | null => {
      const d = !a.dir || stateMove(a) ? null : a.dir, dir = d && (directions.get(`${id}|${a.input}`) ?? []).find(e => sameDir(e, d));
      return d && dir && (dir[0] !== d[0] || dir[1] !== d[1] || dir[2] !== d[2]) ? dir : null;
    };
    for (const m of group) for (const [id, node] of m.nodes) {
      const turns = node.instances.flatMap(inst => inst.arrivals.map(a => settled(id, a)));
      if (!turns.some(dir => dir)) continue;
      withArrivals(m, node, known, JSON.stringify(turns), () => (a, k) => { const dir = turns[k]; return dir ? { ...a, dir, ...(a.kind !== 'path' ? { legs: straightLegs({ ...a, dir }) } : {}) } : a; });
    }
  }
}

function withArrivals(m: SampleModel, node: NodeModel, known: Kept['settled'], key: string, change: () => ((a: Arrival, k: number) => Arrival) | null): void {
  const { id } = node.join, own = into(memoWeak(known, node, () => new Map<string, NodeModel>()), key, () => { const to = change(); let k = 0; return to ? { ...node, instances: node.instances.map(inst => ({ ...inst, arrivals: inst.arrivals.map(a => to(a, k++)) })) } : node; });
  if (own === node) return;
  m.nodes.set(id, own);
  for (const inst of own.instances) for (const a of inst.arrivals) if (a.kind === 'unit' && a.unit) m.installedInto.set(a.unit, { join: id, into: inst.id, arrival: a });
}
function batchesInTurn(project: Project, models: readonly SampleModel[], teachings: ReadonlyMap<string, Teaching | undefined>, segmentOf: SegmentOf, { settled, movable }: Kept): void {
  for (const [id, teaching] of teachings) if (teaching?.batches.some(({ length }) => length > 1)) {
    const lineOf = (input: number): string => JSON.stringify([teaching.batches.findIndex(own => own.includes(input)), segmentOf(id, input)]), taught = JSON.stringify(['turns', teaching.batches.map(own => own.map(input => [input, segmentOf(id, input)]))]);
    for (const m of models) {
      const node = m.nodes.get(id), all = node?.instances.flatMap(({ arrivals }) => arrivals) ?? [];
      if (node && new Set(all.map(({ input }) => input)).size > 1) withArrivals(m, node, settled, taught + JSON.stringify(all.flatMap(({ occ }) => occ.flatMap(part => movable.has(realOf(part)) ? [m.sample.seat(part)?.world] : []))), () => {
        const turn = new Map<Arrival, number>();
        for (const { arrivals } of node.instances) {
          const lines = new Map<string, Arrival[]>();
          for (const a of inOrder(arrivals)) if (teaching.batches.some(own => own.includes(a.input))) pushTo(lines, lineOf(a.input), a);
          for (const line of lines.values()) if (new Set(line.map(({ input }) => input)).size > 1 && !line.some(({ blind }) => blind)) {
            const leads = new Map<number, Arrival>();
            for (const a of line) if (a.screw || !leads.has(a.order)) leads.set(a.order, a);
            const orders = [...leads.keys()], now = new Map(piecesInTurn({ project, seat: part => m.sample.seat(part) }, line).filter(a => leads.get(a.order) === a).map((a, i) => [a.order, orders[i] as number]));
            for (const a of line) if (now.get(a.order) !== a.order) turn.set(a, now.get(a.order) as number);
          }
        }
        return turn.size ? a => turn.has(a) ? { ...a, order: turn.get(a) as number } : a : null;
      });
    }
  }
}

const straightLegs = (a: Arrival): Vec3[] => a.dir && a.distance > 0 ? [scale(a.dir, a.distance)] : [];

function declaredBench(nodes: ReadonlyMap<string, ShapedNode>, walk: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const id of walk) {
    const join = nodes.get(id)?.join;
    if (join?.rests) for (const inst of nodes.get(id)?.instances ?? []) {
      const start = nodes.get(inst.id.split('#')[0] ?? '')?.join.verb;
      if (start !== 'reference' && !(start === 'given' && !join.inputs?.length)) out.add(inst.id);
    }
  }
  return out;
}

function framesOf(m: SampleModel, project: Project, graph: Graph): Map<string, ResultFrame> {
  const frames = new Map<string, ResultFrame>();
  const rotations = new Map<string, FrameRotation>();
  const placements = new Map<string, Vec3>();
  const seatFrame = (): ResultFrame => ({ kind: 'seat', offset: [0, 0, 0], installedBy: null });
  for (const id of m.walk) {
    const node = m.nodes.get(id), setup = node?.join.workingFrame;
    if (!node || !setup) continue;
    for (const inst of node.instances) {
      if (!inst.id.startsWith(`${id}#`)) {
        m.problems.push({ code: 'WORKING_FRAME_REDEFINED', join: id, message: `${id}: declare the working frame when the result starts, then turn it with an authored actuate` });
        continue;
      }
      if (rotations.has(inst.id)) {
        m.problems.push({ code: 'WORKING_FRAME_REDEFINED', join: id, message: `${id}: turn the result with an authored actuate instead of replacing its working frame` });
        continue;
      }
      if ('offset' in setup && setup.offset) {
        if (node.join.verb === 'reference') {
          m.problems.push({ code: 'WORKING_FRAME_REFERENCE', join: id, message: `${id}: reference parts stay at their installed seats; an initial bench displacement belongs to a unit being built` });
          continue;
        }
        placements.set(inst.id, setup.offset);
      }
      if (setup.angle !== undefined) {
        const r = physicalRotation(project, graph, m.sample, setup, [...inst.startParts, ...inst.baseParts], id, m.problems);
        if (r) rotations.set(inst.id, r);
      }
    }
  }
  const declared = declaredBench(m.nodes, m.walk);
  for (const id of m.walk) {
    const node = m.nodes.get(id);
    if (!node?.exists) continue;
    for (const inst of node.instances) if (inst.id.startsWith(`${id}#`) && !frames.has(inst.id)) {
      const by = m.installedInto.get(inst.id)?.join ?? null;
      const rotation = rotations.get(inst.id);
      const placed = placements.get(inst.id);
      const worked = !!by || !!rotation || !!placed || declared.has(inst.id) || node.lifetime === 'step', bounded = worked && [...inst.startParts, ...inst.baseParts].some(p => { const box = m.sample.seat(p)?.box; return !!box && Number.isFinite(box.min[0]); });
      frames.set(inst.id, node.lifetime === 'step' && !bounded ? { kind: 'bench', offset: [0, 0, 0], installedBy: null }
        : !worked || !bounded ? seatFrame()
          : { kind: 'bench', offset: placed ?? [0, 0, 0], installedBy: by, ...(rotation ? { rotation } : {}), ...(placed ? { authoredOffset: true as const } : {}) });
    }
  }
  for (const id of m.walk) for (const inst of m.nodes.get(id)?.instances ?? []) if (!frames.has(inst.id)) frames.set(inst.id, seatFrame());
  const waiting = new Map<string, Vec3>(), solving = new Set<string>();
  const waitOf = (rid: string): Vec3 => into(waiting, rid, () => {
    const frame = frames.get(rid);
    const installed = m.installedInto.get(rid);
    const start = installed ? installed.arrival.legs[0] ?? (installed.arrival.dir ? scale(installed.arrival.dir, installed.arrival.distance) : null) : null;
    if (frame?.kind !== 'bench' || frame.authoredOffset || !installed || !start || solving.has(rid)) return frame?.offset ?? [0, 0, 0];
    solving.add(rid);
    const offset = add(waitOf(installed.into), frame.rotation ? transformDir(frame.rotation.matrix, start) : start);
    solving.delete(rid);
    return offset;
  });
  for (const [rid, frame] of frames) {
    const offset = waitOf(rid);
    if (frame.kind === 'bench' && len(sub(offset, frame.offset)) > 0) frames.set(rid, { ...frame, offset });
  }
  return frames;
}

const SAME_DIRECTION_DEG = 2;

function followed(fork: Fork | null | undefined, at: At, state: number): Fork['done'] {
  while (fork?.trail.every(([read, seen]) => read(at) === seen)) {
    fork.state = state;
    if (fork.done) return fork.done;
    fork = fork.next?.get(fork.read?.(at));
  }
  return undefined;
}
function branched(fork: Fork | null | undefined, trail: readonly Read[], state: number, done: NonNullable<Fork['done']>): Fork {
  if (!fork) return { state, trail, done };
  const at = fork.trail.findIndex(([, seen], i) => seen !== trail[i]?.[1]);
  if (at >= 0) {
    const { trail: own, ...rest } = fork, [read, seen] = own[at] as Read;
    return { state, trail: own.slice(0, at), read, next: new Map([[seen, { ...rest, trail: own.slice(at + 1) }], [trail[at]?.[1], { state, trail: trail.slice(at + 1), done }]]) };
  }
  const [, seen] = trail[fork.trail.length] ?? [];
  fork.state = state;
  if (fork.next) fork.next.set(seen, branched(fork.next.get(seen), trail.slice(fork.trail.length + 1), state, done)); else fork.done = done;
  return fork;
}

function expandOnce(shared: Shared, at: At, join: Join): NodeModel {
  const { project, kept: { state, forks } } = shared, own = into(forks, join, (): Forks => ({ from: null, nodes: new Map() })), known = followed(own.from, at, state);
  if (known) {
    for (const act of known.acts) act(at);
    return known.node;
  }
  const trail: Read[] = [], acts: ((at: At) => void)[] = [], seats = new Map<string, Seat | undefined>(), present = new Map<string, boolean>(), before = new Map<string, NodeModel | undefined>();
  const { movable } = shared.kept;
  let open: At | null = at;
  const look = <T>(read: (at: At) => T): T => { const seen = read(must(open, 'the build being worked out')); trail.push([read, seen]); return seen; }, seat: SeatOf = id => movable.has(realOf(id)) ? into(seats, id, () => look(read.seat(id))) : project.occ.get(realOf(id));
  const ctx: Ctx = {
    ...shared, look, seat, here: id => into(present, id, () => look(read.here(id))), node: id => into(before, id, () => look(read.node(id))), problems: [], shared: true, joins: { get: id => look(read.join(id)) }, get label() { return look(read.label); }, get hasTool() { return look(read.hasTool); },
    sample: { seat, get reference() { return look(read.reference); }, narration: { get: id => look(read.lent(id)), has: id => look(read.isLent(id)) } },
    act: change => { change(must(open, 'the build being worked out')); acts.push(change); },
  };
  const made = expandJoin(ctx, join);
  straightenArrivals(made);
  open = null;
  if (!ctx.shared) return made;
  const node = into(own.nodes, nodeKey(made), () => made);
  own.from = branched(own.from, trail, state, { node, acts });
  return node;
}

const instanceKeyOf = ({ origin, startParts, baseParts, partsAfter, arrivals, waits, ...inst }: Instance): unknown => [inst, listKey(origin), listKey(startParts), listKey(baseParts), listKey(partsAfter), movesKey(arrivals), movesKey(waits)];
const movesKey = (list: readonly Arrival[] | undefined): unknown => list?.map(a => { const { occ, ...own } = a; return [listKey(occ), own, a.short ? rawInsertionDir(a) : 0]; });
export const nodeKey = ({ join: _join, instances, worked, ...node }: NodeModel): string => sha256(JSON.stringify([node, worked && [...worked], instances.map(instanceKeyOf)]));

const freshKept = (movable: PartSet): Kept => ({ state: 0, graph: null, movable, joins: new Map(), forks: new Map(), lists: new Map(), pasts: new WeakMap(), units: new Map(), behinds: new WeakMap(), settled: new WeakMap(), written: new Map(), facts: { state: 0, fasteners: new Map(), turns: new Map() }, copies: freshCopies(), builds: new Map(), plans: new Map() });
const keptWork = new WeakMap<object, Kept>();
const elsewhereIn = (project: Project, sample: Sample): readonly string[] => { const view = viewOf(project, sample); return view.elsewhere ??= [...project.occ].flatMap(([id, seat]) => sample.seat(id) === seat ? [] : [id]); };
function keptFor(project: Project, graph: Graph, samples: readonly Sample[]): Kept {
  const own = new Set(project.samples), of = [...samples].reverse().find(sample => !own.has(sample)) ?? project, movable = samples.flatMap(sample => elsewhereIn(project, sample));
  let kept = keptWork.get(of);
  if (!kept || movable.some(id => !kept?.movable.has(id))) keptWork.set(of, kept = freshKept(new BitBuilder(movable, occTable(project)).freeze()));
  if (kept.graph !== graph) {
    kept.graph = graph;
    kept.facts.state = ++kept.state;
  }
  return kept;
}
function joinsOf({ joins, state }: Kept, graph: Graph): Map<string, Join> {
  return new Map(graph.joins.map(join => {
    const { intent: _why, ...works } = join, text = JSON.stringify(works), was = joins.get(join.id), own = was?.text === text ? was : { state, text, join };
    own.state = state;
    joins.set(join.id, own);
    return [join.id, own.join];
  }));
}
function writtenOf({ state, written }: Kept, joins: ReadonlyMap<string, Join>, teachings: ReadonlyMap<string, Teaching | undefined>, segmentOf: SegmentOf): Map<string, Written> {
  return new Map([...joins].map(([id, join]) => {
    const teaching = teachings.get(id), segments = (join.inputs ?? []).map((_, n) => segmentOf(id, n)), own = into(into(written, join, () => new Map<string, Written>()), JSON.stringify([teaching, segments]), () => ({ state, join, teaching, segments, plays: new Map() }));
    own.state = state;
    return [id, own];
  }));
}
function forgetOld({ state, joins, forks, lists, units, written, plans, copies: { facts } }: Kept): void {
  const old = (at: { state: number }): boolean => tooOld(at, state), used = new Set<NodeModel>();
  const swept = (fork: Fork | null): Fork | null => {
    if (!fork || old(fork)) return null;
    if (fork.done) used.add(fork.done.node);
    for (const [seen, next] of fork.next ?? []) if (!swept(next)) fork.next?.delete(seen);
    return fork;
  };
  for (const [id, join] of joins) if (old(join)) joins.delete(id);
  for (const [join, own] of forks) {
    own.from = swept(own.from);
    for (const [key, node] of own.nodes) if (!used.has(node)) own.nodes.delete(key);
    if (!own.from) forks.delete(join);
  }
  for (const [base, grown] of lists) {
    for (const [added, one] of grown) if (old(one)) grown.delete(added);
    if (!grown.size) lists.delete(base);
  }
  for (const [key, unit] of units) if (old(unit)) units.delete(key);
  for (const [join, all] of written) {
    for (const [key, own] of all) if (old(own)) all.delete(key); else for (const [node, list] of own.plays) {
      const needed = list.filter(one => !old(one));
      if (needed.length) own.plays.set(node, needed); else own.plays.delete(node);
    }
    if (!all.size) written.delete(join);
  }
  for (const [key, plan] of plans) if (old(plan)) plans.delete(key);
  for (const [text, fact] of facts) if (old(fact)) facts.delete(text);
}

function expandSample(shared: Shared, guide: Pick<At, 'graph' | 'joins' | 'hasTool'>, given: Sample, walk: string[]): Built {
  const { project } = shared, { graph, joins, hasTool } = guide, sample: Sample = hasTool ? toolSampleOf(given) : given;
  const expand = (first: Partial<Pick<At, 'rest' | 'taken'>> = {}): At => {
    const at: At = { ...guide, sample, nodes: new Map(), claims: new Map(), consumedBy: new Map(), tip: new Map(), filterHits: new Map(), problems: [], past: new Map(), went: [], landed: [], short: new Map(), waits: new Map(), ...first };
    for (const [turn, id] of walk.entries()) {
      const join = joins.get(id);
      if (!join) continue;
      const node = expandOnce(shared, at, join);
      at.nodes.set(id, node);
      recordNode(shared, at, node, turn);
    }
    return at;
  };
  const rests = graph.joins.filter(isRest);
  let at: At;
  if (rests.length) {
    const { taken } = expand({ taken: new Set() }), rest = inventoryOf(project, sample).filter(id => !taken?.has(id));
    at = expand({ rest });
    if (rests.length > 1) say(at, must(rests[1], 'rest').id, 'BAD_SHAPE', `${rests.map(j => j.id).join(', ')} are each the rest of the assembly: one given without parts holds what no join takes`);
  } else at = expand();
  const { nodes } = at, installedInto = new Map<string, { join: string; into: string; arrival: Arrival }>();
  for (const id of walk) for (const inst of nodes.get(id)?.instances ?? []) for (const a of inst.arrivals) if (a.kind === 'unit' && a.unit) installedInto.set(a.unit, { join: id, into: inst.id, arrival: a });
  const shape = walk.map(id => shapeText(nodes.get(id))).join(), was = shared.kept.builds.get(given), laid = was?.shape === shape ? was.laid : layParts(project, at, walk);
  const model: SampleModel = { sample, nodes, walk, owner: new Map([...at.claims].filter(([id]) => sample.occIds.has(id))), frames: new Map(), instanceOf: laid.instanceOf, problems: [...at.problems, ...laid.problems, ...unstatedMoves(at, walk)], present: laid.present, installedInto, filterHits: at.filterHits, operations: new Map(), initialPose: () => [0, 0, 0], posesAfter: new Map(), posesBefore: new Map(), copies: { instances: new Map(), windows: new Map(), classes: new Map() }, states: new Map(), shape };
  return { model, shape, laid };
}

interface Laying { nodes: ReadonlyMap<string, ShapedNode>; sample: Pick<Sample, 'label' | 'occIds'> }
function layParts(project: Project, { nodes, sample }: Laying, walk: readonly string[]): Laid {
  const problems: Problem[] = [], to = { sample, problems };
  const declared = declaredBench(nodes, walk), installed = new Set(walk.flatMap(id => nodes.get(id)?.instances.flatMap(inst => inst.arrivals.flatMap(a => a.kind === 'unit' && a.unit ? [a.unit] : [])) ?? []));
  const benchOf = (rid: string): boolean => !!nodes.get(rid.split('#')[0] ?? '')?.join.workingFrame || installed.has(rid) || declared.has(rid);
  for (const id of walk) {
    const node = nodes.get(id);
    if (!node?.exists || node.join.verb !== 'join' || node.instances.length < 2 || !node.instances.some(i => i.arrivals.length)) continue;
    for (const inst of node.instances) if (!inst.arrivals.length) say(to, id, 'TRAY_RESULT', `${id} works on ${node.instances.length} instances and ${describeInstance({ project }, inst)} receives nothing: the instances of one join are copies that get the same work, never a tray`, { subject: inst.id, alternatives: ['give the instances that get this work a base of their own (a selector or in)', 'take only those instances with count or in'] });
  }
  const table = occTable(project);
  const present = new Map<string, ReadonlySet<string>>();
  const instanceOf = new Map<string, string>();
  const inPlace = new BitBuilder(undefined, table), held = new Map<string, BitBuilder>(), here = new BitBuilder(sample.occIds, table).freeze();
  for (const id of walk) {
    const node = nodes.get(id);
    if (!node?.exists) continue;
    if (node.lifetime === 'step') {
      for (const inst of node.instances) present.set(`${id}|${inst.id}`, partsListed(inst.startParts, table).union(partsListed(inst.baseParts, table)));
      continue;
    }
    for (const inst of node.instances) {
      const mine = into(held, inst.id, () => new BitBuilder(undefined, table)), onBench = benchOf(inst.id);
      const hold = (parts: readonly string[], unit = false): void => {
        const listed = partsListed(parts, table);
        if (listed.isSubsetOf(mine)) return;
        if (!unit) for (const p of parts) if (!mine.has(p) && !instanceOf.has(p)) instanceOf.set(p, inst.id);
        mine.addAll(listed);
      };
      hold(inst.baseParts);
      hold(inst.startParts);
      present.set(`${id}|${inst.id}`, onBench ? mine.freeze() : inPlace.unionFreeze(mine));
      for (const a of inst.arrivals) hold(a.occ, a.kind === 'unit');
      if (onBench) continue;
      inPlace.addIntersection(mine.freeze(), here);
      for (const p of mine) if (isStandIn(p) && sample.occIds.has(realOf(p))) inPlace.add(p);
    }
  }
  connectionOrder(project, { nodes, ...to }, walk, present);
  return { present, instanceOf, problems };
}

function unstatedMoves({ nodes }: Pick<At, 'nodes'>, walk: readonly string[]): Problem[] {
  const told = new Set<string>();
  return walk.flatMap(id => (nodes.get(id)?.lifetime === 'step' ? [] : nodes.get(id)?.instances ?? []).flatMap(inst => inst.arrivals.flatMap(a => {
    if (!a.dir || stateMove(a) || a.legs.length || a.kind === 'path' || a.kind === 'leave' || Number.isNaN(a.distance) || told.has(`${id}|${a.input}`)) return [];
    told.add(`${id}|${a.input}`);
    return [{ code: 'ZERO_MOVE', join: id, message: `inputs[${a.input}]: how.distance is not given, so nothing moves and its parts appear in place. Give the distance in mm from the seat out to where the approach starts` }];
  })));
}

function connectionOrder(project: Project, at0: Laying & Pick<At, 'problems'>, walk: readonly string[], present: ReadonlyMap<string, ReadonlySet<string>>): void {
  const { nodes } = at0, blindArrivals = new Map<string, { at: number; order: number; receiver: ReadonlySet<string> }[]>();
  const reported = new Set<string>();
  for (const [at, id] of walk.entries()) {
    const node = nodes.get(id);
    if (!node || node.lifetime === 'step') continue;
    for (const inst of node.instances) for (const a of inst.arrivals) if (a.blind) {
      const event = { at, order: a.order, receiver: new Set([...inst.baseParts, ...inst.startParts, ...inst.arrivals.filter(b => b.order < a.order).flatMap(b => b.occ)]) };
      for (const p of a.occ) pushTo(blindArrivals, p, event);
    }
  }
  let arrivedAt: Map<string, string> | null = null;
  const arrivedAtMap = (): Map<string, string> => arrivedAt ??= (() => {
    const map = new Map<string, string>();
    for (const id of walk) {
      const node = nodes.get(id);
      if (!node || node.lifetime === 'step') continue;
      for (const inst of node.instances) {
        for (const p of inst.startParts) if (!map.has(p)) map.set(p, id);
        for (const a of inst.arrivals) for (const p of a.occ) if (!map.has(p)) map.set(p, id);
      }
    }
    return map;
  })();
  const nutsOf = new Map<string, { id: string; inst: Instance; nut: Arrival }[]>();
  for (const id of walk) for (const inst of nodes.get(id)?.instances ?? []) for (const nut of inst.arrivals) if (nut.threadedOnto) pushTo(nutsOf, nut.threadedOnto, { id, inst, nut });
  const thereForNut = (mid: string, { id, inst, nut }: { id: string; inst: Instance; nut: Arrival }): boolean =>
    (present.get(`${id}|${inst.id}`)?.has(mid) ?? (inst.baseParts.includes(mid) || inst.startParts.includes(mid)))
    || inst.arrivals.some(b => b.occ.includes(mid) && (b === nut || b.order < nut.order || (b.order === nut.order && !!b.stackScrew && b.stackScrew === nut.stackScrew && b.sub < nut.sub)));
  for (const [at, id] of walk.entries()) for (const inst of nodes.get(id)?.instances ?? []) {
    if (!inst.arrivals.some(a => a.screw && a.occ[0] && (project.connectionsOf.get(a.occ[0])?.length ?? 0) > 0)) continue;
    const pres = present.get(`${id}|${inst.id}`);
    const baseAndStart = pres ? null : new Set([...inst.baseParts, ...inst.startParts]);
    const minOrder = new Map<string, number>();
    const minStackSub = new Map<string, number>();
    for (const b of inst.arrivals) for (const p of b.occ) {
      if (b.order < (minOrder.get(p) ?? Infinity)) minOrder.set(p, b.order);
      if (b.stackScrew) {
        const sk = `${b.order}\0${b.stackScrew}\0${p}`;
        if (b.sub < (minStackSub.get(sk) ?? Infinity)) minStackSub.set(sk, b.sub);
      }
    }
    for (const a of inst.arrivals) {
      const screw = a.screw && a.kind !== 'unit' ? a.occ[0] : undefined;
      const conns = screw ? project.connectionsOf.get(screw) : undefined;
      if (!screw || !conns?.length) continue;
      const blindLater = (x: string, y: string): boolean => (blindArrivals.get(x) ?? []).some(b => b.receiver.has(y) && (b.at > at || (b.at === at && b.order > a.order)));
      for (const connection of conns) if (connection.members.some(m => m.occId === screw && m.role === 'fastener')) for (const member of connection.members) {
        const mid = member.occId;
        if (member.role === 'fastener' || mid === screw) continue;
        if (pres?.has(mid) || baseAndStart?.has(mid) || (minOrder.get(mid) ?? Infinity) < a.order || (!!a.stackScrew && (minStackSub.get(`${a.order}\0${a.stackScrew}\0${mid}`) ?? Infinity) < a.sub)) continue;
        if (nutsOf.get(screw)?.some(on => member.role === 'clamped' ? thereForNut(mid, on) : on.nut.occ.includes(mid))) continue;
        if (!at0.sample.occIds.has(mid) || (member.role === 'clamped' && (project.background.has(mid) || a.held || a.short || blindLater(mid, screw) || blindLater(screw, mid)))) continue;
        const key = `${screw}|${mid}`;
        if (reported.has(key)) continue;
        reported.add(key);
        const later = arrivedAtMap().get(mid), name = occName(project, mid);
        say(at0, id, 'CONNECTION_ORDER', `${occName(project, screw)} ${member.role === 'threaded-into' ? 'threads into' : 'clamps'} ${name} (${connection.status} connection ${connection.id}), and ${name} is ${later ? `only joined later, in ${later}` : 'not joined yet'}, so it is not present when the screw arrives`, {
          warning: connection.status !== 'verified',
          alternatives: [
            `if ${occName(project, screw)} fastens ${name} to this unit, leave it out of ${id} and install it in ${later ?? `the join that brings ${name} in`}, where ${name} is present`,
            later ? `join ${name} before ${id}` : `add ${name} as an input before the screw, or join it first`,
            `if ${name} slides over the screw head, mark its input blind: true`,
          ],
        });
      }
    }
  }
}

export { dirText };

function magazineLead(ctx: Ctx, placed: readonly string[], p: string, direction: Vec3, spread: number, distance: number): number {
  if (placed.length < 2 || !placed.includes(p)) return 0;
  const span = (q: string): [number, number] | null => {
    const b = ctx.seat(q)?.box;
    return b ? extentAlong(b, direction) : null;
  };
  const spans = placed.map(span);
  if (spans.some(x => !x)) return 0;
  const sorted = [...(spans as [number, number][])].sort((a, b) => a[0] - b[0]);
  const deepest = Math.min(...sorted.map(x => x[0]));
  if (!sorted.some((x, i) => i > 0 && x[0] - (sorted[i - 1] as [number, number])[1] > spread) || distance - (Math.max(...sorted.map(x => x[0])) - deepest) < spread) return 0;
  return (span(p) as [number, number])[0] - deepest;
}
