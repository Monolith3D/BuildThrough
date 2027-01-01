// A part with no head that its author says is threaded onto another part: it turns onto that part and no other.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Quaternion, Vector3 } from 'three';
import type { PartState } from '../../core/guide.ts';
import { must } from '../../server/checked.ts';
import type { Catalog } from '../../server/joins/engine.ts';
import type { FaceGroup, Library, PartMesh } from '../../server/joins/faces.ts';
import { testing } from '../../server/joins/geometry.ts';
import { emptyGraph, normalizeJoin, type Problem } from '../../server/joins/model.ts';
import { checkPhases, type Phase } from '../../server/joins/operations.ts';
import type { Occurrence, Project, Seat } from '../../server/joins/project.ts';
import { buildModel, type GraphModel } from '../../server/joins/resolve.ts';
import { metricThread, threadMeeting } from '../../server/joins/threads.ts';
import type { Vec3 } from '../../server/joins/vec.ts';
import { box, connect, design, graphOf, type Json, pageOf, place, played, sampleOf } from './joins_boxes.support.ts'

const screwIn = { kind: 'screw', dir: '+z', distance: 120 };
/** A nut threaded onto a shaft, with a second shaft beside it, and what is refused or warned about it. */
function threaded(changes: Json = {}, { shift = 0, second = 50, fact = null, first = [], onto = 'rest', later = [], more = [] }: { shift?: number; second?: number; fact?: Occurrence['fastener']; first?: Json[]; onto?: string; later?: Json[]; more?: Parameters<typeof design>[0] } = {}) {
  const project = design([box('shaft', 'shaft', 0, 100, [8, 8, 200]), box('nut', 'nut', shift, 106, [24, 12, 12]), box('other', 'other', second, 100, [8, 8, 200]), ...more]), graph = emptyGraph('boxes'), shape: Problem[] = [];
  must(project.occ.get('nut'), 'nut').fastener = fact;
  graph.joins = [...first, { id: 'fit', verb: 'join', base: { result: onto }, inputs: [{ part: 'nut', threadedOnto: 'shaft', how: screwIn, ...changes }] }, ...later].flatMap(join => normalizeJoin(join, shape) ?? []);
  const model = buildModel(project, graph), found = [...shape, ...model.problems, ...sampleOf(model).problems], of = (warning: boolean): string[] => found.filter(p => !!p.warning === warning).map(p => p.code);
  return { project, model, refused: of(false), warned: of(true), said: found.map(p => p.message).join(), ops: sampleOf(model).operations.get('fit') ?? [] };
}
/** The nut with a clip on it, as one unit that turns onto the shaft. In a `frame` both stand turned a quarter on the bench. */
function unit(changes: Json = {}, how: Json = {}, frame = false): ReturnType<typeof threaded> {
  const quarter = (part: string, across: number): Json => ({ workingFrame: { axis: '+z', angle: 90, pivot: { part, at: [across, 0.5, 0.5] } } });
  const made = { id: 'made', chapter: 'Bench', base: { part: 'nut' }, inputs: [{ part: 'clip', how: place('+x', 30) }], ...(frame ? quarter('nut', 2 / 3) : {}) }, lying = { id: 'lying', verb: 'given', parts: ['shaft'], chapter: 'Bench', ...quarter('shaft', 1) };
  return threaded({ part: undefined, result: 'made', how: { ...screwIn, thread: THREAD, ...how }, ...changes }, { fact: { axis: [0, 0, 1], head: null }, more: [box('clip', 'clip', 16, 106, [8, 12, 12])], first: frame ? [lying, made] : [made], ...(frame ? { onto: 'lying' } : {}) });
}
const THREAD = { pitch: 0.8, length: 12 }, TURNS = { screw: true, thread: { pitchMm: 0.8, travelMm: 12 } };
const movesIn = (model: GraphModel) => pageOf(played(model), 'js_fit').moves;
const turnsOf = (phases: readonly Phase[]) => phases.map(ph => [Math.round(ph.to.offset[2] - ph.from.offset[2]), Math.round((ph.to.angle - ph.from.angle) / (2 * Math.PI))]);

test('a nut threaded onto a shaft turns on along it, and only that thread is excused', () => {
  const { project, model, refused } = threaded(), op = must(sampleOf(model).operations.get('fit')?.[0], 'the nut');
  const catalog: Catalog = { key: 'one', solids: new Map([...project.occ].map(([id, o]) => [id, [{ hash: id, world: o.world, box: o.box }]])), missing: new Map() };
  assert.deepEqual([refused, op.screw, [...testing.specOf(project, catalog, op).turnsInto]], [[], true, ['shaft']]);
  assert.ok(played(model).find('js_fit')?.movesOf('occ|nut').some(move => move.how.screw));
});

test('a thread that cannot hold is warned about and left out, and the nut still arrives', () => {
  const off = threaded({}, { shift: 3 });
  assert.deepEqual([off.refused, off.warned.includes('THREAD_NOT_COAXIAL'), sampleOf(off.model).operations.get('fit')?.some(op => op.movers.includes('nut'))], [[], true, true]);
  const taken = { later: [{ id: 'later', base: { result: 'fit' }, inputs: [{ part: 'shaft', how: place('+z', 220) }] }] };
  for (const [code, own] of [['THREAD_NOT_COAXIAL', threaded({ threadedOnto: 'other' })], ['THREAD_NOT_INSTALLED', threaded({ threadedOnto: 'nut' })], ['THREAD_NOT_INSTALLED', threaded({}, taken)], ['THREAD_AMBIGUOUS', threaded({ threadedOnto: { name: '*' } }, { second: 0 })],
    ['FASTENER_OFF_AXIS', threaded({ how: { ...screwIn, dir: '+x' } })], ['FASTENER_OFF_AXIS', threaded({}, { fact: { axis: [1, 0, 0], head: null } })], ['THREAD_HAS_HEAD', threaded({}, { fact: { axis: [0, 0, 1], head: [0, 0, 1] } })]] as const) assert.ok(own.warned.includes(code), `${code} in ${own.warned.join()}`);
});

test('a part with no head goes on along a written direction, and has nothing to play without one', () => {
  const written = threaded({ threadedOnto: undefined }), without = { kind: 'screw', distance: 120 };
  assert.deepEqual([written.refused, written.warned.includes('NOT_A_FASTENER'), sampleOf(written.model).nodes.get('fit')?.instances[0]?.arrivals.map(a => [a.dir, a.screw])], [[], true, [[[0, 0, 1], true]]]);
  assert.ok(threaded({ threadedOnto: undefined, how: without }).refused.includes('NOT_A_FASTENER'));
  assert.ok(threaded({ how: without }).refused.includes('THREAD_DIRECTION_REQUIRED'));
});

test('a thread belongs to one loose part that is screwed in', () => {
  for (const changes of [{ how: place('+z', 120) }, { part: { name: 'nut', supplied: ['other'] } }, { held: true }]) assert.ok(threaded(changes).refused.includes('BAD_SHAPE'), JSON.stringify(changes));
});

test('a written pitch and length turn the input where its name and CAD say nothing', () => {
  const known = threaded({ how: { ...screwIn, thread: THREAD } });
  assert.deepEqual([known.refused, known.ops[0]?.phases.at(-1)?.thread, movesIn(known.model).map(move => move.how)], [[], TURNS.thread, [TURNS]]);
  assert.deepEqual(movesIn(threaded().model).map(move => move.how), [{ screw: true }], 'an unknown thread stays out of the guide');
  assert.match(threaded({ how: { ...screwIn, thread: { pitch: 0.8 } } }).said, /needs its length too/);
  assert.match(threaded({ threadedOnto: undefined, how: { ...place('+z', 120), thread: THREAD } }).said, /nothing this input brings in is screwed in/);
  assert.ok(threaded({ how: { ...screwIn, thread: { pitch: -1 } } }).refused.length);
});

test('a finished unit turns as one piece on the thread it names, about that thread, also when it stands turned', () => {
  for (const frame of [false, true]) {
    const { model, refused, ops: [op] } = unit({}, {}, frame), moves = movesIn(model);
    assert.deepEqual([refused, op?.kind, op?.screw, op?.threadDriver, op?.threadedOnto, op?.movers.length], [[], 'unit', true, 'nut', 'shaft', 2]);
    assert.deepEqual(moves.map(move => [move.parts, move.how, move.about?.slice(0, 2)]), [[['occ|clip', 'occ|nut'], TURNS, [0, 0]]], 'the clip on the nut goes round with it');
  }
});

test('a unit built turned about one point goes on where the thread stands, turned about another', () => {
  const lies = (part: string, across: number): Json => ({ workingFrame: { axis: '+x', angle: 90, pivot: { part, at: [across, 0.5, 0.5] } } }), project = design([box('shaft', 'shaft', 0, 100, [8, 8, 200]), box('nut', 'nut', 0, 106, [24, 12, 12]), box('clip', 'clip', 16, 106, [8, 12, 12]), box('cap', 'cap', 0, 120, [8, 8, 8])]);
  must(project.occ.get('nut'), 'nut').fastener = { axis: [0, 0, 1], head: null };
  const guide = played(buildModel(project, graphOf([
    { id: 'lying', verb: 'given', parts: ['shaft'], chapter: 'Bench', ...lies('shaft', 1) }, { id: 'made', chapter: 'Bench', base: { part: 'nut' }, inputs: [{ part: 'clip', how: place('+x', 30) }], ...lies('nut', 2 / 3) },
    { id: 'fit', chapter: 'Bench', base: { result: 'lying' }, inputs: [{ result: 'made', threadedOnto: 'shaft', how: { ...screwIn, thread: THREAD } }] }, { id: 'after', chapter: 'Bench', base: { result: 'fit' }, inputs: [{ part: 'cap', how: place('+z', 40) }] },
  ])));
  const spot = ({ at, turn, about }: PartState): Vec3 => { const q = new Quaternion(...turn ?? [0, 0, 0, 1]), v = new Vector3(10, 20, 30).sub(new Vector3(...about)).applyQuaternion(q).add(new Vector3(...about)).add(new Vector3(...at)); return v.toArray().map(Math.round) as Vec3; };
  const fit = pageOf(guide, 'js_fit'), after = pageOf(guide, 'js_after'), shaft = spot(fit.end('occ|shaft'));
  for (const part of ['occ|nut', 'occ|clip']) assert.deepEqual([spot(fit.end(part)), spot(after.start(part))], [shaft, shaft], `${part} stands with the shaft, and stays there`);
});

test('a unit that comes along a path keeps the path and turns on its last leg', () => {
  const { refused, ops: [op] } = unit({}, { kind: 'path', dir: undefined, distance: undefined, via: [[0, 40, 60], [0, 0, 60]] });
  assert.deepEqual([refused, op?.phases.map(ph => [ph.from.offset, ph.to.offset, ph.thread])], [[], [[[0, 40, 60], [0, 0, 60], undefined], [[0, 0, 60], [0, 0, 0], TURNS.thread]]]);
});

test('a unit that goes in beside another part keeps its thread, and is checked on it', () => {
  const last = { screw: true, thread: TURNS.thread };
  for (const [via, shown] of [[[[0, 40, 60], [0, 0, 60]], [[0, { ease: 'smooth' }], [500, { ...last, ease: 'screw' }]]], [[[0, 0, 60]], [[0, last]]]] as const) {
    const { project, model } = unit({}, { kind: 'path', dir: undefined, distance: undefined, via }), graph = structuredClone(model.graph), fit = must(graph.joins.find(join => join.id === 'fit'), 'fit');
    fit.inputs = [...fit.inputs ?? [], ...normalizeJoin({ id: 'more', base: { result: 'rest' }, inputs: [{ part: 'other', how: place('+x', 50) }] }, [])?.inputs ?? []];
    graph.presentation = { steps: { fit: { teaching: { batches: [[0], [1]], concurrent: [[0, 1]] } } } };
    const timed = buildModel(project, graph), op = must(sampleOf(timed).operations.get('fit')?.find(o => o.threadDriver), 'the unit');
    assert.deepEqual(movesIn(timed).filter(move => move.parts.includes('occ|nut')).map(move => [move.start, move.how]), shown);
    assert.deepEqual([op.phases.at(-1)?.thread, turnsOf(checkPhases(op).filter(ph => ph.kind === 'turn'))], [TURNS.thread, [[12, 15]]]);
  }
});

test('a unit that starts inside its thread is still looked at where it starts', () => {
  const { project, model, ops } = unit({}, { distance: 5 }), op = must(ops[0], 'the unit'), phases = checkPhases(op);
  const catalog: Catalog = { key: 'one', solids: new Map([...project.occ].map(([id, o]) => [id, [{ hash: id, world: o.world, box: o.box }]])), missing: new Map() };
  assert.deepEqual([phases.map(ph => ph.kind), testing.startSpecOf(sampleOf(model), { op, movers: op.movers, phases }, testing.specOf(project, catalog, op))?.pose.offset], [['turn'], [0, 0, 5]]);
});

test('a screw that is turned level before it goes in stays on its own axis', () => {
  const { model, refused, ops } = threaded({ threadedOnto: undefined, how: { ...screwIn, thread: THREAD, align: { axis: '+x', angle: 90, pivot: { part: 'nut', at: [0.5, 0.5, 0.5] } } } }, { fact: { axis: [0, 0, 1], head: [0, 0, 1] } }), op = must(ops[0], 'the screw');
  assert.deepEqual([refused, op.hinge?.axis.map(Math.round), op.phases.at(-1)?.thread], [[], [1, 0, 0], TURNS.thread]);
  assert.ok(checkPhases(op).every(ph => Math.abs(ph.to.angle - ph.from.angle) < Math.PI), 'the check never spins it about the axis it was tilted on');
  assert.deepEqual(played(model).pages.flatMap(({ moves }) => moves.map(move => [move.how, !!move.about])), [[{}, true], [TURNS, false]], 'nor does the guide');
});

test('only the threads that meet are excused, along the whole turn', () => {
  const { project, ops } = unit(), op = must(ops[0], 'the unit');
  const catalog: Catalog = { key: 'one', solids: new Map([...project.occ].map(([id, o]) => [id, [{ hash: id, world: o.world, box: o.box }]])), missing: new Map() }, spec = testing.specOf(project, catalog, op);
  assert.deepEqual([[...spec.turnsInto], spec.threadDriver, spec.hinge?.axis], [['shaft'], 'nut', [0, 0, 1]]);
  assert.deepEqual(spec.phases.map(ph => [ph.kind, ph.permits.thread, Math.round(ph.to.offset[2] - ph.from.offset[2]), Math.round((ph.to.angle - ph.from.angle) / (2 * Math.PI))]), [['turn', true, 12, 15], ['line', false, 108, 0]], 'right-hand, out of the thread and then clear of it');
});

test('a unit is refused where the thread it names is not there or it would do something else too', () => {
  for (const [changes, how, code] of [
    [{ threadedOnto: undefined }, {}, 'BAD_SHAPE'], [{}, { kind: 'place' }, 'BAD_SHAPE'], [{ short: 5 }, {}, 'BAD_SHAPE'],
    [{ threadedOnto: 'other' }, {}, 'THREAD_NOT_COAXIAL'], [{ threadedOnto: 'clip' }, {}, 'THREAD_NOT_INSTALLED'],
  ] as const) { const { refused, warned } = unit(changes, how); assert.ok([...refused, ...warned].includes(code), code); }
});

type Body = {
  name: string
  at?: number
  wall: [radius: number, low: number, high: number]
  bore?: [radius: number, low: number, high: number]
  head?: Vec3
  headless?: boolean
  role?: 'threaded-into' | 'clamped'
}

function tube({ wall, bore }: Body, N = 48): { mesh: PartMesh; groups: [string, FaceGroup][] } {
  const vertices: number[] = [], faces: number[] = [], groups: [string, FaceGroup][] = [];
  const side = (id: string, [r, low, high]: Body['wall'], inward: boolean): void => {
    const p = (k: number, z: number): Vec3 => [r * Math.cos(2 * Math.PI * k / N), r * Math.sin(2 * Math.PI * k / N), z], first = faces.length / 3;
    for (let k = 0; k < N; k++) for (const [a, b, c] of [[p(k, low), p(k + 1, low), p(k + 1, high)], [p(k, low), p(k + 1, high), p(k, high)]] as [Vec3, Vec3, Vec3][]) {
      const n = vertices.length / 3;
      vertices.push(...a, ...(inward ? c : b), ...(inward ? b : c));
      faces.push(n, n + 1, n + 2);
    }
    groups.push([id, { geometry: 'g', mesh: 0, ranges: [[first, faces.length / 3 - first]] }]);
  };
  side('outer', wall, false);
  if (bore) side('bore', bore, true);
  return { mesh: { mesh: 0, vertices: new Float64Array(vertices), faces: new Int32Array(faces) }, groups };
}

function meeting(bodies: Record<string, Body>, mover: string, out: Vec3, declared = false) {
  const made = new Map(Object.entries(bodies).map(([id, body]) => [id, tube(body)]));
  const library: Library = { groups: new Map([...made].map(([id, m]) => [id, m.groups])), meshes: id => { const m = made.get(id); return m ? [m.mesh] : []; }, holes: new Map(), revolved: new Map(), groupCount: 0 };
  const seats = new Map(Object.entries(bodies).map(([id, { at = 0, wall: [r, low, high], head, headless }]): [string, Seat] => [id, {
    world: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, at], [0, 0, 0, 1]], box: { min: [-r, -r, low + at], max: [r, r, high + at] }, local: { min: [-r, -r, low], max: [r, r, high] },
    center: [0, 0, (low + high) / 2 + at], fastener: head || headless ? { axis: [0, 0, 1], head: head ?? null } : null,
  } as unknown as Seat]));
  const project = { occ: new Map(Object.entries(bodies).map(([id, b]) => [id, { occId: id, geomId: id, name: b.name }])), connectionsOf: new Map(), connections: [] } as unknown as Project;
  const roles = Object.fromEntries(Object.entries(bodies).flatMap(([id, b]) => b.role ? [[id, b.role]] : []))
  if (Object.keys(roles).length) connect(project, { kind: 'fastens', roles: { ...roles, [mover]: 'fastener' } })
  const met = threadMeeting(library, project, id => seats.get(id), mover, Object.keys(bodies), out, declared)
  return met && { mate: met.mate, ...met.thread };
}

const screw: Body = { name: 'M5x20 Low Profile Screw', wall: [2.5, -20, 0] };
const block = (radius: number, name = 'Bracket'): Body => ({ name, wall: [8, -25, -8], bore: [radius, -25, -8] });

test('the metric size in a part name says the coarse pitch', () => {
  for (const [name, diameter, pitchMm] of [['M2x6 BHCS', 2, 0.4], ['Washer Head M2.5x8', 2.5, 0.45], ['M3x40 SHCS', 3, 0.5], ['M4 Set Screw', 4, 0.7], ['M5 Hex Nut', 5, 0.8], ['ISO 4762 M6x30', 6, 1], ['M4x2.5 set screw', 4, 0.7], ['M7 M3x8 SHCS', 3, 0.5], ['M8X1.0 Fine Nut', 8, 1]] as const) assert.deepEqual(metricThread(name), { diameter, pitchMm });
  for (const name of ['M2x10 Self-Tapping Screw', 'Bracket 9 mm', 'PULLEYM5', 'Shaft', 'M7x20', 'M3D Bracket', 'M3X Bracket']) assert.equal(metricThread(name), null);
});

test('a screw turns from where its tip reaches the thread until it is seated', () => {
  assert.deepEqual(meeting({ screw, block: block(2.1) }, 'screw', [0, 0, 1]), { mate: 'block', pitchMm: 0.8, travelMm: 12 });
  assert.deepEqual(meeting({ screw, plate: { name: 'Plate', wall: [8, -8, 0], bore: [2.75, -8, 0] }, block: block(2.1) }, 'screw', [0, 0, 1]), { mate: 'block', pitchMm: 0.8, travelMm: 12 }, 'a clearance hole on the way is no thread');
});

test('a bore as wide as the screw needs a declared or connected receiver', () => {
  assert.equal(meeting({ screw, block: block(2.5) }, 'screw', [0, 0, 1]), null);
  assert.equal(meeting({ screw, block: block(2.5, 'Nut support') }, 'screw', [0, 0, 1]), null)
  for (const name of ['M5 T-Nut', 'Part 42']) {
    assert.deepEqual(meeting({ screw, block: { ...block(2.5, name), role: 'threaded-into' } }, 'screw', [0, 0, 1]), { mate: 'block', pitchMm: 0.8, travelMm: 12 })
  }
  assert.deepEqual(meeting({ screw, block: block(2.5) }, 'screw', [0, 0, 1], true), { mate: 'block', pitchMm: 0.8, travelMm: 12 });
  assert.equal(meeting({ screw, block: block(2.75) }, 'screw', [0, 0, 1], true), null, 'a clearance hole is none either way');
});

test('a headless clamped spacer adds no thread travel through a tapped block or a clearance plate', () => {
  const spacer: Body = { name: 'Spacer', headless: true, role: 'clamped', wall: [4, -8, 0], bore: [2.5, -8, 0] }
  const driver: Body = { ...screw, head: [0, 0, 1] }
  assert.deepEqual(meeting({ screw: driver, spacer, block: { ...block(2.1), role: 'threaded-into' } }, 'screw', [0, 0, 1]),
    { mate: 'block', pitchMm: 0.8, travelMm: 12 })
  assert.equal(meeting({ screw: driver, spacer, plate: block(2.75) }, 'screw', [0, 0, 1]), null)
})

test('a nut turns from the end of the rod to its seat', () => {
  const nut: Body = { name: 'M5 Thin Hex Nut', headless: true, wall: [4, -2.7, 0], bore: [2.5, -2.7, 0], at: -10 }
  assert.deepEqual(meeting({ rod: { name: 'M5x50 Threaded Rod', wall: [2.5, -50, 0] }, nut }, 'nut', [0, 0, 1]), { mate: 'rod', pitchMm: 0.8, travelMm: 12.7 });
});

test('parts without a metric name or without a common thread keep the default turn', () => {
  assert.equal(meeting({ screw: { ...screw, name: 'Screw' }, block: block(2.1) }, 'screw', [0, 0, 1]), null);
  assert.equal(meeting({ screw, block: { ...block(2.1), at: -40 } }, 'screw', [0, 0, 1]), null);
  assert.equal(meeting({ screw, block: { ...block(2.1), at: -11.97 } }, 'screw', [0, 0, 1]), null, 'a graze that rounds to nothing is no thread');
  assert.equal(meeting({ screw: { ...screw, head: [0, 0, -1] }, block: block(2.1) }, 'screw', [0, 0, 1]), null, 'a screw does not go in head first');
});
