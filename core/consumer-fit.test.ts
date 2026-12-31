// What the camera of a page frames, and how the view goes from one page to the next.
// Run: node --test core/consumer-fit.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import type { PageView, Vec } from './guide.js';
import { at, model, open, partner, pose } from './model.support.ts';

const { effZoom } = await import('./camera-fit.js');
const { captureRewind, dropTransition, fitStagePreview, focusFitSamples, forgetFits, pageFraming, renderTransition, returnToDefaultThen, runTransition, startPreviewTransition } = await import('./consumer-fit.js');
const { showPage } = await import('./page-player.js');
const { ST } = await import('./state.js');
const { setCursor } = await import('./state-cursor.js');
const { MODEL_STATE } = await import('./state-model.js');
const { PLAYER_STATE, setPlayer } = await import('./state-player.js');

const HOME: Vec = [0, 0, 0], view = (degrees = 0, more: Partial<PageView> = {}): PageView => ({ r: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), degrees * Math.PI / 180).toArray(), ...more });
const across = (index: number): number[] => { const { min, max } = focusFitSamples(index).box; return [Math.round(min.x), Math.round(max.x)]; };
const seen = (): number[] => [...ST.camera.position.toArray(), ...ST.controls.target.toArray()].map(n => Math.round(n * 1e6) / 1e6);
const unmeasured = (): void => { MODEL_STATE.registry.forEach = () => { throw new Error('measured the model again'); }; };
/** Puts the reader at the end of page `from` and takes the transition to page `to`. */
function leave(from: number, to: number, again = false) {
  setCursor('cur', from);
  setCursor('t', 1);
  showPage(from, 1);
  fitStagePreview();
  startPreviewTransition(to, () => undefined, again);
  const { pvTrans } = PLAYER_STATE;
  setPlayer('pvTrans', null);
  if (!pvTrans || pvTrans.mode === 'hold') throw new Error('no transition');
  return pvTrans;
}
const cell = (): THREE.Object3D => MODEL_STATE.cells[0]?.group as THREE.Object3D;
/** Where a part is on screen, from the middle, and how far away. */
function onScreen(mesh: THREE.Mesh): [x: number, y: number, depth: number] {
  ST.spreadRoot.updateMatrixWorld(true);
  ST.camera.updateMatrixWorld(true);
  const { x, y, z } = mesh.getWorldPosition(new THREE.Vector3()).applyMatrix4(ST.camera.matrixWorldInverse);
  return [x / -z, y / -z, -z];
}

test('a page is framed by all it shows, from where parts start to where they end, or only by what it looks at', () => {
  model({ a: HOME, b: [200, 0, 0], c: [1000, 0, 0] });
  open([{ id: 'one', shows: ['a'] }, { id: 'two', shows: ['a', 'b'] }, { id: 'three', shows: ['a', 'b', 'c'], focus: ['b'] }, { id: 'four', shows: ['a'], moves: [{ parts: ['a'], start: 0, ms: 500, from: [600, 0, 0], to: HOME }] }]);
  assert.deepEqual([0, 1, 2, 3].map(across), [[-5, 5], [-5, 205], [195, 205], [-5, 605]]);
});

test('what a driver keeps out of the frame, such as the band of a belt, never moves the camera', () => {
  const { band } = model({ a: HOME, band: [900, 0, 0] });
  band.userData.noFrame = true;
  open([{ id: 'one', shows: ['a', 'band'] }]);
  assert.deepEqual(across(0), [-5, 5]);
});

test('the picture of a stage has its own camera and subject, or takes those of its page', () => {
  model({ a: HOME, b: [200, 0, 0] });
  const page = { shows: ['a', 'b'], focus: ['a'], view: view(0, { z: 1.5 }) }, camera = () => [0, 1].map(index => [...across(index), effZoom(index)]);
  open([{ id: 'one', ...page, cover: { view: view(0, { z: 2 }), focus: ['b'] } }, { id: 'two', ...page }]);
  assert.deepEqual(camera(), [[-5, 5, 1.5], [-5, 5, 1.5]]);
  ST.coverRender = true;
  assert.deepEqual(camera(), [[195, 205, 2], [-5, 5, 1.5]]);
});

test('a page with a zoom brings the camera that much closer', () => {
  model({ a: HOME });
  open([{ id: 'one', shows: ['a'], view: view() }, { id: 'two', shows: ['a'], view: view(0, { z: 2 }) }]);
  const [plain = 0, close = 0] = [0, 1].map(index => { const framing = pageFraming(index); return framing?.pos.distanceTo(framing.target); });
  assert.ok(Math.abs(plain / close - 2) < 1e-9);
});

test('a page that looks at nothing this build has keeps the subject of the page before it, through its own camera', () => {
  model({ a: HOME, b: [200, 0, 0] });
  open([{ id: 'one', shows: ['a', 'b'], focus: ['a'], view: view(0, { projection: 'orthographic' }) }, { id: 'two', shows: ['a', 'b'], focus: ['gone'], view: view(0, { z: 2 }) }, { id: 'three', shows: ['a', 'b'], focus: ['a'], view: view(0, { z: 2 }) }], {}, key => key !== 'gone');
  assert.deepEqual(pageFraming(1), pageFraming(2));
});

test('measuring another page leaves the page on screen as it is', () => {
  const { a, b } = model({ a: HOME, b: [200, 0, 0] });
  open([{ id: 'one', shows: ['a'], moves: [{ parts: ['a'], start: 0, ms: 500, from: [10, 0, 0], to: HOME }] }, { id: 'two', shows: ['b'] }]);
  setCursor('t', 0.5);
  const before = at(0, 0.5, a);
  focusFitSamples(1);
  assert.deepEqual([a, b].map(({ visible }) => visible), [true, false]);
  assert.equal(a.position.x, before[0]?.[0]);
});

test('a measured page is not measured again, and a turned model takes its frame along', () => {
  model({ a: HOME, b: [200, 0, 0] });
  open([{ id: 'one', shows: ['a', 'b'] }]);
  across(0);
  unmeasured();
  cell().quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
  const { min, max } = focusFitSamples(0).box;
  assert.deepEqual([min.x, max.x, min.y, max.y].map(Math.round), [-5, 5, -5, 205]);
});

test('a view the reader moved goes back to the frame of its page before the next one', () => {
  model({ a: HOME });
  open([{ id: 'one', shows: ['a'], view: view(30) }]);
  fitStagePreview();
  const home = ST.camera.position.clone();
  ST.camera.position.x += 20;
  returnToDefaultThen(() => undefined);
  assert.deepEqual(PLAYER_STATE.camTween?.toP, home);
  setPlayer('camTween', null);
});

test('a transition ends in the view of the next page, so nothing jumps when that page opens', () => {
  const { a } = model({ a: [120, 0, 0], b: [0, 0, 300] }), now = () => [...seen(), ...pose(a), ...cell().position.toArray(), ...cell().quaternion.toArray()].map(n => Math.round(n * 1e5) / 1e5 + 0);
  open([{ id: 'one', shows: ['a'], view: view() }, { id: 'two', shows: ['a', 'b'], opens: ['a'], view: view(90) }]);
  renderTransition(leave(0, 1), 1);
  const landed = now();
  forgetFits();
  setCursor('cur', 1);
  showPage(1, 0);
  fitStagePreview();
  assert.deepEqual(now(), landed);
});

test('a page change that is stopped on its way leaves the page the reader is on as it was, forward and back', () => {
  const { a, b } = model({ a: HOME, b: [200, 0, 0] });
  open([{ id: 'one', shows: ['a'], view: view() }, { id: 'two', shows: ['a', 'b'], view: view(90, { z: 2 }) }]);
  for (const [cur, begin] of [[0, () => { startPreviewTransition(1, () => undefined, false); }], [1, () => { runTransition(captureRewind(0), 'back', () => undefined); }]] as const) {
    setCursor('cur', cur);
    setCursor('t', 1);
    showPage(cur, 1);
    fitStagePreview();
    const live = () => { ST.camera.lookAt(ST.controls.target); return [seen(), onScreen(a), cell().position.toArray(), cell().quaternion.toArray(), a.visible, b.visible]; }, before = live();
    begin();
    const { pvTrans } = PLAYER_STATE;
    if (!pvTrans || pvTrans.mode === 'hold') throw new Error('no transition');
    renderTransition(pvTrans, 0.5);
    assert.notDeepEqual(live(), before);
    dropTransition();
    assert.deepEqual([live(), PLAYER_STATE.pvTrans], [before, null], `from page ${cur}`);
  }
});

test('a stopped page change is drawn at once, in the middle of a page as well, and nothing keeps the pose of the way there', () => {
  const { a } = model({ a: [120, 0, 0], b: [200, 0, 0] }), stands = (): number[] => new THREE.Vector3().setFromMatrixPosition(a.matrixWorld).toArray().map(n => Math.round(n * 1e4) / 1e4 + 0);
  open([{ id: 'one', shows: ['a'], acts: ['a'], view: view() }, { id: 'two', shows: ['a', 'b'], view: view(90, { z: 2 }) }]);
  for (const t of [1, 0.5]) for (const forgotten of [false, true]) {
    setCursor('cur', 0);
    setCursor('t', t);
    fitStagePreview();
    showPage(0, t);
    ST.spreadRoot.updateMatrixWorld(true);
    const before = [stands(), a.position.toArray(), cell().position.toArray()];
    startPreviewTransition(1, () => undefined, false);
    const { pvTrans } = PLAYER_STATE;
    if (!pvTrans || pvTrans.mode === 'hold') throw new Error('no transition');
    renderTransition(pvTrans, 0.5);
    if (forgotten) forgetFits();
    ST.needsRender = 0;
    dropTransition();
    assert.deepEqual([stands(), a.position.toArray(), cell().position.toArray()], before, `${t}`);
    assert.ok(ST.needsRender > 0, 'the canvas is drawn again');
  }
});

test('a page reached by a transition keeps the view it arrived in and is not fitted again', () => {
  model({ a: HOME });
  open([{ id: 'one', shows: ['a'], view: view() }, { id: 'two', shows: ['a'], view: view(90) }]);
  const T = leave(0, 1);
  T.camTo.pos.x += 7;
  renderTransition(T, 1);
  const arrived = seen();
  setCursor('cur', 1);
  fitStagePreview();
  assert.deepEqual(seen(), arrived);
});

test('what both pages look at keeps its place on screen while the model turns', () => {
  const { a } = model({ a: [120, 0, 0] });
  open([{ id: 'one', shows: ['a'], view: view() }, { id: 'two', shows: ['a'], view: view(90) }]);
  const T = leave(0, 1);
  for (let step = 0; step <= 10; step++) { renderTransition(T, step / 10); const [x, y] = onScreen(a); assert.ok(Math.hypot(x, y) < 1e-6, `at ${step / 10}`); }
});

test('when the next page looks at something else the view moves over evenly, without diving on the way', () => {
  const { subject } = model({ spine: HOME, subject: [-120, 0, 0], far: [164, 0, 44] }), shows = ['spine', 'subject', 'far'];
  open([{ id: 'one', shows, view: view() }, { id: 'two', shows, view: view(98), focus: ['subject'] }]);
  const T = leave(0, 1), way = Array.from({ length: 21 }, (_, step) => { renderTransition(T, step / 20); return onScreen(subject); });
  const off = way.map(([x, y]) => Math.hypot(x, y)), depths = way.map(([, , depth]) => depth), steps = way.slice(1).map(([x, y], i) => Math.hypot(x - (way[i]?.[0] ?? 0), y - (way[i]?.[1] ?? 0)));
  off.slice(1).forEach((gap, i) => { assert.ok(gap <= (off[i] ?? 0) + 1e-9, `it closes in on its place at ${(i + 1) / 20}`); });
  assert.ok((off.at(-1) ?? 1) < 1e-6);
  assert.ok(Math.max(...steps) < 3 * steps.reduce((sum, step) => sum + step, 0) / steps.length, 'no lurch');
  const [first = 0, last = 0] = [depths[0], depths.at(-1)];
  assert.ok(Math.max(...depths) < Math.max(first, last) * 1.05 && Math.min(...depths) > Math.min(first, last) * 0.95, 'no dive');
});

test('parts of the old page leave to the left first, the model turns all the way, and the new ones fade in at their place', () => {
  const { keep, old, fresh } = model({ keep: HOME, old: [0, 40, 0], fresh: [0, -40, 0] }), focus = ['keep'];
  open([{ id: 'one', shows: ['keep', 'old'], focus, view: view() }, { id: 'two', shows: ['keep', 'fresh'], focus, view: view(90) }]);
  const T = leave(0, 1), now = (p: number) => { renderTransition(T, p); return [...[old, fresh].map(mesh => mesh.visible && Math.sign(Math.round(onScreen(mesh)[0] * 1e3))), keep.visible, T.arriving && [T.arriving.parts.length, Math.round(T.arriving.share * 10) / 10]]; }, turned = () => Math.round(cell().quaternion.angleTo(new THREE.Quaternion()) * 180 / Math.PI);
  assert.deepEqual([now(0.2), turned()], [[-1, false, true, undefined], 9]);
  assert.deepEqual([now(0.75), turned()], [[false, 0, true, [1, 0.5]], 76]);
  assert.deepEqual([now(0.96), turned()], [[false, 0, true, undefined], 90], 'there in full before the page begins');
  assert.deepEqual([now(1), turned()], [[false, 0, true, undefined], 90]);
});

test('a scene larger than what stays is only seen upright: the model has turned before it comes in, and turns after it has left', () => {
  model({ panel: HOME, frame: [0, 300, 0], printer: [300, 0, 0], screw: [0, 20, 0] });
  const bench = { id: 'bench', shows: ['panel'], view: view() }, placed = { id: 'on the frame', shows: ['panel', 'frame', 'printer'], view: view(120) }, degrees = (): number => Math.round(cell().quaternion.angleTo(new THREE.Quaternion()) * 180 / Math.PI);
  const turned = (T: ReturnType<typeof leave>, ...shares: number[]): number[] => shares.map(p => { renderTransition(T, p); return degrees(); });
  open([bench, placed, { ...bench, id: 'bench again' }]);
  const comes = leave(0, 1), whileComing = turned(comes, 0, 0.56, 0.75, 1);
  assert.deepEqual([whileComing, turned(leave(1, 2), 0, 0.2, 0.33, 1)], [[0, 120, 120, 120], [120, 120, 120, 0]]);
  open([bench, { id: 'one screw', shows: ['panel', 'screw'], focus: ['panel'], view: view(120) }, { ...placed, id: 'frame with it', shows: ['panel', 'screw', 'frame', 'printer'] }]);
  assert.equal(comes.dur, 500, 'one after the other in the time the step always took');
  const small = leave(0, 1), [half = 0] = turned(small, 0.56);
  assert.ok(half > 60 && half < 80, 'a small part comes in while the model turns on');
  model({ left: [-90, 0, 0], right: [90, 0, 0], near: [100, 0, 0], far: [300, 0, 0], farther: [-300, 0, 0] });
  const pair = ['left', 'right'];
  open([{ id: 'left', shows: pair, focus: ['left'] }, { id: 'right', shows: [...pair, 'near'], focus: ['right'] }, { id: 'right in the machine', shows: [...pair, 'far', 'farther'], focus: ['right'] }]);
  const [near = 0, far = 0] = [1, 2].map(to => leave(0, to).dur);
  assert.ok(near > 500 && far === near, 'where nothing turns, the camera keeps the time of its way');
});

test('a stage that plays again slides its last page out and its first one in, also what both show', () => {
  const { a } = model({ a: HOME });
  open([{ id: 'one', shows: ['a'], view: view() }, { id: 'two', shows: ['a'], view: view() }]);
  const T = leave(1, 0, true), slid = [0.2, 0.5, 0.8, 1].map(p => { renderTransition(T, p); return a.visible && Math.sign(Math.round(onScreen(a)[0] * 1e3)); });
  assert.deepEqual(slid, [-1, false, 1, 0]);
});

test('new parts fade in where their way begins, however the step is told, and only a page with nothing of the old one slides', () => {
  const { a, unit } = model({ keep: HOME, unit: [0, -40, 0], a: [0, 40, 0] }), moves = [{ parts: ['a'], start: 0, ms: 500, from: [0, 0, 30] as Vec, to: HOME }];
  const turn = (pages: Parameters<typeof open>[0]) => { open(pages); const T = leave(0, 1); return [T.crossSlide, ...[0.3, 0.75, 0.96].map(p => { renderTransition(T, p); return a.visible && [Math.round(a.position.x), a.position.y, a.position.z, T.arriving ? Math.round(T.arriving.share * 10) / 10 : 1]; })]; };
  const waits = [false, false, [0, 40, 30, 0.5], [0, 40, 30, 1]], old = { id: 'one', shows: ['keep'] }, next = { id: 'two', shows: ['keep', 'a'], moves };
  assert.deepEqual([turn([old, next]), turn([old, next, { id: 'more', shows: ['keep', 'a'], follows: true }])], [waits, waits], 'in one movement or in two');
  assert.deepEqual(turn([{ id: 'bench', shows: ['unit'] }, { id: 'two', shows: ['unit', 'keep', 'a'], moves }]), waits, 'what was built on the bench stays, and all around it fades in');
  assert.ok(unit.visible);
  const [scene, before, ...sliding] = turn([{ id: 'bench', shows: ['unit'] }, next]);
  assert.deepEqual([scene, before, sliding.map(spot => Array.isArray(spot) && (spot[0] ?? 0) > 0 && spot[3])], [true, false, [1, 1]], 'nothing stays, so the new scene slides in');
});

test('a project the guide is built into comes in like any new part, and as long as it stays the scene does not slide', () => {
  model({ bench: HOME, keep: [0, 40, 0], other: [0, -40, 0], 'occ|dummy': [0, 0, 20] });
  const beside = partner('dummy'), turn = (from: number, to: number) => { const T = leave(from, to); return [T.crossSlide, ...[0.3, 0.75, 0.96].map(p => { renderTransition(T, p); return beside.visible && [Math.sign(Math.round(beside.position.x)), !!T.arriving?.parts.includes(beside)]; })]; };
  open([{ id: 'bench', shows: ['bench'] }, { id: 'alone', shows: ['keep'] }, { id: 'in place', shows: ['keep', 'occ|dummy'] }, { id: 'goes on', shows: ['other', 'occ|dummy'] }]);
  assert.deepEqual(turn(1, 2), [false, false, [0, true], [0, false]], 'it fades in around what stays');
  assert.deepEqual(turn(2, 3), [false, [0, false], [0, false], [0, false]], 'it stays, though every part of the guide changes');
  assert.deepEqual(turn(0, 2), [true, false, [1, false], [1, false]], 'it slides in with a new scene');
  showPage(2, 0);
  assert.deepEqual([beside.visible, beside.position.toArray()], [true, HOME], 'a turn that is broken off leaves it in its place');
});

test('what a belt stands for takes no part in a transition', () => {
  const { gone } = model({ a: HOME, gone: [20, 0, 0] }), shows = ['a', 'gone'];
  gone.removeFromParent();
  open([{ id: 'one', shows }, { id: 'two', shows, view: view(90) }]);
  assert.deepEqual(leave(0, 1).rows.map(({ key, from, to }) => [key, !!from, !!to]), [['a', true, true]]);
});

test('a flat page is seen flat, and a transition to or from it plays in perspective', () => {
  model({ a: HOME });
  ST.cameraO = new THREE.OrthographicCamera();
  open([{ id: 'one', shows: ['a'], view: view() }, { id: 'flat', shows: ['a'], view: view(0, { projection: 'orthographic' }) }, { id: 'flat too', shows: ['a'], view: view(90, { projection: 'orthographic' }) }]);
  const kind = (): string => ST.camera === ST.cameraP ? 'P' : 'O', play = (from: number, to: number) => { const T = leave(from, to); return [0, 0.5, 1].map(p => { renderTransition(T, p); return kind(); }).join(''); };
  assert.deepEqual([play(0, 1), play(1, 2), play(2, 0)], ['PPO', 'OOO', 'OPP']);
  setCursor('cur', 1);
  fitStagePreview();
  const flat = ST.camera as THREE.OrthographicCamera, away = flat.position.distanceTo(ST.controls.target);
  assert.ok(Math.abs(flat.top - away * Math.tan(THREE.MathUtils.degToRad(ST.cameraP.fov) / 2)) < 1e-9, 'as large as in perspective');
});

test('from one corner to another the view draws back until both are in the picture, and takes longer the farther it goes', () => {
  const corners = { left: [-90, 0, 0] as Vec, right: [90, 0, 0] as Vec }, { left, right } = model({ floor: HOME, ...corners }), shows = ['floor', 'left', 'right'];
  open([{ id: 'left', shows, focus: ['left'], view: view(45) }, { id: 'right', shows, focus: ['right'], view: view(-45) }, { id: 'right again', shows, focus: ['right'], view: view(-45) }]);
  const T = leave(0, 1), edge = Math.tan(35 / 2 * Math.PI / 180), inView = (mesh: THREE.Mesh): boolean => { const [x, y, depth] = onScreen(mesh); return depth > 0 && Math.hypot(x, y) < edge; };
  const seenAt = Array.from({ length: 41 }, (_, step) => { renderTransition(T, step / 40); return [inView(left), inView(right)]; });
  assert.ok(seenAt.every(corner => corner.some(Boolean)), 'one of the two is always in the picture');
  assert.ok(seenAt.some(corner => corner.every(Boolean)), 'and on the way both are');
  assert.deepEqual([seenAt[0], seenAt.at(-1)], [[true, false], [false, true]]);
  assert.ok(T.dur > 1.4 * leave(1, 2).dur, 'a view that stays has nothing to show on the way');
});

test('a part that another stand-in draws on the next page stays where it is, and only what is new comes in', () => {
  const { was, is, bar } = model({ was: [0, 0, 20], is: [0, 0, 20], bar: HOME, other: [0, 0, 20] });
  is.geometry = was.geometry;
  open([{ id: 'slide the jig on', shows: ['was'], view: view() }, { id: 'drill', shows: ['is', 'bar'], view: view(90) }, { id: 'another part', shows: ['other'], view: view() }]);
  const T = leave(0, 1), drawn = (p: number) => { renderTransition(T, p); return [was, is, bar].map(mesh => mesh.visible); };
  assert.equal(T.crossSlide, false);
  assert.deepEqual([drawn(0), drawn(0.2), drawn(0.5), drawn(0.96)], [[false, true, false], [false, true, false], [false, true, false], [false, true, true]]);
  assert.deepEqual(pose(is), pose(was));
  assert.equal(leave(1, 2).crossSlide, true, 'parts of another shape are other parts');
  const again = leave(0, 1, true);
  renderTransition(again, 0.2);
  assert.deepEqual([was.visible, is.visible], [true, false], 'a stage that plays again slides out what was on screen');
  is.rotation.z = Math.PI;
  assert.equal(leave(0, 1).crossSlide, true, 'the same shape turned round is another part');
});
