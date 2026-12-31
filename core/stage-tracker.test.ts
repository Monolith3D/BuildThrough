// The island's stage tracker: what the reader has picked up in THIS stage.
// Counts collect into one row per part type, a type the stage has not listed yet lands on top, the
// list resets with the stage, and jumping to a step shows the list as of that step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at } from './checked.js';
import type { Guide } from './guide.js';
import type { TrackerRow } from './stage-tracker.js';

globalThis.location = { search: '', pathname: '/builder.html' } as unknown as Location;

const { guideOf, openTestGuide } = await import('./guide.support.ts');
const { pages } = await import('./state-guide.js');
const { isTrackerCartKey, landingParts, namedParts, stageTrackerState, trackerAppearingUnits, trackerCartId, trackerCartKey, trackerFittedOwners, trackerFold, trackerIntroductions, trackerLegendCopies, trackerLegendRows, trackerParts, trackerRowsSame, trackerTintAfter } = await import('./stage-tracker.js');

// A stage shaped like Installing the mounts: T-nuts first, then the mount bodies, then the screws
// that hold them, then more of the same T-nuts and screws on the other side.
const STAGE: Record<number, string[]> = { 10: ['nut|a', 'nut|b', 'nut|c', 'nut|d'], 11: ['mount|l'], 12: ['screw|a', 'screw|b'], 13: ['mount|r'], 14: ['screw|c', 'screw|d', 'nut|e', 'nut|f'] };
const NAMES: Record<string, string> = { nut: 'T-nut', mount: 'Mount', screw: 'Screw' };
const nameOf = (names: Record<string, string>) => (key: string) => names[at(key.split('|'), 0)] ?? '';
const upTo = (n: number) => Object.keys(STAGE).map(Number).filter(step => step <= n);
const state = (n: number) => stageTrackerState(upTo(n), step => STAGE[step] ?? [], nameOf(NAMES));
const counts = (rows: readonly TrackerRow[]) => rows.map(row => `${String(row.count)} ${row.name}`);

test('counts collect into one row per part type, the newest type on top', () => {
  assert.deepEqual(counts(state(10).rows), ['4 T-nut']);
  assert.deepEqual(counts(state(12).rows), ['2 Screw', '1 Mount', '4 T-nut']);
  assert.deepEqual(counts(state(14).rows), ['4 Screw', '2 Mount', '6 T-nut'], 'later parts of a listed type tick its count and leave the order alone');
  assert.deepEqual(counts(stageTrackerState([], () => [], nameOf(NAMES)).rows), [], 'a new stage starts empty');
});

test('the last step says what it added, and a row keeps the parts it was folded from', () => {
  const { before, deltas, rows } = state(14);
  assert.deepEqual(counts(before), counts(state(13).rows));
  assert.deepEqual(counts(deltas), ['2 Screw', '2 T-nut']);
  assert.deepEqual(rows.find(row => row.name === 'T-nut')?.keys, ['nut|a', 'nut|b', 'nut|c', 'nut|d', 'nut|e', 'nut|f']);
});

test('an occurrence counts once, and a part without a name adds no row', () => {
  const again: Record<number, string[]> = { 1: ['nut|a', 'nut|b'], 2: ['nut|a', 'nut|b'], 3: ['nut|c', 'ghost|1'] };
  const upToStep = (n: number) => stageTrackerState([1, 2, 3].slice(0, n), step => again[step] ?? [], nameOf(NAMES));
  assert.deepEqual(upToStep(2).deltas, []);
  assert.deepEqual(counts(upToStep(3).rows), ['3 T-nut']);
});

test('a sized occurrence contributes its quantity once and leaves with its assembly', () => {
  const quantity = (key: string) => ({ a: 3, b: 2, c: 0 }[key] ?? 1);
  const state = stageTrackerState([1, 2, 3], step => step === 1 ? ['a', 'c'] : ['a', 'b', 'd'], key => key === 'cart' ? 'Assembly' : 'Screw',
    step => step === 3 ? [{ key: 'cart', members: ['a', 'd'] }] : [], quantity);
  assert.deepEqual(state.before, [{ name: 'Screw', count: 6, keys: ['a', 'b', 'd'] }]);
  assert.deepEqual(counts(state.rows), ['1 Assembly', '2 Screw']);
});

test('a single part prints 1x', () => {
  assert.deepEqual(trackerParts('Mount', 1), { count: '1x', name: 'Mount' });
  assert.deepEqual(trackerParts('T-nut', 4), { count: '4x', name: 'T-nut' });
});

test('a sub-assembly takes in the rows it is made of', () => {
  // The drive pulley goes onto the stepper as two parts, then the stepper with its pulley goes in as one cart.
  const steps: Record<number, string[]> = { 1: ['bom|stepper', 'bom|pulley'], 3: ['bom|screw1', 'bom|screw2'], 4: ['bom|bearing', 'bom|body'] };
  const assemblies: Record<number, { key: string; members: string[] }[]> = {
    2: [{ key: 'cart|swp', members: ['bom|stepper', 'bom|pulley'] }],
    4: [{ key: 'cart|top', members: ['bom|bearing', 'bom|body'] }],
    5: [{ key: 'cart|mount', members: ['bom|stepper', 'bom|pulley', 'bom|screw1', 'bom|bearing', 'bom|body'] }],
  };
  const names: Record<string, string> = { 'bom|stepper': 'NEMA17', 'bom|pulley': 'Pulley', 'bom|screw1': 'M3x8', 'bom|screw2': 'M3x8', 'bom|bearing': 'F695', 'bom|body': 'Body', 'cart|swp': 'Stepper with pulley', 'cart|top': 'Top part', 'cart|mount': 'Rear mount' };
  const list = (list: number[]) => stageTrackerState(list, step => steps[step] ?? [], key => names[key] ?? '', step => assemblies[step] ?? []);
  assert.deepEqual(counts(list([1]).rows), ['1 Pulley', '1 NEMA17']);
  const whole = list([1, 2]);
  assert.deepEqual([counts(whole.before), counts(whole.rows), counts(whole.deltas)], [['1 Pulley', '1 NEMA17'], ['1 Stepper with pulley'], ['1 Stepper with pulley']]);
  assert.deepEqual(whole.contents.get('cart|swp'), ['bom|stepper', 'bom|pulley'], 'its parts are kept so the row can open');
  assert.deepEqual(counts(list([1, 2, 3, 4]).rows), ['1 Top part', '2 M3x8', '1 Stepper with pulley'], 'one that arrives whole is one row too');
  const mount = list([1, 2, 3, 4, 5]);
  assert.deepEqual(counts(mount.rows), ['1 Rear mount', '1 M3x8'], 'a bigger one takes in the smaller ones whole, and one of two equal screws');
  assert.deepEqual([...mount.contents.get('cart|mount') ?? []].sort(), ['bom|bearing', 'bom|body', 'bom|pulley', 'bom|screw1', 'bom|stepper']);
  assert.deepEqual(list([1, 2, 2]).deltas, [], 'moving it again adds nothing');
  assert.deepEqual(counts(stageTrackerState([3], step => steps[step] ?? [], key => names[key] ?? '', () => [{ key: 'cart|x', members: ['bom|screw1'] }]).rows), ['2 M3x8'], 'a cart of one part never replaces its row');
});

test('parts put together earlier fold into the assembly that holds them, new ones stay the items they are', () => {
  const owners = new Map(['body|r', 'shim|r', 'body|l', 'shim|l', 'spacer|1', 'spacer|2'].map(key => [key, key.startsWith('spacer') ? 'spacers' : key.endsWith('r') ? 'right' : 'left']));
  const unitOf = (key: string) => key.startsWith('belt') ? null : { unit: 'bom|' + key, item: at(key.split('|'), 0) };
  const fold = (keys: string[], assembled: string[], units?: Map<string, string>) => [...trackerFold(keys, unitOf, owners, new Set(assembled), units)].map(([row, parts]) => [row, [...parts].join()]);
  assert.deepEqual(fold(['nut|1', 'body|r', 'belt|1', 'shim|r', 'body|l', 'shim|l'], ['body|r', 'shim|r']), [['bom|nut|1', 'bom|nut|1'], ['cart|right', 'bom|body|r,bom|shim|r'], ['bom|body|l', 'bom|body|l'], ['bom|shim|l', 'bom|shim|l']]);
  assert.deepEqual(fold(['spacer|1', 'spacer|2'], ['spacer|1', 'spacer|2']), [['bom|spacer|1', 'bom|spacer|1'], ['bom|spacer|2', 'bom|spacer|2']], 'two equal spacers stay two');
  assert.deepEqual(fold(['spacer|1', 'body|l'], [], new Map([['spacer|1', 'door'], ['body|l', 'door']])), [['cart|door', 'bom|spacer|1,bom|body|l']], 'a named unit is one row whatever it is made of');
  assert.deepEqual([trackerCartKey('x'), trackerCartId('cart|x'), trackerCartId('bom|x'), isTrackerCartKey('bom|x')], ['cart|x', 'x', '', false]);
});

const introduced = (guide: Guide, live: (key: string) => boolean = () => true) => {
  openTestGuide(guide);
  return [...trackerIntroductions(pages(), live)];
};

test('a page introduces what is there for the first time and does not move', () => {
  const belt = { key: 'belt|x', id: 'x', kind: 'belt', descriptor: 'belt', initialState: 'on' };
  assert.deepEqual(introduced(guideOf([
    { id: 'a', stage: 'S', opens: ['base'], shows: ['base', 'belt|x', 'other', 'screw'], moving: ['screw'] },
    { id: 'b', stage: 'S', shows: ['base', 'screw', 'pin', 'belt|x', 'other'], moving: [], marks: [{ of: 0, faces: [1] }] },
    { id: 'c', stage: 'S', opens: ['base', 'pin', 'screw'], shows: ['base', 'pin', 'screw'], moving: ['screw'] },
  ], { drawn: [belt] }), key => key !== 'other'), [[0, ['base']], [1, ['pin']]]);
});

test('looking at something, or a move in a scene that is only shown, picks nothing up', () => {
  const guide = guideOf([
    { id: 'look', stage: 'S', look: true, shows: ['body', 'rail', 'screw'], moving: [], work: 1 },
    { id: 'scene', stage: 'S', look: true, shows: ['body', 'rail'], moving: ['rail'] },
    { id: 'work', stage: 'S', opens: ['body'], shows: ['body', 'screw'] },
    { id: 'rail', stage: 'S', opens: ['body', 'screw', 'rail', 'bracket'], shows: ['body', 'screw', 'rail', 'bracket'], moving: ['rail'] },
  ]);
  assert.deepEqual(introduced(guide), [[2, ['body']], [3, ['bracket']]]);
  assert.deepEqual([landingParts(at(pages(), 0)), [...namedParts(at(pages(), 0))].length > 0, landingParts(at(pages(), 1))], [[], true, ['rail']], 'the parts looked at still light up');
});

test('a magazine of identical hardware is one counted legend row, and a part between starts a new one', () => {
  const unit = (name: string, count = 1, assembly = false) => ({ name, count, keys: [name + String(count)], assembly });
  const rows = trackerLegendRows([unit('Upright'), ...Array.from({ length: 6 }, () => unit('M3 square nut'))]);
  assert.deepEqual(rows.map(row => [row.name, row.count, row.units]), [['Upright', 1, [0]], ['M3 square nut', 6, [1, 2, 3, 4, 5, 6]]]);
  assert.deepEqual(trackerLegendRows([unit('Screw', 2), unit('Washer'), unit('Screw'), unit('Screw')]).map(row => [row.name, row.count]), [['Screw', 2], ['Washer', 1], ['Screw', 2]]);
  const motors = (...bodies: string[]) => trackerLegendRows(bodies.map(key => ({ name: 'Motor', count: 1, keys: [key], assembly: false, counted: [key] })), keys => new Set(keys.map(key => key.split(':')[0])).size).map(row => [row.count, row.units]);
  assert.deepEqual([motors('m1:body', 'm1:screw'), motors('m1:body', 'm1:screw', 'm2:body', 'm2:screw')], [[[1, [0, 1]]], [[2, [0, 1, 2, 3]]]], 'a unit whose bodies move one after another is counted once and lights up in each window');
  const mixed = trackerLegendRows([{ ...unit('Motor', 2), counted: ['m1:a', 'm2:a'] }, unit('Motor'), { ...unit('Motor'), counted: ['m1:b'] }], keys => new Set(keys.map(key => key.split(':')[0])).size);
  assert.deepEqual(mixed.map(row => [row.count, row.units]), [[3, [0, 1, 2]]], 'a name that is no count of parts adds what it says');
  assert.equal(trackerLegendRows([unit('Tensioner', 1, true), unit('Tensioner', 1, true)]).length, 2, 'sub-assemblies never merge: each opens to its own contents');
});

test('a copy the step also moves is its motion row once, and a still repeat keeps its own row', () => {
  const copy = (target: string, count = '1x', name = 'Standoff') => ({ count, name, keys: ['tmpdup|' + target] });
  const moving = (targets: string[], name = 'Standoff') => trackerLegendRows(targets.map(target => ({ name, count: 1, keys: ['tmpdup|' + target], assembly: false })));
  assert.deepEqual(trackerLegendCopies([copy('a')], moving(['a'])), []);
  assert.deepEqual(trackerLegendCopies([copy('a'), copy('b')], moving(['a', 'b'])), [], 'two played one after another are one counted row, which holds both');
  const corners = copy('corners', '10x', 'Corner');
  assert.deepEqual(trackerLegendCopies([corners, copy('a')], moving(['a'])), [corners]);
  assert.deepEqual(trackerLegendCopies([corners], moving(['corners'], 'Corner')), [corners], 'a motion row that would count the copy short leaves it');
});

test('a row standing for a different cart under the same label is a different row', () => {
  const row = (...keys: string[]) => [{ name: 'Corner unit', count: keys.length, keys }];
  assert.equal(trackerRowsSame(row('cart|a'), row('cart|b')), false, 'B replacing A repaints the row, so it opens to B');
  assert.equal(trackerRowsSame(row('cart|a', 'cart|b'), row('cart|b', 'cart|a')), true);
  assert.equal(trackerRowsSame(row('cart|a', 'cart|b'), row('cart|b')), false);
});

test('a part is listed under the outermost assembly that was fitted, and as itself while its assembly is built', () => {
  const cart = (id: string, parts: string[], inside: string | null, unit = true) => ({ id, unit, parts, inside }), sorted = (...carts: ReturnType<typeof cart>[]) => [carts, [...carts].reverse()].map(own => [...trackerFittedOwners(own)].sort());
  const hinge = ['hinge|body', 'hinge|pin'], door = ['straight|a', ...hinge], frame = [...door, 'rail'], rows = (id: string, parts: string[]) => parts.map(part => [part, id]).sort();
  const both = (...carts: ReturnType<typeof cart>[]) => { const [one, other] = sorted(...carts); assert.deepEqual(one, other, 'in whichever order they come'); return one; };
  assert.deepEqual(both(cart('door', ['straight|a'], null), cart('hinge', hinge, null)), [], 'nothing is fitted yet');
  assert.deepEqual(both(cart('door', door, null), cart('hinge', hinge, 'door')), rows('hinge', hinge));
  assert.deepEqual(both(cart('frame', frame, null), cart('door', door, 'frame'), cart('hinge', hinge, 'door')), rows('door', door));
  assert.deepEqual(both(cart('frame', frame, null), cart('door', door, 'frame'), cart('loose', [...hinge, 'nut'], 'door', false), cart('hinge', hinge, 'loose')), rows('door', door), 'an assembly without a name is no row, and what it holds is still inside the next one');
});

test('a unit put together before a step that comes into sight whole is that unit, not its pieces', () => {
  const split = { id: 'split', keys: ['nut|d', 'side|d', 'screw|d'] };
  assert.deepEqual(trackerAppearingUnits(['nut|d', 'side|d', 'screw|d'], [split, { id: 'other', keys: ['nut|s'] }]), { units: [split], rest: [] });
  assert.deepEqual(trackerAppearingUnits(['side|s'], [{ id: 'new', keys: [] }]), { units: [], rest: ['side|s'] }, 'a part that starts a unit at this step stays a part');
  assert.deepEqual(trackerAppearingUnits(['nut|d', 'side|d'], [split]), { units: [], rest: ['nut|d', 'side|d'] }, 'only some of a unit is no whole unit');
  // The larger unit wins, a key is in one unit only, units read in the order they come into sight.
  const nested = trackerAppearingUnits(['x', 'a', 'b', 'c', 'loose'], [{ id: 'inner', keys: ['a', 'b'] }, { id: 'later', keys: ['x'] }, { id: 'outer', keys: ['a', 'b', 'c'] }]);
  assert.deepEqual([nested.units.map(unit => unit.id), nested.rest], [['later', 'outer'], ['loose']]);
});

test('the landed rows\' tint lives inside the step that landed them', () => {
  const life = 1600, landed = trackerTintAfter(null, ['Screw'], false, 1000, life);
  assert.deepEqual(landed, { names: ['Screw'], at: 1000 });
  assert.equal(trackerTintAfter(landed, [], true, 1500, life), landed, 'a repaint inside the same step keeps the tint and its start, so the fade resumes');
  assert.equal(trackerTintAfter(landed, [], true, 2700, life), null, 'until the fade has run out');
  assert.equal(trackerTintAfter(landed, [], false, 1100, life), null, 'a jump, Previous or another stage reads plainly');
  assert.deepEqual(trackerTintAfter(landed, ['Spacer'], false, 1200, life), { names: ['Spacer'], at: 1200 });
});
