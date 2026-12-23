// The playback check of the round 2 guide (PLAYBACK2): each defect replayed through the API in a fresh
// scratch store, and what a reader gets now. No CAD worker is started.
//
// Run from the repository root (after the browser build): node tests/server/joins_playback2.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { BuildGuide } from '../../core/guide.ts';
import { must } from '../../server/checked.ts';
import { compileGraph, type CompileResult } from '../../server/joins/compile.ts';
import { firstDifference } from '../../server/joins/compile_lint.ts';
import { validateCopy } from '../../server/joins/copy.ts';
import { partNamesOf } from '../../server/joins/names.ts';
import type { GraphModel, SampleModel } from '../../server/joins/resolve.ts';
import { openAt } from './opened_guide.support.ts';
import { presentOf, type Operation } from '../../server/joins/operations.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-playback2-'));
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
let rev = 0;
function scenario(name: string): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  process.env['JOINS_STORE_DIR'] = dir;
  process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(dir, 'state');
  process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(dir, 'project-revisions');
  process.env['JOINS_DEFLECTION_FILE'] = path.join(dir, 'part_deflection.json');
  process.env['JOINS_SEQUENCE_DIR'] = path.join(dir, 'written');
  rev = 0;
  return dir;
}
scenario('boot');
const { fixtureHandle: handle } = await import('./joins_fixture.ts');

type Json = Record<string, any>;
async function write(op: Json): Promise<Json> {
  const answer = await handle({ dataset: 'enclosure', expectedRev: rev, ...op } as unknown as { op: string });
  if (answer.ok) rev = answer['rev'] as number;
  return answer as Json;
}
const why = (answer: Json): string => String(JSON.stringify(answer?.problems ?? answer?.error ?? answer)).slice(0, 600);
/** A join, and its presentation beside it (camera, teaching, labels): written as one revision. */
const add = async (join: Json, step: Json = {}): Promise<void> => {
  const ops: Json[] = [{ op: 'add', join }];
  if (step['camera']) ops.push({ op: 'set-camera', id: join['id'], camera: step['camera'] });
  if (step['teaching']) ops.push({ op: 'set-teaching', id: join['id'], teaching: step['teaching'] });
  const title = typeof step['title'] === 'string' ? step['title'] : undefined, copies = typeof step['copies'] === 'string' ? step['copies'] : undefined;
  if (title || copies) ops.push({ op: 'set-text', id: String(join['id']), ...(title ? { title } : {}), ...(copies ? { copies } : {}) });
  for (const [input, label] of Object.entries(step['labels'] ?? {})) ops.push({ op: 'set-label', id: join['id'], input: Number(input), label });
  const r = await write(ops.length > 1 ? { op: 'batch', ops } : ops[0]!);
  assert.equal(r.ok, true, why(r));
};
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

/** The graph as it is written now, compiled, and every build of it as its reader opens it. */
async function compiled(): Promise<CompileResult & { model: GraphModel; opened: [SampleModel, BuildGuide][] }> {
  const { loadProject } = await import('../../server/joins/project.ts');
  const { readGraph } = await import('../../server/joins/store.ts');
  const { buildModel } = await import('../../server/joins/resolve.ts');
  const model = buildModel(await loadProject('enclosure'), readGraph('enclosure')), made = compileGraph(model);
  assert.deepEqual(made.errors, []);
  return { ...made, model, opened: model.samples.filter(sm => sm.sample.stored).map(sm => [sm, openAt(made.guide, model, sm.sample.label)]) };
}

test('S4: configured carrier slots and an ordinary input share one authored teaching batch through the API',async()=>{
  scenario('mixed-carrier-batch');
  const {loadProject}=await import('../../server/joins/project.ts');
  const project=await loadProject('enclosure');
  const rows=project.samples.map(sample=>{
    const selected=[...sample.occIds];
    const carrier=selected.find(p=>{
      const at=project.occ.get(p)!;
      if(at.name!=='[a]_gusset_x12') return false;
      const parent=at.path.slice(0,-1).join('|');
      return ['M3 nut','latch_pin_x60'].every(name=>selected.some(q=>{const peer=project.occ.get(q)!;return peer.name===name&&peer.path.slice(0,-1).join('|')===parent;}));
    })!;
    assert.ok(carrier,sample.label);
    const parent=project.occ.get(carrier)!.path.slice(0,-1).join('|');
    const find=(name:string)=>selected.find(p=>{const at=project.occ.get(p)!;return at.name===name&&at.path.slice(0,-1).join('|')===parent;})!;
    return {carrier:find('[a]_gusset_x12'),nut:find('M3 nut'),clip:find('latch_pin_x60'),
      foam:[...sample.occIds].find(p=>project.occ.get(p)!.name.endsWith('_seal_tape_lid'))!};
  });
  assert.ok(rows.every(row=>Object.values(row).every(Boolean)));
  await add({id:'load',chapter:'Prepare',base:{part:{occ:rows.map(r=>r.carrier)}},inputs:[
    {carrier:{occ:rows.map(r=>r.carrier)},stack:[{occ:rows.map(r=>r.nut)},{occ:rows.map(r=>r.clip)}],how:{kind:'stack',dir:'+z',distance:30,spread:12}},
    {part:{occ:rows.map(r=>r.foam)},how:{kind:'place',dir:'+z',distance:30}},
  ]},{teaching:{batches:[[0,1]],magazine:false}});
  const {model,opened}=await compiled();
  assert.equal(model.graph.joins[0]?.inputs?.[0]?.how.spread,12,'the join owns the gap of its row');
  for(const [sm,guide] of opened) {
    const [page,...more]=guide.pages,ops=must(sm.operations.get('load'),'load');
    assert.ok(page&&!more.length,sm.sample.label);
    assert.equal(new Set(page.moves.map(move=>move.pool)).size,1,'one train');
    assert.equal(ops.length,3,sm.sample.label);
    assert.ok(presentOf(ops[0] as Operation).includes(ops[2]?.movers[0]??''),'proof includes the later ordinary input while the magazine loads');
    assert.ok(ops.every(op=>page.shows.includes('occ|'+op.movers[0])),'everything the page brings is there before anything moves');
  }
});

test('S6: a continuous operation keys its complete subject once, followers inherit even an identical focus list', async () => {
  scenario('held-camera');
  await add({ id: 'frame', verb: 'reference', chapter: 'Fit', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] });
  await add({ id: 'unit', verb: 'given', parts: ['*_back_sheet'] });
  await add({ id: 'install', chapter: 'Fit', base: { result: 'frame' }, inputs: [
    { result: 'unit', how: { kind: 'path', via: [[200, 0, 100], [0, 0, 100]] } },
  ] }, { camera: { reason: 'The view this test fixes', view: 'FRONT+RIGHT+TOP' } });
  // Without an authored aim it frames what its stage shows.
  for (const [, { pages: [head] }] of (await compiled()).opened) assert.equal(head?.focus(), null);
  assert.equal((await write({ op: 'set-camera', id: 'install', camera: { reason: 'The view this test fixes', view: 'FRONT+RIGHT+TOP', focus: [{ result: 'install' }] } })).ok, true);
  for (const [, { pages: [head, leg] }] of (await compiled()).opened) {
    assert.ok(head && leg?.follows);
    assert.equal(leg.page.keyed, undefined, 'a page that goes on has no camera of its own');
    assert.deepEqual([leg.focus(), leg.view()], [head.focus(), head.view()]);
    assert.ok(head.focus()?.size);
    assert.notDeepEqual(head.moves[0]?.from, leg.moves[0]?.from, 'though the unit is somewhere else by then');
  }
});

test('S6: an aim carried on to a step that shows none of it is told, and naming the step\'s own aim settles it', async () => {
  scenario('carried-aim-hidden');
  const hidden = async (): Promise<string[]> => (await compiled()).warnings.filter(p => p.code === 'FOCUS_HIDDEN').map(p => String(p.join));
  // Two units worked one after the other in one chapter: the second is held in the hand, seen from its own side, and shows nothing of the first.
  await add({ id: 'rear', chapter: 'Prepare', base: { part: { name: '*_back_sheet' } },
    inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] }, { camera: { focus: [{ part: { name: '*_seal_tape_back' } }] } });
  const seen = { view: 'BACK', reason: 'Onto the face the inserts go into' };
  await add({ id: 'corner', chapter: 'Prepare', rests: { hand: true, reason: 'A corner is held while its inserts go in' }, base: { part: { name: '[a]_gusset_x12', in: '*_Lid' } },
    inputs: [{ part: { name: 'M3_Threaded_Insert', in: ['*Gusset_Unit*', '*_Lid'] }, how: { kind: 'place', dir: 'axis', distance: 20 }, together: true }] }, { camera: seen });
  assert.deepEqual(await hidden(), ['corner'], 'the corner carries on the tape as its aim and shows no tape');
  assert.equal((await write({ op: 'set-camera', id: 'corner', camera: { ...seen, focus: [] } })).ok, true);
  assert.deepEqual(await hidden(), []);
  for (const [, guide] of (await compiled()).opened) assert.equal(guide.find('js_corner')?.focus(), null, 'an empty aim looks at everything');
});

/** Twelve corners prepared by one join: twelve instances, the first taught and the eleven others its copies. */
async function twelveCorners(): Promise<void> {
  await add({ id: 'corners', chapter: 'Prepare', name: 'Corners', base: { part: { name: '[a]_gusset_x12' } }, inputs: [{ part: { name: 'M3_Threaded_Insert', in: '*Gusset_Unit*' }, how: { kind: 'place', dir: 'axis', distance: 20 } }] },
    { title: 'Press the insert into a corner', copies: 'Put together the remaining corners' });
}

test('1: the copies of a join appear done in one copies step: render-only copies standing for the real parts, no motion', async () => {
  scenario('copies');
  await twelveCorners();
  for (const [sm, guide] of (await compiled()).opened) {
    const { label } = sm.sample, taught = guide.pages.filter(({ id }) => id === 'js_corners' || id.startsWith('js_corners_b')), copies = must(guide.find('js_corners_copies'), label);
    const [first, ...others] = must(sm.nodes.get('corners'), label).instances, keys = (parts: readonly string[] | undefined): string[] => (parts ?? []).map(part => 'occ|' + part);
    // The taught step moves the first corner's insert only.
    assert.deepEqual([...new Set(taught.flatMap(page => page.moving))], keys(first?.arrivals[0]?.occ), label);
    // The copies step shows the others done, as render-only copies standing for their real parts, which stay out of sight.
    assert.deepEqual(copies.moves, []);
    const [pattern, ...more] = guide.guide.copies.filter(({ id }) => copies.shows.includes(`tmpdup|${id}`)), rest = keys(others.flatMap(own => own.partsAfter));
    assert.ok(pattern?.standsFor !== undefined && !more.length, 'one pattern');
    assert.deepEqual([...guide.parts(pattern.standsFor)].sort(), rest.sort(), label);
    assert.ok(!copies.shows.some(part => rest.includes(part)), label);
    for (const own of others) assert.ok(sm.copies.instances.get('corners|' + own.id), `${label}: ${own.id} is a proven copy`);
    assert.ok(must(sm.operations.get('corners'), label).filter(op => op.instance !== first?.id).every(op => op.copy));
    assert.equal(copies.title, 'Put together the remaining corners');
  }
});

test('3: one capitalisation and one number for every display name, in the compiler and the copy guard', async () => {
  scenario('names');
  await twelveCorners();
  // A join named as an identifier, a plural name and part names with a suffix letter.
  await add({ id: 'rear', chapter: 'Assemble', name: 'back sheet a', base: { part: { name: '*_back_sheet' } }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] }, { labels: { 0: 'Seal tapes' } });
  const { guide, model } = await compiled(), names = guide.atoms.map(([, name]) => name);
  assert.ok(names.every(n => n.charAt(0) === n.charAt(0).toUpperCase()), JSON.stringify(names).slice(0, 300));
  assert.ok(guide.pages.some(page => page.moves?.some(move => move.name === 'Seal tape')), 'an author label names one of what it counts');
  const parts = Object.values(partNamesOf(model));
  assert.ok(parts.includes('Back sheet') && parts.includes('Knuckle C') && !parts.some(n => /\b[a-z]\b/.test(n) || /^[a-z]/.test(n)), 'part names are capitalised, their letters upper case');
  // The copy guard refuses each form.
  const rules = (change: (own: typeof guide) => void, ctx = {}): string[] => { const own = structuredClone(guide); change(own); return validateCopy(own, ctx).map(o => o.rule); };
  assert.deepEqual(rules(() => {}), [], 'the compiled guide reads one way');
  assert.ok(rules(own => { own.atoms.push([0, 'flap rail a']); }).includes('DISPLAY_CASE'));
  assert.ok(rules(own => { must(own.pages.flatMap(page => page.moves ?? []).find(move => move.name), 'a named move').name = '1x Gussets'; }).includes('DISPLAY_NUMBER'));
  assert.ok(rules(() => {}, { partNames: { '[a]_knuckle_c_x2': 'Knuckle c' } }).includes('DISPLAY_CASE'));
  assert.ok(rules(own => { must(own.pages[0], 'a page').title = 'Fit the knuckle c pin'; }).includes('DISPLAY_CASE'));
});

test('a step played differently at another size names the first beat that differs', () => {
  assert.equal(firstDifference(['0:line:a', '0:line:b'], ['0:line:a', '0:line:c']), ': beat 2 plays "0:line:c" here against "0:line:b"');
  assert.equal(firstDifference(['0:line:a'], ['0:line:a', '0:line:b']), ': beat 2 plays "0:line:b" here against "nothing"');
  assert.equal(firstDifference(['0:line:a'], ['0:line:a']), '');
});
