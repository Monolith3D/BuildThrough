// What a builder sees on a page while it plays, forward and back.
// Run: node --test core/page-player.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { Quat, Vec } from './guide.js';
import { at, draw, model, open, partner, thing, type NamedPage } from './model.support.ts';

const { applyCanonicalConfigureState } = await import('./configure-state.js');
const { heldUnit, queuePeers, showJobs, showPage, spanOf, unitAt, unitsOf } = await import('./page-player.js');
const { markSceneForeign } = await import('./scene-epoch.js');
const { pages } = await import('./state-guide.js');
const { MODEL_STATE } = await import('./state-model.js');

type Move = NonNullable<NamedPage['moves']>[number];
const HOME: Vec = [0, 0, 0], tilted: Quat = [0.258819, 0, 0, 0.965926], quarter: Quat = [0, 0, 0.707107, 0.707107], level: Quat = [0, 0, 0, 1];
const go = (parts: string[], from: Vec, more: Partial<Move> = {}): Move => ({ parts, start: 0, ms: 500, from, to: HOME, ...more });
const page = (index = 0) => pages()[index] as NonNullable<ReturnType<typeof pages>[number]>;

test('a screw spins only while it is driven, also on the way back', () => {
  const { bolt } = model({ bolt: HOME });
  open([{ id: 'drive', ms: 1000, shows: ['bolt'], moves: [go(['bolt'], [0, 0, 60], { to: [0, 0, 54] }), go(['bolt'], [0, 0, 54], { start: 500, how: { screw: true, ease: 'screw' } })] }]);
  const spins = [0, 0.49, 0.9, 1, 0.9, 0.49].map(progress => { at(0, progress, bolt); return Math.abs(bolt.quaternion.w) < 1 - 1e-9; });
  assert.deepEqual(spins, [false, false, true, false, true, false], 'it lands on a whole turn');
});

test('a screw turns clockwise seen from its head, whichever way it goes in', () => {
  for (const from of [[0, 0, 20], [0, 0, -20], [12, 16, 0]] as Vec[]) {
    const { bolt } = model({ bolt: HOME });
    open([{ id: 'drive', shows: ['bolt'], moves: [go(['bolt'], from, { how: { screw: true } })] }]);
    at(0, 0.6, bolt);
    const { x, y, z, w } = bolt.quaternion;
    assert.ok(Math.sign(w) * (x * from[0] + y * from[1] + z * from[2]) < -1, `from ${from.join()}`);
  }
});

test('a screw also turns clockwise about its own way into a part that lies turned', () => {
  for (const held of [[1, 0, 0, 0], [Math.SQRT1_2, 0, 0, Math.SQRT1_2]] as Quat[]) {
    const { bolt } = model({ bolt: HOME });
    open([{ id: 'drive', shows: ['bolt'], moves: [go(['bolt'], [0, 0, 20], { how: { screw: true } }), { parts: ['bolt'], start: 0, ms: 500, turn: [held, held], about: { at: HOME } }] }]);
    at(0, 0.6, bolt);
    const { x, y, z, w } = bolt.quaternion.clone().multiply(new THREE.Quaternion(...held).invert());
    assert.ok(w * z < -0.05 && Math.hypot(x, y) < 1e-6, held.join());
  }
});

test('a threaded screw also turns clockwise into a part that lies upside down', () => {
  const { bolt } = model({ bolt: HOME }), flipped: Quat = [1, 0, 0, 0];
  open([{ id: 'drive', shows: ['bolt'], moves: [go(['bolt'], [0, 0, 20], { how: { screw: true, thread: { pitchMm: 1, travelMm: 1 } } }), { parts: ['bolt'], start: 0, ms: 500, turn: [flipped, flipped], about: { at: HOME } }] }]);
  at(0, 1 - 62.5 / spanOf(page()), bolt);
  const left = bolt.quaternion.clone().multiply(new THREE.Quaternion(...flipped).invert());
  assert.ok(bolt.position.distanceTo(new THREE.Vector3(0, 0, 0.25)) < 1e-6);
  assert.ok(left.angleTo(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2)) < 1e-6, 'a quarter turn before the seat, a quarter millimetre out');
});

const row = ['a', 'b', 'c'], oneByOne = row.map(part => [part]);
const queue = () => {
  const { a, b, c } = model({ a: HOME, b: HOME, c: HOME });
  open([{ id: 'row', shows: row, moves: [go(row, [0, 0, 40], { how: { screw: true, gap: 6 } })], order: oneByOne }]);
  return (ms: number): (number | undefined)[] => at(0, ms / 1500, a, b, c).map(([, , z]) => z);
};
test('a waiting row moves up by one gap with every screw that goes in, forward and back', () => {
  const heights = queue();
  assert.deepEqual([0, 500, 1000, 1500, 1000, 0].map(heights), [[40, 56, 72], [0, 50, 66], [0, 0, 60], [0, 0, 0], [0, 0, 60], [40, 56, 72]]);
});

test('pieces on a slanted axis wait behind each other along it, clear by their own shape', () => {
  const lies = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.35), way = new THREE.Vector3(0, 0, 1).applyQuaternion(lies), meshes = model({ a: HOME, b: way.clone().multiplyScalar(10).toArray() }), from = way.clone().multiplyScalar(40).toArray();
  for (const mesh of Object.values(meshes)) { mesh.quaternion.copy(lies); mesh.userData['baseQuat'] = lies.clone(); }
  open([{ id: 'slant', shows: ['a', 'b'], moves: [go(['a', 'b'], from)] }]);
  const far = (progress: number): number[] => at(0, progress, meshes.a, meshes.b).map(([x = 0, y = 0, z = 0]) => Math.round(new THREE.Vector3(x, y, z).dot(way) * 100) / 100);
  assert.deepEqual([far(0), far(0.5), far(1)], [[40, 62], [0, 50], [0, 10]], 'the second starts 10 further out and waits 12 mm behind the first');
});

test('every screw of a row takes half of its time for the last 5 mm', () => {
  const heights = queue();
  assert.deepEqual([heights(250)[0], heights(750)[1], heights(1250)[2], heights(750)[1]], [5, 5, 5, 5]);
});

test('a row that waits for a long thread moves up at the pace of the screw in front', () => {
  const { b, c } = model({ a: HOME, b: HOME, c: HOME });
  open([{ id: 'row', shows: row, moves: [go(row, [0, 0, 20], { how: { screw: true, gap: 6, thread: { pitchMm: 0.8, travelMm: 4 } } })], order: oneByOne }]);
  assert.deepEqual([0, 250, 500, 750, 1000].map(ms => at(0, ms / 1500, b, c).map(([, , z = 0]) => Math.round(z * 100) / 100)), [[36, 52], [33, 49], [30, 46], [4, 43], [0, 40]]);
});

test('a quick screw that waits behind others stays as it lies until its own turn, forwards and one step back', () => {
  const { a, b, c } = model({ a: HOME, b: HOME, c: HOME }), lies = (mesh: THREE.Object3D) => mesh.quaternion.angleTo(new THREE.Quaternion());
  open([{ id: 'row', shows: row, moves: [go(row, [0, 0, 14], { ms: 250, how: { screw: true, gap: 6 } })], order: oneByOne }]);
  assert.equal(spanOf(page()), 750);
  for (const ms of [0, 60, 125, 190, 249]) { showPage(0, ms / 750); assert.ok(lies(b) < 1e-6 && lies(c) < 1e-6, `${ms} ms`); }
  showPage(0, 125 / 750);
  assert.ok(Math.abs(lies(a) - Math.PI) < 1e-6, 'half a turn on half of its time');
  showPage(0, 250 / 750);
  showJobs(0, [{ step: 0, win: [0, 250], q: 0.5, keys: queuePeers(page(), ['a']) }]);
  assert.ok(lies(b) < 1e-6 && lies(c) < 1e-6);
  showPage(0, 1);
  assert.deepEqual([a, b, c].map(mesh => lies(mesh) < 1e-6), [true, true, true], 'all land straight');
});

test('a part that only turns needs no point of its own to turn about', () => {
  const { a } = model({ a: HOME });
  a.userData.baseQuat = a.quaternion.clone();
  open([{ id: 'turn', shows: ['a'], moves: [{ parts: ['a'], start: 0, ms: 500, turn: [quarter, level], about: { at: HOME } }] }]);
  assert.deepEqual(at(0, 0, a), [[0, 0, 0, ...quarter]]);
});

test('one unit played by itself leaves the parts that wait behind it where they are', () => {
  const heights = queue();
  heights(0);
  showJobs(0, [{ step: 0, win: [0, 500], q: 0.5, keys: ['a'] }]);
  assert.deepEqual(row.map(key => MODEL_STATE.registry.get(key)?.meshes[0]?.position.z), [5, 56, 72]);
});

const turn = (x: number, about: number, start = 0, to = level): Partial<Move> => ({ start, ms: 500, turn: [tilted, to], about: { at: [x, 0, about] } });
const legs: Record<string, (x: number) => Partial<Move>[]> = {
  'turned on its way in': x => [turn(x, 2), {}],
  'put in, then turned': x => [{}, turn(x, 0, 500)],
  'turned, then put in': x => [turn(x, 0), { start: 500 }],
  'held turned about one point, then about another': x => [{}, turn(x, 0, 0, tilted), turn(x, 10, 500, tilted)],
};
function pair(ofPart: (x: number) => Partial<Move>[]) {
  const meshes = model({ a: HOME, b: [30, 0, 0] }), parts = ['a', 'b'];
  const moves = parts.flatMap((part, i) => ofPart(i * 30).map(({ turn: turned, ...leg }): Move => {
    const move = { cart: 'cart_' + part, ...leg };
    return turned ? { parts: [part], start: 0, ms: 500, ...move, turn: turned } : go([part], [0, 0, 20], move);
  }));
  open([{ id: 'pair', ms: Math.max(...moves.map(({ start, ms }) => start + ms)), shows: parts, moves, order: [['a'], ['b']] }]);
  return meshes;
}
for (const [how, ofPart] of Object.entries(legs)) test(`two parts one after another, each ${how}: neither moves in the time of the other`, () => {
  const { a, b } = pair(ofPart), [startA, startB] = at(0, 0, a, b), [endA, endB] = at(0, 1, a, b);
  assert.notDeepEqual(at(0, 0.1, a), [startA]);
  for (const progress of [0.2, 0.3, 0.45, 0.5, 0.25]) assert.deepEqual(at(0, progress, b), [startB], `the second one waits at ${progress}`);
  assert.notDeepEqual(at(0, 0.6, b), [startB]);
  for (const progress of [0.7, 0.9, 1, 0.8, 0.5]) assert.deepEqual(at(0, progress, a), [endA], `the first one stays in at ${progress}`);
  assert.deepEqual([at(0, 1, b), spanOf(page())], [[endB], 2 * page().ms], 'the page lasts until both are done');
});

test('a part that turns on its way in turns about its own point, at the pace it moves, and lies straight on the next page', () => {
  const { a } = model({ a: [5, 0, 0] });
  open([{ id: 'in', shows: ['a'], moves: [go(['a'], [10, 0, 0]), { parts: ['a'], start: 0, ms: 500, turn: [quarter, level], about: { at: [5, 0, 0] } }] }, { id: 'next', shows: ['a'] }]);
  assert.deepEqual([at(0, 0, a), at(0, 0.25, a), at(1, 0, a)], [[[15, 0, 0, ...quarter]], [[12.5, 0, 0, 0, 0, 0.55557, 0.83147]], [[5, 0, 0, ...level]]]);
});

test('a unit goes round the thread it is screwed into, and lies straight at its seat', () => {
  const { shaft, clip } = model({ shaft: HOME, clip: [10, 0, 0] }), close = (mesh: THREE.Mesh, x: number, z: number): void => assert.ok(mesh.position.distanceTo(new THREE.Vector3(x, 0, z)) < 1e-6, JSON.stringify(mesh.position));
  open([{ id: 'thread', shows: ['shaft', 'clip'], moves: [go(['shaft', 'clip'], [0, 0, 20], { about: { at: HOME }, how: { screw: true, thread: { pitchMm: 0.8, travelMm: 4 } } })] }]);
  assert.equal(spanOf(page()), 500, 'its turns take no time of their own');
  showPage(0, 1 - 5 / 18);
  close(shaft, 0, 2); close(clip, -10, 2);
  assert.ok(clip.quaternion.angleTo(shaft.quaternion) < 1e-6, 'both have turned as one piece');
  showPage(0, 1);
  close(shaft, 0, 0); close(clip, 10, 0);
  assert.ok(clip.quaternion.angleTo(new THREE.Quaternion()) < 1e-6);
});

test('a part that only lies turned is drawn as it lies while others move, and lies straight on the next page', () => {
  const { a } = model({ a: [5, 0, 0], b: HOME });
  open([{ id: 'in', shows: ['a', 'b'], lay: [{ parts: ['a'], at: [0, 0, 10], turn: quarter, about: { at: [5, 0, 0] } }], moves: [go(['b'], [0, 0, 10])] }, { id: 'next', shows: ['a', 'b'], moves: [go(['b'], [0, 0, 5])] }]);
  assert.deepEqual([at(0, 0, a), at(0, 1, a), at(1, 0, a)], [[[5, 0, 10, ...quarter]], [[5, 0, 10, ...quarter]], [[5, 0, 0, ...level]]]);
});

test('an ordinary move eases in and out', () => {
  const { a } = model({ a: HOME });
  open([{ id: 'in', shows: ['a'], moves: [go(['a'], [0, 0, 10])] }]);
  assert.deepEqual([0.25, 0.5, 0.75].map(progress => at(0, progress, a)[0]?.[2]), [8.4375, 5, 1.5625]);
});

test('a unit prepared on one page goes in on the next from where that page has it, forward and back', () => {
  const { beam, cargo } = model({ beam: HOME, cargo: [10, 2, 3] }), parts = ['beam', 'cargo'];
  open([[-20, -5], [-160, 0]].map(([from = 0, to = 0], i) => ({ id: 'p' + i, shows: parts, moves: [go(parts, [0, from, 0], { to: [0, to, 0] })] })));
  for (const [index, progress, y] of [[0, 1, -5], [1, 0, -160], [1, 0.5, -80], [1, 1, 0], [1, 0.5, -80], [1, 0, -160], [0, 0, -20]] as const) {
    assert.deepEqual(at(index, progress, beam, cargo).map(([, height]) => height), [y, 2 + y], `page ${index} at ${progress}`);
  }
});

test('a part seated for a wider partner turns about its own point there', () => {
  const { a } = model({ a: [5, 0, 0] }), turning = [{ id: 'turn', shows: ['a'], moves: [{ parts: ['a'], start: 0, ms: 500, turn: [level, quarter] as [Quat, Quat], about: { at: [5, 0, 0] as Vec } }] }];
  partner();
  open(turning);
  showPage(0, 0);
  a.userData.placedSeat = new THREE.Vector3(30, 0, 0);
  open(turning);
  assert.deepEqual(at(0, 1, a), [[30, 0, 0, ...quarter]]);
});

const belt = (apply: (from: string, to: string, progress: number) => void, count = 1, more = {}): THREE.Mesh[] => {
  const meshes = Array.from({ length: count }, () => new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial()));
  draw(() => ({ meshes, apply, ...more }));
  return meshes;
};
test('a belt is drawn only on the pages that show it, in the state and the time each one gives it', () => {
  model({ frame: HOME });
  let state: unknown[] = [];
  open([{ id: 'before', shows: ['frame'] }, { id: 'pull', shows: ['frame', 'belt|x'], drawn: [['belt|x', 'loose', 'tight', 100, 200]] }, { id: 'after', shows: ['frame', 'belt|x'], drawn: [['belt|x', 'tight', 'tight']] }], { drawn: [thing('x', 'loose')] });
  const [ribbon] = belt((...now) => { state = now; }), seen = [[0, 1], [1, 0], [1, 0.4], [1, 1], [2, 1], [0, 0]].map(([index = 0, progress = 0]) => { showPage(index, progress); return ribbon?.visible && state; });
  assert.deepEqual(seen, [false, ['loose', 'tight', 0], ['loose', 'tight', 0.5], ['loose', 'tight', 1], ['tight', 'tight', 1], false]);
});

test('the ends of a belt stay where its driver puts them, also while the camera measures the page', () => {
  model({ frame: HOME });
  open([{ id: 'pull', shows: ['belt|x'], drawn: [['belt|x', 'loose', 'tight', 0, 500]] }], { drawn: [thing('x', 'loose')] });
  const [, end] = belt((_from, _to, progress) => { end?.position.set(100 - 90 * progress, 0, 0); }, 2) as [THREE.Mesh, THREE.Mesh];
  assert.deepEqual([0, 1, 0.5, 0].map(progress => at(0, progress, end)[0]?.[0]), [100, 10, 55, 100]);
});

test('a belt that follows a part is drawn after it', () => {
  const { slide } = model({ slide: HOME }), seen: number[] = [];
  open([{ id: 'slide', shows: ['belt|x', 'slide'], moves: [go(['slide'], [40, 0, 0])] }], { drawn: [thing('x', 'tight')] });
  belt(() => { seen.push(slide.position.x); }, 1, { followsCarriers: () => true });
  const drawn = [0, 0.5, 1].map(progress => { showPage(0, progress); return slide.position.x; });
  assert.deepEqual([drawn, seen], [[40, 20, 0], [40, 20, 0]]);
});

test('the opening page slides in from the right of the screen, its belts with its parts', () => {
  const { a } = model({ a: [1, 2, 3] });
  MODEL_STATE.cells[0]?.group.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
  open([{ id: 'look', shows: ['a', 'belt|x'], moving: [], acts: ['a'] }], { drawn: [thing('x', 'tight')] });
  const [ribbon] = belt(() => undefined) as [THREE.Mesh], world = (mesh: THREE.Mesh) => mesh.getWorldPosition(new THREE.Vector3());
  const slid = [0, 0.5, 1].map(progress => { showPage(0, progress); return [world(a).sub(new THREE.Vector3(3, 2, -1)), world(ribbon)]; });
  for (const [part, thread] of slid) assert.ok(part && thread && part.distanceTo(thread) < 1e-6 && Math.hypot(part.y, part.z) < 1e-6);
  assert.deepEqual(slid.map(([part]) => Math.sign(Math.round(part?.x ?? 0))), [1, 1, 0]);
});

test('a page shows its own parts only, also after Configure or a transition drew something else', () => {
  const { part, later } = model({ part: HOME, later: [50, 0, 0] }), seen = () => { const [x] = at(0, 0, part)[0] ?? []; return [part.visible, later.visible, x]; };
  open([{ id: 'one', shows: ['part'], moves: [go(['part'], [10, 0, 0])] }, { id: 'two', opens: ['part'], shows: ['part', 'later'] }]);
  assert.deepEqual(seen(), [true, false, 10]);
  applyCanonicalConfigureState();
  assert.deepEqual([later.visible, part.position.x], [true, 0], 'Configure shows the finished model');
  assert.deepEqual(seen(), [true, false, 10]);
  later.visible = true;
  markSceneForeign();
  assert.deepEqual(seen(), [true, false, 10]);
});

test('playing on moves what moves without looking at every part again', () => {
  const { a } = model({ a: HOME });
  open([{ id: 'one', shows: ['a'], moves: [go(['a'], [10, 0, 0])] }]);
  showPage(0, 0);
  MODEL_STATE.registry.forEach = () => { throw new Error('looked at every part'); };
  assert.deepEqual(at(0, 0.5, a), [[5, 0, 0, ...level]]);
});

test('a unit runs from the first leg of its part to the last', () => {
  pair(x => [turn(x, 0), { start: 500 }]);
  assert.deepEqual(unitsOf(page(), ['a', 'b']), [{ keys: ['a'], win: [0, 1000] }, { keys: ['b'], win: [1000, 2000] }]);
  assert.equal(spanOf(page()), 2000);
});

test('a belt with its own time is its own unit, and parts that stand still have the whole page', () => {
  model({ a: HOME, still: HOME });
  open([{ id: 'one', shows: ['a', 'still', 'belt|x'], moving: ['a', 'belt|x'], moves: [go(['a'], [10, 0, 0], { ms: 400 })], drawn: [['belt|x', 'loose', 'tight', 100, 200]] }], { drawn: [thing('x', 'loose')] });
  assert.deepEqual(unitsOf(page(), ['a', 'belt|x', 'still']), [{ keys: ['a'], win: [0, 400] }, { keys: ['still'], win: [0, 500] }, { keys: ['belt|x'], win: [100, 300] }]);
});

test('a part that is only fed to the next place is no unit, and one that goes on from there starts when it goes in', () => {
  model({ next: HOME, last: HOME });
  const feed = (part: string) => go([part], [0, 0, 60], { to: [0, 0, 40], how: { feed: true } });
  open([{ id: 'feed', ms: 1000, shows: ['next', 'last'], moves: [feed('next'), go(['next'], [0, 0, 40], { start: 500 }), feed('last')] }]);
  assert.deepEqual(unitsOf(page(), ['next', 'last']), [{ keys: ['next'], win: [500, 1000] }]);
});

test('picking one part of a waiting row picks the row', () => {
  model({ a: HOME, b: HOME, c: HOME, other: [50, 0, 0] });
  open([{ id: 'row', shows: [...row, 'other'], moves: [go(row, [0, 0, 40]), go(['other'], [9, 0, 0])], order: oneByOne }]);
  assert.deepEqual(queuePeers(page(), ['b']).sort(), row);
  assert.deepEqual(queuePeers(page(), ['other']), ['other']);
});

test('the unit that runs is named, else the next one to come, and nothing when all are done', () => {
  const units = [{ keys: ['a'], win: [100, 500] as [number, number] }, { keys: ['b'], win: [300, 400] as [number, number] }];
  assert.deepEqual([0, 200, 350, 450, 500].map(ms => unitAt(units, ms)?.keys[0]), ['a', 'a', 'b', 'a', undefined]);
});

test('at the end of a page the parts the next page opens with stay named, and no others', () => {
  const unit = (from: number, to: number, ...keys: string[]) => ({ keys, win: [from, to] as [number, number] }), next = [unit(0, 500, 'cable'), unit(500, 900, 'clip')];
  const held = (...units: ReturnType<typeof unit>[]) => heldUnit(units, next, 1000, 0.999)?.keys;
  assert.deepEqual(held(unit(0, 1000, 'cable', 'nut')), ['cable']);
  assert.deepEqual(held(unit(0, 1000, 'cable'), unit(500, 800, 'clip')), ['cable'], 'what still runs at the end counts, not what began last');
  assert.equal(held(unit(0, 1000, 'clip')), undefined, 'the next page only comes to it later');
  assert.equal(held(unit(0, 400, 'cable'), unit(400, 1000, 'nut')), undefined);
  assert.equal(heldUnit([unit(0, 1000, 'cable')], null, 1000, 0.999), null);
});
