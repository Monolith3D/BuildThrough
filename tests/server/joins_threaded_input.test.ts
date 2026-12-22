// A part with no head that its author says is threaded onto another part: it turns onto that part and no other.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { must } from '../../server/checked.ts';
import type { Catalog } from '../../server/joins/engine.ts';
import { testing } from '../../server/joins/geometry.ts';
import { emptyGraph, normalizeJoin, type Problem } from '../../server/joins/model.ts';
import type { Occurrence } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { box, design, type Json, place, played, sampleOf } from './joins_boxes.support.ts';

const screwIn = { kind: 'screw', dir: '+z', distance: 120 };
/** A nut threaded onto a shaft, with a second shaft beside it, and what is refused or warned about it. */
function threaded(changes: Json = {}, { shift = 0, second = 50, fact = null, later = [] }: { shift?: number; second?: number; fact?: Occurrence['fastener']; later?: Json[] } = {}) {
  const project = design([box('shaft', 'shaft', 0, 100, [8, 8, 200]), box('nut', 'nut', shift, 106, [24, 12, 12]), box('other', 'other', second, 100, [8, 8, 200])]), graph = emptyGraph('boxes'), shape: Problem[] = [];
  must(project.occ.get('nut'), 'nut').fastener = fact;
  graph.joins = [{ id: 'fit', verb: 'join', base: { result: 'rest' }, inputs: [{ part: 'nut', threadedOnto: 'shaft', how: screwIn, ...changes }] }, ...later].flatMap(join => normalizeJoin(join, shape) ?? []);
  const model = buildModel(project, graph), found = [...shape, ...model.problems, ...sampleOf(model).problems], of = (warning: boolean): string[] => found.filter(p => !!p.warning === warning).map(p => p.code);
  return { project, model, refused: of(false), warned: of(true) };
}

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
