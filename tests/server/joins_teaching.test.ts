import assert from 'node:assert/strict';
import { test } from 'node:test';
import { beatsOf, checkPhases } from '../../server/joins/operations.ts';
import type { Operation } from '../../server/joins/operations.ts';
import { emptyGraph, normalizeJoin, normalizeTeaching } from '../../server/joins/model.ts';
import { presentationProblems } from '../../server/joins/views.ts';
import { must } from '../../server/checked.ts';

function operation(input: number, order: number, part: string, legs = 1): Operation {
  const phases: Operation['phases'] = Array.from({ length: legs }, (_, n) => ({
    kind: 'line', from: { offset: [0, 0, (legs - n) * 20], angle: 0 },
    to: { offset: [0, 0, (legs - n - 1) * 20], angle: 0 },
    permits: { seat: true, thread: false, deflection: false }, label: 'into the seat', weight: 1,
  }));
  return { key: `join|body|${input}|${order}|0|${part}`, join: 'join', instance: 'body', input,
    order, sub: 0, kind: 'place', movers: [part], hinge: null, frame: [0, 0, 0],
    start: phases[0]!.from, end: phases.at(-1)!.to, phases, screw: false, stack: null,
    unit: null, returns: false, present: ['receiver'], displaced: [] };
}

test('S1: an independent installation stops even when it shares a mechanical join', () => {
  const ops = [operation(0, 0, 'horizontal'), operation(1, 1, 'vertical')];
  const beats = beatsOf(ops);
  assert.equal(beats.length, 2);
  assert.ok(beats.every(beat => !beat.continues), 'new bodies are separate displayed operations');
});

test('S4: a teaching batch orders stack slots and ordinary inputs without splitting the lesson', () => {
  const clamp = operation(0, 0, 'clamp');
  const washer = operation(1, 1, 'washer'), screw = operation(1, 1, 'screw');
  washer.sub = 0; screw.sub = 1;
  for (const op of [washer, screw]) op.stack = { screw: 'screw', order: ['washer', 'screw'] };
  const cover = operation(2, 2, 'cover');
  // Taught without magazines: the stack's pieces are slots of the batch like the ordinary inputs.
  const beats = beatsOf([clamp, washer, screw, cover], { batches: [[0, 1, 2]], magazine: false });
  assert.equal(beats.length, 1);
  assert.deepEqual(beats[0]!.moves.map(move => move.ops.flatMap(op => op.movers)), [['clamp'], ['washer'], ['screw'], ['cover']]);
  assert.deepEqual(beats[0]!.workingSet, ['clamp', 'cover', 'screw', 'washer']);
  const separate = beatsOf([clamp, washer, screw, cover]);
  assert.equal(separate.length, 3, 'unbatched inputs retain their independent stops');
});

test('S4: axial queue spacing is authored on the existing stack input', () => {
  const problems: Parameters<typeof normalizeJoin>[1] = [];
  const join = normalizeJoin({ id: 'load', base: { part: 'pin' }, inputs: [
    { carrier: 'pin', stack: ['bearing', 'shim'], how: { kind: 'stack', dir: '+z', spread: 12, distance: 20 } },
  ] }, problems);
  assert.deepEqual(problems, []);
  assert.equal(join?.inputs?.[0]?.how.spread, 12);
  for (const spread of [-1, NaN, '12']) {
    const invalid: Parameters<typeof normalizeJoin>[1] = [];
    normalizeJoin({ id: 'load', base: 'pin', inputs: [{ carrier: 'pin', stack: ['bearing'], how: { kind: 'stack', spread, distance: 20 } }] }, invalid);
    assert.ok(invalid.some(p => p.code === 'BAD_SHAPE'));
  }
});

test('S4: independent magazine bundles keep their parallel clocks unless a teaching batch orders them',()=>{
  const ops=['a0','a1','b0','b1'].map((p,n)=>{
    const op=operation(0,Math.floor(n/2),p);op.sub=n%2;
    op.stack={screw:n<2?'carrierA':'carrierB',order:n<2?['a0','a1']:['b0','b1']};
    return op;
  });
  const parallel=beatsOf(ops);
  assert.equal(parallel.length,1);assert.equal(parallel[0]!.kind,'magazine');
  assert.deepEqual(parallel[0]!.moves.map(move=>move.ops.map(op=>op.movers[0])),[['a0','a1'],['b0','b1']]);
  const ordered=beatsOf(ops,{batches:[[0]],magazine:false});
  assert.equal(ordered.length,1);assert.equal(ordered[0]!.kind,'line');
  // Batched with magazines (the default), the bundles stay magazines.
  assert.equal(beatsOf(ops,{batches:[[0]]})[0]?.kind,'magazine');
  assert.deepEqual(ordered[0]!.moves.map(move=>move.ops.map(op=>op.movers[0])),[['a0'],['a1'],['b0'],['b1']]);
});

test('S1: a declared clamp and screw batch has ordered slots and the original checked phases', () => {
  const ops = [operation(0, 0, 'clamp'), operation(1, 1, 'screw')];
  const problems: Parameters<typeof normalizeJoin>[1] = [];
  const join = normalizeJoin({ id: 'join', base: { part: 'receiver' },
    inputs: [{ part: 'clamp', how: { kind: 'place', dir: '+z', distance: 20 } }, { part: 'screw', how: { kind: 'place', dir: '+z', distance: 20 } }] }, problems);
  // The teaching order is presentation beside the join.
  const teaching = normalizeTeaching({ batches: [[0, 1]] }, 'join', problems);
  assert.deepEqual(problems, []);
  assert.ok(join);
  const beats = beatsOf(ops, teaching ?? undefined);
  assert.equal(beats.length, 1, 'one displayed batch');
  assert.deepEqual(beats[0]!.moves.map(move => move.input), [0, 1]);
  assert.deepEqual(beats[0]!.workingSet, ['clamp', 'screw']);
  for (const move of beats[0]!.moves) {
    assert.equal(move.ops[0], ops[move.input]);
    assert.equal(checkPhases(move.ops[0]!)[0]!.kind, move.ops[0]!.phases[move.phase]!.kind);
  }
});

test('S1: continuous legs keep one introduced body while the next installation stops', () => {
  const door = operation(0, 0, 'door', 4);
  door.kind = 'unit'; door.unit = 'prepared_door';
  const beats = beatsOf([door, operation(1, 1, 'retainer')]);
  assert.deepEqual(beats.map(beat => beat.continues), [false, true, true, true, false]);
  assert.ok(beats.slice(0, 4).every(beat => beat.moves[0]!.ops[0] === door));
});

test('S1: batch preferences refer to contiguous existing inputs without duplicating membership', () => {
  for (const batches of [[[0, 2]], [[0, 1], [1]], [[3]], [[]]]) {
    const problems: Parameters<typeof normalizeJoin>[1] = [];
    const join = must(normalizeJoin({ id: 'join', base: { part: 'receiver' }, inputs: [0, 1, 2].map(n => ({ part: `part${n}`, how: { kind: 'place', dir: '+z', distance: 20 } })) }, problems), 'join');
    const teaching = normalizeTeaching({ batches }, 'join', problems);
    const graph = emptyGraph('fixture'); graph.joins = [join];
    if (teaching) graph.presentation = { steps: { join: { teaching } } };
    problems.push(...presentationProblems(graph));
    assert.ok(problems.some(p => p.code === 'BAD_SHAPE'), JSON.stringify(batches));
  }
});

test('a batch of parts that each go in over two legs plays part by part in one displayed step', () => {
  const first = operation(0, 0, 'clip-a', 2), second = operation(1, 1, 'clip-b', 2);
  const legs = (beats: ReturnType<typeof beatsOf>): [string, number][][] => beats.map(beat => beat.moves.map(move => [move.ops.flatMap(op => op.movers).join(), move.phase]));
  const beats = beatsOf([first, second], { batches: [[0, 1]] });
  // Each part's whole motion before the next part starts: its legs, then the next part's, each a beat of the one step.
  assert.deepEqual(legs(beats), [[['clip-a', 0]], [['clip-a', 1]], [['clip-b', 0]], [['clip-b', 1]]]);
  assert.deepEqual(beats.map(beat => beat.continues), [false, true, true, true], 'every later leg and part continues the step');
  assert.deepEqual(beats.map(beat => beat.slot?.phase), [0, 1, 2, 3], 'each beat its own row of the batch');
  const separate = beatsOf([first, second]);
  assert.deepEqual(separate.map(beat => beat.continues), [false, true, false, true], 'unbatched parts keep their own steps');
  // A batch mixing one-leg parts with a two-leg part plays part by part too: no part's next leg waits behind another's.
  const mixed = beatsOf([operation(0, 0, 'nut-a'), operation(1, 1, 'clip', 2), operation(2, 2, 'nut-b')], { batches: [[0, 1, 2]] });
  assert.deepEqual(legs(mixed), [[['nut-a', 0]], [['clip', 0]], [['clip', 1]], [['nut-b', 0]]]);
  assert.deepEqual(mixed.map(beat => beat.continues), [false, true, true, true]);
  // A batch of one-leg parts still shares one staggered beat.
  const row = beatsOf([operation(0, 0, 'nut-a'), operation(1, 1, 'nut-b')], { batches: [[0, 1]] });
  assert.deepEqual(legs(row), [[['nut-a', 0], ['nut-b', 0]]]);
});
