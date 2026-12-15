// A project-wide acceptance of a kind of contact (graph acceptances, set-acceptance): what whoever steers the project
// decided once, kept in the graph with who decided it and when. A collision with a part it names reads accepted with
// its reason in a compile, a check and the gate. Nothing is measured differently, a contact of the same join it does
// not cover stays open, and a store without one reads as it did.
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { must } from '../../server/checked.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { physicalIdentity, testing } from '../../server/joins/geometry.ts';
import { writeAnswer } from '../../server/joins/geometry.ts';
import { withGeometryEngine } from '../../server/joins/engine.ts';
import type { Catalog } from '../../server/joins/engine.ts';
import { memoryEngine } from './joins_memory_engine.ts';
import type { Graph } from '../../server/joins/model.ts';
import { loadProject } from '../../server/joins/project.ts';
import { handle } from '../../server/joins/api.ts';
import { graphAt, readGraph, storePaths, writeOutput } from '../../server/joins/store.ts';

type Json = Record<string, unknown>;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-project-acceptances-'));
process.env.JOINS_STORE_DIR = root;
process.env.MONOLITH_STUDIO_STATE_ROOT = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
process.env.JOINS_SEQUENCE_DIR = path.join(root, 'output');
process.env.JOINS_DEFLECTION_FILE = path.join(root, 'deflections.json');
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const project = await loadProject('enclosure');
const graph: Graph = { format: 'monolith-join-graph-v2', dataset: 'enclosure', rev: 1, presentation: { steps: { install: { title: 'Install the rear panel' } } }, positions: {}, joins: [
  { id: 'install', verb: 'join', chapter: 'Build', base: { result: 'rest' }, inputs: [{ part: { name: '*_back_sheet' }, how: { kind: 'place', dir: '-y', distance: 100 } }] },
] };
const model = buildModel(project, graph);
const nameOf = (id: string): string => project.occ.get(id)?.name ?? id;
// Every part as its seat box, and a kept answer in every family: on its way in the rear panel meets a strip of tape
// and a frame extrusion.
const catalog: Catalog = { key: 'fixture', solids: new Map(), missing: new Map() };
const samples = model.samples.filter(sm => sm.sample === project.checkSamples.get(sm.sample.family));
for (const sm of samples) for (const id of sm.sample.occIds) {
  const seat = sm.sample.seat(id);
  if (seat && !catalog.solids.has(id)) catalog.solids.set(id, [{ hash: id, world: seat.world, box: seat.box }]);
}
const sweepKeys = (m: typeof model): string[] => m.samples.filter(sm => sm.sample === project.checkSamples.get(sm.sample.family)).flatMap(sm => (sm.operations.get('install') ?? []).flatMap(op => testing.piecesOf(op).map(piece => must(testing.keyOf(project, sm, catalog, op, piece.movers), 'sweep key').key)));
for (const sm of samples) for (const op of sm.operations.get('install') ?? []) for (const piece of testing.piecesOf(op)) {
  const key = must(testing.keyOf(project, sm, catalog, op, piece.movers), 'sweep key'), kept = { probes: 1, seat: [], deflection: [], thread: [], excusedNames: [] };
  const partner = (pattern: RegExp): number => { const at = key.partners.findIndex(p => pattern.test(nameOf(p))); assert.ok(at >= 0, `${pattern} among the partners`); return at; };
  const answer = { ...kept, status: 'collision' as const, findings: [{ m: 0, p: partner(/^bond_tape_/), phase: 0, at: 14.01 }, { m: 0, p: partner(/^HFSB5-/), phase: 0, at: 20.5 }], order: key.order };
  writeAnswer('enclosure', key.key, answer);
  const start = testing.startPlan(project, sm, catalog, piece, answer);
  if (start) writeAnswer('enclosure', start.key, { ...kept, status: 'clear', findings: [], inside: [] } as never);
}
writeOutput(storePaths('enclosure').graph, graph);

interface Issue { identity: string; code: 'SWEEP_COLLISION'; parts: string[] }
interface Said { reason?: string; projectWide?: { name: string; by: string; on: string } }
interface Accepted extends Said { identity: string }
interface Answer { ok: boolean; rev: number; problems?: { code: string }[] }
interface Written extends Answer { findings: unknown[]; warnings: { code: string; subject?: string; message: string }[] }
interface Report extends Answer { steps: { join: string; check: string }[]; physical: { findings: Issue[]; accepted: Accepted[] } }
interface Summary extends Answer { physical: { status: string; accepted: number; acceptedProjectWide?: number } }
interface Checked extends Answer {
  summary: { checks: number; clear: number; accepted?: number; collision: number; unchecked: number; collidingArrivals: number; acceptedProjectWide?: { findings: number; joins: number } }
  families: { family: string; accepted?: number; collision: number }[]
  results: { status: string; arrivals: { status: string; findings: { blockerPart: string; accepted?: Said }[] }[] }[]
}
interface Gated extends Answer { gate: { accepted: { code: string; identity: string; severity: string; accepted: Said }[] } }
const engine = memoryEngine(catalog);
const ask = <T extends Answer>(req: Json): Promise<T> => withGeometryEngine(engine, () => handle({ dataset: 'enclosure', ...req } as never)) as unknown as Promise<T>;
const write = (req: Json): Promise<Written> => ask<Written>({ expectedRev: readGraph('enclosure').rev, reason: 'Record what was decided about tape contact.', ...req });
const said = (answer: unknown): string => JSON.stringify(answer).slice(0, 400);
const read = async (): Promise<{ check: string[]; findings: Issue[]; accepted: Accepted[]; tape: Issue[]; frame: Issue[] }> => {
  const report = await ask<Report>({ op: 'compile', write: false, report: 'full' });
  assert.equal(report.ok, true, said(report));
  const findings = report.physical.findings, touches = (f: Issue, pattern: RegExp): boolean => f.parts.some(p => pattern.test(nameOf(p)));
  return { check: [...new Set(report.steps.filter(step => step.join === 'install').map(step => step.check))], findings, accepted: report.physical.accepted, tape: findings.filter(f => touches(f, /^bond_tape_/)), frame: findings.filter(f => touches(f, /^HFSB5-/)) };
};
const rowsOf = (checked: Checked): { blockerPart: string; accepted?: Said }[] => checked.results.flatMap(r => r.arrivals.flatMap(a => a.findings));
const tape = { components: ['bond_tape_*'], reason: 'Tape gives under whatever presses on it: contact with it never matters in this guide.', by: 'the person steering', on: '2026-11-13' };

test('a store without a project-wide acceptance reads as before: every collision open, nothing counted project-wide', async () => {
  const before = await read();
  assert.deepEqual(before.check, ['collision']);
  assert.ok(before.tape.length > 0 && before.frame.length > 0 && before.tape.length + before.frame.length === before.findings.length);
  assert.deepEqual(before.accepted, []);
  const summary = await ask<Summary>({ op: 'compile', write: false });
  assert.deepEqual(Object.keys(summary.physical).sort(), ['accepted', 'byCode', 'findings', 'status']);
  assert.equal('acceptances' in await ask({ op: 'graph' }), false);
  const checked = await ask<Checked>({ op: 'check', joins: ['install'] });
  assert.equal(checked.ok, true, said(checked));
  assert.equal('acceptedProjectWide' in checked.summary, false);
  assert.ok(rowsOf(checked).length > 0 && rowsOf(checked).every(f => !('accepted' in f)));
});

test('a covered contact reads accepted with the project-wide reason, and another contact of the same join stays open', async () => {
  const before = await read(), keys = sweepKeys(model);
  // Malformed: it names its parts and says why, who decided it and on which day.
  for (const bad of [{ ...tape, on: undefined }, { ...tape, reason: ' ' }, { ...tape, on: 'today' }, { ...tape, components: [] }, { ...tape, components: 'bond_tape_*' }, { ...tape, maxDepthMm: 1 }, 'tape is soft']) {
    const refused = await write({ op: 'set-acceptance', name: 'tape', acceptance: bad });
    assert.equal(refused.problems?.[0]?.code, 'BAD_SHAPE', JSON.stringify(bad));
  }
  assert.equal((await write({ op: 'set-acceptance', acceptance: tape })).problems?.[0]?.code, 'BAD_SHAPE', 'it has a name');
  assert.equal((await write({ op: 'set-acceptance', name: 'tape', acceptance: null })).problems?.[0]?.code, 'BAD_SHAPE', 'nothing to remove');
  const rev = readGraph('enclosure').rev;
  const set = await write({ op: 'set-acceptance', name: 'tape', acceptance: tape });
  assert.equal(set.ok, true, said(set));
  assert.equal(set.rev, rev + 1);
  assert.deepEqual(readGraph('enclosure').acceptances, [{ name: 'tape', ...tape }]);
  // One read lists every one in force with the parts it covers now.
  assert.deepEqual((await ask<Answer & { acceptances: unknown }>({ op: 'graph' })).acceptances, [{ name: 'tape', ...tape, covers: ['bond_tape_flap', 'bond_tape_gusset', 'bond_tape_rails'] }]);
  // What is measured is what it was: the same sweep keys, the same proof identity, the same findings.
  const withIt = buildModel(project, readGraph('enclosure'));
  assert.deepEqual(sweepKeys(withIt), keys);
  for (const sm of samples) assert.equal(physicalIdentity(withIt, must(withIt.samples.find(s => s.sample === sm.sample), 'sample'), 'install', catalog), physicalIdentity(model, sm, 'install', catalog));
  const after = await read();
  assert.deepEqual(after.findings, before.findings, 'no finding is hidden');
  // The tape contacts are accepted project-wide, the frame contacts of the same join are open, so the step is too.
  const wide = { reason: tape.reason, projectWide: { name: 'tape', by: tape.by, on: tape.on } };
  assert.deepEqual(after.accepted, before.tape.map(f => ({ identity: f.identity, ...wide })));
  assert.deepEqual(after.check, ['collision']);
  const summary = await ask<Summary>({ op: 'compile', write: false });
  assert.equal(summary.physical.accepted, before.tape.length);
  assert.equal(summary.physical.acceptedProjectWide, before.tape.length);
  assert.equal(summary.physical.status, 'incomplete');
  // A check says it on each finding it measured and counts them: no join is wholly covered while the frame contact stands.
  const checked = await ask<Checked>({ op: 'check', joins: ['install'] }), rows = rowsOf(checked);
  assert.ok(rows.length > 0 && checked.results.every(r => r.status === 'collision'));
  for (const f of rows) assert.deepEqual(f.accepted, /^bond_tape_/.test(f.blockerPart) ? wide : undefined, f.blockerPart);
  assert.deepEqual(checked.summary.acceptedProjectWide, { findings: rows.filter(f => f.accepted).length, joins: 0 });
  // The gate reads it as it reads an acceptance on a join: information, with the project-wide acceptance named.
  const gated = (await ask<Gated>({ op: 'gate', limit: 1000 })).gate.accepted.filter(f => f.code === 'MOTION_COLLISION');
  assert.deepEqual(new Set(gated.map(f => f.identity)), new Set(before.tape.map(f => f.identity)));
  assert.ok(gated.every(f => f.severity === 'info' && f.accepted.projectWide?.name === 'tape' && f.accepted.reason === tape.reason));
});

test('acceptances on the join keep working beside a project-wide one', async () => {
  const before = await read(), first = must(before.tape[0], 'a tape contact');
  const reason = 'The rear panel presses against the frame at its seat by design.', own = 'Accepted here before anything was decided for the project.';
  const acceptances = [...before.frame.map(f => ({ code: f.code, identity: f.identity, reason })), { code: 'SWEEP_COLLISION', identity: first.identity, reason: own }];
  const written = await write({ op: 'edit', id: 'install', set: { intent: { acceptances } } });
  assert.equal(written.ok, true, said(written));
  assert.deepEqual(written.findings, []);
  const after = await read();
  assert.deepEqual(after.check, ['accepted'], 'every contact is accepted: by the join or project-wide');
  const by = new Map(after.accepted.map(a => [a.identity, a]));
  assert.deepEqual(by.get(first.identity), { identity: first.identity, reason: own }, 'its own acceptance still answers for it');
  assert.equal(after.accepted.filter(a => a.projectWide).length, before.tape.length - 1);
  assert.ok(before.frame.every(f => by.get(f.identity)?.reason === reason));
  // Nothing is migrated or deleted.
  assert.equal(must(readGraph('enclosure').joins[0]?.intent?.acceptances, 'stored').length, acceptances.length);
  assert.equal((await ask<Checked>({ op: 'check', joins: ['install'] })).summary.acceptedProjectWide?.joins, 0, 'the frame contacts are accepted by the join, which a check does not read');
});

test('a project-wide acceptance is protected, shows in history and reads back at an earlier revision', async () => {
  const stored = readGraph('enclosure'), reworded = { ...tape, reason: 'Tape is soft.' };
  // Writing it again or removing it is a deliberate replacement.
  for (const change of [reworded, null]) {
    const refused = await write({ op: 'set-acceptance', name: 'tape', acceptance: change });
    assert.equal(refused.problems?.[0]?.code, 'INTENT_REPLACEMENT_REQUIRED', JSON.stringify(change));
  }
  assert.deepEqual(readGraph('enclosure').acceptances, stored.acceptances);
  // A second one is another entry, and a batch writes one like any other write.
  const second = await write({ op: 'batch', ops: [{ op: 'set-acceptance', name: 'clips', acceptance: { ...tape, components: ['latch_pin_x60', 'clip_*'], reason: 'The clips flex over the panel edge.' } }] });
  assert.equal(second.ok, true, said(second));
  assert.deepEqual(readGraph('enclosure').acceptances?.map(a => a.name), ['tape', 'clips']);
  const removed = await write({ op: 'set-acceptance', name: 'tape', acceptance: null, replaceIntent: true, reason: 'The acceptance of tape contact was withdrawn.' });
  assert.equal(removed.ok, true, said(removed));
  assert.deepEqual(readGraph('enclosure').acceptances?.map(a => a.name), ['clips']);
  // Without it the tape contacts are open again, but for the one the join accepts itself.
  const after = await read();
  assert.equal(after.accepted.filter(a => a.projectWide).length, 0);
  assert.deepEqual(after.check, ['collision']);
  // The history holds each change, and reads the graph back with the project-wide acceptances it had.
  const now = readGraph('enclosure');
  assert.deepEqual(graphAt('enclosure', now, stored.rev)?.graph.acceptances, stored.acceptances);
  assert.equal(graphAt('enclosure', now, 1)?.graph.acceptances, undefined);
  interface Receipt { op: string; reason: string; acceptances?: { before: unknown[] | null; after: unknown[] | null } }
  const receipts = fs.readFileSync(storePaths('enclosure').history, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Receipt).filter(r => r.acceptances);
  assert.deepEqual(receipts.map(r => [r.op, r.acceptances?.before?.length ?? 0, r.acceptances?.after?.length ?? 0]), [['set-acceptance', 0, 1], ['batch', 1, 2], ['set-acceptance', 2, 1]]);
  assert.equal(must(receipts.at(-1), 'the removal').reason, 'The acceptance of tape contact was withdrawn.');
});

test('a join whose every contact is accepted project-wide reads accepted in check and compile alike', async () => {
  const cover = await write({ op: 'batch', ops: [
    { op: 'set-acceptance', name: 'tape', acceptance: tape },
    { op: 'set-acceptance', name: 'frame', acceptance: { ...tape, components: ['HFSB5-*'], reason: 'Rear panel seats flush against the frame extrusion.' } },
  ] });
  assert.equal(cover.ok, true, said(cover));
  const compiled = await read();
  assert.deepEqual(compiled.check, ['accepted'], 'compile marks the wholly covered join accepted');
  const checked = await ask<Checked>({ op: 'check', joins: ['install'] });
  assert.equal(checked.ok, true, said(checked));
  assert.ok(checked.results.length > 0);
  assert.ok(checked.results.every(r => r.status === 'accepted'), 'every result row reads accepted');
  assert.ok(checked.results.every(r => r.arrivals.every(a => a.status === 'accepted')), 'every wholly covered arrival reads accepted');
  assert.equal(checked.summary.collision, 0, 'summary counts zero open collisions');
  assert.equal(checked.summary.collidingArrivals, 0, 'summary counts zero colliding arrivals');
  assert.equal(checked.summary.accepted, checked.results.length, 'summary counts every accepted join');
  assert.deepEqual(checked.summary.acceptedProjectWide, { findings: rowsOf(checked).length, joins: checked.results.length });
  assert.ok(checked.families.every(f => f.collision === 0 && f.accepted === 1), 'family summaries agree with the overall summary');
});
