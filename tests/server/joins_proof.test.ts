// The proof in the background: every write schedules the proof of what it affects and is answered at
// once, reads show where each join stands (proven, collision with the blocker and where, floating,
// unchecked with why, pending), and a check waits for the proofs before it.
//
// Run from the repository root (after the browser build): node tests/server/joins_proof.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-proof-'));
// No geometry here, whatever the environment: a check answers unchecked at once, saying why.
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
process.env['JOINS_STORE_DIR'] = root;
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
process.env['JOINS_SEQUENCE_DIR'] = path.join(root, 'written');
const { fixtureHandle: handle } = await import('./joins_fixture.ts');
const { enableBackgroundProof, proofIdle, proofQueue, runProof, scheduleProof } = await import('../../server/joins/proof.ts');
const { loadProject } = await import('../../server/joins/project.ts');
const { buildModel } = await import('../../server/joins/resolve.ts');
const { readGraph } = await import('../../server/joins/store.ts');
const { testing, proofOf, operationIdentity } = await import('../../server/joins/geometry.ts');
const { writeAnswer } = await import('../../server/joins/geometry.ts');
const { must } = await import('../../server/checked.ts');

type Operation = import('../../server/joins/operations.ts').Operation;
type Json = Record<string, any>;
let rev = 0;
async function write(op: Json): Promise<Json> {
  const answer = await handle({ dataset: 'enclosure', expectedRev: rev, ...op } as Json as { op: string });
  if (answer.ok) rev = answer['rev'] as number;
  return answer as Json;
}
const why = (answer: Json): string => String(JSON.stringify(answer?.problems ?? answer)).slice(0, 600);
test.after(() => { enableBackgroundProof(false); fs.rmSync(root, { recursive: true, force: true }); });

function seatCatalog(sm: Json, project: Json) {
  const solids = new Map<string, { hash: string; world: number[][]; box: { min: number[]; max: number[] } }[]>();
  for (const id of sm.sample.occIds as Set<string>) { const at = sm.sample.seat(id); if (at) solids.set(id, [{ hash: project.occ.get(id)?.geomId ?? id, world: at.world, box: at.box }]); }
  return { key: 'test', solids, missing: new Map<string, string>() };
}

test('background proof precomputes evidence, and a read shows where each unmeasured fixture stands', async () => {
  enableBackgroundProof(true);
  assert.equal((await write({ op: 'add', join: { id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] } })).ok, true);
  assert.equal((await write({ op: 'add', join: { id: 'sheet', verb: 'given', parts: ['*_back_sheet'] } })).ok, true);
  const added = await write({ op: 'add', join: { id: 'install', base: { result: 'frame' }, inputs: [{ result: 'sheet', how: { kind: 'place', dir: '-y', distance: 100 } }] } });
  assert.equal(added.ok, true, why(added));
  assert.equal(added.fixture, true, 'unmeasured setup is a test fixture, never accepted physical work');
  scheduleProof('enclosure', ['install'], async () => ({ rev, unchecked: new Map([['FI|install', 'No CAD source in this fixture']]) }));
  assert.ok(proofQueue('enclosure').pending.includes('install'), 'the join it wrote is held pending');
  await proofIdle('enclosure');
  assert.ok(proofQueue('enclosure').last, 'the proof ran');
  // Without a CAD source the proof could not run: unchecked or pending, with why, never proven.
  const read = await handle({ op: 'graph', dataset: 'enclosure' } as never) as Json;
  assert.equal(read.ok, true, why(read));
  const fixed = (read.proof.families as Json[]).find(f => f.family === 'FI') as Json;
  assert.ok(fixed && fixed.proven === 0, JSON.stringify(read.proof).slice(0, 400));
  const entry = (fixed.joins as Json[]).find(j => j.join === 'install');
  assert.ok(entry && ['unchecked', 'pending'].includes(entry.status) && entry.why, JSON.stringify(entry));
  // Read again after another check kept an answer: the same model reads the same.
  writeAnswer('enclosure', 'another-check', { status: 'clear', probes: 1, findings: [], seat: [], deflection: [], thread: [], excusedNames: [] });
  assert.deepEqual(((await handle({ op: 'graph', dataset: 'enclosure' })) as Json).proof, read.proof);
});

test('a kept collision reads as the blocker and where, a clear one resting on its seat as proven', async () => {
  const project = await loadProject('enclosure');
  const model = buildModel(project, readGraph('enclosure'));
  const sm = model.samples.find(m => m.sample === project.checkSamples.get(m.sample.family) && m.sample.label.startsWith('FI')) as Json;
  const catalog = seatCatalog(sm, project);
  const op = sm.operations.get('install')[0];
  const piece = testing.piecesOf(op)[0] as Json;
  const k = testing.keyOf(project, sm as never, catalog as never, op, piece.movers) as Json;
  assert.ok(k && k.partners.length, 'the sheet meets the frame');
  const member = k.partners.findIndex((id: string) => /HFSB5/.test(project.occ.get(id)?.name ?? ''));
  writeAnswer('enclosure', k.key, { status: 'collision', probes: 1, findings: [{ m: 0, p: member, phase: 0, at: 42.5 }], seat: [], deflection: [], thread: [], contact: [], excusedNames: [], order: String(k.order) });
  const catalogs = (m: Json) => m === sm ? catalog as never : null;
  const blocked = proofOf(project, model, new Map(), catalogs as never).find(f => f.checkedAt === sm.sample.label)?.joins.find(j => j.join === 'install');
  assert.equal(blocked?.status, 'collision', JSON.stringify(blocked));
  const first = must(blocked?.collisions?.[0], 'the collision');
  assert.deepEqual(first, { part: project.occ.get(k.movers[0])?.name, blocker: project.occ.get(k.partners[member])?.name, mover: k.movers[0], other: k.partners[member], operation: op.key, operationIdentity: operationIdentity(project, sm as never, catalog as never, op as import('../../server/joins/operations.ts').Operation), phase: piece.phases[0].label, at: 42.5 });
  writeAnswer('enclosure', k.key, { status: 'clear', probes: 1, findings: [], seat: [], deflection: [], thread: [], contact: [{ m: 0, p: member }], excusedNames: [] });
  const proven = proofOf(project, model, new Map(), catalogs as never).find(f => f.checkedAt === sm.sample.label)?.joins.find(j => j.join === 'install');
  assert.equal(proven?.status, 'proven', JSON.stringify(proven));
});

test('a read of one join answers its full row and never opens the CAD of the others', async () => {
  const project = await loadProject('enclosure');
  const parts = (id: string, name: string): Json => ({ id, verb: 'given', parts: [{ name }] });
  const place = (id: string, base: string, input: string, dir: string): Json => ({ id, verb: 'join', base: { result: base }, inputs: [{ result: input, how: { kind: 'place', dir, distance: 100 } }] });
  const joins = [{ id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: ['*_Frame'] }] }, parts('back', '*_back_sheet'), place('fit-back', 'frame', 'back', '-y')];
  const others = ([['left', 'back', '*_wall_sheet_L', 'x'], ['right', 'left', '*_wall_sheet_R', '-x'], ['lid', 'right', '*_lid_sheet', '-z']] as const).flatMap(([id, before, name, dir]) => [parts(id, name), place(`fit-${id}`, `fit-${before}`, id, dir)]);
  // One family with its solids at rest, every read of a solid noted. A fresh model each time: nothing is kept from the read before.
  const reading = (graphJoins: Json[]) => {
    const model = buildModel({ ...project }, { format: 'monolith-join-graph-v2', dataset: 'enclosure', rev: 1, positions: {}, presentation: {}, joins: graphJoins } as never);
    const sm = model.samples.find(m => m.sample === project.checkSamples.get(m.sample.family) && m.sample.label.startsWith('FL')) as Json;
    const catalog = seatCatalog(sm, project), read = new Set<string>(), get = catalog.solids.get.bind(catalog.solids);
    let reads = 0, catalogs = 0;
    catalog.solids.get = id => { reads++; read.add(id); return get(id); };
    const proof = (only?: string) => proofOf(project, model, new Map(), ((m: unknown) => {
      catalogs++;
      return m === sm ? catalog : null;
    }) as never, only).map(f => ({ ...f, joins: f.joins.map(j => ({ ...j })) }));
    return { sm, catalog, proof, read, count: () => reads, catalogs: () => catalogs };
  };
  const everything = reading([...joins, ...others]), scoped = reading([...joins, ...others]), alone = reading(joins);
  // One kept answer, so that the row carries a finding with its blocker and not only a state.
  const op = (scoped.sm.operations as Map<string, Operation[]>).get('fit-back')?.[0] as Operation, piece = testing.piecesOf(op)[0] as { movers: string[] };
  const key = must(testing.keyOf(project, scoped.sm as never, scoped.catalog as never, op, piece.movers), 'the situation');
  writeAnswer('enclosure', key.key, { status: 'collision', probes: 1, findings: [{ m: 0, p: 0, phase: 0, at: 42.5 }], seat: [], deflection: [], thread: [], contact: [], excusedNames: [], order: key.order });
  scoped.read.clear();
  const spent = scoped.count(), full = everything.proof(), row = scoped.proof('fit-back');
  assert.deepEqual([...new Set(full.flatMap(f => f.joins.map(j => j.join)))].sort(), ['fit-back', 'fit-left', 'fit-lid', 'fit-right']);
  assert.deepEqual(row, full.map(f => ({ ...f, joins: f.joins.filter(j => j.join === 'fit-back') })), 'the same status, reasons, motions and identity as in the full read');
  assert.deepEqual(row.flatMap(f => f.joins.map(j => j.status)).sort(), ['collision', 'pending'], 'the family with its CAD has the finding, the one without waits');
  const operations = scoped.sm.operations as Map<string, { movers: string[] }[]>, placed = (id: string): string[] => (operations.get(id) ?? []).flatMap(op => op.movers);
  assert.ok(['fit-left', 'fit-right', 'fit-lid'].every(id => placed(id).length));
  for (const id of ['fit-left', 'fit-right', 'fit-lid']) for (const part of placed(id)) assert.ok(!scoped.read.has(part), `${id} is not read for fit-back`);
  assert.ok(placed('fit-back').every(part => scoped.read.has(part)));
  alone.proof('fit-back');
  const one = scoped.count() - spent;
  assert.equal(one, alone.count(), 'three more joins in the guide cost nothing');
  assert.ok(everything.count() > 3 * one, `one join read ${one} solids, all four ${everything.count()}`);
  const opened = scoped.catalogs();
  assert.deepEqual([scoped.proof('back').flatMap(f => f.joins), scoped.catalogs()], [[], opened], 'a part that is only given has nothing to prove and opens no CAD');
});

test('a check waits for the proofs before it', { timeout: 5000 }, async t => {
  let release: () => void = () => undefined;
  const order: string[] = [];
  const slow = runProof('enclosure', ['held'], () => new Promise<void>(resolve => { release = () => { order.push('proof'); resolve(); }; }));
  const request = { op: 'check', dataset: 'enclosure', joins: ['install'], get timeoutMs(): undefined { if (!order.includes('started')) order.push('started'); return undefined; } };
  const check = handle(request as never).then(a => { order.push('check'); return a as Json; });
  const turn = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
  while (!order.length && !proofQueue('enclosure').pending.includes('install') && !t.signal.aborted) await turn();
  await turn();
  assert.deepEqual(order, [], 'the check has neither started nor answered while a proof before it runs');
  release();
  await slow;
  const answer = await check;
  assert.equal(answer.ok, true, why(answer));
  assert.deepEqual(order, ['proof', 'started', 'check']);
});

test('a scoped proof clears the unchecked rows of the families it ran, whether keyed by family id or label', async () => {
  enableBackgroundProof(true);
  const dataset = 'proof-labels', both = new Map([['2WD 300|mount', 'no CAD'], ['4WD 300|mount', 'no CAD']]);
  scheduleProof(dataset, ['mount'], async () => ({ rev: 1, unchecked: new Map(both) }));
  await proofIdle(dataset);
  assert.deepEqual([...proofQueue(dataset).unchecked.keys()], ['2WD 300|mount', '4WD 300|mount']);
  scheduleProof(dataset, ['mount'], async () => ({ rev: 2, unchecked: new Map() }), { families: ['drive=2WD,frame=300'] });
  await proofIdle(dataset);
  assert.deepEqual([...proofQueue(dataset).unchecked.keys()], ['4WD 300|mount'], 'the family it proved is cleared, the other one stays');
});

test('a chapter camera resolves its view and zoom vars, and uses reports the chapter with the resolved value', async () => {
  const { usesOf } = await import('../../server/joins/uses.ts');
  const project = await loadProject('enclosure'), authored = structuredClone(readGraph('enclosure'));
  authored.vars = { ...authored.vars, 'chapter.view': { type: 'view', value: 'FRONT+RIGHT+TOP', why: 'The open side faces the reader' }, 'chapter.zoom': { type: 'zoom', value: 0.8, why: 'The whole frame fits' } };
  authored.presentation = { ...authored.presentation, chapters: { Frame: { camera: { view: { var: 'chapter.view' }, zoom: { var: 'chapter.zoom' } } } } };
  const model = buildModel(project, authored), camera = model.graph.presentation.chapters?.['Frame']?.camera;
  assert.equal(camera?.view, 'FRONT+RIGHT+TOP');
  assert.equal(camera?.zoom, 0.8);
  assert.equal(camera?.reason, 'The open side faces the reader');
  assert.ok(!model.problems.some(p => p.code === 'VAR_UNRESOLVED'), JSON.stringify(model.problems.filter(p => p.code === 'VAR_UNRESOLVED')));
  const usersOf = (name: string): unknown => (usesOf(model, authored, { var: name })['users'] as { items: unknown[] }).items;
  assert.deepEqual(usersOf('chapter.view'), [{ chapter: 'Frame', field: 'camera.view', resolves: 'FRONT+RIGHT+TOP' }]);
  assert.deepEqual(usersOf('chapter.zoom'), [{ chapter: 'Frame', field: 'camera.zoom', resolves: 0.8 }]);
});
