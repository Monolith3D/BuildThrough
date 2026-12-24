// supplied on a selector: an assembly supplied whole (a linear rail with its carriage, a fan, a driver board, a cable
// chain) comes off the machine and goes in as one rigid piece, and the guide never takes it apart. A base part or a join
// input's part names its other bodies with `supplied`, kept where they are connected to that part through touching
// named bodies, across CAD subassemblies too. `with` keeps only parts seated in a bore or pocket of the part, so it
// cannot keep a carriage on its rail. The forward given that listed the bodies is refused, and the refusal names this
// form where its parts are one piece. Shapes first, then the shipped Gantry CAD, then a synthetic chain.
//
// Run from the repository root (after the browser build): node --test tests/server/joins_supplied.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Problem } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import type { Box } from '../../server/joins/vec.ts';
const { IDENTITY } = await import('../../server/joins/working.ts');
const { boxCenter } = await import('../../server/joins/vec.ts');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-supplied-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
const { emptyGraph, normalizeJoin } = await import('../../server/joins/model.ts');
const { buildModel, suppliedFormOf } = await import('../../server/joins/resolve.ts');
const { must } = await import('../../server/checked.ts');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
type Json = Record<string, unknown>;

test('supplied names the other bodies of a supplied assembly on a base part or an input part, and nowhere else', () => {
  const ok: Problem[] = [];
  const base = normalizeJoin({ id: 'bench', base: { part: { name: 'Rail', supplied: [{ name: 'Carriage', in: 'Axis' }] } }, inputs: [{ part: 'Stop', how: { kind: 'place', dir: '-z', distance: 20 } }] }, ok);
  const input = normalizeJoin({ id: 'off', base: { result: 'rest' }, inputs: [{ part: { name: 'Housing', in: 'Blower', supplied: [{ name: '*', in: 'Blower' }] }, how: { kind: 'place', dir: '+z', distance: 20 } }] }, ok);
  const both = normalizeJoin({ id: 'plate', base: { result: 'rest' }, inputs: [{ part: { name: 'Plate', with: ['Bearing'], supplied: ['Bracket'] }, how: { kind: 'slide', dir: '+x', distance: 20 } }] }, ok);
  assert.deepEqual(ok, []);
  assert.deepEqual(base?.base, { part: { name: 'Rail', supplied: [{ name: 'Carriage', in: ['Axis'] }] } });
  assert.deepEqual(input?.inputs?.[0]?.part, { name: 'Housing', in: ['Blower'], supplied: [{ name: '*', in: ['Blower'] }] });
  assert.deepEqual(both?.inputs?.[0]?.part, { name: 'Plate', with: [{ name: 'Bearing' }], supplied: [{ name: 'Bracket' }] });
  const rail = { name: 'Rail', supplied: ['Carriage'] };
  for (const bad of [
    // A given or a reference names parts in place, not a piece that is worked or arrives.
    { id: 'given', verb: 'given', parts: [rail] },
    { id: 'reference', verb: 'reference', parts: [rail] },
    // A stack's pieces arrive one at a time, and a result is a unit already.
    { id: 'stack', base: { result: 'rest' }, inputs: [{ stack: [rail], carrier: 'Shaft', how: { kind: 'stack', dir: '-z', distance: 20 } }] },
    { id: 'result', base: { result: 'rest' }, inputs: [{ result: 'bench', supplied: ['Carriage'], how: { kind: 'place', dir: '+z', distance: 100 } }] },
    // A supplied assembly arrives whole: not screwed, held or aligned.
    { id: 'screw', base: { result: 'rest' }, inputs: [{ part: rail, how: { kind: 'screw', distance: 20 } }] },
    { id: 'held', base: { result: 'rest' }, inputs: [{ part: rail, held: true, how: { kind: 'place', dir: '+z', distance: 20 } }] },
    { id: 'align', base: { result: 'rest' }, inputs: [{ part: rail, how: { kind: 'place', dir: '+z', distance: 20, align: { axis: '+z', pivot: { part: 'Rail', at: [0.5, 0.5, 0] }, angle: 90 } } }] },
    // A tool's stand-ins are render-only.
    { id: 'tool', verb: 'tool', base: { result: 'rest' }, inputs: [{ part: rail, how: { kind: 'place', dir: '+z', distance: 20 } }] },
    // An entry is a CAD name, never another filter, and the list is not empty.
    { id: 'seated', base: { result: 'rest' }, inputs: [{ part: { name: 'Rail', supplied: [{ name: 'Carriage', seatedIn: 'Rail' }] }, how: { kind: 'place', dir: '+z', distance: 20 } }] },
    { id: 'occ', base: { result: 'rest' }, inputs: [{ part: { name: 'Rail', supplied: [{ occ: ['occ_1'] }] }, how: { kind: 'place', dir: '+z', distance: 20 } }] },
    { id: 'count', base: { result: 'rest' }, inputs: [{ part: { name: 'Rail', supplied: [{ name: 'Carriage', count: 1 }] }, how: { kind: 'place', dir: '+z', distance: 20 } }] },
    { id: 'nested', base: { result: 'rest' }, inputs: [{ part: { name: 'Rail', supplied: [{ name: 'Carriage', supplied: ['Block'] }] }, how: { kind: 'place', dir: '+z', distance: 20 } }] },
    { id: 'empty', base: { result: 'rest' }, inputs: [{ part: { name: 'Rail', supplied: [] }, how: { kind: 'place', dir: '+z', distance: 20 } }] },
  ]) {
    const refused: Problem[] = [];
    normalizeJoin(bad, refused);
    assert.ok(refused.some(p => p.code === 'BAD_SHAPE' && /supplied/.test(p.message)), `${bad.id}: ${JSON.stringify(refused)}`);
  }
});

/** A synthetic cable chain: thirteen like links end to end under one subassembly, with a fixed and a moving end, beside a frame. */
function chainProject(): Project {
  const bodies: [string, string, number][] = [['fixed', 'Chain fixed end', -12], ...Array.from({ length: 13 }, (_, i): [string, string, number] => [`link_${i + 1}`, 'Chain link', i * 10]), ['moving', 'Chain moving end', 130], ['frame', 'Frame', 400]];
  const occ = new Map<string, Occurrence>(bodies.map(([id, name, x], i) => {
    const bounds: Box = { min: [x, 0, 0], max: [x + (id === 'fixed' ? 12 : 10), 8, 6] };
    return [id, { key: `occ|${id}`, occId: id, geomId: name, name, path: id === 'frame' ? ['Frame:1'] : ['Chain_assembly:1', `${name}:${i + 1}`], scope: id === 'frame' ? [] : ['Chain_assembly'], world: IDENTITY, box: bounds, local: bounds, center: boxCenter(bounds), fastener: null, deflection: null }];
  }));
  const sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'chain', stored: true, seat: (id: string) => occ.get(id) } as unknown as Sample;
  return { dataset: 'chain', projectId: 'chain', root, occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(), space: { axes: [], dimensions: [] },
    connections: [], connectionsOf: new Map([...occ.keys()].map(id => [id, []])), evaluator: null, factsHash: 'chain', contentHash: 'chain', deflectionFile: '', background: new Set() } as unknown as Project;
}

test('a given of one chain\'s like links only gets no supplied advice, its whole chain one piece with one part', () => {
  const project = chainProject();
  const normalized = (joins: Json[]) => {
    const problems: Problem[] = [];
    const out = joins.flatMap(j => { const n = normalizeJoin(j, problems); return n ? [n] : []; });
    assert.deepEqual(problems, []);
    return { ...emptyGraph('chain'), joins: out };
  };
  // The thirteen links touch end to end, so they are one connected piece. But every one has the same name, so any form
  // whose selector names one takes all thirteen, each its own piece: none is offered.
  const links = normalized([{ id: 'links', verb: 'given', parts: [{ name: 'Chain link', in: 'Chain_assembly' }] }]);
  assert.deepEqual(suppliedFormOf(project, links, must(links.joins[0], 'the given')), []);
  // With its two ends, the chain is offered as one end, the one part the selector takes, with the others.
  const chain = normalized([{ id: 'chain', verb: 'given', parts: [{ name: 'Chain*', in: 'Chain_assembly' }] }]);
  const forms = suppliedFormOf(project, chain, must(chain.joins[0], 'the given'));
  assert.equal(forms.length, 1, JSON.stringify(forms));
  const form = JSON.parse(forms[0] ?? 'null') as { part: Json };
  assert.equal(form.part['name'], 'Chain fixed end');
  const model = buildModel(project, normalized([{ id: 'off', base: { result: 'rest' }, inputs: [{ ...form, how: { kind: 'place', dir: '+z', distance: 50 } }] }]));
  assert.deepEqual([...model.problems, ...model.samples.flatMap(sm => sm.problems)].filter(p => !p.warning).map(p => p.code), []);
  for (const sm of model.samples) assert.deepEqual((sm.nodes.get('off')?.instances[0]?.arrivals ?? []).map(a => a.occ.length), [15], `${sm.sample.label}: one piece of 15`);
});
