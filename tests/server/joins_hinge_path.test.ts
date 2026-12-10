// A whole unit hung open on its hinge along a path (how.open with via): it swings open at its first waypoint, is
// carried held open through every later one, then lowered held open and swung closed at the seat. Before, only the
// first waypoint played and the rest were dropped without a finding.
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import { loadProject } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { checkPhases, operationSignature } from '../../server/joins/operations.ts';
import type { Operation } from '../../server/joins/operations.ts';
import { testing } from '../../server/joins/geometry.ts';
import { boxDistance, shiftBox, sub } from '../../server/joins/vec.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';

type Json = Record<string, unknown>;
function required<T>(value: T | undefined | null): T {
  assert.ok(value !== undefined && value !== null);
  return value;
}
const project = await loadProject('enclosure');
const sample = required([...project.checkSamples.values()][0]);
const open = { axis: '+z', through: { name: '24mm_pivot_pin' }, angle: 90 };
const NONE = { seat: false, deflection: false, thread: false };
const LOWER = { seat: true, deflection: true, thread: false };
const CLOSE = { seat: true, deflection: false, thread: false };
const r = (v: Vec3): Vec3 => v.map(x => Math.round(x * 1e6) / 1e6 + 0) as Vec3;

function hang(how: Json) {
  const problems: Problem[] = [], graph = emptyGraph('enclosure');
  graph.joins = [
    { id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] },
    { id: 'door', verb: 'given', parts: [{ name: '*', in: '*_Left_Flap' }] },
    { id: 'hang', base: { result: 'frame' }, inputs: [{ result: 'door', how }] },
  ].map(j => required(normalizeJoin(j, problems)));
  graph.presentation = { steps: { hang: { title: 'Hang the door' } } };
  assert.deepEqual(problems, []);
  const model = buildModel(project, graph, [sample]), sm = required(model.samples[0]);
  return { model, sm, problems: [...model.problems, ...sm.problems], op: sm.operations.get('hang')?.[0] };
}
const shape = (op: Operation) => op.phases.map(ph => [ph.kind, ph.label, r(sub(ph.from.offset, op.frame)), Math.round(ph.from.angle * 180 / Math.PI), r(sub(ph.to.offset, op.frame)), Math.round(ph.to.angle * 180 / Math.PI), ph.permits]);

test('an open unit plays every waypoint of its path, carried held open between them', () => {
  const { op, problems } = hang({ kind: 'path', via: [[0, -80, 30], [0, 0, 30]], open });
  assert.deepEqual(problems.filter(p => !p.warning), []);
  assert.deepEqual(shape(required(op)), [
    ['turn', 'swung open at the start', [0, -80, 30], 0, [0, -80, 30], 90, NONE],
    ['line', 'carried held open', [0, -80, 30], 90, [0, 0, 30], 90, NONE],
    ['line', 'lowered, held open', [0, 0, 30], 90, [0, 0, 0], 90, LOWER],
    ['turn', 'swung closed at the seat', [0, 0, 0], 90, [0, 0, 0], 0, CLOSE],
  ]);
  const twice = hang({ kind: 'path', via: [[0, -80, 30], [0, -80, 30], [0, 0, 30]], open });
  assert.deepEqual(shape(required(twice.op)), shape(required(op)));
  const atSeat = hang({ kind: 'path', via: [[0, -80, 30], [0, 0, 0]], open });
  assert.equal(atSeat.op, undefined);
  assert.ok(atSeat.problems.some(p => p.code === 'ZERO_MOVE' && /the seat is the implicit last point/.test(p.message)));
});

test('a one-leg open unit and one without a distance play as before', () => {
  const placed = required(hang({ kind: 'place', dir: '+z', distance: 30, open }).op), oneLeg = required(hang({ kind: 'path', via: [[0, 0, 30]], open }).op);
  assert.deepEqual(shape(placed), [
    ['turn', 'swung open at the start', [0, 0, 30], 0, [0, 0, 30], 90, NONE],
    ['line', 'lowered, held open', [0, 0, 30], 90, [0, 0, 0], 90, LOWER],
    ['turn', 'swung closed at the seat', [0, 0, 0], 90, [0, 0, 0], 0, CLOSE],
  ]);
  assert.equal(operationSignature(oneLeg), operationSignature(placed), 'one waypoint is one straight approach');
  const inPlace = hang({ kind: 'place', open });
  assert.deepEqual(shape(required(inPlace.op)).map(ph => ph[1]), ['swung open at the start', 'swung closed at the seat']);
});

test('an obstruction on the carry between waypoints is met, and the Builder plays the carry held open', async () => {
  const op = required(hang({ kind: 'path', via: [[0, -80, 30], [0, 0, 30]], open }).op);
  const boxes: Record<string, Box> = { door: { min: [-1, -1, -1], max: [1, 1, 1] }, post: { min: [-1, -41, 29], max: [1, -39, 31] } };
  const measure = async (poses: Map<string, { offset: Vec3 }>, pairs: [string, string][]) => new Map(pairs.map(([m, c]) => [`${m}|${c}`, boxDistance(shiftBox(required(boxes[m]), poses.get(m)?.offset ?? [0, 0, 0]), shiftBox(required(boxes[c]), poses.get(c)?.offset ?? [0, 0, 0]))]));
  const spec = { movers: ['door'], present: ['post'], displaced: new Map(), phases: checkPhases(op), hinge: null, box: (id: string) => boxes[id], turnsInto: new Set<string>(), deflects: () => false };
  const met = await testing.sweepWith(spec, { measure });
  assert.equal(met.status, 'collision', JSON.stringify(met));
  assert.ok(met.findings.every(f => f.partner === 'post'));
  const before = await testing.sweepWith({ ...spec, phases: checkPhases({ ...op, phases: [op.phases[0], { ...required(op.phases[2]), from: required(op.phases[1]).from }, op.phases[3]].map(required) }) }, { measure });
  assert.equal(before.status, 'clear', 'the first-waypoint-only route this replaces misses it');

  globalThis.location = { search: '?builder=1', pathname: '/builder.html' } as Location;
  globalThis.window = {} as Window & typeof globalThis;
  const { hydrateTimelineRuntime, sampleTimelineState } = await import('../../core/stage-timeline.js');
  const { model } = hang({ kind: 'path', via: [[0, -80, 30], [0, 0, 30]], open });
  const compiled = compileGraph(model);
  assert.deepEqual(compiled.errors, []);
  const sequence = compiled.doc['seq'] as Parameters<typeof sampleTimelineState>[0];
  hydrateTimelineRuntime(sequence);
  const steps = required(sequence.steps), keys = steps.map(s => s.key ?? '').filter(k => k.startsWith('js_hang'));
  assert.deepEqual(keys, ['js_hang', 'js_hang_b2', 'js_hang_b3', 'js_hang_b4'], 'four beats of one displayed step');
  assert.deepEqual(keys.slice(1).map(k => required(steps.find(s => s.key === k)).continues), [true, true, true]);
  const carry = steps.findIndex(s => s.key === 'js_hang_b2'), mover = `occ|${required(op.movers[0])}`;
  const played = sampleTimelineState(sequence, carry, 250), [x = NaN, y = NaN, z = NaN, w = NaN] = required(played.rotation[mover]);
  assert.ok(Math.abs(Math.abs(2 * Math.atan2(Math.hypot(x, y, z), w)) - Math.PI / 2) < 1e-6, 'held open through the carry');
  const mid = r(sub(required(played.pose[mover]) as Vec3, op.frame));
  assert.ok(Math.abs(mid[1] + 40) < 1e-3 && Math.abs(mid[2] - 30) < 1e-3, `halfway along the carry at 30 mm up: ${JSON.stringify(mid)}`);
});
