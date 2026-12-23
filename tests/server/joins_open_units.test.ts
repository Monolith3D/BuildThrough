import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BuildPage } from '../../core/guide.ts';
import { openGuide } from './opened_guide.support.ts';
import type { Cart } from '../../server/sequence/carts.ts';
import type { TimelineSequence } from '../../server/sequence/stage-timeline.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { emptyGraph, normalizeJoin, normalizePresentation, type Problem } from '../../server/joins/model.ts';
import type { Project } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';

const ids = ['frame', 'bolt', 'plate', 'pin', 'cap'];
const design = (): Project => {
  const occ = new Map(ids.map((id, n) => [id, { key: 'occ|' + id, occId: id, geomId: id, name: id, path: [id], scope: [], center: [n * 30, 0, 0], world: [[1, 0, 0, n * 30], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]],
    box: { min: [n * 30 - 2, -2, -2], max: [n * 30 + 2, 2, 2] }, local: { min: [-2, -2, -2], max: [2, 2, 2] }, fastener: null, deflection: null, meta: {} }]));
  const sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: (id: string) => occ.get(id) };
  return { dataset: 'open', projectId: 'open', root: '.', occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(), space: { axes: [], dimensions: [], source: 'matrix' }, connections: [],
    connectionsOf: new Map(ids.map(id => [id, []])), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set() } as unknown as Project;
};
const place = { kind: 'place', dir: '+z', distance: 20 };
const plate = [{ id: 'plate_pin', name: 'Plate assembly', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['pin'] }, how: place }] }];
const frame = [
  { id: 'frame_bolt', name: 'Frame assembly', base: { part: { occ: ['frame'] } }, inputs: [{ part: { occ: ['bolt'] }, how: place }] },
  { id: 'fit_plate', name: 'Frame assembly', base: { result: 'frame_bolt' }, inputs: [{ result: 'plate_pin', how: place }] },
  { id: 'fit_cap', name: 'Frame assembly', base: { result: 'fit_plate' }, inputs: [{ part: { occ: ['cap'] }, how: place }] },
];
const look = { id: 'look', verb: 'inspect', parts: [{ occ: ids }] };
const compile = (joins: { id: string }[], presentation = {}) => {
  const graph = emptyGraph('open'), problems: Problem[] = [];
  graph.joins = joins.map(j => normalizeJoin(j, problems)).filter(j => !!j);
  graph.presentation = normalizePresentation({ steps: Object.fromEntries(joins.map(j => [j.id, { title: j.id }])), ...presentation }, problems);
  assert.deepEqual(problems, []);
  return (compileGraph(buildModel(design(), graph), { beatMs: 500 }).doc as unknown as { seq: TimelineSequence & { carts?: Cart[] } }).seq;
};
/** What the tracker folds on a page: closed units, and open ones that were in another before it. */
const labels = (seq: ReturnType<typeof compile>, join: string): string[] => {
  const guide = openGuide(seq), at = guide.pages.findIndex(page => page.id.startsWith('js_' + join)), before = guide.pages[at - 1];
  return guide.carts(before ? new BuildPage(guide, before.page, -1) : null).filter(cart => cart.unit && (!cart.open || cart.inside)).map(cart => cart.name).sort();
};

test('an open unit is one row from the step after it went into another unit', () => {
  const open = compile([...plate, ...frame], { openUnits: true });
  assert.deepEqual(labels(open, 'plate_pin'), []);
  assert.deepEqual(labels(open, 'fit_plate'), []);
  assert.deepEqual(labels(open, 'fit_cap'), ['Plate assembly']);
  const closed = compile([...plate, ...frame]);
  assert.ok(closed.carts?.every(c => !('open' in c)));
  assert.deepEqual(labels(closed, 'fit_cap'), ['Frame assembly', 'Plate assembly']);
});

test('a bench look at the parts first leaves the units built from them their names', () => {
  const names = (seq: ReturnType<typeof compile>) => (seq.carts ?? []).map(c => c.label).sort();
  assert.deepEqual(names(compile([look, ...plate, ...frame])), ['Frame assembly', 'Plate assembly']);
});

test('openUnits is true or left out', () => {
  const problems: Problem[] = [];
  assert.deepEqual(normalizePresentation({ openUnits: 'yes' }, problems), {});
  assert.deepEqual(problems.map(p => p.code), ['BAD_SHAPE']);
});
