// What makes the next step read as the same assembly going on: a bench scene that is looked at and then moved further,
// and the three warnings for guides that lose the reader. Synthetic boxes stand in for a jig on a bar, for plates
// that each take a bearing, and for a panel with a bearing in each corner.
//
// Run from the repository root: node --test tests/server/joins_step_continuity.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileGraph } from '../../server/joins/compile.ts';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

type Json = Record<string, unknown>;
interface Part { id: string; type: string; at: Vec3; size?: Vec3; flipped?: true; standIn?: string }
function design(parts: Part[]): Project {
  const occ = new Map(parts.map(({ id, type, at, size = [10, 10, 10], flipped, standIn }): [string, Occurrence] => {
    const half = size.map(v => v / 2) as Vec3, s = flipped ? -1 : 1, world = [[1, 0, 0, at[0]], [0, s, 0, at[1]], [0, 0, s, at[2]], [0, 0, 0, 1]];
    return [id, { key: `occ|${id}`, occId: id, geomId: type, name: type, path: [id], scope: [], world, box: { min: at.map((v, i) => v - (half[i] ?? 0)) as Vec3, max: at.map((v, i) => v + (half[i] ?? 0)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half }, center: at, fastener: null, deflection: null,
      ...(standIn ? { narration: { descriptor: standIn, source: { file: `${standIn}.step`, sha256: '0'.repeat(64) }, path: type, transform: world.flat() } } : {}) } as Occurrence];
  }));
  const lent = new Map([...occ].filter(([, { narration }]) => narration)), own = new Set([...occ.keys()].filter(id => !lent.has(id)));
  const sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: own, narration: lent, seatsHash: 'one', seat: (id: string) => occ.get(id) } as unknown as Sample;
  return { dataset: 'continuity', root: process.cwd(), occ, samples: [sample], checkSamples: new Map([['one', sample]]), space: { axes: [], dimensions: [] }, connections: [], connectionsOf: new Map(), factsHash: 'one', contentHash: 'one', background: new Set() } as unknown as Project;
}
function compiled(parts: Part[], joins: Json[], cameras: Record<string, Json> = {}) {
  const graph: Graph = emptyGraph('continuity'), problems: Problem[] = [];
  graph.joins = joins.flatMap(join => normalizeJoin({ chapter: 'Prepare', ...join }, problems) ?? []);
  assert.deepEqual(problems, []);
  graph.presentation = { steps: Object.fromEntries(joins.map(({ id }) => [String(id), { title: String(id), copies: 'Do the others', ...(cameras[String(id)] ? { camera: { reason: 'The corner', ...cameras[String(id)] } } : {}) }])) } as Graph['presentation'];
  const model = buildModel(design(parts), graph), { guide, warnings } = compileGraph(model);
  return { model, guide, codes: model.samples.flatMap(sm => sm.problems).filter(p => !p.warning).map(p => p.code), told: warnings.filter(({ code }) => /^(SCENE_REPLACED|UNIT_REPEATED|SIBLING_VIEW_DIFFERS)$/.test(code)).map(({ code, join, message }) => ({ code, join, message })) };
}
const place = (dir: Vec3): Json => ({ kind: 'place', dir, distance: 20 }), occ = (...ids: string[]): Json => ({ occ: ids });

const jig = (name: string): Part => ({ id: `occ_narr_${name}_occ_jig`, type: 'jig', at: [0, 0, 100], standIn: name });
const slideOn = (base: string, parts: Json[]): Json => ({ id: 'slide_on', verb: 'actuate', base: { result: base }, parts, motion: { kind: 'translate', dir: [0, 0, -1], distance: 40 } });

test('a look goes on with a scene on the bench, and the next move picks the parts up where they were left', () => {
  const ready = jig('ready'), { model, guide, codes, told } = compiled([{ id: 'bar', type: 'bar', at: [0, 0, 0] }, ready], [
    { id: 'lay_out', verb: 'inspect', parts: [occ('bar'), occ(ready.id)] }, slideOn('lay_out', [occ(ready.id)]),
    { id: 'drill', verb: 'inspect', base: { result: 'slide_on' }, parts: [occ('bar')], operations: [{ id: 'holes', faces: [{ part: occ('bar'), groups: ['fg_00000001'] }] }] },
    { id: 'slide_off', verb: 'actuate', base: { result: 'drill' }, parts: [occ(ready.id)], motion: { kind: 'translate', dir: [0, 0, 1], distance: 40 } },
  ]);
  assert.deepEqual([codes, told], [[], []]);
  const poses = (join: string): unknown[] => { const sm = model.samples[0]; return [sm?.posesBefore.get(join)?.get(ready.id), sm?.posesAfter.get(join)?.get(ready.id)]; };
  assert.equal(new Set(guide.pages.map(page => page.shows)).size, 1, 'the same parts on every page');
  assert.deepEqual(poses('slide_off').map(pose => (pose as Vec3 | undefined)?.[2]), [-40, 0]);
});

test('the same jig and bar brought back as others are told, and a really new scene is not', () => {
  const [ready, seated] = [jig('ready'), { ...jig('seated'), at: [0, 0, 60] as Vec3 }], parts: Part[] = [{ id: 'bar', type: 'bar', at: [0, 0, 0] }, { id: 'lid', type: 'lid', at: [90, 0, 0] }, ready, seated];
  const { told } = compiled(parts, [
    { id: 'lay_out', verb: 'reference', parts: [occ(ready.id)] }, { ...slideOn('lay_out', [occ(ready.id)]), context: { participants: [{ id: 'bar', source: { part: occ('bar') } }], reason: 'What it slides onto' } },
    { id: 'drill', verb: 'inspect', parts: [occ('bar'), occ(seated.id)] }, { id: 'look_at_lid', verb: 'inspect', parts: [occ('lid')] },
  ]);
  assert.deepEqual(told.map(({ code, join }) => [code, join]), [['SCENE_REPLACED', 'drill']]);
  assert.match(told[0]?.message ?? '', /\(bar, jig\)/);
});

/** Eight plates of one kind. A bearing goes in from the marked face of four, and from the other face of the rest. */
const plates = [0, 1, 2, 3, 4, 5, 6, 7], marked = (i: number): boolean => i % 4 < 2, flipped = (i: number): boolean => i % 2 === 1, up = (i: number): boolean => marked(i) !== flipped(i);
const plateParts = plates.flatMap((i): Part[] => [{ id: `plate${i}`, type: 'plate', at: [i * 100, 0, 0], size: [40, 40, 3], ...(flipped(i) ? { flipped: true } : {}) }, { id: `bearing${i}`, type: 'bearing', at: [i * 100, 0, up(i) ? 4 : -4], size: [8, 8, 4], ...(flipped(i) ? { flipped: true } : {}) }]);
const frame: Part = { id: 'frame', type: 'frame', at: [350, 40, 0], size: [900, 20, 20] };
const fit = (i: number): Json => ({ part: occ(`bearing${i}`), how: place([0, 0, up(i) ? 1 : -1]) });

test('plates that each get a step of their own for the same bearing are told once for each face', () => {
  const { codes, told } = compiled([...plateParts, frame], [...plates.map(i => ({ id: `fit${i}`, base: { part: occ(`plate${i}`) }, inputs: [fit(i)] })),
    { id: 'install', chapter: 'Install', base: { part: occ('frame') }, inputs: plates.map(i => ({ result: `fit${i}`, how: place([0, -1, 0]) })) }]);
  assert.deepEqual(codes, []);
  assert.deepEqual(told.map(({ code, join }) => [code, join]), [['UNIT_REPEATED', 'fit0'], ['UNIT_REPEATED', 'fit2']]);
  assert.deepEqual(told.map(({ message }) => message.match(/fit\d/g)), [['fit1', 'fit4', 'fit5', 'fit0'], ['fit3', 'fit6', 'fit7', 'fit2']]);
});

test('of units built in two steps each, the first step is the one to join up, and a unit built in one step is no copy of them', () => {
  const spacers = [0, 1, 2].map((i): Part => ({ id: `spacer${i}`, type: 'spacer', at: [i * 100, 0, 12], size: [8, 8, 4] })), rows = [0, 1, 2].flatMap((i): Part[] => [{ id: `plate${i}`, type: 'plate', at: [i * 100, 0, 0], size: [40, 40, 3] }, { id: `bearing${i}`, type: 'bearing', at: [i * 100, 0, 4], size: [8, 8, 4] }]);
  const down = (id: string): Json => ({ part: occ(id), how: place([0, 0, 1]) });
  const { told } = compiled([...rows, ...spacers, frame], [...[0, 1].flatMap(i => [{ id: `first${i}`, base: { part: occ(`plate${i}`) }, inputs: [down(`bearing${i}`)] }, { id: `then${i}`, base: { result: `first${i}` }, inputs: [down(`spacer${i}`)] }]), { id: 'at_once', base: { part: occ('plate2') }, inputs: [down('bearing2'), down('spacer2')] },
    { id: 'install', chapter: 'Install', base: { part: occ('frame') }, inputs: ['then0', 'then1', 'at_once'].map(result => ({ result, how: place([0, -1, 0]) })) }]);
  assert.deepEqual(told.map(({ code, join, message }) => [code, join, message.includes('first1'), message.includes('at_once')]), [['UNIT_REPEATED', 'first0', true, false]]);
});

test('one join for each face plays each as one step and its three copies', () => {
  const faces = [plates.filter(marked), plates.filter(i => !marked(i))];
  const { guide, codes, told } = compiled(plateParts, [
    { id: 'clean', verb: 'prepare', base: { part: { name: 'plate' } }, operations: [{ id: 'bore', faces: [{ part: { name: 'plate' }, groups: ['fg_00000001'] }] }] },
    ...faces.map((own, k) => ({ id: `face${k}`, base: { result: 'clean', origin: occ(...own.map(i => `plate${i}`)) }, inputs: own.map(fit) })),
  ]);
  assert.deepEqual([codes, told], [[], []]);
  assert.deepEqual(guide.pages.filter(({ id }) => id.includes('face')).map(({ id }) => id), ['js_face0', 'js_face0_copies', 'js_face1', 'js_face1_copies']);
  assert.deepEqual(guide.copies.filter(({ id }) => id.includes('face')).map(({ copies }) => copies), [3, 3]);
});

test('a corner seen from another height or distance than the one before it is told, a mirrored view is not', () => {
  const parts: Part[] = [{ id: 'panel', type: 'panel', at: [0, 0, 0], size: [200, 200, 3] }, ...[-80, 80].map((x, i): Part => ({ id: `bearing${i}`, type: 'bearing', at: [x, -80, 4], size: [8, 8, 4] }))];
  const joins: Json[] = [0, 1].map(i => ({ id: `corner${i}`, base: i ? { result: 'corner0' } : { part: occ('panel') }, inputs: [{ part: occ(`bearing${i}`), how: place([0, 0, 1]) }] }));
  const all = (view: string, zoom: number) => compiled(parts, joins, { corner0: { view: 'FRONT+LEFT+TOP', zoom: 0.35, focus: [{ part: occ('bearing0') }] }, corner1: { view, zoom, focus: [{ part: occ('bearing1') }] } }).told;
  const told = (view: string, zoom: number): (string | undefined)[][] => all(view, zoom).map(({ code, join }) => [code, join]), said = (view: string, zoom: number): string => all(view, zoom)[0]?.message ?? '';
  assert.deepEqual(told('FRONT+RIGHT+TOP', 0.35), []);
  assert.deepEqual(told('FRONT+RIGHT+TOP', 0.42), [['SIBLING_VIEW_DIFFERS', 'corner1']]);
  assert.deepEqual(told('FRONT+TOP', 0.35), [['SIBLING_VIEW_DIFFERS', 'corner1']]);
  assert.match(said('FRONT+RIGHT+TOP', 0.42), /1\.20 times closer/);
  assert.match(said('FRONT+RIGHT+TOP', 0.28), /1\.25 times farther away/);
});
