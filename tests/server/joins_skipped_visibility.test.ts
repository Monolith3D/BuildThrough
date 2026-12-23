import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { timelineBoundary, type TimelineSequence } from '../../server/sequence/stage-timeline.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { emptyGraph, normalizeJoin, normalizePresentation, type Problem } from '../../server/joins/model.ts';
import type { Project } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';

const shared = ['frame', 'bolt', 'plate', 'pin'], only: Record<string, string[]> = { plain: ['cap'], clipped: ['clip'] };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-skipped-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
fs.mkdirSync(path.join(root, 'core'));
fs.writeFileSync(path.join(root, 'core/datasets.registry.json'), JSON.stringify({ datasets: { skipped: { manifest: 'manifest.json', smartObjects: 'smart.json' } } }));
fs.writeFileSync(path.join(root, 'smart.json'), JSON.stringify({ descriptors: { 'test/belt': { kind: 'belt', states: { routed: {} } } } }));
const design = (builds: string[]): Project => {
  const ids = [...shared, ...builds.flatMap(b => only[b] ?? [])];
  const occ = new Map(ids.map((id, n) => [id, { key: 'occ|' + id, occId: id, geomId: id, name: id, path: [id], scope: [], center: [n * 30, 0, 0], world: [[1, 0, 0, n * 30], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]],
    box: { min: [n * 30 - 2, -2, -2], max: [n * 30 + 2, 2, 2] }, local: { min: [-2, -2, -2], max: [2, 2, 2] }, fastener: null, deflection: null, meta: {} }]));
  const samples = builds.map(b => ({ key: b, params: { build: b }, family: b, label: b, code: b, evaluation: b, occIds: new Set([...shared, ...(only[b] ?? [])]), seatsHash: b, stored: true, seat: (id: string) => occ.get(id) }));
  return { dataset: 'skipped', projectId: 'skipped', root, occ, samples, checkSamples: new Map(samples.map(s => [s.key, s])), references: new Map(), space: { axes: [], dimensions: [], source: 'matrix' }, connections: [],
    connectionsOf: new Map(ids.map(id => [id, []])), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set() } as unknown as Project;
};
const place = { kind: 'place', dir: '+z', distance: 20 }, part = (id: string) => ({ part: { occ: [id] }, how: place });
const joins = [
  { id: 'loop', verb: 'smart', descriptor: 'test/belt', initial: 'routed', initialVisible: true },
  { id: 'frame_bolt', base: { part: { occ: ['frame'] } }, inputs: [part('bolt')] },
  { id: 'plate_pin', base: { part: { occ: ['plate'] } }, inputs: [part('pin')] },
  { id: 'fit_clip', walk: { after: 'plate_pin', scope: 'step' }, base: { result: 'frame_bolt' }, inputs: [part('clip')] },
  { id: 'plate_cap', base: { result: 'plate_pin' }, inputs: [part('cap')] },
  { id: 'fit_plate', base: { result: 'fit_clip' }, inputs: [{ result: 'plate_cap', how: place }] },
  { id: 'see_clip', verb: 'inspect', parts: [{ occ: ['clip'] }], walk: { after: 'fit_plate', scope: 'step' } },
  { id: 'see_cap', verb: 'inspect', base: { result: 'fit_plate' }, parts: [{ occ: ['cap'] }], walk: { after: 'see_clip', scope: 'step' } },
];
const disjoint = (seq: TimelineSequence): void => {
  for (const { segments } of Object.values(seq.stageTimelines ?? {})) for (const s of segments ?? []) for (const v of [s.visibility, s.bridgeBefore?.visibility]) assert.deepEqual((v?.reveal ?? []).filter(k => v?.hide?.includes(k)), []);
};
const shows = (builds: string[], build: string) => {
  const graph = emptyGraph('skipped'), problems: Problem[] = [];
  graph.joins = joins.map(j => normalizeJoin({ ...j, chapter: 'Build' }, problems)).filter(j => !!j);
  graph.presentation = normalizePresentation({ steps: Object.fromEntries(joins.filter(j => j.id !== 'loop').map(j => [j.id, { title: j.id }])) }, problems);
  assert.deepEqual(problems, []);
  const seq = (compileGraph(buildModel(design(builds), graph), { beatMs: 500 }).doc as unknown as { seq: TimelineSequence }).seq;
  disjoint(seq);
  const own = new Set(['belt|loop', ...[...shared, ...(only[build] ?? [])].map(id => 'occ|' + id)]);
  return (join: string) => {
    const step = seq.steps.findIndex(s => s.key === 'js_' + join);
    assert(step >= 0, join);
    return timelineBoundary(seq, step).visible.filter(k => own.has(k)).map(k => k.replace(/^(occ|belt)\|/, '')).sort();
  };
};

test('a step of another configuration leaves nothing on screen', () => {
  const plain = shows(['plain', 'clipped'], 'plain'), clipped = shows(['plain', 'clipped'], 'clipped');
  assert.deepEqual(plain('plate_pin'), ['pin', 'plate']);
  assert.deepEqual(plain('plate_cap'), ['cap', 'pin', 'plate']);
  assert.deepEqual(clipped('fit_clip'), ['bolt', 'clip', 'frame', 'loop']);
  assert.deepEqual(clipped('fit_plate'), ['bolt', 'clip', 'frame', 'loop', 'pin', 'plate']);
  assert.deepEqual(plain('fit_plate'), ['bolt', 'cap', 'frame', 'loop', 'pin', 'plate']);
});

test('a page without movement shows what a skipped page took away', () => {
  const plain = shows(['plain', 'clipped'], 'plain'), clipped = shows(['plain', 'clipped'], 'clipped');
  assert.deepEqual(clipped('see_clip'), ['clip']);
  assert.deepEqual(plain('see_cap'), ['bolt', 'cap', 'frame', 'loop', 'pin', 'plate']);
});

test('configurations compiled together show what each shows alone', () => {
  for (const [build, steps] of [['plain', ['frame_bolt', 'plate_pin', 'plate_cap', 'fit_plate', 'see_cap']], ['clipped', ['frame_bolt', 'plate_pin', 'fit_clip', 'fit_plate', 'see_clip']]] as const) {
    const alone = shows([build], build), together = shows(['plain', 'clipped'], build);
    for (const step of steps) assert.deepEqual(together(step), alone(step), `${build} ${step}`);
  }
});
