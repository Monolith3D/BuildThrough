// A whole door hung open on its hinge along a path: it swings open at its first point, is carried held open through the
// others, lowered held open and swung closed at the seat.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placeAt } from '../../core/motion.ts';
import { must } from '../../server/checked.ts';
import { testing } from '../../server/joins/geometry.ts';
import { checkPhases, type Operation, operationSignature } from '../../server/joins/operations.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import { type Box, boxDistance, shiftBox, sub, type Vec3 } from '../../server/joins/vec.ts';
import { type Json, modelOf, opOf, pagesOf, round, stateOf } from './joins_enclosure.support.ts';

const open = { axis: '+z', through: { name: '24mm_pivot_pin' }, angle: 90 }, carried: Json = { kind: 'path', via: [[0, -80, 30], [0, 0, 30]], open };
const hang = (how: Json): GraphModel => modelOf({ id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] }, { id: 'door', verb: 'given', parts: [{ name: '*', in: '*_Left_Flap' }] }, { id: 'hang', base: { result: 'frame' }, inputs: [{ result: 'door', how }] });
const hung = (how: Json): Operation => opOf(hang(how), 'hang');
const shape = (op: Operation): unknown[] => op.phases.map(ph => [ph.kind, ph.label, round(sub(ph.from.offset, op.frame)), round([ph.from.angle * 180 / Math.PI]), round(sub(ph.to.offset, op.frame)), round([ph.to.angle * 180 / Math.PI]), ph.permits]);
const NONE = { seat: false, deflection: false, thread: false }, SEAT = { ...NONE, seat: true };
const down = (z: Vec3): unknown[] => [['line', 'lowered, held open', z, [90], [0, 0, 0], [90], { ...SEAT, deflection: true }], ['turn', 'swung closed at the seat', [0, 0, 0], [90], [0, 0, 0], [0], SEAT]];

test('an open unit goes through every point of its path, carried held open between them', () => {
  assert.deepEqual(shape(hung(carried)), [['turn', 'swung open at the start', [0, -80, 30], [0], [0, -80, 30], [90], NONE], ['line', 'carried held open', [0, -80, 30], [90], [0, 0, 30], [90], NONE], ...down([0, 0, 30])]);
  assert.deepEqual(shape(hung({ ...carried, via: [[0, -80, 30], [0, -80, 30], [0, 0, 30]] })), shape(hung(carried)), 'a point written twice is one');
  const atSeat = hang({ ...carried, via: [[0, -80, 30], [0, 0, 0]] });
  assert.equal(stateOf(atSeat).operations.get('hang')?.[0], undefined);
  assert.ok(stateOf(atSeat).problems.some(p => p.code === 'ZERO_MOVE' && /the seat is the implicit last point/.test(p.message)));
});

test('one point is one straight approach, and without a distance it swings at its seat', () => {
  const placed = hung({ kind: 'place', dir: '+z', distance: 30, open });
  assert.deepEqual(shape(placed), [['turn', 'swung open at the start', [0, 0, 30], [0], [0, 0, 30], [90], NONE], ...down([0, 0, 30])]);
  assert.equal(operationSignature(hung({ kind: 'path', via: [[0, 0, 30]], open })), operationSignature(placed));
  assert.deepEqual(hung({ kind: 'place', open }).phases.map(ph => ph.label), ['swung open at the start', 'swung closed at the seat']);
});

test('an obstacle between two points is met, and the reader sees the door carried held open there', async () => {
  const model = hang(carried), op = opOf(model, 'hang'), boxes: Record<string, Box> = { door: { min: [-1, -1, -1], max: [1, 1, 1] }, post: { min: [-1, -41, 29], max: [1, -39, 31] } }, at = (id: string, poses: Map<string, { offset: Vec3 }>): Box => shiftBox(must(boxes[id], id), poses.get(id)?.offset ?? [0, 0, 0]);
  const measure = async (poses: Map<string, { offset: Vec3 }>, pairs: [string, string][]) => new Map(pairs.map(([m, c]) => [`${m}|${c}`, boxDistance(at(m, poses), at(c, poses))]));
  const met = await testing.sweepWith({ movers: ['door'], present: ['post'], displaced: new Map(), phases: checkPhases(op), hinge: null, box: (id: string) => boxes[id], turnsInto: new Set<string>(), deflects: () => false }, { measure });
  assert.ok(met.status === 'collision' && met.findings.every(f => f.partner === 'post'));
  const pages = pagesOf(model, 'hang'), carry = must(pages[1], 'the carry'), key = `occ|${must(op.movers[0], 'the door')}`, middle = placeAt(carry, key, carry.ms / 2);
  assert.deepEqual([pages.length, pages.map(page => page.follows)], [4, [false, true, true, true]]);
  assert.deepEqual([round(sub(middle.at, op.frame), 3), round([Math.abs(2 * Math.acos(must(middle.turn, 'its turn')[3])) * 180 / Math.PI])], [[0, -40, 30], [90]]);
});
