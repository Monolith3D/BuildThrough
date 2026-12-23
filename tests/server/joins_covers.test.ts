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
import { rowLooks, type ViewPreferences, type ViewRow } from '../../server/joins/views.ts';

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
const { emptyGraph, normalizeChapters, normalizeCovers, physicalOf } = await import('../../server/joins/model.ts');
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

const row = (id: string, join: string, more: Partial<ViewRow> = {}): ViewRow => ({ id, stage: 'bench', label: 'Prepare', join: { id: join, chapter: 'Prepare' }, follower: false, ...more });
const looked = (rows: ViewRow[], preferences: ViewPreferences) => { const { looks, problems } = rowLooks(rows, 'HOME', preferences); return { tiles: rows.filter((_, i) => looks[i]?.tile).map(({ id }) => id), looks, problems: problems.map(p => [p.code, p.sample]) }; };

test('a stage shows its optional lesson where it plays, and the finished copies elsewhere', () => {
  const problems: { code: string; message: string }[] = [];
  const chapters = normalizeChapters({ Prepare: { cover: ['optional', { join: 'repeat', scene: 'copies' }] } }, problems);
  assert.deepEqual(problems, []);
  const rows = [row('optional', 'optional'), row('taught', 'repeat'), row('copies', 'repeat', { follower: true, copies: true })];
  const admission = [{ key: 'optional', samples: ['on'] }, { key: 'taught', samples: ['on', 'off'] }, { key: 'copies', samples: ['on', 'off'] }];
  const both = looked(rows, { chapters, admission });
  assert.deepEqual([both.tiles, both.problems], [['optional', 'copies'], []]);
  const missing = looked(rows, { chapters, admission: admission.map(own => own.key === 'copies' ? { ...own, samples: ['on'] } : own) });
  assert.deepEqual(missing.problems, [['COVER_NOT_ADMITTED', 'off']]);
  // A guide that plays no step of one candidate takes the candidates it plays.
  const without = looked(rows.slice(1), { chapters, admission: admission.slice(1) });
  assert.deepEqual([without.tiles, without.problems], [['copies'], []]);
});

test('each configuration gets the last admitted scene of a chapter cover join', () => {
  const rows = ['first', 'finish', 'alternate'].map(id => row(id, 'assemble', { camera: { cover: { view: 'FRONT' } } }));
  const admission = [{ key: 'first', samples: ['a'] }, { key: 'finish', samples: ['a'] }, { key: 'alternate', samples: ['b'] }];
  for (const chapters of [{ Prepare: { cover: 'assemble' } }, undefined]) {
    const { tiles, looks, problems } = looked(rows, { chapters, admission });
    assert.deepEqual([tiles, problems], [['finish', 'alternate'], []]);
    assert.ok(looks.slice(1).every(look => look.cover));
  }
});

test('a shared scene cannot replace a later finish in a configuration that plays both', () => {
  const rows = ['shared', 'finish'].map(id => row(id, 'assemble')), chapters = { Prepare: { cover: 'assemble' } };
  const { tiles, problems } = looked(rows, { chapters, admission: [{ key: 'shared', samples: ['a', 'b'] }, { key: 'finish', samples: ['b'] }] });
  assert.deepEqual([tiles, problems], [['finish'], [['COVER_NOT_ADMITTED', 'a']]]);
  const unscoped = looked(rows, { chapters });
  assert.deepEqual([unscoped.tiles, unscoped.problems], [['finish'], []]);
});
