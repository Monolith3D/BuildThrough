import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { presentationProblems } from '../../server/joins/views.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import type { Track } from '../../server/joins/compile.ts';
import { sampleTimelineState, type TimelineSequence } from '../../core/stage-timeline.js';
import type { Occurrence, Project } from '../../server/joins/project.ts';

type Part = { id: string; at?: number[]; size?: number[]; head?: number[]; turned?: boolean };
type Segment = { stepKey: string; tracks: Track[] };
const design = (parts: Part[], connections: { id: string; members: { occId: string; role: string }[] }[] = []): Project => {
  const occ = new Map(parts.map(({ id, at = [0, 0, 0], size = [2, 2, 2], head, turned }) => [id, { key: 'occ|' + id, occId: id, geomId: id, name: id, path: [id], scope: [], center: at,
    world: turned ? [[-1, 0, 0, at[0]], [0, -1, 0, at[1]], [0, 0, 1, at[2]], [0, 0, 0, 1]] : [[1, 0, 0, at[0]], [0, 1, 0, at[1]], [0, 0, 1, at[2]], [0, 0, 0, 1]],
    box: { min: at.map((v, k) => v - (size[k] ?? 0) / 2), max: at.map((v, k) => v + (size[k] ?? 0) / 2) }, local: { min: size.map(v => -v / 2), max: size.map(v => v / 2) }, fastener: head ? { axis: head, head } : null, deflection: null } as unknown as Occurrence]));
  const sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: (id: string) => occ.get(id) };
  const facts = connections.map(c => ({ kind: 'fastens', status: 'verified', axis: null, pattern: '', ...c }));
  return { dataset: 'named', projectId: 'named', root: '.', occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(), space: { axes: [], dimensions: [], source: 'matrix' }, connections: facts,
    connectionsOf: new Map([...occ.keys()].map(id => [id, facts.filter(c => c.members.some(m => m.occId === id))])), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set() } as unknown as Project;
};
const compile = (project: Project, joins: { id: string }[], labels: Record<string, Record<string, string>> = {}) => {
  const graph = emptyGraph('named'), problems: Problem[] = [];
  graph.joins = joins.map(j => normalizeJoin(j, problems)).filter(j => !!j);
  assert.deepEqual(problems, []);
  graph.presentation = { steps: Object.fromEntries(joins.map(j => [j.id, { title: j.id, ...(labels[j.id] ? { labels: labels[j.id] } : {}) }])) };
  const model = buildModel(project, graph), compiled = compileGraph(model, { beatMs: 500 });
  const seq = (compiled.doc as { seq: TimelineSequence & { stageTimelines: Record<string, { segments: Segment[] }> } }).seq;
  const tracks = (id: string): Track[] => Object.values(seq.stageTimelines).flatMap(t => t.segments).filter(s => s.stepKey.startsWith('js_' + id)).flatMap(s => s.tracks);
  return { seq, tracks, codes: [...model.problems, ...model.samples.flatMap(s => s.problems), ...compiled.errors].filter(p => !p.warning).map(p => p.code) };
};
const base = { id: 'fit', base: { part: { occ: ['frame'] } }, inputs: [{ part: { occ: ['clamp'] }, how: { kind: 'place', dir: '+z', distance: 20 } }, { part: { occ: ['screw'] }, how: { kind: 'screw', distance: 20 } }] };
const clamped = () => design([{ id: 'frame', at: [0, 0, -10], size: [40, 40, 10] }, { id: 'clamp', size: [20, 20, 4] }, { id: 'screw', at: [0, 0, 1], size: [3, 3, 12], head: [0, 0, 1] }]);

test('one move names each parts entry apart, and its screw turns as it backs out', () => {
  const { tracks, codes } = compile(clamped(), [base, { id: 'loosen', verb: 'actuate', base: { result: 'fit' }, parts: [{ occ: ['clamp'] }, { occ: ['screw'] }], motion: { kind: 'translate', dir: '+z', distance: 1 } } as { id: string }], { loosen: { 0: 'Belt clamp', 1: 'Clamp screw' } });
  assert.deepEqual(codes, []);
  const [clamp, screw] = ['clamp', 'screw'].map(id => tracks('loosen').find(t => t.target === 'occ|' + id));
  assert.equal(clamp?.setName, 'Belt clamp');
  assert.equal(screw?.setName, 'Clamp screw');
  assert.notEqual(clamp?.set, screw?.set);
  assert.deepEqual([clamp?.to, screw?.to], [[0, 0, 1], [0, 0, 1]]);
  assert.equal(clamp?.behaviors?.['screwIn'], undefined);
  assert.equal(screw?.behaviors?.['screwIn'], true);
});

test('a label names a parts entry the move has', () => {
  const graph = emptyGraph('named'), problems: Problem[] = [];
  const loosen = normalizeJoin({ id: 'loosen', verb: 'actuate', base: { result: 'fit' }, parts: [{ occ: ['clamp'] }, { occ: ['screw'] }], motion: { kind: 'translate', dir: '+z', distance: 1 } }, problems);
  assert.ok(loosen);
  graph.joins = [loosen];
  const codes = (labels: Record<string, string>): string[] => { graph.presentation = { steps: { loosen: { title: 'Loosen', labels } } }; return presentationProblems(graph).map(p => p.code); };
  assert.ok(!codes({ 0: 'Belt clamp', 1: 'Clamp screw' }).includes('BAD_SHAPE'));
  assert.ok(codes({ 2: 'Nothing' }).includes('BAD_SHAPE'));
});

test('a direction in the own frame of a part moves the turned twin the other way in the same step', () => {
  const project = design([{ id: 'frame', at: [0, 0, -10], size: [80, 80, 10] }, { id: 'right', at: [20, 0, 0], size: [10, 10, 4] }, { id: 'left', at: [-20, 0, 0], size: [10, 10, 4], turned: true }]);
  const { tracks, codes } = compile(project, [
    { id: 'fit', base: { part: { occ: ['frame'] } }, inputs: ['right', 'left'].map(id => ({ part: { occ: [id] }, how: { kind: 'place', dir: '+z', distance: 20 } })) } as { id: string },
    { id: 'pull', verb: 'actuate', base: { result: 'fit' }, parts: [{ occ: ['right'] }, { occ: ['left'] }], motion: { kind: 'translate', dir: 'part:+x', through: { occ: ['right', 'left'] }, distance: 5 } } as { id: string }]);
  assert.deepEqual(codes, []);
  assert.deepEqual(['right', 'left'].map(id => tracks('pull').find(t => t.target === 'occ|' + id)?.to?.map(v => v + 0)), [[5, 0, 0], [-5, 0, 0]]);
});

test('a washer and nut may go on after their screw, a loose nut without that thread may not', () => {
  const project = design([{ id: 'frame', at: [0, 0, 0], size: [40, 40, 10] }, { id: 'screw', at: [0, 0, -2], size: [3, 3, 24], head: [0, 0, 1] }, { id: 'washer', at: [0, 0, -6], size: [7, 7, 1] }, { id: 'nut', at: [0, 0, -8], size: [6, 6, 3] }],
    [{ id: 'joint', members: [{ occId: 'screw', role: 'fastener' }, { occId: 'frame', role: 'clamped' }, { occId: 'washer', role: 'clamped' }, { occId: 'nut', role: 'threaded-into' }] }]);
  const joins = (nut: object) => [{ id: 'drive', base: { part: { occ: ['frame'] } }, inputs: [{ part: { occ: ['screw'] }, how: { kind: 'screw', distance: 30 } }] } as { id: string },
    { id: 'close', base: { result: 'drive' }, inputs: [{ part: { occ: ['washer'] }, how: { kind: 'place', dir: '-z', distance: 15 } }, { part: { occ: ['nut'] }, ...nut }] } as { id: string }];
  assert.deepEqual(compile(project, joins({ how: { kind: 'screw', dir: '-z', distance: 15 }, threadedOnto: { occ: ['screw'] } })).codes, []);
  assert.ok(compile(project, joins({ how: { kind: 'place', dir: '-z', distance: 15 } })).codes.includes('CONNECTION_ORDER'));
});

test('a washer that only comes after the nut is reported', () => {
  const project = design([{ id: 'frame', at: [0, 0, 0], size: [40, 40, 10] }, { id: 'screw', at: [0, 0, -2], size: [3, 3, 24], head: [0, 0, 1] }, { id: 'washer', at: [0, 0, -6], size: [7, 7, 1] }, { id: 'nut', at: [0, 0, -8], size: [6, 6, 3] }],
    [{ id: 'joint', members: [{ occId: 'screw', role: 'fastener' }, { occId: 'frame', role: 'clamped' }, { occId: 'washer', role: 'clamped' }, { occId: 'nut', role: 'threaded-into' }] }]);
  const { codes } = compile(project, [
    { id: 'drive', base: { part: { occ: ['frame'] } }, inputs: [{ part: { occ: ['screw'] }, how: { kind: 'screw', distance: 30 } }] } as { id: string },
    { id: 'close', base: { result: 'drive' }, inputs: [{ part: { occ: ['nut'] }, how: { kind: 'screw', dir: '-z', distance: 15 }, threadedOnto: { occ: ['screw'] } }] } as { id: string },
    { id: 'late', base: { result: 'close' }, inputs: [{ part: { occ: ['washer'] }, how: { kind: 'place', dir: '-z', distance: 15 } }] } as { id: string }]);
  assert.ok(codes.includes('CONNECTION_ORDER'));
});

test('a unit built turned over and then turned back stays at its CAD attitude after it is installed', () => {
  const project = design([{ id: 'frame', at: [0, 0, -30], size: [80, 80, 10] }, { id: 'plate', size: [20, 20, 4] }, { id: 'spacer', at: [0, 0, -5], size: [6, 6, 6] }, { id: 'cover', at: [30, 0, -20], size: [8, 8, 4] }]);
  const pivot = { part: { occ: ['plate'] }, point: [0, 0, 0] };
  const { seq, codes } = compile(project, [
    { id: 'bench', workingFrame: { axis: '+x', pivot, angle: 180 }, base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['spacer'] }, how: { kind: 'place', dir: '-z', distance: 20 } }] } as { id: string },
    { id: 'over', verb: 'actuate', base: { result: 'bench' }, motion: { kind: 'turn', axis: '+x', pivot, angle: 180 } } as { id: string },
    { id: 'install', base: { part: { occ: ['frame'] } }, inputs: [{ result: 'over', how: { kind: 'place', dir: '+z', distance: 40 } }] } as { id: string },
    { id: 'next', base: { result: 'install' }, inputs: [{ part: { occ: ['cover'] }, how: { kind: 'place', dir: '+z', distance: 20 } }] } as { id: string }]);
  assert.deepEqual(codes, []);
  const steps = (seq as unknown as { steps: { key: string }[] }).steps;
  const q = sampleTimelineState(seq, steps.findIndex(s => s.key === 'js_next'), 500).rotation['occ|plate'];
  assert.ok(!q || Math.abs(Math.abs(q[3] ?? 0) - 1) < 1e-6, `the plate ends upright, not ${JSON.stringify(q)}`);
});

test('a part short of its seat in a unit built turned over is pushed home from where it stopped', () => {
  const project = design([{ id: 'pin', size: [2, 2, 30] }, { id: 'pulley', size: [8, 8, 6] }]);
  const { seq, codes } = compile(project, [
    { id: 'bench', workingFrame: { axis: '+x', pivot: { part: { occ: ['pin'] }, point: [0, 0, 0] }, angle: 180 }, base: { part: { occ: ['pin'] } }, inputs: [{ part: { occ: ['pulley'] }, how: { kind: 'place', dir: '-z', distance: 25 }, short: 2 }] } as { id: string },
    { id: 'align', verb: 'push', base: { result: 'bench' }, parts: [{ occ: ['pulley'] }] } as { id: string }]);
  assert.deepEqual(codes, []);
  const steps = (seq as unknown as { steps: { key: string }[] }).steps;
  const z = (key: string, at: number) => Math.round((sampleTimelineState(seq, steps.findIndex(s => s.key === key), at).pose['occ|pulley']?.[2] ?? 0) * 1e6) / 1e6;
  assert.deepEqual([z('js_bench', 1e6), z('js_align', 0), z('js_align', 1e6)], [2, 2, 0]);
});

test('a part added after a unit is turned back leaves the installed unit at its CAD attitude', () => {
  const project = design([{ id: 'frame', at: [0, 0, -30], size: [80, 80, 10] }, { id: 'plate', size: [20, 20, 4] }, { id: 'spacer', at: [0, 0, -5], size: [6, 6, 6] }, { id: 'cap', at: [0, 0, 5], size: [6, 6, 6] }, { id: 'cover', at: [30, 0, -20], size: [8, 8, 4] }]);
  const pivot = { part: { occ: ['plate'] }, point: [0, 0, 0] };
  const { seq, codes } = compile(project, [
    { id: 'bench', workingFrame: { axis: '+x', pivot, angle: 180 }, base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['spacer'] }, how: { kind: 'place', dir: '-z', distance: 20 } }] } as { id: string },
    { id: 'over', verb: 'actuate', base: { result: 'bench' }, motion: { kind: 'turn', axis: '+x', pivot, angle: 180 } } as { id: string },
    { id: 'add', base: { result: 'over' }, inputs: [{ part: { occ: ['cap'] }, how: { kind: 'place', dir: '+z', distance: 20 } }] } as { id: string },
    { id: 'install', base: { part: { occ: ['frame'] } }, inputs: [{ result: 'add', how: { kind: 'place', dir: '+z', distance: 40 } }] } as { id: string },
    { id: 'next', base: { result: 'install' }, inputs: [{ part: { occ: ['cover'] }, how: { kind: 'place', dir: '+z', distance: 20 } }] } as { id: string }]);
  assert.deepEqual(codes, []);
  const steps = (seq as unknown as { steps: { key: string }[] }).steps;
  const { rotation } = sampleTimelineState(seq, steps.findIndex(s => s.key === 'js_next'), 500);
  for (const id of ['plate', 'spacer', 'cap']) {
    const q = rotation['occ|' + id];
    assert.ok(!q || Math.abs(Math.abs(q[3] ?? 0) - 1) < 1e-6, `${id} ends upright, not ${JSON.stringify(q)}`);
  }
});
