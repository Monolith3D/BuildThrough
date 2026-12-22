// A screw that stands out of its thread in a unit that itself stops short of its seat and is pushed home later.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sub, type Vec3 } from '../../server/joins/vec.ts';
import { blocking, box, codes, connect, design, type Json, modelOf, type Part, pageOf, place, played, round, sampleOf, went } from './joins_boxes.support.ts';

const plated = design([box('body', 'body', 0, 0, [20, 20, 10]), { ...box('screw', 'screw', 0, -3, [2, 2, 2]), head: [0, 0, -1] }, box('frame', 'frame', 0, -30, [100, 100, 10])]);
const tighten = (result: string): Json => ({ id: 'tighten', verb: 'retighten', base: { result }, parts: [{ occ: ['screw'] }], distance: 2.5 });
const push: Json = { id: 'push', verb: 'push', base: { result: 'install' }, parts: [{ occ: ['body'] }] }, onFrame = { part: { occ: ['frame'] } }, HOME: Vec3 = [0, 0, 0], OUT: Vec3 = [0, 0, -2.5];

for (const held of [true, false]) test(`a unit pushed home carries a screw that was ${held ? 'put in held' : 'backed out'} where it stands`, () => {
  const model = modelOf(plated, [
    { id: 'prepare', base: { part: { occ: ['body'] } }, inputs: [{ part: { occ: ['screw'] }, how: { kind: held ? 'place' : 'screw', dir: '-z', distance: 40 }, ...(held ? { held } : {}) }] },
    ...(held ? [] : [{ id: 'loosen', verb: 'unscrew', base: { result: 'prepare' }, parts: [{ occ: ['screw'] }], distance: 2.5 }]),
    { id: 'install', base: onFrame, inputs: [{ result: held ? 'prepare' : 'loosen', how: place('+z', 40), short: 10 }] }, push, tighten('push'),
  ]), guide = played(model);
  for (const id of ['js_install', 'js_push']) { const page = pageOf(guide, id), screw = went(page, 'screw'), body = went(page, 'body'); assert.deepEqual([0, 1].map(end => sub(screw[end] as Vec3, body[end] as Vec3)), [OUT, OUT], id); assert.ok(page.movesOf('occ|screw').every(move => !move.how.screw), 'a push drives no screw'); }
  assert.deepEqual([went(pageOf(guide, 'js_push'), 'body'), went(pageOf(guide, 'js_tighten'), 'screw')], [[[0, 0, 10], HOME], [OUT, HOME]]);
});

test('a single part pushed home goes home, and a seated screw still cannot be tightened', () => {
  const model = modelOf(plated, [{ id: 'install', base: onFrame, inputs: [{ part: { occ: ['body'] }, how: place('+z', 40), short: 10 }, { part: { occ: ['screw'] }, how: { kind: 'screw', dir: '-z', distance: 40 } }] }, push, tighten('push')]);
  assert.deepEqual(round(sampleOf(model).operations.get('push')?.find(op => op.movers.includes('body'))?.end.offset ?? []), HOME);
  assert.ok(blocking(model).includes('NOT_LOOSE tighten'));
});

test('a screw put into a clamp that is short of its seat goes in where the clamp is, rides it home and is driven once', () => {
  const parts: Part[] = [box('carriage', 'carriage', 0, 0, [20, 20, 6]), box('clamp', 'clamp', 0, -5, [10, 10, 4]), { ...box('screw', 'screw', 0, 5, [2, 2, 2]), head: [0, 0, 1] }, { ...box('frame', 'frame', 60, 0, [30, 30, 6]) }];
  const project = connect(design(parts), { kind: 'fastens', roles: { screw: 'fastener', carriage: 'clamped', clamp: 'threaded-into' } });
  const joins = (moving: string[]): Json[] => [
    { id: 'fit', base: { part: { occ: ['carriage'] } }, inputs: [{ part: { occ: ['clamp'] }, how: place('+y', 20), short: 2 }, { part: { occ: ['screw'] }, how: place('+z', 20), held: true }] },
    { id: 'tension', verb: 'actuate', base: { result: 'fit' }, parts: [{ occ: moving }], motion: { kind: 'translate', dir: '-y', distance: 2 } }, tighten('tension'),
  ];
  const model = modelOf(project, joins(['clamp', 'screw'])), guide = played(model);
  assert.deepEqual([went(pageOf(guide, 'js_fit_b2'), 'screw')[1], went(pageOf(guide, 'js_tension'), 'screw'), went(pageOf(guide, 'js_tighten'), 'screw')], [[0, 2, 2.5], [[0, 2, 2.5], [0, 0, 2.5]], [[0, 0, 2.5], HOME]]);
  assert.match(sampleOf(modelOf(project, joins(['clamp']))).problems.map(p => p.message).join(), /screw is joined onto what tension moves/);
  assert.deepEqual(codes(sampleOf(modelOf(project, [...joins(['clamp', 'screw']), { id: 'transport', base: onFrame, inputs: [{ result: 'tighten', how: place('+z', 40) }] }])).problems.filter(p => !p.warning)), [], 'once home it is no longer short when the unit is carried on');
});
