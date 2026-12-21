// The configurations a guide covers (graph covers, set-covers): the model, its checks, the proof and the compile read
// the covered configurations only, a graph that declares none reads every one as before, and the audit receipts read
// a change of them back. No geometry here: the joins written move nothing.
//
// Run from the repository root (after the browser build): node tests/server/joins_covers.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { ViewEntry } from '../../server/joins/views.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-covers-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
process.env['JOINS_DEFLECTION_FILE'] = path.join(root, 'part_deflection.json');
process.env['JOINS_SEQUENCE_DIR'] = path.join(root, 'served');
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
const { handle } = await import('../../server/joins/api.ts');
const { graphAt, readGraph } = await import('../../server/joins/store.ts');
const { covered, guideSamples, loadProject } = await import('../../server/joins/project.ts');
const { emptyGraph, normalizeCovers, physicalOf } = await import('../../server/joins/model.ts');
const { buildModel } = await import('../../server/joins/resolve.ts');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

type Json = Record<string, unknown>;
const codes = (answer: Json): string[] => ((answer['problems'] ?? []) as Json[]).map(p => String(p['code']));

test('an entry covers every configuration with all of its values, and no covers cover every configuration', () => {
  const sample = { params: { family: 'FI', material: 'M', build_x: 250 } };
  assert.equal(covered(undefined, sample), true);
  assert.equal(covered([{ family: 'FI' }], sample), true);
  assert.equal(covered([{ family: 'FL' }], sample), false);
  assert.equal(covered([{ family: 'FL' }, { family: 'FI', material: 'M' }], sample), true);
  assert.equal(covered([{ family: 'FI', material: 'P' }], sample), false);
  assert.deepEqual(normalizeCovers([{ family: 'FI', belt: 9 }], []), [{ family: 'FI', belt: '9' }]);
  for (const bad of [[], {}, [{}], [{ family: '' }], ['FI'], null]) {
    const problems: { code: string; message: string }[] = [];
    assert.equal(normalizeCovers(bad, problems), null, JSON.stringify(bad));
    assert.deepEqual(problems.map(p => p.code), ['BAD_SHAPE']);
  }
  // A graph that declares none is the same physical graph as before, so its kept checks and cache keys stay.
  const graph = emptyGraph('enclosure');
  assert.equal('covers' in physicalOf(graph), false);
  assert.notEqual(JSON.stringify(physicalOf({ ...graph, covers: [{ family: 'FI' }] })), JSON.stringify(physicalOf(graph)));
});

test('the model resolves the covered configurations only', async () => {
  const project = await loadProject('enclosure');
  const graph = emptyGraph('enclosure');
  const every = buildModel(project, graph).samples.map(s => s.sample.label);
  const fixed = buildModel(project, { ...graph, covers: [{ family: 'FI' }] }).samples.map(s => s.sample.label);
  assert.ok(every.some(l => l.startsWith('FL ')) && every.some(l => l.startsWith('FI ')), every.join(', '));
  assert.deepEqual(fixed, every.filter(l => l.startsWith('FI ')));
  assert.deepEqual(guideSamples(project, [{ family: 'FI' }]).map(s => s.label), fixed);
});

test('set-covers through the API: refusals for slips, the scoped model and configuration, read back from the receipts', async () => {
  let rev = readGraph('enclosure').rev;
  const write = async (op: Json): Promise<Json> => {
    const answer = await handle({ dataset: 'enclosure', expectedRev: rev, reason: 'The guide covers the fixed-frame panels.', ...op } as Json as { op: string }) as Json;
    if (answer['ok']) rev = answer['rev'] as number;
    return answer;
  };
  const added = await write({ op: 'add', join: { id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: ['*_Frame'] }] } });
  assert.equal(added['ok'], true, JSON.stringify(added['problems']));
  const before = rev;
  for (const covers of [[{ printer: 'FI' }], [{ family: 'FX' }], [], 'FI']) {
    const refused = await write({ op: 'set-covers', covers });
    assert.equal(refused['ok'], false, JSON.stringify(covers));
    assert.deepEqual(codes(refused), ['BAD_SHAPE'], JSON.stringify(refused['problems']));
  }
  const familiesOf = (answer: Json): string[] => ((answer['summary'] ?? answer['families']) as Json[]).map(f => String(f['family'])).sort();
  assert.deepEqual(familiesOf(await handle({ op: 'graph', dataset: 'enclosure' }) as Json), ['FI', 'FL']);
  const set = await write({ op: 'set-covers', covers: [{ family: 'FI' }] });
  assert.equal(set['ok'], true, JSON.stringify(set['problems']));
  assert.deepEqual(readGraph('enclosure').covers, [{ family: 'FI' }]);
  // Every op that reads the model reads the covered configurations only.
  assert.deepEqual(familiesOf(set), ['FI']);
  assert.deepEqual(familiesOf(await handle({ op: 'graph', dataset: 'enclosure' }) as Json), ['FI']);
  assert.deepEqual(familiesOf(await handle({ op: 'report', dataset: 'enclosure' }) as Json), ['FI']);
  const configuration = await handle({ op: 'configuration', dataset: 'enclosure' }) as Json;
  assert.deepEqual(configuration['covers'], [{ family: 'FI' }]);
  assert.ok((configuration['covered'] as string[]).length > 0 && (configuration['covered'] as string[]).every(l => l.startsWith('FI ')));
  // The receipts read the graph before the change back, and the graph after it.
  const now = readGraph('enclosure');
  assert.equal(graphAt('enclosure', now, before)?.graph.covers, undefined);
  assert.deepEqual(graphAt('enclosure', now, rev)?.graph.covers, [{ family: 'FI' }]);
  // null covers every configuration again.
  const cleared = await write({ op: 'set-covers', covers: null });
  assert.equal(cleared['ok'], true, JSON.stringify(cleared['problems']));
  assert.equal('covers' in readGraph('enclosure'), false);
  assert.deepEqual(familiesOf(cleared), ['FI', 'FL']);
  assert.deepEqual(graphAt('enclosure', readGraph('enclosure'), rev - 1)?.graph.covers, [{ family: 'FI' }]);
});

test('chapter cover alternatives use admitted teaching or completed-copy scenes', async () => {
  const {normalizeChapters} = await import('../../server/joins/model.ts');
  const {applyStepViews} = await import('../../server/joins/views.ts');
  const problems: {code:string;message:string}[]=[];
  const chapters=normalizeChapters({Prepare:{cover:['optional',{join:'repeat',scene:'copies'}]}},problems);
  assert.deepEqual(problems, []);
  const entries=[
    {step:{key:'optional',stageId:'bench',group:'Prepare'} as Json,join:{id:'optional'},follower:false},
    {step:{key:'taught',stageId:'bench',group:'Prepare'} as Json,join:{id:'repeat'},follower:false},
    {step:{key:'copies',stageId:'bench',group:'Prepare'} as Json,join:{id:'repeat'},follower:true,copies:true},
  ];
  const admission=[{key:'optional',samples:['on']},{key:'taught',samples:['on','off']},{key:'copies',samples:['on','off']}];
  assert.deepEqual(applyStepViews(entries as never,'HOME',{chapters,admission}),[]);
  assert.equal(entries[0]?.step['isStageThumbnail'],true);
  assert.equal(entries[1]?.step['isStageThumbnail'],undefined);
  assert.equal(entries[2]?.step['isStageThumbnail'],true);
  // The existing thumbnail consumer chooses the first applicable marked scene, so the optional lesson wins
  // where it plays and the completed-copy scene supplies the other configuration's cover.
  for(const [sample,wanted] of [['on','optional'],['off','copies']] as const) {
    const cover=entries.find(e=>e.step['isStageThumbnail'] && admission.find(r=>r.key===e.step['key'])?.samples.includes(sample));
    assert.equal(cover?.step['key'],wanted);
  }
  const missing=applyStepViews(entries,'HOME',{chapters,admission:admission.map(r=>r.key==='copies'?{...r,samples:['on']}:r)});
  assert.ok(missing.some(p=>p.code==='COVER_NOT_ADMITTED' && p.sample==='off'));
  // A guide that plays no step of one candidate (a build the optional lesson is not in) marks the candidates it plays.
  const without=entries.slice(1).map(e=>({...e,step:{...e.step}}));
  assert.deepEqual(applyStepViews(without,'HOME',{chapters,admission:admission.slice(1)}),[]);
  assert.deepEqual(without.map(e=>e.step['isStageThumbnail']),[undefined,true]);
});

test('each configuration gets the last admitted scene of a chapter cover join', async () => {
  const { applyStepViews } = await import('../../server/joins/views.ts');
  for (const explicit of [true, false]) {
    const entries = ['first', 'finish', 'alternate'].map((key): ViewEntry => ({
      step: { key, stageId: 'bench', group: 'Prepare' },
      join: { id: 'assemble', chapter: 'Prepare' }, follower: false,
      camera: { cover: { view: 'FRONT' } },
    }));
    const admission = [
      { key: 'first', samples: ['a'] }, { key: 'finish', samples: ['a'] }, { key: 'alternate', samples: ['b'] },
    ];
    const chapters = explicit ? { Prepare: { cover: 'assemble' } } : undefined;
    assert.deepEqual(applyStepViews(entries, 'HOME', { chapters, admission }), []);
    assert.deepEqual(entries.map(e => e.step['isStageThumbnail']), [undefined, true, true]);
    for (const entry of entries.slice(1)) assert.ok(entry.step['cover']);
  }
});

test('a shared scene cannot replace a later finish in a configuration that plays both', async () => {
  const { applyStepViews } = await import('../../server/joins/views.ts');
  const chapters = { Prepare: { cover: 'assemble' } };
  const makeEntries = () => ['shared', 'finish'].map((key): ViewEntry => ({
    step: { key, stageId: 'bench', group: 'Prepare' }, join: { id: 'assemble' }, follower: false,
  }));
  const admission = [{ key: 'shared', samples: ['a', 'b'] }, { key: 'finish', samples: ['b'] }];
  const entries = makeEntries();
  const problems = applyStepViews(entries, 'HOME', { chapters, admission });
  assert.deepEqual(problems.map(p => [p.code, p.sample]), [['COVER_NOT_ADMITTED', 'a']]);
  assert.deepEqual(entries.map(e => e.step['isStageThumbnail']), [undefined, true]);
  const unscoped = makeEntries();
  assert.deepEqual(applyStepViews(unscoped, 'HOME', { chapters }), []);
  assert.deepEqual(unscoped.map(e => e.step['isStageThumbnail']), [undefined, true]);
});
