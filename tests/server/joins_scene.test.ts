// The relative hinge pivots the compiler emits, the builds a project's matrix and size recipe give, and the solids a
// check left behind for a later process. Everything runs on the stored trees.
//
// Run from the repository root (after the browser build): node tests/server/joins_scene.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-scene-'));
delete process.env['SOLIDCRAFT_CLI'];
let rev = 0;
function scenario(name: string): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  process.env['JOINS_STORE_DIR'] = dir;
  process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(dir, 'state');
  process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(dir, 'project-revisions');
  process.env['JOINS_SEQUENCE_DIR'] = path.join(dir, 'written');
  rev = 0;
  return dir;
}
scenario('boot');
const { compiledGuide, fixtureHandle: handle } = await import('./joins_fixture.ts');
const { loadProject } = await import('../../server/joins/project.ts');
const { buildModel } = await import('../../server/joins/resolve.ts');
const { readGraph } = await import('../../server/joins/store.ts');
const { transformPoint } = await import('../../server/joins/vec.ts');

type Json = Record<string, any>;
async function write(op: Json): Promise<Json> {
  const answer = await handle({ dataset: 'enclosure', expectedRev: rev, ...op } as Json as { op: string });
  if (answer.ok) rev = answer['rev'] as number;
  return answer as Json;
}
const why = (answer: Json): string => String(JSON.stringify(answer?.problems ?? answer)).slice(0, 600);
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('a hinge pivot is carried relative to its hinge part, and is the absolute pivot at the reference seats', async () => {
  scenario('pivot');
  // The door unit: its panel with the hinge pin put through it (no given lists them: authored in reverse).
  const door = await write({ op: 'add', join: { id: 'door', base: { part: { name: '*_flap_sheet_L', in: '*_Left_Flap' } }, inputs: [{ part: { name: '24mm_pivot_pin', in: '*_Left_Flap' }, how: { kind: 'place', dir: '+z', distance: 30 } }] } });
  assert.equal(door.ok, true, why(door));
  // Hung on the rest of the machine, the frame staying in it.
  const hung = await write({ op: 'add', join: { id: 'hang', base: { result: 'rest' }, inputs: [{ result: 'door', how: { kind: 'place', dir: '+z', distance: 40, open: { axis: '+z', through: { name: '24mm_pivot_pin' }, angle: 90 } } }] } });
  assert.equal(hung.ok, true, why(hung));
  const compiled = await handle({ op: 'compile', dataset: 'enclosure' } as never) as Json;
  assert.equal(compiled.ok, true, why(compiled));
  const guide = await compiledGuide(), turns = guide.pages.flatMap(page => page.moves ?? []).filter(move => move.turn);
  assert.ok(turns.length, 'the door turns');
  const project = await loadProject('enclosure');
  const model = buildModel(project, readGraph('enclosure'));
  const seats = new Map<string, number[]>();
  for (const sm of model.samples) {
    const op = sm.operations.get('hang')?.[0];
    assert.ok(op?.hinge, `a hinged arrival at ${sm.sample.label}`);
    const seat = sm.sample.seat(op.hinge.part);
    assert.ok(seat, `the hinge part is seated at ${sm.sample.label}`);
    seats.set('occ|' + op.hinge.part, transformPoint(seat.world, op.hinge.local) as number[]);
  }
  for (const { about } of turns) {
    const part = guide.parts[about?.on ?? -1], key = typeof part === 'string' ? part : part?.[0] ?? '', resolved = seats.get(key);
    assert.ok(about && resolved, `${key} is a hinge part`);
    resolved.forEach((v, k) => assert.ok(Math.abs(v - (about.at[k] ?? 0)) < 1e-3, `${resolved.join()} is ${about.at.join()}`));
  }
  // One build for each family its matrix offers, at the size its CAD is drawn at.
  const stored = project.samples.map(s => [s.code, s.evaluation, s.occIds.size]);
  assert.deepEqual(stored, [['FL-250-250-250', 'family=FL', 246], ['FI-250-250-250', 'family=FI', 250]]);
});

test('the decision matrix says which builds have a guide, which parts are drawn twice and which are background', async (t) => {
  const dir = scenario('marks'), was = await loadProject('enclosure'), [twice = '', behind = ''] = was.occ.keys(), matrixFile = path.join(dir, 'decision_matrix.json');
  const option = (code: string, more = {}) => ({ id: 'opt_' + code, kind: 'option', optAxis: 'finish', optCode: code, ...more }), values = [{ code: 'A', default: true }, { code: 'B' }];
  fs.writeFileSync(matrixFile, JSON.stringify({ version: 1, axes: [{ id: 'finish', values }], sections: [], rows: [option('A'), option('B', { guide: false }), { id: 'all', occurrences: [...was.occ.keys()], duplicates: [twice], background: [behind] }] }));
  const registryEnv = 'MONOLITH_STUDIO_LOCAL_REGISTRY', before = process.env[registryEnv], registry = JSON.parse(fs.readFileSync(String(before), 'utf8')) as { datasets: Record<string, Record<string, unknown>> };
  registry.datasets['marks'] = { ...registry.datasets['enclosure'], project: 'marks', matrix: matrixFile };
  process.env[registryEnv] = path.join(dir, 'datasets.json');
  fs.writeFileSync(String(process.env[registryEnv]), JSON.stringify(registry));
  t.after(() => { process.env[registryEnv] = before; });
  const project = await loadProject('marks');
  assert.deepEqual(project.samples.map(({ code }) => code), ['A']);
  assert.deepEqual([project.samples[0]?.occIds.has(twice), project.samples[0]?.occIds.has(behind), [...project.background]], [false, true, [behind]]);
});

test('a catalog read once is known from the state root in a later process, without the worker', async (t) => {
  const dir = scenario('known');
  const { knownCatalog, testingWorker } = await import('../../server/joins/solidcraft.ts');
  const project = await loadProject('enclosure');
  const sample = project.samples[0];
  assert.ok(sample);
  // Stand-in CAD sources (their content is the catalog's key, nothing reads them here), made as the
  // source lookup names them missing.
  const was = process.env['JOINS_CAD_SOURCE_ROOT'];
  process.env['JOINS_CAD_SOURCE_ROOT'] = path.join(dir, 'cad');
  t.after(() => { if (was === undefined) delete process.env['JOINS_CAD_SOURCE_ROOT']; else process.env['JOINS_CAD_SOURCE_ROOT'] = was; });
  let file = '';
  for (let tries = 0; tries < 200 && !file; tries++) {
    try { file = testingWorker.catalogFile(project, sample); } catch (error) {
      const missing = /the CAD source (.+) is missing/.exec(String((error as Error).message))?.[1];
      if (!missing) throw error;
      fs.mkdirSync(path.dirname(missing), { recursive: true });
      fs.writeFileSync(missing, 'stand-in');
    }
  }
  assert.ok(file, 'every source stood in');
  assert.equal(knownCatalog(project, sample), null, 'nothing read yet');
  // As a check left it: one part's solid, the frame its placement.
  const id = [...sample.occIds].sort().find(o => sample.seat(o));
  assert.ok(id);
  const seat = sample.seat(id)?.world ?? [];
  const matrix = [0, 1, 2, 3].flatMap(i => [0, 1, 2, 3].map(j => i < 3 ? (seat[i]?.[j] ?? 0) : (j === 3 ? 1 : 0)));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ solids: { [id]: [{ hash: 'h', matrix, box: [0, 0, 0, 1, 1, 1] }] }, why: {} }));
  testingWorker.forgetCatalogs();
  const known = knownCatalog(project, sample);
  assert.ok(known, 'read from the state root');
  assert.equal(known.solids.get(id)?.[0]?.hash, 'h');
  assert.equal(testingWorker.running(), false, 'no worker started');
});
