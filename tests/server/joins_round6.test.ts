// The round 2 authors' defects and the practices of round 6, each replayed through the API in a
// fresh scratch store. No SolidCraft and no CAD worker is started.
//
// Run from the repository root (after the browser build): node tests/server/joins_round6.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const REPO = path.resolve(import.meta.dirname, '../..');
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
const codes = (answer: Json): string[] => (answer['problems'] ?? []).map((p: Json) => p.code);
const add = async (join: Json): Promise<void> => { const r = await write({ op: 'add', join }); assert.equal(r.ok, true, why(r)); };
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

test('1a: the MCP server starts and lists the gate', async () => {
  const proc = spawn(process.execPath, ['scripts/joins_mcp.ts'], { cwd: REPO, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } });
  let out = '', err = '';
  proc.stdout.setEncoding('utf8').on('data', (d: string) => { out += d; });
  proc.stderr.setEncoding('utf8').on('data', (d: string) => { err += d; });
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  proc.stdin.end();
  const code = await new Promise<number | null>(resolve => proc.on('exit', resolve));
  assert.equal(code, 0, err.slice(0, 800));
  const replies = out.trim().split(/\r?\n/).map(l => JSON.parse(l) as Json);
  assert.equal(replies[0]?.result?.serverInfo?.name, 'monolith-joins');
  const tools: string[] = replies[1]?.result?.tools.map((t: Json) => t.name);
  assert.ok(tools.includes('joins_verify'), tools.join(', '));
  assert.ok(tools.includes('joins_read'), tools.join(', '));
  assert.ok(tools.includes('joins_build'));
  assert.ok(!tools.includes('joins_publish'));
  const listed = replies[1] as { result: { tools: { name: string; description: string }[] } } | undefined;
  const descriptions = Object.fromEntries(listed?.result.tools.map(t => [t.name, t.description]) ?? []);
  assert.doesNotMatch(String(descriptions['joins_read']), /then move on|render it/);
  assert.doesNotMatch(String(descriptions['joins_camera']), /only when the maintainer asks/);
  assert.match(String(descriptions['joins_camera']), /START and END/);
  assert.match(String(descriptions['joins_camera']), /OS temp.*deleted after use/);
});

test('1b: the gate op answers each rule for the graph as it is, on the API and the command line', async () => {
  scenario('gate');
  // The rear sheet comes off the rest of the machine, the frame staying in it.
  await add({ id: 'rear', chapter: 'Fit', base: { result: 'rest' }, inputs: [{ part: { name: '*_back_sheet' }, how: { kind: 'place', dir: '+y', distance: 30 } }] });
  const { GATE_RULES } = await import('../../server/joins/gate.ts');
  const answer = await handle({ op: 'gate', dataset: 'enclosure' }) as Json;
  assert.equal(answer['ok'], true, why(answer));
  assert.equal(answer['rev'], rev);
  // The six invariants first, on the graph itself, then the compiled guide's rules.
  assert.deepEqual(Object.keys(answer['invariants'].invariants), ['1', '2', '3', '4', '5', '6']);
  assert.deepEqual(Object.keys(answer['gate'].rules).sort(), [...GATE_RULES].sort());
  assert.equal(typeof answer['admitted'], 'boolean');
  assert.equal(answer['copy'].ok, true, JSON.stringify(answer['copy']).slice(0, 400));
  // Nothing is written by a gate.
  assert.ok(!fs.existsSync(path.join(process.env['JOINS_STORE_DIR'] as string, 'enclosure', 'sequence.json')));
  assert.ok((await handle({ op: 'ops' }) as Json)['ops'].read.includes('gate'));
  // The command line takes the same request.
  const cli = spawnSync(process.execPath, ['scripts/joins.ts', JSON.stringify({ op: 'gate', dataset: 'enclosure', limit: 3 })], { cwd: REPO, encoding: 'utf8', env: { ...process.env } });
  const parsed = JSON.parse(cli.stdout) as Json;
  assert.equal(parsed['op'], 'gate', cli.stderr.slice(0, 400));
  assert.equal(parsed['ok'], true, JSON.stringify(parsed).slice(0, 400));
  assert.match(cli.stderr, /cold process/);
  // A warm process started from this checkout and environment answers the same request for every later call.
  const server = spawn(process.execPath, ['scripts/joins.ts', 'serve'], { cwd: REPO, env: { ...process.env }, stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    await new Promise<void>((resolve, reject) => { server.stderr.on('data', (d: Buffer) => { if (String(d).includes('serving')) resolve(); }); server.once('exit', code => reject(new Error(`serve exited ${code}`))); });
    const warm = spawnSync(process.execPath, ['scripts/joins.ts', JSON.stringify({ op: 'gate', dataset: 'enclosure', limit: 3 })], { cwd: REPO, encoding: 'utf8', env: { ...process.env } });
    assert.doesNotMatch(warm.stderr, /cold process/);
    const timeless = (a: Json): Json => { const { ms: _ms, ...rest } = a; return rest; };
    assert.deepEqual(timeless(JSON.parse(warm.stdout) as Json), timeless(parsed));
  } finally {
    if (server.exitCode === null && server.signalCode === null) {
      const exited = new Promise(resolve => server.once('exit', resolve));
      server.kill('SIGTERM');
      await exited;
    }
  }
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
  for (const sm of model.samples as Json[]) {
    const state = sm.states.get('js_fi_only');
    const rearState = sm.states.get('js_rear');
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
    const r = await handle({ op: 'features', dataset: 'enclosure', part: '*_back_sheet', config: 'FL 250x250x250' }) as Json;
    assert.equal(r['ok'], false);
    assert.ok(codes(r).length && !r['error'], JSON.stringify(r).slice(0, 300));
  } finally {
    delete process.env['JOINS_RAM_START_GB'];
  }
});

test('practice 8: bridges reveal and hide only, every part shown at a step start stands where its checks had it', async () => {
  scenario('bridges');
  const { bridgeMotion } = await import('./joins_scene_poses.ts');
  // Corners prepared on the bench (the first taught, the rest shown done), arriving into the rear panel in the next
  // chapter, the panel installed in the frame in the last, then its foam fitted in place.
  await add({ id: 'frame', verb: 'reference', chapter: 'Fit', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] });
  await add({ id: 'prep', chapter: 'Prepare', base: { part: { name: '[a]_gusset_x12', in: '*_Back' } }, inputs: [{ part: { name: 'M3_Threaded_Insert', in: '*_Back' }, how: { kind: 'place', dir: 'axis', distance: 20 }, together: true }] });
  await add({ id: 'rear', chapter: 'Assemble', base: { part: { name: '*_back_sheet' } }, inputs: [{ result: 'prep', how: { kind: 'place', dir: '+y', distance: 20 } }] });
  await add({ id: 'fit', chapter: 'Fit', base: { result: 'frame' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 40 } }] });
  await add({ id: 'tape', chapter: 'Fit', base: { result: 'fit' }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] });
  const { doc, errors, graph, model } = await compiled();
  assert.deepEqual(errors.filter(e => e.code !== 'UNCHECKED_PLAYBACK'), [], JSON.stringify(errors).slice(0, 400));
  const played = await bridgeMotion(doc, model as never);
  assert.equal(played.bridgeTracks, 0);
  assert.ok(played.looked > 0 && played.steps >= 4, JSON.stringify(played).slice(0, 200));
  assert.deepEqual(played.mismatches.slice(0, 3).map(m => JSON.stringify(m)), []);
  const { gateGuide } = await import('../../server/joins/gate.ts');
  const clean = gateGuide(doc, graph as never, { model: model as never });
  assert.deepEqual(clean.failures.filter((f: Json) => f.rule === 'offsets' || f.rule === 'timing').map((f: Json) => f.code), []);
  // Negative controls: a part shown somewhere no step moved it, and a move carried by a bridge, are refused.
  const tampered = JSON.parse(JSON.stringify(doc)) as Json;
  const fitStage = tampered.seq.stageTimelines[tampered.seq.stageOrder[2]];
  const shown = fitStage.initial.visible.find((k: string) => k.startsWith('occ|'));
  fitStage.initial.pose[shown] = [0, 0, 55];
  const moved = gateGuide(tampered, graph as never, { model: model as never });
  assert.ok(moved.failures.some((f: Json) => f.code === 'PART_NOT_WHERE_CHECKED' && f.part === shown), JSON.stringify(moved.failures.map((f: Json) => f.code)).slice(0, 300));
  const bridged = JSON.parse(JSON.stringify(doc)) as Json;
  const seg = bridged.seq.stageTimelines[bridged.seq.stageOrder[2]].segments[0];
  seg.bridgeBefore.tracks = [{ ...seg.tracks[0] }];
  assert.ok(gateGuide(bridged, graph as never, { model: model as never }).failures.some((f: Json) => f.code === 'BRIDGE_MOTION'));
});

test('practice 16: the brief gives a result its whole inherited membership by occurrence id', async () => {
  scenario('members');
  await add({ id: 'frame', verb: 'reference', chapter: 'Fit', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] });
  await add({ id: 'prep', chapter: 'Prepare', base: { part: { name: '[a]_gusset_x12', in: '*_Back' } }, inputs: [{ part: { name: 'M3_Threaded_Insert', in: '*_Back' }, how: { kind: 'place', dir: 'axis', distance: 20 }, together: true }] });
  await add({ id: 'clips', chapter: 'Prepare', base: { result: 'prep' }, inputs: [{ part: { name: 'latch_pin_x60', in: '*_Back' }, how: { kind: 'place', dir: '+z', distance: 20 } }] });
  await add({ id: 'rear', chapter: 'Assemble', base: { part: { name: '*_back_sheet' } }, inputs: [{ result: 'clips', how: { kind: 'place', dir: '+y', distance: 20 } }] });
  await add({ id: 'fit', chapter: 'Fit', base: { result: 'frame' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 40 } }] });
  const sample = 'FL 250x250x250';
  const clips = await handle({ op: 'brief', dataset: 'enclosure', join: 'clips', config: sample }) as Json;
  assert.equal(clips['ok'], true, why(clips));
  const inst = clips['samples'][0].instances[0];
  // The corner and its insert, inherited from the preparation it continues, and the two clips it adds.
  assert.equal(inst.members.count, inst.members.occ.length);
  assert.equal(inst.members.inherited.length, 2, JSON.stringify(inst.members).slice(0, 300));
  assert.equal(inst.members.added.length, 2);
  assert.deepEqual([...inst.members.inherited, ...inst.members.added].sort(), [...inst.members.occ].sort());
  assert.deepEqual(inst.members.byName.map((g: Json) => g.name).sort(), ['M3_Threaded_Insert', '[a]_gusset_x12', 'latch_pin_x60'].sort());
  // A consumer sees each unit it moves as every occurrence, never "N parts", the whole panel included.
  const fit = await handle({ op: 'brief', dataset: 'enclosure', join: 'fit', config: sample }) as Json;
  const panel = fit['samples'][0].instances[0].arrivals.find((a: Json) => a.kind === 'unit');
  assert.ok(Array.isArray(panel.occ) && panel.occ.length === panel.count && panel.count === 17, JSON.stringify(panel).slice(0, 300));
  const rear = await handle({ op: 'brief', dataset: 'enclosure', join: 'rear', config: sample }) as Json;
  const merged = rear['samples'][0].instances[0].members;
  assert.equal(merged.count, 17);
  for (const a of rear['samples'][0].instances[0].arrivals) for (const o of a.occ) assert.ok(merged.occ.includes(o));
});

test('omit (F10, R6): a dataset declares duplicate representations it leaves out, through the API like facts', async () => {
  scenario('omit');
  const facts = async (): Promise<Json> => handle({ op: 'facts', dataset: 'enclosure' }) as Promise<Json>;
  const omit = (body: Json): Promise<Json> => handle({ op: 'declare-omission', dataset: 'enclosure', ...body }) as Promise<Json>;
  // The door tape comes off the door where it sits in the rest of the machine.
  await add({ id: 'door', chapter: 'Assemble', base: { result: 'rest' }, inputs: [{ part: { name: '*_bond_tape_flap_L' }, how: { kind: 'place', dir: '+x', distance: 20 } }] });
  const before = await handle({ op: 'report', dataset: 'enclosure' }) as Json;
  const row = (r: Json, label: string): Json => r['families'].flatMap((f: Json) => f.samples).find((s: Json) => s.sample === label);
  const FL = 'FL 250x250x250';
  assert.equal((await facts())['omissionsRev'], 0);
  // Refused: no reason or duplicates, a pattern naming nothing or too much, one that omits what it duplicates,
  // a stale revision, and a part a join takes.
  assert.ok(codes(await omit({ expectedRev: 0, component: '*_bond_tape_rails_*' })).includes('BAD_SHAPE'));
  assert.ok(codes(await omit({ expectedRev: 0, component: '*_no_such_tape_*', duplicates: ['bond_tape_rails'], reason: 'r' })).includes('UNKNOWN_PART'));
  assert.ok(codes(await omit({ expectedRev: 0, component: '*', duplicates: ['bond_tape_rails'], reason: 'r' })).includes('BROAD_DECLARATION'));
  assert.ok(codes(await omit({ expectedRev: 0, component: '*bond_tape_rails*', duplicates: ['bond_tape_rails'], reason: 'r' })).includes('OMISSION_SELF'));
  assert.ok(codes(await omit({ expectedRev: 3, component: '*_bond_tape_rails_*', duplicates: ['bond_tape_rails'], reason: 'r' })).includes('STALE_REVISION'));
  const used = await omit({ expectedRev: 0, component: '*_bond_tape_flap_*', duplicates: ['bond_tape_flap'], reason: 'the compound door tape duplicates the strips on the door straights' });
  assert.ok(codes(used).includes('OMITTED_IN_USE'), why(used));
  // Declared: the compound side tapes duplicate the strips each side straight carries.
  const ok = await omit({ expectedRev: 0, component: '*_bond_tape_rails_*', duplicates: ['bond_tape_rails'], reason: 'one compound tape body per panel over the individual strips each straight carries' });
  assert.equal(ok['ok'], true, why(ok));
  assert.equal(ok['rev'], 1);
  const listed = (await facts())['omissions'][0];
  assert.ok(listed.components.includes('FL_250_bond_tape_rails_wall_L') && listed.duplicateComponents.includes('bond_tape_rails'), JSON.stringify(listed).slice(0, 300));
  // Coverage counts them covered and never lists them missing.
  const after = await handle({ op: 'report', dataset: 'enclosure', config: FL }) as Json;
  const was = row(before, FL), now = row(after, FL);
  assert.equal(now.omitted, 5);
  assert.equal(now.covered, was.covered + 5);
  assert.equal(now.missing, was.missing - 5);
  assert.ok(!now.missingParts.some((m: Json) => /_bond_tape_rails_/.test(m.parts)), JSON.stringify(now.missingParts).slice(0, 300));
  // A join may not take one, and no step shows one: Configure hides them in one generated group.
  const take = await write({ op: 'add', join: { id: 'tape', chapter: 'Assemble', base: { result: 'door' }, inputs: [{ part: { name: '*_bond_tape_rails_edge_L' }, how: { kind: 'place', dir: '+x', distance: 20 } }] } });
  assert.ok(codes(take).includes('OMITTED_PART'), why(take));
  const compiledNow = await handle({ op: 'compile', dataset: 'enclosure', write: false }) as Json;
  assert.equal(compiledNow['ok'], true, why(compiledNow));
  // One revision compiles once in a process: its guide is kept, and the answer is the same.
  const again = await handle({ op: 'compile', dataset: 'enclosure', write: false }) as Json;
  const timeless = ({ ms: _ms, ...rest }: Json): Json => rest;
  const kept = (a: Json): unknown => (a['ms'] as Record<string, unknown>)['kept'];
  assert.ok(kept(again) !== undefined && kept(compiledNow) === undefined, JSON.stringify([compiledNow['ms'], again['ms']]));
  assert.deepEqual(timeless(again), timeless(compiledNow));
  const { doc } = await compiled();
  const group = doc.seq.groups.find((g: Json) => g.cfgExclude === true);
  assert.ok(group && group.members.length === 35, JSON.stringify(group).slice(0, 200));
  const shown = new Set<string>(Object.values(doc.seq.stageTimelines).flatMap((st: any) => [...st.initial.visible, ...st.segments.flatMap((g: Json) => [...g.visibility.reveal, ...g.bridgeBefore.visibility.reveal])]));
  for (const k of group.members) assert.ok(!shown.has(k), `${k} never appears`);
  // Removed, they count as missing again.
  const removed = await handle({ op: 'remove-omission', dataset: 'enclosure', expectedRev: 1, component: '*_bond_tape_rails_*' }) as Json;
  assert.equal(removed['ok'], true, why(removed));
  assert.equal(row(await handle({ op: 'report', dataset: 'enclosure', config: FL }) as Json, FL).missing, was.missing);
  assert.equal(((await handle({ op: 'compile', dataset: 'enclosure', write: false }) as Json)['ms'] as Record<string, unknown>)['kept'], undefined, 'changed project inputs compile the guide again');
});

test('omit: a compound belt body the CAD draws beside a registered smart belt is declared as its duplicate', async () => {
  scenario('omit-smart');
  const { declareOmission } = await import('../../server/joins/declarations.ts');
  const names = ['XY_belt_pair', 'Frame', 'Idler', 'Motor', 'Carriage', 'Clamp', 'Pulley'];
  const project = { dataset: 'enclosure', occ: new Map(names.map((name, i) => [`occ_${i}`, { occId: `occ_${i}`, name }])) };
  const declare = (duplicates: string[], expectedRev = 0) => declareOmission(project, { expectedRev, component: 'XY_belt_pair', duplicates, reason: 'the CAD draws both XY belts as one body beside the smart belts the guide joins' }, () => null, () => [], ['p/xy-belt-upper-v1', 'p/xy-belt-lower-v1']);
  // A smart object the project does not register is refused, with the registered ones offered.
  const refusal = (e: unknown): { code: string; alternatives?: string[] }[] => (e as { problems?: { code: string; alternatives?: string[] }[] }).problems ?? [];
  assert.throws(() => declare(['smart:p/xy-belt-middle-v1']), (e: unknown) => refusal(e).some(p => p.code === 'UNKNOWN_SMART' && (p.alternatives ?? []).includes('smart:p/xy-belt-upper-v1')));
  // Registered: the compound body is covered as their duplicate, and it names no CAD part as one.
  const { omission, rev } = declare(['smart:p/xy-belt-upper-v1', 'smart:p/xy-belt-lower-v1']);
  assert.equal(rev, 1);
  assert.deepEqual([omission.components, omission.duplicateComponents, omission.occurrences], [['XY_belt_pair'], [], 1]);
});

test('a compiled guide ships the ground face without its reason, and the gate reads the reason from the graph', async () => {
  scenario('ground');
  await add({ id: 'frame', verb: 'reference', chapter: 'Fit', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] });
  await add({ id: 'rear', chapter: 'Assemble', base: { part: { name: '*_back_sheet' } }, rests: { face: 'BACK', reason: 'the sheet lies flat on the bench' }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] });
  assert.equal((await write({ op: 'set-camera', id: 'rear', camera: { reason: 'The view this test fixes', view: 'FRONT' } })).ok, true);
  await add({ id: 'fit', chapter: 'Fit', base: { result: 'frame' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 40 } }] });
  const { doc, graph, model } = await compiled();
  const view = doc.seq.steps.find((s: Json) => s.key === 'js_rear').views['0'];
  assert.deepEqual(view.ground, { face: 'BACK' });
  const { boundaryDataHits } = await import('../../scripts/check_repository.ts');
  assert.deepEqual(boundaryDataHits('variants/_sequence/enclosure.json', JSON.stringify(doc)), []);
  const { gateGuide } = await import('../../server/joins/gate.ts');
  assert.deepEqual(gateGuide(doc, graph as never, { model: model as never }).failures.filter((f: Json) => f.rule === 'cameras').map((f: Json) => f.code), []);
  // Without the graph's reason the ground is unexplained.
  const bare = JSON.parse(JSON.stringify(graph)) as Json;
  bare.joins.find((j: Json) => j.id === 'rear').rests.reason = '';
  assert.ok(gateGuide(doc, bare as never, { model: model as never }).failures.some((f: Json) => f.code === 'GROUND_REASON_MISSING'));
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
