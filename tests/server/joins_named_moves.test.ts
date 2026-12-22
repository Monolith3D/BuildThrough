// Moves whose parts are named one by one, and parts that go on after the screw they belong to.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BuildPage } from '../../core/guide.ts';
import { placed } from '../../server/joins/camera_check.ts';
import { normalizeJoin } from '../../server/joins/model.ts';
import type { Vec3 } from '../../server/joins/vec.ts';
import { presentationProblems } from '../../server/joins/views.ts';
import { blocking, box, connect, design, graphOf, type Json, modelOf, pageOf, place, played, round, went } from './joins_boxes.support.ts';

const join = (id: string, base: Json, inputs: Json[], more: Json = {}): Json => ({ id, chapter: 'Bench', base, inputs, ...more });
const on = (id: string): Json => ({ part: { occ: [id] } });
const corners: Vec3[] = [[0, 0, 0], [10, 0, 0], [0, 10, 0], [0, 0, 10]];
const standsAt = (page: BuildPage, id: string): number[][] => placed(corners, page.end(`occ|${id}`)).map(round);

test('one move names each of its parts, and only the screw among them turns as it backs out', () => {
  const project = design([box('frame', 'frame', 0, -10, [40, 40, 10]), box('clamp', 'clamp', 0, 0, [20, 20, 4]), { ...box('screw', 'M3 screw', 0, 1, [3, 3, 12]), head: [0, 0, 1] }]);
  const loosen = { id: 'loosen', verb: 'actuate', chapter: 'Bench', base: { result: 'fit' }, parts: [{ occ: ['clamp'] }, { occ: ['screw'] }], motion: { kind: 'translate', dir: '+z', distance: 1 } };
  const joins = [join('fit', on('frame'), [{ ...on('clamp'), how: place('+z', 20) }, { ...on('screw'), how: { kind: 'screw', distance: 20 } }]), loosen], labels = { 0: 'Belt clamp', 1: 'Clamp screw' };
  const page = pageOf(played(modelOf(project, joins, { loosen: { title: 'Loosen', labels } })), 'js_loosen'), [clamp, screw] = ['clamp', 'screw'].map(id => page.movesOf(`occ|${id}`)[0]);
  assert.deepEqual([clamp?.name, screw?.name, clamp?.how.screw, screw?.how.screw], ['Belt clamp', 'Clamp screw', undefined, true]);
  assert.notEqual(clamp?.cart, screw?.cart);
  assert.deepEqual([went(page, 'clamp')[1], went(page, 'screw')[1]], [[0, 0, 1], [0, 0, 1]]);
  const said = (names: Json): string[] => presentationProblems(graphOf(joins, { loosen: { title: 'Loosen', labels: names } })).map(p => p.code);
  assert.deepEqual([said(labels).includes('BAD_SHAPE'), said({ 2: 'Nothing' }).includes('BAD_SHAPE')], [false, true], 'a label names a part the move has');
});

test('a direction in the own frame of a part moves its turned twin the other way in the same step', () => {
  const project = design([box('frame', 'frame', 0, -10, [80, 80, 10]), box('right', 'slider', 20), box('left', 'slider', -20)]), left = project.occ.get('left');
  if (left) left.world = [[-1, 0, 0, -20], [0, -1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  const page = pageOf(played(modelOf(project, [join('fit', on('frame'), ['right', 'left'].map(id => ({ ...on(id), how: place('+z', 20) }))),
    { id: 'pull', verb: 'actuate', chapter: 'Bench', base: { result: 'fit' }, parts: [{ occ: ['right'] }, { occ: ['left'] }], motion: { kind: 'translate', dir: 'part:+x', through: { occ: ['right', 'left'] }, distance: 5 } }])), 'js_pull');
  assert.deepEqual([went(page, 'right')[1], went(page, 'left')[1]], [[5, 0, 0], [-5, 0, 0]]);
});

test('a washer and a nut may go on after their screw, a nut without its thread or a washer after its nut may not', () => {
  const project = connect(design([box('frame', 'frame', 0, 0, [40, 40, 10]), { ...box('screw', 'M3 screw', 0, -2, [3, 3, 24]), head: [0, 0, 1] }, box('washer', 'washer', 0, -6, [7, 7, 1]), box('nut', 'nut', 0, -8, [6, 6, 3])]),
    { kind: 'fastens', roles: { screw: 'fastener', frame: 'clamped', washer: 'clamped', nut: 'threaded-into' } });
  const drive = join('drive', on('frame'), [{ ...on('screw'), how: { kind: 'screw', distance: 30 } }]), washer = { ...on('washer'), how: place('-z', 15) }, nut = { ...on('nut'), how: { kind: 'screw', dir: '-z', distance: 15 }, threadedOnto: { occ: ['screw'] } };
  const orders = (...joins: Json[]): boolean => blocking(modelOf(project, [drive, ...joins])).some(found => found.startsWith('CONNECTION_ORDER'));
  assert.equal(orders(join('close', { result: 'drive' }, [washer, nut])), false);
  assert.equal(orders(join('close', { result: 'drive' }, [washer, { ...on('nut'), how: place('-z', 15) }])), true);
  assert.equal(orders(join('close', { result: 'drive' }, [nut]), join('late', { result: 'close' }, [washer])), true);
});

test('a unit built turned over and turned back stands upright once it is installed, with what was added in between', () => {
  const project = design([box('frame', 'frame', 0, -30, [80, 80, 10]), box('plate', 'plate', 0, 0, [20, 20, 4]), box('spacer', 'spacer', 0, -5, [6, 6, 6]), box('cap', 'cap', 0, 5, [6, 6, 6]), box('cover', 'cover', 30, -20, [8, 8, 4])]);
  const pivot = { part: { occ: ['plate'] }, point: [0, 0, 0] };
  for (const added of [false, true]) {
    const guide = played(modelOf(project, [
      join('bench', on('plate'), [{ ...on('spacer'), how: place('-z', 20) }], { workingFrame: { axis: '+x', pivot, angle: 180 } }), { id: 'over', verb: 'actuate', chapter: 'Bench', base: { result: 'bench' }, motion: { kind: 'turn', axis: '+x', pivot, angle: 180 } },
      ...(added ? [join('add', { result: 'over' }, [{ ...on('cap'), how: place('+z', 20) }])] : []), join('install', on('frame'), [{ result: added ? 'add' : 'over', how: place('+z', 40) }]), join('next', { result: 'install' }, [{ ...on('cover'), how: place('+z', 20) }]),
    ]));
    for (const id of ['plate', 'spacer', ...(added ? ['cap'] : [])]) assert.deepEqual(standsAt(pageOf(guide, 'js_next'), id), corners, id);
  }
});

test('a part short of its seat in a unit built turned over is pushed home from where it stopped', () => {
  const project = design([box('pin', 'pin', 0, 0, [2, 2, 30]), box('pulley', 'pulley', 0, 0, [8, 8, 6])]);
  const guide = played(modelOf(project, [join('bench', on('pin'), [{ ...on('pulley'), how: place('-z', 25), short: 2 }], { workingFrame: { axis: '+x', pivot: { part: { occ: ['pin'] }, point: [0, 0, 0] }, angle: 180 } }), { id: 'align', verb: 'push', chapter: 'Bench', base: { result: 'bench' }, parts: [{ occ: ['pulley'] }] }]));
  assert.deepEqual([went(pageOf(guide, 'js_bench'), 'pulley')[1], ...went(pageOf(guide, 'js_align'), 'pulley')].map(at => at[2]), [2, 2, 0]);
});

test('a screw named alone is no reason to split a move', () => { assert.ok(normalizeJoin({ id: 'lift', verb: 'actuate', base: { result: 'fit' }, parts: [{ occ: ['clamp', 'screw'] }], motion: { kind: 'translate', dir: '+z', distance: 1 } }, [])); });
