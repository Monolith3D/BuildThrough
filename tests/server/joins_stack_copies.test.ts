// Springs and other loose parts loaded onto both ends of a shaft in one batch: copies of one part go in one after the
// other where every build has the same ones, and each stack is a line of its own where they differ.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BuildGuide } from '../../core/guide.ts';
import { blocking, box, type Config, design, type Json, modelOf, type Part, pageOf, planOf, played, round, sampleOf, went } from './joins_boxes.support.ts';

const shaft = box('shaft', 'shaft', 0, 0, [2, 2, 20]), long: Part = { ...shaft, size: [2, 2, 100] }, piece = (id: string, name: string, z: number): Part => box(id, name, 0, z, [4, 4, 1]);
/** The first of a line of its own, with nothing to wait for. */
const ALONE = [0, 12, false];
const only = (size: string, ...parts: string[]): Config => ({ params: { size }, parts: ['shaft', ...parts] });
/** Loads one stack per list, the first from above and the others from below, and says when each build puts in what. */
function loaded(parts: Part[], stacks: string[][], configs: Config[], first = false): { guide: BuildGuide; plan: Record<string, [start: number, queue: [order: number, gap: number, waits: boolean] | null]>; span: number }[] {
  const project = design(parts, configs), model = modelOf(project, [...(first ? [{ id: 'seat', verb: 'inspect', parts: [{ occ: ['shaft'] }] }] : []), { id: 'load', base: { part: { occ: ['shaft'] } }, inputs: stacks.map((occ, i): Json => ({ carrier: { occ: ['shaft'] }, stack: [{ occ }], how: { kind: 'stack', dir: i ? '-z' : '+z', distance: 26 } })) }], { load: { teaching: { batches: [stacks.map((_, i) => i)] } } });
  assert.deepEqual(blocking(model), []);
  return model.samples.map(({ sample }) => {
    const guide = played(model, sample.label), page = pageOf(guide, 'js_load'), { parts: plan, span } = planOf(page, project);
    assert.deepEqual(guide.pages.map(own => [own.id, own.follows]), [...(first ? [['js_seat', false]] : []), ['js_load', false]]);
    for (const op of sampleOf(model, sample.label).operations.get('load') ?? []) assert.deepEqual(went(page, op.movers[0] ?? '')[1], round(op.end.offset));
    return { guide, span, plan: Object.fromEntries([...plan].map(([key, { start, queue }]) => [key.slice(4), [start, queue && [queue.ahead.length, queue.gap, queue.offset > 0]]])) };
  });
}

test('a spring on each end of a shaft goes in one after the other where every build has both', () => {
  // Each build loads its own two springs.
  const parts = [shaft, piece('s0', 'spring', 12), piece('s1', 'spring', -12), piece('t0', 'spring', 12), piece('t1', 'spring', -12)];
  for (const first of [false, true]) assert.deepEqual(loaded(parts, [['s0', 't0'], ['s1', 't1']], [only('small', 's0', 's1'), only('large', 't0', 't1')], first).map(({ plan, span }) => [plan, span]), [[{ s0: [0, null], s1: [500, null] }, 1000], [{ t0: [0, null], t1: [500, null] }, 1000]]);
  const three = [long, piece('s0', 'spring', 12), piece('s1', 'spring', 16), piece('s2', 'spring', -12)];
  assert.deepEqual(loaded(three, [['s0', 's1'], ['s2']], [only('all', 's0', 's1', 's2')], true).map(({ plan, span }) => [plan, span]), [[{ s0: [0, null], s1: [500, null], s2: [1000, null] }, 1500]], 'each waits where it is checked');
});

test('different parts on the two ends go in at once', () => {
  const parts = [shaft, piece('s0', 'spring', 12), piece('s1', 'spring', -12), piece('w0', 'washer', 12), piece('w1', 'shim', -12)];
  assert.deepEqual(loaded(parts, [['s0', 'w0'], ['s1', 'w1']], [only('springs', 's0', 's1'), only('different', 'w0', 'w1')], true).map(({ plan, span }) => [plan, span]), [[{ s0: [0, null], s1: [500, null] }, 1000], [{ w0: [0, ALONE], w1: [0, ALONE] }, 500]]);
});

test('springs one build lacks go in at once, each end a line of its own', () => {
  const springs = [shaft, piece('s0', 'spring', 12), piece('s1', 'spring', -12)];
  for (const first of [false, true]) assert.deepEqual(loaded(springs, [['s0'], ['s1']], [only('both', 's0', 's1'), only('one', 's1')], first).map(({ plan, span }) => [plan, span]), [[{ s0: [0, ALONE], s1: [0, ALONE] }, 500], [{ s1: [0, ALONE] }, 500]]);
  // Two springs above and one below, in one build without the one below or with only the first above.
  const three = [long, piece('s0', 'spring', 12), piece('s1', 'spring', 16), piece('s2', 'spring', -12)];
  for (const [one, other] of [[['s0', 's1', 's2'], ['s0', 's1']], [['s0', 's2'], ['s0', 's1']]] as const) {
    const [a, b] = loaded(three, [['s0', 's1'], ['s2']], [only('a', ...one), only('b', ...other)], true);
    assert.deepEqual([b?.plan['s1'], a?.plan['s2']?.[0]], [[500, [1, 12, true]], 0], 'the second spring waits behind the first, the one below goes in at once');
  }
});
