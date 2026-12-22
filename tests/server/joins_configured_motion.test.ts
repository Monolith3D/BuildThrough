// A move with a condition: played in the builds it is for, passed over in the others, each left as its own work left it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkInvariants } from '../../server/joins/invariants.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import { bare, box, codes, design, modelOf, type Part, pageOf, place, played, sampleOf, went } from './joins_boxes.support.ts';

const parts: Part[] = [{ id: 'frame', name: 'Frame', at: [0, 100, 0], size: [100, 10, 10] }, box('plate', 'Plate', 0, 0, [20, 20, 2]), box('nut', 'Nut', 0, 6, [4, 4, 2])];
const project = design(parts, ['on', 'off'].map(addon => ({ params: { addon }, parts: parts.map(p => p.id) })));
const moved = (when: Record<string, string[]>, returns = true): GraphModel => modelOf(project, [
  { id: 'unit', chapter: 'Prepare', base: { part: { name: 'Plate' } }, inputs: [{ part: { name: 'Nut' }, how: place('+z', 10) }] },
  { id: 'move', verb: 'actuate', chapter: 'Prepare', base: { result: 'unit' }, motion: { kind: 'translate', dir: '+y', distance: 10, when }, returns },
  { id: 'fit', chapter: 'Install', base: { result: 'rest' }, inputs: [{ result: 'move', how: place('+y', 30) }] },
]);

test('a build the condition leaves out has no page of the move, and hands the whole unit on', () => {
  const model = moved({ addon: ['on'] });
  for (const label of ['on', 'off']) {
    const guide = played(model, label);
    assert.deepEqual([guide.find('js_move') !== null, bare(guide.find('js_fit')?.moving ?? [])], [label === 'on', ['nut', 'plate']]);
    assert.deepEqual(bare(sampleOf(model, label).nodes.get('move')?.instances[0]?.partsAfter ?? []), ['nut', 'plate']);
  }
  assert.deepEqual(checkInvariants(model, model.graph).violations.filter(v => v.code === 'STEP_MISSING'), []);
});

test('a unit that stays where it was moved stays there only in the builds that move it', () => {
  const model = moved({ addon: ['on'] }, false);
  const plate = (label: string, id: string): unknown => went(pageOf(played(model, label), id), 'plate');
  assert.deepEqual([plate('on', 'js_unit'), plate('on', 'js_move')], [[[0, 20, 0], [0, 20, 0]], [[0, 20, 0], [0, 30, 0]]], 'built short of where it is moved to');
  assert.deepEqual([plate('off', 'js_unit'), plate('off', 'js_fit')], [[[0, 30, 0], [0, 30, 0]], [[0, 30, 0], [0, 0, 0]]], 'built where its installation begins');
});

test('a condition reads patterns, and an axis the project does not have is refused', () => {
  assert.ok(['on', 'off'].every(label => played(moved({ addon: ['o*'] }), label).find('js_move')));
  assert.ok(codes(sampleOf(moved({ unknown: ['on'] })).problems).some(code => code.startsWith('UNKNOWN_CONDITION_AXIS')));
});
