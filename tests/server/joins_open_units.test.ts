// A guide may keep its units open in the parts list until they have gone into another unit.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizePresentation, type Problem } from '../../server/joins/model.ts';
import { box, design, guideOf, type Json, modelOf, place, played } from './joins_boxes.support.ts';

const ids = ['frame', 'bolt', 'plate', 'pin', 'cap'], project = design(ids.map((id, i) => box(id, id, i * 30, 0, [4, 4, 4])));
const unit = (id: string, name: string, base: Json, input: Json): Json => ({ id, name, base, inputs: [{ ...input, how: place('+z', 20) }] }), part = (id: string): Json => ({ part: { occ: [id] } });
const joins = [unit('plate_pin', 'Plate assembly', part('plate'), part('pin')), unit('frame_bolt', 'Frame assembly', part('frame'), part('bolt')), unit('fit_plate', 'Frame assembly', { result: 'frame_bolt' }, { result: 'plate_pin' }), unit('fit_cap', 'Frame assembly', { result: 'fit_plate' }, part('cap'))];

test('open units stay open, each inside the unit it went into from that step on', () => {
  const model = modelOf(project, joins), closed = played(model);
  model.graph.presentation.openUnits = true;
  const open = played(model), cartsOf = (guide: typeof open): unknown[] => guide.pages.map(page => { const carts = guide.carts(page); return carts.map(cart => [cart.name, cart.open, carts.find(own => own.id === cart.inside)?.name ?? null]); });
  const wanted = (state: boolean): unknown[] => [[['Plate assembly', state, null]], [['Plate assembly', state, null], ['Frame assembly', state, null]], ...[0, 1].map(() => [['Plate assembly', state, 'Frame assembly'], ['Frame assembly', state, null]])];
  assert.deepEqual([cartsOf(open), cartsOf(closed)], [wanted(true), wanted(false)]);
  const problems: Problem[] = [];
  assert.deepEqual([normalizePresentation({ openUnits: 'yes' }, problems), problems.map(p => p.code)], [{}, ['BAD_SHAPE']]);
});

test('looking at the parts first leaves the units built from them their names', () => {
  assert.deepEqual(guideOf(modelOf(project, [{ id: 'look', verb: 'inspect', parts: [{ occ: ids }] }, ...joins])).guide.carts.map(cart => cart.name).sort(), ['Frame assembly', 'Plate assembly']);
});
