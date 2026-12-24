// Units brought in from another printer, each placed at its corner by its own registration, so each is one rigid body: a
// move takes every body in its own frame at once, loosened screws ride the body they stand in, a body waits where its
// approach starts until it is pushed home, and bodies that move at once are checked against each other.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BuildPage, PartState } from '../../core/guide.ts';
import { must } from '../../server/checked.ts';
import { checkGraph } from '../../server/joins/check.ts';
import { testing } from '../../server/joins/geometry.ts';
import { normalizeJoin, type Problem } from '../../server/joins/model.ts';
import { displacedOf, presentOf, type Operation } from '../../server/joins/operations.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import { type Box, boxCenter, mul, transformBox, transformDir, transformPoint, type Vec3 } from '../../server/joins/vec.ts';
import { matrixQuaternion } from '../../server/joins/working.ts';
import type { Mat } from '../../server/numeric.ts';
import { bare, blocking, graphOf, type Json, modelOf, movedBy, pageOf, place, played, root, sampleOf } from './joins_boxes.support.ts';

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
  return { dataset: 'boxes', projectId: 'boxes', root, occ, samples, checkSamples: new Map(samples.map(s => [s.family, s])), references: new Map(),
    space: { axes: [{ id: 'cfg', values: configs.map(c => c.label) }], dimensions: [], source: 'matrix' }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', background: new Set() } as unknown as Project;
}
const near = (got: readonly number[] | undefined, want: readonly number[], what: string): void => assert.ok(!!got && got.length === want.length && got.every((v, i) => Math.abs(v - (want[i] as number)) <= 1e-4), `${what}: ${JSON.stringify(got)} is not ${JSON.stringify(want)}`);
/** A turn about a unit axis, in degrees, as the quaternion [x, y, z, w]. */
const about = (axis: Vec3, degrees: number): number[] => { const half = degrees * Math.PI / 360; return [...axis.map(v => v * Math.sin(half)), Math.cos(half)]; };
/** The same rotation: a quaternion and its negation turn alike. */
const sameTurn = (got: readonly number[] | null | undefined, want: readonly number[], what: string): void => {
  const close = (sign: number): boolean => (got ?? [0, 0, 0, 1]).every((v, i) => Math.abs(v - sign * (want[i] as number)) <= 1e-4);
  assert.ok(close(1) || close(-1), `${what}: ${JSON.stringify(got)} is not ${JSON.stringify(want)}`);
};
const Z: Vec3 = [0, 0, 1], quaternion = (op: { rotations?: ReadonlyMap<string, { matrix: Mat }> | undefined }, part: string): number[] => matrixQuaternion(must(op.rotations?.get(part), `the turn of ${part}`).matrix);
const start = (page: BuildPage, part: string): PartState => page.start(`occ|${part}`), end = (page: BuildPage, part: string): PartState => page.end(`occ|${part}`);
const corners: [string, number, Vec3][] = [['fl', 0, [-100, -100, 0]], ['fr', 1, [100, -100, 0]], ['rl', 3, [-100, 100, 0]], ['rr', 2, [100, 100, 0]]];
const frame: Piece = { id: 'frame', name: 'frame', at: [0, 0, -40], local: { min: [-150, -150, -50], max: [150, 150, -30] } };
/** The same unit at every corner, in builds that have the front pair, the rear pair or both. */
function atCorners(physical: Piece[], pieces: (corner: string) => Piece[]): Project {
  return design([frame, ...physical], corners.map(([c, turns, at]) => ({ descriptor: `unit-${c}`, registration: placement(turns, at), pieces: pieces(c) })), [['front', ['fl', 'fr']], ['rear', ['rl', 'rr']], ['both', ['fl', 'fr', 'rl', 'rr']]].map(([label, own]) => ({ label: label as string, donors: (own as string[]).map(c => `unit-${c}`) })));
}
const units: Json = { id: 'units', verb: 'given', parts: corners.map(([c]) => ({ name: '*', in: [`unit-${c}`] })) }, FIRST = { chapter: 'Before you start' };
const here = (label: string): typeof corners => corners.filter(([c]) => label === 'both' || c.startsWith(label === 'front' ? 'f' : 'r'));

test('a pulley flips on its own pivot in the unit of every corner a build has, all at once', () => {
  const project = atCorners([], c => [{ id: `housing_${c}`, name: 'housing', at: [-10, 0, 0], local: { min: [-10, -10, -10], max: [10, 10, 10] } }, { id: `pulley_${c}`, name: 'pulley', at: [0, 0, 0], local: { min: [0, -8, -8], max: [20, 8, 8] } }]), pulleys = corners.map(([c]) => `pulley_${c}`);
  const model = modelOf(project, [units, { id: 'flip', verb: 'actuate', ...FIRST, base: { result: 'units' }, parts: [{ occ: pulleys }], motion: { kind: 'turn', axis: 'part:+y', pivot: { part: { occ: pulleys }, point: [10, 0, 0] }, angle: 180 } }]);
  for (const label of ['front', 'rear', 'both']) {
    const guide = played(model, label), page = pageOf(guide, 'js_flip');
    assert.deepEqual(movedBy(guide), [[bare(here(label).map(([c]) => `pulley_${c}`)).join(' ')]], 'its own pulleys and nothing else, in one page');
    for (const [c] of here(label)) {
      const { world } = must(project.occ.get(`pulley_${c}`), c);
      near(end(page, `pulley_${c}`).about, transformPoint(world, [10, 0, 0]), `${c} pivot`);
      sameTurn(end(page, `pulley_${c}`).turn, about(transformDir(world, [0, 1, 0]), 180), `${c} turns about its own y`);
    }
    assert.ok((sampleOf(model, label).operations.get('flip') ?? []).every(op => !op.concurrent), 'far apart, no pulley meets another');
  }
});

// An idler at every corner with two screws through it, and a spacer of the build borrowed beside it.
const idlers = atCorners([{ id: 'spacer', name: 'spacer', at: [0, 0, 0], local: { min: [-5, -5, 0], max: [5, 5, 6] } }], c => [{ id: `idler_${c}`, name: 'idler', at: [0, 0, 0], local: { min: [0, 0, 0], max: [20, 20, 20] } }, ...['a', 'b'].map((s, i): Piece => ({ id: `screw${s}_${c}`, name: 'screw', at: [5 + 10 * i, 10, 0], local: { min: [-2.5, -2.5, 0], max: [2.5, 2.5, 25] }, head: Z }))]);
const screws = [{ occ: corners.flatMap(([c]) => [`screwa_${c}`, `screwb_${c}`]) }], bodies = { occ: corners.map(([c]) => `idler_${c}`) };
const loosen: Json = { id: 'loosen', verb: 'unscrew', ...FIRST, base: { result: 'units' }, parts: screws, distance: 4, context: { participants: [{ id: 'spacer', source: { part: { occ: ['spacer'] } } }], reason: 'the printed spacer the idler moves across' } };
const move = (more: Json = {}, dir = 'part:+y'): Json => ({ id: 'move', verb: 'actuate', base: { result: 'loosen' }, motion: { kind: 'translate', dir, through: bodies, distance: 6 }, ...more });
const goesOn = { move: { continues: 'loosen' }, tighten: { continues: 'move' } };

test('idlers are loosened, moved each its own way and tightened, their screws riding them, in one displayed step', () => {
  const tighten: Json = { id: 'tighten', verb: 'retighten', base: { result: 'move' }, parts: screws, distance: 4 };
  for (const parts of [{}, { parts: units['parts'] }]) {
    const model = modelOf(idlers, [units, loosen, move(parts), tighten], goesOn);
    for (const label of ['front', 'rear', 'both']) {
      const guide = played(model, label), [out, across, home] = guide.pages as [BuildPage, BuildPage, BuildPage];
      assert.deepEqual(guide.pages.map(page => [page.id, page.follows]), [['js_loosen', false], ['js_move', true], ['js_tighten', true]]);
      for (const [c, turns] of here(label)) {
        const [x, y] = transformDir(placement(turns, [0, 0, 0]), [0, 6, 0]), screw = `screwa_${c}`;
        for (const [got, want] of [[end(across, `idler_${c}`), [x, y, 0]], [end(out, screw), [0, 0, 4]], [start(across, screw), [0, 0, 4]], [end(across, screw), [x, y, 4]], [start(home, screw), [x, y, 4]], [end(home, screw), [x, y, 0]]] as [PartState, number[]][]) near(got.at, want, `${label} ${c}`);
      }
      assert.deepEqual([...new Set(guide.pages.map(page => bare(page.shows).join(' ')))].length, 1, 'the scene, with the borrowed spacer, stays as it is');
      assert.ok(out.shows.some(part => /spacer/.test(part)), out.shows.join(' '));
    }
  }
  const bad = modelOf(idlers, [units, loosen, move({}, 'part:banana'), tighten], goesOn);
  assert.ok(blocking(bad).includes('BAD_DIRECTION move'));
  for (const sm of bad.samples) assert.deepEqual(sm.nodes.get('move')?.instances.flatMap(inst => inst.arrivals), [], 'nothing is played for it');
});

test('a check kept for a graph never answers for one whose steps continue others', () => {
  const [on, off] = [{ move: { continues: 'loosen' } }, {}].map(steps => graphOf([units, loosen, move()], steps)) as [ReturnType<typeof graphOf>, ReturnType<typeof graphOf>];
  const shows = (graph: typeof on): boolean[] => checkGraph(idlers, graph).model.samples.map(sm => !!sm.states.get('js_move')?.context);
  assert.deepEqual([shows(on), shows(off)], [[true, true, true], [false, false, false]]);
});

test('a body turned in its own frame has its screws worked along its own turn, and they keep it', () => {
  const blocks = design([frame], ([['p', 0, -100], ['q', 1, 100]] as const).map(([c, turns, x]) => ({ descriptor: `block-${c}`, registration: placement(turns, [x, 0, 0]), pieces: [{ id: `block_${c}`, name: 'block', at: [0, 0, 0], local: { min: [-10, -10, -10], max: [10, 10, 10] } }, { id: `screw_${c}`, name: 'screw', at: [0, 0, 10], local: { min: [-2, -2, -8], max: [2, 2, 2] }, head: Z }] })), [{ label: 'both', donors: ['block-p', 'block-q'] }]);
  const given: Json = { id: 'blocks', verb: 'given', parts: [{ name: '*', in: ['block-p'] }, { name: '*', in: ['block-q'] }] }, own = [{ occ: ['screw_p', 'screw_q'] }], work = (id: string, verb: string, result: string, more: Json = {}): Json => ({ id, verb, base: { result }, parts: own, distance: 4, ...more });
  const model = modelOf(blocks, [given, { id: 'turn', verb: 'actuate', ...FIRST, base: { result: 'blocks' }, motion: { kind: 'turn', axis: 'part:+x', pivot: { part: { occ: ['block_p', 'block_q'] }, point: [0, 0, 0] }, angle: 90 } }, work('loosen', 'unscrew', 'turn'), work('tighten', 'retighten', 'loosen')]);
  const guide = played(model), out = pageOf(guide, 'js_loosen'), home = pageOf(guide, 'js_tighten');
  // Turned about the world x the first screw points along -y, about the world y the second along +x.
  for (const [part, away, axis] of [['screw_p', [0, -4, 0], [1, 0, 0]], ['screw_q', [4, 0, 0], [0, 1, 0]]] as [string, Vec3, Vec3][]) {
    for (const [got, want] of [[end(out, part), away], [start(home, part), away], [end(home, part), [0, 0, 0]]] as [PartState, Vec3][]) { near(got.at, want, part); sameTurn(got.turn, about(axis, 90), `${part} keeps the turn of its block`); }
    near(transformDir(must(sampleOf(model).rotationsAfter?.get('tighten')?.get(part), part).matrix, Z), away.map(v => v / 4), part);
  }
  const framed = pageOf(played(modelOf(blocks, [{ ...given, workingFrame: { axis: '+x', angle: 90, pivot: { part: { occ: ['block_p'] }, at: [0.5, 0.5, 0.5] } } }, work('loosen', 'unscrew', 'blocks', FIRST)])), 'js_loosen');
  for (const part of ['screw_p', 'screw_q']) near(end(framed, part).at, [0, -4, 0], `a working frame turns ${part} with every body`);
});

// Two handed brackets registered where they are fitted. As stock each stands turned round in front of the other's seat.
const brackets = design([frame], ([['left', 22], ['right', -22]] as const).map(([side, x]) => ({ descriptor: `bracket-${side}`, registration: placement(0, [x, 0, 0]), pieces: [{ id: `bracket_${side}`, name: `bracket ${side}`, at: [0, 0, 0], local: { min: [-12, -5, 0], max: [12, 5, 10] } }] })), [{ label: 'rear', donors: ['bracket-left', 'bracket-right'] }]);
const pair = ['bracket_left', 'bracket_right'], inward = { dir: 'inward', distance: 44 }, up = { dir: '+z', distance: 30 };
const rock = (...occ: string[]): Json => ({ axis: '+z', pivot: { part: { occ }, point: [0, 0, 0] }, angle: 180, slideIn: true }), way = (side: string, via: Json[][]): Json => ({ part: { occ: [`bracket_${side}`] }, how: { kind: 'path', via, rock: rock(`bracket_${side}`) } });
const ahead = (side: string, distance: number): Json => way(side, [[inward, { dir: '-y', distance }], [{ dir: '-y', distance }]]);
const waiting = (how: unknown): Json => ({ id: 'brackets', verb: 'given', parts: [{ name: '*', in: ['bracket-left'] }, { name: '*', in: ['bracket-right'] }], how }), push = (id: string, result: string, ...occ: string[]): Json => ({ id, verb: 'push', base: { result }, parts: [{ occ }] });
const oneByOne = [{ ...push('left', 'brackets', 'bracket_left'), ...FIRST }, push('right', 'left', 'bracket_right')];

test('brackets are shown as they come and go home one after the other, each checked past the other where it stands', () => {
  const model = modelOf(brackets, [waiting([ahead('left', 30), ahead('right', 60)]), ...oneByOne], { right: { continues: 'left' } }), guide = played(model), page = (id: string): BuildPage => pageOf(guide, id);
  assert.deepEqual(guide.pages.map(own => [own.id, own.follows]), ['js_left', 'js_left_b2', 'js_left_b3', 'js_right', 'js_right_b2', 'js_right_b3'].map((id, i) => [id, i > 0]));
  near(start(page('js_left'), 'bracket_left').at, [-44, -30, 0], 'the left starts in front of the right seat');
  near(end(page('js_left'), 'bracket_left').at, [0, -30, 0], 'and is carried across in front of its own');
  sameTurn(start(page('js_left'), 'bracket_left').turn, about(Z, 180), 'turned round, as it comes');
  for (const id of ['js_left', 'js_left_b2', 'js_left_b3']) for (const own of [start(page(id), 'bracket_right'), end(page(id), 'bracket_right')]) { near(own.at, [44, -60, 0], `the right waits on ${id}`); sameTurn(own.turn, about(Z, 180), `turned on ${id}`); }
  for (const [id, part] of [['js_left_b3', 'bracket_left'], ['js_right_b3', 'bracket_right']] as const) { near(end(page(id), part).at, [0, 0, 0], part); sameTurn(end(page(id), part).turn, about(Z, 0), `${part} is levelled`); }
  const push = (id: string, part: string): Operation => must(sampleOf(model).operations.get(id)?.find(op => op.movers.includes(part)), id), left = push('left', 'bracket_left');
  assert.ok(presentOf(left).includes('bracket_right') && presentOf(push('right', 'bracket_right')).includes('bracket_left'));
  near(new Map(displacedOf(left)).get('bracket_right'), [44, -60, 0], 'where it waits');
  sameTurn(quaternion(left, 'bracket_right'), about(Z, 180), 'turned as it waits');
});

test('brackets that change places at once are refused while both turn, and checked against each other when they only slide', () => {
  const swap = (how: unknown): GraphModel => modelOf(brackets, [waiting(how), { ...push('swap', 'brackets', ...pair), ...FIRST }]), aside = (dir: string): Json[][] => [[inward], [inward, up], [{ ...inward, distance: 22 }, up, { dir, distance: 30 }], [up]];
  for (const how of [[way('left', aside('+y')), way('right', aside('-y'))], { kind: 'path', via: [[inward], [inward, up], [up]], rock: rock(...pair) }]) assert.ok(blocking(swap(how)).includes('CONCURRENT_PATHS_MEET swap'));
  const level = swap(place('inward', 44));
  assert.deepEqual(blocking(level), []);
  assert.ok(sampleOf(level).operations.get('swap')?.some(op => op.concurrent?.some(c => c.phases.length > 0 && c.movers.some(part => pair.includes(part) && !op.movers.includes(part)))));
  assert.ok(blocking(modelOf(brackets, [waiting([ahead('left', 30), { ...ahead('right', 60), part: { occ: pair } }]), ...oneByOne])).includes('APPROACH_AMBIGUOUS brackets'), 'two ways home for one body');
  assert.ok(blocking(modelOf(brackets, [waiting([ahead('left', 30), ahead('right', 60)]), ...oneByOne, push('again', 'right', ...pair)])).includes('NOT_SHORT again'), 'a body that is home is not pushed again');
});

test('a body that is home first is met there, seated and level, by one that still moves', () => {
  const cube = (name: string, x: number): Donor => ({ descriptor: `cube-${name}`, registration: placement(0, [x, 0, 0]), pieces: [{ id: `cube_${name}`, name: `cube ${name}`, at: [0, 0, 0], local: { min: [-2, -2, -2], max: [2, 2, 2] } }] });
  // The first goes home in one leg, the second round the first's seat, through it and home in three.
  const cubes = design([], [cube('first', -20), cube('second', 20)], [{ label: 'both', donors: ['cube-first', 'cube-second'] }]), by = (dir: string): Json => ({ dir, distance: 40 }), around = { kind: 'path', via: [[by('+y')], [by('-x'), by('+y')], [by('-x'), by('-y')]] };
  const second = (first: Json, order: string[]): { op: Operation; met: NonNullable<Operation['concurrent']>; swept: ReturnType<typeof testing.piecesOf> } => {
    const model = modelOf(cubes, [{ id: 'cubes', verb: 'given', parts: order.map(name => ({ name: '*', in: [`cube-${name}`] })), how: [{ part: { occ: ['cube_first'] }, how: first }, { part: { occ: ['cube_second'] }, how: around }] }, { ...push('home', 'cubes', ...order.map(name => `cube_${name}`)), ...FIRST }]);
    assert.deepEqual(blocking(model), []);
    const op = must(sampleOf(model).operations.get('home')?.find(own => own.movers.includes('cube_second')), 'the second cube');
    return { op, met: (op.concurrent ?? []).filter(c => c.movers.includes('cube_first')), swept: testing.piecesOf(op).filter(piece => presentOf(piece.op).includes('cube_first')) };
  };
  const straight = second(place('+y', 20), ['first', 'second']), [held] = straight.met;
  assert.deepEqual([straight.met.length, straight.swept.length], [1, 1], 'only its later legs meet the first');
  for (const own of [held, straight.swept[0]?.op]) near(new Map(displacedOf(own as Operation)).get('cube_first'), [0, 0, 0], 'seated');
  for (const at of [[-40, 40, 0], [-40, -40, 0]]) assert.ok(held?.phases.some(ph => [ph.from, ph.to].some(({ offset }) => offset.every((v, i) => Math.abs(v - (at[i] ?? 0)) < 1e-6))), JSON.stringify(at));
  const turned = second(place('+y', 20, { rock: { axis: '+z', pivot: { part: { occ: ['cube_first'] }, point: [0, 0, 0] }, angle: 90, slideIn: true } }), ['second', 'first']);
  sameTurn(quaternion(turned.op, 'cube_first'), about(Z, 90), 'the first waited turned');
  assert.equal(turned.met.length, 2, 'met while both move, and once the first is home');
  for (const own of [...turned.met, ...turned.swept.map(piece => piece.op)]) sameTurn(quaternion(own, 'cube_first'), about(Z, 0), 'and is met level');
});

test('two bodies turning at once are refused where one, away from its seat, could meet the other', () => {
  const one = (id: string, half: Vec3, at: Vec3): Donor => ({ descriptor: id, registration: placement(0, at), pieces: [{ id, name: id, at: [0, 0, 0], local: { min: half.map(v => -v) as Vec3, max: half } }] });
  // A 20 mm rod turned 10 mm away from its seat sweeps through the cube beside it halfway. At its seat it never reaches it.
  const project = design([], [one('rod', [0.1, 10, 0.1], [0, 0, 0]), one('cube', [0.5, 0.5, 0.5], [17, -7, 0])], [{ label: 'both', donors: ['rod', 'cube'] }]);
  const turned = (away: number): GraphModel => modelOf(project, [{ id: 'parts', verb: 'given', parts: [{ name: '*', in: ['rod'] }, { name: '*', in: ['cube'] }], ...(away ? { how: [{ part: { occ: ['rod'] }, how: place('+x', away) }] } : {}) }, { id: 'turn', verb: 'actuate', ...FIRST, base: { result: 'parts' }, parts: [{ occ: ['rod', 'cube'] }], motion: { kind: 'turn', axis: '+z', pivot: { part: { occ: ['rod', 'cube'] }, point: [0, 0, 0] }, angle: 90 } }]);
  assert.ok(blocking(turned(10)).includes('CONCURRENT_PATHS_MEET turn'));
  assert.deepEqual([blocking(turned(0)), sampleOf(turned(0)).operations.get('turn')?.some(op => op.concurrent)], [[], false]);
});

test('a move in the own frame of each body names the part it is read from, and a unit waits only at a written start', () => {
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
