// An author's report (AUTHORING_REPORT.md, "System gaps and API workarounds"): each gap the
// coordinator asked closed, replayed through the API in a fresh scratch store. No SolidCraft is started.
//
// Run from the repository root (after the browser build): node tests/server/joins_author.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-author-'));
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
const { loadProject } = await import('../../server/joins/project.ts');
const { readGraph } = await import('../../server/joins/store.ts');

type Json = Record<string, any>;
async function write(op: Json): Promise<Json> {
  const answer = await handle({ dataset: 'enclosure', expectedRev: rev, ...op } as Json as { op: string });
  if (answer.ok) rev = answer['rev'] as number;
  return answer;
}
const why = (answer: Json): string => String(JSON.stringify(answer?.problems ?? answer)).slice(0, 600);
const codes = (answer: Json): string[] => (answer['problems'] ?? []).map((p: Json) => p.code);
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('author gap 1: an early branch continued twice is walked in order, every join after what it continues', async () => {
  scenario('walk-early');
  const add = async (join: Json) => { const r = await write({ op: 'add', join }); assert.equal(r.ok, true, why(r)); };
  await add({ id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] });
  await add({ id: 'j1', walk: 'early', base: { name: '*_back_sheet' }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] });
  await add({ id: 'j2', base: { result: 'j1' }, inputs: [{ part: { name: '*_wall_sheet_L' }, how: { kind: 'place', dir: '+y', distance: 20 } }] });
  await add({ id: 'j3', base: { result: 'j2' }, inputs: [{ part: { name: '*_wall_sheet_R' }, how: { kind: 'place', dir: '+y', distance: 20 } }] });
  await add({ id: 'install', base: { result: 'frame' }, inputs: [{ result: 'j3', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  const { structure } = await import('../../server/joins/resolve.ts');
  const { walk } = structure(readGraph('enclosure'));
  const at = (id: string): number => walk.indexOf(id);
  assert.deepEqual(['j1', 'j2', 'j3', 'install'].map(at).every((v, i, a) => i === 0 || v > (a[i - 1] as number)), true, `walk ${walk.join(', ')}`);
  assert.equal(walk.length, 5);
});

test('a bench inspection moved after a join becomes stationary work in that unit\'s chain, and the refusals point there', async () => {
  scenario('stationary');
  const add = async (join: Json) => { const r = await write({ op: 'add', join }); assert.equal(r.ok, true, why(r)); };
  await add({ id: 'j1', chapter: 'Walls', base: { name: '*_back_sheet' }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] });
  await add({ id: 'j2', base: { result: 'j1' }, inputs: [{ part: { name: '*_wall_sheet_L' }, how: { kind: 'place', dir: '+y', distance: 20 } }] });
  await add({ id: 'look', verb: 'inspect', chapter: 'Walls', walk: { after: 'j1' }, parts: [{ name: '*_seal_tape_back' }] });
  // A base on a bench inspection is a result, never a part: the refusal names the chain placement.
  const part = await write({ op: 'edit', id: 'look', set: { base: { part: { name: '*_back_sheet' } } } });
  assert.equal(part.ok, false);
  assert.ok(String(JSON.stringify(part['problems'])).includes('base: {result: <join id>}'), why(part));
  // One move puts it in the chain: it takes the unit j1 leaves, and j2 continues it.
  const moved = await write({ op: 'move', id: 'look', after: 'j1' });
  assert.equal(moved.ok, true, why(moved));
  const graph = readGraph('enclosure'), byId = new Map(graph.joins.map(j => [j.id, j]));
  assert.deepEqual(byId.get('look')?.base, { result: 'j1' });
  assert.equal(byId.get('look')?.walk, undefined, 'its place is its base now');
  assert.deepEqual(byId.get('j2')?.base, { result: 'look' });
  const { structure } = await import('../../server/joins/resolve.ts');
  const { walk, problems } = structure(graph);
  assert.deepEqual(problems, []);
  assert.deepEqual(walk, ['j1', 'look', 'j2']);
  // In the chain it moves as any chain member does.
  const again = await write({ op: 'move', id: 'look', after: 'j2' });
  assert.equal(again.ok, true, why(again));
  assert.deepEqual(structure(readGraph('enclosure')).walk, ['j1', 'j2', 'look']);
  // A join with no base has no chain to move in, and says so without suggesting a base it cannot take.
  await add({ id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] });
  const refused = await write({ op: 'move', id: 'frame', after: 'j1' });
  assert.deepEqual(codes(refused), ['NOT_IN_CHAIN']);
  const [problem] = refused['problems'] as { message: string; alternatives: string[] }[];
  assert.match(String(problem?.message), /is a reference: it has no base/);
  assert.deepEqual(problem?.alternatives, []);
});

test('author gap 6: generated names omit tree size, adoption writes them and keeps a table written by hand', async () => {
  const dir = scenario('names');
  assert.equal((await write({ op: 'add', join: { id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] } })).ok, true);
  assert.equal((await write({ op: 'add', join: { id: 'unit', verb: 'given', parts: ['*_back_sheet'] } })).ok, true);
  assert.equal((await write({ op: 'add', join: { id: 'install', base: { result: 'frame' }, inputs: [{ result: 'unit', how: { kind: 'place', dir: '+y', distance: 100 } }] } })).ok, true);
  const adopted = await handle({ op: 'build', dataset: 'enclosure', expectedRev: rev }) as Json;
  assert.equal(adopted.ok, true, 'nothing is served yet: unmeasured work refuses no adoption');
  const { buildModel } = await import('../../server/joins/resolve.ts');
  const { partNamesOf } = await import('../../server/joins/names.ts');
  const names = partNamesOf(buildModel(await loadProject('enclosure'), readGraph('enclosure')));
  assert.equal(names['FI_250_back_sheet'], 'Back sheet');
  assert.equal(names['FL_350_back_sheet'], 'Back sheet');
  assert.equal(names['HFSB5-2020-370'], 'HFSB5-2020');
  const file = path.join(dir, 'written', 'enclosure.part_names.json');
  assert.equal((JSON.parse(fs.readFileSync(file, 'utf8')) as { names: Record<string, string> }).names['FI_250_back_sheet'], 'Back sheet', 'adoption writes the generated table');
  const manual = JSON.stringify({ version: 1, names: { ...names, FI_250_back_sheet: 'Rear sheet' } });
  fs.writeFileSync(file, manual);
  const again = await handle({ op: 'build', dataset: 'enclosure', expectedRev: rev }) as Json;
  assert.equal(again.ok, true, JSON.stringify(again).slice(0, 400));
  assert.equal(fs.readFileSync(file, 'utf8'), manual, 'a table written by hand is left as it is');
});

test('author gap 4: a heat-set insert shows the side its screw comes from, inferred and advisory', async () => {
  scenario('inserts');
  const project = await loadProject('enclosure');
  const inserts = [...project.occ.values()].filter(o => /Threaded_Insert/.test(o.name));
  assert.ok(inserts.length);
  for (const o of inserts) {
    assert.equal(o.fastener?.head, null, `${o.occId}: the facts give no head, and none is made a rule`);
    assert.ok(o.fastener?.inferredHead, `${o.occId}: inferred from the screw on its axis`);
    assert.match(String(o.fastener?.headFrom), /on its axis/);
    assert.ok(Math.abs(Math.abs(o.fastener?.inferredHead?.reduce((a, v, i) => a + v * (o.fastener?.axis[i] ?? 0), 0) ?? 0) - 1) < 1e-9, 'along its own axis');
  }
});

test('author gaps 18 and 19: a check sweeps a proposed path, or a join in a proposed bench context, without writing either', async () => {
  scenario('propose');
  assert.equal((await write({ op: 'add', join: { id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] } })).ok, true);
  assert.equal((await write({ op: 'add', join: { id: 'unit', verb: 'given', parts: ['*_back_sheet'] } })).ok, true);
  assert.equal((await write({ op: 'add', join: { id: 'install', base: { result: 'frame' }, inputs: [{ result: 'unit', how: { kind: 'place', dir: '+y', distance: 100 } }] } })).ok, true);
  const before = readGraph('enclosure');
  // A path not written yet, checked as it would be: the answer names the join it touched, and nothing is committed.
  const proposed = await handle({ op: 'check', dataset: 'enclosure', config: 'FI 250x250x250', timeoutMs: 1000, propose: [{ op: 'edit', id: 'install', set: { inputs: [{ result: 'unit', how: { kind: 'path', via: [[0, 120, 60], [0, 120, 0]] } }] } }] }) as Json;
  assert.equal(proposed.ok, true, why(proposed));
  assert.equal(proposed['proposed'], true);
  assert.equal(proposed['committed'], false);
  assert.deepEqual(proposed['touched'], ['install']);
  assert.ok(proposed['results'].every((r: Json) => r.join === 'install'), 'the touched join is the one checked');
  assert.deepEqual(readGraph('enclosure'), before, 'the graph is as it was');
  // A consumer not written yet gives the bench context: proposing it makes the unit a bench result.
  const bench = await handle({ op: 'check', dataset: 'enclosure', config: 'FI 250x250x250', timeoutMs: 1000, joins: ['install'], propose: [{ op: 'add', join: { id: 'later', base: { result: 'install' }, inputs: [{ part: { name: '*_wall_sheet_L' }, how: { kind: 'place', dir: '+x', distance: 50 } }] } }] }) as Json;
  assert.equal(bench.ok, true, why(bench));
  assert.equal(readGraph('enclosure').rev, before.rev);
  // A proposal the instant checks refuse is refused, naming the proposal.
  const bad = await handle({ op: 'check', dataset: 'enclosure', propose: [{ op: 'add', join: { id: 'twice', base: { result: 'frame' }, inputs: [{ result: 'unit', how: { kind: 'place', dir: '+y', distance: 10 } }] } }] }) as Json;
  assert.equal(bad.ok, false);
  assert.ok(codes(bad).length, why(bad));
});

test('author gap 10: a long check says how far it is, one event per finished join', async () => {
  scenario('progress');
  assert.equal((await write({ op: 'add', join: { id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] } })).ok, true);
  assert.equal((await write({ op: 'add', join: { id: 'unit', verb: 'given', parts: ['*_back_sheet'] } })).ok, true);
  assert.equal((await write({ op: 'add', join: { id: 'install', base: { result: 'frame' }, inputs: [{ result: 'unit', how: { kind: 'place', dir: '+y', distance: 100 } }] } })).ok, true);
  const events: Json[] = [];
  const answer = await handle({ op: 'check', dataset: 'enclosure', config: 'FI', timeoutMs: 1000 }, { onProgress: p => events.push(p) }) as Json;
  assert.equal(answer.ok, true, why(answer));
  const joins = events.filter(e => e.phase !== 'catalog');
  events.splice(0, events.length, ...joins);
  assert.ok(events.length >= 1, 'an event per finished join');
  assert.deepEqual(events.map(e => e.done), events.map((_, i) => i + 1));
  assert.ok(events.every(e => e.total >= e.done && typeof e.join === 'string' && typeof e.status === 'string'));
});

function seatCatalog(sm: { sample: { occIds: Set<string>; seat(id: string): { world: number[][]; box: { min: number[]; max: number[] } } | undefined } }, project: { occ: Map<string, { geomId: string }> }) {
  const solids = new Map<string, { hash: string; world: number[][]; box: { min: number[]; max: number[] } }[]>();
  for (const id of sm.sample.occIds) { const at = sm.sample.seat(id); if (at) solids.set(id, [{ hash: project.occ.get(id)?.geomId ?? id, world: at.world, box: at.box }]); }
  return { key: 'test', solids, missing: new Map<string, string>() };
}

test('author gaps 7 and 14: answers are kept per sweep, and a declaration that only excuses more keeps the clear ones', async () => {
  scenario('kept');
  assert.equal((await write({ op: 'add', join: { id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] } })).ok, true);
  assert.equal((await write({ op: 'add', join: { id: 'unit', verb: 'given', parts: ['*_back_sheet'] } })).ok, true);
  assert.equal((await write({ op: 'add', join: { id: 'install', base: { result: 'frame' }, inputs: [{ result: 'unit', how: { kind: 'place', dir: '-y', distance: 400 } }] } })).ok, true);
  const { buildModel } = await import('../../server/joins/resolve.ts');
  const { testing } = await import('../../server/joins/geometry.ts');
  const { writeAnswer } = await import('../../server/joins/geometry.ts');
  const keyNow = async () => {
    const project = await loadProject('enclosure');
    const sm = buildModel(project, readGraph('enclosure')).samples.find(m => m.sample.label === 'FI 250x250x250');
    const op = sm?.operations.get('install')?.[0];
    assert.ok(sm && op);
    return testing.keyOf(project, sm, seatCatalog(sm, project) as never, op, op.movers) as { key: string; order: string; ordered: string; bare: string; movers: string[]; partners: string[] };
  };
  const plain = await keyNow();
  assert.equal(plain.key, plain.bare, 'nothing declared: one key');
  assert.ok(plain.partners.length, 'the sheet carried through the frame from inside meets its members');
  // Swept clear before anything was declared, excusing nothing.
  writeAnswer('enclosure', plain.key, { status: 'clear', probes: 3, findings: [], seat: [], deflection: [], thread: [], excusedNames: [] });
  writeAnswer('enclosure', plain.bare, { status: 'clear', probes: 3, findings: [], seat: [], deflection: [], thread: [], excusedNames: [] });
  const facts = (await handle({ op: 'facts', dataset: 'enclosure' }) as Json)['rev'];
  const declared = await handle({ op: 'declare-deflection', dataset: 'enclosure', expectedRev: facts, component: 'FI_250_back_sheet', deflects: 'flexure', into: ['HFSB5-2020-*'], reason: 'test' }) as Json;
  assert.equal(declared.ok, true, why(declared));
  const after = await keyNow();
  assert.notEqual(after.key, plain.key, 'the declaration is part of the sweep it touches');
  assert.equal(after.bare, plain.bare);
  assert.equal(testing.keptAnswer('enclosure', after)?.status, 'clear', 'the clear proof that excused nothing still holds');
  // An answer that used the excuse is not kept once the declaration is gone.
  writeAnswer('enclosure', after.key, { status: 'clear', probes: 1, findings: [], seat: [], deflection: [{ m: 0, p: 0 }], thread: [], excusedNames: ['x'] });
  await handle({ op: 'remove-deflection', dataset: 'enclosure', expectedRev: declared['rev'], component: 'FI_250_back_sheet' });
  const removed = await keyNow();
  assert.equal(removed.key, plain.key);
  writeAnswer('enclosure', removed.bare, { status: 'collision', probes: 1, findings: [{ m: 0, p: 0, phase: 0, at: 1 }], seat: [], deflection: [], thread: [], excusedNames: [] });
  assert.equal(testing.keptAnswer('enclosure', { key: 'nothing-kept-here', order: '', bare: removed.bare }), null, 'a collision under no declarations is never borrowed');
});

test('an allowance moved to another moving part, or freed of its limit, asks for another answer', async () => {
  const { testing } = await import('../../server/joins/geometry.ts'), { buildModel } = await import('../../server/joins/resolve.ts');
  scenario('allowance');
  assert.equal((await write({ op: 'add', join: { id: 'frame', verb: 'reference', parts: [{ name: '*-2020-*', in: '*_Frame' }] } })).ok, true);
  assert.equal((await write({ op: 'add', join: { id: 'unit', verb: 'given', parts: ['*_back_sheet', '*_seal_tape_back'] } })).ok, true);
  assert.equal((await write({ op: 'add', join: { id: 'install', base: { result: 'frame' }, inputs: [{ result: 'unit', how: { kind: 'place', dir: '-y', distance: 400 } }] } })).ok, true);
  const project = await loadProject('enclosure'), sm = buildModel(project, readGraph('enclosure')).samples.find(m => m.sample.label === 'FI 250x250x250'), op = sm?.operations.get('install')?.[0];
  assert.ok(sm && op && op.movers.length > 1, 'a unit of several parts moves');
  const movers = op.movers.map(id => project.occ.get(id)), names = [...new Set([...op.present].map(id => project.occ.get(id)?.name ?? ''))];
  const keyWith = (n: number | null, limit?: number) => {
    const part = n === null ? undefined : movers[n], was = part?.deflection;
    if (part) part.deflection = { kind: 'flexure', into: names, ...(limit !== undefined ? { maxMm: limit } : {}) } as never;
    try { return testing.keyOf(project, sm, seatCatalog(sm, project) as never, op, op.movers) as { key: string; bare: string }; }
    finally { if (part) part.deflection = was ?? null; }
  };
  const [none, first, second, bounded] = [keyWith(null), keyWith(0), keyWith(1), keyWith(0, 1)];
  assert.equal(new Set([none, first, second, bounded].map(k => k.key)).size, 4);
  assert.deepEqual([first.bare, second.bare], [none.bare, none.bare], 'a clear that excused nothing still serves all of them');
});
