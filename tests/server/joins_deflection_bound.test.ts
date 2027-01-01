import { at, got, must } from '../../server/checked.ts';
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { testing } from '../../server/joins/geometry.ts';
import { declareDeflection, declarationsFile, listDeflections } from '../../server/joins/declarations.ts';
import { readDeclarations, expandDeclarations } from '../../server/joins/declarations.ts';
import { deflectionFact, deflectionMaxMm } from '../../server/part_facts.ts';
import type { Authored } from '../../server/joins/declarations.ts';
import { loadProject } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import type { Project } from '../../server/joins/project.ts';
import type { Probe, SweepSpec } from '../../server/joins/sweep.ts';
import { boxDistance, shiftBox, type Box, type Vec3 } from '../../server/joins/vec.ts';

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
  depth: async (poses: Map<string, { offset: number[] }>) => new Map([['clip|receiver', Math.max(0, depth + at(got(poses, 'clip').offset, 0))]])
});

test('maxMm 1.5 permits a 1 mm snap and refuses a 10 mm pass-through', async () => {
  const small = await testing.sweepWith(fixture(1, 1.5), probe(1));
  assert.equal(small.status, 'clear', JSON.stringify(small));
  assert.deepEqual(small.deflection, [['clip', 'receiver']]);
  const deep = await testing.sweepWith(fixture(10, 1.5), probe(10));
  assert.equal(deep.status, 'collision', JSON.stringify(deep));
  assert.match(must(at(deep.findings, 0).reason, 'reason'), /exceeding declared deflection.*10 mm.*1.5 mm/);
  assert.deepEqual(deep.deflection, []);
  const legacy = await testing.sweepWith(fixture(10), probe(10));
  assert.equal(legacy.status, 'clear');
});

test('bounded deflection is checked beyond the seat, not waived for the pair', async () => {
  const spec = fixture(1, 1.5);
  const p = probe(1);
  p.depth = async poses => new Map([['clip|receiver', Math.abs(at(got(poses, 'clip').offset, 0) + 5) < 1 ? 10 : 1]]);
  const deep = await testing.sweepWith(spec, p);
  assert.equal(deep.status, 'collision');
  assert.ok(at(deep.findings, 0).at > 3);
});

// Two bars crossing like a plus sign: every corner of each stays outside the other, so the corner depth is 0.
function crossing(deep: number): { spec: SweepSpec; probe: Probe } {
  const bar: Box = { min: [-50, -5, 0], max: [50, 5, 10] }, post: Box = { min: [-5, -50, 10 - deep], max: [5, 50, 40] };
  const spec: SweepSpec = { movers: ['bar'], present: ['post'], displaced: new Map(), hinge: null,
    phases: [{ kind: 'line', from: { offset: [0, 0, -20], angle: 0 }, to: { offset: [0, 0, 0], angle: 0 }, permits: { seat: true, deflection: true, thread: false }, label: 'approach', weight: 1 }],
    box: id => id === 'bar' ? bar : post, turnsInto: new Set(), deflects: () => true, deflectionMaxMm: () => 1.5 };
  const extents = (poses: Map<string, { offset: Vec3 }>): number[] => { const a = shiftBox(bar, got(poses, 'bar').offset); return [0, 1, 2].map(i => Math.max(0, Math.min(at(a.max, i), at(post.max, i)) - Math.max(at(a.min, i), at(post.min, i)))); };
  return { spec, probe: {
    measure: async poses => new Map([['bar|post', boxDistance(shiftBox(bar, got(poses, 'bar').offset), post)]]),
    depth: async () => new Map([['bar|post', 0]]),
    common: async (poses, _pairs, within = 0) => { const [x = 0, y = 0, z = 0] = extents(poses), volume = x * y * z; return new Map([['bar|post', { volume, small: 1e4, area: volume ? 2 * (x * y + y * z + z * x) : 0, fits: z <= within }]]); },
  } };
}

test('two bars that cross deeper than the limit are never cleared, though no corner of either is inside the other', async () => {
  for (const deep of [1.51, 2, 6]) {
    const { spec, probe: crossed } = crossing(deep), answer = await testing.sweepWith(spec, crossed);
    assert.equal(answer.status, 'unchecked', `${deep} mm: ${JSON.stringify(answer)}`);
    assert.deepEqual([answer.findings, answer.deflection], [[], []], 'the common volume alone is no collision');
    assert.match(must(answer.reason, 'reason'), /bar and post share .* mm3 of material .* not resolved, so not cleared/);
  }
  const { spec, probe: crossed } = crossing(1), shallow = await testing.sweepWith(spec, crossed);
  assert.deepEqual([shallow.status, shallow.deflection], ['clear', [['bar', 'post']]], 'crossing by less than the limit stays allowed');
  // The boxes of a pin and its hole overlap whole: only the depth of the shared material tells an allowed press from a deep one.
  for (const [shown, status] of [[{ area: 150, fits: true }, 'clear'], [{ area: 150, fits: false }, 'unchecked'], [{ area: 150 }, 'unchecked'], [{ area: 15, fits: true }, 'unchecked']] as const) {
    const pin = crossing(6), answer = await testing.sweepWith(pin.spec, { ...pin.probe, common: async () => new Map([['bar|post', { volume: 27, small: 1e4, ...shown }]]) });
    assert.equal(answer.status, status, JSON.stringify([shown, answer]));
  }
});

const python = process.env['STUDIO_NATIVE_OCCT_PYTHON'] ?? process.env['JOINS_OCCT_PYTHON'];
test('the worker shows shared material to be within a depth only where all of it is, also between mesh corners', { skip: python ? false : 'needs the OCCT Python (STUDIO_NATIVE_OCCT_PYTHON or JOINS_OCCT_PYTHON), not configured here' }, () => {
  const r = spawnSync(python ?? 'python3', ['-I', '-B', path.join(import.meta.dirname, 'joins_shared_depth_check.py')], { encoding: 'utf8', timeout: 120000, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  const { unproven, ...seen } = JSON.parse(r.stdout) as Record<string, { corners: number; under: boolean; over: boolean; volume: number; unasked: boolean }>;
  for (const [name, volume] of [['crossing6', 600], ['crossing1', 100], ['posed', 100], ['press', 27.14], ['round', 73.95], ['ridge', 48]] as const) {
    const of = got(new Map(Object.entries(seen)), name);
    assert.deepEqual([of.corners, of.under, of.over, of.unasked], [0, false, true, false], `${name}: refused just under its depth, allowed just over it`);
    assert.ok(Math.abs(of.volume - volume) < 0.01, `${name}: ${JSON.stringify(of)}`);
  }
  const rounded = JSON.parse(JSON.stringify(unproven), (_, value: unknown) => typeof value === 'number' ? Math.round(value) : value) as unknown;
  assert.deepEqual(rounded, { whole: [100, true], touching: [0, true], bare: [100, false], empty: [100, false], shell: [100, false], stopped: [-1, false] }, 'a proof that could not be made shows nothing, and the volume still answers');
});

test('a common volume that cannot be made, or that contradicts the depth, leaves bounded deflection unchecked', async () => {
  for (const common of [{ volume: -1, small: -1 }, { volume: 1e4, small: 1e4, area: 1e9 }]) {
    const { spec, probe: crossed } = crossing(6);
    const answer = await testing.sweepWith(spec, { ...crossed, common: async () => new Map([['bar|post', common]]) });
    assert.equal(answer.status, 'unchecked', JSON.stringify(answer));
  }
  const { spec, probe: silent } = crossing(6);
  delete silent.common;
  assert.equal((await testing.sweepWith(spec, silent)).status, 'unchecked', 'no common volume to ask for');
});

test('write validates maxMm and keeps the bound through a reload', () => {
  const project = { dataset: 'fixture', occ: new Map(['clip', 'receiver', 'other', 'fourth'].map(name => [name, { name }])) } as unknown as Project;
  const request = { expectedRev: 0, component: 'clip', deflects: 'flexure', into: ['receiver'], reason: 'The snap bends into its receiver.' };
  for (const maxMm of [0, -1, NaN, Infinity, '1.5', null]) assert.throws(() => declareDeflection(project, { ...request, maxMm }), /maxMm/);
  declareDeflection(project, { ...request, maxMm: 1.5 });
  const authored = readDeclarations(declarationsFile('fixture'));
  assert.equal(at(authored.declarations, 0).maxMm, 1.5);
  assert.equal(got(expandDeclarations(authored.declarations, ['clip', 'receiver']).facts, 'clip').maxMm, 1.5);
});

test('the sweep uses the bound in either direction and its cache key changes with maxMm', async () => {
  const project = await loadProject('enclosure');
  const graph = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures/joins_clip_route.json'), 'utf8'));
  const model = buildModel(project, graph);
  const sm = must(model.samples.find(s => s.sample === project.checkSamples.get(s.sample.family) && s.sample.params['family'] === 'FL'), 'sm');
  const op = at(got(sm.operations, 'p2_flap_rail_a_first_latches'), 0);
  const clip = at(op.movers, 0), receiver = must([...sm.sample.occIds].find(id => got(project.occ, id).name === '250mm_flap_rail_a_x2'), 'receiver');
  const catalog = { key: 'fixture', solids: new Map([...sm.sample.occIds].map(id => [id, [{ hash: id, box: must(sm.sample.seat(id), 'the answer of seat').box, world: must(sm.sample.seat(id), 'the answer of seat').world }]])), missing: new Map() };
  const clipPart = got(project.occ, clip), receiverPart = got(project.occ, receiver);
  clipPart.deflection = { kind: 'flexure', into: [receiverPart.name], maxMm: 1.5 };
  const first = must(testing.keyOf(project, sm, catalog, op, op.movers), 'first');
  assert.equal(must(testing.specOf(project, catalog as never, op).deflectionMaxMm, 'deflectionMaxMm')(clip, receiver), 1.5);
  clipPart.deflection.maxMm = 15;
  const deeper = must(testing.keyOf(project, sm, catalog, op, op.movers), 'deeper');
  assert.notEqual(first.key, deeper.key);
  assert.notEqual(first.bare, deeper.bare);
  receiverPart.deflection = { kind: 'flexure', into: [clipPart.name], maxMm: 1 };
  assert.equal(must(testing.specOf(project, catalog as never, op).deflectionMaxMm, 'deflectionMaxMm')(clip, receiver), 1);
  clipPart.deflection.into = [{ pattern: receiverPart.name, maxMm: 0.75 }];
  const perPartner = must(testing.keyOf(project, sm, catalog, op, op.movers), 'perPartner');
  const spec = testing.specOf(project, catalog, op);
  assert.equal(must(spec.deflectionMaxMm, 'deflectionMaxMm')(clip, receiver), 0.75);
  assert.equal(must(spec.deflectionMaxMm, 'deflectionMaxMm')(receiver, clip), 0.75);
  assert.notEqual(perPartner.key, deeper.key);
  assert.notEqual(perPartner.bare, deeper.bare);
  clipPart.deflection.into = [{ pattern: receiverPart.name, maxMm: 0.9 }];
  const changedPartner = must(testing.keyOf(project, sm, catalog, op, op.movers), 'changedPartner');
  assert.notEqual(changedPartner.key, perPartner.key);
  assert.notEqual(changedPartner.bare, perPartner.bare);
});

test('one declaration retains two partner bounds and a plain partner default through a reload', () => {
  const names = ['clip', 'hinge_a', 'hinge_b', 'straight', 'sheet'];
  const project = { dataset: 'partner-bounds', occ: new Map(names.map(name => [name, { name }])) } as unknown as Project;
  const request = { expectedRev: 0, component: 'clip', deflects: 'flexure', into: [{ pattern: 'hinge_*', maxMm: 0.945 }, { pattern: 'straight', maxMm: 1.94 }, 'sheet'], maxMm: 1.1, reason: 'The clip flexes by different depths into each receiver.' };
  const answer = declareDeflection(project, request);
  assert.deepEqual(answer.declaration.into, request.into);
  assert.deepEqual(answer.declaration.intoComponents, ['hinge_a', 'hinge_b', 'sheet', 'straight']);
  assert.deepEqual(listDeflections(project), [answer.declaration]);
  const authored = readDeclarations(declarationsFile(project.dataset));
  assert.deepEqual(at(authored.declarations, 0).into, request.into);
  const expanded = expandDeclarations(authored.declarations, names).facts;
  assert.deepEqual(got(expanded, 'clip').into, [{ pattern: 'hinge_a', maxMm: 0.945 }, { pattern: 'hinge_b', maxMm: 0.945 }, 'sheet', { pattern: 'straight', maxMm: 1.94 }]);
  const fact = must(deflectionFact(['clip'], expanded), 'fact');
  assert.equal(deflectionMaxMm(fact, 'hinge_a'), 0.945);
  assert.equal(deflectionMaxMm(fact, 'straight'), 1.94, 'an entry may also raise the declaration default');
  assert.equal(deflectionMaxMm(fact, 'sheet'), 1.1);
});

test('the checker allows one partner and refuses the other at the same overlap depth', async () => {
  const names = ['clip', 'hinge', 'straight'];
  const declaration: Authored = { component: 'clip', deflects: 'flexure', into: [{ pattern: 'hinge', maxMm: 0.945 }, { pattern: 'straight', maxMm: 1.94 }], reason: 'Different receiver depths.' };
  const fact = must(deflectionFact(['clip'], expandDeclarations([declaration], names).facts), 'fact');
  const project = { occ: new Map(names.map(name => [name, { name, deflection: name === 'clip' ? fact : null }])) } as unknown as Project;
  // The operation adapter supplies the real declaration rules to the synthetic depth probe.
  const op = { movers: ['clip'], present: ['hinge', 'straight'], displaced: new Map(), phases: fixture(1.5).phases, screw: false, frame: [0, 0, 0], end: { offset: [0, 0, 0], angle: 0 } };
  const rules = testing.specOf(project, { solids: new Map() } as never, op as never);
  const spec = { ...fixture(1.5), present: ['hinge', 'straight'], deflects: rules.deflects, deflectionMaxMm: must(rules.deflectionMaxMm, 'deflectionMaxMm') };
  const pairProbe = {
    measure: async () => new Map(['hinge', 'straight'].map(p => [`clip|${p}`, 0])),
    depth: async (poses: Map<string, { offset: number[] }>) => new Map(['hinge', 'straight'].map(p => [`clip|${p}`, Math.max(0, 1.5 + at(got(poses, 'clip').offset, 0))])),
  };
  const allowed = await testing.sweepWith({ ...spec, present: ['straight'] }, pairProbe);
  assert.equal(allowed.status, 'clear', JSON.stringify(allowed));
  assert.deepEqual(allowed.deflection, [['clip', 'straight']]);
  const result = await testing.sweepWith({ ...spec, present: ['hinge'] }, pairProbe);
  assert.equal(result.status, 'collision', JSON.stringify(result));
  assert.deepEqual(result.deflection, []);
  assert.deepEqual(result.findings.map(f => f.partner), ['hinge']);
  assert.match(must(at(result.findings, 0).reason, 'reason'), /1.5 mm overlap exceeds maxMm 0.945 mm/);
  assert.equal(must(rules.deflectionMaxMm, 'deflectionMaxMm')('hinge', 'clip'), 0.945);
  assert.equal(must(rules.deflectionMaxMm, 'deflectionMaxMm')('straight', 'clip'), 1.94);
});

test('a plain partner inherits the declaration bound and overlapping entries keep explicit bounds', async () => {
  const declaration: Authored = { component: 'clip', deflects: 'flexure', into: ['receiver*', { pattern: 'receiver_a', maxMm: 1.5 }, { pattern: 'receiver_a', maxMm: 2 }], maxMm: 0.9, reason: 'One receiver needs more flexure.' };
  const fact = must(deflectionFact(['clip'], expandDeclarations([declaration], ['clip', 'receiver_a', 'receiver_b']).facts), 'fact');
  assert.equal(deflectionMaxMm(fact, 'receiver_a'), 1.5);
  assert.equal(deflectionMaxMm(fact, 'receiver_b'), 0.9);
  const result = await testing.sweepWith(fixture(1, deflectionMaxMm(fact, 'receiver_b')), probe(1));
  assert.equal(result.status, 'collision');
  assert.match(must(at(result.findings, 0).reason, 'reason'), /maxMm 0.9 mm/);
  delete declaration.maxMm;
  const noDefault = must(deflectionFact(['clip'], expandDeclarations([declaration], ['clip', 'receiver_a', 'receiver_b']).facts), 'noDefault');
  assert.equal(deflectionMaxMm(noDefault, 'receiver_a'), 1.5);
  assert.equal(deflectionMaxMm(noDefault, 'receiver_b'), undefined);
});

test('invalid partner objects and unknown partner patterns refuse before any write', () => {
  const project = { dataset: 'bad-partners', occ: new Map(['clip', 'receiver', 'other', 'fourth'].map(name => [name, { name }])) } as unknown as Project;
  const request = { expectedRev: 0, component: 'clip', deflects: 'flexure', reason: 'The snap flexes.' };
  for (const entry of [null, 4, [], {}, { pattern: '', maxMm: 1 }, { pattern: '   ', maxMm: 1 }, { pattern: 1, maxMm: 1 }, ...[undefined, 0, -1, NaN, Infinity, '1', null].map(maxMm => ({ pattern: 'receiver', maxMm }))]) {
    assert.throws(() => declareDeflection(project, { ...request, into: [entry] }), /into\[0\]/);
  }
  assert.throws(() => declareDeflection(project, { ...request, into: [{ pattern: 'missing*', maxMm: 1 }] }), /names no part/);
  assert.equal(fs.existsSync(declarationsFile(project.dataset)), false);
});

test('a declaration without a bound stays unbounded', async () => {
  const names = ['clip', 'receiver', 'other', 'fourth'];
  const project = { dataset: 'legacy-partners', occ: new Map(names.map(name => [name, { name }])) } as unknown as Project;
  const request = { expectedRev: 0, component: 'clip', deflects: 'flexure', into: ['receiver'], reason: 'A legacy snap.' };
  declareDeflection(project, request);
  const declarations = readDeclarations(declarationsFile(project.dataset)).declarations;
  assert.deepEqual(declarations, [{ component: 'clip', deflects: 'flexure', into: ['receiver'], reason: request.reason }]);
  const fact = must(deflectionFact(['clip'], expandDeclarations(declarations, names).facts), 'fact');
  assert.deepEqual(fact, { kind: 'flexure', into: ['receiver'] });
  assert.equal(deflectionMaxMm(fact, 'receiver'), undefined);
  assert.equal((await testing.sweepWith(fixture(10, deflectionMaxMm(fact, 'receiver')), probe(10))).status, 'clear');
});

test('the API facts read and project content keys retain partner bounds after a write and reload', async () => {
  const { fixtureHandle: handle } = await import('./joins_fixture.ts');
  const before = await loadProject('enclosure');
  const into = [{ pattern: '250mm_flap_rail_a_x2', maxMm: 1.6 }, { pattern: '250mm_cross_rail_x8', maxMm: 1.94 }, 'FL_250_back_sheet'];
  const written = await handle({ op: 'declare-deflection', dataset: 'enclosure', expectedRev: 0, component: 'latch_pin_x60', deflects: 'flexure', into, maxMm: 0.945, reason: 'The clip flexes by the measured depth into each receiver.' });
  assert.equal(written.ok, true, JSON.stringify(written));
  const facts = await handle({ op: 'facts', dataset: 'enclosure' });
  assert.equal(facts.ok, true, JSON.stringify(facts));
  assert.deepEqual(at((facts['deflections'] as { into: unknown }[]), 0).into, into);
  const reloaded = await loadProject('enclosure');
  assert.notEqual(reloaded.contentHash, before.contentHash);
  assert.notEqual(reloaded.factsHash, before.factsHash);
  const changed = await handle({ op: 'declare-deflection', dataset: 'enclosure', expectedRev: 1, component: 'latch_pin_x60', deflects: 'flexure', into: [{ pattern: '250mm_flap_rail_a_x2', maxMm: 1.7 }, ...into.slice(1)], maxMm: 0.945, reason: 'The clip flexes by the measured depth into each receiver.' });
  assert.equal(changed.ok, true, JSON.stringify(changed));
  const next = await loadProject('enclosure');
  assert.notEqual(next.contentHash, reloaded.contentHash);
  assert.notEqual(next.factsHash, reloaded.factsHash);
});
