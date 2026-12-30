import assert from 'node:assert/strict';
import { test } from 'node:test';
import { beatsOf, checkPhases, createBeatPlanner, stacksOf, stepRowLayout } from '../../server/joins/operations.ts';
import type { Beat, Operation } from '../../server/joins/operations.ts';
import { emptyGraph, normalizeJoin, normalizeTeaching } from '../../server/joins/model.ts';
import type { Teaching } from '../../server/joins/model.ts';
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
    start: must(phases[0], 'an entry of phases').from, end: must(phases.at(-1), 'the item of phases').to, phases, screw: false, stack: null,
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
  assert.deepEqual(must(beats[0], 'an entry of beats').moves.map(move => move.ops.flatMap(op => op.movers)), [['clamp'], ['washer'], ['screw'], ['cover']]);
  assert.deepEqual(must(beats[0], 'an entry of beats').workingSet, ['clamp', 'cover', 'screw', 'washer']);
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
  assert.equal(parallel.length,1);assert.equal(must(parallel[0], 'an entry of parallel').kind,'magazine');
  assert.deepEqual(must(parallel[0], 'an entry of parallel').moves.map(move=>move.ops.map(op=>op.movers[0])),[['a0','a1'],['b0','b1']]);
  const ordered=beatsOf(ops,{batches:[[0]],magazine:false});
  assert.equal(ordered.length,1);assert.equal(must(ordered[0], 'an entry of ordered').kind,'line');
  // Batched with magazines (the default), the bundles stay magazines.
  assert.equal(beatsOf(ops,{batches:[[0]]})[0]?.kind,'magazine');
  assert.deepEqual(must(ordered[0], 'an entry of ordered').moves.map(move=>move.ops.map(op=>op.movers[0])),[['a0'],['a1'],['b0'],['b1']]);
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
  assert.deepEqual(must(beats[0], 'an entry of beats').moves.map(move => move.input), [0, 1]);
  assert.deepEqual(must(beats[0], 'an entry of beats').workingSet, ['clamp', 'screw']);
  for (const move of must(beats[0], 'an entry of beats').moves) {
    assert.equal(move.ops[0], ops[move.input]);
    assert.equal(must(checkPhases(must(move.ops[0], 'an entry of ops'))[0], 'an entry of the answer of checkPhases').kind, must(must(move.ops[0], 'an entry of ops').phases[move.phase], 'an entry of phases').kind);
  }
});

test('S1: continuous legs keep one introduced body while the next installation stops', () => {
  const door = operation(0, 0, 'door', 4);
  door.kind = 'unit'; door.unit = 'prepared_door';
  const beats = beatsOf([door, operation(1, 1, 'retainer')]);
  assert.deepEqual(beats.map(beat => beat.continues), [false, true, true, true, false]);
  assert.ok(beats.slice(0, 4).every(beat => must(beat.moves[0], 'an entry of moves').ops[0] === door));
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

test('the beat planner answers as beatsOf does and looks segments up once per repeated shape', () => {
  let segmentCalls = 0;
  const segmentOf = (_join: string, input: number): number => {
    segmentCalls++;
    return input < 2 ? 0 : 1;
  };
  const teaching: Teaching = { batches: [[0, 1], [2, 3]], concurrent: [[0, 1]] };
  const configs: Operation[][] = [
    ...Array.from({ length: 4 }, (_, i) => [operation(0, 0, `z${i}`), operation(1, 1, `a${i}`), operation(2, 2, `c${i}`), operation(3, 3, `b${i}`)]),
    ...Array.from({ length: 4 }, (_, i) => [operation(0, 0, `p${i}`), operation(2, 2, `q${i}`)]),
  ];
  const planner = createBeatPlanner(segmentOf);
  const samplePlans = configs.map(ops => planner.sampleBeats(ops, teaching));
  const stepPlans = planner.planStep(configs, teaching);
  const plannerCalls = segmentCalls;

  segmentCalls = 0;
  const standaloneSample = configs.map(ops => beatsOf(ops, teaching, segmentOf));
  const standaloneCalls = segmentCalls;

  assert.deepEqual(samplePlans, standaloneSample);
  configs.forEach((ops, i) => {
    assert.deepEqual(stepPlans[i]?.[0]?.workingSet, ops.map(op => op.movers[0]).sort(), 'workingSet uses each configuration own sorted movers');
    for (const beat of stepPlans[i] ?? []) for (const move of beat.moves) for (const op of move.ops) assert.ok(ops.includes(op), 'remapped beats reference the configuration own operations');
  });
  assert.ok(plannerCalls < standaloneCalls / 3, `expected planner segment lookups (${plannerCalls}) to stay well below standalone (${standaloneCalls})`);
});

test('the beat planner keeps the rows of a serial run aligned when a build omits a part', () => {
  const teaching: Teaching = { batches: [[0, 1]] };
  const configs: Operation[][] = [
    [operation(0, 0, 'clip-a', 2), operation(1, 1, 'clip-b', 2)],
    [operation(1, 1, 'clip-b', 2)],
    [operation(0, 0, 'clip-a', 2), operation(1, 1, 'clip-c', 2)],
    [operation(0, 0, 'clip-a', 2), operation(1, 1, 'clip-c', 2)],
  ];
  const planner = createBeatPlanner();
  const planned = planner.planStep(configs, teaching);
  assert.deepEqual(planned[1]?.map(b => b.moves.length), [0, 0, 1, 1], 'omitted leading multi-leg part keeps placeholder rows');
  assert.deepEqual(planned[2]?.[0]?.workingSet, ['clip-a', 'clip-c']);
  assert.notEqual(planned[2]?.[0], planned[3]?.[0], 'distinct configurations do not share mutable Beat objects');
});

test('direct scheduling helpers and planner isolate mutations without stale cache lifetime', () => {
  const teaching: Teaching = { batches: [[0, 1]] };
  const ops = [operation(0, 0, 'a'), operation(1, 1, 'b')];
  assert.equal(beatsOf(ops, teaching).length, 1);
  teaching.batches = [[0], [1]];
  assert.equal(beatsOf(ops, teaching).length, 2, 'mutating teaching is observed immediately by direct beatsOf');
  ops[1] = operation(1, 0, 'b');
  assert.equal(beatsOf(ops, teaching).length, 1, 'mutating ops is observed immediately by direct beatsOf');

  const planner = createBeatPlanner();
  const shared = [operation(0, 0, 'x'), operation(1, 1, 'y')];
  const [first, second] = planner.planStep([shared, shared], { batches: [[0], [1]] });
  const firstBeat = must(first?.[0], 'first beat');
  const secondBeat = must(second?.[0], 'second beat');
  firstBeat.continues = true;
  assert.equal(secondBeat.continues, false, 'mutating one configuration plan never mutates a sibling');

  const plan: Beat[] = beatsOf([operation(0, 0, 'x'), operation(1, 1, 'y')], { batches: [[0], [1]] });
  assert.deepEqual(stepRowLayout([plan], { batches: [[0], [1]] }).rowsOf(plan), [0, 1]);
  must(plan[0], 'beat 0').slot = { batch: 1, segment: 0, phase: 0 };
  must(plan[1], 'beat 1').slot = { batch: 0, segment: 0, phase: 0 };
  assert.deepEqual(stepRowLayout([plan], { batches: [[0], [1]] }).rowsOf(plan), [1, 0], 'stepRowLayout reads live beat slots');

  const magOp = (input: number, part: string, order: string[]): Operation => {
    const op = operation(input, input, part);
    op.stack = { screw: `pin${input}`, order };
    return op;
  };
  const line = must(beatsOf([magOp(0, 'washer', ['washer']), magOp(1, 'shim', ['shim', 'nut']), magOp(2, 'washer', ['washer'])], { batches: [[0, 1, 2]] })[0], 'the line');
  assert.deepEqual([...stacksOf(line)].sort(), [['0|pin0', { at: 0, cart: 'copies washer' }], ['1|pin1', { at: 1, cart: '1 pin1' }], ['2|pin2', { at: 3, cart: 'copies washer' }]], 'one line for the whole batch, and copies are one cart');
});

test('separate implicit batches can split an authored continuation across segments', () => {
  const planner = createBeatPlanner((_join, input) => input);
  const rows = [[operation(0, 0, 'base'), operation(1, 1, 'cover')]];
  const explicit = { batches: [[0], [1]] };
  const current = planner.planStep(rows, explicit);
  const authored = planner.planAuthoredIfChanged(rows, current, undefined, explicit);
  assert.deepEqual(current[0]?.map(beat => beat.continues), [false, false]);
  assert.deepEqual(authored?.[0]?.map(beat => beat.continues), [false, true]);
});

test('planAuthoredIfChanged detects stateOnly, magazine-off stack, non-singleton, and skips benign singleton batches', () => {
  const planner = createBeatPlanner();
  const unscrewA = { ...operation(0, 0, 'bolt-a'), kind: 'unscrew' as const };
  const unscrewB = { ...operation(1, 1, 'bolt-b'), kind: 'unscrew' as const };
  const unscrewEffective: Teaching = { batches: [[0], [1]] };
  const unscrewCurrent = planner.planStep([[unscrewA, unscrewB]], unscrewEffective);
  const unscrewAuthored = planner.planAuthoredIfChanged([[unscrewA, unscrewB]], unscrewCurrent, undefined, unscrewEffective);
  assert.ok(unscrewAuthored, 'unbatched stateOnly pair folds relative to singleton batches');
  assert.equal(unscrewAuthored[0]?.length, 1);

  const s0 = operation(0, 0, 'w0'), s1 = operation(0, 0, 'w1');
  s0.sub = 0; s1.sub = 1;
  s0.stack = { screw: 'pin', order: ['w0', 'w1'] };
  s1.stack = { screw: 'pin', order: ['w0', 'w1'] };
  const magOffAuthored: Teaching = { batches: [], magazine: false };
  const magOffEffective: Teaching = { batches: [[0]], magazine: false };
  const magOffCurrent = planner.planStep([[s0, s1]], magOffEffective);
  const magOffReplan = planner.planAuthoredIfChanged([[s0, s1]], magOffCurrent, magOffAuthored, magOffEffective);
  assert.ok(magOffReplan, 'magazine: false stack changes shape when its batch is added');
  assert.equal(magOffReplan[0]?.[0]?.kind, 'magazine');

  const pair = [operation(0, 0, 'p0'), operation(1, 1, 'p1')];
  const mergedEffective: Teaching = { batches: [[0, 1]] };
  const mergedCurrent = planner.planStep([pair], mergedEffective);
  assert.ok(planner.planAuthoredIfChanged([pair], mergedCurrent, undefined, mergedEffective), 'non-singleton added batch changes shape');

  const keptBatch = [0];
  const benignAuthored: Teaching = { batches: [keptBatch] };
  const benignEffective: Teaching = { batches: [keptBatch, [1]] };
  const benignCurrent = planner.planStep([pair], benignEffective);
  assert.equal(planner.planAuthoredIfChanged([pair], benignCurrent, benignAuthored, benignEffective), null, 'benign trailing singleton batch preserves shape');
});
