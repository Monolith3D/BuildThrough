import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { must } from '../../server/checked.ts';
import { gateGuide, gateContext, checkOffsets } from '../../server/joins/gate.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { proofOf, physicalIdentity, physicalIssues, acceptedPhysicalIssue, testing } from '../../server/joins/geometry.ts';
import { writeAnswer } from '../../server/joins/geometry.ts';
import { withGeometryEngine } from '../../server/joins/engine.ts';
import type { Catalog } from '../../server/joins/engine.ts';
import { memoryEngine } from './joins_memory_engine.ts';
import type { Graph } from '../../server/joins/model.ts';
import { loadProject } from '../../server/joins/project.ts';
import { handle } from '../../server/joins/api.ts';
import { readGraph, storePaths, writeOutput } from '../../server/joins/store.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';

type Json = Record<string, any>;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-port-proof-'));
process.env.JOINS_STORE_DIR = root;
process.env.MONOLITH_STUDIO_STATE_ROOT = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
process.env.JOINS_SEQUENCE_DIR = path.join(root, 'output');
process.env.JOINS_DEFLECTION_FILE = path.join(root, 'deflections.json');
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
const project = await loadProject('enclosure');
const graph: Graph = { format: 'monolith-join-graph-v2', dataset: 'enclosure', rev: 1, presentation: { steps: { install: { title: 'Install the rear panel' } } }, positions: {}, joins: [
  { id: 'install', verb: 'join', chapter: 'Build', base: { result: 'rest' }, inputs: [{ part: { name: '*_back_sheet' }, how: { kind: 'place', dir: '-y', distance: 100 } }] },
] };
const model = buildModel(project, graph), compiled = compileGraph(model).doc;
const evidence = (status: string, identity?: string) => [...project.checkSamples.values()].map(s => ({ join: 'install', sample: s.label, status, supportStatus: 'supported', ...(identity ? { identity } : {}) }));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('S2: later teaching units wait at their checked queue starts, while unrelated or altered poses refuse', () => {
  const g: Graph = { format: 'monolith-join-graph-v2', dataset: 'fixture', rev: 1, presentation: {}, positions: {}, joins: [{ id: 'fit', verb: 'join', base: { part: { occ: ['base'] } }, inputs: [] }] };
  const track = (part: string, x: number) => ({ id: part, target: `occ|${part}`, channel: 'translation', startMs: 0, durationMs: 500, from: [x,0,0], to: [0,0,0] });
  const doc: Json = { seq: { steps: [{ key: 'js_fit', stageId: 'build' }, { key: 'js_fit_b2', stageId: 'build' }], groups: [], stageOrder: ['build'], stageTimelines: { build: { version: 1, id: 'build', initial: { visible: ['occ|a','occ|b'], pose: { 'occ|a': [10,0,0], 'occ|b': [20,0,0] }, rotation: {}, rotationPivot: {} }, segments: [{ kind: 'step', stepKey: 'js_fit', durationMs: 500, tracks: [track('a',10)] }, { kind: 'step', stepKey: 'js_fit_b2', durationMs: 500, tracks: [track('b',20)] }] } } } };
  const sm: Json = { sample: { label: 'fixture', occIds: new Set(['a','b','c']) }, nodes: new Map([['fit',{ exists: true, instances: [] }]]), posesBefore: new Map([['fit',new Map([['a',[-50,0,0]],['b',[-50,0,0]],['c',[-50,0,0]]])]]), initialPose: () => [-50,0,0], operations: new Map([['fit',[{ kind: 'unit', movers: ['a'], start: { offset: [10,0,0] } },{ kind: 'unit', movers: ['b'], start: { offset: [20,0,0] } }]]]) };
  const m = { graph: g, project: { checkSamples: new Map() }, samples: [sm], walk: ['fit'] } as unknown as GraphModel;
  const check = () => checkOffsets(gateContext(doc,g,{model:m}));
  assert.deepEqual(check(),[], 'the later checked unit is already queued for this join');
  doc.seq.stageTimelines.build.initial.pose['occ|b']=[21,0,0];
  assert.ok(check().some(p=>p.code==='PART_NOT_WHERE_CHECKED'&&p.part==='occ|b'));
  doc.seq.stageTimelines.build.initial.pose['occ|b']=[20,0,0];
  sm.operations.get('fit')[1].start.offset=[21,0,0];
  assert.ok(check().some(p=>p.code==='PART_NOT_WHERE_CHECKED'&&p.part==='occ|b'), 'a future track alone cannot establish the physical queue');
  sm.operations.get('fit')[1].start.offset=[20,0,0];
  doc.seq.stageTimelines.build.initial.visible.push('occ|c');
  doc.seq.stageTimelines.build.initial.pose['occ|c']=[20,0,0];
  assert.ok(check().some(p=>p.code==='PART_NOT_WHERE_CHECKED'&&p.part==='occ|c'), 'stationary context still has to stand where checked');
  doc.seq.stageTimelines.build.initial.visible.pop();
  doc.seq.stageTimelines.build.segments[1].stepKey='js_other';
  assert.ok(check().some(p=>p.code==='PART_NOT_WHERE_CHECKED'&&p.part==='occ|b'), 'another join cannot grant queue authority');
});

test('S2: a supported endpoint plus a collision refuses the guide', () => {
  const report = gateGuide(compiled, graph, { model, support: evidence('collision') });
  assert.equal(report.ok, false, 'endpoint support is not motion clearance');
  assert.ok(report.failures.some(f => f.code === 'MOTION_COLLISION'));
});

test('S2: pending, unchecked and stale motion identity never certify clearance', () => {
  for (const status of ['pending', 'unchecked', 'proven']) {
    const report = gateGuide(compiled, graph, { model, support: evidence(status, 'old-motion-identity') });
    assert.equal(report.ok, false, `${status} with an obsolete identity`);
    assert.ok(report.findings.some(f => f.severity === 'unproven'));
  }
});

test('S2: missing required solids remain incomplete even when bounds produce no candidate pairs', () => {
  const rows = proofOf(project, model, new Map(), () => ({ key: 'missing-required-solids', solids: new Map(), missing: new Map([['missing', 'source unavailable']]) }));
  assert.ok(rows.flatMap(f => f.joins).every(j => j.status === 'pending' || j.status === 'unchecked'), JSON.stringify(rows));
});

test('S2: a measured collision cannot hide an unmeasured piece in the same operation', () => {
  const row = { join: 'install', identity: 'current-motion', motionKeys: ['checked-piece'], status: 'collision', supportStatus: 'supported', motionIncomplete: 'Another required piece could not be measured', collisions: [{ part: 'A', blocker: 'B', phase: 'install', at: 1, mover: 'a', other: 'b', operation: 'slot-1' }] };
  const issues = physicalIssues([{ family: 'fixture', checkedAt: 'fixture', joins: [row as never] }]);
  assert.ok(issues.some(i => i.code === 'SWEEP_COLLISION'));
  assert.ok(issues.some(i => i.code === 'CAD_GEOMETRY_GAP'));
});

test('S2: changed path gets a new identity even when the join name and finding remain the same', () => {
  const changed = structuredClone(graph);
  changed.joins[0]!.inputs![0]!.how.distance = 110;
  const before = proofOf(project, model).flatMap(f => f.joins) as Json[];
  const after = proofOf(project, buildModel(project, changed)).flatMap(f => f.joins) as Json[];
  assert.notEqual(before[0]!.identity, after[0]!.identity);
  const text = structuredClone(graph);
  text.presentation = { steps: { [text.joins[0]!.id]: { title: 'Fit the back sheet', camera: { view: 'HOME', zoom: 1.2 } } } };
  const same = proofOf(project, buildModel(project, text)).flatMap(f => f.joins) as Json[];
  assert.equal(before[0]!.identity, same[0]!.identity, 'ordinary text and camera changes reuse physical proof');
});

test('S2: an unmeasured changed insertion is written unchecked, compiles as unchecked and is adopted with its unproven motion named', async () => {
  const paths = storePaths('enclosure');
  writeOutput(paths.graph, graph);
  // A write measures nothing: no geometry is configured here, and the write still commits.
  const result = await handle({ op: 'edit', dataset: 'enclosure', expectedRev: 1, reason: 'Change the insertion distance.', id: 'install', set: { source: 'maintainer', intent: { notes: 'This motion is sanctioned and clear.' }, inputs: [{ part: { name: '*_back_sheet' }, how: { kind: 'place', dir: '-y', distance: 110 } }] } } as never);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result['physical'], { status: 'unchecked', measured: [] });
  const rev = result['rev'] as number;
  assert.equal(readGraph('enclosure').rev, rev);
  // Its step shows unchecked in the compile report, never clear.
  const compiled = await handle({ op: 'compile', dataset: 'enclosure', write: false, report: 'full' });
  assert.equal(compiled.ok, true, JSON.stringify(compiled).slice(0, 400));
  const steps = compiled['steps'] as { join: string; check: string }[];
  assert.deepEqual([...new Set(steps.filter(step => step.join === 'install').map(step => step.check))], ['unchecked']);
  // Nothing is served yet, so adoption compares nothing: it writes the guide and names the unproven motion.
  const adopted = await handle({ op: 'build', dataset: 'enclosure', expectedRev: rev }) as unknown as { ok: boolean; gate: { served: boolean; status: string; new: { failures: { code: string; severity?: string }[] } } };
  assert.equal(adopted.ok, true, JSON.stringify(adopted).slice(0, 400));
  assert.deepEqual([adopted.gate.served, adopted.gate.status], [false, 'unproven']);
  assert.ok(adopted.gate.new.failures.some(f => f.code === 'MOTION_UNPROVEN' && f.severity === 'unproven'), JSON.stringify(adopted.gate).slice(0, 400));
  for (const file of [path.join(paths.dir, 'authority.json'), path.join(root, 'output/enclosure.json')]) fs.rmSync(file);
});

test('S2: a text edit keeps unchanged standing proof debt visible without scheduling a new sweep', async () => {
  const paths = storePaths('enclosure'); writeOutput(paths.graph, graph);
  const result = await handle({ op: 'set-text', dataset: 'enclosure', expectedRev: 1, reason: 'Clarify the same insertion.', id: 'install', title: 'Fit the back sheet' } as never) as Json;
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.physical, { status: 'unchecked', measured: [] });
  assert.ok(result.rev > 1, 'the write goes above the project revision');
  assert.equal(readGraph('enclosure').rev, result.rev);
});

test('S2: equivalent current proof passes, a new route cannot inherit the same-name standing finding', () => {
  const support = [...project.checkSamples.values()].map(sample => {
    const sm = model.samples.find(s => s.sample === sample)!;
    return { join: 'install', sample: sample.label, identity: physicalIdentity(model, sm, 'install'), motionKeys: ['checked-slot'], status: 'proven', supportStatus: 'supported' };
  });
  assert.equal(gateGuide(compiled, graph, { model, support }).ok, true);
  const changed = structuredClone(graph); changed.joins[0]!.inputs![0]!.how.distance = 125;
  assert.equal(gateGuide(compileGraph(buildModel(project, changed)).doc, changed, { model: buildModel(project, changed), support }).ok, false);
  const issue = (g: Graph) => physicalIssues(proofOf(project, buildModel(project, g)))[0]!;
  assert.notEqual(issue(graph).identity, issue(changed).identity);
});

test('an acceptance with a reason and no decision record makes its step accepted, for exactly the finding it names', async () => {
  writeOutput(storePaths('enclosure').graph, graph);
  // Every part as its seat box, and a kept answer that the rear panel meets a neighbour on its way in, in every family.
  const catalog: Catalog = { key: 'fixture', solids: new Map(), missing: new Map() };
  const samples = model.samples.filter(sm => sm.sample === project.checkSamples.get(sm.sample.family));
  for (const sm of samples) for (const id of sm.sample.occIds) {
    const seat = sm.sample.seat(id);
    if (seat && !catalog.solids.has(id)) catalog.solids.set(id, [{ hash: id, world: seat.world, box: seat.box }]);
  }
  for (const sm of samples) for (const op of sm.operations.get('install') ?? []) for (const piece of testing.piecesOf(op)) {
    const key = must(testing.keyOf(project, sm, catalog, op, piece.movers), 'sweep key'), kept = { probes: 1, seat: [], deflection: [], thread: [], excusedNames: [] };
    const answer = { ...kept, status: 'collision' as const, findings: [{ m: 0, p: 0, phase: 0, at: 14.01 }], order: key.order };
    writeAnswer('enclosure', key.key, answer);
    // It starts inside nothing.
    const start = testing.startPlan(project, sm, catalog, piece, answer);
    if (start) writeAnswer('enclosure', start.key, { ...kept, status: 'clear', findings: [], inside: [] } as never);
  }
  interface Report { ok: boolean; rev: number; steps: { join: string; check: string }[]; findings: unknown[]; physical: { findings: { identity: string; code: 'SWEEP_COLLISION' }[]; accepted: unknown[] } }
  const engine = memoryEngine(catalog);
  const ask = (req: Record<string, unknown>): Promise<Report> => withGeometryEngine(engine, () => handle({ dataset: 'enclosure', ...req } as never)) as unknown as Promise<Report>;
  const read = async (): Promise<{ check: string[]; findings: Report['physical']['findings']; accepted: unknown[] }> => {
    const report = await ask({ op: 'compile', write: false, report: 'full' });
    assert.equal(report.ok, true, JSON.stringify(report).slice(0, 400));
    return { check: [...new Set(report.steps.filter(step => step.join === 'install').map(step => step.check))], findings: report.physical.findings, accepted: report.physical.accepted };
  };
  const before = await read();
  assert.deepEqual(before.check, ['collision']);
  assert.ok(before.findings.length > 1 && before.findings.every(f => f.code === 'SWEEP_COLLISION'));
  // The author's word, written as the tool text says: the code, the exact finding and why. No decision record exists.
  const reason = 'The rear panel presses against the frame at its seat by design.';
  const accept = (findings: typeof before.findings, expectedRev: number): Promise<Report> => ask({ op: 'edit', expectedRev, reason: 'Accept the seat contact.', replaceIntent: true, id: 'install', set: { intent: { acceptances: findings.map(f => ({ code: f.code, identity: f.identity, reason })) } } });
  // Every finding but one accepted: the step is still a collision.
  const partly = await accept(before.findings.slice(1), 1);
  assert.equal(partly.ok, true, JSON.stringify(partly).slice(0, 400));
  assert.deepEqual((await read()).check, ['collision']);
  // All of them, the one already accepted written again without its readable fields.
  const written = await accept(before.findings, partly.rev);
  assert.deepEqual(written.findings, [], 'each acceptance names a current finding and reads complete');
  const after = await read();
  assert.deepEqual(after.check, ['accepted']);
  assert.deepEqual(after.accepted, before.findings.map(f => ({ identity: f.identity, reason })));
  // The write filled in what met what and where, and the reason reads back from the graph.
  const stored = must(readGraph('enclosure').joins[0]?.intent?.acceptances, 'stored acceptances');
  for (const a of stored) assert.ok(a.reason === reason && a.code === 'SWEEP_COLLISION' && a.mover?.name && a.other?.name && a.phase && a.at?.unit === 'mm', JSON.stringify(a));
  // A stored acceptance that cites a decision instead still accepts, the citation kept as written.
  const cited = structuredClone(readGraph('enclosure'));
  must(cited.joins[0], 'install').intent = { decisions: ['rul_old'], acceptances: stored.map(a => { const { reason: _reason, ...rest } = a; return { ...rest, decision: 'rul_old' }; }) };
  const citedModel = buildModel(project, cited), issue = must(physicalIssues(proofOf(project, citedModel, new Map(), () => catalog))[0], 'a finding');
  assert.equal(acceptedPhysicalIssue(citedModel, issue)?.acceptance.decision, 'rul_old');
  // Another contact is another finding, and a geometry gap is never accepted.
  assert.equal(acceptedPhysicalIssue(citedModel, { ...issue, identity: 'f'.repeat(64), formerIdentities: [] }), null);
  assert.equal(acceptedPhysicalIssue(citedModel, { ...issue, code: 'CAD_GEOMETRY_GAP' }), null, 'failed geometry cannot be waived into clearance');
});

test('S2: coalesced background work releases every pending identity and never grants clearance', { timeout: 5000 }, async t => {
  const { enableBackgroundProof, runProof, scheduleProof, proofIdle, proofQueue } = await import('../../server/joins/proof.ts');
  enableBackgroundProof(true);
  let release!: () => void;
  const first = runProof('coalesced-fixture', ['held'], () => new Promise<void>(resolve => { release = resolve; }));
  while (!proofQueue('coalesced-fixture').running && !t.signal.aborted) await new Promise(resolve => setImmediate(resolve));
  scheduleProof('coalesced-fixture', ['one'], async () => ({ rev: 1, unchecked: new Map() }));
  scheduleProof('coalesced-fixture', ['two', 'two'], async () => ({ rev: 2, unchecked: new Map() }));
  assert.deepEqual(new Set(proofQueue('coalesced-fixture').pending), new Set(['held', 'one', 'two']));
  release(); await first; await proofIdle('coalesced-fixture');
  assert.deepEqual(proofQueue('coalesced-fixture').pending, []);
  enableBackgroundProof(false);
});

test('S2: a source change after preflight refuses before the expected-revision commit', async () => {
  const paths = storePaths('enclosure');
  writeOutput(paths.graph, graph);
  fs.writeFileSync(process.env.JOINS_DEFLECTION_FILE!, JSON.stringify({ format: 'monolith-part-deflection-v1', rev: 1, parts: [] }));
  // The engine lists its sources once per check sample at preflight. The facts change before the commit lists them again.
  const engine = memoryEngine({ key: 'source-change', solids: new Map(), missing: new Map() });
  let calls = 0;
  engine.buildSources = () => {
    if (++calls === project.checkSamples.size + 1) fs.writeFileSync(process.env.JOINS_DEFLECTION_FILE!, JSON.stringify({ format: 'monolith-part-deflection-v1', rev: 2, parts: [] }));
    return { files: [], source: new Map() };
  };
  const history = fs.readFileSync(paths.history), before = fs.readFileSync(paths.graph);
  const result = await withGeometryEngine(engine, () => handle({ op: 'set-text', dataset: 'enclosure', expectedRev: 1, reason: 'Clarify the same operation.', id: 'install', title: 'Fit the back sheet' } as never)) as Json;
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.ok(result.problems?.some((p: Json) => p.code === 'PROOF_INPUTS_CHANGED'), JSON.stringify(result));
  assert.deepEqual(fs.readFileSync(paths.graph), before);
  assert.deepEqual(fs.readFileSync(paths.history), history);
});
