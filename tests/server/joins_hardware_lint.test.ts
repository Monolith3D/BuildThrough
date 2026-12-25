import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import type { Connection, Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { fastenerApproachUneven, floatingStack, hardwareLint, screwApproachLong } from '../../server/joins/hardware_lint.ts';
import { compileSummary } from '../../server/joins/history.ts';
import { IDENTITY } from '../../server/joins/working.ts';
import { must } from '../../server/checked.ts';
import { boxCenter } from '../../server/joins/vec.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-hardware-lint-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
type Json = Record<string, unknown>;
const box = (lo: Vec3, hi: Vec3): Box => ({ min: lo, max: hi });
/** A screw standing in a plate at (x, y), its head up (+z). */
const screwAt = (x: number, y: number, length = 10): Box => box([x - 1.5, y - 1.5, 3 - length], [x + 1.5, y + 1.5, 3]);

function design(dataset: string, bodies: Record<string, Box>, names: Record<string, string> = {}, connections: Connection[] = []): Project {
  const occ = new Map<string, Occurrence>(Object.entries(bodies).map(([id, bounds]) => [id, {
    key: `occ|${id}`, occId: id, geomId: names[id] ?? id, name: names[id] ?? id, path: [id], scope: [], world: IDENTITY,
    box: bounds, local: bounds, center: boxCenter(bounds),
    fastener: id.startsWith('screw') ? { axis: [0, 0, 1], head: [0, 0, 1] } : null, deflection: null,
  }]));
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: dataset, seat: id => occ.get(id) };
  return { dataset, projectId: dataset, root, occ, samples: [sample], checkSamples: new Map([['one', sample]]), space: { axes: [], dimensions: [] },
    connections, connectionsOf: new Map([...occ.keys()].map(id => [id, connections.filter(c => c.members.some(m => m.occId === id))])),
    factsHash: dataset, contentHash: dataset, background: new Set() } as unknown as Project;
}
function graph(dataset: string, joins: Json[]): Graph {
  const g = emptyGraph(dataset), problems: Problem[] = [];
  g.joins = joins.map(j => { const n = normalizeJoin(j, problems); assert.ok(n); return n; });
  assert.deepEqual(problems, []);
  g.presentation = { steps: Object.fromEntries(joins.map(j => [String(j['id']), { title: String(j['id']) }])) };
  return g;
}
const model = (p: Project, g: Graph) => {
  const m = buildModel(p, g);
  assert.deepEqual(m.samples[0]?.problems.filter(x => !x.warning).map(x => `${x.code}: ${x.message}`), []);
  return m;
};
/** A plate screwed onto a frame by the screws named, driven in the order listed. */
function plate(dataset: string, screws: Record<string, [number, number]>, order: string[], extra: Json = {}) {
  const bodies: Record<string, Box> = { frame: box([-40, -40, -12], [40, 40, 0]), plate: box([-30, -30, 0], [30, 30, 3]) };
  for (const [id, [x, y]] of Object.entries(screws)) bodies[id] = screwAt(x, y);
  const p = design(dataset, bodies);
  const g = graph(dataset, [{ id: 'mount', base: { part: { occ: ['frame'] } }, inputs: [
    { part: { occ: ['plate'] }, how: { kind: 'place', dir: '+z', distance: 20 } },
    { part: { occ: order }, how: { kind: 'screw', distance: 20 }, ...extra },
  ] }]);
  return { p, g, m: model(p, g) };
}
const corners = { screw_a: [-20, -20], screw_b: [20, -20], screw_c: [20, 20], screw_d: [-20, 20] } as Record<string, [number, number]>;

test('uneven approaches of the screws of one clamped part are found, screws of two lengths and unrelated ones are not', () => {
  const bodies: Record<string, Box> = { frame: box([-40, -40, -12], [40, 40, 0]), plate: box([-30, -30, 0], [30, 30, 3]) };
  for (const [id, [x, y]] of Object.entries(corners)) bodies[id] = screwAt(x, y, 10);
  const clamped: Connection = { id: 'c_plate', kind: 'fastens', status: 'verified', axis: null, pattern: '', members: [
    ...Object.keys(corners).map(occId => ({ occId, role: 'fastener' })), { occId: 'plate', role: 'clamped' }, { occId: 'frame', role: 'threaded-into' },
  ] };
  const screwNames = { screw_a: 'M3x10 SHCS', screw_b: 'M3x10 SHCS', screw_c: 'M3x10 SHCS', screw_d: 'M3x10 SHCS' };
  const p = design('concurrent', bodies, screwNames, [clamped]);
  const pNoConn = design('no-conn', bodies, screwNames);

  const gUneven = graph('uneven', [{
    id: 'mount', base: { part: { occ: ['frame'] } },
    inputs: [
      { part: { occ: ['plate'] }, how: { kind: 'place', dir: '+z', distance: 20 } },
      { part: { occ: ['screw_a', 'screw_c'] }, how: { kind: 'screw', distance: 14 } },
      { part: { occ: ['screw_d', 'screw_b'] }, how: { kind: 'screw', distance: 24 } },
    ],
  }]);
  const uneven = fastenerApproachUneven(model(p, gUneven));
  assert.equal(uneven.length, 1, JSON.stringify(uneven));
  assert.equal(uneven[0]?.code, 'FASTENER_APPROACH_UNEVEN');
  assert.equal(uneven[0]?.detail?.['minDistanceMm'], 14);
  assert.equal(uneven[0]?.detail?.['maxDistanceMm'], 24);
  assert.deepEqual(fastenerApproachUneven(model(pNoConn, gUneven)), [], 'missing connection facts do not falsely group unrelated screws');

  const mixedBodies: Record<string, Box> = { frame: box([-40, -40, -40], [40, 40, 0]), plate: box([-30, -30, 0], [30, 30, 3]), screw_short: screwAt(-15, 0, 8), screw_long: screwAt(15, 0, 30) };
  const mixedConn: Connection = { id: 'c_mixed', kind: 'fastens', status: 'verified', axis: null, pattern: '', members: [
    { occId: 'screw_short', role: 'fastener' }, { occId: 'screw_long', role: 'fastener' }, { occId: 'plate', role: 'clamped' }, { occId: 'frame', role: 'threaded-into' },
  ] };
  const pMixed = design('mixed', mixedBodies, { screw_short: 'M3x8 SHCS', screw_long: 'M3x30 SHCS' }, [mixedConn]);
  const gMixed = graph('mixed', [{
    id: 'mount', base: { part: { occ: ['frame'] } },
    inputs: [
      { part: { occ: ['plate'] }, how: { kind: 'place', dir: '+z', distance: 20 } },
      { part: { occ: ['screw_short'] }, how: { kind: 'screw', distance: 16 } },
      { part: { occ: ['screw_long'] }, how: { kind: 'screw', distance: 50 } },
    ],
  }]);
  assert.deepEqual(fastenerApproachUneven(model(pMixed, gMixed)), [], 'different-length screws scale approach to their own length');
});

test('SCREW_APPROACH_LONG: an 8 mm screw starting 60 mm out is found, 20 mm is not, and a 30 mm screw may start 80 mm out', () => {
  const run = (dataset: string, name: string, length: number, distance: number | { var: string }, vars: Json = {}) => {
    const p = design(dataset, { frame: box([-40, -40, -40], [40, 40, 0]), plate: box([-30, -30, 0], [30, 30, 3]), screw_a: screwAt(0, 0, length) }, { screw_a: name });
    const g = graph(dataset, [{ id: 'mount', base: { part: { occ: ['frame'] } }, inputs: [
      { part: { occ: ['plate'] }, how: { kind: 'place', dir: '+z', distance: 20 } },
      { part: { occ: ['screw_a'] }, how: { kind: 'screw', distance } },
    ] }]);
    g.vars = vars as NonNullable<Graph['vars']>;
    return screwApproachLong(model(p, g), undefined, g);
  };
  const far = run('far', 'M3x8 BHCS', 8, 60);
  assert.equal(far.length, 1, JSON.stringify(far));
  const first = must(far[0], 'finding');
  assert.equal(first.code, 'SCREW_APPROACH_LONG');
  assert.equal(first.detail?.['length'], 8);
  assert.equal(first.detail?.['distance'], 60);
  assert.equal(first.detail?.['limit'], 25);
  assert.equal(first.detail?.['suggestedDistance'], 16);
  assert.deepEqual(run('near', 'M3x8 BHCS', 8, 20), []);
  assert.deepEqual(run('long', 'M3x30 BHCS', 30, 80), [], 'three lengths of a 30 mm screw is 90 mm');
  // No length in the name: the screw's box along its axis (12 mm) gives it, so 40 mm is past 36.
  assert.equal(run('unnamed', 'screw', 12, 40).length, 1);
  // A shared distance says so, since changing it changes every input using it.
  const shared = run('shared', 'M3x8 BHCS', 8, { var: 'approach' }, { approach: { type: 'distance', value: 50, why: 'Every screw of the plate starts here.' } });
  assert.equal(shared[0]?.detail?.['sharedValue'], 'approach');
});

test('the model lint reads only the joins named, and the compile summary counts it apart from the verdict', () => {
  const { m } = plate('scoped', corners, ['screw_a', 'screw_b', 'screw_c', 'screw_d'], { how: { kind: 'screw', distance: 60 } });
  assert.equal(hardwareLint(m).length, 1);
  assert.deepEqual(hardwareLint(m, ['other']), []);
  const lint = hardwareLint(m).map(f => ({ ...f, steps: ['js_mount'] }));
  const summary = compileSummary({ dataset: 'scoped', graphRev: 1, steps: [], standing: [], findings: [], warnings: [], physical: { status: 'proven', findings: [], accepted: [] }, lint });
  assert.equal(summary['verdict'], 'pass', 'lint never fails a compile');
  const counted = summary['lint'] as Json;
  assert.equal(counted['count'], 1);
  assert.deepEqual(counted['byCode'], { SCREW_APPROACH_LONG: 1 });
});

/** Three washers on one axis at the centre of a frame, the screw that clamps them, and a shaft beside it. */
function rings(dataset: string, inputs: Json[], extra: Record<string, Box> = {}, teaching?: Json) {
  const bodies: Record<string, Box> = {
    frame: box([-40, -40, -12], [40, 40, 0]),
    washer_a: box([-3.5, -3.5, 0], [3.5, 3.5, 1]), washer_b: box([-3.5, -3.5, 1], [3.5, 3.5, 2]), washer_c: box([-3.5, -3.5, 2], [3.5, 3.5, 3]),
    screw_a: screwAt(0, 0, 20), ...extra,
  };
  const names = { washer_a: 'M3 washer', washer_b: 'M3 washer', washer_c: 'M3 washer', screw_a: 'M3x20 BHCS' };
  const clamp: Connection = { id: 'clamp', kind: 'fastens', status: 'verified', axis: null, pattern: '', members: [
    { occId: 'screw_a', role: 'fastener' }, ...['washer_a', 'washer_b', 'washer_c'].map(occId => ({ occId, role: 'clamped' })), { occId: 'frame', role: 'threaded-into' }] };
  const p = design(dataset, bodies, names, [clamp]);
  const g = graph(dataset, [{ id: 'idler', base: { part: { occ: ['frame'] } }, inputs }]);
  if (teaching) g.presentation = { steps: { idler: { title: 'idler', teaching: teaching as never } } };
  // Read as written: a screw carried with the washers it clamps arrives with them, which the connection order notes.
  return buildModel(p, g);
}
const washers = ['washer_a', 'washer_b', 'washer_c'];
const screwIn = { part: { occ: ['screw_a'] }, how: { kind: 'screw', distance: 20 } };

test('FLOATING_STACK: washers on one axis carried through the air together, their screw put in after, are found with the screw named', () => {
  const found = floatingStack(rings('floating', [{ part: { occ: washers }, how: { kind: 'place', dir: '-x', distance: 30 }, together: true }, screwIn]));
  assert.equal(found.length, 1, JSON.stringify(found));
  const f = must(found[0], 'finding');
  assert.equal(f.code, 'FLOATING_STACK');
  assert.equal(f.warning, true);
  assert.deepEqual([...(f.detail?.['parts'] as string[])].sort(), washers);
  assert.equal(f.detail?.['carrier'], 'screw_a');
  assert.equal(f.detail?.['step'], 'js_idler');
  assert.match(f.message, /M3 washer x3/);
  // Taught as one batch of one input per washer, played in one beat along one path, they are the same rigid group.
  const batch = (dataset: string, teaching?: Json) => floatingStack(rings(dataset, [...washers.map(id => ({ part: { occ: [id] }, how: { kind: 'place', dir: '-x', distance: 30 } })), screwIn], {}, teaching));
  assert.equal(batch('batched', { batches: [[0, 1, 2], [3]] }).length, 1);
  // Each washer in a beat of its own is placed one at a time: no group.
  assert.deepEqual(batch('one-by-one'), []);
});

test('FLOATING_STACK: a magazine on its screw, a stack built onto the screw, a stack slid along a standing shaft and pieces on two axes are not found', () => {
  // The screw through them while they move: a magazine on the screw.
  assert.deepEqual(floatingStack(rings('magazine', [{ part: { occ: [...washers, 'screw_a'] }, how: { kind: 'place', dir: '+z', distance: 30 }, together: true }])), []);
  // Each piece loaded onto the screw in order (a stack, the screw last).
  assert.deepEqual(floatingStack(rings('stacked', [{ how: { kind: 'stack', dir: 'head', distance: 20 }, stack: [...washers, 'screw_a'].map(id => ({ occ: [id] })) }])), []);
  // Slid down a shaft that stands through them where they start; started past its end, they float again.
  const shaft = { shaft: box([-1.5, -1.5, 0], [1.5, 1.5, 60]) };
  const shaftIn = { part: { occ: ['shaft'] }, how: { kind: 'place', dir: '-z', distance: 80 } };
  const slid = (distance: number) => floatingStack(rings(`slid-${distance}`, [shaftIn, { part: { occ: washers }, how: { kind: 'place', dir: '+z', distance }, together: true }], shaft));
  assert.deepEqual(slid(20), [], 'still on the shaft where they start');
  assert.equal(slid(80).length, 1, 'started above the shaft end');
  // Two washers going to two holes at once are no stack.
  const apart = floatingStack(rings('apart', [{ part: { occ: ['washer_a', 'washer_far'] }, how: { kind: 'place', dir: '+z', distance: 30 }, together: true }], { washer_far: box([16.5, -3.5, 0], [23.5, 3.5, 1]) }));
  assert.deepEqual(apart, []);
});

test('FLOATING_STACK is part of the model lint and never fails a compile', () => {
  const m = rings('linted', [{ part: { occ: washers }, how: { kind: 'place', dir: '-x', distance: 30 }, together: true }, screwIn]);
  const lint = hardwareLint(m).map(f => ({ ...f, steps: ['js_idler'] }));
  assert.deepEqual(lint.map(f => f.code), ['FLOATING_STACK']);
  assert.deepEqual(hardwareLint(m, ['other']), []);
  const summary = compileSummary({ dataset: 'linted', graphRev: 1, steps: [], standing: [], findings: [], warnings: [], physical: { status: 'proven', findings: [], accepted: [] }, lint });
  assert.equal(summary['verdict'], 'pass');
  assert.deepEqual((summary['lint'] as Json)['byCode'], { FLOATING_STACK: 1 });
});

test('hardware_lint edge cases: the spread boundary, screws of one input as one finding, and holder and no-carrier stacks', () => {
  const bodies: Record<string, Box> = { frame: box([-40, -40, -12], [40, 40, 0]), plate: box([-30, -30, 0], [30, 30, 3]) };
  for (const [id, [x, y]] of Object.entries(corners)) bodies[id] = screwAt(x, y, 10);
  const clamped: Connection = { id: 'c_plate', kind: 'fastens', status: 'verified', axis: null, pattern: '', members: [
    ...Object.keys(corners).map(occId => ({ occId, role: 'fastener' })), { occId: 'plate', role: 'clamped' }, { occId: 'frame', role: 'threaded-into' },
  ] };
  const split = graph('split-inputs', [{
    id: 'mount', base: { part: { occ: ['frame'] } },
    inputs: [
      { part: { occ: ['plate'] }, how: { kind: 'place', dir: '+z', distance: 20 } },
      { part: { occ: ['screw_a', 'screw_c'] }, how: { kind: 'screw', distance: 16 } },
      { part: { occ: ['screw_b', 'screw_d'] }, how: { kind: 'screw', distance: 18 } },
    ],
  }]);
  assert.deepEqual(fastenerApproachUneven(model(design('split-inputs', bodies, {}, [clamped]), split)), [], 'exact 2 mm spread (16 vs 18) is within FASTENER_APPROACH_SPREAD_MM');
  const long = screwApproachLong(plate('four', corners, Object.keys(corners), { how: { kind: 'screw', distance: 60 } }).m);
  assert.deepEqual(long.map(f => (f.detail?.['screws'] as string[]).length), [4], 'all long screws aggregate into one finding per input');

  // FLOATING_STACK: touching non-loose bracket holds the washers; washers with no carrier in model still report cleanly.
  const holderBracket = { bracket: box([2, -10, -2], [20, 10, 5]) };
  assert.deepEqual(floatingStack(rings('held-by-bracket', [{ part: { occ: [...washers, 'bracket'] }, how: { kind: 'place', dir: '-x', distance: 30 }, together: true }], holderBracket)), [], 'touching structural part moving with loose pieces holds them');

  const bareBodies: Record<string, Box> = {
    frame: box([-40, -40, -12], [40, 40, 0]),
    washer_a: box([-3.5, -3.5, 0], [3.5, 3.5, 1]),
    washer_b: box([-3.5, -3.5, 1], [3.5, 3.5, 2]),
  };
  const bareConn: Connection = { id: 'c_bare', kind: 'fastens', status: 'verified', axis: [0, 0, 1], pattern: '', members: [
    { occId: 'washer_a', role: 'clamped' }, { occId: 'washer_b', role: 'clamped' },
  ] };
  const pBare = design('bare-washers', bareBodies, { washer_a: 'M3 washer', washer_b: 'M3 washer' }, [bareConn]);
  const gBare = graph('bare-washers', [{ id: 'idler', base: { part: { occ: ['frame'] } }, inputs: [{ part: { occ: ['washer_a', 'washer_b'] }, how: { kind: 'place', dir: '-x', distance: 30 }, together: true }] }]);
  const bareFound = floatingStack(model(pBare, gBare));
  assert.equal(bareFound.length, 1);
  assert.equal(bareFound[0]?.detail?.['carrier'], undefined);
  assert.match(bareFound[0]?.message ?? '', /a screw, pin or shaft/);
});
