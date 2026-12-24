// A unit supplied assembled (a given) and built on with a declared rest is a bench unit as any other: its scene is that
// unit on the bench, whatever else its chapter holds. Two motors supplied as givens get their pulleys in one chapter,
// at their seats in mid-air (above the floor of the configuration): the second motor's lesson shows only its own unit,
// the first waits aside, and its support rests on its bench plane, not on the floor. A part that rests on nothing in a
// bench scene is still named. The same chain without a rest is worked in place, as before.
//
// Run from the repository root (after the browser build): node tests/server/joins_given_bench.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import type { Catalog } from '../../server/joins/engine.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { checkInvariants } from '../../server/joins/invariants.ts';
import { testing } from '../../server/joins/geometry.ts';
import { writeAnswer } from '../../server/joins/geometry.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import type { Box } from '../../server/joins/vec.ts';
import { boxCenter } from '../../server/joins/vec.ts';
import { must } from '../../server/checked.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-given-bench-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
for (const key of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[key];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
type Json = Record<string, unknown>;

/** Two motors where they sit in the product, 100 mm above the frame rail that sets the floor, each with its pulley above it. */
const BOXES: Record<string, Box> = {
  rail: { min: [-50, -50, 0], max: [300, 90, 10] },
  motorA: { min: [0, 0, 100], max: [40, 40, 140] },
  pulleyA: { min: [15, 15, 140], max: [25, 25, 150] },
  motorB: { min: [200, 0, 100], max: [240, 40, 140] },
  pulleyB: { min: [215, 15, 140], max: [225, 25, 150] },
  // A washer put on at its seat 10 mm clear of everything: it rests on nothing.
  washerB: { min: [210, 10, 160], max: [230, 30, 162] },
};
const touching: [string, string][] = [['pulleyA', 'motorA'], ['pulleyB', 'motorB']];

function fixture(joins: Json[]) {
  const occ = new Map<string, Occurrence>(Object.entries(BOXES).map(([id, box]) => [id, {
    key: `occ|${id}`, occId: id, geomId: id, name: id, path: [id], scope: [], world: IDENTITY,
    box, local: box, center: boxCenter(box), fastener: null, deflection: null,
  }]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one',
    occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: id => occ.get(id) };
  const project = { dataset: 'given-bench', projectId: 'given-bench', root, occ, samples: [sample],
    checkSamples: new Map([['one', sample]]), references: new Map(), space: { axes: [], dimensions: [] },
    connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one',
    deflectionFile: '', background: new Set(),
  } as unknown as Project;
  const graph = emptyGraph(project.dataset), problems: Problem[] = [];
  graph.joins = joins.map(j => must(normalizeJoin(j, problems), 'join'));
  assert.deepEqual(problems, []);
  const model = buildModel(project, graph, [sample]);
  const sm = must(model.samples[0], 'sample');
  const catalog: Catalog = { key: 'given-bench', solids: new Map([...occ].map(([id, p]) => [id, [{ hash: id, world: p.world, box: p.box }]])), missing: new Map() };
  // Every sweep answered clear, each pulley resting on its motor.
  for (const operations of sm.operations.values()) for (const op of operations) for (const piece of testing.piecesOf(op)) {
    const key = testing.keyOf(project, sm, catalog, op, piece.movers);
    if (!key) continue;
    const contact = key.movers.flatMap((m, i) => key.partners.flatMap((p, j) => touching.some(([a, b]) => (a === m && b === p) || (a === p && b === m)) ? [{ m: i, p: j }] : []));
    writeAnswer(project.dataset, key.key, { status: 'clear', probes: 0, findings: [], seat: [], deflection: [], thread: [], contact, excusedNames: [] });
  }
  return { project, model, sm };
}

const REST = { face: 'BOTTOM', reason: 'The motor stands on its back with the shaft up' };
const pulley = (id: string) => ({ part: { occ: [id] }, how: { kind: 'place', dir: '+z', distance: 20 } });
/** Both motors supplied as givens, built on in one chapter, the second with a washer that rests on nothing. */
const motors = (rests: Json | undefined): Json[] => [
  { id: 'gA', verb: 'given', chapter: 'Motor mounts', parts: [{ occ: ['motorA'] }] },
  { id: 'pA', chapter: 'Motor mounts', base: { result: 'gA' }, ...(rests ? { rests } : {}), inputs: [pulley('pulleyA')] },
  { id: 'gB', verb: 'given', chapter: 'Motor mounts', parts: [{ occ: ['motorB'] }] },
  { id: 'pB', chapter: 'Motor mounts', base: { result: 'gB' }, ...(rests ? { rests } : {}), inputs: [pulley('pulleyB'), pulley('washerB')] },
];

test('a given built on with a rest face is a bench unit: its lesson shows only its unit, the one before waits aside', () => {
  const { model, sm } = fixture(motors(REST));
  assert.equal(sm.frames.get('gA#0')?.kind, 'bench');
  assert.equal(sm.frames.get('gB#0')?.kind, 'bench');
  // Its physical scene: only its own unit is present, never the motor built before it in the chapter.
  assert.deepEqual([...must(sm.present.get('pB|gB#0'), 'present')].sort(), ['motorB']);
  const second = must(sm.states.get('js_pB'), 'second lesson');
  assert.equal(second.bench, true);
  assert.deepEqual([...second.start].sort(), ['motorB']);
  assert.ok(!second.finish.has('motorA') && !second.finish.has('pulleyA'), [...second.finish].join(','));
  // The rail only sets the floor: no join names it (invariant 3).
  assert.deepEqual(checkInvariants(model).violations.filter(v => v.invariant !== 3), []);
});

test('a given built on without a rest is worked in place, as before', () => {
  const { sm } = fixture(motors(undefined));
  assert.equal(sm.frames.get('gA#0')?.kind, 'seat');
  assert.equal(sm.frames.get('gB#0')?.kind, 'seat');
  // In place the first motor's unit stays installed into the second's scene.
  assert.ok(must(sm.present.get('pB|gB#0'), 'present').has('pulleyA'));
  assert.equal(must(sm.states.get('js_pB'), 'second lesson').bench, false);
});

test('a stationary look at a given that declares a rest keeps it where it sits, until a join builds onto it', () => {
  // An inspect brings nothing in: the supplied motor is looked at in place, as the shipped frame checks are.
  const look = { id: 'check', verb: 'inspect', chapter: 'Motor mounts', base: { result: 'gA' }, parts: [{ occ: ['motorA'] }], rests: REST };
  const only = fixture([{ id: 'gA', verb: 'given', chapter: 'Motor mounts', parts: [{ occ: ['motorA'] }] }, look]);
  assert.equal(only.sm.frames.get('gA#0')?.kind, 'seat');
  const built = fixture([{ id: 'gA', verb: 'given', chapter: 'Motor mounts', parts: [{ occ: ['motorA'] }] }, look,
    { id: 'pA', chapter: 'Motor mounts', base: { result: 'check' }, rests: REST, inputs: [pulley('pulleyA')] }]);
  assert.equal(built.sm.frames.get('gA#0')?.kind, 'bench');
});
