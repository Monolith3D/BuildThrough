import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import type { Project, Occurrence, Sample, Seat } from '../../server/joins/project.ts';
import { type FaceGroup, type Library, type PartMesh } from '../../server/joins/faces.ts';
import { metricThread, threadMeeting } from '../../server/joins/threads.ts';
import { boxCenter } from '../../server/joins/vec.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import { testing } from '../../server/joins/geometry.ts';
import type { Catalog } from '../../server/joins/engine.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { checkPhases } from '../../server/joins/operations.ts';
import { must } from '../../server/checked.ts';
import type { TimelineSequence } from '../../server/sequence/stage-timeline.ts';

function fixture(changes: Record<string, unknown> = {}, shift = 0, coaxialOther = false, fact: Occurrence['fastener'] = null, futureMate = false, asUnit = false, frame = false) {
  const bodies: Record<string, Box> = {
    shaft: { min: [-4, -4, 0], max: [4, 4, 200] },
    nut: { min: [-12 + shift, -6, 100], max: [12 + shift, 6, 112] },
    other: { min: [coaxialOther ? -4 : 46, -4, 0], max: [coaxialOther ? 4 : 54, 4, 200] },
    ...(asUnit ? { clip: { min: [12, -6, 100], max: [20, 6, 112] } } : {}),
  };
  const occ = new Map<string, Occurrence>(Object.entries(bodies).map(([id, box]) => [id, {
    key: `occ|${id}`, occId: id, geomId: id, name: id, path: [id], scope: [], world: IDENTITY,
    box, local: box, center: boxCenter(box), fastener: id === 'nut' ? fact : null, deflection: null,
  }]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: id => occ.get(id) };
  const project = { dataset: 'threaded-fixture', projectId: 'threaded-fixture', root: '', occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(), space: { axes: [], dimensions: [] }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set() } as unknown as Project;
  const graph = emptyGraph(project.dataset), problems: Problem[] = [], turned = (part: string, across: number) => ({ axis: '+z', angle: 90, pivot: { part, at: [across, 0.5, 0.5] } });
  const lying = frame ? normalizeJoin({ id: 'lying', verb: 'given', parts: ['shaft'], chapter: 'Bench', workingFrame: turned('shaft', 1) }, problems) : null;
  const join = normalizeJoin({ id: 'fit', verb: 'join', base: { result: frame ? 'lying' : 'rest' }, inputs: [{ part: 'nut', threadedOnto: 'shaft', how: { kind: 'screw', dir: '+z', distance: 120 }, ...changes }]}, problems);
  const made = asUnit ? normalizeJoin({ id: 'made', chapter: 'Bench', base: { part: 'nut' }, inputs: [{ part: 'clip', how: { kind: 'place', dir: '+x', distance: 30 } }], ...(frame ? { workingFrame: turned('nut', 2 / 3) } : {}) }, problems) : null;
  if (join) graph.joins = [...(lying ? [lying] : []), ...(made ? [made] : []), join];
  if (futureMate) {
    const later = normalizeJoin({ id: 'later', base: { result: 'fit' }, inputs: [{ part: 'shaft', how: { kind: 'place', dir: '+z', distance: 220 } }] }, problems);
    if (later) graph.joins.push(later);
  }
  graph.presentation = { steps: { fit: { title: 'Thread the nut onto the shaft' }, ...(asUnit ? { made: { title: 'Clip the nut' } } : {}) } };
  const model = buildModel(project, graph), sm = model.samples[0];
  assert.ok(sm);
  const all = [...problems, ...model.problems, ...sm.problems]; return { project, graph, model, sm, problems: all.filter(p => !p.warning), warnings: all.filter(p => p.warning) };
}

test('an explicitly mated headless threaded part resolves, compiles with spin, and checks only its named thread', () => {
  const f = fixture();
  assert.deepEqual(f.problems, []);
  const op = f.sm.operations.get('fit')?.[0];
  assert.ok(op?.screw);
  const catalog: Catalog = { key: 'one', solids: new Map([...f.project.occ].map(([id, o]) => [id, [{ hash: id, world: o.world, box: o.box }]])), missing: new Map() };
  const spec = testing.specOf(f.project, catalog, op);
  assert.deepEqual([...spec.turnsInto], ['shaft']);
  const compiled = compileGraph(f.model, { beatMs: 500 });
  assert.deepEqual(compiled.errors, []);
  assert.match(JSON.stringify(compiled.doc), /"screwIn":true/);
});

test('an explicit thread does not permit lateral or off-axis screw entry', () => {
  const off = fixture({}, 3);
  assert.ok(off.warnings.some(p => p.code === 'THREAD_NOT_COAXIAL') && !off.problems.length);
  assert.ok(off.sm.operations.get('fit')?.some(op => op.movers.includes('nut')), 'a thread that does not hold is left out and the nut still arrives');
  assert.ok(fixture({ how: { kind: 'screw', dir: '+x', distance: 120 } }).warnings.some(p => p.code === 'FASTENER_OFF_AXIS'));
});

test('an explicit mating thread must be a single already installed part', () => {
  assert.ok(fixture({ threadedOnto: 'other' }).warnings.some(p => p.code === 'THREAD_NOT_COAXIAL'));
  assert.ok(fixture({ threadedOnto: 'nut' }).warnings.some(p => p.code === 'THREAD_NOT_INSTALLED'));
  assert.ok(fixture({}, 0, false, null, true).warnings.some(p => p.code === 'THREAD_NOT_INSTALLED'));
  assert.ok(fixture({ threadedOnto: { name: '*' } }, 0, true).warnings.some(p => p.code === 'THREAD_AMBIGUOUS'));
});

test('a headless screw input with a written direction plays along it, and without one has nothing to play', () => {
  const written = fixture({ threadedOnto: undefined });
  assert.ok(written.warnings.some(p => p.code === 'NOT_A_FASTENER') && !written.problems.length);
  assert.deepEqual(written.sm.nodes.get('fit')?.instances[0]?.arrivals.map(a => [a.dir, a.screw]), [[[0, 0, 1], true]], 'the nut screws in along the written direction');
  assert.ok(fixture({ threadedOnto: undefined, how: { kind: 'screw', distance: 120 } }).problems.some(p => p.code === 'NOT_A_FASTENER'));
  assert.ok(fixture({ how: { kind: 'screw', distance: 120 } }).problems.some(p => p.code === 'THREAD_DIRECTION_REQUIRED'));
});

test('thread declarations belong only to one loose screwed part, never a carried or supplied assembly', () => {
  for (const changes of [{ how: { kind: 'place', dir: '+z', distance: 120 } }, { part: { name: 'nut', supplied: ['other'] } }, { held: true }]) {
    assert.ok(fixture(changes).problems.some(p => p.code === 'BAD_SHAPE'));
  }
});


test('a mating-thread declaration cannot override a headed fastener or a known different bore axis', () => {
  assert.ok(fixture({}, 0, false, { axis: [0, 0, 1], head: [0, 0, 1] }).warnings.some(p => p.code === 'THREAD_HAS_HEAD'));
  assert.ok(fixture({}, 0, false, { axis: [1, 0, 0], head: null }).warnings.some(p => p.code === 'FASTENER_OFF_AXIS'));
});

const THREAD = { pitch: 0.8, length: 12 };
const ops = (f: ReturnType<typeof fixture>) => f.sm.operations.get('fit') ?? [];
const played = (f: ReturnType<typeof fixture>) => {
  const { doc, errors } = compileGraph(f.model, { beatMs: 500 });
  assert.deepEqual(errors, []);
  const seq = doc['seq'] as TimelineSequence;
  return Object.values(seq.stageTimelines ?? {}).flatMap(s => s.segments).filter(g => g.stepKey.startsWith('js_fit')).flatMap(g => g.tracks as unknown as Record<string, unknown>[]).filter(t => t['channel'] === 'translation');
};

test('a written pitch and length turn the input where its name and CAD say nothing', () => {
  const how = { kind: 'screw', dir: '+z', distance: 120 };
  const known = fixture({ how: { ...how, thread: THREAD } });
  assert.deepEqual(known.problems, []);
  assert.deepEqual(ops(known)[0]?.phases.at(-1)?.thread, { pitchMm: 0.8, travelMm: 12 });
  assert.deepEqual(played(known).map(t => t['behaviors']), [{ screwIn: true, thread: { pitchMm: 0.8, travelMm: 12 } }]);
  assert.deepEqual(played(fixture()).map(t => t['behaviors']), [{ screwIn: true }], 'an unknown thread stays out of the guide');
  assert.match(fixture({ how: { ...how, thread: { pitch: 0.8 } } }).problems.map(p => p.message).join(), /needs its length too/);
  assert.match(fixture({ threadedOnto: undefined, how: { kind: 'place', dir: '+z', distance: 120, thread: THREAD } }).problems.map(p => p.message).join(), /nothing this input brings in is screwed in/);
  assert.ok(fixture({ how: { ...how, thread: { pitch: -1 } } }).problems.length);
});

const unit = (changes: Record<string, unknown> = {}, how: Record<string, unknown> = {}, frame = false) => fixture({ part: undefined, result: 'made', threadedOnto: 'shaft', how: { kind: 'screw', dir: '+z', distance: 120, thread: THREAD, ...how }, ...changes }, 0, false, { axis: [0, 0, 1], head: null }, false, true, frame);

test('a finished unit turns as one piece on the thread it names, about that thread', () => {
  const f = unit(), op = ops(f)[0];
  assert.deepEqual(f.problems, []);
  assert.deepEqual([op?.kind, op?.screw, op?.threadDriver, op?.threadedOnto, op?.movers.length], ['unit', true, 'nut', 'shaft', 2]);
  const tracks = played(f);
  assert.deepEqual(tracks.map(t => t['behaviors']), Array(2).fill({ screwIn: true, thread: { pitchMm: 0.8, travelMm: 12 } }));
  assert.deepEqual(tracks.map(t => (t['pivot'] as number[]).slice(0, 2)), [[0, 0], [0, 0]], 'the clip on the nut goes round with it');
});

test('a unit on an assembly that lies turned names its thread where the CAD has it', () => {
  const f = unit({}, {}, true), tracks = played(f);
  assert.deepEqual(f.problems, []);
  assert.deepEqual(tracks.map(t => (t['pivot'] as number[]).slice(0, 2)), [[0, 0], [0, 0]]);
});

test('a unit that comes along a path keeps the path and turns on its last leg', () => {
  const f = unit({}, { kind: 'path', dir: undefined, distance: undefined, via: [[0, 40, 60], [0, 0, 60]] });
  assert.deepEqual(f.problems, []);
  assert.deepEqual(ops(f)[0]?.phases.map(ph => [ph.from.offset, ph.to.offset, ph.thread]), [[[0, 40, 60], [0, 0, 60], undefined], [[0, 0, 60], [0, 0, 0], { pitchMm: 0.8, travelMm: 12 }]]);
});

test('only the threads that meet are excused, along the whole turn', () => {
  const f = unit(), op = ops(f)[0];
  assert.ok(op);
  const catalog: Catalog = { key: 'one', solids: new Map([...f.project.occ].map(([id, o]) => [id, [{ hash: id, world: o.world, box: o.box }]])), missing: new Map() };
  const spec = testing.specOf(f.project, catalog, op);
  assert.deepEqual([[...spec.turnsInto], spec.threadDriver], [['shaft'], 'nut']);
  assert.deepEqual(spec.hinge?.axis, [0, 0, 1]);
  assert.deepEqual(spec.phases.map(ph => [ph.kind, ph.permits.thread, Math.round(ph.to.offset[2] - ph.from.offset[2]), Math.round((ph.to.angle - ph.from.angle) / (2 * Math.PI))]), [['turn', true, 12, 15], ['line', false, 108, 0]], 'right-hand, out of the thread and then clear of it');
});

test('a screw that is turned level before it goes in stays on its own axis', () => {
  const f = fixture({ threadedOnto: undefined, how: { kind: 'screw', dir: '+z', distance: 120, thread: THREAD, align: { axis: '+x', angle: 90, pivot: { part: 'nut', at: [0.5, 0.5, 0.5] } } } }, 0, false, { axis: [0, 0, 1], head: [0, 0, 1] }), op = must(ops(f)[0], 'the move');
  assert.deepEqual(f.problems, []);
  assert.deepEqual([op.hinge?.axis.map(Math.round), op.phases.at(-1)?.thread], [[1, 0, 0], { pitchMm: 0.8, travelMm: 12 }]);
  assert.ok(checkPhases(op).every(ph => Math.abs(ph.to.angle - ph.from.angle) < Math.PI), 'the check never spins it about the axis it was tilted on');
  assert.ok(played(f).every(t => t['pivot'] === undefined), 'nor does the guide');
});

for (const [kind, via, progress] of [['of several legs', [[0, 40, 60], [0, 0, 60]], { progress: 'screw' }], ['of one leg', [[0, 0, 60]], {}]] as const) test(`a unit ${kind} in a concurrent group is checked on the single turn it plays`, () => {
  const f = unit({}, { kind: 'path', dir: undefined, distance: undefined, via }), fit = must(f.graph.joins.find(j => j.id === 'fit'), 'the join');
  const other = must(normalizeJoin({ id: 'fit', base: { result: 'rest' }, inputs: [{ part: 'other', how: { kind: 'place', dir: '+x', distance: 90 } }] }, []), 'the other join').inputs ?? [];
  fit.inputs = [...fit.inputs ?? [], ...other];
  must(f.graph.presentation?.steps?.['fit'], 'its step').teaching = { batches: [[0], [1]], concurrent: [[0, 1]] };
  const model = buildModel(f.project, f.graph), op = must(model.samples[0]?.operations.get('fit')?.find(o => o.threadDriver), 'the unit'), once = { pitchMm: 5, travelMm: 5 };
  assert.deepEqual(op.phases.at(-1)?.thread, once);
  assert.deepEqual(checkPhases(op).filter(ph => ph.kind === 'turn').map(ph => [Math.round(ph.to.offset[2] - ph.from.offset[2]), Math.round((ph.to.angle - ph.from.angle) / (2 * Math.PI))]), [[5, 1]]);
  assert.deepEqual(played({ ...f, model }).filter(t => t['pivot']).map(t => t['behaviors']), Array(2).fill({ ...progress, screwIn: true, thread: once }));
});

test('a unit that starts inside its thread is still looked at where it starts', () => {
  const f = unit({}, { distance: 5 }), op = must(ops(f)[0], 'the move'), sm = must(f.model.samples[0], 'the build');
  const catalog: Catalog = { key: 'one', solids: new Map([...f.project.occ].map(([id, o]) => [id, [{ hash: id, world: o.world, box: o.box }]])), missing: new Map() };
  const phases = checkPhases(op);
  assert.deepEqual(phases.map(ph => ph.kind), ['turn']);
  assert.deepEqual(testing.startSpecOf(sm, { op, movers: op.movers, phases }, testing.specOf(f.project, catalog, op))?.pose.offset, [0, 0, 5]);
});

test('a unit is refused where the thread it names is not there or it would do something else too', () => {
  for (const [changes, how, code] of [
    [{ threadedOnto: undefined }, {}, 'BAD_SHAPE'], [{}, { kind: 'place' }, 'BAD_SHAPE'], [{ short: 5 }, {}, 'BAD_SHAPE'],
    [{ threadedOnto: 'other' }, {}, 'THREAD_NOT_COAXIAL'], [{ threadedOnto: 'clip' }, {}, 'THREAD_NOT_INSTALLED'],
  ] as const) assert.ok(unit(changes, how).problems.concat(unit(changes, how).warnings).some(p => p.code === code), code);
});

type Body = { name: string; at?: number; wall: [radius: number, low: number, high: number]; bore?: [radius: number, low: number, high: number]; head?: Vec3 };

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
  const seats = new Map(Object.entries(bodies).map(([id, { at = 0, wall: [r, low, high], head }]): [string, Seat] => [id, {
    world: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, at], [0, 0, 0, 1]], box: { min: [-r, -r, low + at], max: [r, r, high + at] }, local: { min: [-r, -r, low], max: [r, r, high] },
    center: [0, 0, (low + high) / 2 + at], fastener: { axis: [0, 0, 1], head: head ?? null },
  } as unknown as Seat]));
  const project = { occ: new Map(Object.entries(bodies).map(([id, b]) => [id, { occId: id, geomId: id, name: b.name }])), connectionsOf: new Map(), connections: [] } as unknown as Project;
  const met = threadMeeting(library, project, id => seats.get(id), mover, Object.keys(bodies), out, declared);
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

test('a hole as wide as the screw is a thread only in a nut or a part named as the mate', () => {
  assert.equal(meeting({ screw, block: block(2.5) }, 'screw', [0, 0, 1]), null);
  assert.deepEqual(meeting({ screw, block: block(2.5, 'M5 T-Nut') }, 'screw', [0, 0, 1]), { mate: 'block', pitchMm: 0.8, travelMm: 12 });
  assert.deepEqual(meeting({ screw, block: block(2.5) }, 'screw', [0, 0, 1], true), { mate: 'block', pitchMm: 0.8, travelMm: 12 });
  assert.equal(meeting({ screw, block: block(2.75) }, 'screw', [0, 0, 1], true), null, 'a clearance hole is none either way');
});

test('a nut turns from the end of the rod to its seat', () => {
  const nut: Body = { name: 'M5 Thin Hex Nut', wall: [4, -2.7, 0], bore: [2.5, -2.7, 0], at: -10 };
  assert.deepEqual(meeting({ rod: { name: 'M5x50 Threaded Rod', wall: [2.5, -50, 0] }, nut }, 'nut', [0, 0, 1]), { mate: 'rod', pitchMm: 0.8, travelMm: 12.7 });
});

test('parts without a metric name or without a common thread keep the default turn', () => {
  assert.equal(meeting({ screw: { ...screw, name: 'Screw' }, block: block(2.1) }, 'screw', [0, 0, 1]), null);
  assert.equal(meeting({ screw, block: { ...block(2.1), at: -40 } }, 'screw', [0, 0, 1]), null);
  assert.equal(meeting({ screw, block: { ...block(2.1), at: -11.97 } }, 'screw', [0, 0, 1]), null, 'a graze that rounds to nothing is no thread');
  assert.equal(meeting({ screw: { ...screw, head: [0, 0, -1] }, block: block(2.1) }, 'screw', [0, 0, 1]), null, 'a screw does not go in head first');
});
