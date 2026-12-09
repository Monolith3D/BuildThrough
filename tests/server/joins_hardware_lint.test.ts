import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import type { Connection, Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { crissCross, fastenerApproachUneven, floatingStack, hardwareLint, screwApproachLong, tightenOrder } from '../../server/joins/hardware_lint.ts';
import { compileSummary } from '../../server/joins/revision_reports.ts';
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
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: dataset, stored: true, seat: id => occ.get(id) };
  return { dataset, projectId: dataset, root, occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(), space: { axes: [], dimensions: [] },
    connections, connectionsOf: new Map([...occ.keys()].map(id => [id, connections.filter(c => c.members.some(m => m.occId === id))])),
    evaluator: null, factsHash: dataset, contentHash: dataset, deflectionFile: '', omitted: new Set() } as unknown as Project;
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

test('four screws of a plate driven around its edge are a TIGHTEN_ORDER finding with a criss-cross order to paste', () => {
  const { g, m } = plate('around', corners, ['screw_a', 'screw_b', 'screw_c', 'screw_d']);
  const found = tightenOrder(m);
  assert.equal(found.length, 1, JSON.stringify(found));
  const f = must(found[0], 'finding');
  assert.equal(f.code, 'TIGHTEN_ORDER');
  assert.equal(f.join, 'mount');
  assert.equal(f.warning, true);
  assert.deepEqual(f.detail?.['driven'], ['screw_a', 'screw_b', 'screw_c', 'screw_d']);
  assert.deepEqual(f.detail?.['suggested'], ['screw_a', 'screw_c', 'screw_b', 'screw_d']);
  // The paste is an edit of the join's inputs that keeps every other field and the screws' slots.
  const paste = f.detail?.['paste'] as Json;
  assert.equal(paste['op'], 'edit');
  assert.equal(paste['id'], 'mount');
  const inputs = (paste['set'] as Json)['inputs'] as Json[];
  assert.deepEqual(inputs[0], must(g.joins[0], 'join').inputs?.[0]);
  assert.deepEqual((must(inputs[1], 'input')['part'] as Json)['occ'], ['screw_a', 'screw_c', 'screw_b', 'screw_d']);
  // Written as suggested, the pattern is criss-cross and nothing is found.
  const fixed = graph('around', [{ id: 'mount', base: { part: { occ: ['frame'] } }, inputs }]);
  assert.deepEqual(tightenOrder(buildModel(plate('around', corners, ['screw_a']).p, fixed)), []);
});

test('four screws driven opposite corner first, a row of screws and three screws are not TIGHTEN_ORDER findings', () => {
  assert.deepEqual(tightenOrder(plate('diagonal', corners, ['screw_a', 'screw_c', 'screw_d', 'screw_b']).m), []);
  const row = { screw_a: [-24, 0], screw_b: [-8, 0], screw_c: [8, 0], screw_d: [24, 0] } as Record<string, [number, number]>;
  assert.deepEqual(tightenOrder(plate('row', row, ['screw_a', 'screw_b', 'screw_c', 'screw_d']).m), [], 'criss-cross does not apply to a row');
  const three = { screw_a: [-20, -20], screw_b: [20, -20], screw_c: [20, 20] } as Record<string, [number, number]>;
  assert.deepEqual(tightenOrder(plate('three', three, ['screw_a', 'screw_b', 'screw_c']).m), []);
});

test('concurrent criss-cross pairs pass while 4-way simultaneous clamping, adjacent pairs, and uneven approaches on a clamped part are caught', () => {
  const bodies: Record<string, Box> = { frame: box([-40, -40, -12], [40, 40, 0]), plate: box([-30, -30, 0], [30, 30, 3]) };
  for (const [id, [x, y]] of Object.entries(corners)) bodies[id] = screwAt(x, y, 10);
  const clamped: Connection = { id: 'c_plate', kind: 'fastens', status: 'verified', axis: null, pattern: '', members: [
    ...Object.keys(corners).map(occId => ({ occId, role: 'fastener' })), { occId: 'plate', role: 'clamped' }, { occId: 'frame', role: 'threaded-into' },
  ] };
  const screwNames = { screw_a: 'M3x10 SHCS', screw_b: 'M3x10 SHCS', screw_c: 'M3x10 SHCS', screw_d: 'M3x10 SHCS' };
  const p = design('concurrent', bodies, screwNames, [clamped]);
  const pNoConn = design('no-conn', bodies, screwNames);

  const gSim = graph('concurrent', [{
    id: 'mount', base: { part: { occ: ['frame'] } },
    inputs: [
      { part: { occ: ['plate'] }, how: { kind: 'place', dir: '+z', distance: 20 } },
      { part: { occ: ['screw_a'] }, how: { kind: 'screw', distance: 16 } },
      { part: { occ: ['screw_c'] }, how: { kind: 'screw', distance: 16 } },
      { part: { occ: ['screw_d'] }, how: { kind: 'screw', distance: 16 } },
      { part: { occ: ['screw_b'] }, how: { kind: 'screw', distance: 16 } },
    ],
  }]);
  gSim.presentation = { steps: { mount: { title: 'mount', teaching: { batches: [[0], [1], [2], [3], [4]], concurrent: [[1, 2, 3, 4]] } } } };
  const simFindings = tightenOrder(model(p, gSim));
  assert.equal(simFindings.length, 1, JSON.stringify(simFindings));
  assert.equal(simFindings[0]?.detail?.['simultaneous'], true);
  assert.equal(simFindings[0]?.detail?.['maxInSlot'], 4);
  assert.equal(fastenerApproachUneven(model(p, gSim)).length, 0, 'uniform 16 mm approaches are clean');

  const gPairedOpposite = graph('paired-ok', [{
    id: 'mount', base: { part: { occ: ['frame'] } },
    inputs: [
      { part: { occ: ['plate'] }, how: { kind: 'place', dir: '+z', distance: 20 } },
      { part: { occ: ['screw_a'] }, how: { kind: 'screw', distance: 16 } },
      { part: { occ: ['screw_b'] }, how: { kind: 'screw', distance: 16 } },
      { part: { occ: ['screw_c'] }, how: { kind: 'screw', distance: 16 } },
      { part: { occ: ['screw_d'] }, how: { kind: 'screw', distance: 16 } },
    ],
  }]);
  gPairedOpposite.presentation = { steps: { mount: { title: 'mount', teaching: { batches: [[0], [1, 2], [3, 4]], concurrent: [[1, 2]] } } } };
  assert.deepEqual(tightenOrder(model(p, gPairedOpposite)), [], 'concurrent opposite pairs (a+c then b+d) are valid criss-cross');

  const gPairedAdjacent = graph('paired-bad', [{
    id: 'mount', base: { part: { occ: ['frame'] } },
    inputs: [
      { part: { occ: ['plate'] }, how: { kind: 'place', dir: '+z', distance: 20 } },
      { part: { occ: ['screw_a'] }, how: { kind: 'screw', distance: 16 } },
      { part: { occ: ['screw_c'] }, how: { kind: 'screw', distance: 16 } },
      { part: { occ: ['screw_b'] }, how: { kind: 'screw', distance: 16 } },
      { part: { occ: ['screw_d'] }, how: { kind: 'screw', distance: 16 } },
    ],
  }]);
  gPairedAdjacent.presentation = { steps: { mount: { title: 'mount', teaching: { batches: [[0], [1, 2], [3, 4]], concurrent: [[1, 2]] } } } };
  const adjFindings = tightenOrder(model(p, gPairedAdjacent));
  assert.equal(adjFindings.length, 1, 'concurrent adjacent pairs (a+b then c+d) are caught');
  assert.equal(adjFindings[0]?.detail?.['simultaneous'], undefined);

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

test('screws clamping two different parts are two patterns, not one bolt pattern of four', () => {
  const bodies: Record<string, Box> = { frame: box([-40, -40, -12], [40, 40, 0]), left: box([-30, -30, 0], [-5, 30, 3]), right: box([5, -30, 0], [30, 30, 3]) };
  for (const [id, [x, y]] of Object.entries(corners)) bodies[id] = screwAt(x, y);
  const holds = (part: string, screws: string[]): Connection => ({ id: part, kind: 'fastens', status: 'verified', axis: null, pattern: '', members: [
    ...screws.map(occId => ({ occId, role: 'fastener' })), { occId: part, role: 'clamped' }, { occId: 'frame', role: 'threaded-into' }] });
  const p = design('two-parts', bodies, {}, [holds('left', ['screw_a', 'screw_d']), holds('right', ['screw_b', 'screw_c'])]);
  const g = graph('two-parts', [{ id: 'mount', base: { part: { occ: ['frame'] } }, inputs: [
    { part: { occ: ['left', 'right'] }, how: { kind: 'place', dir: '+z', distance: 20 } },
    { part: { occ: ['screw_a', 'screw_b', 'screw_c', 'screw_d'] }, how: { kind: 'screw', distance: 20 } },
  ] }]);
  assert.deepEqual(tightenOrder(model(p, g)), []);
  // The same screws all clamping one part are one pattern again.
  const one = design('one-part', { ...bodies, plate: box([-30, -30, 0], [30, 30, 3]) }, {}, [holds('plate', Object.keys(corners))]);
  const g1 = graph('one-part', [{ id: 'mount', base: { part: { occ: ['frame'] } }, inputs: [
    { part: { occ: ['left', 'right', 'plate'] }, how: { kind: 'place', dir: '+z', distance: 20 } },
    { part: { occ: ['screw_a', 'screw_b', 'screw_c', 'screw_d'] }, how: { kind: 'screw', distance: 20 } },
  ] }]);
  assert.deepEqual(tightenOrder(model(one, g1)).map(f => f.detail?.['part']), ['plate']);
});

test('the criss-cross rule: pairs of opposites, star order from six screws, the centre first, a row left alone', () => {
  const ring = (n: number): [number, number][] => Array.from({ length: n }, (_, i) => [Math.cos(2 * Math.PI * i / n) * 30, Math.sin(2 * Math.PI * i / n) * 30]);
  const inOrder = (pts: [number, number][], order: number[]) => crissCross(order.map(i => must(pts[i], 'point')));
  const six = ring(6), eight = ring(8);
  assert.equal(inOrder(six, [0, 1, 2, 3, 4, 5]).violations > 0, true);
  assert.equal(inOrder(six, [0, 3, 4, 1, 2, 5]).violations, 0, 'the 1-4-5-2-3-6 star');
  assert.equal(inOrder(eight, [0, 4, 2, 6, 1, 5, 3, 7]).violations, 0, 'the 1-5-3-7-2-6-4-8 star');
  assert.equal(inOrder(eight, [0, 4, 1, 5, 2, 6, 3, 7]).violations > 0, true, 'pairs of opposites, but the second pair beside the first');
  // The suggestion keeps the first screw and is itself criss-cross.
  const around = inOrder(eight, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(around.suggested[0], 0);
  assert.equal(crissCross(around.suggested.map(i => must(eight[i], 'point'))).violations, 0);
  // Four corners and a centre screw: the centre goes first and is not paired.
  const centred = crissCross([[-20, -20], [20, -20], [0, 0], [20, 20], [-20, 20]]);
  assert.deepEqual(centred.central, [2]);
  assert.equal(centred.suggested[0], 2);
  // A rectangle of six (three a side): mid-edge screws pair with each other.
  const rect: [number, number][] = [[-30, -10], [0, -10], [30, -10], [30, 10], [0, 10], [-30, 10]];
  assert.equal(crissCross([0, 3, 1, 4, 2, 5].map(i => must(rect[i], 'point'))).violations, 0);
  assert.equal(crissCross([[0, 0], [10, 0.5], [20, -0.5], [30, 0]]).row, true);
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
  const { m } = plate('scoped', corners, ['screw_a', 'screw_b', 'screw_c', 'screw_d'], {});
  assert.equal(hardwareLint(m).length, 1);
  assert.deepEqual(hardwareLint(m, ['other']), []);
  const lint = hardwareLint(m).map(f => ({ ...f, steps: ['js_mount'] }));
  const summary = compileSummary({ dataset: 'scoped', graphRev: 1, steps: [], standing: [], findings: [], warnings: [], physical: { status: 'proven', findings: [], accepted: [] }, lint });
  assert.equal(summary['verdict'], 'pass', 'lint never fails a compile');
  const counted = summary['lint'] as Json;
  assert.equal(counted['count'], 1);
  assert.deepEqual(counted['byCode'], { TIGHTEN_ORDER: 1 });
  assert.equal((must((counted['worst'] as Json[])[0], 'worst')['paste'] as Json)['op'], 'edit');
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

test('hardware_lint edge cases: per-input paste, star messages, pattern dedup, spread boundary, and holder/no-carrier stacks', () => {
  // Single-screw-per-input paste reorders the four inputs in place, while 2+2 split inputs omit paste.
  const bodies: Record<string, Box> = { frame: box([-40, -40, -12], [40, 40, 0]), plate: box([-30, -30, 0], [30, 30, 3]), small_plate: box([-10, -10, 0], [10, 10, 1]) };
  for (const [id, [x, y]] of Object.entries(corners)) bodies[id] = screwAt(x, y, 10);
  const clampedBig: Connection = { id: 'c_big', kind: 'fastens', status: 'verified', axis: null, pattern: '', members: [
    ...Object.keys(corners).map(occId => ({ occId, role: 'fastener' })), { occId: 'plate', role: 'clamped' }, { occId: 'frame', role: 'threaded-into' },
  ] };
  const clampedSmall: Connection = { id: 'c_small', kind: 'fastens', status: 'verified', axis: null, pattern: '', members: [
    ...Object.keys(corners).map(occId => ({ occId, role: 'fastener' })), { occId: 'small_plate', role: 'clamped' }, { occId: 'frame', role: 'threaded-into' },
  ] };
  const pBoth = design('dedup-part', bodies, { screw_a: 'M3x12,5 SHCS', screw_b: 'M3x12,5 SHCS', screw_c: 'M3x12,5 SHCS', screw_d: 'M3x12,5 SHCS' }, [clampedSmall, clampedBig]);
  const gSingle = graph('dedup-part', [{
    id: 'mount', base: { part: { occ: ['frame'] } },
    inputs: [
      { part: { occ: ['plate', 'small_plate'] }, how: { kind: 'place', dir: '+z', distance: 20 } },
      { part: { occ: ['screw_a'] }, how: { kind: 'screw', distance: 16 } },
      { part: { occ: ['screw_b'] }, how: { kind: 'screw', distance: 16 } },
      { part: { occ: ['screw_c'] }, how: { kind: 'screw', distance: 16 } },
      { part: { occ: ['screw_d'] }, how: { kind: 'screw', distance: 16 } },
    ],
  }]);
  const singleRes = tightenOrder(model(pBoth, gSingle), undefined, gSingle);
  assert.equal(singleRes.length, 1);
  assert.equal(singleRes[0]?.detail?.['part'], 'plate', 'larger clamped part wins deduplication for identical screw set');
  const pastedInputs = ((singleRes[0]?.detail?.['paste'] as Json)['set'] as Json)['inputs'] as Json[];
  assert.deepEqual(pastedInputs.slice(1).map(i => (i['part'] as Json)['occ']), [['screw_a'], ['screw_c'], ['screw_b'], ['screw_d']]);

  // 2+2 split inputs cannot be pasted by reordering one array or single-screw inputs.
  const gSplit = graph('split-inputs', [{
    id: 'mount', base: { part: { occ: ['frame'] } },
    inputs: [
      { part: { occ: ['plate', 'small_plate'] }, how: { kind: 'place', dir: '+z', distance: 20 } },
      { part: { occ: ['screw_a', 'screw_b'] }, how: { kind: 'screw', distance: 16 } },
      { part: { occ: ['screw_c', 'screw_d'] }, how: { kind: 'screw', distance: 18 } },
    ],
  }]);
  const splitRes = tightenOrder(model(pBoth, gSplit), undefined, gSplit);
  assert.equal(splitRes.length, 1);
  assert.equal(splitRes[0]?.detail?.['paste'], undefined);
  assert.deepEqual(fastenerApproachUneven(model(pBoth, gSplit)), [], 'exact 2 mm spread (16 vs 18) is within FASTENER_APPROACH_SPREAD_MM');

  // 6-screw star simultaneous vs sequential messaging, plus multi-screw aggregation in screwApproachLong.
  const hexBodies: Record<string, Box> = { frame: box([-50, -50, -12], [50, 50, 0]), plate: box([-40, -40, 0], [40, 40, 3]) };
  const hexIds = ['screw_0', 'screw_1', 'screw_2', 'screw_3', 'screw_4', 'screw_5'];
  hexIds.forEach((id, i) => { hexBodies[id] = screwAt(Math.cos(i * Math.PI / 3) * 25, Math.sin(i * Math.PI / 3) * 25, 10); });
  const pHex = design('hex', hexBodies, Object.fromEntries(hexIds.map(id => [id, 'M3x10 SHCS'])));
  const gHexSeq = graph('hex', [{
    id: 'mount', base: { part: { occ: ['frame'] } },
    inputs: [
      { part: { occ: ['plate'] }, how: { kind: 'place', dir: '+z', distance: 20 } },
      { part: { occ: hexIds }, how: { kind: 'screw', distance: 60 } },
    ],
  }]);
  const mHex = model(pHex, gHexSeq);
  const hexOrder = tightenOrder(mHex);
  assert.match(hexOrder[0]?.message ?? '', /in star order/);
  const hexLong = screwApproachLong(mHex);
  assert.equal(hexLong.length, 1);
  assert.equal((hexLong[0]?.detail?.['screws'] as string[]).length, 6, 'all six long screws aggregate into one finding per input');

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
