import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Answer } from '../../server/joins/api.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-continuation-camera-'));
for (const key of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON']) delete process.env[key];
process.env['JOINS_STORE_DIR'] = root;
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
process.env['JOINS_DEFLECTION_FILE'] = path.join(root, 'part_deflection.json');
process.env['JOINS_SEQUENCE_DIR'] = path.join(root, 'written');
const { fixtureHandle } = await import('./joins_fixture.ts');
const { readGraph } = await import('../../server/joins/store.ts');
const { loadProject } = await import('../../server/joins/project.ts');
const { buildModel } = await import('../../server/joins/resolve.ts');
const { compileGraph } = await import('../../server/joins/compile.ts');
const { closeRender } = await import('../../server/joins/render.ts');
let rev = 0;
const write = async (request: Record<string, unknown> & { op: string }): Promise<Answer> => {
  const answer = await fixtureHandle({ dataset: 'enclosure', expectedRev: rev, ...request });
  if (answer.ok) rev = answer.rev as number;
  return answer;
};
const codes = (answer: Answer): string[] => ((answer.problems ?? []) as Problem[]).map(p => p.code);
const view = { view: 'GROUND(RIGHT):FRONT+TOP', zoom: .8, reason: 'Show this physical operation' };

test.before(async () => {
  for (const [id, where] of [['head', '*_Back'], ['body', '*_Lid']]) {
    const answer = await write({ op: 'add', join: { id, chapter: 'Work', rests: { face: 'RIGHT', reason: 'The same bench face' },
      base: { part: { name: '[a]_gusset_x12', in: where } },
      inputs: [{ part: { name: 'M3_Threaded_Insert', in: ['*Gusset_Unit*', where] }, how: { kind: 'place', dir: 'axis', distance: 20 }, together: true }] } });
    assert.equal(answer.ok, true, JSON.stringify(answer.problems));
  }
  for (const [i, unit] of ['head', 'body'].entries()) {
    const answer = await write({ op: 'add', join: { id: 'fit_' + unit, chapter: 'Work', base: { result: i ? 'fit_head' : 'rest' }, inputs: [{ result: unit, how: { kind: 'place', dir: '+z', distance: 60 } }] } });
    assert.equal(answer.ok, true, JSON.stringify(answer.problems));
  }
  // Deliberately preserve an old declaration made before the continuation.
  assert.equal((await write({ op: 'set-camera', id: 'body', camera: view })).ok, true);
  assert.equal((await write({ op: 'set-narration', id: 'body', continues: 'head' })).ok, true);
});
test.after(async () => { await closeRender(); fs.rmSync(root, { recursive: true, force: true }); });

test('a camera write to a continued body refuses instead of storing an ineffective edit', async () => {
  const before = readGraph('enclosure');
  const answer = await write({ op: 'set-camera', id: 'body', camera: { ...view, zoom: .7 } });
  assert.equal(answer.ok, false);
  assert.ok(codes(answer).includes('CAMERA_INHERITED'));
  assert.deepEqual(readGraph('enclosure'), before);
});

test('an old ignored camera declaration is diagnosed at compile time', async () => {
  const project = await loadProject('enclosure'), compiled = compileGraph(buildModel(project, readGraph('enclosure')));
  assert.ok(compiled.warnings.some(p => p.code === 'CONTINUATION_CAMERA_IGNORED' && p.join === 'body'));
});

test('a different physical bench face inside an inherited page is diagnosed', async () => {
  const project = await loadProject('enclosure'), graph: Graph = structuredClone(readGraph('enclosure'));
  const body = graph.joins.find(j => j.id === 'body');
  assert.ok(body);
  body.rests = { face: 'LEFT', reason: 'Conflicting physical bench face' };
  const compiled = compileGraph(buildModel(project, graph));
  assert.ok(compiled.warnings.some(p => p.code === 'CONTINUATION_REST_FACE_CHANGED' && p.join === 'body'));
});

test('a continued body retains its meaningful focus setting', async () => {
  const before = readGraph('enclosure');
  const answer = await write({ op: 'check', geometry: false, propose: [{ op: 'set-camera', id: 'body',
    camera: { focus: [], reason: 'Keep the continued body subject' } }] });
  assert.equal(answer.ok, true, JSON.stringify(answer.problems));
  const proposed = answer.proposedGraph as Graph;
  assert.deepEqual(proposed.presentation.steps?.['body']?.camera?.focus, []);
  assert.deepEqual(readGraph('enclosure'), before);
});

test('a continued body still cannot own the page cover', async () => {
  const answer = await write({ op: 'check', geometry: false, propose: [{ op: 'set-camera', id: 'body',
    camera: { cover: { view: 'GROUND(RIGHT):BACK+LEFT', zoom: .7 }, reason: 'This cover must stay on the owning head' } }] });
  assert.equal(answer.ok, false);
  assert.ok(codes(answer).includes('NARRATION_CONTINUATION_INVALID'));
});

test('clearing an old unused camera is allowed and the owning page still accepts edits', async () => {
  assert.equal((await write({ op: 'set-camera', id: 'body', camera: null, replaceIntent: true })).ok, true);
  assert.equal(readGraph('enclosure').presentation.steps?.['body']?.camera, undefined);
  assert.equal((await write({ op: 'set-camera', id: 'head', camera: view })).ok, true);
});

test('ending the continuation allows a real independent camera without requiring a body', async () => {
  assert.equal((await write({ op: 'set-narration', id: 'body', continues: null })).ok, true);
  assert.equal((await write({ op: 'set-camera', id: 'body', camera: view })).ok, true);
  const project = await loadProject('enclosure'), graph = readGraph('enclosure'), compiled = compileGraph(buildModel(project, graph));
  // Both units go in on a machine that stands on the floor. The view carried on from the bench leans there, and that is told once.
  assert.deepEqual(compiled.errors.map(p => `${p.code} ${p.join}`), ['VIEW_NOT_LEVEL fit_head']);
  assert.equal(graph.presentation.steps?.['body']?.body, undefined);
  assert.ok(!compiled.warnings.some(p => p.join === 'body' && p.code.startsWith('CONTINUATION_')));
});
