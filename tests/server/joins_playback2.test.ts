// The playback check of the round 2 guide (PLAYBACK2): each defect replayed through the API in a fresh
// scratch store, the compiler's fix and the sequence write gate's rule that refuses it. No CAD worker is started.
//
// Run from the repository root (after the browser build): node tests/server/joins_playback2.test.ts
import { presentOf, type Operation } from '../../server/joins/operations.ts';
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { firstDifference } from '../../server/joins/compile.ts';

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

async function compiled(): Promise<{ doc: Json; errors: Json[]; graph: Json; model: Json }> {
  const { loadProject } = await import('../../server/joins/project.ts');
  const { readGraph } = await import('../../server/joins/store.ts');
  const { buildModel } = await import('../../server/joins/resolve.ts');
  const { compileGraph } = await import('../../server/joins/compile.ts');
  const graph = readGraph('enclosure');
  const model = buildModel(await loadProject('enclosure'), graph);
  const c = compileGraph(model, { beatMs: 500 });
  const doc = { ...c.doc, seq: { ...c.doc['seq'] as Json, authority: { ...(c.doc['seq'] as Json)['authority'], joinGraphRev: graph.rev } } };
  return { doc, errors: c.errors as Json[], graph: graph as unknown as Json, model: model as unknown as Json };
}
const gateOf = async (doc: Json, graph: Json, model: Json): Promise<Json> => {
  const { gateGuide } = await import('../../server/joins/gate.ts');
  return gateGuide(doc, graph as never, { model: model as never }) as unknown as Json;
};
const failed = (report: Json, code: string): Json[] => report['failures'].filter((f: Json) => f.code === code);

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
  const {doc,errors,graph,model}=await compiled();assert.deepEqual(errors,[]);
  assert.equal(graph.joins[0].inputs[0].how.spread,12,'the single authoring owner persists queue intent');
  assert.equal(doc.seq.steps.length,1);
  const segment=doc.seq.stageTimelines[doc.seq.stageOrder[0]].segments[0];
  assert.deepEqual(segment.visibility,{reveal:[],hide:[]});
  assert.equal(new Set(segment.tracks.map((t:Json)=>t.xf)).size,1);
  for(const sample of model.samples) {
    const ops=sample.operations.get('load') as Operation[];
    assert.equal(ops.length,3,sample.sample.code);
    assert.ok(presentOf(ops[0] as Operation).includes(ops[2]?.movers[0] ?? ''),'proof includes the later ordinary input while the magazine loads');
    assert.ok(ops.every((op:Json)=>segment.bridgeBefore.visibility.reveal.includes('occ|'+op.movers[0])),'the whole selected working set is introduced before motion');
  }
});

test('S6: a continuous operation keys its complete subject once, followers inherit even an identical focus list', async () => {
  scenario('held-camera');
  await add({ id: 'frame', verb: 'reference', chapter: 'Fit', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] });
  await add({ id: 'unit', verb: 'given', parts: ['*_back_sheet'] });
  await add({ id: 'install', chapter: 'Fit', base: { result: 'frame' }, inputs: [
    { result: 'unit', how: { kind: 'path', via: [[200, 0, 100], [0, 0, 100]] } },
  ] }, { camera: { reason: 'The view this test fixes', view: 'FRONT+RIGHT+TOP' } });
  let built = await compiled();
  assert.deepEqual(built.errors, []);
  // Without an authored aim the head writes none: it frames what its stage shows.
  const opening = (built.doc as { seq: { steps: Record<string, unknown>[] } }).seq.steps[0];
  assert.equal(opening && Object.hasOwn(opening, 'focus'), false);
  // An explicitly identical focus still owns a new fit at a different occupied envelope. Repeating
  // the same list is therefore the regression, rather than a solution to it.
  assert.equal((await write({ op: 'set-camera', id: 'install', camera: { reason: 'The view this test fixes', view: 'FRONT+RIGHT+TOP', focus: [{ result: 'install' }] } })).ok, true);
  built = await compiled();
  const [a, b] = built.doc.seq.steps;
  assert.equal(Object.hasOwn(b, 'focus'), false, 'a follower has no new framing boundary');
  assert.equal(Object.hasOwn(b, 'views'), false, 'a follower holds the head orientation');
  const { resolveStepFocus } = await import('../../server/sequence/view-link.ts');
  assert.deepEqual(resolveStepFocus(built.doc.seq.steps, 1), a.focus);
  const segments = built.doc.seq.stageTimelines[a.stageId].segments;
  assert.deepEqual(segments[1].focusEffective, a.focus, 'validators see the resolved focus without an authored key');
  assert.notDeepEqual(segments[0].tracks[0].from, segments[1].tracks[0].from, 'the occupied envelope changes between legs');
});

test('S6: an aim carried on to a step that shows none of it is told, and naming the step\'s own aim settles it', async () => {
  scenario('carried-aim-hidden');
  const hidden = async (): Promise<string[]> => {
    const { loadProject } = await import('../../server/joins/project.ts');
    const { readGraph } = await import('../../server/joins/store.ts');
    const { buildModel } = await import('../../server/joins/resolve.ts');
    const { compileGraph } = await import('../../server/joins/compile.ts');
    const built = compileGraph(buildModel(await loadProject('enclosure'), readGraph('enclosure')), { beatMs: 500 });
    assert.deepEqual(built.errors.filter(p => p.code === 'FOCUS_HIDDEN'), []);
    return built.warnings.filter(p => p.code === 'FOCUS_HIDDEN').map(p => String(p.join));
  };
  // Two units worked one after the other in one chapter: the second is held in the hand and shows nothing of the first.
  await add({ id: 'rear', chapter: 'Prepare', base: { part: { name: '*_back_sheet' } },
    inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] }, { camera: { focus: [{ part: { name: '*_seal_tape_back' } }] } });
  await add({ id: 'corner', chapter: 'Prepare', rests: { hand: true, reason: 'A corner is held while its inserts go in' }, base: { part: { name: '[a]_gusset_x12', in: '*_Lid' } },
    inputs: [{ part: { name: 'M3_Threaded_Insert', in: ['*Gusset_Unit*', '*_Lid'] }, how: { kind: 'place', dir: 'axis', distance: 20 }, together: true }] });
  assert.deepEqual(await hidden(), ['corner'], 'the corner carries on the tape as its aim and shows no tape');
  assert.equal((await write({ op: 'set-camera', id: 'corner', camera: { focus: [] } })).ok, true);
  assert.deepEqual(await hidden(), []);
});

test('S6: native focus distinguishes inherited framing, all-visible reset and own subjects', async () => {
  scenario('focus-modes');
  await add({ id: 'rear', chapter: 'Assemble', base: { part: { name: '*_back_sheet' } },
    inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] }, { camera: { focus: [] } });
  let built = await compiled();
  assert.deepEqual(built.doc.seq.steps[0].focus, [], 'empty is a deliberate all-visible reset');
  const answer = await write({ op: 'set-camera', id: 'rear', camera: { focus: null } });
  assert.equal(answer.ok, true, why(answer));
  built = await compiled();
  assert.equal(Object.hasOwn(built.doc.seq.steps[0], 'focus'), false, 'null is native explicit inheritance');
  assert.deepEqual(built.doc.seq.stageTimelines[built.doc.seq.stageOrder[0]].segments[0].focusEffective, []);
});

/** Twelve corners prepared by one join: twelve instances, the first taught and the eleven others its copies. */
async function twelveCorners(): Promise<void> {
  await add({ id: 'corners', chapter: 'Prepare', name: 'Corners', base: { part: { name: '[a]_gusset_x12' } }, inputs: [{ part: { name: 'M3_Threaded_Insert', in: '*Gusset_Unit*' }, how: { kind: 'place', dir: 'axis', distance: 20 } }] },
    { title: 'Press the insert into a corner', copies: 'Put together the remaining corners' });
}

test('1: the copies of a join appear done in one copies step: render-only copies standing for the real parts, no motion', async () => {
  scenario('copies');
  await twelveCorners();
  const { doc, errors, model } = await compiled();
  assert.deepEqual(errors, [], JSON.stringify(errors).slice(0, 300));
  const stage = doc.seq.stageTimelines[doc.seq.stageOrder[0]];
  // Copies are shown as render-only copies of the taught corner, never as their real parts where they lie.
  const patterns = (stage.narrationDuplicates ?? []) as Json[];
  assert.equal(patterns.length, 1, 'one render-only copy pattern');
  assert.equal(patterns[0]?.createdAtStepKey, 'js_corners_copies');
  const taught = stage.segments.filter((g: Json) => g.stepKey === 'js_corners' || g.stepKey.startsWith('js_corners_b'));
  const copies = stage.segments.find((g: Json) => g.stepKey === 'js_corners_copies');
  assert.ok(taught.length && copies, 'a taught step and a copies step');
  assert.deepEqual(copies.tracks, [], 'the copies step plays no motion');
  for (const sm of model.samples as Json[]) {
    if (!sm.sample.stored) continue;
    const [first, ...others] = sm.nodes.get('corners').instances as [Json, ...Json[]];
    const moved = new Set(taught.flatMap((g: Json) => g.tracks.map((t: Json) => t.target)));
    // The taught step moves the first corner's insert only.
    assert.ok(moved.has('occ|' + first.arrivals[0].occ[0]), `${sm.sample.label}: the first insert is played`);
    for (const o of others) assert.ok(!moved.has('occ|' + o.arrivals[0].occ[0]), `${sm.sample.label}: a copy's insert never moves`);
    // The copies step shows the other corners as render-only copies standing for their real parts, which stay unrevealed.
    const revealed = new Set(copies.bridgeBefore.visibility.reveal);
    const standsFor = new Set<string>(patterns.flatMap(pt => (pt.standsFor as string[] | undefined) ?? []));
    for (const o of others) assert.ok(o.partsAfter.every((p: string) => standsFor.has('occ|' + p) && !revealed.has('occ|' + p)), `${sm.sample.label}: ${o.id} appears done as a render-only copy`);
    // Each copy has a complete witness, and none of its operations is played.
    for (const o of others) assert.ok(sm.copies.instances.get('corners|' + o.id), `${sm.sample.label}: ${o.id} is a proven copy`);
    assert.ok((sm.operations.get('corners') as Json[]).filter((op: Json) => op.instance !== first.id).every((op: Json) => op.copy));
  }
  const title = doc.seq.steps.find((s: Json) => s.key === 'js_corners_copies').title;
  assert.match(title, /^Put together the remaining /);
});

test('2: a camera standing inside a part the step shows plays as written and the gate reports it', async () => {
  scenario('camera');
  // A close-up asked for far too close: the seal tape framed at forty times, the sheet right behind it.
  await add({ id: 'frame', verb: 'reference', chapter: 'Fit', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] });
  await add({ id: 'rear', chapter: 'Assemble', base: { part: { name: '*_back_sheet' } }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '-y', distance: 20 } }] }, { camera: { reason: 'The view this test fixes', view: 'BACK', zoom: 40, focus: [{ part: { name: '*_seal_tape_back' } }] } });
  await add({ id: 'fit', chapter: 'Fit', base: { result: 'frame' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 40 } }] });
  const { doc, errors, graph, model } = await compiled();
  assert.deepEqual(errors.filter(e => e.code !== 'UNCHECKED_PLAYBACK'), []);
  const { cameraInside, effectiveView } = await import('../../server/joins/camera_check.ts');
  const steps = doc.seq.steps;
  const at = steps.findIndex((s: Json) => s.key === 'js_rear');
  assert.equal(effectiveView(steps, at)?.z, 40, 'the author\'s zoom, as written');
  assert.ok(cameraInside(doc, model as never).length, 'the camera stands in a shown part');
  assert.ok(failed(await gateOf(doc, graph, model), 'CAMERA_INSIDE_PART').length, 'the gate reports it');
});

test('3: one capitalisation and one number for every display name, in the compiler and the copy guard', async () => {
  scenario('names');
  await twelveCorners();
  // A join named as an identifier, a plural name and part names with a suffix letter.
  await add({ id: 'rear', chapter: 'Assemble', name: 'back sheet a', base: { part: { name: '*_back_sheet' } }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] }, { labels: { 0: 'Seal tapes' } });
  const { doc } = await compiled();
  // Groups are flat atoms named as a reader names their parts (as the shipped manuals have them), each capitalised once.
  const names = (doc.seq.groups as Json[]).map(g => String(g.name));
  assert.ok(names.includes('Back sheet'), JSON.stringify(names).slice(0, 300));
  assert.ok(names.every(n => n.charAt(0) === n.charAt(0).toUpperCase()), JSON.stringify(names).slice(0, 300));
  const title = (k: string): string => doc.seq.steps.find((s: Json) => s.key === k)?.title;
  assert.match(title('js_corners_copies'), /^Put together the remaining [a-z]/);
  const setNames = new Set<string>();
  for (const st of Object.values(doc.seq.stageTimelines) as Json[]) for (const g of st.segments) for (const t of g.tracks) if (t.setName) setNames.add(t.setName);
  assert.ok(setNames.has('Seal tape'), 'an author label names one of what it counts');
  const { partNamesOf } = await import('../../server/joins/compile.ts');
  const { loadProject } = await import('../../server/joins/project.ts');
  const { readGraph } = await import('../../server/joins/store.ts');
  const { buildModel } = await import('../../server/joins/resolve.ts');
  const parts = Object.values(partNamesOf(buildModel(await loadProject('enclosure'), readGraph('enclosure'))));
  assert.ok(parts.includes('Knuckle C') && !parts.some(n => /\b[a-z]\b/.test(n) || /^[a-z]/.test(n)), 'part names are capitalised, their letters upper case');
  // The copy guard refuses each form.
  const { validateCopy } = await import('../../server/joins/copy.ts');
  const rules = (d: Json, ctx: Json = {}): string[] => validateCopy(d, ctx).map(o => o.rule);
  const bad = JSON.parse(JSON.stringify(doc));
  bad.seq.groups[0].name = 'flap rail a';
  assert.ok(rules(bad).includes('DISPLAY_CASE'));
  const plural = JSON.parse(JSON.stringify(doc));
  const track = (Object.values(plural.seq.stageTimelines) as Json[]).flatMap(st => st.segments).flatMap((g: Json) => g.tracks).find((t: Json) => t.setName);
  track.setName = '1x Gussets';
  assert.ok(rules(plural).includes('DISPLAY_NUMBER'));
  assert.ok(rules(doc, { partNames: { '[a]_knuckle_c_x2': 'Knuckle c' } }).includes('DISPLAY_CASE'));
  const titled = JSON.parse(JSON.stringify(doc));
  titled.seq.steps[0].title = 'Fit the knuckle c pin';
  assert.ok(rules(titled).includes('DISPLAY_CASE'));
  assert.deepEqual(rules(doc), [], 'the compiled guide reads one way');
});

test('the written Builder sequence carries the graph revision it was written from as its one revision', async () => {
  scenario('graphrev');
  // Revision serialization is independent of physical proof, so this document has no motion. Write mechanics
  // only: every part declared omitted so the empty guide holds the invariants (a test file, never a declaration).
  fs.writeFileSync(path.join(process.env['JOINS_STORE_DIR'] as string, 'omissions.json'), '');
  fs.mkdirSync(path.join(process.env['JOINS_STORE_DIR'] as string, 'enclosure'), { recursive: true });
  fs.writeFileSync(path.join(process.env['JOINS_STORE_DIR'] as string, 'enclosure', 'omissions.json'), JSON.stringify({ format: 'monolith-join-omissions-v1', rev: 1, omissions: [{ component: '*', duplicates: [], reason: 'write mechanics fixture' }] }));
  // A new store continues from the revision the project served (store.ts projectRevisionFloor), never from 1.
  fs.mkdirSync(process.env['JOINS_SEQUENCE_DIR'] as string, { recursive: true });
  fs.writeFileSync(path.join(process.env['JOINS_SEQUENCE_DIR'] as string, 'enclosure.json'), JSON.stringify({ version: 2, _rev: 6, format: 'monolith-sequence-doc-v2', dataset: 'enclosure', seq: { steps: [] } }));
  const { projectRevisionFloor } = await import('../../server/joins/store.ts');
  const floor = projectRevisionFloor('enclosure').rev;
  const titled = await handle({ op: 'set-presentation', dataset: 'enclosure', expectedRev: rev, presentation: { title: 'Assembly guide' }, reason: 'The guide title.' }) as Json;
  assert.equal(titled['ok'], true, why(titled));
  rev = titled['rev'] as number;
  assert.ok(rev > 1 && rev === floor + 1, `revision ${rev} after ${floor}`);
  const adopted = await handle({ op: 'build', dataset: 'enclosure', expectedRev: rev } as never) as Json;
  assert.equal(adopted['ok'], true, why(adopted));
  const file = path.join(process.env['JOINS_SEQUENCE_DIR'] as string, 'enclosure.json');
  const first = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(first._rev, rev, 'the sequence revision is the graph revision');
  assert.equal(first.graphRev, undefined, 'no second counter');
  assert.equal(adopted['sequenceRev'], rev);
  assert.equal(adopted['graphRev'], rev);
  // write-sequence of a later revision writes that revision.
  const retitled = await handle({ op: 'set-presentation', dataset: 'enclosure', expectedRev: rev, presentation: { title: 'The assembly guide' }, reason: 'A clearer guide title.' }) as Json;
  assert.equal(retitled['ok'], true, why(retitled));
  rev = retitled['rev'] as number;
  const rewritten = await handle({ op: 'build', dataset: 'enclosure', expectedRev: rev });
  assert.equal(rewritten['ok'], true, why(rewritten));
  assert.equal((JSON.parse(fs.readFileSync(file, 'utf8')) as { _rev: number })._rev, rev, 'write-sequence writes the graph revision');
  assert.equal(rewritten['sequenceRev'], rev);
  // The Builder's own document rules take it.
  const { pathToFileURL } = await import('node:url');
  const storage = await import(pathToFileURL(path.resolve(import.meta.dirname, '../../server/sequence/validate.ts')).href) as { sequenceDocProblems: (d: unknown) => unknown };
  const problems = storage.sequenceDocProblems(first);
  assert.deepEqual(Array.isArray(problems) ? problems : (problems as Json)['problems'] ?? [], []);
});

test('a step played differently at another size names the first beat that differs', () => {
  assert.equal(firstDifference(['0:line:a', '0:line:b'], ['0:line:a', '0:line:c']), ': beat 2 plays "0:line:c" here against "0:line:b"');
  assert.equal(firstDifference(['0:line:a'], ['0:line:a', '0:line:b']), ': beat 2 plays "0:line:b" here against "nothing"');
  assert.equal(firstDifference(['0:line:a'], ['0:line:a']), '');
});
