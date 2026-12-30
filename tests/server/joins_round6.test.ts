// The round 2 authors' defects and the practices of round 6, each replayed through the API in a
// fresh scratch store. No SolidCraft and no CAD worker is started.
//
// Run from the repository root (after the browser build): node tests/server/joins_round6.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Answer, Request } from '../../server/joins/api.ts';
import { type BriefAnswer, codes, type Json, why } from './joins_answer.support.ts';
import { at, must } from '../../server/checked.ts';
import { compileGraph, type CompileResult } from '../../server/joins/compile.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import { openAt } from './opened_guide.support.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-round6-'));
// No geometry here, whatever the environment: a check answers unchecked at once, saying why.
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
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
const { fixtureHandle: handle } = await import('./joins_fixture.ts');

async function write(op: Request): Promise<Answer> {
  const answer = await handle({ dataset: 'enclosure', expectedRev: rev, ...op });
  if (answer.ok) rev = answer['rev'] as number;
  return answer;
}
const add = async (join: Json): Promise<void> => { const r = await write({ op: 'add', join }); assert.equal(r.ok, true, why(r)); };
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

async function compiled(): Promise<CompileResult & { model: GraphModel }> {
  const { loadProject } = await import('../../server/joins/project.ts');
  const { readGraph } = await import('../../server/joins/store.ts');
  const { buildModel } = await import('../../server/joins/resolve.ts');
  const model = buildModel(await loadProject('enclosure'), readGraph('enclosure'));
  return { ...compileGraph(model), model };
}

test('1b: the gate op answers each rule for the graph as it is', async () => {
  scenario('gate');
  // The rear sheet comes off the rest of the machine, the frame staying in it.
  await add({ id: 'rear', chapter: 'Fit', base: { result: 'rest' }, inputs: [{ part: { name: '*_back_sheet' }, how: { kind: 'place', dir: '+y', distance: 30 } }] });
  const answer = await handle({ op: 'gate', dataset: 'enclosure' }) as Answer & { invariants: { invariants: Json }; findings: { ok: boolean }; physical: { status: string } };
  assert.equal(answer['ok'], true, why(answer));
  assert.equal(answer['rev'], rev);
  // The six invariants on the graph itself, what the compiled guide shows, and where the measured motion stands.
  assert.deepEqual(Object.keys(answer.invariants.invariants), ['1', '2', '3', '4', '5', '6']);
  assert.deepEqual([answer.findings.ok, answer.physical.status, answer['admitted']], [true, 'incomplete', false], JSON.stringify(answer.findings).slice(0, 400));
  // Nothing is written by a gate.
  assert.ok(!fs.existsSync(path.join(process.env['JOINS_STORE_DIR'] as string, 'enclosure', 'compile-report.json')));
  assert.ok((await handle({ op: 'ops' }) as Answer & { ops: { read: string[] } }).ops.read.includes('gate'));
  // A repeat join is retired: copies are instances of one join, derived and proven.
  const refused = await write({ op: 'add', join: { id: 'bad', chapter: 'Fit', repeat: true, base: { result: 'rear' }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] } });
  assert.equal(refused['ok'], false);
  assert.ok(codes(refused).includes('BAD_SHAPE') && /instances of one join/.test(why(refused)), why(refused));
});

test('1c: a step that does nothing at a configuration shows what is installed in place there', async () => {
  scenario('idle');
  await add({ id: 'frame', verb: 'reference', chapter: 'Fit', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] });
  await add({ id: 'rear', chapter: 'Fit', base: { result: 'frame' }, inputs: [{ part: { name: '*_back_sheet' }, how: { kind: 'place', dir: '+y', distance: 30 } }] });
  // Split verticals: a fixed-frame join. At FL it works on nothing.
  await add({ id: 'fi_only', chapter: 'Fit', base: { part: { name: 'FI_*_upright_a_x6' } }, inputs: [{ part: { name: 'FI_*_upright_b_x6' }, how: { kind: 'place', dir: 'outward', distance: 20 } }] });
  const { model } = await compiled();
  for (const sm of model.samples) {
    const state = must(sm.states.get('js_fi_only'), 'its state');
    const rearState = must(sm.states.get('js_rear'), 'the state of the panel');
    if (sm.nodes.get('fi_only')?.exists) { assert.ok(state.played, `${sm.sample.label}: the fixed-frame family plays it`); continue; }
    assert.equal(state.played, null, `${sm.sample.label}: nothing is played`);
    // In place, everything installed so far stays: the frame and the rear panel, and nothing of the other family.
    assert.deepEqual([...state.start].sort(), [...rearState.finish].sort(), `${sm.sample.label}: what is installed in place`);
  }
});

test('1d: a reads worker that ends under a read refuses it with READS_WORKER_GONE, never crashing node', async () => {
  const { ReadsWorker, ReadsWorkerGone } = await import('../../server/joins/reads.ts');
  process.env['JOINS_RAM_START_GB'] = '0';
  try {
    // A worker that closes its input before it says it is ready: the read written to it breaks the pipe.
    const closed = new ReadsWorker(() => ({ file: process.execPath, args: ['-e', 'process.stdout.write(JSON.stringify({ready:true})+"\\n"); process.stdin.destroy(); setTimeout(() => {}, 3000)'] }));
    await assert.rejects(closed.request({ op: 'ping' }, 10000), (e: unknown) => e instanceof ReadsWorkerGone);
    closed.kill();
    // A worker that dies on the first read it is given.
    const dies = new ReadsWorker(() => ({ file: process.execPath, args: ['-e', 'process.stdout.write(JSON.stringify({ready:true})+"\\n"); process.stdin.once("data", () => process.exit(137))'] }));
    await assert.rejects(dies.request({ op: 'ping' }, 10000), (e: unknown) => e instanceof ReadsWorkerGone);
    dies.kill();
    // Through the API, a read refused for missing geometry has a code, not a bare error.
    scenario('reads');
    const r = await handle({ op: 'features', dataset: 'enclosure', part: '*_back_sheet', config: 'FL 250x250x250' });
    assert.equal(r['ok'], false);
    assert.ok(codes(r).length && !r['error'], JSON.stringify(r).slice(0, 300));
  } finally {
    delete process.env['JOINS_RAM_START_GB'];
  }
});

test('practice 8: every part shown when a step starts stands where its checks had it', async () => {
  scenario('stands');
  // Corners prepared on the bench (the first taught, the rest shown done), arriving into the rear panel in the next
  // chapter, the panel installed in the frame in the last, then its foam fitted in place.
  await add({ id: 'frame', verb: 'reference', chapter: 'Fit', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] });
  await add({ id: 'prep', chapter: 'Prepare', base: { part: { name: '[a]_gusset_x12', in: '*_Back' } }, inputs: [{ part: { name: 'M3_Threaded_Insert', in: '*_Back' }, how: { kind: 'place', dir: 'axis', distance: 20 }, together: true }] });
  await add({ id: 'rear', chapter: 'Assemble', base: { part: { name: '*_back_sheet' } }, inputs: [{ result: 'prep', how: { kind: 'place', dir: '+y', distance: 20 } }] });
  await add({ id: 'fit', chapter: 'Fit', base: { result: 'frame' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 40 } }] });
  await add({ id: 'tape', chapter: 'Fit', base: { result: 'fit' }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] });
  const { guide, errors, model } = await compiled();
  assert.deepEqual(errors, []);
  let looked = 0;
  for (const sm of model.samples) {
    const open = openAt(guide, model, sm.sample.label);
    for (const join of model.walk) {
      const page = open.find(`js_${join}`);
      for (const key of page?.shows.filter(part => part.startsWith('occ|') && !page.moving.includes(part)) ?? []) {
        const part = key.slice(4), checked = sm.posesBefore.get(join)?.get(part) ?? sm.initialPose(part), shown = page?.start(key).at ?? [];
        assert.ok(checked.every((v, i) => Math.abs(v - (shown[i] ?? 0)) < 1e-3), `${sm.sample.label} ${join} ${part}: shown at ${shown.join()}, checked at ${checked.join()}`);
        looked++;
      }
    }
  }
  assert.ok(looked > 50, String(looked));
});

test('practice 16: the brief gives a result its whole inherited membership by occurrence id', async () => {
  scenario('members');
  await add({ id: 'frame', verb: 'reference', chapter: 'Fit', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] });
  await add({ id: 'prep', chapter: 'Prepare', base: { part: { name: '[a]_gusset_x12', in: '*_Back' } }, inputs: [{ part: { name: 'M3_Threaded_Insert', in: '*_Back' }, how: { kind: 'place', dir: 'axis', distance: 20 }, together: true }] });
  await add({ id: 'clips', chapter: 'Prepare', base: { result: 'prep' }, inputs: [{ part: { name: 'latch_pin_x60', in: '*_Back' }, how: { kind: 'place', dir: '+z', distance: 20 } }] });
  await add({ id: 'rear', chapter: 'Assemble', base: { part: { name: '*_back_sheet' } }, inputs: [{ result: 'clips', how: { kind: 'place', dir: '+y', distance: 20 } }] });
  await add({ id: 'fit', chapter: 'Fit', base: { result: 'frame' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 40 } }] });
  const sample = 'FL 250x250x250', instance = (brief: BriefAnswer) => at(must(at(brief.samples, 0).instances, 'instances'), 0);
  const clips = await handle({ op: 'brief', dataset: 'enclosure', join: 'clips', config: sample }) as BriefAnswer;
  assert.equal(clips['ok'], true, why(clips));
  const inst = instance(clips);
  // The corner and its insert, inherited from the preparation it continues, and the two clips it adds.
  assert.equal(inst.members.count, inst.members.occ.length);
  assert.equal(inst.members.inherited.length, 2, JSON.stringify(inst.members).slice(0, 300));
  assert.equal(inst.members.added.length, 2);
  assert.deepEqual([...inst.members.inherited, ...inst.members.added].sort(), [...inst.members.occ].sort());
  assert.deepEqual(inst.members.byName.map(g => g.name).sort(), ['M3_Threaded_Insert', '[a]_gusset_x12', 'latch_pin_x60'].sort());
  // A consumer sees each unit it moves as every occurrence, never "N parts", the whole panel included.
  const fit = await handle({ op: 'brief', dataset: 'enclosure', join: 'fit', config: sample }) as BriefAnswer;
  const panel = must(instance(fit).arrivals.find(a => a.kind === 'unit'), 'the panel');
  assert.ok(Array.isArray(panel.occ) && panel.occ.length === panel.count && panel.count === 17, JSON.stringify(panel).slice(0, 300));
  const rear = await handle({ op: 'brief', dataset: 'enclosure', join: 'rear', config: sample }) as BriefAnswer;
  const merged = instance(rear).members;
  assert.equal(merged.count, 17);
  for (const a of instance(rear).arrivals) for (const o of a.occ) assert.ok(merged.occ.includes(o));
});

interface Coverage { sample: string; background: number; covered: number; missing: number; missingParts: { parts: string }[] }
test('background parts of the decision matrix count as covered, and no join has to take them', async t => {
  scenario('background');
  const { loadProject } = await import('../../server/joins/project.ts'), { background, occ } = await loadProject('enclosure'), FL = 'FL 250x250x250';
  await add({ id: 'door', chapter: 'Assemble', base: { result: 'rest' }, inputs: [{ part: { name: '*_bond_tape_flap_L' }, how: { kind: 'place', dir: '+x', distance: 20 } }] });
  const row = async (): Promise<Coverage> => must((await handle({ op: 'report', dataset: 'enclosure', config: FL }) as Answer & { families: { samples: Coverage[] }[] }).families.flatMap(f => f.samples).find(s => s.sample === FL), FL), was = await row();
  for (const [id, { name }] of occ) if (/_bond_tape_rails_/.test(name)) background.add(id);
  t.after(() => { background.clear(); });
  const now = await row();
  assert.deepEqual([now.background, now.covered, now.missing], [5, was.covered + 5, was.missing - 5]);
  assert.ok(!now.missingParts.some(m => /_bond_tape_rails_/.test(m.parts)), JSON.stringify(now.missingParts).slice(0, 300));
});

test('one revision compiles once in a process', async () => {
  scenario('compiled-once');
  await add({ id: 'door', chapter: 'Assemble', base: { result: 'rest' }, inputs: [{ part: { name: '*_bond_tape_flap_L' }, how: { kind: 'place', dir: '+x', distance: 20 } }] });
  const compile = () => handle({ op: 'compile', dataset: 'enclosure', write: false }), first = await compile(), again = await compile();
  assert.equal(first['ok'], true, why(first));
  const timeless = ({ ms: _ms, ...rest }: Json): Json => rest;
  assert.deepEqual([first, again].map(answer => 'compile' in answer.ms), [true, false]);
  assert.deepEqual(timeless(again), timeless(first));
});

test('a checks OCCT worker that ends under a request answers it unchecked, never crashing node', async () => {
  const { FlattenWorker, GeometryUnavailable } = await import('../../server/joins/solidcraft.ts');
  // A worker that closes its input before it says it is ready: the request written to it breaks the pipe.
  const closed = new FlattenWorker(() => ({ file: process.execPath, args: ['-e', 'process.stdin.destroy(); setTimeout(() => process.stdout.write(JSON.stringify({ready:true})+"\n"), 300); setTimeout(() => {}, 3000)'] }));
  let outcome: unknown;
  try { outcome = await closed.request({ bounds: true }, 10000); } catch (error) { outcome = error; }
  assert.ok(outcome instanceof GeometryUnavailable || (outcome as Json)?.['ok'] === false, String(outcome));
  closed.kill();
  // A worker that dies on the first request it is given.
  const dies = new FlattenWorker(() => ({ file: process.execPath, args: ['-e', 'process.stdout.write(JSON.stringify({ready:true})+"\n"); process.stdin.once("data", () => process.exit(137))'] }));
  let second: unknown;
  try { second = await dies.request({ bounds: true }, 10000); } catch (error) { second = error; }
  assert.ok(second instanceof GeometryUnavailable || (second as Json)?.['ok'] === false, String(second));
  dies.kill();
});
