// Regression tests for the third review of the join system (code-review-3.md, N1 to N6), each replaying
// its reproduction: a graph with standing problems is never adopted or written, a missing receiver never leaves
// the scene, a translated turn is bounded in one frame, a second obstruction just past a seat is met, a
// body with a part left elsewhere is refused, and a failed adoption puts every file back.
//
// Run from the repository root (after the browser build): node tests/server/joins_review3.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-review3-'));
// No geometry here, whatever the environment: a check answers unchecked at once, saying why.
const OCCT_PYTHON = process.env['JOINS_OCCT_PYTHON'] ?? process.env['STUDIO_NATIVE_OCCT_PYTHON'] ?? '';
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
void OCCT_PYTHON;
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
const { loadProject } = await import('../../server/joins/project.ts');
const { buildModel } = await import('../../server/joins/resolve.ts');
const { readGraph, storePaths } = await import('../../server/joins/store.ts');
const { testing } = await import('../../server/joins/geometry.ts');

type Json = Record<string, any>;
type V = [number, number, number];
async function write(op: Json): Promise<Json> {
  const answer = await handle({ dataset: 'enclosure', expectedRev: rev, ...op } as Json as { op: string });
  if (answer.ok) rev = answer['rev'] as number;
  return answer as Json;
}
const why = (answer: Json): string => String(JSON.stringify(answer?.problems ?? answer)).slice(0, 600);
const codes = (answer: Json): string[] => (answer['problems'] ?? []).map((p: Json) => p.code);
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('N1: a graph with a standing problem compiles and is adopted with the problem named', async () => {
  const dir = scenario('n1');
  // The tape comes off the rest of the machine, the frame staying in it.
  const add = await write({ op: 'add', join: { id: 'screws', base: { result: 'rest' }, inputs: [{ part: { name: 'bond_tape_gusset', in: '*_Back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] } });
  assert.equal(add.ok, true, why(add));
  // A problem that stands (the CAD changed under the graph, or a hand edit): the count no longer holds.
  const file = path.join(dir, 'enclosure', 'graph.json');
  const graph = JSON.parse(fs.readFileSync(file, 'utf8'));
  graph.joins[0].inputs[0].part.count = 99;
  fs.writeFileSync(file, JSON.stringify(graph, null, 2));
  const report = await handle({ op: 'report', dataset: 'enclosure' } as never) as Json;
  assert.ok(codes(report).includes('COUNT_MISMATCH'), why(report));
  const compiled: Json = await handle({ op: 'compile', dataset: 'enclosure', write: false, report: 'full' });
  assert.equal(compiled['ok'], true, why(compiled));
  const found = (compiled['findings'] as { code: string; kind: string }[]).find(p => p.code === 'COUNT_MISMATCH');
  assert.equal(found?.kind, 'graph', why(compiled));
  // Retired write-sequence redirects to build, and build auto-adopts and serves the guide with standing problems named.
  assert.deepEqual(codes(await handle({ op: 'write-sequence', dataset: 'enclosure', expectedRev: rev })), ['RENAMED_OP']);
  const adopted = await handle({ op: 'build', dataset: 'enclosure', expectedRev: rev } as never) as unknown as { ok: boolean; findings: { compiled: { byCode: Record<string, number> } } };
  assert.equal(adopted.ok, true, why(adopted));
  assert.ok(adopted.findings.compiled.byCode['COUNT_MISMATCH'], why(adopted));
});

/** A stand-in for a configuration's solid catalog: each part one solid at its seat, some left out. */
function seatCatalog(sm: Json, project: Json, without: (id: string) => boolean = () => false) {
  const solids = new Map<string, { hash: string; world: number[][]; box: { min: number[]; max: number[] } }[]>();
  for (const id of sm.sample.occIds as Set<string>) { const at = sm.sample.seat(id); if (at && !without(id)) solids.set(id, [{ hash: project.occ.get(id)?.geomId ?? id, world: at.world, box: at.box }]); }
  return { key: 'test', solids, missing: new Map<string, string>() };
}

test('N2: a receiver without its solid never leaves the scene: the sweep cannot be answered', async () => {
  scenario('n2');
  assert.equal((await write({ op: 'add', join: { id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] } })).ok, true);
  assert.equal((await write({ op: 'add', join: { id: 'sheet', verb: 'given', parts: ['*_back_sheet'] } })).ok, true);
  // From inside the frame, so the sheet's way meets its members.
  assert.equal((await write({ op: 'add', join: { id: 'install', base: { result: 'frame' }, inputs: [{ result: 'sheet', how: { kind: 'place', dir: '-y', distance: 100 } }] } })).ok, true);
  const project = await loadProject('enclosure');
  const model = buildModel(project, readGraph('enclosure'));
  const sm = model.samples.find(m => m.sample.label === 'FI 250x250x250') as Json;
  const op = sm.operations.get('install')[0];
  const frame = new Set(op.present as string[]);
  const whole = testing.keyOf(project, sm as never, seatCatalog(sm, project) as never, op, op.movers);
  assert.ok(whole && whole.partners.length, 'the sheet can meet the frame');
  // Every receiver unread: no key, so no kept answer and no clear (the review found a clear "boxes" proof).
  const none = testing.keyOf(project, sm as never, seatCatalog(sm, project, id => frame.has(id)) as never, op, op.movers);
  assert.equal(none, null, 'the missing receivers make the sweep unanswerable');
  // A missing part its seat box proves out of reach is part of what the answer holds for.
  const far = [...frame].find(id => !whole.partners.includes(id)) as string;
  assert.ok(far, 'a frame member the sheet cannot reach');
  const without = testing.keyOf(project, sm as never, seatCatalog(sm, project, id => id === far) as never, op, op.movers);
  assert.ok(without, 'an unreachable missing part does not stop the sweep');
  assert.notEqual(without.key, whole.key, 'but it is in the key');
});

/** A world of small cubes (points with a half size) moved and turned about a hinge: exact distances. */
function cubeWorld(cubes: Record<string, { c: V; h: number }[]>, hinge: { axis: V; origin: V } | null) {
  const turn = (p: V, a: number): V => {
    if (!hinge || !a) return p;
    const [x, y, z] = [p[0] - hinge.origin[0], p[1] - hinge.origin[1], p[2] - hinge.origin[2]];
    const c = Math.cos(a), s = Math.sin(a);   // about +z
    return [hinge.origin[0] + x * c - y * s, hinge.origin[1] + x * s + y * c, hinge.origin[2] + z];
  };
  const placed = (id: string, pose?: { offset: V; angle: number }) => (cubes[id] ?? []).map(q => {
    const t = turn(q.c, pose?.angle ?? 0), o = pose?.offset ?? [0, 0, 0];
    return { c: [t[0] + o[0], t[1] + o[1], t[2] + o[2]] as V, h: q.h };
  });
  const gap = (a: { c: V; h: number }, b: { c: V; h: number }): number => {
    const d = [0, 1, 2].map(i => Math.max(0, Math.abs((a.c[i] as number) - (b.c[i] as number)) - a.h - b.h));
    return Math.hypot(d[0] as number, d[1] as number, d[2] as number);
  };
  const box = (id: string) => {
    const list = cubes[id];
    if (!list?.length) return undefined;
    return { min: [0, 1, 2].map(i => Math.min(...list.map(q => (q.c[i] as number) - q.h))) as V, max: [0, 1, 2].map(i => Math.max(...list.map(q => (q.c[i] as number) + q.h))) as V };
  };
  let measured = 0;
  const probe = {
    measure: async (poses: Map<string, { offset: V; angle: number }>, pairs: [string, string][]) => {
      measured++;
      return new Map(pairs.map(([m, c]) => [`${m}|${c}`, Math.min(...placed(m, poses.get(m)).flatMap(a => placed(c, poses.get(c)).map(b => gap(a, b))))]));
    },
    // How deep two cubes overlap: the least of their overlaps along the axes (0 when they do not).
    depth: async (poses: Map<string, { offset: V; angle: number }>, pairs: [string, string][]) => new Map(pairs.map(([m, c]) => [`${m}|${c}`, Math.max(0, ...placed(m, poses.get(m)).flatMap(a => placed(c, poses.get(c)).map(b => Math.min(...[0, 1, 2].map(i => Math.min((a.c[i] as number) + a.h, (b.c[i] as number) + b.h) - Math.max((a.c[i] as number) - a.h, (b.c[i] as number) - b.h))))))])),
  };
  return { box, probe, measured: () => measured };
}

test('N4 family: a seat partner is excused while it stays a fit, never while it is driven deeper into its partner', async () => {
  // At its seat the cube overlaps the block 0.1 mm and still does a hair out: a seat partner. Leaving
  // along +x it goes into the block.
  const into = cubeWorld({ mover: [{ c: [0, 0, 0], h: 0.5 }], block: [{ c: [1.4, 0, 0], h: 1 }] }, null);
  const line = (to: V) => [{ kind: 'line' as const, from: { offset: [0, 0, 0] as V, angle: 0 }, to: { offset: to, angle: 0 }, permits: { seat: true, deflection: false, thread: false }, label: 'out of the seat', weight: 1 }];
  const spec = (world: Json, to: V) => ({ movers: ['mover'], present: ['block'], displaced: new Map(), phases: line(to), hinge: null, box: world.box, turnsInto: new Set<string>(), deflects: () => false });
  const deeper = await testing.sweepWith(spec(into, [20, 0, 0]) as never, into.probe as never);
  assert.equal(deeper.status, 'collision', JSON.stringify(deeper));
  assert.ok((deeper.findings[0]?.at ?? 99) <= 1, `met once a press fit deeper than at its seat, at ${deeper.findings[0]?.at}`);
  // The same overlap kept along the way (a pin along its bore): a fit to the end, excused.
  const along = cubeWorld({ mover: [{ c: [0, 0, 0], h: 0.5 }], block: [{ c: [1.4, 0, 0], h: 1 }] }, null);
  const fit = await testing.sweepWith(spec(along, [0, 0.8, 0]) as never, along.probe as never);
  assert.equal(fit.status, 'clear', JSON.stringify(fit));
  assert.deepEqual(fit.seat, [['mover', 'block']]);
});

test('N3: a turn at an offset is bounded in one frame: a partner the turn sweeps through is met', async () => {
  // The review's fixture: a small cube at [100, 0, 0] turning 20 degrees about the world Z axis, the turn
  // carried 100 mm along X. At 10 degrees its centre is where the partner is.
  const hinge = { axis: [0, 0, 1] as V, origin: [0, 0, 0] as V };
  const world = cubeWorld({ mover: [{ c: [100, 0, 0], h: 0.5 }], partner: [{ c: [198.4807753012208, 17.364817766693033, 0], h: 0.5 }] }, hinge);
  const deg = Math.PI / 180;
  const phases = [{ kind: 'turn' as const, from: { offset: [100, 0, 0] as V, angle: 0 }, to: { offset: [100, 0, 0] as V, angle: 20 * deg }, permits: { seat: false, deflection: false, thread: false }, label: 'turned', weight: 1 }];
  const r = await testing.sweepWith({ movers: ['mover'], present: ['partner'], displaced: new Map(), phases, hinge, box: world.box, turnsInto: new Set(), deflects: () => false }, world.probe as never);
  assert.equal(r.status, 'collision', JSON.stringify(r));
  assert.ok(world.measured() > 0, 'the pair was measured, never discarded by an underestimated reach');
});

test('N4: the first hair out of a seat does not hide a second obstruction of the same part', async () => {
  // The review's fixture: a 0.01 mm mover touching a face at its seat, and a ledge of the same part from
  // 0.1 to 0.2 mm on its way out. A hair (0.3 mm) out it is apart again.
  const world = cubeWorld({ mover: [{ c: [0.005, 0, 0], h: 0.005 }], part: [{ c: [-0.5, 0, 0], h: 0.5 }, { c: [0.15, 0, 0], h: 0.05 }] }, null);
  const phases = [{ kind: 'line' as const, from: { offset: [0, 0, 0] as V, angle: 0 }, to: { offset: [20, 0, 0] as V, angle: 0 }, permits: { seat: true, deflection: false, thread: false }, label: 'out of the seat', weight: 1 }];
  const r = await testing.sweepWith({ movers: ['mover'], present: ['part'], displaced: new Map(), phases, hinge: null, box: world.box, turnsInto: new Set(), deflects: () => false }, world.probe as never);
  assert.equal(r.status, 'collision', JSON.stringify(r));
  const at = r.findings[0]?.at ?? -1;
  assert.ok(at >= 0.07 && at <= 0.1, `met where the ledge is, at ${at} mm`);
});

test('N5: a unit moves whole: moving part of it alone is refused before anything resolves', async () => {
  scenario('n5');
  assert.equal((await write({ op: 'add', join: { id: 'frame', verb: 'reference', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] } })).ok, true);
  assert.equal((await write({ op: 'add', join: { id: 'sheets', verb: 'given', parts: ['*_back_sheet', '*_lid_sheet'] } })).ok, true);
  const moved = await write({ op: 'add', join: { id: 'shift', verb: 'actuate', base: { result: 'sheets' }, moves: { part: { name: '*_back_sheet' } }, motion: { kind: 'translate', dir: '+x', distance: 100 } } });
  assert.equal(moved.ok, false, why(moved));
  assert.ok((moved.problems as Json[]).some(p => p.code === 'BAD_SHAPE' && /whole base unit/.test(p.message)), why(moved));
  const whole = await write({ op: 'add', join: { id: 'shift', verb: 'actuate', base: { result: 'sheets' }, motion: { kind: 'translate', dir: '+x', distance: 100 } } });
  assert.equal(whole.ok, true, why(whole));
});

test('N6: an adoption that fails puts every file back, and can be tried again', async () => {
  const dir = scenario('n6');
  // The output transaction has no physical motion to prove in this empty-document fixture.
  // The Builder's sequence cannot be written (a folder where the file goes).
  fs.mkdirSync(path.join(dir, 'written', 'enclosure.json'), { recursive: true });
  // Write mechanics only: every part declared omitted so the empty guide holds the invariants (a test file, never
  // a declaration the API would take).
  fs.mkdirSync(storePaths('enclosure').dir, { recursive: true });
  fs.writeFileSync(path.join(storePaths('enclosure').dir, 'omissions.json'), JSON.stringify({ format: 'monolith-join-omissions-v1', rev: 1, omissions: [{ component: '*', duplicates: [], reason: 'write mechanics fixture' }] }));
  const failed = await handle({ op: 'build', dataset: 'enclosure', expectedRev: rev } as never) as Json;
  assert.equal(failed.ok, false, why(failed));
  assert.ok(codes(failed).includes('SEQUENCE_WRITE_FAILED'), why(failed));
  const paths = storePaths('enclosure');
  assert.ok(!fs.existsSync(path.join(paths.dir, 'authority.json')), 'no authority without its sequence');
  assert.ok(!fs.existsSync(paths.sequence) && !fs.existsSync(paths.report), 'nothing half written');
  fs.rmSync(path.join(dir, 'written', 'enclosure.json'), { recursive: true });
  const retried = await handle({ op: 'build', dataset: 'enclosure', expectedRev: rev } as never) as Json;
  assert.equal(retried.ok, true, why(retried));
  assert.ok(fs.existsSync(path.join(paths.dir, 'authority.json')) && fs.existsSync(path.join(dir, 'written', 'enclosure.json')));
});
