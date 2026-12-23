import type { Box } from '../../server/joins/vec.ts';
import type { SampleModel } from '../../server/joins/resolve.ts';
import type { Catalog } from '../../server/joins/engine.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SweepSpec } from '../../server/joins/sweep.ts';
import { testing, withProofScope } from '../../server/joins/geometry.ts';
import type { Operation } from '../../server/joins/operations.ts';
import type { Project } from '../../server/joins/project.ts';
const make = (): Operation => ({ key: 'one', join: 'fit', instance: 'unit#0', input: 0, order: 0, sub: 0, kind: 'place', movers: ['part'], hinge: null, frame: [0, 0, 0], start: { offset: [0, 0, 10], angle: 0 }, end: { offset: [0, 0, 0], angle: 0 }, phases: [{ kind: 'line', from: { offset: [0, 0, 10], angle: 0 }, to: { offset: [0, 0, 0], angle: 0 }, permits: { seat: true, thread: false, deflection: false }, label: 'into the seat', weight: 1 }], screw: false, stack: null, unit: null, returns: false, present: [], displaced: [] });
const alongside = (distance: number) => ({ movers: ['other'], displaced: [], phases: [{ kind: 'line' as const, from: { offset: [0, 0, distance] as [number,number,number], angle: 0 }, to: { offset: [0, 0, 0] as [number,number,number], angle: 0 }, permits: { seat: true, thread: false, deflection: false }, label: 'relative path', weight: 1 }] });
test('a proof read does not rebuild concurrent paths for every key and support lookup', () => withProofScope(() => {
  const op = make(), paths = [alongside(5)]; let reads = 0;
  Object.defineProperty(op, 'concurrent', { enumerable: true, get: () => { reads++; return paths; } });
  const first = testing.piecesOf(op), count = reads; assert.equal(first.length, 2); assert.ok(count > 0);
  for (let i = 0; i < 1000; i++) { const next = testing.piecesOf(op); assert.equal(next[0], first[0]); assert.deepEqual(next[1], first[1]); }
  assert.equal(reads, count, 'immutable concurrent paths are expanded once per proof read');
}));
test('a fresh proof read observes changed concurrent geometry without retaining the preceding read', () => {
  const op = make(); op.concurrent = [alongside(5)];
  const first = withProofScope(() => testing.piecesOf(op));
  op.concurrent = [alongside(12)];
  const next = withProofScope(() => testing.piecesOf(op));
  assert.notEqual(next[1], first[1]); assert.equal(first[1]?.phases[0]?.from.offset[2], 5); assert.equal(next[1]?.phases[0]?.from.offset[2], 12);
});
test('two moves that differ only in the turn of the screw that leads them are not taken for one', () => withProofScope(() => {
  const at = { world: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]], box: { min: [-1, -1, -1], max: [1, 1, 1] } as Box };
  const seats = new Map([['screw', { ...at, fastener: { axis: [0, 0, 1], head: null } }], ['washer', { ...at, fastener: null }]]);
  // Only what the key of a sweep reads: names, seats and solids.
  const sm = { sample: { seat: (id: string) => seats.get(id) } } as unknown as SampleModel, project = { occ: new Map(), connectionsOf: new Map() } as unknown as Project;
  const catalog = { solids: new Map([...seats.keys()].map(id => [id, [{ hash: id, ...at }]])), missing: new Map() } as unknown as Catalog;
  const key = (matrix: number[][]): string | undefined => testing.keyOf(project, sm, catalog, { ...make(), screw: true, movers: ['screw', 'washer'], rotations: new Map([['screw', { matrix, pivot: [0, 0, 0], part: 'screw', local: [0, 0, 0] }]]) }, ['washer'])?.key;
  const straight = key(at.world), turned = key([[1, 0, 0, 0], [0, 0, -1, 0], [0, 1, 0, 0], [0, 0, 0, 1]]);
  assert.ok(straight && turned);
  assert.notEqual(straight, turned);
}));

const pairSpec = (): SweepSpec => ({ movers: Array.from({ length: 128 }, (_, i) => `m${i}`), present: ['near', 'far', 'missing', 'm1'], displaced: new Map(), phases: make().phases, hinge: null, box: id => id === 'missing' ? undefined : id === 'far' ? { min: [100, 100, 100], max: [101, 101, 101] } : { min: [-1, -1, -1], max: [1, 1, 1] }, turnsInto: new Set(), deflects: () => false });
test('one phase reads each stationary partner box once while retaining every ordered mover pair', () => {
  const spec = pairSpec(), box = spec.box, reads = new Map<string, number>();
  spec.box = id => { reads.set(id, (reads.get(id) ?? 0) + 1); return box(id); };
  const phase = spec.phases[0]; assert.ok(phase);
  assert.deepEqual(testing.phasePairs(spec, phase), spec.movers.map(m => [m, 'near']));
  for (const id of ['near', 'far', 'missing']) assert.equal(reads.get(id), 1, `stationary partner ${id} is bounded once per phase`);
});
test('a subsequent phase reads changed displaced bounds and retains real obstruction candidates', () => {
  const spec = pairSpec(), phase = spec.phases[0]; assert.ok(phase);
  assert.equal(testing.phasePairs(spec, phase).length, 128);
  spec.displaced.set('near', [100, 0, 0]); spec.displaced.set('far', [-100, -100, -100]);
  assert.deepEqual(testing.phasePairs(spec, phase), spec.movers.map(m => [m, 'far']));
  spec.movers = ['missing'];
  assert.deepEqual(testing.phasePairs(spec, phase), []);
});

function missingFixture(count = 200) {
  const op = make(); op.present = Array.from({ length: count }, (_, i) => `absent${i}`);
  const seats = new Map<string, { box: Box }>([['part', { box: { min: [-1, -1, -1], max: [1, 1, 1] } }], ...op.present.map((id, i): [string, { box: Box }] => [id, { box: { min: [1000 + i, 0, 5], max: [1001 + i, 1, 6] } }])]);
  let reads = 0;
  const spec: SweepSpec = { ...pairSpec(), movers: op.movers, present: op.present, phases: op.phases, box: id => { if (id === 'part') reads++; return seats.get(id)?.box; } };
  // These stand-ins expose only seat bounds and solid membership, which absentParts reads.
  const sm = { sample: { seat: (id: string) => seats.get(id) } } as unknown as SampleModel;
  const catalog = { solids: new Map([['part', [{}]]]) } as unknown as Catalog;
  const piece = testing.piecesOf(op)[0]; assert.ok(piece);
  return { op, piece, spec, sm, catalog, seats, reads: () => reads };
}
test('missing-source reachability computes a mover envelope once instead of once per absent part', () => {
  const f = missingFixture(), answer = testing.absentParts(f.sm, f.catalog, f.piece, f.spec);
  assert.deepEqual(answer, { reachable: [], unreachable: f.op.present });
  assert.equal(f.reads(), 1, 'one immutable mover bound is shared across all absent parts');
});
test('absent positions stay reachable and known displaced positions are read again on the next check', () => {
  const f = missingFixture(2); f.seats.delete('absent0');
  assert.deepEqual(testing.absentParts(f.sm, f.catalog, f.piece, f.spec), { reachable: ['absent0'], unreachable: ['absent1'] });
  f.spec.displaced.set('absent1', [-1001, 0, 0]);
  assert.deepEqual(testing.absentParts(f.sm, f.catalog, f.piece, f.spec), { reachable: ['absent0', 'absent1'], unreachable: [] });
});
test('missing mover bounds never certify an absent obstacle as unreachable', () => {
  const f = missingFixture(2); f.seats.delete('part');
  assert.deepEqual(testing.absentParts(f.sm, f.catalog, f.piece, f.spec), { reachable: f.op.present, unreachable: [] });
});
test('a turned mover retains its complete swept envelope for every absent obstacle', () => {
  const f = missingFixture(2), phase = f.op.phases[0]; assert.ok(phase);
  f.seats.set('part', { box: { min: [10, -1, -1], max: [20, 1, 1] } });
  f.seats.set('arc', { box: { min: [-1, -1, -16], max: [1, 1, -14] } }); f.op.present = [...f.op.present, 'arc'];
  f.op.hinge = { axis: [0, 1, 0], origin: [0, 0, 0], angle: Math.PI / 2, through: ['part'], part: 'part', local: [0, 0, 0], axisLocal: [0, 1, 0] }; f.op.start = { offset: [0, 0, 0], angle: 0 }; f.op.end = { offset: [0, 0, 0], angle: Math.PI / 2 }; f.spec.hinge = f.op.hinge;
  f.op.phases = [{ ...phase, kind: 'turn', from: { offset: [0, 0, 0], angle: 0 }, to: { offset: [0, 0, 0], angle: Math.PI / 2 } }]; f.piece.phases = f.op.phases;
  assert.deepEqual(testing.absentParts(f.sm, f.catalog, f.piece, f.spec), { reachable: ['arc'], unreachable: ['absent0', 'absent1'] });
});
