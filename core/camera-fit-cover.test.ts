// How far away the camera stands: a subject fills the asked share of the 4:3 frame, whatever its shape and depth, and stays in it while it turns.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = { search: '', pathname: '/builder.html' } as unknown as Location;
globalThis.document = { body: { classList: { contains: () => false } }, querySelectorAll: () => [], querySelector: () => null, documentElement: { dataset: {} } } as unknown as Document;
const THREE = await import('three');
const { configureIso, fitCover, projectPictureDir, rectFit, revolvedSamples } = await import('./camera-fit.js');
const { at } = await import('./checked.js');
const { REFERENCE_FOV_DEGREES } = await import('./reference-frame.js');
const { ST } = await import('./state.js');
const { SETTINGS_STATE, setSettings } = await import('./state-settings.js');

const FRONT = new THREE.Vector3(0, 0.578, 0.816).normalize(), LEVEL = new THREE.Vector3(0, 0, 1);
const points = (samples: ArrayLike<number>) => Array.from({ length: samples.length / 3 }, (_, i) => new THREE.Vector3(at(samples, i * 3), at(samples, i * 3 + 1), at(samples, i * 3 + 2)));
const box = (x: number, y: number, z: number) => [-1, 1].flatMap(a => [-1, 1].flatMap(b => [-1, 1].flatMap(c => [a * x, b * y, c * z])));
const near = (actual: number, expected: number, within: number, what: string) => { assert.ok(Math.abs(actual - expected) <= within, `${what}: ${actual}, not ${expected}`); };
/** How much of the width and the height of the frame the samples take, seen from where the fit puts the camera. */
function seen(samples: ArrayLike<number>, { target, f, dist }: ReturnType<typeof rectFit>): [width: number, height: number] {
  const camera = new THREE.PerspectiveCamera(REFERENCE_FOV_DEGREES, 4 / 3, 0.1, 1e5);
  camera.position.copy(target).addScaledVector(f, dist);
  camera.lookAt(target);
  camera.updateMatrixWorld(true);
  const shown = points(samples).map(point => point.project(camera));
  return [Math.max(...shown.map(({ x }) => Math.abs(x))), Math.max(...shown.map(({ y }) => Math.abs(y)))];
}

test('a subject fills the asked share of the frame on its tighter side, however deep it is', () => {
  for (const cover of [1, 0.87, 0.6]) {
    const [width, height] = seen(box(400, 60, 5), rectFit(box(400, 60, 5), LEVEL, 1, cover));
    near(width, cover, 1e-3, 'wide');
    assert.ok(height < cover);
  }
  const [width, height] = seen(box(40, 400, 5), rectFit(box(40, 400, 5), LEVEL, 1, 0.87));
  near(height, 0.87, 1e-3, 'tall');
  assert.ok(width < 0.87);
  for (const depth of [5, 900]) near(Math.max(...seen(box(300, 100, depth), rectFit(box(300, 100, depth), FRONT, 1, 0.87))), 0.87, 1e-3, `${depth} deep`);
  for (const away of [1.18, 1.9]) near(rectFit(box(400, 60, 5), FRONT, away, 1).dist, rectFit(box(400, 60, 5), FRONT, 1, 1).dist * away, 1e-9, 'as many times farther away as asked');
  assert.deepEqual([{ cover: 0.87 }, {}, { cover: 4 }, undefined].map(options => fitCover(options)), [0.87, 1, 1, 1]);
});

test('the distance is the same on every screen', () => {
  ST.canvas = { clientWidth: 1440, clientHeight: 900 } as unknown as HTMLCanvasElement;
  const away = [4 / 3, 16 / 9, 1, 390 / 844, 2.4].map(aspect => { ST.fitAspect = aspect; return rectFit(box(400, 60, 5), LEVEL, 1, 0.87).dist; });
  delete ST.fitAspect;
  for (const dist of away) near(dist, at(away, 0), 1e-9, 'the distance');
});

test('a model that turns is framed for the whole turn', () => {
  const pts = box(200, 50, 200), swept = revolvedSamples(pts), orbit = (samples: ArrayLike<number>) => [Math.max(...points(samples).map(({ x, z }) => Math.hypot(x, z))), Math.max(...points(samples).map(({ y }) => Math.abs(y)))];
  assert.equal(swept.length, pts.length * 16);
  orbit(swept).forEach((size, i) => { near(size, at(orbit(pts), i), 1e-9, 'every point stays on its circle'); });
  const turning = rectFit(swept, FRONT, 1, 0.87), up = new THREE.Vector3(0, 1, 0);
  assert.ok(turning.dist > rectFit(pts, FRONT, 1, 0.87).dist * 1.2);
  const widest = Math.max(...Array.from({ length: 72 }, (_, i) => seen(points(pts).flatMap(point => point.applyAxisAngle(up, i * Math.PI / 36).toArray()), turning)).flat());
  assert.ok(widest <= 1 && Math.abs(widest - 0.87) <= 0.02, String(widest));
  const round = Array.from({ length: 32 }, (_, i) => i * Math.PI / 16).flatMap(a => [40, -40].flatMap(y => [200 * Math.cos(a), y, 200 * Math.sin(a)])), still = rectFit(round, FRONT, 1, 0.87).dist;
  near(rectFit(revolvedSamples(round), FRONT, 1, 0.87).dist, still, still * 0.005, 'a round one needs no more room');
});

test('the picture of a project is taken from its own side, else from where Configure looks', () => {
  const { BUILDER_SETTINGS: before } = SETTINGS_STATE;
  setSettings('BUILDER_SETTINGS', { ...before, projectPresentation: { side: { thumbnailDir: [-2, 0, 0] }, broken: { thumbnailDir: [0, 0, 0] } } });
  try {
    assert.deepEqual(projectPictureDir('side').toArray(), [-1, 0, 0]);
    for (const project of ['other', 'broken']) assert.ok(projectPictureDir(project).equals(configureIso()), project);
    setSettings('BUILDER_SETTINGS', { ...before, cfgCameraDir: [0, 1, 0] });
    assert.deepEqual([[1, 0, 0], []].map(own => { setSettings('cfgCamDir', own); return configureIso().toArray(); }), [[1, 0, 0], [0, 1, 0]], 'a view a plugin gave back leaves the one of the settings');
  } finally {
    setSettings('BUILDER_SETTINGS', before);
    setSettings('cfgCamDir', []);
  }
});
