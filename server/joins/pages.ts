import type { About, MoveHow, PageLay, PageMove, Quat, Vec } from '../../core/guide.ts';
import { singularName } from './copy.ts';
import type { GuideStep, StepState } from './guide.ts';
import { bodyName, playedOperations } from './guide.ts';
import { literalOf, presentationOf, STACK_SPREAD_MM, type Problem, type Teaching } from './model.ts';
import { stackKeyOf, unitThreadHinge, type Beat, type Move, type Operation, type Phase } from './operations.ts';
import { BitBuilder, PartSet, partsListed, type PartTable, spansOverlap } from './part_set.ts';
import type { GraphModel, SampleModel } from './resolve.ts';
import { into, occName, occurrenceTarget as keyOf } from './util.ts';
import { type Vec3, add, invertRigid, isZero, len, round, roundVec, sub, transformPoint } from './vec.ts';
import { type FrameRotation, HALF_TURN_RAD, IDENTITY, matrixQuaternion, rotationFrom, sameRotation, sameTransform } from './working.ts';

export const BEAT_MS = 500;

type Spot = Omit<About, 'on'> & { on?: string };
export type Lay = Omit<PageLay, 'of' | 'about'> & { about?: Spot };
export interface Leg extends Omit<PageMove, 'of' | 'about' | 'how'> {
  parts: PartSet;
  about?: Spot;
  still?: Vec;
  how?: Omit<MoveHow, 'order'> & { order?: string[] };
}
export interface PlayedPage {
  follows: boolean;
  shows: PartSet;
  brings: PartSet;
  debut: PartSet;
  lay: Map<string, PartSet>;
  legs: Leg[];
  callouts: Map<string, BitBuilder>;
}
export interface TeachingFacts {
  teaching: Teaching | undefined;
  labels: Record<string, string>;
  batchOf: ReadonlyMap<number, number>;
  magazine: boolean;
}
export interface SharedFacts {
  model: GraphModel;
  table: PartTable;
  hardware: PartSet;
  beatMs: number;
  teachingOf: (join: string) => TeachingFacts;
  trainsOf: (step: string, beat: Beat) => ReadonlyMap<string, { pieces: string[] }>;
  mixed: (step: string, batch: number) => boolean;
  nameUnits: (names: string[]) => string;
}

interface Stand { at: Vec3; turn: FrameRotation | undefined; parts: BitBuilder }
type Timing = { pool?: string; how?: Leg['how'] };
const ZERO: Vec3 = [0, 0, 0];
const r4 = (v: Vec3): Vec => roundVec(v, 4);
const quat = (r: FrameRotation | undefined): Quat => matrixQuaternion(r?.matrix ?? IDENTITY).map(v => round(v, 8)) as Quat;
const byKey = (a: string, b: string): number => { const x = keyOf(a), y = keyOf(b); return x < y ? -1 : x > y ? 1 : 0; };

export class BuildPages {
  private readonly stands = new Map<string, Stand>();
  private readonly texts = new WeakMap<Vec3 | FrameRotation, Map<string, string>>();
  private readonly bases = new Map<Operation, Map<FrameRotation | undefined, PartSet>>();
  private readonly known: BitBuilder;
  private readonly seen: BitBuilder;
  private readonly sighted: BitBuilder;
  private readonly appeared = new Set<string>();
  private readonly facts: SharedFacts;
  private readonly problems: Problem[];
  private stage = '';
  private bench = false;
  private shown: PartSet;
  readonly sm: SampleModel;

  constructor(sm: SampleModel, facts: SharedFacts, problems: Problem[]) {
    this.sm = sm;
    this.facts = facts;
    this.problems = problems;
    this.known = this.bits();
    this.seen = this.bits();
    this.sighted = this.bits();
    this.shown = this.bits().freeze();
  }
  private bits(parts: Iterable<string> = []): BitBuilder { return new BitBuilder(parts, this.facts.table); }

  step(step: GuideStep): PlayedPage[] {
    const { sm } = this, state = sm.states.get(step.key), node = sm.nodes.get(step.join), moved = (sm.operations.get(step.join) ?? []).map(op => op.movers), forget = (all: readonly (readonly string[])[]): void => { for (const parts of all) this.known.deleteAll(this.listed(parts)); };
    forget(node?.instances.map(unit => unit.startParts) ?? []);
    if (!state?.active) { forget(moved); return []; }
    const taught = step.kind === 'taught' ? playedOperations(sm, step.join, step.cls) : [], opens = step.stage !== this.stage, before = this.shown, unit = state.played;
    if (opens) { this.stage = step.stage; this.shown = this.bits().freeze(); this.seen.clear(); }
    this.place(step, state, opens && (state.bench || this.bench) ? this.shown : before, step.kind === 'taught' && !unit ? [PartSet.of(state.start)] : taught.filter(op => op.kind === 'unit').map(op => this.listed(op.movers)));
    if (unit && !unit.id.startsWith(`${step.join}#`) && unit.baseParts.length && this.listed(unit.baseParts).isSubsetOf(state.start) && !spansOverlap(this.listed(unit.baseParts), this.sighted)) this.appeared.add(step.key);
    const pages = state.plan.length ? this.beats(step, state) : [this.page(false, PartSet.of(state.start), this.fresh(state.start), [], new Map())];
    forget(node?.lifetime === 'step' ? [...moved, ...node.instances.map(unit => unit.partsAfter)] : moved);
    this.shown = PartSet.of(state.finish);
    this.bench = state.bench;
    this.sighted.addAll(state.start).addAll(state.finish);
    return pages;
  }
  appears(step: string): boolean { return this.appeared.has(step); }

  carryBack(steps: readonly PlayedPage[][]): void {
    const pages = steps.flatMap((own, n) => own.map(page => ({ page, goesOn: n > 0 || page.follows })));
    pages.forEach(({ page, goesOn }, i) => {
      const head = pages.reduce((at, own, k) => k < i && !own.goesOn ? k : at, -1);
      if (!goesOn || page.follows || head < 0 || !page.debut.size) return;
      const lays = [...page.lay].map(([lay, parts]) => [lay, this.bits().addIntersection(parts, page.debut).freeze()] as const), turned = lays.flatMap(([lay, parts]) => (JSON.parse(lay) as Lay).turn ? [...parts] : []), waits = page.debut.without(turned);
      for (const { page: earlier } of pages.slice(head, i)) {
        earlier.shows = earlier.shows.union(waits);
        for (const [lay, parts] of lays) { const own = parts.without(turned); if (own.size) earlier.lay.set(lay, (earlier.lay.get(lay) ?? own).union(own)); }
      }
    });
  }

  laysOf(parts: PartSet): Map<string, PartSet> {
    const out = new Map<string, PartSet>();
    for (const [lay, own] of this.stands) if (spansOverlap(parts, own.parts)) out.set(lay, parts.within(own.parts));
    return out;
  }

  private fresh(now: ReadonlySet<string>): PartSet { return PartSet.of(now).without(this.shown); }
  private listed(parts: readonly string[]): PartSet { return partsListed(parts, this.facts.table); }
  private stand(parts: PartSet, at: Vec3, turn: FrameRotation | undefined): void {
    const lay = this.lay(at, turn);
    for (const [other, own] of this.stands) if (other !== lay && !own.parts.deleteAll(parts).size) this.stands.delete(other);
    if (lay) into(this.stands, lay, () => ({ at, turn, parts: this.bits() })).parts.addAll(parts);
  }
  private atOf(part: string): Vec3 { for (const own of this.stands.values()) if (own.parts.has(part)) return own.at; return ZERO; }

  private place(step: GuideStep, state: StepState, before: PartSet, taken: readonly PartSet[]): void {
    const { sm } = this, done = step.kind === 'copies' || !state.played, poses = (done ? sm.posesAfter : sm.posesBefore).get(step.join), frames = (done ? sm.rotationsAfter : sm.rotationsBefore)?.get(step.join);
    const start = PartSet.of(state.start), unread = this.bits(start).deleteAll(this.known), now = new Map<string, Stand>();
    for (const own of taken) unread.deleteAll(own.within(this.shown));
    this.known.addAll(start);
    for (const part of unread) {
      const at = poses?.get(part) ?? sm.initialPose(part), turn = turnOf(frames?.get(part));
      into(now, this.lay(at, turn), () => ({ at, turn, parts: this.bits() })).parts.add(part);
    }
    for (const [lay, own] of now) for (const part of before.within(own.parts)) if (!this.stands.get(lay)?.parts.has(part)) this.jump(step, part, this.atOf(part), own.at);
    for (const { at, turn, parts } of now.values()) this.stand(parts.freeze(), at, turn);
  }

  private jump(step: GuideStep, part: string, was: Vec3, at: Vec3): void {
    if (isZero(sub(was, at), 1e-6) || this.problems.some(p => p.code === 'SCENE_JUMP' && p.join === step.join && p.sample === this.sm.sample.label)) return;
    this.problems.push({ code: 'SCENE_JUMP', join: step.join, sample: this.sm.sample.label, message: `${occName(this.facts.model.project, part)} is shown at one spot when ${step.key} starts and the step needs it at another, ${Math.round(len(sub(at, was)))} mm away, with no move between: it would jump`, alternatives: ['build it in the chapter it is used in, or use it in a later chapter'] });
  }

  private beats(step: GuideStep, state: StepState): PlayedPage[] {
    const { sm } = this, out: PlayedPage[] = [], before = sm.rotationsBefore?.get(step.join);
    let shown = PartSet.of(state.start), brings = this.fresh(state.start);
    state.plan.forEach((beat, b) => {
      const visible = PartSet.of(state.beats[b] as ReadonlySet<string>);
      if (!beat.continues) {
        const added = visible.without(shown), next = state.plan.findIndex((other, k) => k > b && !other.continues);
        let left = added;
        for (const from of state.plan.slice(b, next < 0 ? undefined : next)) for (const move of from.moves) for (const op of move.ops) for (const [base, own] of this.byBase(op)) {
          const parts = left.within(own), ph = op.phases[move.phase];
          if (!parts.size) continue;
          left = left.without(parts);
          this.stand(parts, (from.kind === 'magazine' && !this.facts.trainsOf(step.key, from).has(stackKeyOf(op)) ? op.stack?.unstaged : undefined) ?? op.start.offset, ph && turnOf(rotationFrom(op, base, ph.from)));
        }
        for (const part of left) this.stand(this.listed([part]), this.atOf(part), turnOf(before?.get(part)));
        brings = b === 0 ? this.fresh(visible) : added;
      } else brings = visible.without(visible);
      shown = visible;
      for (const op of new Set(beat.moves.flatMap(move => move.ops))) {
        const ph = op.phases[(beat.moves.find(move => move.ops.includes(op)) as Move).phase];
        if (ph) for (const [base, parts] of this.byBase(op)) this.stand(parts, ph.from.offset, turnOf(rotationFrom(op, base, ph.from)));
      }
      const { legs, callouts } = this.legs(step, beat);
      out.push(this.page(beat.continues, visible, brings, legs, callouts));
      for (const move of beat.moves) for (const op of move.ops) {
        const ph = op.phases[move.phase];
        if (ph) for (const [base, parts] of this.byBase(op)) this.stand(parts, ph.to.offset, turnOf(rotationFrom(op, base, ph.to)));
      }
    });
    return out;
  }

  private page(follows: boolean, shows: PartSet, brings: PartSet, legs: Leg[], callouts: Map<string, BitBuilder>): PlayedPage {
    const debut = shows.without(this.seen), first = [...legs].sort((a, b) => a.start - b.start);
    this.seen.addAll(shows);
    const [turning, idle] = dealt(first.filter(leg => leg.turn), shows), [moving, still] = dealt(first.filter(leg => leg.from ?? leg.still), shows), lays = this.laysOf(idle.within(still));
    const add = (parts: PartSet, at: Vec | undefined, turn: Quat | undefined, about: Spot | undefined): void => {
      const lay: Lay = { ...(at && at.some(v => v) ? { at } : {}), ...(turn && (turn[0] || turn[1] || turn[2]) ? { turn, ...(about ? { about } : {}) } : {}) };
      if (parts.size && (lay.at || lay.turn)) { const text = JSON.stringify(lay); lays.set(text, lays.get(text)?.union(parts) ?? parts); }
    };
    for (const [leg, parts] of turning) {
      for (const [other, own] of moving) if (spansOverlap(parts, own)) add(parts.within(own), other.from ?? other.still, leg.turn?.[0], leg.about);
      const alone = parts.within(still);
      if (alone.size) { let seated = alone; for (const [text, own] of this.laysOf(alone)) { add(own, (JSON.parse(text) as Lay).at, leg.turn?.[0], leg.about); seated = seated.without(own); } add(seated, undefined, leg.turn?.[0], leg.about); }
    }
    for (const [leg, parts] of moving) {
      const alone = parts.within(idle), opens = legs.find(other => other.turn && other.parts === leg.parts)?.about;
      if (alone.size) { let seated = alone; for (const [text, own] of this.laysOf(alone)) { const { turn, about } = JSON.parse(text) as Lay; add(own, leg.from ?? leg.still, turn, opens ?? about); seated = seated.without(own); } add(seated, leg.from ?? leg.still, undefined, undefined); }
    }
    return { follows, shows, brings, debut, lay: lays, legs, callouts };
  }

  private lay(at: Vec3, turn: FrameRotation | undefined): string {
    const own = this.texts.get(turn ?? at) ?? new Map<string, string>();
    this.texts.set(turn ?? at, own);
    return into(own, turn ? at.join() : '', () => {
      if (!turn) return isZero(at, 1e-6) ? '' : JSON.stringify({ at: r4(at) });
      const about = this.about(turn.pivot, turn.part), spot = add(at, sub(transformPoint(turn.matrix, about.at), about.at));
      return JSON.stringify({ ...(isZero(spot, 1e-4) ? {} : { at: r4(spot) }), ...(sameRotation(turn, undefined) ? {} : { turn: quat(turn), about }) });
    });
  }
  private byBase(op: Operation): Map<FrameRotation | undefined, PartSet> {
    return into(this.bases, op, () => {
      const parts = this.listed(op.movers), out = new Map<FrameRotation | undefined, BitBuilder>();
      if (!op.rotations?.size) return new Map([[undefined, parts]]);
      for (const part of parts) into(out, op.rotations.get(part), () => this.bits()).add(part);
      return new Map([...out].map(([base, own]) => [base, own.freeze()]));
    });
  }
  private about(pivot: Vec3, part: string): Spot {
    const seat = this.sm.sample.seat(part);
    return { at: r4(pivot), on: keyOf(part), point: r4(seat ? transformPoint(invertRigid(seat.world), pivot) : pivot) };
  }

  private legs(step: GuideStep, beat: Beat): { legs: Leg[]; callouts: Map<string, BitBuilder> } {
    const { sm, facts } = this, { teaching, labels, batchOf, magazine } = facts.teachingOf(step.join), legs: Leg[] = [], callouts = new Map<string, BitBuilder>();
    const trains = beat.kind === 'magazine' ? facts.trainsOf(step.key, beat) : new Map<string, { pieces: string[] }>();
    const label = ({ kind, input, entry }: Operation): string | undefined => { const own = labels[String(kind === 'push' || kind === 'actuate' ? entry : input)]; return own ? singularName(own) : undefined; };
    const allHardware = (moves: readonly Move[]): boolean => moves.every(m => m.ops.every(op => op.kind !== 'unit' && this.listed(op.movers).isSubsetOf(facts.hardware)));
    beat.moves.forEach((move, slot) => {
      const cart = `m${slot}`, names = new Set(move.ops.map(label)), units = move.ops.some(op => op.kind === 'unit' || op.kind === 'actuate' || op.kind === 'push') ? [...new Set(move.ops.flatMap(op => op.unit ?? []))] : [];
      const unitNames = units.flatMap(unit => bodyName(sm, unit, step.join, facts.model.walk) ?? []);
      const [only] = names, name = names.size === 1 && only ? only : Object.hasOwn(labels, 'motion') ? singularName(labels['motion'] as string) : units.length && unitNames.length === units.length ? facts.nameUnits(unitNames) : undefined;
      for (const op of move.ops) {
        const batch = batchOf.get(op.input) ?? -1, together = batch >= 0 ? teaching?.concurrent?.findIndex(group => group.includes(batch)) ?? -1 : -1;
        for (const [kind, at] of [['batch', batch], ['concurrent', together]] as const) if (at >= 0 && labels[`${kind}:${at}`]) into(callouts, `${kind}:${at}`, () => this.bits()).addAll(this.listed(op.movers));
      }
      const train = beat.moves.filter(m => (m.train ?? 0) === (move.train ?? 0));
      let timing: Timing;
      if (train.length > 1) {
        const loose = magazine && allHardware(train) && ((!!beat.slot && !beat.slot.whole) || !train.some(m => { const batch = batchOf.get(m.input); return batch !== undefined && facts.mixed(step.key, batch); }));
        timing = { pool: move.train === undefined ? 'x' : `x${move.train}`, how: loose ? { queue: true, stagger: facts.beatMs, order: train.flatMap(m => [...new Set(m.ops.flatMap(op => op.movers))].sort(byKey)) } : { stagger: facts.beatMs } };
      } else {
        const queue = magazine && new Set(move.ops.flatMap(op => op.movers)).size > 1 && allHardware([move]);
        timing = { ...(move.train !== undefined ? { pool: `x${move.train}` } : queue ? { pool: `y${slot}` } : {}), ...(queue ? { how: { queue: true } } : {}) };
      }
      for (const op of move.ops) {
        const ph = op.phases[move.phase] as Phase, hinge = beat.moves.some(other => other.ops.includes(op) && op.phases[other.phase]?.kind === 'turn') ? op.hinge : undefined;
        const placed = [...this.byBase(op)].map(([base, parts]) => {
          const from = rotationFrom(op, base, ph.from), to = rotationFrom(op, base, ph.to), known = base ?? to ?? sm.rotationsBefore?.get(step.join)?.get(op.movers[0] as string);
          const pivot = known ? hinge && base ? transformPoint(invertRigid(base.matrix), hinge.origin) : (from ?? known).pivot : undefined, shift = pivot ? sub(transformPoint((from?.matrix ?? IDENTITY), pivot), pivot) : ZERO;
          return { base, parts, from, to, known, pivot, spot: (v: Vec3): Vec => r4(add(v, shift)) };
        });
        if (op.stack && beat.kind === 'magazine') {
          const shared = trains.get(stackKeyOf(op)), id = shared ? `copies ${shared.pieces[0] ?? ''}` : `${op.input} ${op.stack.screw}`, own = label(op);
          const how: Leg['how'] = { queue: true, gap: shared ? 0 : literalOf(facts.model.graph.joins.find(j => j.id === op.join)?.inputs?.[op.input]?.how.spread) ?? STACK_SPREAD_MM, stagger: facts.beatMs, order: shared ? shared.pieces : op.stack.order, ...(op.screw ? { screw: true, ...(ph.thread ? { thread: ph.thread } : {}) } : {}) };
          if (!how.gap) delete how.gap;
          for (const { parts, spot } of placed) legs.push({ parts, start: 0, ms: facts.beatMs, from: spot((shared ? undefined : op.stack.unstaged) ?? ph.from.offset), to: spot(ph.to.offset), pool: `s${id}`, cart: `s${id}`, ...(own ? { name: own } : {}), how });
          continue;
        }
        const apart = /\|held\d*$/.exec(op.key)?.[0].slice(1), ownName = label(op), inputName = ownName ?? name, entry = apart || ownName === undefined || op.entry === undefined ? undefined : `part${op.entry}`, feed = (teaching?.feed?.[String(op.input)] ?? 0) > move.phase, start = (move.at ?? 0) * facts.beatMs;
        const slide: Partial<Leg> = { cart: [cart, apart ?? entry].filter(Boolean).join(' '), ...(apart ? { slot: cart } : {}), ...(!apart && inputName !== undefined ? { name: inputName } : {}), ...(inputName !== undefined ? { owner: `i${entry ?? op.input}` } : {}) };
        const timed: Timing = move.at !== undefined ? { pool: `x${move.train} ${move.at}`, how: { ease: ph.kind === 'turn' ? 'linear' : (ph.screwIn ?? (op.phases.length === 1 && op.screw)) ? 'screw' : 'smooth' } } : timing;
        const round = unitThreadHinge(op, ph), { thread } = ph;
        for (const { base, parts, from, to, known, pivot, spot } of placed) {
          const moves = len(sub(ph.to.offset, ph.from.offset)) > 1e-6;
          if (ph.kind === 'line' || moves) legs.push({ parts, start, ms: facts.beatMs, from: spot(ph.from.offset), to: spot(ph.to.offset), ...(round ? { about: this.about(transformPoint(invertRigid(base?.matrix ?? IDENTITY), round.origin), round.part) } : {}), ...slide, ...timedHow(timed, { ...(ph.screwIn ? { screw: true, ...(thread ? { thread } : {}) } : {}), ...(feed ? { feed: true } : {}) }) });
          if (ph.kind === 'turn' && hinge) {
            const angle = (ph.from.angle + ph.to.angle) / 2, half = Math.abs(ph.to.angle - ph.from.angle) >= HALF_TURN_RAD ? quat(rotationFrom(op, base, { angle })) : undefined;
            const stagger = timed.how?.stagger, about = known && pivot ? this.about(pivot, hinge.part) : { at: r4(hinge.origin), on: keyOf(hinge.part), point: r4(hinge.local) };
            legs.push({ parts, start, ms: facts.beatMs, turn: half ? [quat(from), quat(to), half] : [quat(from), quat(to)], about, ...(moves ? slide : { cart, ...(name !== undefined ? { name } : {}), ...(known ? { still: spot(ph.from.offset) } : {}) }), ...timedHow({ ...(timed.pool ? { pool: timed.pool } : {}), how: { ...(stagger === undefined ? {} : { stagger }) } }, feed ? { feed: true } : {}) });
          }
        }
      }
    });
    return { legs: together(legs), callouts };
  }
}

const turnOf = (r: FrameRotation | undefined): FrameRotation | undefined => r && !sameTransform(r, undefined) ? r : undefined;
const timedHow = ({ pool, how }: Timing, own: Partial<MoveHow>): Pick<Leg, 'pool' | 'how'> => {
  const all = { ...how, ...own };
  return { ...(pool ? { pool } : {}), ...(Object.keys(all).length ? { how: all } : {}) } as Pick<Leg, 'pool' | 'how'>;
};
function dealt(legs: readonly Leg[], shows: PartSet): [[Leg, PartSet][], PartSet] {
  const out: [Leg, PartSet][] = [];
  let left = shows;
  for (const leg of legs) { const own = left.within(leg.parts); if (own.size) { out.push([leg, own]); left = left.without(own); } }
  return [out, left];
}
function together(legs: Leg[]): Leg[] {
  const beats = new Map<string, NonNullable<Leg['how']>>(), nameOf = (leg: Leg): string => [leg.pool ?? leg.cart, leg.start, leg.ms].join('|');
  for (const leg of legs) if (leg.how) beats.set(nameOf(leg), { ...beats.get(nameOf(leg)), ...leg.how });
  return legs.map(leg => {
    const { screw, thread, ease, feed } = leg.how ?? {}, { queue, gap, stagger, order } = beats.get(nameOf(leg)) ?? {}, how = { ...(screw ? { screw } : {}), ...(thread ? { thread } : {}), ...(ease ? { ease } : {}), ...(feed ? { feed } : {}), ...(queue ? { queue } : {}), ...(gap ? { gap } : {}), ...(stagger ? { stagger } : {}), ...(order ? { order } : {}) };
    const { how: _own, ...rest } = leg;
    return Object.keys(how).length ? { ...rest, how } : rest;
  });
}

export const factsOf = (model: GraphModel, join: string, teaching: Teaching | undefined): TeachingFacts => {
  const batchOf = new Map<number, number>();
  teaching?.batches.forEach((inputs, batch) => { for (const input of inputs) if (!batchOf.has(input)) batchOf.set(input, batch); });
  return { teaching, labels: presentationOf(model.graph, join).labels ?? {}, batchOf, magazine: presentationOf(model.graph, join).teaching?.magazine !== false };
};
