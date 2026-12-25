// A guide that is edited carries over what the edit leaves as it was (server/joins/resolve.ts). Whatever is carried, the
// model, its guide and its invariants are those of the same graph worked out with nothing known before.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { must } from '../../server/checked.ts';
import { checkGraph } from '../../server/joins/check.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { checkInvariants } from '../../server/joins/invariants.ts';
import { buildModel, type GraphModel } from '../../server/joins/resolve.ts';
import { box, type Config, design, graphOf, type Json, type Part, place } from './joins_boxes.support.ts';

const parts: Part[] = [
  box('plate', 'plate', 0, 0, [80, 40, 4]), box('post', 'post', 0, 12, [8, 8, 20]), box('ring1', 'ring', 0, 24, [12, 12, 4]), box('ring2', 'ring', 30, 24, [12, 12, 4]),
  box('post2', 'post', 30, 12, [8, 8, 20]), box('capA', 'cap', 0, 28, [6, 6, 4]), box('capB', 'cap', 0, 28, [6, 6, 6]), box('frame', 'frame', 0, -30, [200, 20, 20]),
];
const builds: Config[] = [{ params: { cap: 'A' }, parts: parts.map(p => p.id).filter(id => id !== 'capB') }, { params: { cap: 'B' }, parts: parts.map(p => p.id).filter(id => id !== 'capA') }, { params: { cap: 'none' }, parts: parts.map(p => p.id).filter(id => !id.startsWith('cap')) }];
const fit = (id: string, base: Json, occ: string[], distance: number, more: Json = {}): Json => ({ id, chapter: 'Bench', base, inputs: occ.map(own => ({ part: { occ: [own] }, how: place('+z', distance), ...more })) });
const start: Json[] = [
  fit('posts', { part: { occ: ['plate'] } }, ['post', 'post2'], 40),
  fit('rings', { result: 'posts' }, ['ring1', 'ring2'], 30),
  { id: 'cap', chapter: 'Bench', base: { result: 'rings' }, inputs: [{ part: { occ: ['capA', 'capB'] }, how: place('+z', 20) }] },
  { id: 'frame', verb: 'reference', chapter: 'Mount', parts: [{ occ: ['frame'] }] },
  { id: 'mount', chapter: 'Mount', base: { result: 'frame' }, inputs: [{ result: 'cap', how: place('+z', 60) }] },
];
type Edit = (joins: Json[], steps: Json) => void;
const joinOf = (joins: Json[], id: string): Json => must(joins.find(join => join['id'] === id), id);
const edits: Record<string, Edit> = {
  'another distance': joins => { Object.assign(joinOf(joins, 'posts'), fit('posts', { part: { occ: ['plate'] } }, ['post', 'post2'], 55)); },
  'a part stops short': joins => { Object.assign(joinOf(joins, 'rings'), fit('rings', { result: 'posts' }, ['ring1', 'ring2'], 30, { short: 6 })); },
  'a push takes it home': joins => { joins.splice(2, 0, { id: 'home', chapter: 'Bench', verb: 'push', base: { result: 'rings' }, parts: [{ occ: ['ring1', 'ring2'] }] }); joinOf(joins, 'cap')['base'] = { result: 'home' }; },
  'a title': (_joins, steps) => { steps['posts'] = { title: 'Fit the posts' }; },
  'another way in': joins => { joinOf(joins, 'mount')['inputs'] = [{ result: 'cap', how: place('+y', 90) }]; },
  'another chapter': joins => { joinOf(joins, 'cap')['chapter'] = 'Caps'; },
  'one step with the one before it': (_joins, steps) => { steps['home'] = { continues: 'rings' }; },
  'a join goes away': joins => { joins.splice(joins.findIndex(join => join['id'] === 'cap'), 1); joinOf(joins, 'mount')['inputs'] = [{ result: 'home', how: place('+z', 60) }]; },
};
/** Everything a reader or a check sees of a model. */
function tells(model: GraphModel): Json {
  const made = compileGraph(model);
  return {
    guide: made.guide, errors: made.errors, warnings: made.warnings, steps: made.steps, problems: [model.problems, model.samples.map(sm => sm.problems)], invariants: checkInvariants(model, model.graph),
    operations: model.samples.map(sm => [...sm.operations].map(([join, ops]) => [join, ops.map(op => ({ ...op, present: [...op.present].sort() }))])),
    states: model.samples.map(sm => model.steps.map(step => { const state = sm.states.get(step.key); return state && [step.key, state.active, [...state.start].sort(), [...state.finish].sort()]; })),
  };
}
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_key, own: unknown) => own instanceof Map ? [...own] : own instanceof Set ? [...own] : own));

test('every state of a guide that is edited is the state worked out with nothing known before, also when an edit is taken back', () => {
  const project = design(parts, builds), joins = structuredClone(start), steps: Json = {}, states = [structuredClone({ joins, steps })];
  for (const edit of Object.values(edits)) { edit(joins, steps); states.push(structuredClone({ joins, steps })); }
  const names = ['the start', ...Object.keys(edits)], walk = [...states.keys(), 6, 1, 0];
  for (const at of walk) {
    const state = must(states[at], 'state'), graph = graphOf(state.joins, state.steps);
    assert.deepEqual(plain(tells(buildModel(project, graph))), plain(tells(buildModel({ ...project }, graph))), names[at]);
  }
});

test('an edit of one join leaves what the others do as it was, the very same objects', () => {
  const project = design(parts, builds), before = buildModel(project, graphOf(start)), joins = structuredClone(start);
  edits['another way in']?.(joins, {});
  const after = buildModel(project, graphOf(joins));
  for (const [i, sm] of after.samples.entries()) for (const id of ['posts', 'rings', 'cap']) assert.equal(sm.nodes.get(id), before.samples[i]?.nodes.get(id), id);
});

test('a join that builds on a large unit stays the same object however many edits came before', () => {
  const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'], project = design([box('plate', 'plate', 0, 0, [200, 40, 4]), ...ids.map((id, i) => box(id, id, i * 20 - 60, 12, [8, 8, 20])), box('far', 'far', 500, 0, [40, 40, 4]), box('lid', 'lid', 500, 12, [8, 8, 20])]);
  const state = (apart: number, lid: number): GraphModel => buildModel(project, graphOf([fit('unit', { part: { occ: ['plate'] } }, ids.slice(0, 5), apart), fit('last', { result: 'unit' }, ['p6'], 30), fit('lid', { part: { occ: ['far'] } }, ['lid'], lid)]));
  const last = (model: GraphModel): unknown => model.samples[0]?.nodes.get('last'), was = last(state(40, 30));
  for (const lid of [31, 32, 33, 34, 35]) assert.equal(last(state(40, lid)), was);
  assert.equal(last(state(41, 35)), was, 'the parts of the unit are the same');
});

test('a unit that cannot be built where its installation begins is not moved further each time the guide is looked at again', () => {
  const project = design([box('plate', 'plate', 0, 0, [80, 40, 4]), box('x', 'x', 0, 12, [8, 8, 20]), box('y', 'y', 0, 30, [8, 8, 8]), box('z', 'z', 20, 12, [8, 8, 8]), box('frame', 'frame', 0, -30, [200, 20, 20])]);
  // Two joins are built on x, so the second one is refused, and its unit still has a way to its place in the frame.
  const joins = [fit('one', { part: { occ: ['x'] } }, ['y'], 20), fit('two', { part: { occ: ['x'] } }, ['z'], 20), { id: 'frame', verb: 'reference', chapter: 'Mount', parts: [{ occ: ['frame', 'plate'] }] }, { id: 'mount', chapter: 'Mount', base: { result: 'frame' }, inputs: [{ result: 'two', how: place('+z', 60) }] }];
  const offset = (model: GraphModel): unknown => structuredClone(model.samples[0]?.frames.get('two#0')?.offset), first = buildModel(project, graphOf(joins)), alone = offset(first);
  for (const name of ['spot', 'other', 'third']) assert.deepEqual(offset(buildModel(project, { ...graphOf(joins), positions: { [name]: { occ: ['y'] } } })), alone);
  assert.deepEqual(offset(first), alone, 'the model handed out before stays as it was');
});

test('a warning names the parts in the order the guide joins them now', () => {
  const project = design([box('plate', 'plate', 0, 0, [80, 40, 4]), box('x', 'x', -20, 6, [8, 8, 8]), box('y', 'y', 20, 6, [8, 8, 8]), box('w', 'w', 0, -10, [8, 8, 8])]), plate = { part: { occ: ['plate'] } };
  const own = fit('own', plate, ['y'], 20), rest = [fit('j1', plate, ['x'], 20), fit('j2', { result: 'j1' }, ['y', 'w'], 20), { id: 'act', chapter: 'Bench', verb: 'actuate', base: { result: 'j2' }, parts: [{ occ: ['plate'] }], motion: { kind: 'translate', dir: '+z', distance: 10 } }];
  for (const joins of [[own, ...rest], [{ ...own, walk: { scope: 'step', after: 'j1' } }, ...rest]]) assert.deepEqual(plain(tells(buildModel(project, graphOf(joins)))), plain(tells(buildModel({ ...project }, graphOf(joins)))));
});

/** How many of these are still held. Memory is let go when the engine of JavaScript gets to it, on a busy computer later, so this asks again for a while before it says that something is held. */
async function stillHeld(held: readonly WeakRef<object>[], allowed = 0): Promise<number> {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void, turn = (): Promise<void> => new Promise(resolve => { setImmediate(resolve); });
  let left = held.length;
  for (let i = 0; i < 40 && left > allowed; i++) { await turn(); gc(); await turn(); left = held.filter(ref => ref.deref()).length; }
  return left;
}

test('a guide that is edited again and again holds the states it needs and lets go of the older ones', async () => {
  const many = Array.from({ length: 30 }, (_, i) => `p${i}`), project = design([box('plate', 'plate', 0, 0, [400, 40, 4]), box('cap', 'cap', 0, 40, [8, 8, 8]), ...many.map((id, i) => box(id, id, i * 9 - 150, 12, [8, 8, 20]))]);
  const held: WeakRef<object>[] = [];
  for (const left of many.slice(0, 24)) {
    const model = buildModel(project, graphOf([fit('base', { part: { occ: ['plate'] } }, many.filter(id => id !== left), 30), fit('top', { result: 'base' }, ['cap'], 30)])), node = must(model.samples[0]?.nodes.get('top'), 'top');
    held.push(new WeakRef(node), new WeakRef(must(node.instances[0], 'top').partsAfter));
    await new Promise(resolve => setImmediate(resolve));
  }
  // The first join worked out leaves one part of its state with what it wrote down about its reads, whatever comes after it.
  // How many of the last ones the engine of JavaScript still holds depends on how busy the computer is.
  assert.equal(await stillHeld(held.slice(2, 24)), 0, 'the older states are gone');
});

test('what stays the same from edit to edit holds none of the states it was worked out in', async () => {
  const project = design(parts, builds), held: WeakRef<object>[] = [];
  // Only the way of the mount changes: the posts, the rings and the cap are taken over each time. Every third state has a step more.
  for (let n = 0; n < 20; n++) {
    const joins = structuredClone(start);
    Object.assign(joinOf(joins, 'mount'), { inputs: [{ result: 'cap', how: place('+z', 60 + n) }] });
    if (n % 3 === 0) joins.push({ id: `look${n}`, chapter: 'Mount', verb: 'inspect', base: { result: 'mount' }, parts: [{ occ: ['ring1'] }] });
    const model = buildModel(project, graphOf(joins));
    tells(model);
    held.push(new WeakRef(must(model.samples[0], 'a build')));
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(await stillHeld(held.slice(0, 8)), 0, 'the older states are gone');
});

test('a hundred edits of one distance leave no more behind than a few', async () => {
  const project = design(parts, builds), held: WeakRef<object>[] = [];
  for (let n = 0; n < 100; n++) {
    const joins = structuredClone(start);
    Object.assign(joinOf(joins, 'posts'), fit('posts', { part: { occ: ['plate'] } }, ['post', 'post2'], 40 + n));
    const { model } = checkGraph(project, graphOf(joins));
    held.push(new WeakRef(must(model.samples[0], 'a build')), new WeakRef(must(model.samples[0]?.playback, 'its motions')));
    await new Promise(resolve => setImmediate(resolve));
  }
  const alive = await stillHeld(held, 10) / 2;
  assert.ok(alive <= 5, `${alive} of 100 states are still held`);
});
