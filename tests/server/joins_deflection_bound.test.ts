import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { testing } from '../../server/joins/geometry.ts';
import { declareDeflection, declarationsFile, listDeflections } from '../../server/joins/facts.ts';
import { readDeclarations, expandDeclarations } from '../../server/joins/declarations.ts';
import { DEFLECTION_FORMAT, deflectionFact, deflectionMaxMm, deflectsInto, readDeflections } from '../../server/part_facts.ts';
import type { Authored } from '../../server/joins/declarations.ts';
import { loadProject } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import type { Project } from '../../server/joins/project.ts';
import type { SweepSpec } from '../../server/joins/geometry.ts';
import { checkPhases } from '../../server/joins/operations.ts';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-deflection-bound-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function fixture(depth: number, maxMm?: number): SweepSpec {
  // A 20 mm flexure overlaps the receiver by depth at its seat, then pulls out.
  return { movers: ['clip'], present: ['receiver'], displaced: new Map(), hinge: null,
    phases: [{ kind: 'line', from: { offset: [0, 0, 0], angle: 0 }, to: { offset: [-25, 0, 0], angle: 0 }, permits: { seat: true, deflection: true, thread: false }, label: 'approach', weight: 1 }],
    box: id => id === 'clip' ? { min: [-20 + depth, 0, 0], max: [depth, 20, 20] } : { min: [0, 0, 0], max: [20, 20, 20] },
    turnsInto: new Set(), deflects: () => true,
    deflectionMaxMm: () => maxMm };
}
const probe = (depth: number) => ({
  measure: async () => new Map([['clip|receiver', 0]]),
  depth: async (poses: Map<string, { offset: number[] }>) => new Map([['clip|receiver', Math.max(0, depth + poses.get('clip')!.offset[0]!)]])
});

test('maxMm 0.651 permits a spring compressed on every leg of a path and refuses a 10 mm pass-through', async () => {
  // Lowered onto the spring at the end of its first leg (depth at z = 0), then slid across it into the seat.
  const project = await loadProject('enclosure'), samples = [...project.checkSamples.values()].slice(0, 1), graph = emptyGraph('enclosure');
  const [clip, spring] = ['clip_x60', '_rear_panel'].map(name => [...samples[0]?.occIds ?? []].find(id => project.occ.get(id)?.name.endsWith(name)));
  graph.joins = [{ id: 'spring', verb: 'reference', parts: [{ occ: [spring] }] }, { id: 'fit', base: { result: 'spring' }, inputs: [{ part: { occ: [clip] }, how: { kind: 'path', via: [[0, 6, 35], [0, 6, 0]] } }] }].flatMap(j => normalizeJoin(j, []) ?? []);
  const op = buildModel(project, graph, samples).samples[0]?.operations.get('fit')?.[0] ?? assert.fail('no operation');
  assert.deepEqual(op.phases.map(ph => ph.label), ['to waypoint 2', 'into the seat']);
  const path = (depth: number, maxMm?: number) => testing.sweepWith({ ...fixture(depth, maxMm), phases: checkPhases(op), box: () => ({ min: [-40, -40, -40], max: [40, 40, 40] }) }, { ...probe(depth), depth: async poses => new Map([['clip|receiver', Math.max(0, depth - (poses.get('clip')?.offset[2] ?? 0))]]) });
  const small = await path(0.6, 0.651), deep = await path(10, 0.651);
  assert.deepEqual([small.status, small.deflection], ['clear', [['clip', 'receiver']]], JSON.stringify(small));
  assert.deepEqual([deep.status, deep.deflection], ['collision', []]);
  assert.match(deep.findings[0]?.reason ?? '', /exceeding declared deflection: 10 mm overlap exceeds maxMm 0.651 mm/);
  assert.equal((await path(10)).status, 'clear', 'an unbounded declaration');
});

test('bounded deflection is checked beyond the seat, not waived for the pair', async () => {
  const spec = fixture(1, 1.5);
  const p = probe(1);
  p.depth = async poses => new Map([['clip|receiver', Math.abs(poses.get('clip')!.offset[0]! + 5) < 1 ? 10 : 1]]);
  const deep = await testing.sweepWith(spec, p);
  assert.equal(deep.status, 'collision');
  assert.ok(deep.findings[0]!.at > 3);
});

test('write validates maxMm and projects the bound through reload and migration', () => {
  const project = { dataset: 'fixture', deflectionFile: path.join(root, 'part_deflection.json'), occ: new Map(['clip', 'receiver', 'other', 'fourth'].map(name => [name, { name }])) } as unknown as Project;
  const request = { expectedRev: 0, component: 'clip', deflects: 'flexure', into: ['receiver'], reason: 'The snap bends into its receiver.' };
  for (const maxMm of [0, -1, NaN, Infinity, '1.5', null]) assert.throws(() => declareDeflection(project, { ...request, maxMm }), /maxMm/);
  declareDeflection(project, { ...request, maxMm: 1.5 });
  const projected = JSON.parse(fs.readFileSync(project.deflectionFile, 'utf8'));
  assert.equal(projected.parts[0].maxMm, 1.5);
  assert.equal(readDeflections(fs.readFileSync(project.deflectionFile)).get('clip')!.maxMm, 1.5);
  const authored = readDeclarations(declarationsFile('fixture'), project.deflectionFile);
  assert.equal(authored.declarations[0]!.maxMm, 1.5);
  assert.equal(expandDeclarations(authored.declarations, ['clip', 'receiver']).facts.get('clip')!.maxMm, 1.5);
  assert.equal(readDeclarations(path.join(root, 'absent.json'), project.deflectionFile).declarations[0]!.maxMm, 1.5);
});

test('the sweep uses the bound in either direction and its cache key changes with maxMm', async () => {
  const project = await loadProject('enclosure');
  const graph = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures/joins_clip_route.json'), 'utf8'));
  const model = buildModel(project, graph);
  const sm = model.samples.find(s => s.sample === project.checkSamples.get(s.sample.family) && s.sample.params['family'] === 'FL')!;
  const op = sm.operations.get('p2_flap_rail_a_first_latches')![0]!;
  const clip = op.movers[0]!, receiver = [...sm.sample.occIds].find(id => project.occ.get(id)!.name === '250mm_flap_rail_a_x2')!;
  const catalog = { key: 'fixture', solids: new Map([...sm.sample.occIds].map(id => [id, [{ hash: id, box: sm.sample.seat(id)!.box, world: sm.sample.seat(id)!.world }]])), missing: new Map() };
  const clipPart = project.occ.get(clip)!, receiverPart = project.occ.get(receiver)!;
  clipPart.deflection = { kind: 'flexure', into: [receiverPart.name], maxMm: 1.5 };
  const first = testing.keyOf(project, sm, catalog as never, op, op.movers)!;
  assert.equal(testing.specOf(project, catalog as never, op).deflectionMaxMm!(clip, receiver), 1.5);
  clipPart.deflection.maxMm = 15;
  const deeper = testing.keyOf(project, sm, catalog as never, op, op.movers)!;
  assert.notEqual(first.key, deeper.key);
  assert.notEqual(first.bare, deeper.bare);
  receiverPart.deflection = { kind: 'flexure', into: [clipPart.name], maxMm: 1 };
  assert.equal(testing.specOf(project, catalog as never, op).deflectionMaxMm!(clip, receiver), 1);
  clipPart.deflection.into = [{ pattern: receiverPart.name, maxMm: 0.75 }];
  const perPartner = testing.keyOf(project, sm, catalog as never, op, op.movers)!;
  const spec = testing.specOf(project, catalog as never, op);
  assert.equal(spec.deflectionMaxMm!(clip, receiver), 0.75);
  assert.equal(spec.deflectionMaxMm!(receiver, clip), 0.75);
  assert.notEqual(perPartner.key, deeper.key);
  assert.notEqual(perPartner.bare, deeper.bare);
  clipPart.deflection.into = [{ pattern: receiverPart.name, maxMm: 0.9 }];
  const changedPartner = testing.keyOf(project, sm, catalog as never, op, op.movers)!;
  assert.notEqual(changedPartner.key, perPartner.key);
  assert.notEqual(changedPartner.bare, perPartner.bare);
});

test('one declaration retains two partner bounds and a plain partner default through facts, projection and migration', () => {
  const names = ['clip', 'hinge_a', 'hinge_b', 'straight', 'sheet'];
  const project = { dataset: 'partner-bounds', deflectionFile: path.join(root, 'partners.json'), occ: new Map(names.map(name => [name, { name }])) } as unknown as Project;
  const request = { expectedRev: 0, component: 'clip', deflects: 'flexure', into: [{ pattern: 'hinge_*', maxMm: 0.945 }, { pattern: 'straight', maxMm: 1.94 }, 'sheet'], maxMm: 1.1, reason: 'The clip flexes by different depths into each receiver.' };
  const answer = declareDeflection(project, request);
  assert.deepEqual(answer.declaration.into, request.into);
  assert.deepEqual(answer.declaration.intoComponents, ['hinge_a', 'hinge_b', 'sheet', 'straight']);
  assert.deepEqual(listDeflections(project), [answer.declaration]);
  const authored = readDeclarations(declarationsFile(project.dataset), project.deflectionFile);
  assert.deepEqual(authored.declarations[0]!.into, request.into);
  const projected = JSON.parse(fs.readFileSync(project.deflectionFile, 'utf8'));
  assert.deepEqual(projected.parts[0].into, [{ pattern: 'hinge_a', maxMm: 0.945 }, { pattern: 'hinge_b', maxMm: 0.945 }, 'sheet', { pattern: 'straight', maxMm: 1.94 }]);
  assert.deepEqual(projected.parts[0].declaredAs.into, request.into);
  const expanded = expandDeclarations(authored.declarations, names).facts;
  assert.deepEqual(readDeflections(fs.readFileSync(project.deflectionFile)), expanded);
  const fact = deflectionFact(['clip'], expanded)!;
  assert.equal(deflectionMaxMm(fact, 'hinge_a'), 0.945);
  assert.equal(deflectionMaxMm(fact, 'straight'), 1.94, 'an entry may also raise the declaration default');
  assert.equal(deflectionMaxMm(fact, 'sheet'), 1.1);
  assert.equal(deflectsInto(fact, 'straight__geo_abc'), true);
  assert.equal(deflectsInto(fact, 'unlisted'), false);
  assert.deepEqual(readDeclarations(path.join(root, 'missing-partners.json'), project.deflectionFile).declarations, authored.declarations);
});

test('the checker allows one partner and refuses the other at the same overlap depth', async () => {
  const names = ['clip', 'hinge', 'straight'];
  const declaration: Authored = { component: 'clip', deflects: 'flexure', into: [{ pattern: 'hinge', maxMm: 0.945 }, { pattern: 'straight', maxMm: 1.94 }], reason: 'Different receiver depths.' };
  const fact = deflectionFact(['clip'], expandDeclarations([declaration], names).facts)!;
  const project = { occ: new Map(names.map(name => [name, { name, deflection: name === 'clip' ? fact : null }])) } as unknown as Project;
  // The operation adapter supplies the real declaration rules to the synthetic depth probe.
  const op = { movers: ['clip'], present: ['hinge', 'straight'], displaced: new Map(), phases: fixture(1.5).phases, screw: false, frame: [0, 0, 0], end: { offset: [0, 0, 0], angle: 0 } };
  const rules = testing.specOf(project, { solids: new Map() } as never, op as never);
  const spec = { ...fixture(1.5), present: ['hinge', 'straight'], deflects: rules.deflects, deflectionMaxMm: rules.deflectionMaxMm! };
  const pairProbe = {
    measure: async () => new Map(['hinge', 'straight'].map(p => [`clip|${p}`, 0])),
    depth: async (poses: Map<string, { offset: number[] }>) => new Map(['hinge', 'straight'].map(p => [`clip|${p}`, Math.max(0, 1.5 + poses.get('clip')!.offset[0]!)])),
  };
  const allowed = await testing.sweepWith({ ...spec, present: ['straight'] }, pairProbe);
  assert.equal(allowed.status, 'clear', JSON.stringify(allowed));
  assert.deepEqual(allowed.deflection, [['clip', 'straight']]);
  const result = await testing.sweepWith({ ...spec, present: ['hinge'] }, pairProbe);
  assert.equal(result.status, 'collision', JSON.stringify(result));
  assert.deepEqual(result.deflection, []);
  assert.deepEqual(result.findings.map(f => f.partner), ['hinge']);
  assert.match(result.findings[0]!.reason!, /1.5 mm overlap exceeds maxMm 0.945 mm/);
  assert.equal(rules.deflectionMaxMm!('hinge', 'clip'), 0.945);
  assert.equal(rules.deflectionMaxMm!('straight', 'clip'), 1.94);
});

test('a plain partner inherits the declaration bound and overlapping entries keep explicit bounds', async () => {
  const declaration: Authored = { component: 'clip', deflects: 'flexure', into: ['receiver*', { pattern: 'receiver_a', maxMm: 1.5 }, { pattern: 'receiver_a', maxMm: 2 }], maxMm: 0.9, reason: 'One receiver needs more flexure.' };
  const fact = deflectionFact(['clip'], expandDeclarations([declaration], ['clip', 'receiver_a', 'receiver_b']).facts)!;
  assert.equal(deflectionMaxMm(fact, 'receiver_a'), 1.5);
  assert.equal(deflectionMaxMm(fact, 'receiver_b'), 0.9);
  const result = await testing.sweepWith(fixture(1, deflectionMaxMm(fact, 'receiver_b')), probe(1));
  assert.equal(result.status, 'collision');
  assert.match(result.findings[0]!.reason!, /maxMm 0.9 mm/);
  delete declaration.maxMm;
  const noDefault = deflectionFact(['clip'], expandDeclarations([declaration], ['clip', 'receiver_a', 'receiver_b']).facts)!;
  assert.equal(deflectionMaxMm(noDefault, 'receiver_a'), 1.5);
  assert.equal(deflectionMaxMm(noDefault, 'receiver_b'), undefined);
});

test('invalid partner objects and unknown partner patterns refuse before any write', () => {
  const project = { dataset: 'bad-partners', deflectionFile: path.join(root, 'bad-partners.json'), occ: new Map(['clip', 'receiver', 'other', 'fourth'].map(name => [name, { name }])) } as unknown as Project;
  const request = { expectedRev: 0, component: 'clip', deflects: 'flexure', reason: 'The snap flexes.' };
  for (const entry of [null, 4, [], {}, { pattern: '', maxMm: 1 }, { pattern: '   ', maxMm: 1 }, { pattern: 1, maxMm: 1 }, ...[undefined, 0, -1, NaN, Infinity, '1', null].map(maxMm => ({ pattern: 'receiver', maxMm }))]) {
    assert.throws(() => declareDeflection(project, { ...request, into: [entry] }), /into\[0\]/);
  }
  assert.throws(() => declareDeflection(project, { ...request, into: [{ pattern: 'missing*', maxMm: 1 }] }), /names no part/);
  assert.equal(fs.existsSync(declarationsFile(project.dataset)), false);
  assert.equal(fs.existsSync(project.deflectionFile), false);
  for (const maxMm of [0, -1, '1', null]) assert.throws(() => readDeflections(Buffer.from(JSON.stringify({ format: DEFLECTION_FORMAT, parts: [{ ...request, into: [{ pattern: 'receiver', maxMm }] }] }))), /part_deflection/);
});

test('a legacy declaration retains its fact, projection and unbounded meaning', async () => {
  const names = ['clip', 'receiver', 'other', 'fourth'];
  const project = { dataset: 'legacy-partners', deflectionFile: path.join(root, 'legacy-partners.json'), occ: new Map(names.map(name => [name, { name }])) } as unknown as Project;
  const request = { expectedRev: 0, component: 'clip', deflects: 'flexure', into: ['receiver'], reason: 'A legacy snap.' };
  declareDeflection(project, request);
  const declarations = readDeclarations(declarationsFile(project.dataset), project.deflectionFile).declarations;
  assert.deepEqual(declarations, [{ component: 'clip', deflects: 'flexure', into: ['receiver'], reason: request.reason }]);
  const fact = deflectionFact(['clip'], readDeflections(fs.readFileSync(project.deflectionFile)))!;
  assert.deepEqual(fact, { kind: 'flexure', into: ['receiver'] });
  assert.equal(deflectionMaxMm(fact, 'receiver'), undefined);
  assert.equal((await testing.sweepWith(fixture(10, deflectionMaxMm(fact, 'receiver')), probe(10))).status, 'clear');
});

test('the API facts read and project content keys retain partner bounds after a write and reload', async () => {
  const prior = process.env['JOINS_DEFLECTION_FILE'];
  process.env['JOINS_DEFLECTION_FILE'] = path.join(root, 'api-partners.json');
  try {
    const { fixtureHandle: handle } = await import('./joins_fixture.ts');
    const before = await loadProject('enclosure');
    const into = [{ pattern: '250mm_flap_rail_a_x2', maxMm: 1.6 }, { pattern: '250mm_cross_rail_x8', maxMm: 1.94 }, 'FL_250_back_sheet'];
    const written = await handle({ op: 'declare-deflection', dataset: 'enclosure', expectedRev: 0, component: 'latch_pin_x60', deflects: 'flexure', into, maxMm: 0.945, reason: 'The clip flexes by the measured depth into each receiver.' });
    assert.equal(written.ok, true, JSON.stringify(written));
    const facts = await handle({ op: 'facts', dataset: 'enclosure' });
    assert.equal(facts.ok, true, JSON.stringify(facts));
    assert.deepEqual((facts['deflections'] as { into: unknown }[])[0]!.into, into);
    const reloaded = await loadProject('enclosure');
    assert.notEqual(reloaded.contentHash, before.contentHash);
    assert.notEqual(reloaded.factsHash, before.factsHash);
    const changed = await handle({ op: 'declare-deflection', dataset: 'enclosure', expectedRev: 1, component: 'latch_pin_x60', deflects: 'flexure', into: [{ pattern: '250mm_flap_rail_a_x2', maxMm: 1.7 }, ...into.slice(1)], maxMm: 0.945, reason: 'The clip flexes by the measured depth into each receiver.' });
    assert.equal(changed.ok, true, JSON.stringify(changed));
    const next = await loadProject('enclosure');
    assert.notEqual(next.contentHash, reloaded.contentHash);
    assert.notEqual(next.factsHash, reloaded.factsHash);
  } finally {
    if (prior === undefined) delete process.env['JOINS_DEFLECTION_FILE'];
    else process.env['JOINS_DEFLECTION_FILE'] = prior;
  }
});

test('the MCP schema advertises both partner strings and bounded partner objects', () => {
  const run = spawnSync(process.execPath, ['scripts/joins_mcp.ts'], { cwd: path.resolve(import.meta.dirname, '../..'), input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n', encoding: 'utf8', timeout: 30000 });
  assert.equal(run.status, 0, run.stderr);
  type DeflectionTool = { name: string; inputSchema: { properties?: { into?: { items?: { oneOf?: [{ type?: string }, { required?: string[]; properties?: { maxMm?: { exclusiveMinimum?: number } } }] } } } } };
  const reply = JSON.parse(run.stdout.trim()) as { result: { tools: DeflectionTool[] } };
  const editTool = reply.result.tools.find(t => t.name === 'joins_edit');
  const [plain, bounded] = editTool?.inputSchema.properties?.into?.items?.oneOf ?? [];
  assert.equal(plain?.type, 'string');
  assert.deepEqual(bounded?.required, ['pattern', 'maxMm']);
  assert.equal(bounded?.properties?.maxMm?.exclusiveMinimum, 0);
});
