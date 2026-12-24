// A side filter on a join input's part selector: one printed corner holds two captive nuts of one CAD name in one
// subassembly, in two pockets on opposite sides of the corner, and its copy is mirrored. Name selectors alone cannot
// tell the two nuts apart, and occurrence ids differ per configuration. side: "base:+x" keeps, per instance, the nut
// on the +x side of that instance's base part in the base part's own frame, so each pocket takes its own input (and
// approach) and the mirrored copy picks its corresponding pocket. Synthetic boxes stand in for CAD. No SolidCraft or
// OCCT worker is started.
//
// Run from the repository root (after the browser build): node tests/server/joins_selector_side.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin, normalizeSelector } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import { at, got, numAt } from '../../server/checked.ts';
import type { Connection, Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import type { Vec3 } from '../../server/joins/vec.ts';

type Json = Record<string, unknown>;
type Mat3 = [Vec3, Vec3, Vec3];
interface Part { id: string; name: string; at: Vec3; size: Vec3; rot: Mat3 }
const IDENTITY: Mat3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
/** The copy mirrored across the YZ plane: its own +x points along world -x. */
const MIRRORED: Mat3 = [[-1, 0, 0], [0, 1, 0], [0, 0, 1]];
const apply = (r: Mat3, v: Vec3): Vec3 => r.map(row => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]) as Vec3;

function occurrence(p: Part): Occurrence {
  const half = p.size.map(v => v / 2) as Vec3;
  const world = p.rot.map((row, i) => [...row, numAt(p.at, i)]);
  world.push([0, 0, 0, 1]);
  return { key: `occ|${p.id}`, occId: p.id, geomId: p.name, name: p.name, path: ['Frame', 'Corner', p.id], scope: ['Frame', 'Corner'], world,
    box: { min: p.at.map((v, i) => v - numAt(half, i)) as Vec3, max: p.at.map((v, i) => v + numAt(half, i)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half }, center: [...p.at] as Vec3, fastener: null, deflection: null };
}
/** The two corners, each with its nut in the +x pocket (local [10, 0, 3]) and the -x pocket (local [-10, 0, 3]). */
const CORNERS: { id: string; at: Vec3; rot: Mat3 }[] = [{ id: 'A', at: [0, 0, 0], rot: IDENTITY }, { id: 'B', at: [400, 0, 0], rot: MIRRORED }];
const POCKETS: { id: string; local: Vec3 }[] = [{ id: 'px', local: [10, 0, 3] }, { id: 'mx', local: [-10, 0, 3] }];
/** Synthetic parts as a project of one configuration, with the CAD connections given (each a pair of parts). */
function projectOf(parts: Part[], links: [string, string][] = []): Project {
  const occ = new Map(parts.map(p => [p.id, occurrence(p)]));
  const connections: Connection[] = links.map(([a, b], i) => ({ id: `link${i}`, kind: 'touches', status: 'ok', members: [{ occId: a, role: 'a' }, { occId: b, role: 'b' }], axis: null, pattern: '' }));
  const connectionsOf = new Map<string, Connection[]>();
  for (const c of connections) for (const m of c.members) connectionsOf.set(m.occId, [...(connectionsOf.get(m.occId) ?? []), c]);
  const sample: Sample = { key: 'one', params: {}, family: 'one', label: 'one', code: 'one', evaluation: 'one', occIds: new Set(occ.keys()), seatsHash: 'one', stored: true, seat: id => occ.get(id) };
  return { dataset: 'side', projectId: 'side', root: '', occ, samples: [sample], checkSamples: new Map([['one', sample]]), references: new Map(),
    space: { axes: [], dimensions: [] }, connections, connectionsOf, evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', background: new Set() } as unknown as Project;
}
function design(): Project {
  return projectOf(CORNERS.flatMap(c => [
    { id: `corner${c.id}`, name: 'corner', at: c.at, size: [30, 30, 30] as Vec3, rot: c.rot },
    // Ids that say nothing of the side: the side is the geometry's, never the id's.
    ...POCKETS.map((p, k) => ({ id: `nut${c.id}${k}`, name: 'M3 nut', at: apply(c.rot, p.local).map((v, i) => v + numAt(c.at, i)) as Vec3, size: [2.4, 5.5, 5.5] as Vec3, rot: c.rot })),
  ]));
}
/** Which pocket an occurrence id sits in: px or mx of corner A or B. */
const pocketOf = (id: string): string => `${id.slice(3, 4)}${POCKETS[Number(id.slice(4))]?.id ?? '?'}`;

function graphOf(joins: Json[]): { graph: Graph; problems: Problem[] } {
  const graph = emptyGraph('side'), problems: Problem[] = [];
  graph.joins = joins.flatMap(j => { const n = normalizeJoin(j, problems); return n ? [n] : []; });
  return { graph, problems };
}
const build = (joins: Json[], project: Project = design()): GraphModel => {
  const { graph, problems } = graphOf(joins);
  assert.deepEqual(problems, []);
  return buildModel(project, graph);
};
const all = (model: GraphModel): Problem[] => [...model.problems, ...model.samples.flatMap(sm => sm.problems)];
const errorCodes = (model: GraphModel): string[] => all(model).filter(p => !p.warning).map(p => p.code);
const nut = (side?: string): Json => ({ name: 'M3 nut', in: 'Corner', ...(side ? { side } : {}) });
const corner = (inputs: Json[]): Json => ({ id: 'nuts', chapter: 'Corners', base: { part: { name: 'corner' } }, inputs });
/** Per corner instance, the pockets each input brought. */
function arrivals(model: GraphModel): Record<string, string[][]> {
  const node = got(at(model.samples, 0).nodes, 'nuts');
  return Object.fromEntries(node.instances.map(inst => {
    const byInput: string[][] = [];
    for (const a of inst.arrivals) (byInput[a.input] ??= []).push(...a.occ.map(pocketOf));
    return [inst.origin[0] ?? '', byInput.map(list => list.sort())];
  }));
}

test('two inputs naming the same nuts claim them twice: the case a side filter answers', () => {
  const codes = errorCodes(build([corner([{ part: nut(), how: { kind: 'place', dir: 'base:+x', distance: 20 } }, { part: nut(), how: { kind: 'place', dir: 'base:-x', distance: 20 } }])]));
  assert.ok(codes.includes('JOINED_TWICE'), codes.join(','));
});

test('side keeps the nut on that side of each corner, in the corner\'s own frame, so the mirrored copy picks its own pocket', () => {
  const model = build([corner([{ part: nut('base:+x'), how: { kind: 'place', dir: 'base:+x', distance: 20 } }, { part: nut('base:-x'), how: { kind: 'place', dir: 'base:-x', distance: 20 } }])]);
  assert.deepEqual(errorCodes(model), []);
  assert.deepEqual(arrivals(model), { cornerA: [['Apx'], ['Amx']], cornerB: [['Bpx'], ['Bmx']] });
  // Each pocket approaches along its own side, the mirrored copy along world -x for its +x pocket.
  const node = got(at(model.samples, 0).nodes, 'nuts');
  const dirOf = (corner: string, input: number): Vec3 | null | undefined => node.instances.find(i => i.origin[0] === corner)?.arrivals.find(a => a.input === input)?.dir;
  assert.deepEqual(dirOf('cornerA', 0), [1, 0, 0]);
  assert.deepEqual(dirOf('cornerB', 0)?.map(v => Math.round(v)), [-1, 0, 0]);
});

test('a diagonal side reads in the base frame too', () => {
  const model = build([corner([{ part: nut('base:1,0,1'), how: { kind: 'place', dir: 'base:+x+z', distance: 20 } }, { part: nut('base:-x+y'), how: { kind: 'place', dir: 'base:-x+y', distance: 20 } }])]);
  assert.deepEqual(errorCodes(model), []);
  assert.deepEqual(arrivals(model), { cornerA: [['Apx'], ['Amx']], cornerB: [['Bpx'], ['Bmx']] });
});

test('a side whose plane runs through a nut is refused, and a side keeping nothing anywhere is refused', () => {
  const undecided = build([corner([{ part: nut('base:+y'), how: { kind: 'place', dir: 'base:+y', distance: 20 } }])]);
  assert.ok(errorCodes(undecided).includes('SIDE_UNDECIDED'), errorCodes(undecided).join(','));
  const empty = build([corner([{ part: nut('base:-z'), how: { kind: 'place', dir: 'base:-z', distance: 20 } }])]);
  const found = all(empty).find(p => p.code === 'FILTER_EMPTY');
  assert.ok(found && /inputs\[0\]\.part\.side/.test(found.message), JSON.stringify(all(empty)));
});

test('side is taken by a join input\'s part selector and a carrier stack\'s entry, as a base-frame direction on a name selector', () => {
  const refused = (join: Json): string[] => { const problems: Problem[] = []; normalizeJoin(join, problems); return problems.map(p => `${p.code}: ${p.message}`); };
  const onBase = refused({ id: 'nuts', base: { part: { name: 'corner', side: 'base:+x' } }, inputs: [{ part: nut(), how: 'place' }] });
  assert.ok(onBase.some(m => m.startsWith('BAD_SHAPE') && /base\.part\.side .*taken where every instance has a base: a join input's part selector, a stack entry, or the parts of a join with a base/.test(m)), onBase.join('\n'));
  // A stack on its terminal screw alone takes the pieces on that screw's axis: side there names the carrier instead.
  const onStack = refused(corner([{ stack: [nut('base:+x'), { name: 'screw' }] }]));
  assert.ok(onStack.some(m => /stack\[0\]\.side: a stack on a terminal screw .*carrier/.test(m)), onStack.join('\n'));
  assert.deepEqual(refused(corner([{ carrier: { name: 'corner' }, stack: [nut('base:+x')], how: { kind: 'stack', dir: '+z', distance: 20 } }])), [], 'a carrier stack entry keeps one side');
  const onParts = refused({ id: 'loose', verb: 'given', parts: [nut('base:+x')] });
  assert.ok(onParts.some(m => /parts\[0\]\.side/.test(m)), onParts.join('\n'));
  assert.deepEqual(refused({ id: 'lock', verb: 'inspect', base: { result: 'nuts' }, parts: [nut('base:+x')] }), [], 'the parts of a join with a base take side');
  const position: Problem[] = [];
  normalizeSelector({ name: 'M3 nut', side: 'base:+x' }, 'position nut', position);
  assert.ok(position.some(p => p.code === 'BAD_SHAPE' && /position nut\.side/.test(p.message)), JSON.stringify(position));
  for (const [side, why] of [['+x', /direction in the base part's own frame/], ['part:+x', /direction in the base part's own frame/], ['base:+x+x', /direction in the base part's own frame/], [3, /direction in the base part's own frame/]] as const) {
    const bad = refused(corner([{ part: { name: 'M3 nut', side }, how: 'place' }]));
    assert.ok(bad.some(m => why.test(m)), `${String(side)}: ${bad.join('\n')}`);
  }
  const onOcc = refused(corner([{ part: { occ: ['nutA0'], side: 'base:+x' }, how: 'place' }]));
  assert.ok(onOcc.some(m => /side filters a name selector/.test(m)), onOcc.join('\n'));
  const alone = refused(corner([{ part: { side: 'base:+x' }, how: 'place' }]));
  assert.ok(alone.some(m => /names parts in exactly one way/.test(m)), alone.join('\n'));
  assert.deepEqual(refused(corner([{ part: nut('base:-0.731,-0.682,0'), how: 'place' }])), []);
});

test('side keeps each survivor on the instance it binds to without side: dropping a neighbour never rebinds it', () => {
  // The review reproduction: corner A at x=0, mirrored corner B at x=100. The nut at x=-20 is connected to A and the
  // nut at x=60 to it, so both bind to A, though x=60 is nearer B. On A's +x side only x=60 lies, and it stays on A
  // (binding only the survivors would move it to B, whose own +x side it is also on).
  const project = projectOf([
    { id: 'cornerA', name: 'corner', at: [0, 0, 0], size: [30, 30, 30], rot: IDENTITY },
    { id: 'cornerB', name: 'corner', at: [100, 0, 0], size: [30, 30, 30], rot: MIRRORED },
    { id: 'west', name: 'M3 nut', at: [-20, 0, 0], size: [2.4, 5.5, 5.5], rot: IDENTITY },
    { id: 'east', name: 'M3 nut', at: [60, 0, 0], size: [2.4, 5.5, 5.5], rot: IDENTITY },
    // B's own nut, on its +x side (world -x of B), so neither corner is left without work.
    { id: 'inner', name: 'M3 nut', at: [85, 0, 0], size: [2.4, 5.5, 5.5], rot: MIRRORED },
  ], [['west', 'cornerA'], ['east', 'west']]);
  const bound = (side?: string): Record<string, string[]> => {
    const model = build([corner([{ part: nut(side), how: { kind: 'place', dir: 'base:+x', distance: 20 } }])], project);
    assert.deepEqual(errorCodes(model), []);
    return Object.fromEntries(got(at(model.samples, 0).nodes, 'nuts').instances.map(inst => [inst.origin[0] ?? '', inst.arrivals.flatMap(a => a.occ)]));
  };
  assert.deepEqual(bound(), { cornerA: ['west', 'east'], cornerB: ['inner'] }, 'without side both nuts bind to A');
  assert.deepEqual(bound('base:+x'), { cornerA: ['east'], cornerB: ['inner'] }, 'with side the survivor stays on A');
});

test('a tool keeps the stand-ins for the parts on its side of each instance', () => {
  const model = build([{ id: 'nuts', verb: 'tool', chapter: 'Corners', base: { part: { name: 'corner' } }, inputs: [{ part: nut('base:+x'), how: { kind: 'place', dir: 'base:+x', distance: 20 } }] }]);
  assert.deepEqual(errorCodes(model), []);
  const node = got(at(model.samples, 0).nodes, 'nuts');
  const standIns = Object.fromEntries(node.instances.map(inst => [inst.origin[0] ?? '', inst.arrivals.flatMap(a => a.occ.map(id => pocketOf(id.slice(0, 5))))]));
  assert.deepEqual(standIns, { cornerA: ['Apx'], cornerB: ['Bpx'] });
  const empty = build([{ id: 'nuts', verb: 'tool', chapter: 'Corners', base: { part: { name: 'corner' } }, inputs: [{ part: nut('base:-z'), how: { kind: 'place', dir: 'base:-z', distance: 20 } }] }]);
  assert.ok(all(empty).some(p => p.code === 'FILTER_EMPTY'), JSON.stringify(all(empty)));
});
