// Imported donors moved in their own scenes: the stock unit of every admitted corner given together, each placed by its
// own registration, so each is one rigid body. A move in the unit takes every body in its own frame at once (a pulley
// flipped on its own pivot), backed out fasteners ride the body they stand in (loosened, moved, retightened), and a given
// can wait where its approach starts until a push brings it home (stock brackets shown on their stock side first). Bodies
// moving at once are swept against each other as concurrent trains are, and a body's fastener work follows its own turn.
// Synthetic boxes stand in for CAD. No SolidCraft or OCCT worker is started.
//
// Run from the repository root (after the browser build): node --test tests/server/joins_donor_motion.test.ts
import { displacedOf, presentOf } from '../../server/joins/operations.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import { must } from '../../server/checked.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import type { Operation } from '../../server/joins/operations.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { checkOffsets, checkVisibility, gateContext } from '../../server/joins/gate.ts';
import { testing } from '../../server/joins/geometry.ts';
import type { Mat } from '../../server/numeric.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';
import { boxCenter, mul, transformBox, transformDir, transformPoint } from '../../server/joins/vec.ts';
import { matrixQuaternion } from '../../server/joins/working.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-donor-motion-'));
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
type Json = Record<string, unknown>;
interface Track { target: string; channel: string; from: number[]; to: number[]; pivot?: number[] }
interface Doc { seq: { steps: { key: string; continues?: boolean }[]; stageTimelines: Record<string, { initial: { pose: Record<string, number[]> }; segments: { stepKey: string; tracks: Track[]; bridgeBefore: { visibility: { reveal: string[]; hide: string[] } } }[] }> } }

/** A rigid placement: a quarter-turn count about +z, then a translation. */
const placement = (turns: number, at: Vec3): Mat => {
  const c = Math.round(Math.cos(turns * Math.PI / 2)), s = Math.round(Math.sin(turns * Math.PI / 2));
  return [[c, -s, 0, at[0]], [s, c, 0, at[1]], [0, 0, 1, at[2]], [0, 0, 0, 1]];
};
/** A part of a donor: its frame in the donor's own CAD, its local box, and a fastener axis (head side) if it has one. */
interface Piece { id: string; name: string; at: Vec3; local: Box; head?: Vec3 }
/** A donor: its descriptor and the registration placing it at its corner. */
interface Donor { descriptor: string; registration: Mat; pieces: Piece[] }
function occurrence(world: Mat, piece: Piece, descriptor?: string): Occurrence {
  const box = transformBox(world, piece.local);
  const head = piece.head ? transformDir(world, piece.head) : null;
  return { key: `occ|${piece.id}`, occId: piece.id, geomId: `geo_${piece.name}`, name: piece.name, path: descriptor ? [descriptor, piece.name] : [piece.name], scope: descriptor ? [descriptor] : [],
    world, box, local: piece.local, center: boxCenter(box), fastener: head ? { axis: head, head } : null, deflection: null,
    ...(descriptor ? { narration: { descriptor, source: { file: `${descriptor}.step`, sha256: '0'.repeat(64) }, path: piece.name, transform: world.flat() } } : {}) };
}
/** A design whose configurations each admit some donors (the narration seats) beside the physical parts. */
function design(physical: Piece[], donors: Donor[], configs: { label: string; donors: string[] }[]): Project {
  const occ = new Map<string, Occurrence>();
  for (const p of physical) occ.set(p.id, occurrence(placement(0, [0, 0, 0]), p));
  for (const d of donors) for (const p of d.pieces) occ.set(p.id, occurrence(mul(d.registration, placement(0, p.at)), p, d.descriptor));
  const samples: Sample[] = configs.map(c => {
    const narration = new Map(donors.filter(d => c.donors.includes(d.descriptor)).flatMap(d => d.pieces.map(p => [p.id, must(occ.get(p.id), p.id)] as const)));
    const occIds = new Set(physical.map(p => p.id));
    return { key: `cfg=${c.label}`, params: { cfg: c.label }, family: `cfg=${c.label}`, label: c.label, code: c.label, evaluation: c.label, occIds, narration, seatsHash: c.label, stored: true,
      seat: (id: string) => occIds.has(id) || narration.has(id) ? occ.get(id) : undefined };
  });
  return { dataset: 'donors', projectId: 'donors', root, occ, samples, checkSamples: new Map(samples.map(s => [s.family, s])), references: new Map(),
    space: { axes: [{ id: 'cfg', values: configs.map(c => c.label) }], dimensions: [], source: 'matrix' }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set() } as unknown as Project;
}
function graphOf(joins: Json[], steps: Json): Graph {
  const graph = emptyGraph('donors'), problems: Problem[] = [];
  graph.joins = joins.map(j => must(normalizeJoin(j, problems), 'join'));
  assert.deepEqual(problems, []);
  graph.presentation = { steps: steps as NonNullable<Graph['presentation']['steps']> };
  return graph;
}
const errorsOf = (model: GraphModel): string[] => [...model.problems, ...model.samples.flatMap(sm => sm.problems)].filter(p => !p.warning).map(p => `${p.code} ${p.join ?? ''} ${p.sample ?? ''}`);
const tracksOf = (doc: Doc, key: string): Track[] => Object.values(doc.seq.stageTimelines).flatMap(s => s.segments).filter(s => s.stepKey === key).flatMap(s => s.tracks);
const near = (got: readonly number[] | undefined, want: readonly number[], what: string): void => assert.ok(!!got && got.length === want.length && got.every((v, i) => Math.abs(v - (want[i] as number)) <= 1e-4), `${what}: ${JSON.stringify(got)} is not ${JSON.stringify(want)}`);
/** The quaternion [x, y, z, w] of a half turn about a unit axis. */
const halfTurn = (axis: Vec3): number[] => [axis[0], axis[1], axis[2], 0];
/** The same rotation: a quaternion and its negation turn alike. */
const sameTurn = (got: readonly number[] | undefined, want: readonly number[], what: string): void => {
  const close = (sign: number): boolean => !!got && got.length === 4 && got.every((v, i) => Math.abs(v - sign * (want[i] as number)) <= 1e-4);
  assert.ok(close(1) || close(-1), `${what}: ${JSON.stringify(got)} is not ${JSON.stringify(want)}`);
};
const corners: [string, number, Vec3][] = [['fl', 0, [-100, -100, 0]], ['fr', 1, [100, -100, 0]], ['rl', 3, [-100, 100, 0]], ['rr', 2, [100, 100, 0]]];
const pairs = [{ label: 'front', donors: ['fl', 'fr'] }, { label: 'rear', donors: ['rl', 'rr'] }, { label: 'both', donors: ['fl', 'fr', 'rl', 'rr'] }];
const frame: Piece = { id: 'frame', name: 'frame', at: [0, 0, -40], local: { min: [-150, -150, -50], max: [150, 150, -30] } };

test('a pulley flips on its own pivot in the stock drive of every admitted corner, all in one beat', () => {
  // Each stock drive: a housing and its pulley on the shaft along the pulley's own x. Turned a half turn about its own y
  // through the middle of the shaft, the pulley reverses on it. Front only, rear only, or both pairs are admitted.
  const drives: Donor[] = corners.map(([c, turns, at]) => ({ descriptor: `drive-${c}`, registration: placement(turns, at), pieces: [
    { id: `housing_${c}`, name: 'housing', at: [-10, 0, 0], local: { min: [-10, -10, -10], max: [10, 10, 10] } },
    { id: `pulley_${c}`, name: 'pulley', at: [0, 0, 0], local: { min: [0, -8, -8], max: [20, 8, 8] } },
  ] }));
  const project = design([frame], drives, pairs.map(p => ({ label: p.label, donors: p.donors.map(c => `drive-${c}`) })));
  const pulleys = corners.map(([c]) => `pulley_${c}`);
  const graph = graphOf([
    { id: 'frame', verb: 'given', parts: [{ occ: ['frame'] }] },
    { id: 'drives', verb: 'given', parts: corners.map(([c]) => ({ name: '*', in: [`drive-${c}`] })) },
    { id: 'flip', verb: 'actuate', chapter: 'Before you start', base: { result: 'drives' }, parts: [{ occ: pulleys }], motion: { kind: 'turn', axis: 'part:+y', pivot: { part: { occ: pulleys }, point: [10, 0, 0] }, angle: 180 } },
  ], { flip: { title: 'Flip the drive pulley' } });
  const model = buildModel(project, graph);
  assert.deepEqual(errorsOf(model), []);
  const compiled = compileGraph(model);
  assert.deepEqual([...compiled.errors, ...compiled.untitled], []);
  assert.deepEqual(compiled.steps.map(s => [s.key, s.beats]), [['js_flip', 1]], 'one displayed step of one beat');
  const doc = compiled.doc as unknown as Doc;
  const turns = tracksOf(doc, 'js_flip').filter(t => t.channel === 'rotation');
  assert.deepEqual(turns.map(t => t.target).sort(), pulleys.map(p => `occ|${p}`).sort(), 'every corner turns its own pulley, nothing else');
  for (const [c] of corners) {
    const world = must(project.occ.get(`pulley_${c}`), c).world;
    const track = must(turns.find(t => t.target === `occ|pulley_${c}`), c);
    near(track.pivot, transformPoint(world, [10, 0, 0]), `${c} pivot`);
    sameTurn(track.to, halfTurn(transformDir(world, [0, 1, 0])), `${c} half turn about its own y`);
  }
  for (const label of ['front', 'rear', 'both']) {
    const sm = must(model.samples.find(s => s.sample.label === label), label);
    const played = must(sm.states.get('js_flip'), 'flip state');
    assert.equal(played.plan.length, 1, `${label} plays one beat`);
    assert.equal(played.plan[0]?.moves.flatMap(m => m.ops).length, label === 'both' ? 4 : 2, `${label} turns each admitted pulley`);
    // Turning at once at corners far apart, no pulley's path can meet another's: nothing more to sweep.
    assert.ok((sm.operations.get('flip') ?? []).every(op => !op.concurrent), `${label}: no pulley meets another`);
  }
});

test('the stock idlers are loosened, moved their own way and retightened, their screws riding them, in one displayed step', () => {
  // Each stock idler: its body and two mounting screws through it, heads up. Moved along its own y, the front pair goes
  // one way and the rear pair, turned a half turn at its corners, the other. A spacer of the build is borrowed beside it.
  const idlers: Donor[] = corners.map(([c, turns, at]) => ({ descriptor: `idler-${c}`, registration: placement(turns, at), pieces: [
    { id: `idler_${c}`, name: 'idler', at: [0, 0, 0], local: { min: [0, 0, 0], max: [20, 20, 20] } },
    { id: `screwa_${c}`, name: 'screw', at: [5, 10, 0], local: { min: [-2.5, -2.5, 0], max: [2.5, 2.5, 25] }, head: [0, 0, 1] },
    { id: `screwb_${c}`, name: 'screw', at: [15, 10, 0], local: { min: [-2.5, -2.5, 0], max: [2.5, 2.5, 25] }, head: [0, 0, 1] },
  ] }));
  const spacer: Piece = { id: 'spacer', name: 'spacer', at: [0, 0, 0], local: { min: [-5, -5, 0], max: [5, 5, 6] } };
  const project = design([frame, spacer], idlers, pairs.map(p => ({ label: p.label, donors: p.donors.map(c => `idler-${c}`) })));
  const screws = corners.flatMap(([c]) => [`screwa_${c}`, `screwb_${c}`]);
  const joins = (parts?: Json[]): Json[] => [
    { id: 'idlers', verb: 'given', parts: corners.map(([c]) => ({ name: '*', in: [`idler-${c}`] })) },
    { id: 'loosen', verb: 'unscrew', chapter: 'Before you start', base: { result: 'idlers' }, parts: [{ occ: screws }], distance: 4,
      context: { participants: [{ id: 'spacer', source: { part: { occ: ['spacer'] } } }], reason: 'the printed spacer the idler moves across' } },
    { id: 'move', verb: 'actuate', base: { result: 'loosen' }, ...(parts ? { parts } : {}), motion: { kind: 'translate', dir: 'part:+y', through: { occ: corners.map(([c]) => `idler_${c}`) }, distance: 6 } },
    { id: 'tighten', verb: 'retighten', base: { result: 'move' }, parts: [{ occ: screws }], distance: 4 },
  ];
  const presentation = { loosen: { title: 'Move the idler' }, move: { title: 'Move the idler', continues: 'loosen' }, tighten: { title: 'Move the idler', continues: 'move' } };
  for (const parts of [undefined, corners.map(([c]) => ({ name: '*', in: [`idler-${c}`] }))]) {
    const what = parts ? 'named parts' : 'the whole unit';
    const graph = graphOf(joins(parts), presentation);
    const model = buildModel(project, graph);
    assert.deepEqual(errorsOf(model), [], what);
    const compiled = compileGraph(model);
    assert.deepEqual([...compiled.errors, ...compiled.untitled], [], what);
    const doc = compiled.doc as unknown as Doc;
    assert.deepEqual(doc.seq.steps.map(s => [s.key, s.continues ?? false]), [['js_loosen', false], ['js_move', true], ['js_tighten', true]], `${what}: three rows, one displayed step`);
    const of = (key: string, part: string): Track => must(tracksOf(doc, key).find(t => t.target === `occ|${part}` && t.channel === 'translation'), `${key} ${part}`);
    for (const [c, turns] of corners) {
      const toward = transformDir(placement(turns, [0, 0, 0]), [0, 6, 0]);
      near(of('js_move', `idler_${c}`).to, toward, `${what}: ${c} idler moves along its own y`);
      // Backed out 4 mm along its own axis, the screw rides the idler there and is driven home at the new place.
      near(of('js_loosen', `screwa_${c}`).to, [0, 0, 4], `${what}: ${c} screw backed out`);
      near(of('js_move', `screwa_${c}`).from, [0, 0, 4], `${what}: ${c} screw rides from where it stands`);
      near(of('js_move', `screwa_${c}`).to, [toward[0], toward[1], 4], `${what}: ${c} screw rides the idler`);
      near(of('js_tighten', `screwa_${c}`).from, [toward[0], toward[1], 4], `${what}: ${c} screw tightened from where it rode to`);
      near(of('js_tighten', `screwa_${c}`).to, [toward[0], toward[1], 0], `${what}: ${c} screw driven home at the new place`);
    }
    near(of('js_move', 'idler_fl').to, [0, 6, 0], `${what}: the front pair moves inward`);
    near(of('js_move', 'idler_rr').to, [0, -6, 0], `${what}: the rear pair moves the other way`);
    // The borrowed spacer is shown through the whole displayed step, so its continued rows reveal and hide nothing.
    const context = gateContext(compiled.doc, graph, { model });
    assert.deepEqual(checkVisibility(context).map(f => f.code), [], what);
    assert.deepEqual(checkOffsets(context).map(f => `${f.code} ${f.part ?? ''}`), [], `${what}: each donor is rigid on its own, its screws where it carries them`);
    const segments = Object.values(doc.seq.stageTimelines).flatMap(s => s.segments);
    for (const key of ['js_move', 'js_tighten']) {
      const bridge = must(segments.find(s => s.stepKey === key), key).bridgeBefore.visibility;
      assert.deepEqual([bridge.reveal, bridge.hide], [[], []], `${what}: ${key} keeps the scene of the step it continues`);
    }
    for (const sm of model.samples) for (const key of ['js_loosen', 'js_move', 'js_tighten']) assert.ok(sm.states.get(key)?.context?.participants.some(p => p.kind === 'occurrence' && p.sources.includes('spacer')), `${what}: ${sm.sample.label} ${key} shows the spacer`);
  }
  // An axis the through part's own frame cannot read is refused, and nothing is played for it.
  const bad = buildModel(project, graphOf(joins().map(j => j['id'] === 'move' ? { ...j, motion: { kind: 'translate', dir: 'part:banana', through: { occ: corners.map(([c]) => `idler_${c}`) }, distance: 6 } } : j), presentation));
  assert.ok(errorsOf(bad).some(e => e.startsWith('BAD_DIRECTION move')), errorsOf(bad).join('\n'));
  for (const sm of bad.samples) assert.deepEqual(sm.nodes.get('move')?.instances.flatMap(inst => inst.arrivals), [], `${sm.sample.label}: no move of nothing`);
});

test('a donor body turned in its own frame has its fasteners worked along its own turn, and they keep it', () => {
  // Two stock blocks registered a quarter turn apart about z, each with a screw standing up in it. Each block turns a
  // quarter turn about its own x (the first about the world x, the second about the world y), so each screw now points
  // its own way: backed out along it, it keeps its block's turn, and is driven home where it stood.
  const blocks: Donor[] = ([['p', 0, -100], ['q', 1, 100]] as const).map(([c, turns, x]) => ({ descriptor: `block-${c}`, registration: placement(turns, [x, 0, 0]), pieces: [
    { id: `block_${c}`, name: 'block', at: [0, 0, 0], local: { min: [-10, -10, -10], max: [10, 10, 10] } },
    { id: `screw_${c}`, name: 'screw', at: [0, 0, 10], local: { min: [-2, -2, -8], max: [2, 2, 2] }, head: [0, 0, 1] },
  ] }));
  const project = design([frame], blocks, [{ label: 'both', donors: ['block-p', 'block-q'] }]);
  const screws = ['screw_p', 'screw_q'];
  const graph = graphOf([
    { id: 'frame', verb: 'given', parts: [{ occ: ['frame'] }] },
    { id: 'blocks', verb: 'given', parts: [{ name: '*', in: ['block-p'] }, { name: '*', in: ['block-q'] }] },
    { id: 'turn', verb: 'actuate', chapter: 'Before you start', base: { result: 'blocks' }, motion: { kind: 'turn', axis: 'part:+x', pivot: { part: { occ: ['block_p', 'block_q'] }, point: [0, 0, 0] }, angle: 90 } },
    { id: 'loosen', verb: 'unscrew', base: { result: 'turn' }, parts: [{ occ: screws }], distance: 4 },
    { id: 'tighten', verb: 'retighten', base: { result: 'loosen' }, parts: [{ occ: screws }], distance: 4 },
  ], { turn: { title: 'Turn the blocks' }, loosen: { title: 'Loosen the screws' }, tighten: { title: 'Tighten the screws' } });
  const model = buildModel(project, graph);
  assert.deepEqual(errorsOf(model), []);
  const compiled = compileGraph(model);
  assert.deepEqual([...compiled.errors, ...compiled.untitled], []);
  const doc = compiled.doc as unknown as Doc;
  const of = (key: string, part: string, channel: string): Track => must(tracksOf(doc, key).find(t => t.target === `occ|${part}` && t.channel === channel), `${key} ${part} ${channel}`);
  // Turned about the world x, the first screw points along -y; turned about the world y, the second along +x.
  const out: Record<string, Vec3> = { screw_p: [0, -4, 0], screw_q: [4, 0, 0] };
  const turned: Record<string, Vec3> = { screw_p: [1, 0, 0], screw_q: [0, 1, 0] };
  const quarter = (axis: Vec3): number[] => [axis[0] * Math.SQRT1_2, axis[1] * Math.SQRT1_2, axis[2] * Math.SQRT1_2, Math.SQRT1_2];
  for (const p of screws) {
    near(of('js_loosen', p, 'translation').to, must(out[p], p), `${p} backed out along its own turned axis`);
    near(of('js_tighten', p, 'translation').from, must(out[p], p), `${p} tightened from where it stands`);
    near(of('js_tighten', p, 'translation').to, [0, 0, 0], `${p} driven home`);
    for (const key of ['js_loosen', 'js_tighten']) {
      const turn = of(key, p, 'rotation');
      sameTurn(turn.from, quarter(must(turned[p], p)), `${key} ${p} keeps its block's turn`);
      sameTurn(turn.to, quarter(must(turned[p], p)), `${key} ${p} keeps its block's turn`);
    }
  }
  const sm = must(model.samples[0], 'sample');
  for (const p of screws) near(transformDir(must(sm.rotationsAfter?.get('tighten')?.get(p), `${p} turn`).matrix, [0, 0, 1]), must(out[p], p).map(v => v / 4), `${p} still turned with its block`);
  // A working frame turns every body of the given alike: both screws back out along its turn of their axis.
  const framed = buildModel(project, graphOf([
    { id: 'blocks', verb: 'given', parts: [{ name: '*', in: ['block-p'] }, { name: '*', in: ['block-q'] }], workingFrame: { axis: '+x', angle: 90, pivot: { part: { occ: ['block_p'] }, at: [0.5, 0.5, 0.5] } } },
    { id: 'loosen', verb: 'unscrew', chapter: 'Before you start', base: { result: 'blocks' }, parts: [{ occ: screws }], distance: 4 },
  ], { loosen: { title: 'Loosen the screws' } }));
  assert.deepEqual(errorsOf(framed), []);
  for (const p of screws) near(tracksOf(compileGraph(framed).doc as unknown as Doc, 'js_loosen').find(t => t.target === `occ|${p}` && t.channel === 'translation')?.to, [0, -4, 0], `${p} backed out along the working frame's turn`);
});

test('the stock brackets are shown on their stock sides, then go home to the seats they are registered at one after the other', () => {
  // The two handed brackets are registered where they are fitted, each on the other's stock side. A half turn about the
  // rear centre is their stock arrangement: each waits in front of the other's seat, turned on its own centre, the left
  // nearer than the right. A push carries the left across in front of the right, levels it in front of its own seat and
  // slides it in. Then the right goes home the same way, where nothing stands in its way any more.
  const brackets: Donor[] = [['left', 22], ['right', -22]].map(([side, x]) => ({ descriptor: `bracket-${side}`, registration: placement(0, [x as number, 0, 0]), pieces: [
    { id: `bracket_${side}`, name: `bracket ${side}`, at: [0, 0, 0], local: { min: [-12, -5, 0], max: [12, 5, 10] } },
  ] }));
  const project = design([frame], brackets, [{ label: 'rear', donors: ['bracket-left', 'bracket-right'] }]);
  const both = ['bracket_left', 'bracket_right'];
  const rock = (side: string): Json => ({ axis: '+z', pivot: { part: { occ: [`bracket_${side}`] }, point: [0, 0, 0] }, angle: 180, slideIn: true });
  const ahead = (side: string, distance: number): Json => ({ part: { occ: [`bracket_${side}`] }, how: { kind: 'path', via: [[{ dir: 'inward', distance: 44 }, { dir: '-y', distance }], [{ dir: '-y', distance }]], rock: rock(side) } });
  const given = (how: unknown): Json => ({ id: 'brackets', verb: 'given', parts: [{ name: '*', in: ['bracket-left'] }, { name: '*', in: ['bracket-right'] }], how });
  const pushes: Json[] = [
    { id: 'left', verb: 'push', chapter: 'Before you start', base: { result: 'brackets' }, parts: [{ occ: ['bracket_left'] }] },
    { id: 'right', verb: 'push', base: { result: 'left' }, parts: [{ occ: ['bracket_right'] }] },
  ];
  const steps = { left: { title: 'Reverse the rear brackets' }, right: { title: 'Reverse the rear brackets', continues: 'left' } };
  const graph = graphOf([given([ahead('left', 30), ahead('right', 60)]), ...pushes], steps);
  const model = buildModel(project, graph);
  assert.deepEqual(errorsOf(model), []);
  const compiled = compileGraph(model);
  assert.deepEqual([...compiled.errors, ...compiled.untitled], []);
  const doc = compiled.doc as unknown as Doc;
  assert.deepEqual(doc.seq.steps.map(s => [s.key, s.continues ?? false]), [['js_left', false], ['js_left_b2', true], ['js_left_b3', true], ['js_right', true], ['js_right_b2', true], ['js_right_b3', true]], 'one displayed step: each carried across, levelled and slid in, one after the other');
  const initial = must(Object.values(doc.seq.stageTimelines)[0], 'stage').initial.pose;
  near(initial['occ|bracket_left'], [-44, -30, 0], 'the left bracket starts in front of the right seat, its stock side');
  near(initial['occ|bracket_right'], [44, -60, 0], 'the right bracket starts further in front of the left seat, its stock side');
  const first = tracksOf(doc, 'js_left');
  sameTurn(must(first.find(t => t.target === 'occ|bracket_left' && t.channel === 'rotation'), 'carried turned').from, halfTurn([0, 0, 1]), 'shown turned round, as stock');
  near(must(first.find(t => t.target === 'occ|bracket_left' && t.channel === 'translation'), 'across').to, [0, -30, 0], 'carried across in front of its own seat');
  // The right bracket keeps its stock turn where it waits while the left goes home past it.
  for (const key of ['js_left', 'js_left_b2', 'js_left_b3']) {
    const held = must(tracksOf(doc, key).find(t => t.target === 'occ|bracket_right' && t.channel === 'rotation'), `${key} holds the right bracket`);
    sameTurn(held.from, halfTurn([0, 0, 1]), `${key}: the right bracket is shown turned as stock`);
    sameTurn(held.to, halfTurn([0, 0, 1]), `${key}: the right bracket stays turned as stock`);
  }
  near(must(tracksOf(doc, 'js_left_b3').find(t => t.target === 'occ|bracket_left' && t.channel === 'translation'), 'left in').to, [0, 0, 0], 'the left bracket slides into its registered seat');
  near(must(tracksOf(doc, 'js_right_b3').find(t => t.target === 'occ|bracket_right' && t.channel === 'translation'), 'right in').to, [0, 0, 0], 'the right bracket slides into its registered seat');
  const context = gateContext(compiled.doc, graph, { model });
  assert.deepEqual([...checkOffsets(context), ...checkVisibility(context)].map(f => `${f.code} ${f.part ?? ''}`), []);
  // Each goes home past the other standing where it is, turned as it is: the sweep meets it there.
  const sm = must(model.samples[0], 'sample');
  const left = must(sm.operations.get('left')?.find(op => op.movers.includes('bracket_left')), 'left push');
  assert.ok(presentOf(left).includes('bracket_right'), presentOf(left).join(','));
  near(new Map(displacedOf(left)).get('bracket_right'), [44, -60, 0], 'the right bracket stands where it waits');
  sameTurn(matrixQuaternion(must(left.rotations?.get('bracket_right'), 'waiting turn').matrix), halfTurn([0, 0, 1]), 'turned as it waits');
  assert.ok(presentOf(must(sm.operations.get('right')?.find(op => op.movers.includes('bracket_right')), 'right push')).includes('bracket_left'));
  for (const p of both) assert.equal(sm.rotationsAfter?.get('right')?.get(p), undefined, `${p} levelled in its seat`);

  // Moving at once, bodies are swept against each other as concurrent trains are. Two carried across each other turned
  // (on ways of their own, or the same way) could meet while both turn: their clearance cannot be swept, so it is refused.
  const swap = { id: 'swap', verb: 'push', chapter: 'Before you start', base: { result: 'brackets' }, parts: [{ occ: both }] };
  const crossing = (side: string, aside: string): Json => ({ part: { occ: [`bracket_${side}`] }, how: { kind: 'path',
    via: [[{ dir: 'inward', distance: 44 }], [{ dir: 'inward', distance: 44 }, { dir: '+z', distance: 30 }], [{ dir: 'inward', distance: 22 }, { dir: '+z', distance: 30 }, { dir: aside, distance: 30 }], [{ dir: '+z', distance: 30 }]], rock: rock(side) } });
  const shared = { kind: 'path', via: [[{ dir: 'inward', distance: 44 }], [{ dir: 'inward', distance: 44 }, { dir: '+z', distance: 30 }], [{ dir: '+z', distance: 30 }]], rock: { axis: '+z', pivot: { part: { occ: both }, point: [0, 0, 0] }, angle: 180, slideIn: true } };
  for (const how of [[crossing('left', '+y'), crossing('right', '-y')], shared]) {
    const refused = buildModel(project, graphOf([given(how), swap], { swap: { title: 'Reverse the rear brackets' } }));
    assert.ok(refused.samples.some(sm => sm.problems.some(p => p.code === 'CONCURRENT_PATHS_MEET' && p.join === 'swap')), errorsOf(refused).join('\n'));
  }
  // Two slid straight across each other level (no turn) are swept relative to each other, over the schedule they play.
  const level = buildModel(project, graphOf([given({ kind: 'place', dir: 'inward', distance: 44 }), swap], { swap: { title: 'Reverse the rear brackets' } }));
  assert.deepEqual(errorsOf(level), []);
  const slid = must(level.samples[0]?.operations.get('swap'), 'slid');
  assert.ok(slid.some(op => op.concurrent?.some(c => c.movers.some(p => both.includes(p) && !op.movers.includes(p)) && c.phases.length > 0)), 'each is swept against the other moving at once');
  // A body two approaches name is refused, and a body that is home is not pushed again.
  const twice = buildModel(project, graphOf([given([ahead('left', 30), { ...ahead('right', 60), part: { occ: both } }]), ...pushes], steps));
  assert.ok(twice.samples.some(sm => sm.problems.some(p => p.code === 'APPROACH_AMBIGUOUS' && p.join === 'brackets')), errorsOf(twice).join('\n'));
  const again = buildModel(project, graphOf([...graph.joins.map(j => ({ ...j })), { id: 'again', verb: 'push', base: { result: 'right' }, parts: [{ occ: both }] }], { ...steps, again: { title: 'Again' } }));
  assert.ok(again.samples.some(sm => sm.problems.some(p => p.code === 'NOT_SHORT' && p.join === 'again')), errorsOf(again).join('\n'));
});

test('a body whose way home is done stands where it finished while another of its window goes on', () => {
  // Two 4 mm cubes are registered 40 mm apart. The first waits 20 mm out and goes home in one leg. The second goes round
  // the first's seat, through it, and home in three. While the second still moves, the first stands seated: the second's
  // later legs are swept against it there, turned as it finished.
  const cubes: Donor[] = [['first', -20], ['second', 20]].map(([name, x]) => ({ descriptor: `cube-${name}`, registration: placement(0, [x as number, 0, 0]), pieces: [
    { id: `cube_${name}`, name: `cube ${name}`, at: [0, 0, 0], local: { min: [-2, -2, -2], max: [2, 2, 2] } },
  ] }));
  const project = design([], cubes, [{ label: 'both', donors: ['cube-first', 'cube-second'] }]);
  const round = { kind: 'path', via: [[{ dir: '+y', distance: 40 }], [{ dir: '-x', distance: 40 }, { dir: '+y', distance: 40 }], [{ dir: '-x', distance: 40 }, { dir: '-y', distance: 40 }]] };
  const graphFor = (first: Json, order: string[]): Graph => graphOf([
    { id: 'cubes', verb: 'given', parts: order.map(name => ({ name: '*', in: [`cube-${name}`] })), how: [{ part: { occ: ['cube_first'] }, how: first }, { part: { occ: ['cube_second'] }, how: round }] },
    { id: 'home', verb: 'push', chapter: 'Before you start', base: { result: 'cubes' }, parts: [{ occ: order.map(name => `cube_${name}`) }] },
  ], { home: { title: 'Bring the cubes home' } });
  const against = (model: GraphModel): { op: Operation; entries: NonNullable<Operation['concurrent']> } => {
    const op = must(model.samples[0]?.operations.get('home')?.find(o => o.movers.includes('cube_second')), 'the second cube\'s push');
    return { op, entries: (op.concurrent ?? []).filter(c => c.movers.includes('cube_first')) };
  };
  const model = buildModel(project, graphFor({ kind: 'place', dir: '+y', distance: 20 }, ['first', 'second']));
  assert.deepEqual(errorsOf(model), []);
  const { op, entries } = against(model);
  assert.equal(entries.length, 1, 'only the second cube\'s later legs meet the first, seated');
  const held = must(entries[0], 'held');
  near(new Map(held.displaced).get('cube_first'), [0, 0, 0], 'the first cube stands seated where it finished');
  const points = held.phases.flatMap(ph => [ph.from.offset, ph.to.offset]);
  for (const at of [[-40, 40, 0], [-40, -40, 0]]) assert.ok(points.some(v => v.every((x, i) => Math.abs(x - (at[i] as number)) <= 1e-6)), `the second cube's later legs pass ${JSON.stringify(at)}`);
  const pieces = testing.piecesOf(op).filter(piece => presentOf(piece.op).includes('cube_first'));
  assert.equal(pieces.length, 1, 'the sweep producer sweeps the second cube against the first, seated');
  near(new Map(displacedOf(must(pieces[0], 'piece').op)).get('cube_first'), [0, 0, 0], 'swept against it seated');
  // Waiting turned a quarter turn and levelled on its way home, the first cube is met levelled: both while they move at
  // once and after it is home, though the second cube's own rotation state still holds it as it waited.
  const quarter = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
  const turned = buildModel(project, graphFor({ kind: 'place', dir: '+y', distance: 20, rock: { axis: '+z', pivot: { part: { occ: ['cube_first'] }, point: [0, 0, 0] }, angle: 90, slideIn: true } }, ['second', 'first']));
  assert.deepEqual(errorsOf(turned), []);
  const second = against(turned);
  sameTurn(matrixQuaternion(must(second.op.rotations?.get('cube_first'), 'waiting turn').matrix), quarter, 'the second cube\'s own state holds the first as it waited');
  assert.equal(second.entries.length, 2, 'met once while both move, once while the first stands seated');
  for (const entry of second.entries) sameTurn(matrixQuaternion(must(entry.rotations?.get('cube_first'), 'levelled').matrix), [0, 0, 0, 1], 'met levelled');
  for (const piece of testing.piecesOf(second.op).filter(piece => presentOf(piece.op).includes('cube_first'))) sameTurn(matrixQuaternion(must(piece.op.rotations?.get('cube_first'), 'swept turn').matrix), [0, 0, 0, 1], 'swept levelled');
});

test('bodies turning at once are refused where a turn carried away from its seat could meet the other', () => {
  // A 20 mm rod waits 10 mm out from its seat, and a 1 mm cube is registered beside where the rod waits. Turned a quarter
  // turn at once, each about its own centre, the rod sweeps through the cube halfway (at 45 degrees its end is at the
  // cube's centre), although the two are apart where they start and where they finish. Their clearance cannot be swept
  // while both turn, so the move is refused. Turned at its seat, the rod never reaches the cube: nothing to refuse.
  const pieces = (id: string, half: Vec3): Piece[] => [{ id, name: id, at: [0, 0, 0], local: { min: [-half[0], -half[1], -half[2]], max: half } }];
  const parts: Donor[] = [{ descriptor: 'rod', registration: placement(0, [0, 0, 0]), pieces: pieces('rod', [0.1, 10, 0.1]) }, { descriptor: 'cube', registration: placement(0, [17, -7, 0]), pieces: pieces('cube', [0.5, 0.5, 0.5]) }];
  const project = design([], parts, [{ label: 'both', donors: ['rod', 'cube'] }]);
  const graphFor = (out: number): Graph => graphOf([
    { id: 'parts', verb: 'given', parts: [{ name: '*', in: ['rod'] }, { name: '*', in: ['cube'] }], ...(out ? { how: [{ part: { occ: ['rod'] }, how: { kind: 'place', dir: '+x', distance: out } }] } : {}) },
    { id: 'turn', verb: 'actuate', chapter: 'Before you start', base: { result: 'parts' }, parts: [{ occ: ['rod', 'cube'] }], motion: { kind: 'turn', axis: '+z', pivot: { part: { occ: ['rod', 'cube'] }, point: [0, 0, 0] }, angle: 90 } },
  ], { turn: { title: 'Turn the rod and the cube' } });
  const carried = buildModel(project, graphFor(10));
  assert.ok(carried.samples.some(sm => sm.problems.some(p => p.code === 'CONCURRENT_PATHS_MEET' && p.join === 'turn')), errorsOf(carried).join('\n'));
  const atSeat = buildModel(project, graphFor(0));
  assert.deepEqual(errorsOf(atSeat), []);
  assert.ok((atSeat.samples[0]?.operations.get('turn') ?? []).every(op => !op.concurrent), 'turned at its seat, the rod never meets the cube');
});

test('a straight actuate reads part: in the frame of one through part of each body, and a given waits only at an authored start', () => {
  const problems: Problem[] = [];
  normalizeJoin({ id: 'a', verb: 'actuate', base: { result: 'x' }, motion: { kind: 'translate', dir: 'part:+x', distance: 6 } }, problems);
  normalizeJoin({ id: 'b', verb: 'actuate', base: { result: 'x' }, motion: { kind: 'translate', dir: '+x', distance: 6, through: { occ: ['p'] } } }, problems);
  normalizeJoin({ id: 'c', verb: 'given', parts: [{ occ: ['p'] }], how: { kind: 'place', dir: '+z' } }, problems);
  normalizeJoin({ id: 'd', verb: 'given', parts: [{ occ: ['p'] }], how: { kind: 'screw' } }, problems);
  normalizeJoin({ id: 'e', verb: 'join', base: { part: { occ: ['p'] } }, inputs: [{ part: { occ: ['q'] }, how: 'place' }], how: { kind: 'place', dir: '+z', distance: 5 } }, problems);
  normalizeJoin({ id: 'f', verb: 'join', base: { part: { occ: ['p'] } }, inputs: [{ part: { occ: ['q'] }, how: 'place' }], context: { participants: [{ id: 'v', source: { part: { occ: ['r'] } } }], reason: 'beside' } }, problems);
  normalizeJoin({ id: 'g', verb: 'given', parts: [{ occ: ['p'] }], how: [] }, problems);
  normalizeJoin({ id: 'h', verb: 'given', parts: [{ occ: ['p'] }], how: [{ part: { occ: ['p'] }, how: { kind: 'place', dir: '+z', distance: 5 }, spare: 1 }] }, problems);
  normalizeJoin({ id: 'i', verb: 'given', parts: [{ occ: ['p'] }], workingFrame: { axis: '+z', angle: 0, pivot: { part: { occ: ['p'] }, at: [0.5, 0.5, 0.5] } }, how: { kind: 'place', dir: '+z', distance: 5 } }, problems);
  assert.deepEqual(problems.map(p => p.join), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']);
  const listed: Problem[] = [];
  assert.equal((normalizeJoin({ id: 'j', verb: 'given', parts: [{ occ: ['p'] }], how: [{ part: { occ: ['p'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] }, listed)?.how as unknown[]).length, 1);
  assert.deepEqual(listed, [], 'each body can name its own approach');
  const ok: Problem[] = [];
  for (const verb of ['actuate', 'unscrew', 'retighten', 'push']) normalizeJoin({ id: verb, verb, base: { result: 'x' }, ...(verb === 'actuate' ? { motion: { kind: 'translate', dir: '+x', distance: 6 } } : { parts: [{ occ: ['p'] }] }), context: { participants: [{ id: 'v', source: { part: { occ: ['r'] } } }], reason: 'beside' } }, ok);
  assert.deepEqual(ok, [], 'a move in a unit can show context beside it');
});

test('a kept check serves no model whose steps continue other steps than the graph says', async () => {
  // The context a step shows carries on through the step continuing it (guide.ts stepStates): an edit of continues alone
  // changes what the model's steps show, so the check kept from before it cannot answer for it.
  const { checkGraph } = await import('../../server/joins/api.ts');
  const screws = corners.flatMap(([c]) => [`screwa_${c}`, `screwb_${c}`]);
  const project = design([frame, { id: 'spacer', name: 'spacer', at: [0, 0, 0], local: { min: [-5, -5, 0], max: [5, 5, 6] } }], corners.map(([c, turns, at]) => ({ descriptor: `idler-${c}`, registration: placement(turns, at), pieces: [
    { id: `idler_${c}`, name: 'idler', at: [0, 0, 0], local: { min: [0, 0, 0], max: [20, 20, 20] } },
    { id: `screwa_${c}`, name: 'screw', at: [5, 10, 0], local: { min: [-2.5, -2.5, 0], max: [2.5, 2.5, 25] }, head: [0, 0, 1] },
    { id: `screwb_${c}`, name: 'screw', at: [15, 10, 0], local: { min: [-2.5, -2.5, 0], max: [2.5, 2.5, 25] }, head: [0, 0, 1] },
  ] })), pairs.map(p => ({ label: p.label, donors: p.donors.map(c => `idler-${c}`) })));
  const joins = [
    { id: 'idlers', verb: 'given', parts: corners.map(([c]) => ({ name: '*', in: [`idler-${c}`] })) },
    { id: 'loosen', verb: 'unscrew', chapter: 'Before you start', base: { result: 'idlers' }, parts: [{ occ: screws }], distance: 4,
      context: { participants: [{ id: 'spacer', source: { part: { occ: ['spacer'] } } }], reason: 'the printed spacer the idler moves across' } },
    { id: 'move', verb: 'actuate', base: { result: 'loosen' }, motion: { kind: 'translate', dir: 'part:+y', through: { occ: corners.map(([c]) => `idler_${c}`) }, distance: 6 } },
  ];
  const shows = (model: GraphModel): boolean[] => model.samples.map(sm => !!sm.states.get('js_move')?.context);
  const continued = graphOf(joins, { loosen: { title: 'Move the idler' }, move: { title: 'Move the idler', continues: 'loosen' } });
  const alone = graphOf(joins, { loosen: { title: 'Move the idler' }, move: { title: 'Move the idler' } });
  assert.deepEqual([shows(buildModel(project, continued)), shows(buildModel(project, alone))], [[true, true, true], [false, false, false]], 'continues alone decides it');
  assert.deepEqual(shows(checkGraph(project, continued).model), [true, true, true]);
  assert.deepEqual(shows(checkGraph(project, alone).model), [false, false, false], 'the check after the edit is the edited graph\'s');
});
