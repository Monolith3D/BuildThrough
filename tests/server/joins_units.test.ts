// The units a guide names and the moves of their parts: where each is worked on, the cart that lists its parts, and where a move starts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type BuildGuide, BuildPage } from '../../core/guide.ts';
import { placeAt } from '../../core/motion.ts';
import { placed } from '../../server/joins/camera_check.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { normalizeJoin, normalizePresentation } from '../../server/joins/model.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import type { Vec3 } from '../../server/joins/vec.ts';
import { presentationProblems } from '../../server/joins/views.ts';
import { all, bare, blocking, box, type Config, connect, design, graphOf, type Json, modelOf, pageOf, type Part, place, played, round, sampleOf, went } from './joins_boxes.support.ts';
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

test('a unit fitted into one without a name is inside that one, which has no name and is no row', () => {
  const guide = played(modelOf(design(doorParts), [unit('hinge', 'hinge', 'pin', { name: 'Hinge C' }), unit('door', 'straight', 'vhb'), { id: 'fit', chapter: 'Build', base: { result: 'door' }, inputs: [{ result: 'hinge', how: place('+z', 30) }] }]));
  const on = (id: string) => guide.carts(pageOf(guide, id)).map(({ unit: named, parts, inside }) => [named, bare(parts), inside]), door = guide.guide.carts.find(cart => !cart.unit);
  assert.deepEqual(on('js_door'), [[true, ['hinge', 'pin'], null], [false, ['straight', 'vhb'], null]]);
  assert.deepEqual(on('js_fit'), [[true, ['hinge', 'pin'], door?.id], [false, ['hinge', 'pin', 'straight', 'vhb'], null]]);
  assert.equal(door?.name, undefined);
});

test('a unit is inside the next one from the page it goes in on, not from the first page of that step', () => {
  const parts = [...doorParts, box('knob', 'knob', 50, 8, [4, 4, 4])], place20 = place('+z', 20);
  const fit = { id: 'fit', chapter: 'Build', base: { result: 'door' }, inputs: [{ part: { occ: ['knob'] }, how: place20 }, { result: 'hinge', how: place20 }] };
  const guide = played(modelOf(design(parts), [unit('hinge', 'hinge', 'pin', { name: 'Hinge C' }), unit('door', 'straight', 'vhb', { name: 'Left door' }), fit], { fit: { title: 'Fit', teaching: { batches: [[0], [1]] } } }));
  assert.deepEqual(guide.pages.filter(page => page.id.startsWith('js_fit')).map(page => [bare(page.moving), cartsOn(guide, page.id).find(([name]) => name === 'Hinge C')?.[2]]), [[['knob'], null], [['hinge', 'pin'], 'Left door']]);
});

const leaves = ['l', 'r'].flatMap((side, i) => [box('leaf_' + side, 'leaf', i * 100 - 50, 20, [10, 10, 4]), box('pin_' + side, 'pin', i * 100 - 50, 24, [4, 4, 4])]);
const hinges: Json = { id: 'hinge', name: 'Hinge', chapter: 'Build', base: { part: { name: 'leaf' } }, inputs: [{ part: { name: 'pin' }, how: place('+z', 10) }] };
const hinge = (side: string): Json => ({ result: 'hinge', origin: { occ: ['leaf_' + side] }, how: place('+z', 30) }), loose = (id: string): Json => ({ part: { occ: [id] }, how: place('+z', 20) });
const onto = (id: string, base: Json, ...inputs: Json[]): Json => ({ id, name: 'Frame', chapter: 'Build', base, inputs });
/** The pages of a guide, also those this build does not play, after which the hinge of this side is in another cart. */
const hingeIn = (model: GraphModel, label: string, side: string): string[] => { const guide = openAt(compileGraph(model).guide, model, label); return guide.guide.pages.filter(page => guide.carts(new BuildPage(guide, page, -1)).find(cart => bare(cart.parts).join() === `leaf_${side},pin_${side}`)?.inside).map(page => page.id); };
const sided = (parts: Part[], joins: Json[], steps: Json = {}): GraphModel => { const ids = parts.map(({ id }) => id); return modelOf(design(parts, [{ params: { sides: 'both' }, parts: ids }, { params: { sides: 'right' }, parts: ids.filter(id => !id.endsWith('_l')) }]), joins, steps); };

test('a unit is inside the next one only from the page it goes in on in its own build', () => {
  const parts = [box('rail', 'rail', 0, 0, [300, 20, 10]), box('cap', 'cap', 140, 10, [6, 6, 6]), box('knob', 'knob', 0, 10, [6, 6, 6]), box('stop', 'stop', -140, 10, [6, 6, 6]), ...leaves], batches = { teaching: { batches: [[0], [1]] } };
  const frame = onto('frame', { part: { occ: ['rail'] } }, loose('cap'));
  const apart = sided(parts, [hinges, frame, onto('left', { result: 'frame' }, hinge('l')), onto('knob', { result: 'left' }, loose('knob')), onto('right', { result: 'knob' }, loose('stop'), hinge('r'))], { right: { title: 'Right', ...batches } });
  assert.deepEqual([hingeIn(apart, 'both', 'l'), hingeIn(apart, 'right', 'r')], [['js_left', 'js_knob', 'js_right', 'js_right_b2'], ['js_right_b2']], 'the other build fits a hinge of this number before');
  const once = sided(parts, [hinges, frame, onto('fit', { result: 'frame' }, hinge('l'), hinge('r'), loose('stop')), onto('knob', { result: 'fit' }, loose('knob'))], { fit: { title: 'Fit', teaching: { batches: [[0], [2], [1]] } } });
  assert.deepEqual([hingeIn(once, 'both', 'l'), hingeIn(once, 'both', 'r'), hingeIn(once, 'right', 'r')], [['js_fit', 'js_fit_b2', 'js_fit_b3', 'js_knob'], ['js_fit_b2', 'js_fit_b3', 'js_knob'], ['js_fit_b2', 'js_fit_b3', 'js_knob']]);
});

test('a unit goes into another one in each build, and is inside the one it has there', () => {
  const parts = [...['l', 'r'].flatMap((side, i) => [box('rail_' + side, 'rail', i * 100 - 50, 0, [40, 20, 10]), box('cap_' + side, 'cap', i * 100 - 40, 8, [6, 6, 6])]), ...leaves], own = (side: string): string[] => parts.map(({ id }) => id).filter(id => id.includes('rail') || id.includes('cap') || id.endsWith(side));
  const model = modelOf(design(parts, ['l', 'r'].map(side => ({ params: { side }, parts: own('_' + side) }))), [hinges, { id: 'frame', name: 'Frame', chapter: 'Build', base: { part: { name: 'rail' } }, inputs: [{ part: { name: 'cap' }, how: place('+z', 10) }] }, { id: 'fit', name: 'Frame', chapter: 'Build', base: { result: 'frame' }, inputs: [{ result: 'hinge', how: place('+z', 30) }] }]);
  assert.deepEqual(['l', 'r'].map(side => hingeIn(model, side, side)), [['js_fit', 'js_fit_2'], ['js_fit_2']]);
});

// It is one row on the pages that go on with the same step, never its loose parts again for a moment.
test('a unit that goes in over several pages is inside the next one from the first of them', () => {
  const quarter = (part: string): Json => ({ axis: '+z', angle: 90, pivot: { part: { occ: [part] }, at: [0.5, 0.5, 0.5] } });
  const guide = played(modelOf(design([box('carrier', 'carrier', 0, 0, [200, 200, 20]), box('hub', 'hub', 0, 0, [20, 20, 10]), box('pin', 'pin', 80, 0, [4, 4, 12])]), [
    { id: 'prep', name: 'Hub', chapter: 'Bench', base: { part: { occ: ['hub'] } }, workingFrame: { offset: [15, 0, 0], ...quarter('hub') }, inputs: [{ part: { occ: ['pin'] }, how: place('+z', 15) }] },
    { id: 'install', name: 'Carrier', chapter: 'Bench', base: { part: { occ: ['carrier'] } }, workingFrame: quarter('carrier'), inputs: [{ result: 'prep', how: { ...place('+z', 40), open: { axis: '+z', angle: 45, through: { occ: ['pin'] } } } }] },
  ]));
  assert.deepEqual(guide.pages.map(page => [page.id, cartsOn(guide, page.id)[0]?.[2]]), [['js_prep', null], ['js_install', 'Carrier'], ['js_install_b2', 'Carrier'], ['js_install_b3', 'Carrier'], ['js_install_b4', 'Carrier']]);
});

test('looking at the parts first leaves the units built from them their names', () => {
  const guide = played(modelOf(design(doorParts), [{ id: 'look', verb: 'inspect', chapter: 'Build', parts: [{ occ: doorParts.map(({ id }) => id) }] }, unit('hinge', 'hinge', 'pin', { name: 'Hinge C' }), unit('door', 'straight', 'vhb', { name: 'Left door' })]));
  assert.deepEqual(guide.guide.carts.map(cart => cart.name).sort(), ['Hinge C', 'Left door']);
});

test('a unit without a name that no named unit goes into is no cart, and names that differ by a sign stay two', () => {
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

// Units that are moved on while they stand turned or away from their seat: each move starts where the one before it ended.
const corners: Vec3[] = [[0, 0, 0], [100, 0, 0], [0, 100, 0], [0, 0, 100]];
const move = (id: string, base: string, motion: Json): Json => ({ id, verb: 'actuate', chapter: 'Bench', base: { result: base }, parts: [{ occ: ['plate', 'knob'] }], motion });
const turn = (angle: number, at: Vec3): Json => ({ kind: 'turn', axis: '+x', angle, pivot: { part: { occ: ['plate'] }, at } });

/** The pages of these ids, and that each of them starts with the parts where the one before left them. */
function goesOn(guide: ReturnType<typeof played>, ids: readonly string[], parts: readonly string[]): ReturnType<typeof pageOf>[] {
  const carried = ids.map(id => pageOf(guide, id));
  carried.slice(1).forEach((page, i) => {
    for (const part of parts) placed(corners, page.start(part)).forEach((spot, k) => {
      const was = placed(corners, (carried[i] as typeof page).end(part))[k] as Vec3;
      assert.ok(spot.every((v, axis) => Math.abs(v - (was[axis] as number)) < 1e-3), `${part} is at ${round(was).join()} after ${carried[i]?.id} and at ${round(spot).join()} when ${page.id} starts`);
    });
  });
  return carried;
}

test('a unit carried in by turns and moves goes on from where it stands, whichever point each turn is about', () => {
  const project = design([box('frame', 'frame', 0, 0, [400, 400, 10]), box('plate', 'plate', 0, 50, [100, 100, 4]), box('knob', 'knob', 30, 54, [10, 10, 4])]);
  const guide = played(modelOf(project, [
    { id: 'plate', chapter: 'Bench', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['knob'] }, how: place('+z', 10) }] },
    { id: 'enter', chapter: 'Bench', base: { part: { occ: ['frame'] } }, inputs: [{ result: 'plate', how: { kind: 'path', via: [[0, -120, 40], [0, -80, 40]] }, short: Math.hypot(80, 40) }] },
    move('tip', 'enter', turn(20, [0.5, 0, 0.5])), move('feed', 'tip', { kind: 'translate', dir: '+y', distance: 60 }), move('rock', 'feed', turn(-15, [0.5, 1, 0])), move('level', 'rock', turn(-5, [0.5, 0.5, 1])), move('drop', 'level', { kind: 'translate', dir: '-z', distance: 25 }),
  ]));
  const carried = goesOn(guide, ['js_enter', 'js_tip', 'js_feed', 'js_rock', 'js_level', 'js_drop'], ['occ|plate', 'occ|knob']);
  assert.ok(placed([[0, 0, 0]], (carried.at(-1) as (typeof carried)[number]).end('occ|plate'))[0]?.every(v => Math.abs(v) < 200), 'and it stays with the frame');
});

test('a unit that stands turned on the bench slides in as it stands, and opens about its own pin only then', () => {
  const project = design([box('carrier', 'carrier', 0, 0, [200, 200, 20]), box('hub', 'hub', 0, 0, [20, 20, 10]), box('pin', 'pin', 80, 0, [4, 4, 12])]), quarter = (part: string): Json => ({ axis: '+z', angle: 90, pivot: { part: { occ: [part] }, at: [0.5, 0.5, 0.5] } });
  const guide = played(modelOf(project, [
    { id: 'prep', chapter: 'Bench', base: { part: { occ: ['hub'] } }, workingFrame: { offset: [15, 0, 0], ...quarter('hub') }, inputs: [{ part: { occ: ['pin'] }, how: place('+z', 15) }] },
    { id: 'install', chapter: 'Bench', base: { part: { occ: ['carrier'] } }, workingFrame: quarter('carrier'), inputs: [{ result: 'prep', how: { ...place('+z', 40), open: { axis: '+z', angle: 45, through: { occ: ['pin'] } } } }] },
  ]));
  goesOn(guide, ['js_prep', 'js_install', 'js_install_b2'], ['occ|hub', 'occ|pin']);
});

test('a unit that comes in, opens, lowers and closes on one page beside another part never jumps', () => {
  const quarter = (part: string): Json => ({ axis: '+z', angle: 90, pivot: { part: { occ: [part] }, at: [0.5, 0.5, 0.5] } });
  const guide = played(modelOf(design([box('carrier', 'carrier', 0, 0, [200, 200, 20]), box('hub', 'hub', 0, 0, [20, 20, 10]), box('pin', 'pin', 80, 0, [4, 4, 12]), box('extra', 'extra', -60, 0, [10, 10, 10])]), [
    { id: 'prep', chapter: 'Bench', base: { part: { occ: ['hub'] } }, workingFrame: { offset: [15, 0, 0], ...quarter('hub') }, inputs: [{ part: { occ: ['pin'] }, how: place('+z', 15) }] },
    { id: 'install', chapter: 'Bench', base: { part: { occ: ['carrier'] } }, workingFrame: quarter('carrier'), inputs: [{ result: 'prep', how: { ...place('+z', 40), open: { axis: '+z', angle: 45, through: { occ: ['pin'] } } } }, { part: { occ: ['extra'] }, how: place('+z', 20) }] },
  ], { install: { teaching: { batches: [[0], [1]], concurrent: [[0, 1]] } } }));
  const page = goesOn(guide, ['js_prep', 'js_install'], ['occ|hub', 'occ|pin'])[1] as ReturnType<typeof pageOf>;
  assert.deepEqual([page.movesOf('occ|hub').map(own => [own.turn ? 'turn' : 'line', own.start]), guide.pages.length], [[['line', 0], ['turn', 500], ['line', 1000], ['turn', 1500]], 2]);
  for (const part of ['occ|hub', 'occ|pin']) {
    let was = placed(corners, placeAt(page, part, 0));
    for (let ms = 1; ms <= page.ms; ms++) {
      const now = placed(corners, placeAt(page, part, ms)), most = Math.max(...now.map((spot, k) => Math.hypot(...spot.map((v, axis) => v - ((was[k] as Vec3)[axis] as number)))));
      assert.ok(most < 1, `${part} jumps ${most.toFixed(1)} mm at ${ms} ms`);
      was = now;
    }
  }
});

test('a stack goes onto the carrier its author names, also when the nut its screw reaches was moved on', () => {
  const project = connect(design([box('arm', 'arm', 0, 0, [40, 20, 10]), box('nut', 'M3 nut', 0, -12, [6, 6, 3]), box('washer', 'M3 washer', 0, 6, [7, 7, 1]), { ...box('screw', 'M3 screw', 0, 0, [3, 3, 26]), head: [0, 0, 1] }]), { kind: 'bolted', roles: { screw: 'bolt', arm: 'clamp', washer: 'clamp', nut: 'threaded-into' } });
  const guide = played(modelOf(project, [
    { id: 'pair', chapter: 'Bench', base: { part: { occ: ['arm'] } }, inputs: [{ part: { occ: ['nut'] }, how: place('-z', 10) }] },
    { id: 'slack', verb: 'actuate', chapter: 'Bench', base: { result: 'pair' }, parts: [{ occ: ['nut'] }], motion: { kind: 'translate', dir: '-z', distance: 4 } },
    { id: 'load', chapter: 'Bench', base: { result: 'slack' }, inputs: [{ carrier: { occ: ['arm'] }, stack: [{ occ: ['washer'] }], screw: { occ: ['screw'] }, how: { kind: 'stack', dir: '+z', distance: 30 } }] },
  ]));
  for (const part of ['washer', 'screw']) assert.deepEqual(went(pageOf(guide, 'js_load'), part)[1], [0, 0, 0], `the ${part} ends on the arm`);
});

// Moves whose parts are named one by one, and parts that go on after the screw they belong to.
const join = (id: string, base: Json, inputs: Json[], more: Json = {}): Json => ({ id, chapter: 'Bench', base, inputs, ...more });
const on = (id: string): Json => ({ part: { occ: [id] } });
const spots: Vec3[] = [[0, 0, 0], [10, 0, 0], [0, 10, 0], [0, 0, 10]];
const standsAt = (page: BuildPage, id: string): number[][] => placed(spots, page.end(`occ|${id}`)).map(round);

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
    for (const id of ['plate', 'spacer', ...(added ? ['cap'] : [])]) assert.deepEqual(standsAt(pageOf(guide, 'js_next'), id), spots, id);
  }
});

test('a part short of its seat in a unit built turned over is pushed home from where it stopped', () => {
  const project = design([box('pin', 'pin', 0, 0, [2, 2, 30]), box('pulley', 'pulley', 0, 0, [8, 8, 6])]);
  const guide = played(modelOf(project, [join('bench', on('pin'), [{ ...on('pulley'), how: place('-z', 25), short: 2 }], { workingFrame: { axis: '+x', pivot: { part: { occ: ['pin'] }, point: [0, 0, 0] }, angle: 180 } }), { id: 'align', verb: 'push', chapter: 'Bench', base: { result: 'bench' }, parts: [{ occ: ['pulley'] }] }]));
  assert.deepEqual([went(pageOf(guide, 'js_bench'), 'pulley')[1], ...went(pageOf(guide, 'js_align'), 'pulley')].map(at => at[2]), [2, 2, 0]);
});

test('a screw named alone is no reason to split a move', () => { assert.ok(normalizeJoin({ id: 'lift', verb: 'actuate', base: { result: 'fit' }, parts: [{ occ: ['clamp', 'screw'] }], motion: { kind: 'translate', dir: '+z', distance: 1 } }, [])); });

test('a stored guide setting the format no longer has goes away with the next write', () => { const problems: never[] = []; assert.deepEqual([normalizePresentation({ title: 'Guide', gone: true }, problems), problems], [{ title: 'Guide' }, []]); });
