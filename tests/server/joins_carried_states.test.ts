// A guide that is edited carries over what the edit leaves as it was (server/joins/resolve.ts). Whatever is carried, the
// model, its guide and its invariants are those of the same graph worked out with nothing known before.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { must } from '../../server/checked.ts';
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
