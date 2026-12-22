// The units a guide names: where each is worked on, and the cart that lists its parts from page to page.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BuildGuide } from '../../core/guide.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import { all, bare, box, type Config, connect, design, type Json, modelOf, type Part, pageOf, place, played, sampleOf } from './joins_boxes.support.ts';
import { openAt } from './opened_guide.support.ts';

const unit = (id: string, base: string, part: string, more: Json = {}): Json => ({ id, chapter: 'Build', base: { part: { occ: [base] } }, inputs: [{ part: { occ: [part] }, how: place('+z', 20) }], ...more });
const flat = { face: 'BOTTOM', reason: 'It lies on its flat back' };
/** The carts of a page by name, each with its parts and the cart it is in. */
const cartsOn = (guide: BuildGuide, id: string): [string, string[], string | null][] => { const carts = guide.carts(pageOf(guide, id)); return carts.map(cart => [cart.name, bare(cart.parts), carts.find(own => own.id === cart.inside)?.name ?? null]); };

test('a unit declared to rest on a face is worked on the bench though nothing installs it, and set aside for the next', () => {
  const parts = [box('mount', 'mount', 0, 0, [20, 20, 10]), box('switch', 'switch', 0, 7, [6, 6, 4]), box('skirt', 'skirt', 100, 0, [40, 20, 10]), box('logo', 'logo', 100, 7, [10, 10, 4])];
  const model = modelOf(design(parts), [unit('endstop', 'mount', 'switch', { rests: flat }), unit('logo', 'skirt', 'logo', { rests: flat })]), kindOf = (own: GraphModel, id: string): string | undefined => sampleOf(own).frames.get(id)?.kind;
  assert.deepEqual([kindOf(model, 'endstop#0'), kindOf(model, 'logo#0'), kindOf(modelOf(design(parts), [unit('endstop', 'mount', 'switch')]), 'endstop#0')], ['bench', 'bench', 'seat']);
  assert.deepEqual(played(model).pages.map(page => bare(page.shows)), [['mount', 'switch'], ['logo', 'skirt']]);
});

test('a unit set aside on the bench holds nothing for the next one', () => {
  const parts: Part[] = [box('nut', 'nut', 0, 7, [6, 6, 4]), box('washer', 'washer', 0, 10, [6, 6, 2]), box('plate', 'plate', 0, 0, [20, 20, 10]), { ...box('screw', 'screw', 0, 7, [3, 3, 14]), head: [0, 0, 1] }];
  const project = connect(design(parts), { kind: 'bolted', roles: { screw: 'fastener', nut: 'threaded-into', plate: 'clamped' } });
  for (const aside of [{ rests: flat }, { workingFrame: { axis: '+z', angle: 0, pivot: { part: { occ: ['nut'] }, at: [0.5, 0.5, 0.5] } } }]) {
    const model = modelOf(project, [unit('washered', 'nut', 'washer', aside), { ...unit('screwed', 'plate', 'screw', { rests: flat }), inputs: [{ part: { occ: ['screw'] }, how: { kind: 'screw', distance: 20 } }] }]);
    assert.deepEqual(sampleOf(model).problems.filter(p => p.code === 'CONNECTION_ORDER').map(p => p.join), ['screwed'], 'the nut the screw goes into is not there');
  }
});

const doorParts = [box('straight', 'straight', 0, 0, [100, 20, 10]), box('vhb', 'vhb', 0, 5.5, [100, 20, 1]), box('hinge', 'hinge', 200, 0, [20, 20, 10]), box('pin', 'pin', 200, 10, [4, 4, 10])];

test('a unit installed whole is listed inside the unit it joins', () => {
  const guide = played(modelOf(design(doorParts), [unit('hinge', 'hinge', 'pin', { name: 'Hinge C' }), unit('door', 'straight', 'vhb', { name: 'Left door' }), { id: 'fit', chapter: 'Build', base: { result: 'door' }, inputs: [{ result: 'hinge', how: place('+z', 30) }] }]));
  assert.deepEqual(cartsOn(guide, 'js_door'), [['Hinge C', ['hinge', 'pin'], null], ['Left door', ['straight', 'vhb'], null]]);
  assert.deepEqual(cartsOn(guide, 'js_fit'), [['Hinge C', ['hinge', 'pin'], 'Left door'], ['Left door', ['hinge', 'pin', 'straight', 'vhb'], null]]);
});

test('a unit without a name is no cart, and names that differ by a sign stay two', () => {
  const guide = played(modelOf(design(doorParts), [{ id: 'fixture', verb: 'given', chapter: 'Build', parts: [{ occ: ['straight'] }] }, unit('pinned', 'hinge', 'pin'),
    { id: 'frame', name: 'Frame', chapter: 'Build', base: { result: 'fixture' }, inputs: [{ result: 'pinned', how: place('+z', 30) }] }, { id: 'host', name: 'Host', chapter: 'Build', base: { part: { occ: ['vhb'] } }, inputs: [{ result: 'frame', how: place('+z', 30) }] }]));
  assert.deepEqual(guide.guide.carts.map(cart => cart.name).filter(name => !['Frame', 'Host'].includes(name ?? '')), []);
  const twins = played(modelOf(design(doorParts), [unit('side-a', 'straight', 'vhb', { name: 'Side A' }), unit('side_a', 'hinge', 'pin', { name: 'Side B' })]));
  assert.equal(new Set(twins.guide.carts.map(cart => cart.id)).size, 2);
});

test('each repeated unit has its own cart with its own parts, in every build', () => {
  const parts = [box('sheet', 'sheet', 100, -7, [300, 40, 4]), ...[0, 1, 2].flatMap(i => [box(`corner${i}`, 'corner', i * 100), box(`insert${i}`, 'insert', i * 100, 6, [4, 4, 2])]), box('label', 'label', 250, -4.5, [10, 10, 1])];
  const joins: Json[] = [{ id: 'prep', name: 'Rear corner', chapter: 'Rear', base: { part: { name: 'corner' } }, inputs: [{ part: { name: 'insert' }, how: place('+z', 10) }] },
    { id: 'rear', name: 'Rear panel', chapter: 'Rear', base: { part: { occ: ['sheet'] } }, inputs: [{ result: 'prep', how: place('+z', 30) }] }, { id: 'label', chapter: 'Rear', base: { result: 'rear' }, inputs: [{ part: { occ: ['label'] }, how: place('+z', 10) }] }];
  const configs: Config[] = [{ params: { label: 'yes' }, parts: parts.map(p => p.id) }, { params: { label: 'no' }, parts: parts.map(p => p.id).filter(id => id !== 'label') }];
  const model = modelOf(design(parts, configs), joins), corners = [0, 1, 2].map(i => [`corner${i}`, `insert${i}`]);
  for (const label of ['yes', 'no']) {
    const guide = played(model, label), last = cartsOn(guide, guide.pages.at(-1)?.id ?? '');
    assert.deepEqual(last.filter(([name]) => name === 'Rear corner'), corners.map(own => ['Rear corner', own, 'Rear panel']));
    assert.deepEqual(cartsOn(guide, 'js_rear').find(([name]) => name === 'Rear panel')?.[1], [...corners.flat(), 'sheet'].sort());
  }
  // Without the first corner the second is the first one taught: its cart still holds that corner's parts and no other's.
  const fewer = modelOf(design(parts, [configs[0] as Config, { params: { label: 'two' }, parts: parts.map(p => p.id).filter(id => !id.endsWith('0')) }]), joins), two = openAt(compileGraph(fewer).guide, fewer, 'two');
  assert.deepEqual(cartsOn(two, two.pages.at(-1)?.id ?? '').filter(([name, own]) => name === 'Rear corner' && own.length).map(([, own]) => own), corners.slice(1));
});

test('a temporary tool is no part of the unit it stands in', () => {
  const parts = [0, 1].flatMap(i => [box(`block${i}`, 'block', 30 + i * 200, 10, [20, 20, 20]), box(`pin${i}`, 'pin', i * 200, 10, [4, 4, 20]), box(`ring${i}`, 'ring', i * 200, 30, [10, 10, 2])]);
  const each = (id: string, base: Json, name: string, how: Json, more: Json = {}): Json => ({ id, chapter: 'Build', base, inputs: [{ part: { name }, how }], ...more });
  const guide = played(modelOf(design(parts, all(parts)), [each('guide', { part: { name: 'block' } }, 'pin', place('-z', 40), { name: 'Guided block', verb: 'tool' }), each('ring', { result: 'guide' }, 'ring', place('+z', 10)), each('push', { result: 'ring' }, 'pin', place('+z', 25))]));
  assert.deepEqual(['js_guide', 'js_ring', 'js_push'].map(id => cartsOn(guide, id)[0]?.[1]), [['block0'], ['block0', 'ring0'], ['block0', 'pin0', 'ring0']]);
});
