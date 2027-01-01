// What makes the next step read as the same assembly going on: a bench scene that is looked at and then moved further,
// and equal units that play as copies. Synthetic boxes stand in for a jig on a bar, and for plates that each take a
// bearing.
//
// Run from the repository root: node --test tests/server/joins_step_continuity.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileGraph } from '../../server/joins/compile.ts';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project } from '../../server/joins/project.ts';
import { buildModel, type GraphModel } from '../../server/joins/resolve.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

type Json = Record<string, unknown>;
interface Part { id: string; type: string; at: Vec3; size?: Vec3; flipped?: true; standIn?: string }
function design(parts: Part[], builds?: string[][]): Project {
  const occ = new Map(parts.map(({ id, type, at, size = [10, 10, 10], flipped, standIn }): [string, Occurrence] => {
    const half = size.map(v => v / 2) as Vec3, s = flipped ? -1 : 1, world = [[1, 0, 0, at[0]], [0, s, 0, at[1]], [0, 0, s, at[2]], [0, 0, 0, 1]];
    return [id, { key: `occ|${id}`, occId: id, geomId: type, name: type, path: [id], scope: [], world, box: { min: at.map((v, i) => v - (half[i] ?? 0)) as Vec3, max: at.map((v, i) => v + (half[i] ?? 0)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half }, center: at, fastener: null, deflection: null,
      ...(standIn ? { narration: { descriptor: standIn, source: { file: `${standIn}.step`, sha256: '0'.repeat(64) }, path: type, transform: world.flat() } } : {}) }];
  }));
  const lent = new Map([...occ].filter(([, { narration }]) => narration)), own = new Set([...occ.keys()].filter(id => !lent.has(id)));
  const samples = (builds ?? [[...own]]).map((ids, i) => { const key = `build${i}`; return { key, params: {}, family: key, label: key, code: key, evaluation: key, occIds: new Set(ids), narration: lent, seatsHash: key, seat: (id: string) => occ.get(id) }; });
  return { dataset: 'continuity', root: process.cwd(), occ, samples, checkSamples: new Map(samples.map(sample => [sample.family, sample])), space: { axes: [], dimensions: [] }, connections: [], connectionsOf: new Map(), factsHash: 'one', contentHash: 'one', background: new Set() } as unknown as Project;
}
function modelOf(parts: Part[], joins: Json[], builds?: string[][]): GraphModel {
  const graph: Graph = emptyGraph('continuity'), problems: Problem[] = [];
  graph.joins = joins.flatMap(join => normalizeJoin({ chapter: 'Prepare', ...join }, problems) ?? []);
  assert.deepEqual(problems, []);
  graph.presentation = { steps: Object.fromEntries(joins.map(({ id }) => [String(id), { title: String(id), copies: 'Do the others' }])) };
  return buildModel(design(parts, builds), graph);
}
function compiled(parts: Part[], joins: Json[], builds?: string[][]) {
  const model = modelOf(parts, joins, builds), { guide } = compileGraph(model);
  return { model, guide, codes: model.samples.flatMap(sm => sm.problems).filter(p => !p.warning).map(p => p.code) };
}
const place = (dir: Vec3): Json => ({ kind: 'place', dir, distance: 20 }), occ = (...ids: string[]): Json => ({ occ: ids });

const jig = (name: string): Part => ({ id: `occ_narr_${name}_occ_jig`, type: 'jig', at: [0, 0, 100], standIn: name });
const slideOn = (base: string, parts: Json[]): Json => ({ id: 'slide_on', verb: 'actuate', base: { result: base }, parts, motion: { kind: 'translate', dir: [0, 0, -1], distance: 40 } });

test('a look goes on with a scene on the bench, and the next move picks the parts up where they were left', () => {
  const ready = jig('ready'), { model, guide, codes } = compiled([{ id: 'bar', type: 'bar', at: [0, 0, 0] }, ready], [
    { id: 'lay_out', verb: 'inspect', parts: [occ('bar'), occ(ready.id)] }, slideOn('lay_out', [occ(ready.id)]),
    { id: 'drill', verb: 'inspect', base: { result: 'slide_on' }, parts: [occ('bar')], operations: [{ id: 'holes', faces: [{ part: occ('bar'), groups: ['fg_00000001'] }] }] },
    { id: 'slide_off', verb: 'actuate', base: { result: 'drill' }, parts: [occ(ready.id)], motion: { kind: 'translate', dir: [0, 0, 1], distance: 40 } },
  ]);
  assert.deepEqual(codes, []);
  const poses = (join: string): unknown[] => { const sm = model.samples[0]; return [sm?.posesBefore.get(join)?.get(ready.id), sm?.posesAfter.get(join)?.get(ready.id)]; };
  assert.equal(new Set(guide.pages.map(page => page.shows)).size, 1, 'the same parts on every page');
  assert.deepEqual(poses('slide_off').map(pose => (pose as Vec3 | undefined)?.[2]), [-40, 0]);
});

test('whatever the order of moves and looks, a scene keeps its parts, the lent ones too, and each part lies where it was left', () => {
  const ready = jig('ready'), lent = { context: { participants: [{ id: 'bar', source: { part: occ('bar') } }], reason: 'What it slides onto' } };
  for (let n = 2; n < 32; n++) {
    const verbs = [...n.toString(2)].slice(1).map(bit => bit === '1' ? 'actuate' : 'inspect'), name = verbs.join(', ');
    const { model, guide, codes } = compiled([{ id: 'bar', type: 'bar', at: [0, 0, 0] }, ready], [{ id: 'step0', verb: 'inspect', parts: [occ(ready.id)], ...lent },
      ...verbs.map((verb, i) => ({ ...(verb === 'actuate' ? slideOn(`step${i}`, [occ(ready.id)]) : { verb, base: { result: `step${i}` }, parts: [occ(ready.id)] }), id: `step${i + 1}` }))]);
    assert.deepEqual(codes, [], name);
    const sm = model.samples[0], moves = verbs.flatMap((verb, i) => verb === 'actuate' ? [`step${i + 1}`] : []);
    assert.deepEqual([guide.pages.length, new Set(guide.pages.map(({ shows }) => shows)).size, guide.lists[guide.pages[0]?.shows ?? -1]?.length], [verbs.length + 1, 1, 2], `${name}: the same two parts on every page`);
    assert.deepEqual(moves.map(id => sm?.posesAfter.get(id)?.get(ready.id)?.[2]), moves.map((_, i) => -40 * (i + 1)), `${name}: each move starts where the last one ended`);
  }
});

test('a build that has nothing to look at in one step of a scene keeps what was lent to it', () => {
  const ready = jig('ready'), { model } = compiled([{ id: 'bar', type: 'bar', at: [0, 0, 0] }, { id: 'stop', type: 'stop', at: [0, 0, 90] }, ready], [
    { id: 'lay_out', verb: 'inspect', parts: [occ(ready.id), occ('stop')], context: { participants: [{ id: 'bar', source: { part: occ('bar') } }], reason: 'What it slides onto' } },
    { id: 'look', verb: 'inspect', base: { result: 'lay_out' }, parts: [occ('stop')] }, slideOn('look', [occ(ready.id)]),
  ], [['bar', 'stop'], ['bar']]);
  assert.deepEqual(model.samples.map(sm => ['js_look', 'js_slide_on'].map(key => { const state = sm.states.get(key); return state?.active ? state.context?.participants.length : null; })), [[1, 1], [null, 1]]);
});

test('a look that goes on with a scene borrows nothing of its own, a move may borrow in its place, as before', () => {
  const ready = jig('ready'), lend = (id: string): Json => ({ context: { participants: [{ id, source: { part: occ(id) } }], reason: 'What it works on' } });
  const parts: Part[] = [{ id: 'bar', type: 'bar', at: [0, 0, 0] }, { id: 'stop', type: 'stop', at: [0, 0, 90] }, { id: 'table', type: 'table', at: [0, 0, -50] }, { id: 'post', type: 'post', at: [0, 0, -40] }, ready], start: Json = { id: 'lay_out', verb: 'inspect', parts: [occ(ready.id)], ...lend('bar') };
  const look = (base: string, more: Json): Json => ({ id: 'look', verb: 'inspect', base: { result: base }, parts: [occ(ready.id)], ...more });
  const said = (joins: Json[]): string[] => modelOf(parts, joins).problems.filter(p => p.code === 'CONTEXT_OF_A_SCENE').map(p => `${p.join ?? ''}: ${p.message}`);
  for (const own of ['stop', 'bar']) for (const before of [[start], [start, slideOn('lay_out', [occ(ready.id)])]]) {
    const refused = said([...before, look(String(before.at(-1)?.['id']), lend(own))]);
    assert.equal(refused.length, 1);
    assert.match(refused[0] ?? '', /^look: .*borrow everything in the step that starts the scene$/);
  }
  assert.deepEqual(said([start, look('lay_out', {})]), []);
  assert.deepEqual(said([{ id: 'stand', base: { part: occ('table') }, inputs: [{ part: occ('post'), how: place([0, 0, 1]) }] }, { ...look('stand', lend('stop')), parts: [occ('post')] }]), [], 'a look at a unit that is being built borrows as before');
  const { model, codes } = compiled(parts, [start, { ...slideOn('lay_out', [occ(ready.id)]), ...lend('stop') }, look('slide_on', {})]);
  const lent = ['js_lay_out', 'js_slide_on', 'js_look'].map(key => model.samples[0]?.states.get(key)?.context?.participants.flatMap(member => member.kind === 'occurrence' ? member.sources : []));
  assert.deepEqual([codes, lent], [[], [['bar'], ['stop'], ['stop']]]);
});

/** Eight plates of one kind. A bearing goes in from the marked face of four, and from the other face of the rest. */
const plates = [0, 1, 2, 3, 4, 5, 6, 7], marked = (i: number): boolean => i % 4 < 2, flipped = (i: number): boolean => i % 2 === 1, up = (i: number): boolean => marked(i) !== flipped(i);
const plateParts = plates.flatMap((i): Part[] => [{ id: `plate${i}`, type: 'plate', at: [i * 100, 0, 0], size: [40, 40, 3], ...(flipped(i) ? { flipped: true } : {}) }, { id: `bearing${i}`, type: 'bearing', at: [i * 100, 0, up(i) ? 4 : -4], size: [8, 8, 4], ...(flipped(i) ? { flipped: true } : {}) }]);
const fit = (i: number): Json => ({ part: occ(`bearing${i}`), how: place([0, 0, up(i) ? 1 : -1]) });

test('one join for each face plays each as one step and its three copies', () => {
  const faces = [plates.filter(marked), plates.filter(i => !marked(i))];
  const { guide, codes } = compiled(plateParts, [
    { id: 'clean', verb: 'prepare', base: { part: { name: 'plate' } }, operations: [{ id: 'bore', faces: [{ part: { name: 'plate' }, groups: ['fg_00000001'] }] }] },
    ...faces.map((own, k) => ({ id: `face${k}`, base: { result: 'clean', origin: occ(...own.map(i => `plate${i}`)) }, inputs: own.map(fit) })),
  ]);
  assert.deepEqual(codes, []);
  assert.deepEqual(guide.pages.filter(({ id }) => id.includes('face')).map(({ id }) => id), ['js_face0', 'js_face0_copies', 'js_face1', 'js_face1_copies']);
  assert.deepEqual(guide.copies.filter(({ id }) => id.includes('face')).map(({ copies }) => copies), [3, 3]);
});
