// The second review's API reproductions, each replayed through the one API in a fresh scratch store,
// and what the system answers now. No geometry: SolidCraft is never started here.
//
// Run from the repository root (after the browser build): node tests/server/joins_review2.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-review2-'));
// No geometry here, whatever the environment: a check answers unchecked at once, saying why.
const OCCT_PYTHON = process.env['JOINS_OCCT_PYTHON'] ?? process.env['STUDIO_NATIVE_OCCT_PYTHON'] ?? '';
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
void OCCT_PYTHON;
let rev = 0;
/** A fresh store, state root, facts file and write-sequence target for one scenario. */
function scenario(name: string): void {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  process.env['JOINS_STORE_DIR'] = dir;
  process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(dir, 'state');
  process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(dir, 'project-revisions');
  process.env['JOINS_DEFLECTION_FILE'] = path.join(dir, 'part_deflection.json');
  process.env['JOINS_SEQUENCE_DIR'] = path.join(dir, 'written');
  rev = 0;
}
scenario('boot');
const { checkCounters } = await import('../../server/joins/api.ts');
const { fixtureHandle: handle } = await import('./joins_fixture.ts');
const { loadProject } = await import('../../server/joins/project.ts');
const { buildModel } = await import('../../server/joins/resolve.ts');
const { readGraph } = await import('../../server/joins/store.ts');

type Json = Record<string, any>;
async function write(op: Json): Promise<Json> {
  const answer = await handle({ dataset: 'enclosure', expectedRev: rev, ...op } as Json as { op: string });
  if (answer.ok) rev = answer['rev'] as number;
  return answer as Json;
}
const why = (answer: Json): string => String(JSON.stringify(answer?.problems ?? answer)).slice(0, 600);
const codes = (answer: Json): string[] => (answer['problems'] ?? []).map((p: Json) => p.code);
const tracksOf = (sequence: string, stepKey: string): Json[] => {
  const doc = JSON.parse(fs.readFileSync(sequence, 'utf8'));
  // A join step is its beats: the step itself and the steps that continue it, in order.
  return Object.values(doc.seq.stageTimelines as Record<string, Json>).flatMap((st: Json) => st.segments)
    .filter((s: Json) => s.stepKey === stepKey || s.stepKey.startsWith(stepKey + '_b'))
    .flatMap((s: Json, beat: number) => s.tracks.map((t: Json) => ({ ...t, beat })));
};
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('H1: a result on a waypoint path plays the path it was checked on, not a diagonal', async () => {
  scenario('h1');
  // The result: the rear sheet with its seal tape put on, built on the bench (no given lists them: authored in reverse).
  const unit = await write({ op: 'add', join: { id: 'unit', base: { part: { name: '*_back_sheet' } }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] } });
  assert.equal(unit.ok, true, why(unit));
  // Installed into the rest of the machine, the frame staying in it.
  const install = await write({ op: 'add', join: { id: 'install', base: { result: 'rest' }, inputs: [{ result: 'unit', how: { kind: 'path', via: [[100, 0, 100], [0, 0, 100]] } }] } });
  assert.equal(install.ok, true, why(install));
  const compiled = await handle({ op: 'compile', dataset: 'enclosure' } as never) as Json;
  assert.equal(compiled.ok, true, why(compiled));
  const tracks = tracksOf(compiled.sequence, 'js_install');
  const sheets = new Set(tracks.map(t => t.target));
  assert.equal(sheets.size, 14, 'one rear sheet and its tape per stored sample');
  for (const target of sheets) {
    const legs = tracks.filter(t => t.target === target && t.channel === 'translation').sort((a, b) => a.beat - b.beat);
    assert.deepEqual(legs.map(t => [t.from, t.to]), [[[100, 0, 100], [0, 0, 100]], [[0, 0, 100], [0, 0, 0]]], `${target} plays the dogleg`);
  }
});

test('H6: checking one join never calls a family checked while another join there has no answer', async () => {
  // Continues the H1 graph: the bench unit and its install into the rest of the machine.
  const checked = await handle({ op: 'check', dataset: 'enclosure', config: 'FI 300x300x250', joins: ['unit'] } as never) as Json;
  assert.equal(checked.ok, true, why(checked));
  const family = (checked.families as Json[]).find(p => p.family === 'FI');
  assert.ok(family, 'FI 300x300x250 names the FI family');
  assert.notEqual(family.status, 'checked', JSON.stringify(family));
  assert.ok((family.notChecked ?? []).includes('install'), JSON.stringify(family));
});

test('M1: one join taking one result twice is refused at the write, not at compile', async () => {
  const edit = await write({ op: 'edit', id: 'install', set: { inputs: [{ result: 'unit', how: { kind: 'place', dir: '+z', distance: 100 } }, { result: 'unit', how: { kind: 'place', dir: '+z', distance: 100 } }] } });
  assert.equal(edit.ok, false);
  assert.ok(codes(edit).includes('JOINED_TWICE') || codes(edit).includes('RESULT_CONSUMED'), why(edit));
});

test('H5: a fastener on a path is a screw operation, and a last leg across its axis is a finding', async () => {
  scenario('h5');
  assert.equal((await write({ op: 'add', join: { id: 'base', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] } })).ok, true);
  const bad = await write({ op: 'add', join: { id: 'bad_screw', base: { result: 'base' }, inputs: [{ part: { name: 'M3X6 BHCS', in: '*_Back' }, how: { kind: 'path', via: [[100, 0, 0]] } }] } });
  assert.equal(bad.ok, true, 'a path ending across the screw axis is stored and plays as written');
  assert.ok((bad.warnings as Json[]).some(p => p.code === 'FASTENER_OFF_AXIS' && (p.alternatives ?? []).some((a: string) => a.includes('"dir": "head"'))), 'the finding names the last leg along the axis');
  assert.equal((await write({ op: 'delete', id: 'bad_screw' })).ok, true);
  // Along the head side it is accepted, it turns in on its last leg, and the connection order is checked.
  const good = await write({ op: 'add', join: { id: 'good_screw', base: { result: 'base' }, inputs: [{ part: { name: 'M3X6 BHCS', in: '*_Back' }, how: { kind: 'path', via: [[{ dir: 'head', distance: 30 }, { dir: '+x', distance: 20 }], [{ dir: 'head', distance: 30 }]] } }] } });
  assert.ok(codes(good).includes('CONNECTION_ORDER') || good.ok, why(good));
  const brief = await handle({ op: 'brief', dataset: 'enclosure', join: 'good_screw', config: 'FI 300x300x250' } as never) as Json;
  assert.ok((brief.problems as Json[]).some(p => p.code === 'CONNECTION_ORDER'), 'the screw threads into corners nothing has joined yet: said, not skipped');
  assert.ok(JSON.stringify(brief).includes('"screw":true'), 'a fastener on a path is a screw operation');
});

test('H7: an operation multiplicity that differs with the size is a compile finding, naming the configuration', async () => {
  scenario('h7');
  const project = await loadProject('enclosure');
  const occ: string[] = [];
  for (const s of project.samples.filter(x => x.stored)) {
    const clips = [...s.occIds].filter(id => project.occ.get(id)?.name === 'latch_pin_x60').sort();
    occ.push(clips[0] as string);
    if (s.label === 'FI 350x350x250') occ.push(clips[1] as string);
  }
  // The clips come off the rest of the machine, the frame staying in it.
  const add = await write({ op: 'add', join: { id: 'clips', base: { result: 'rest' }, inputs: [{ part: { occ }, how: { kind: 'place', dir: '+z', distance: 100 } }] } });
  assert.equal(add.ok, true, 'no check is per size: the write stands');
  const compiled = await handle({ op: 'compile', dataset: 'enclosure', write: false, report: 'full' } as never) as Json;
  assert.equal(compiled.ok, true, why(compiled));
  // FI 350 would play a second clip window the fixed-frame family is not checked with.
  assert.ok((compiled.findings as Json[]).some(p => p.code === 'UNCHECKED_PLAYBACK' && p.sample === 'FI 350x350x250'), why(compiled));
  // A tool join seats its stand-ins through a wrapped sample. The configurations are still the ones a read asks for and
  // the compiler compares: the same finding, and reads by configuration that answer.
  const tool = await write({ op: 'add', join: { id: 'guide', verb: 'tool', base: { result: 'clips' }, inputs: [{ part: { name: 'M3X6 BHCS', in: '*_Back' }, how: { kind: 'place', dir: '+z', distance: 40 } }] } });
  assert.equal(tool.ok, true, why(tool));
  interface Row { code?: string; sample?: string; exists?: boolean; joined?: number; count?: number; missingParts?: unknown[]; samples?: Row[]; joins?: { inputs: { count: number }[] }[] }
  const at = { dataset: 'enclosure', config: 'FI 350x350x250' };
  const read = async (op: string, list: string, more: object = {}): Promise<Row[]> => ((await handle({ op, ...at, ...more }))[list] ?? []) as Row[];
  assert.ok((await read('compile', 'findings', { write: false, report: 'full' })).some(p => p.code === 'UNCHECKED_PLAYBACK' && p.sample === 'FI 350x350x250'));
  assert.deepEqual((await read('motions', 'samples', { ids: ['clips'] })).map(x => [x.sample, x.joins?.[0]?.inputs[0]?.count]), [['FI 350x350x250', 2]]);
  assert.deepEqual((await read('brief', 'samples', { join: 'clips' })).map(x => [x.sample, x.exists]), [['FI 350x350x250', true]]);
  assert.ok((await read('report', 'families')).flatMap(f => f.samples ?? []).find(x => x.sample === 'FI 350x350x250')?.missingParts?.length, 'the configuration asked lists its missing parts');
  const clips = await read('catalog', 'rows', { name: 'latch_pin_x60' });
  assert.deepEqual(clips.map(row => row.joined), clips.map(row => row.count), 'every clip is in a join, the rest of the machine or the one that takes it off');
});

test('H7: an evaluated size takes parts in its reference tree\'s order, whatever the model\'s numeric noise', async () => {
  scenario('h7-order');
  const { resolveSelector } = await import('../../server/joins/resolve.ts');
  const project = await loadProject('enclosure');
  const reference = project.samples.find(s => s.label === 'FL 250x250x250');
  assert.ok(reference);
  // The same occurrences at seats a hundredth of a millimetre off, the way a model evaluation places
  // parts the CAD lines up exactly: alternately ahead and behind along x.
  let flip = 0;
  const noise = new Map([...reference.occIds].sort().map(id => [id, (flip++ % 2 ? 0.01 : -0.01)]));
  const evaluated = {
    ...reference, key: 'noisy', label: 'FL noisy', stored: false,
    seat: (id: string) => { const s = reference.seat(id); return s ? { ...s, center: [s.center[0] + (noise.get(id) ?? 0), s.center[1], s.center[2]] as [number, number, number] } : s; },
    geometry: { step: '', solids: new Map(), boxes: new Map(), offset: [0, 0, 0] as [number, number, number], residualMm: 0.01, reference: reference.label, unmapped: [], deviations: [] },
  };
  const withEvaluated = { ...project, samples: [...project.samples, evaluated] };
  const graph = readGraph('enclosure');
  const screws = { name: 'M3X16 SHCS', in: ['*Left_Wall*'] };
  const atReference = resolveSelector(withEvaluated, graph, reference, screws);
  assert.ok(atReference.length > 2, 'several screws, taken one after another');
  assert.deepEqual(resolveSelector(withEvaluated, graph, evaluated as never, screws), atReference, 'in the reference order');
});

test('H8: a result moved and not returned stays moved, and what is built on it is built where it is', async () => {
  scenario('h8');
  // The result: the rear sheet with its seal tape put on (no given lists them: authored in reverse).
  const panel = await write({ op: 'add', join: { id: 'panel', base: { part: { name: '*_back_sheet' } }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] } });
  assert.equal(panel.ok, true, why(panel));
  const moved = await write({ op: 'add', join: { id: 'move_panel', verb: 'actuate', base: { result: 'panel' }, motion: { kind: 'translate', dir: '+x', distance: 100 }, returns: false } });
  assert.equal(moved.ok, true, why(moved));
  const after = await write({ op: 'add', join: { id: 'after_move', base: { result: 'move_panel' }, inputs: [{ part: { name: '*_wall_sheet_L' }, how: { kind: 'place', dir: '+z', distance: 50 } }] } });
  assert.equal(after.ok, true, why(after));
  // The finished unit goes into the rest of the machine: it came off it, so a guide played forward installs it.
  const fit = await write({ op: 'add', join: { id: 'fit', base: { result: 'rest' }, inputs: [{ result: 'after_move', how: { kind: 'place', dir: '+z', distance: 100 } }] } });
  assert.equal(fit.ok, true, why(fit));
  const project = await loadProject('enclosure');
  const model = buildModel(project, readGraph('enclosure'));
  // The panel is built on the bench where its installation begins: the side panel goes on 100 mm along +x from there.
  const shifted = (frame: readonly number[]): number[] => frame.map((v, i) => v + (i === 0 ? 100 : 0));
  let landing = '';
  for (const sm of model.samples.filter(m => m.sample.stored)) {
    const [op] = sm.operations.get('after_move') ?? [], [built] = sm.operations.get('panel') ?? [];
    assert.ok(op && built, `after_move plays at ${sm.sample.label}`);
    assert.deepEqual(op.frame, shifted(built.frame), 'built where the panel now is');
    assert.deepEqual(op.end.offset, shifted(built.frame));
    landing ||= JSON.stringify(shifted(built.frame));
  }
  const compiled = await handle({ op: 'compile', dataset: 'enclosure' } as never) as Json;
  assert.equal(compiled.ok, true, why(compiled));
  const tracks = tracksOf(compiled.sequence, 'js_after_move');
  assert.ok(tracks.length && tracks.every(t => JSON.stringify(t.to) === landing), `the side panel lands beside the moved panel: ${JSON.stringify(tracks.map((t): unknown => t.to))}`);
});

test('M3: a reference is never moved, through a continuation or an actuate', async () => {
  scenario('m3');
  assert.equal((await write({ op: 'add', join: { id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] } })).ok, true);
  assert.equal((await write({ op: 'add', join: { id: 'install', base: { result: 'frame' }, inputs: [{ part: { name: '*_back_sheet' }, how: { kind: 'place', dir: '+z', distance: 100 } }] } })).ok, true);
  const moveAll = await write({ op: 'add', join: { id: 'move_reference', verb: 'actuate', base: { result: 'install' }, motion: { kind: 'translate', dir: '+x', distance: 100 }, returns: false } });
  assert.equal(moveAll.ok, false);
  assert.ok(codes(moveAll).includes('REFERENCE_MOVES'), why(moveAll));
  // Moving the panel alone would split the unit it was joined into: refused as a shape, a unit moves whole.
  const movePanel = await write({ op: 'add', join: { id: 'move_panel', verb: 'actuate', base: { result: 'install' }, moves: { part: { name: '*_back_sheet' } }, motion: { kind: 'translate', dir: '+x', distance: 100 }, returns: true } });
  assert.equal(movePanel.ok, false, why(movePanel));
});

test('M5: inside one batch a branch name means the branch as the batch has made it so far', async () => {
  scenario('m5');
  assert.equal((await write({ op: 'add', join: { id: 'frame', name: 'Frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] } })).ok, true);
  const batch = await write({ op: 'batch', ops: [
    { op: 'add', join: { id: 'rear', base: { result: 'Frame' }, inputs: [{ part: { name: '*_back_sheet' }, how: { kind: 'place', dir: '+y', distance: 80 } }] } },
    { op: 'add', join: { id: 'side', base: { result: 'Frame' }, inputs: [{ part: { name: '*_wall_sheet_L' }, how: { kind: 'place', dir: '-x', distance: 80 } }] } },
  ] });
  assert.equal(batch.ok, true, why(batch));
  const graph = (await handle({ op: 'graph', dataset: 'enclosure' } as never) as Json).graph as Json;
  assert.deepEqual(graph.joins.find((j: Json) => j.id === 'side').base, { result: 'rear' }, 'the second Frame is the end of the branch the first one continued');
});

test('M4: the check after a write serves the next write, and a text edit expands nothing', async () => {
  // Continues the M5 graph.
  await write({ op: 'set-text', id: 'side', title: 'Side panel' });
  const before = checkCounters.fresh;
  assert.equal((await write({ op: 'set-text', id: 'side', title: 'The side panel' })).ok, true);
  assert.equal((await write({ op: 'set-text', id: 'rear', body: 'Hold it level.' })).ok, true);
  assert.equal(checkCounters.fresh, before, 'no expansion for text edits');
});

test('a write lets go of the guide and the model kept from the revision it replaces, a refused write keeps them', async () => {
  scenario('kept-release');
  // The write path itself, not the fixture's: it is the write that lets them go.
  const { checkGraph, handle: api } = await import('../../server/joins/api.ts');
  const { setFlagsFromString } = await import('node:v8');
  const { runInNewContext } = await import('node:vm');
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc') as () => void;
  const inputs = (distance: number): Json[] => [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance } }];
  const added = await api({ op: 'add', join: { id: 'unit', base: { part: { name: '*_back_sheet' } }, inputs: inputs(20) }, dataset: 'enclosure', expectedRev: rev, draft: true, reason: 'kept release' });
  assert.equal(added.ok, true, why(added));
  rev = added['rev'] as number;
  const compiled = await api({ op: 'compile', dataset: 'enclosure', write: false });
  assert.equal(compiled.ok, true, why(compiled));
  // A refused write changes no revision: the guide stays kept.
  const refused = await api({ op: 'edit', id: 'unit', set: { id: 'renamed' }, dataset: 'enclosure', expectedRev: rev, draft: true, reason: 'kept release' });
  assert.equal(refused.ok, false, why(refused));
  const again = await api({ op: 'compile', dataset: 'enclosure', write: false });
  assert.notEqual((again['ms'] as Record<string, unknown>)['kept'], undefined, 'the guide of an unchanged revision is kept');
  // The configurations the compile's model expanded: the kept guide and the kept check share them.
  const expanded = new WeakRef(checkGraph(await loadProject('enclosure'), readGraph('enclosure')).model.samples);
  const edited = await api({ op: 'edit', id: 'unit', set: { inputs: inputs(30) }, dataset: 'enclosure', expectedRev: rev, draft: true, reason: 'kept release' });
  assert.equal(edited.ok, true, why(edited));
  rev = edited['rev'] as number;
  await new Promise(resolve => setImmediate(resolve));
  gc();
  assert.equal(expanded.deref(), undefined, 'nothing holds the model of the replaced revision');
  // A compile of changed project inputs lets go of the guide it replaces before it builds its own.
  assert.equal((await api({ op: 'compile', dataset: 'enclosure', write: false })).ok, true);
  const replaced = new WeakRef(checkGraph(await loadProject('enclosure'), readGraph('enclosure')).model.samples);
  const declared = await api({ op: 'declare-deflection', dataset: 'enclosure', expectedRev: 0, component: '*_seal_tape_*', deflects: 'spring', into: ['*_back_sheet'], reason: 'Seal tape is compressed at its seat.' });
  assert.equal(declared.ok, true, why(declared));
  await new Promise(resolve => setImmediate(resolve));
  let during: unknown = 'not reached';
  const recompiled = await api({ op: 'compile', dataset: 'enclosure', write: false }, { onProgress: p => { if ('step' in p && p.step === 'check' && during === 'not reached') { gc(); during = replaced.deref(); } } });
  assert.equal(recompiled.ok, true, why(recompiled));
  assert.equal(during, undefined, 'the compile holds no model of the guide it replaces');
});

test('the invariants a kept check reuses equal a full rebuild after every write', async () => {
  scenario('kept-invariants');
  // The write path itself, not the fixture's: it is the write that keeps the invariants.
  const { checkGraph, handle: write } = await import('../../server/joins/api.ts');
  const { checkInvariants } = await import('../../server/joins/invariants.ts');
  const project = await loadProject('enclosure');
  for (const op of [
    { op: 'batch', ops: [
      { op: 'add', join: { id: 'unit', base: { part: { name: '*_back_sheet' } }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] } },
      { op: 'add', join: { id: 'install', base: { result: 'rest' }, inputs: [{ result: 'unit', how: { kind: 'place', dir: '+z', distance: 100 } }] } },
    ] },
    // A reference naming a part no step shows: invariant 3 holds 14 violations until it is deleted.
    { op: 'add', join: { id: 'seed', verb: 'reference', name: 'Knuckle B', parts: [{ name: '[a]_knuckle_b_x2' }] } },
    { op: 'set-text', id: 'unit', title: 'Tape the rear panel' },
    { op: 'edit', id: 'unit', set: { inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 30 } }] } },
    { op: 'delete', id: 'seed' },
    { op: 'set-text', id: 'install', title: 'Install the rear panel' },
  ]) {
    const answer = await write({ ...op, dataset: 'enclosure', expectedRev: rev, draft: true, reason: 'kept invariants' });
    assert.equal(answer.ok, true, why(answer));
    rev = answer['rev'] as number;
    const graph = readGraph('enclosure'), kept = checkGraph(project, graph);
    assert.ok(kept.kept.invariants, `${op.op}: the write kept the model's invariants`);
    assert.deepEqual(checkInvariants(kept.model, graph, {}, kept.kept.invariants), checkInvariants(buildModel(project, graph), graph), op.op);
  }
});

/** A world of boxes: the exact distance of two boxes under translation is their box distance. */
async function boxWorld(boxes: Record<string, [number[], number[]]>) {
  const { testing } = await import('../../server/joins/geometry.ts');
  const { boxDistance, shiftBox } = await import('../../server/joins/vec.ts');
  const box = (id: string) => { const b = boxes[id]; return b ? { min: b[0] as [number, number, number], max: b[1] as [number, number, number] } : undefined; };
  const probe = { measure: async (poses: Map<string, { offset: [number, number, number] }>, pairs: [string, string][]) => new Map(pairs.map(([m, c]) => [`${m}|${c}`, boxDistance(shiftBox(box(m) as never, poses.get(m)?.offset ?? [0, 0, 0]), shiftBox(box(c) as never, poses.get(c)?.offset ?? [0, 0, 0]))])) };
  const line = (to: [number, number, number]) => [{ kind: 'line' as const, from: { offset: [0, 0, 0] as [number, number, number], angle: 0 }, to: { offset: to, angle: 0 }, permits: { seat: true, deflection: true, thread: false }, label: 'into the seat', weight: 1 }];
  const sweep = (movers: string[], present: string[], to: [number, number, number]) => testing.sweepWith({ movers, present, displaced: new Map(), phases: line(to), hinge: null, box, turnsInto: new Set(), deflects: () => false }, probe as never);
  return { sweep };
}

test('M2: a shallow overlap at the seat is the seat, whatever its depth, and is not a collision', async () => {
  const world = await boxWorld({ mover: [[0, 0, 0], [1, 1, 1]], partner: [[0.9, 0, 0], [1.9, 1, 1]] });
  // The mover leaves along -x: 0.1 mm of overlap at the seat, 0.2 mm apart a hair out.
  const r = await world.sweep(['mover'], ['partner'], [-50, 0, 0]);
  assert.equal(r.status, 'clear', JSON.stringify(r));
});

test('M2: a feature thinner than any step is still met, after a seat touch', async () => {
  const world = await boxWorld({ mover: [[0, 0, 0], [1, 1, 1]], seated: [[1, 0, 0], [2, 1, 1]], thin: [[-20.05, -5, -5], [-20, 5, 5]] });
  const r = await world.sweep(['mover'], ['seated', 'thin'], [-50, 0, 0]);
  assert.equal(r.status, 'collision', JSON.stringify(r));
  assert.ok(r.findings.some(f => f.partner === 'thin'), 'the 0.05 mm plate on the way out is met');
  assert.ok(!r.findings.some(f => f.partner === 'seated'), 'the touch at the seat is not a finding');
});

test('M9: a declared flexure or spring is excused on a straight insertion, never on a turn', async () => {
  scenario('m9');
  assert.equal((await write({ op: 'add', join: { id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] } })).ok, true);
  assert.equal((await write({ op: 'add', join: { id: 'door', verb: 'given', parts: [{ name: '*', in: '*_Left_Flap' }] } })).ok, true);
  const hung = await write({ op: 'add', join: { id: 'hang', base: { result: 'frame' }, inputs: [{ result: 'door', how: { kind: 'place', dir: '+z', distance: 40, open: { axis: '+z', through: { name: '24mm_pivot_pin' }, angle: 90 } } }] } });
  assert.equal(hung.ok, true, why(hung));
  const { checkPhases } = await import('../../server/joins/operations.ts');
  const project = await loadProject('enclosure');
  const model = buildModel(project, readGraph('enclosure'));
  const op = model.samples[0]?.operations.get('hang')?.[0];
  assert.ok(op?.hinge, 'a hinged arrival');
  for (const ph of checkPhases(op)) assert.equal(ph.permits.deflection, ph.kind === 'line' && ph.permits.seat, `${ph.label}: deflection only on the straight insertion`);
  assert.ok(checkPhases(op).some(ph => ph.kind === 'turn' && ph.permits.seat && !ph.permits.deflection), 'the closing turn keeps its seat partners, not the declarations');
});

test('H4: an evaluation part is its named solids, never whichever solid has its box', async (t) => {
  const python = OCCT_PYTHON;
  if (!python || !fs.existsSync(python)) { t.skip('no OCCT Python (JOINS_OCCT_PYTHON) here'); return; }
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync(python, ['-I', '-B', path.join(import.meta.dirname, 'joins_flatten_step_check.py')], { encoding: 'utf8' }).trim().split(/\r?\n/).pop() as string;
  const r = JSON.parse(out) as Json;
  assert.equal(r.shell, true, 'the shell is the shell');
  assert.equal(r.solid, true, 'the filled solid is the filled solid');
  assert.match(r.twice, /named 2 times/, 'a name the source has twice is not guessed');
  assert.match(r.none, /missing/);
  assert.equal(r.same_box, true, 'the two solids share one box');
  assert.equal(r.identities_differ, true, 'and are two identities');
  assert.equal(r.identity_stable, true, 'one shape is one identity');
  assert.equal(r.assembly, true, 'a path naming an assembly is its two leaves, never a sibling instance of it');
  assert.equal(r.assembly_without, true, 'less the leaves the source map binds to another occurrence, whose solids are that occurrence\'s alone');
  assert.equal(r.assembly_bare, 'every leaf below frame:1+pulley:1 is bound to another occurrence');
  assert.equal(r.assembly_leaf, true, 'a leaf path is that leaf alone');
  assert.equal(r.assembly_gone, 'no instance at frame:1+pulley:2');
  // Two siblings of one raw name: one raw key, and each by its numbered path, at its own place.
  assert.equal(r.twins_raw_keys, 1);
  assert.deepEqual(r.twins_numbered, { first: 0, second: 10, raw: 10 });
  assert.equal(r.replaced_x, 20, 'a source replaced with its time put back is read again');
});

test('M7: the machine admission and the cache locks are held by one process at a time', async () => {
  const { tryLock } = await import('../../server/joins/locks.ts');
  const { execFileSync } = await import('node:child_process');
  const lock = path.join(root, 'locks', 'one.lock');
  const release = tryLock(lock);
  assert.ok(release, 'taken');
  assert.equal(tryLock(lock), null, 'not twice');
  // Another process cannot take it either, and says so at once.
  const other = execFileSync(process.execPath, ['-e', `import('${pathToFileURL(path.join(import.meta.dirname, '..', '..', 'server', 'joins', 'locks.ts')).href}').then(m => { const r = m.tryLock(${JSON.stringify(lock)}); console.log(r ? 'took' : 'busy'); r?.(); })`], { encoding: 'utf8' }).trim();
  assert.equal(other, 'busy');
  release?.();
  const again = tryLock(lock);
  assert.ok(again, 'free once released');
  again?.();
});

test('the OCCT worker and SolidCraft never outlive a failed start', async () => {
  const { GeometryUnavailable, SolidCraftProcess, testingWorker } = await import('../../server/joins/solidcraft.ts');
  // A worker program that exits at once (node refuses the worker's options): the request is refused, nothing is left running.
  process.env['JOINS_OCCT_PYTHON'] = process.execPath;
  await assert.rejects(testingWorker.request({ catalog: true, source: 'x' }, 5000), (e: unknown) => e instanceof GeometryUnavailable);
  assert.equal(testingWorker.running(), false);
  delete process.env['JOINS_OCCT_PYTHON'];
  // A SolidCraft that cannot initialize is killed and refused.
  process.env['SOLIDCRAFT_CLI'] = process.execPath;
  process.env['JOINS_RAM_START_GB'] = '0';
  await assert.rejects(SolidCraftProcess.start([]), (e: unknown) => e instanceof GeometryUnavailable);
  delete process.env['SOLIDCRAFT_CLI'];
  delete process.env['JOINS_RAM_START_GB'];
});

test('M8: a declaration is its patterns, resolved against the CAD as it is, never a list to refresh', async () => {
  scenario('m8');
  const declared = await handle({ op: 'declare-deflection', dataset: 'enclosure', expectedRev: 0, component: '*_seal_tape_*', deflects: 'spring', into: ['*_back_sheet'], reason: 'Seal tape is compressed at its seat.' } as never) as Json;
  assert.equal(declared.ok, true, why(declared));
  // The authored file holds the patterns only.
  const authored = JSON.parse(fs.readFileSync(path.join(process.env['JOINS_STORE_DIR'] as string, 'enclosure', 'deflections.json'), 'utf8'));
  assert.deepEqual(authored.declarations, [{ component: '*_seal_tape_*', deflects: 'spring', into: ['*_back_sheet'], reason: 'Seal tape is compressed at its seat.' }]);
  // A size the CAD gains later is covered by the same patterns, partners included.
  const { expandDeclarations } = await import('../../server/joins/declarations.ts');
  const { facts } = expandDeclarations(authored.declarations, ['FI_300_seal_tape_back', 'FI_300_back_sheet', 'FI_450_seal_tape_back', 'FI_450_back_sheet']);
  assert.deepEqual(facts.get('FI_450_seal_tape_back')?.into, ['FI_300_back_sheet', 'FI_450_back_sheet']);
  // The checker's projection is generated: a hand edit to it changes nothing the join system reads.
  const projection = process.env['JOINS_DEFLECTION_FILE'] as string;
  const generated = JSON.parse(fs.readFileSync(projection, 'utf8'));
  assert.match(generated.generated, /do not edit/);
  fs.writeFileSync(projection, JSON.stringify({ ...generated, parts: [] }));
  const project = await loadProject('enclosure');
  const tape = [...project.occ.values()].find(o => o.name === 'FI_300_seal_tape_back');
  assert.equal(tape?.deflection?.kind, 'spring', 'still declared');
});
