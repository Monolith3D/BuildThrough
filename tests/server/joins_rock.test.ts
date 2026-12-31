// A part tilted in: held tilted along its way and turned at the seat, or with `coupled` turned while it goes in.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { qrotate } from '../../core/gizmo-views.ts';
import { placeAt } from '../../core/motion.ts';
import { spotAtSize } from '../../core/sizing.js';
import { MODEL_STATE, setModel } from '../../core/state-model.js';
import { must, numAt } from '../../server/checked.ts';
import { boxCorners } from '../../server/joins/framing.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { testing } from '../../server/joins/geometry.ts';
import type { Probe, SweepSpec } from '../../server/joins/sweep.ts';
import { checkPhases, type Operation, type Phase, phasePose, playedPose } from '../../server/joins/operations.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import type { Catalog } from '../../server/joins/solidcraft.ts';
import { add, type Box, sub, transformPoint, type Vec3 } from '../../server/joins/vec.ts';
import { IDENTITY, turnMatrix } from '../../server/joins/working.ts';
import { clips, found, type Json, modelOf, opOf, pagesOf, project, round, sample, seatOf, shapeProblems, sheet, stateOf } from './joins_enclosure.support.ts';

const [clip, other] = clips as [string, string], DEG = Math.PI / 180;
const receiver: Json = { id: 'receiver', verb: 'reference', parts: [{ occ: [sheet] }] };
const rockOf = (part: string, axis: string, angle: number, at: Vec3, more: Json = {}): Json => ({ axis, angle, pivot: { part: { occ: [part] }, at }, ...more });
const fit = (part: string, rock: Json, how: Json = {}, base: Json = receiver): GraphModel => modelOf(base, { id: 'fit', base: { result: 'receiver' }, inputs: [{ part: { occ: [part] }, how: { kind: 'place', dir: '+z', distance: 40, ...how, rock } }] });
/** Where a pivot written as a fraction of a part's bounds lies in the part. */
const pivotIn = (part: string, at: Vec3): Vec3 => { const { min, max } = must(seatOf(part).local, part); return at.map((v, i) => numAt(min, i) + v * (numAt(max, i) - numAt(min, i))) as Vec3; };
const near = (a: readonly number[], b: readonly number[], tol: number, what: string): void => { assert.ok(a.length === b.length && a.every((v, i) => Math.abs(v - numAt(b, i)) < tol), `${what}: ${a.join()} is not ${b.join()}`); };
// The same turn from opposite faces about opposite axes, and a quarter turn.
const cases: [string, string, number, Vec3][] = [[clip, '+x', 30, [0, 0.25, 0]], [other, '-x', -30, [1, 0.25, 0]], [clip, '+y', 90, [0.5, 0, 1]]];

test('a rocked part is lowered held tilted, then turned about its own pivot, checked from the seat outward', () => {
  for (const [part, axis, angle, at] of cases) {
    const op = opOf(fit(part, rockOf(part, axis, angle, at)), 'fit'), [line, turn] = op.phases as [Phase, Phase];
    assert.deepEqual(op.phases.map(ph => [ph.kind, ph.label, round([ph.from.angle / DEG, ph.to.angle / DEG])]), [['line', 'lowered, held tilted', [angle, angle]], ['turn', 'rocked into the seat', [angle, 0]]]);
    assert.deepEqual([line.to, turn.from.offset], [turn.from, turn.to.offset]);
    assert.deepEqual([line.permits, turn.permits.deflection], [{ seat: false, deflection: true, thread: false, boundedFlexure: true }, true], 'on the way only a bounded flexure is excused');
    near(must(op.hinge, 'the hinge').local, pivotIn(part, at), 1e-8, 'the pivot');
    assert.deepEqual(checkPhases(op).map(ph => ph.kind), ['turn', 'line']);
  }
});

test('every page of a compile names its join, and the step it goes on with', () => {
  assert.deepEqual([...compileGraph(fit(clip, rockOf(clip, '+x', 30, [0, 0.25, 0]))).pages], [['js_fit', { step: 'js_fit', join: 'fit' }], ['js_fit_b2', { step: 'js_fit', join: 'fit' }]]);
});

test('a coupled rock turns while it goes in, checked in straight pieces along the way it is played', () => {
  for (const [part, axis, angle, at] of cases) {
    const op = opOf(fit(part, rockOf(part, axis, angle, at, { coupled: true })), 'fit'), turn = must(op.phases[0], 'the turn'), pieces = checkPhases(op);
    assert.deepEqual([op.phases.length, turn.kind, round(sub(turn.from.offset, op.frame)), round([turn.from.angle / DEG]), turn.to, turn.permits], [1, 'turn', [0, 0, 40], [angle], { offset: op.frame, angle: 0 }, { seat: true, deflection: true, thread: false, boundedFlexure: true }]);
    near(must(op.hinge, 'the hinge').local, pivotIn(part, at), 1e-8, 'the pivot');
    assert.ok(pieces.length > 1);
    assert.deepEqual([pieces[0]?.from, round(must(pieces.at(-1), 'last').to.offset)], [{ offset: [0, 0, 0], angle: 0 }, [0, 0, 40]]);
    const played = { kind: turn.kind, from: { offset: [0, 0, 40] as Vec3, angle: turn.from.angle }, to: { offset: [0, 0, 0] as Vec3, angle: 0 } };
    for (const piece of pieces) for (const end of [piece.from, piece.to]) near(end.offset, playedPose(played, 1 - end.angle / turn.from.angle, null).offset, 1e-9, 'a checked point');
    assert.deepEqual(pieces.map(piece => piece.permits.seat), pieces.map((_, i) => i === 0), 'only the piece at the seat may touch it');
  }
  const path = opOf(fit(clip, rockOf(clip, '+x', 30, [0, 0.25, 0], { coupled: true }), { kind: 'path', via: [[0, 20, 40], [0, 0, 20]] }), 'fit');
  assert.deepEqual(path.phases.map(ph => [ph.label, round(sub(ph.from.offset, path.frame)), round([ph.from.angle / DEG, ph.to.angle / DEG])]), [['lowered, held tilted', [0, 20, 40], [30, 30]], ['turned into the seat as it goes in', [0, 0, 20], [30, 0]]], 'on a path it turns along the last leg');
});

test('every corner of a rocked part is shown where it is checked, on a turned receiver too', () => {
  // The scene reads a pivot from the part it lies on, as the Builder does.
  setModel('registry', new Map([...sample.occIds].map(id => [`occ|${id}`, { meshes: [], name: id, occId: id, m: seatOf(id).world.flat().map((v, i) => [3, 7, 11].includes(i) ? v / 10 : v) }])) as never);
  for (const working of [0, 90, -90]) for (const [part, axis, at] of [[clip, '+x', [0, 0.25, 1]], [other, '-y', [1, 0.25, 0]]] as [string, string, Vec3][]) for (const [angle, coupled] of [[30, false], [90, true], [-150, true], [179, true]] as const) for (const how of [{}, { kind: 'path', via: [[0, 20, 40], [0, 0, 20]] }]) {
    const base = working ? { id: 'receiver', verb: 'given', parts: [{ occ: [sheet] }], workingFrame: { axis: '+x', angle: working, pivot: { part: { occ: [sheet] }, at: [0.2, 0.7, 0] } } } : receiver;
    const model = fit(part, rockOf(part, axis, angle, at, coupled ? { coupled } : {}), how, base), op = opOf(model, 'fit'), hinge = must(op.hinge, 'the hinge'), held = op.rotations?.get(part)?.matrix ?? IDENTITY, pages = pagesOf(model, 'fit', spotAtSize(MODEL_STATE as never, null));
    assert.deepEqual(pages.map(page => page.follows), op.phases.map((_, i) => i > 0), 'one displayed step');
    op.phases.forEach((phase, i) => { for (const done of [0, 0.25, 0.5, 0.75, 1]) {
      const page = must(pages[i], 'a page for the phase'), { at: shift, turn, about } = placeAt(page, `occ|${part}`, done * page.ms), pose = phasePose(phase, done), turned = turnMatrix(hinge.axis, hinge.origin, pose.angle);
      for (const corner of boxCorners(seatOf(part).box)) near(add(add(qrotate(turn ?? [0, 0, 0, 1], sub(corner, about)), about), shift), add(transformPoint(turned, transformPoint(held, corner)), pose.offset), 3e-3, `on ${working}, turned ${angle}, phase ${i} at ${done}`);
    } });
  }
});

test('a rock is for a loose part or a whole unit, alone, and coupled is only true and under a half turn', () => {
  const rock = rockOf(clip, '+x', 30, [0, 0.25, 0]), said = (input: Json): string => shapeProblems({ id: 'fit', base: 'receiver', inputs: [{ part: 'latch_pin_x60', how: { kind: 'place', distance: 20, rock }, ...input }] }).map(p => `${p.code} ${p.message}`).join('\n');
  for (const input of [{ part: undefined, stack: ['latch_pin_x60'] }, { how: { kind: 'screw', rock, distance: 20 } }, { how: { kind: 'place', rock, align: rock, distance: 20 } }, { how: { kind: 'place', align: rock, rock: { ...rock, coupled: true } } }, { how: { kind: 'place', rock, open: { axis: '+x', through: 'latch_pin_x60', angle: 30 } } }]) assert.match(said(input), /rock brings a loose part or a whole unit/, JSON.stringify(input));
  assert.equal(said({ part: undefined, result: 'prepared' }), '');
  for (const coupled of [false, 'yes', 1]) assert.match(said({ how: { kind: 'place', rock: { ...rock, coupled } } }), /rock.coupled must be true/);
  for (const angle of [180, -180]) assert.deepEqual([/under 180 degrees/.test(said({ how: { kind: 'place', rock: { ...rock, angle, coupled: true } } })), said({ how: { kind: 'place', rock: { ...rock, angle } } })], [true, '']);
  assert.equal(said({ how: { kind: 'place', rock: { ...rock, coupled: true } } }), '');
  const screw = must([...sample.occIds].find(id => sample.seat(id)?.fastener?.head), 'a screw');
  assert.ok(found(modelOf(receiver, { id: 'screw', base: { result: 'receiver' }, inputs: [{ part: { occ: [screw] }, how: { kind: 'place', dir: 'head', rock: rockOf(screw, '+x', 30, [0, 0.25, 0]), distance: 20 } }] })).includes('ROCK_FASTENER'), 'a screw goes in along its axis');
});

const NONE = { seat: false, deflection: false, thread: false }, FLEX: Phase['permits'] = { ...NONE, deflection: true, boundedFlexure: true };
const phase = (kind: Phase['kind'], from: [Vec3, number], to: [Vec3, number], permits: Phase['permits'] = NONE): Phase => ({ kind, from: { offset: from[0], angle: from[1] }, to: { offset: to[0], angle: to[1] }, permits, label: kind, weight: 1 });
const around = (at: Vec3, half: number): Box => ({ min: at.map(v => v - half) as Vec3, max: at.map(v => v + half) as Vec3 });
/** One part turning about z through the origin, against one that stands still. */
const against = (part: Box, still: Box, phases: Phase[], more: Partial<SweepSpec> = {}): SweepSpec => ({ movers: ['part'], present: ['still'], displaced: new Map(), hinge: { axis: [0, 0, 1], origin: [0, 0, 0] }, phases, box: id => id === 'part' ? part : still, turnsInto: new Set(), deflects: () => false, ...more });
const gap = (spec: SweepSpec, pose: Phase['from']): number => { const a = testing.poseBox(must(spec.box('part'), 'part'), spec.hinge, pose), b = must(spec.box('still'), 'still'); return Math.hypot(...[0, 1, 2].map(i => Math.max(0, numAt(b.min, i) - numAt(a.max, i), numAt(a.min, i) - numAt(b.max, i)))); };
const probe = (spec: SweepSpec): Probe => ({ measure: async poses => new Map([['part|still', gap(spec, must(poses.get('part'), 'pose'))]]) });

test('an obstacle a part meets only partway through its turn is a collision, though both ends are clear of it', async () => {
  // Raised 10 mm while it turns a quarter: halfway it is at 45 degrees and 5 mm up.
  const spec = against(around([10, 0, 0], 0.1), around([10 * Math.SQRT1_2, 10 * Math.SQRT1_2, 5], 0.3), [phase('turn', [[0, 0, 0], 0], [[0, 0, 10], Math.PI / 2])]), met = await testing.sweepWith(spec, probe(spec)), turn = must(spec.phases[0], 'the turn');
  assert.ok(met.status === 'collision' && (met.findings[0]?.at ?? 0) > 35 && (met.findings[0]?.at ?? 0) < 55);
  assert.ok([0, 1].every(end => gap(spec, phasePose(turn, end)) > 1));
  const apart = { ...spec, phases: [phase('turn', [[0, 0, 0], 0], [[0, 0, 0], Math.PI / 2]), phase('line', [[0, 0, 0], Math.PI / 2], [[0, 0, 10], Math.PI / 2])] };
  assert.equal((await testing.sweepWith(apart, probe(apart))).status, 'clear', 'turned first and raised after, it misses it');
  const inPlace = against(around([10, 0, 0], 0.1), { min: [6.9, 6.9, -0.1], max: [7.2, 7.2, 0.1] }, [phase('turn', [[0, 0, 0], 0], [[0, 0, 0], Math.PI / 2])]), caught = await testing.sweepWith(inPlace, probe(inPlace));
  assert.ok(caught.status === 'collision' && (caught.findings[0]?.at ?? 0) > 40 && (caught.findings[0]?.at ?? 0) < 50);
});

test('a part that turns while it travels is swept over its whole travel', async () => {
  // Beside the axis, 10 degrees over 40 mm: a thin plate across its way is not jumped.
  const long = against(around([0.5, 0, 0], 0.1), { min: [-50, -50, 19.95], max: [50, 50, 20.05] }, [phase('turn', [[0, 0, 0], 0], [[0, 0, 40], Math.PI / 18])]);
  // Carried 10 mm along x over a quarter turn, halfway it is further out than at either end.
  const wide = against(around([10, 0, 0], 0.1), around([10 * Math.SQRT1_2 + 5, 10 * Math.SQRT1_2, 0], 0.2), [phase('turn', [[0, 0, 0], 0], [[10, 0, 0], Math.PI / 2])]);
  for (const spec of [long, wide]) {
    const turn = must(spec.phases[0], 'the turn'), part = must(spec.box('part'), 'part'), swept = testing.sweptBoxOver(part, spec.hinge, turn);
    assert.equal((await testing.sweepWith(spec, probe(spec))).status, 'collision');
    for (const done of [0, 0.25, 0.5, 0.75, 1]) { const at = testing.poseBox(part, spec.hinge, phasePose(turn, done)); assert.ok([0, 1, 2].every(i => numAt(swept.min, i) <= numAt(at.min, i) + 1e-9 && numAt(swept.max, i) >= numAt(at.max, i) - 1e-9), `at ${done}`); }
  }
  // The kernel's own advance is told how far the turn travels. Without it the part is approached a step at a time.
  const close = against(around([10, 0, 0], 0.1), { min: [0, 10.5, 0], max: [1, 11, 30] }, [phase('turn', [[0, 0, 0], 0], [[0, 0, 10], Math.PI / 2])]), asked: unknown[] = [];
  const advance: NonNullable<Probe['advance']> = async (_from, _to, _pairs, _starts, _continues, turn) => { asked.push(turn); return { events: new Map([['part|still', { kind: 'apart', at: 1 }]]), calls: 1 }; };
  for (const own of [probe(close), { ...probe(close), advance }]) assert.equal((await testing.sweepWith(close, own)).status, 'clear');
  assert.deepEqual(asked, [{ axis: [0, 0, 1], origin: [0, 0, 0], angle: Math.PI / 2, travel: [0, 0, 10] }]);
});

test('a clip may flex only as far as it is declared to, at the seat and on its way down', async () => {
  // The common solid agrees with the depth the corners show: a 20 mm square slab that thick, of two 20 mm cubes.
  const deep = (depth: (pose: Phase['from']) => number): Probe => ({
    measure: async () => new Map([['part|still', 0]]),
    depth: async (poses: Map<string, Phase['from']>) => new Map([['part|still', depth(must(poses.get('part'), 'pose'))]]),
    common: async (poses: Map<string, Phase['from']>, _pairs, within = 0) => { const thick = depth(must(poses.get('part'), 'pose')); return new Map([['part|still', { volume: 400 * thick, small: 8000, area: 800 + 80 * thick, fits: thick <= within }]]); },
  });
  const flexing = (phases: Phase[], more: Partial<SweepSpec> = {}): SweepSpec => against(around([0, 0, 0], 10), around([0, 0, 0], 10), phases, { deflects: () => true, flexureMaxMm: () => 1, deflectionMaxMm: () => 1, ...more });
  const turn = [phase('turn', [[0, 0, 0], 0], [[0, 0, 0], Math.PI / 2], FLEX)], down = [phase('line', [[0, 0, 10], 30 * DEG], [[0, 0, 0], 30 * DEG], FLEX)], halfway = await testing.sweepWith(flexing(turn), deep(({ angle }) => Math.abs(angle - Math.PI / 4) < 0.1 ? 2 : 0.5));
  assert.ok(halfway.status === 'collision' && halfway.findings.some(f => f.at > 35 && f.at < 55), 'too deep only halfway through');
  for (const phases of [turn, down]) {
    assert.deepEqual([(await testing.sweepWith(flexing(phases), deep(() => 0.5))).status, (await testing.sweepWith(flexing(phases), deep(() => 2))).status], ['clear', 'collision']);
    for (const undeclared of [{ flexureMaxMm: () => undefined }, { deflects: () => false }]) { const answer = await testing.sweepWith(flexing(phases, undeclared), deep(() => 0.5)); assert.deepEqual([answer.status, answer.deflection], ['collision', []]); }
  }
  // Overlapping all the way down, it cannot borrow the fit it has once it is tilted in.
  const riding = await testing.sweepWith(flexing(checkPhases(opOf(fit(clip, rockOf(clip, '+x', 30, [0, 0.25, 0])), 'fit')), { hinge: { axis: [1, 0, 0], origin: [0, 0, 0] }, flexureMaxMm: () => 0.945, deflectionMaxMm: () => 0.945 }), deep(({ offset, angle }) => Math.hypot(...offset) > 1e-9 ? 1.4 : 0.9 * Math.abs(angle) / (30 * DEG)));
  assert.ok(riding.status === 'collision' && riding.findings.some(f => f.phase === 1) && !riding.seat.length);
});

test('a flexure with a bound, a spring and a flexure without one are read apart, and stored apart', () => {
  const model = fit(clip, rockOf(clip, '+x', 30, [0, 0.25, 0])), op: Operation = opOf(model, 'fit'), part = must(project.occ.get(clip), 'clip'), original = part.deflection, into = [must(project.occ.get(sheet), 'sheet').name];
  const catalog: Catalog = { key: 'rock', solids: new Map([...sample.occIds].map(id => [id, [{ hash: id, box: seatOf(id === sheet ? clip : id).box, world: seatOf(id).world }]])), missing: new Map() };
  const read = (deflection: unknown): [number | undefined, number | undefined, string | undefined] => { part.deflection = deflection as never; const spec = testing.specOf(project, catalog, op); return [spec.flexureMaxMm?.(clip, sheet), spec.deflectionMaxMm?.(clip, sheet), testing.keyOf(project, stateOf(model), catalog, op, op.movers)?.key]; };
  try {
    const flexure = read({ kind: 'flexure', into, maxMm: 0.945 }), spring = read({ kind: 'spring', into, maxMm: 0.945 });
    assert.deepEqual([flexure[0], spring[0], spring[1], read({ kind: 'flexure', into })[0]], [0.945, undefined, 0.945, undefined]);
    assert.notEqual(flexure[2], spring[2]);
  } finally { part.deflection = original; }
});
