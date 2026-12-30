import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright';
import { browserTests, moduleDocument, pagesOf } from '../tests/browser_page.support.ts';
import { slidingBelt } from '../core/configure-travel.support.ts';

const SCENE = moduleDocument('config', '<canvas style="position:fixed;left:20px;top:30px;width:400px;height:320px"></canvas>', `
  import * as THREE from 'three';
  import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
  import { bindConfigureDrag } from 'core/configure-drag.js';
  import { motionFor } from 'core/configure-travel.js';
  import { createInstalledBelt } from 'core/belt-driver/index.js';
  import { travelBelt } from 'core/belt-driver/travel.js';
  const canvas = document.querySelector('canvas'), spreadRoot = new THREE.Group();
  const camera = new THREE.OrthographicCamera(-200, 200, 160, -160, 1, 1000);
  camera.position.z = 500;
  const controls = new OrbitControls(camera, canvas);
  controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
  controls.update();
  const handle = new THREE.Mesh(new THREE.BoxGeometry(50, 30, 20));
  const guard = new THREE.Mesh(new THREE.BoxGeometry(10, 30, 10));
  guard.position.set(-20, 0, 30);
  const beam = new THREE.Mesh(new THREE.BoxGeometry(320, 25, 10));
  beam.position.z = -20;
  const { ribbon, teeth, geometry } = createInstalledBelt({ stationCount: 128, toothCount: 340, toothDepth: 0.75, toothWidth: 9, withUv: true });
  ribbon.position.z = -12;
  spreadRoot.add(handle, guard, beam, ribbon);
  const project = { id: 'table', cell: spreadRoot, registry: new Map([['occ|block', { meshes: [handle] }]]) };
  const belt = { ...${JSON.stringify(slidingBelt(150))}, mesh: ribbon, teeth, widthMm: 9, contacts: new Map() };
  travelBelt(belt, project.registry)(0, 0);
  const motion = motionFor({ projects: [project] }, project, {
    x: [-90, 110], y: [-65, 50], carriage: 'block', beam: [beam], belts: [belt],
  });
  const draw = () => spreadRoot.updateMatrixWorld(true);
  draw();
  let grabs = 0;
  window.release = bindConfigureDrag({ camera, controls, canvas, spreadRoot }, [motion], () => grabs++, draw);
  window.controls = controls;
  const positions = geometry.getAttribute('position'), y0 = positions.getY(0), count = teeth.count;
  window.state = () => ({ grabs, cursor: canvas.style.cursor, x: handle.position.x, y: handle.position.y,
    aligned: beam.position.x === 0 && beam.position.y === handle.position.y && count === teeth.count &&
      Math.abs(positions.getX(0) - 5 - handle.position.x) < 1e-5 && Math.abs(positions.getY(0) - y0 - handle.position.y) < 1e-5,
    camera: camera.position.toArray(), zoom: camera.zoom, target: controls.target.toArray() });
  document.body.dataset.ready = '1';
`);
const at = browserTests(() => ({ '/scene': SCENE }));
const withScene = (run: (page: Page) => Promise<void>, hasTouch = false) => pagesOf(at)(async page => {
  await page.goto(at.base + '/scene');
  await page.locator('body[data-ready="1"]').waitFor({ state: 'attached' });
  await run(page);
}, { viewport: { width: 460, height: 400 }, hasTouch });

interface State { grabs: number; cursor: string; x: number; y: number; aligned: boolean; camera: number[]; zoom: number; target: number[] }
const state = (page: Page) => page.evaluate(() => (window as unknown as { state(): State }).state());
const dispose = (page: Page) => page.evaluate(() => (window as unknown as { release(): void }).release());
const cursor = (page: Page, expected: string) => page.waitForFunction(value => document.querySelector('canvas')?.style.cursor === value, expected);

test('the frontmost part wins, a captured mouse reaches every stop, and leaving Configure during a second drag releases it', () => withScene(async page => {
  const { mouse } = page, before = await state(page);
  await mouse.click(200, 190);
  assert.deepEqual(await state(page), before, 'a guard hides the left edge of the handle');
  await mouse.move(225, 190);
  await cursor(page, 'grab');
  await mouse.down();
  await cursor(page, 'grabbing');
  for (const [px, py, x, y] of [[35, 40, -90, 50], [450, 40, 110, 50], [450, 370, 110, -65], [35, 370, -90, -65], [255, 180, 30, 10]] as const) {
    await mouse.move(px, py);
    await page.waitForFunction(([a, b]) => {
      const now = (window as unknown as { state(): State }).state();
      return now.aligned && Math.abs(now.x - Number(a)) < 1e-6 && Math.abs(now.y - Number(b)) < 1e-6;
    }, [x, y]);
  }
  await mouse.up();
  assert.deepEqual((await state(page)).camera, before.camera);
  await mouse.down();
  await mouse.move(325, 210);
  await dispose(page);
  await mouse.move(420, 200);
  await mouse.up();
  assert.deepEqual(await state(page), { ...before, grabs: 2 });
}));

test('orbit, pan and wheel zoom remain with the camera', () => withScene(async page => {
  const { mouse } = page, before = await state(page);
  await mouse.move(220, 190);
  await mouse.down({ button: 'right' });
  await mouse.move(245, 220, { steps: 3 });
  await mouse.up({ button: 'right' });
  assert.notDeepEqual((await state(page)).camera, before.camera);
  await mouse.move(320, 240);
  await mouse.down({ button: 'middle' });
  await mouse.move(350, 205, { steps: 3 });
  await mouse.up({ button: 'middle' });
  assert.notDeepEqual((await state(page)).target, before.target);
  await mouse.wheel(0, -180);
  await page.waitForFunction(() => (window as unknown as { state(): State }).state().zoom > 1);
  assert.equal((await state(page)).grabs, 0);
}));

test('grabbing after an orbit stops the camera at the picked point and keeps damping for the next gesture', () => withScene(async page => {
  await page.evaluate(() => { (window as unknown as { controls: { enableDamping: boolean } }).controls.enableDamping = true; });
  await page.mouse.move(80, 90);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(120, 110);
  await page.mouse.up({ button: 'right' });
  const before = await state(page);
  await page.mouse.move(220, 190);
  await page.mouse.down();
  await cursor(page, 'grabbing');
  const enabled = await page.evaluate(() => {
    const { controls } = window as unknown as { controls: { enableDamping: boolean; update(): void } };
    for (let i = 0; i < 10; i++) controls.update();
    return controls.enableDamping;
  });
  const after = await state(page);
  assert.ok(enabled);
  assert.ok(after.camera.every((v, i) => Math.abs(v - Number(before.camera[i])) < 1e-8));
  await page.mouse.up();
}));

test('a finger drags the handle, cancellation ends capture and a new gesture orbits elsewhere', () => withScene(async page => {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchCancel' | 'touchEnd', x?: number, y?: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined || y === undefined ? [] : [{ x, y, id: 1 }] });
  const before = await state(page);
  await touch('touchStart', 220, 190);
  await touch('touchMove', 390, 320);
  await page.waitForFunction(() => {
    const now = (window as unknown as { state(): State }).state();
    return now.x === 110 && now.aligned;
  });
  await touch('touchCancel');
  assert.deepEqual(await state(page), { ...before, grabs: 1, x: 110, y: -65 });
  await touch('touchStart', 70, 90);
  await touch('touchMove', 120, 115);
  await touch('touchEnd');
  const end = await state(page);
  assert.notDeepEqual(end.camera, before.camera);
  assert.deepEqual([end.grabs, end.x, end.y], [1, 110, -65]);
}, true));
