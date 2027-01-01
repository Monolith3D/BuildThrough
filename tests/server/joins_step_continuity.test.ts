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
import { buildModel } from '../../server/joins/resolve.ts';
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
function compiled(parts: Part[], joins: Json[], builds?: string[][]) {
  const graph: Graph = emptyGraph('continuity'), problems: Problem[] = [];
  graph.joins = joins.flatMap(join => normalizeJoin({ chapter: 'Prepare', ...join }, problems) ?? []);
  assert.deepEqual(problems, []);
  graph.presentation = { steps: Object.fromEntries(joins.map(({ id }) => [String(id), { title: String(id), copies: 'Do the others' }])) };
  const model = buildModel(design(parts, builds), graph), { guide } = compileGraph(model);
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

test('a step that lends another part adds it to what the scene has, in the builds that have it, and lends nothing twice', () => {
  const ready = jig('ready'), lend = (...ids: string[]): Json => ({ context: { participants: ids.map(id => ({ id, source: { part: occ(id) } })), reason: 'What it works on' } });
  const parts: Part[] = [{ id: 'bar', type: 'bar', at: [0, 0, 0] }, { id: 'stop', type: 'stop', at: [0, 0, 90] }, ready];
  for (let n = 2; n < 32; n++) {
    const verbs = [...n.toString(2)].slice(1).map(bit => bit === '1' ? 'actuate' : 'inspect');
    verbs.forEach((_, later) => { for (const again of [['stop'], ['bar', 'stop'], ['stop', 'bar']]) {
      const name = `${verbs.join(', ')}, ${again.join(' and ')} at ${String(later + 1)}`, { model, guide, codes } = compiled(parts, [{ id: 'step0', verb: 'inspect', parts: [occ(ready.id)], ...lend('bar') },
        ...verbs.map((verb, i) => ({ ...(verb === 'actuate' ? slideOn(`step${i}`, [occ(ready.id)]) : { verb, base: { result: `step${i}` }, parts: [occ(ready.id)] }), id: `step${i + 1}`, ...(i === later ? lend(...again) : {}) }))], [['bar', 'stop'], ['bar']]);
      assert.deepEqual([codes, guide.pages.length], [[], verbs.length + 1], name);
      const lent = model.samples.map(sm => guide.pages.map(page => sm.states.get(page.id)?.context?.participants.flatMap(member => member.kind === 'occurrence' ? member.sources : [])));
      assert.deepEqual(lent, [guide.pages.map((_page, i) => i > later ? ['bar', 'stop'] : ['bar']), guide.pages.map(() => ['bar'])], name);
      const own = model.samples.map(sm => new Set(guide.pages.map(page => sm.states.get(page.id)?.context?.participants[0]?.id)).size);
      assert.deepEqual(own, [1, 1], `${name}: the bar stays the same thing on screen`);
    } });
  }
});

test('a part that is lent again somewhere else moves there, and the others stay', () => {
  const ready = jig('ready'), lend = (...lent: [id: string, offset?: Vec3][]): Json => ({ context: { participants: lent.map(([id, offset]) => ({ id, source: { part: occ(id) }, ...(offset ? { offset } : {}) })), reason: 'What it works on' } });
  const { model, codes } = compiled([{ id: 'bar', type: 'bar', at: [0, 0, 0] }, { id: 'stop', type: 'stop', at: [0, 0, 90] }, ready], [
    { id: 'lay_out', verb: 'inspect', parts: [occ(ready.id)], ...lend(['bar'], ['stop']) }, { id: 'look', verb: 'inspect', base: { result: 'lay_out' }, parts: [occ(ready.id)], ...lend(['stop', [0, 0, 20]]) }, slideOn('look', [occ(ready.id)])]);
  const lent = ['js_lay_out', 'js_look', 'js_slide_on'].map(key => model.samples[0]?.states.get(key)?.context?.participants.map(member => member.kind === 'occurrence' ? [...member.sources, member.offset[2]] : []));
  assert.deepEqual([codes, lent], [[], [[['bar', 0], ['stop', 0]], [['bar', 0], ['stop', 20]], [['bar', 0], ['stop', 20]]]]);
});

test('a build that has nothing to look at in one step of a scene keeps what was lent to it', () => {
  const ready = jig('ready'), { model } = compiled([{ id: 'bar', type: 'bar', at: [0, 0, 0] }, { id: 'stop', type: 'stop', at: [0, 0, 90] }, ready], [
    { id: 'lay_out', verb: 'inspect', parts: [occ(ready.id), occ('stop')], context: { participants: [{ id: 'bar', source: { part: occ('bar') } }], reason: 'What it slides onto' } },
    { id: 'look', verb: 'inspect', base: { result: 'lay_out' }, parts: [occ('stop')] }, slideOn('look', [occ(ready.id)]),
  ], [['bar', 'stop'], ['bar']]);
  assert.deepEqual(model.samples.map(sm => ['js_look', 'js_slide_on'].map(key => { const state = sm.states.get(key); return state?.active ? state.context?.participants.length : null; })), [[1, 1], [null, 1]]);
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
