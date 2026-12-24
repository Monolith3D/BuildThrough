// The pictures of the stages: how a tile is drawn and scaled down, what stands before the camera, and what happens when the project changes meanwhile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Camera, Object3D, PerspectiveCamera, WebGLRenderTarget } from 'three';
import { at, must } from './checked.js';
import { model, open, type NamedPage } from './model.support.ts';

const THREE = await import('three');
const { captureConfiguredBuildThumb, ensureConsumerBuildThumbs, ensureConsumerStageThumb, frameProjectedSamples, thumbBufferIsBlank } = await import('./consumer-thumbs.js');
const { REFERENCE_FOV_DEGREES, referenceFovDegrees } = await import('./reference-frame.js');
const { DEFAULT_LIGHT_SETTINGS } = await import('./environment.js');
const { ST } = await import('./state.js');
const { CURSOR_STATE, setCursor } = await import('./state-cursor.js');
const { openTestGuide } = await import('./guide.support.ts');
const { datasetRow } = await import('./state-doubles.support.ts');
const { setProject } = await import('./state-project.js');
const { setSurfaces } = await import('./state-surfaces.js');
const { contextMaxSamples, createThumbCaptureTarget, outputPassDefines, OUTPUT_PASS_FRAGMENT } = await import('./thumb-target.js');

const W = 800, H = 450, SCENE = {} as Object3D, VIEW = {} as Camera;
/** A renderer that notes what it is asked, and shows `seen` each scene it draws. */
function renderer({ context = { MAX_SAMPLES: 1, getParameter: () => 8 }, fails = false, seen }: { context?: unknown; fails?: boolean; seen?: (camera: Camera) => void } = {}) {
  const calls: string[] = [], before = {} as WebGLRenderTarget;
  return {
    calls, getContext: () => { if (context === 'lost') throw new Error('context lost'); return context; }, getRenderTarget: () => before,
    setRenderTarget: (target: WebGLRenderTarget | null) => { calls.push(target === before ? 'back' : `to ${String(target?.width)}x${String(target?.height)}`); },
    render: (_scene: Object3D, camera: Camera) => { calls.push('draw'); if (fails) throw new Error('render failed'); if (camera instanceof THREE.PerspectiveCamera) seen?.(camera); },
    readRenderTargetPixels: (_target: WebGLRenderTarget, _x: number, _y: number, w: number, h: number) => { calls.push(`read ${w}x${h}`); },
    getClearColor: () => undefined, getClearAlpha: () => 1, setClearColor: () => undefined,
  };
}
/** The canvases of a page. Each drawImage is noted with its smoothing. */
function canvases(alpha = 31) {
  const drawn: unknown[][] = [], pixels = (w: number, h: number, value = 0) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(value) });
  const canvas = () => {
    const own = { width: 0, height: 0, getContext: () => context, toDataURL: () => 'picture' };
    const known: Record<string, unknown> = { canvas: own, createImageData: (w: number, h: number) => pixels(w, h), getImageData: (_x: number, _y: number, w: number, h: number) => pixels(w, h, alpha),
      drawImage: (_from: unknown, ...box: number[]) => { drawn.push([...box, known.imageSmoothingEnabled, known.imageSmoothingQuality]); } };
    const context: unknown = new Proxy(known, { get: (target, key: string) => target[key] ?? (() => ({ addColorStop: () => undefined })) });
    return own;
  };
  Object.assign(globalThis, { getComputedStyle: () => ({ getPropertyValue: () => '' }), document: { createElement: canvas, body: { classList: { contains: () => false } }, documentElement: { dataset: {} }, querySelectorAll: () => [], querySelector: () => null, getElementById: () => null } });
  return drawn;
}

/** Puts the open guide before a renderer. */
function show(seen: (camera: Camera) => void): void {
  const [keyLight, fillLight, rimLight] = [0, 1, 2].map(() => new THREE.DirectionalLight());
  Object.assign(ST, { _thumbCache: null, scene: new THREE.Scene().add(ST.spreadRoot), L: { ...DEFAULT_LIGHT_SETTINGS }, keyLight, fillLight, rimLight, _envQ: new THREE.Quaternion(), lightCenter: new THREE.Vector3(), lightRadius: 1, pmrem: { fromEquirectangular: () => ({ texture: null, dispose: () => undefined }) }, renderer: renderer({ seen }) });
}

test('a tile is drawn at twice its size and scaled down once, smoothly', () => {
  const drawn = canvases(), page = renderer(), target = createThumbCaptureTarget(page, W, H);
  assert.deepEqual([target.width, target.height, target.renderWidth, target.renderHeight, target.samples, target.supersampled], [W, H, 1600, 900, 0, true]);
  const pixels = target.capture(SCENE, VIEW);
  assert.deepEqual(page.calls, ['to 1600x900', 'draw', 'to 1600x900', 'draw', 'back', 'read 1600x900'], 'the scene, then its tones, and only then it is read, from the frame it was drawn in');
  assert.deepEqual(drawn, [[0, 0, 1600, 900, 0, 0, W, H, true, 'high']]);
  assert.deepEqual([pixels.length, pixels[0]], [W * H * 4, 31]);
  assert.equal(target.capture(SCENE, VIEW), pixels, 'its memory is used again');
  target.dispose();
});

test('more samples are taken only when asked for and as far as the graphics card goes', () => {
  const samples = (options: object) => createThumbCaptureTarget(renderer(), W, H, options).samples;
  assert.deepEqual([{ samples: 4, maxSamples: 2 }, { samples: 4, maxSamples: 0 }, { samples: 1, maxSamples: 8 }, { samples: 4 }].map(samples), [2, 0, 0, 4]);
  assert.deepEqual([undefined, {}, null, 'lost'].map(context => contextMaxSamples(renderer({ context }))), [8, 0, 0, 0]);
});

test('a picture that cannot be drawn is an error, and the screen gets its place back', () => {
  const page = renderer({ fails: true });
  assert.throws(() => createThumbCaptureTarget(page, W, H).capture(SCENE, VIEW), /render failed/);
  assert.deepEqual(page.calls, ['to 1600x900', 'draw', 'back']);
});

test('a tile has the tones of the model on the screen', () => {
  assert.deepEqual([{ toneMapping: THREE.AgXToneMapping, outputColorSpace: THREE.SRGBColorSpace }, { toneMapping: THREE.ACESFilmicToneMapping, outputColorSpace: THREE.LinearSRGBColorSpace }, {}].map(look => Object.keys(outputPassDefines(look))),
    [['AGX_TONE_MAPPING', 'SRGB_TRANSFER'], ['ACES_FILMIC_TONE_MAPPING'], ['SRGB_TRANSFER']]);
  const steps = ['texture2D(tDiffuse', 'if(color.a>0.0) color.rgb/=color.a;', '#ifdef LINEAR_TONE_MAPPING', '#ifdef SRGB_TRANSFER'].map(step => OUTPUT_PASS_FRAGMENT.indexOf(step));
  assert.ok(at(steps, 0) >= 0 && steps.every((step, i) => !i || step > at(steps, i - 1)), 'a see-through edge gets its own colour back before the tones are set, or it turns dark: ' + steps.join());
});

test('the picture of a stage shows its last page at its end, framed in 4:3 as playback leaves it, on every screen', () => {
  canvases();
  const { a, b } = model({ a: [0, 0, 0], b: [200, 0, 0] });
  /** The picture of a stage with a first page and these after it. */
  const picture = (after: { follows?: true; keyed?: true; tile?: true }[], [width = 0, height = 0]: number[]) => {
    let lit: number[] = [], seen: { aspect: number; fov: number; from: number[]; shown: unknown[] } | undefined;
    const moves = [{ parts: ['b'], start: 0, ms: 500, from: [0, 0, 90], to: [0, 0, 0] }] satisfies NamedPage['moves'];
    const guide = open([{ id: 'one', shows: ['a'] }, ...after.map(({ follows }, i): NamedPage => ({ id: 'after' + String(i), shows: ['a', 'b'], opens: i ? ['a', 'b'] : ['a'], focus: ['a', 'b'], moving: ['b'], ...(follows && { follows }), moves }))]);
    after.forEach(({ keyed, tile }, i) => { Object.assign(at(guide.pages, i + 1), keyed && { keyed }, tile && { tile }); });
    openTestGuide(guide);
    ST.canvas = { clientWidth: width, clientHeight: height } as unknown as HTMLCanvasElement;
    ST.cameraP.fov = referenceFovDegrees(width / height);
    show(camera => { lit = [ST.renderer.toneMappingExposure, ST.keyLight.intensity]; const { aspect, fov, position } = camera as PerspectiveCamera; seen ??= { aspect, fov, from: position.toArray().map(Math.round), shown: [a, b].map(({ visible, position: place }) => visible && place.toArray()) }; });
    ST.renderer.toneMappingExposure = 0.7;
    assert.equal(ensureConsumerStageThumb('Stage'), 'picture');
    assert.deepEqual([...lit, ST.renderer.toneMappingExposure], [0.7, ST.L.cameraStrength, 0.7], 'in the light of the model');
    return must(seen, 'what was drawn');
  };
  const desktop = [1600, 900], follows = true, last = picture([{ follows }], desktop), own = picture([{}], desktop).from;
  assert.deepEqual(last, { aspect: W / H, fov: REFERENCE_FOV_DEGREES, from: picture([], desktop).from, shown: [[0, 0, 0], [200, 0, 0]] }, 'the view of the page it follows, with both parts in place');
  assert.notDeepEqual(own, last.from, 'a page of its own has its own view');
  assert.deepEqual([picture([{ follows }, { follows }], desktop).from, picture([{ follows, keyed: true }], desktop).from], [last.from, own], 'a page that follows one that follows goes back to the first, and one that turns the view keeps its own');
  assert.notDeepEqual(picture([{ follows, tile: true }], desktop).from, last.from, 'the page picked for the tile is seen as it is');
  assert.deepEqual(picture([{ follows }], [360, 390]), last, 'a phone makes the same picture');
  assert.ok(referenceFovDegrees(360 / 390) > REFERENCE_FOV_DEGREES, 'although its own view is wider');
});

test('the pictures of the stages stop when the project changes, and the page on screen comes back', { timeout: 20_000 }, async () => {
  canvases();
  Object.assign(document.documentElement, { dataset: { builderBundle: 'c'.repeat(64) } });
  for (const change of ['never', 'at once', 'after one'] as const) {
    const kept = new Map<string, string>();
    Object.assign(globalThis, { sessionStorage: { get length() { return kept.size; }, key: (i: number) => [...kept.keys()][i] ?? null, getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } } });
    model({ a: [0, 0, 0] });
    const guide = open([{ id: 'one', shows: ['a'] }, { id: 'two', shows: ['a'] }]);
    guide.stages.push({ id: 'more', label: 'More' });
    at(guide.pages, 1).stage = 1;
    openTestGuide(guide);
    setSurfaces('builderOn', true);
    setProject('DS', datasetRow({ seq: 'one' }));
    setCursor('cur', 1);
    const other = () => { setProject('DS', datasetRow({ seq: 'two' })); };
    show(() => { if (change === 'after one') other(); });
    ensureConsumerBuildThumbs();
    if (change === 'at once') other();
    while (ST._thumbCache?.running !== false) await new Promise(resolve => setImmediate(resolve));
    const cache = must(ST._thumbCache as unknown as { running: boolean; complete: boolean; thumbs: object } | null, 'the pictures');
    assert.equal(kept.size, change === 'never' ? 1 : 0, change + ': only a finished set is kept for the next visit');
    assert.deepEqual([Object.keys(cache.thumbs).length, cache.complete, cache.running, CURSOR_STATE.cur], [{ never: 2, 'at once': 0, 'after one': 1 }[change], change === 'never', false, change === 'after one' ? 0 : 1], change + ': the page the reader was on comes back, or the one the new project is on');
  }
});

test('the picture of a build holds all of it in the middle, seen as before, and an empty one is no picture', () => {
  const corners = [-1, 1].flatMap(x => [-1, 1].flatMap(y => [-1, 1].flatMap(z => [x * 150, y * 40, z * 150]))), camera = new THREE.PerspectiveCamera(35, 4 / 3, 0.1, 8000), way = new THREE.Vector3(0, 0.577858, 0.816137).normalize();
  const controls = { target: new THREE.Vector3(30, 0, 0), update() { camera.lookAt(this.target); camera.updateMatrixWorld(true); } };
  camera.position.copy(controls.target).addScaledVector(way, 700);
  controls.update();
  frameProjectedSamples(corners, camera, controls, 0.72);
  assert.ok(camera.position.clone().sub(controls.target).normalize().distanceTo(way) < 1e-6);
  const seen = Array.from({ length: 8 }, (_, i) => new THREE.Vector3().fromArray(corners, i * 3).project(camera)), sides = (axis: 'x' | 'y') => { const values = seen.map(point => point[axis]); return [Math.min(...values), Math.max(...values)] as const; };
  const [[left, right], [low, high]] = [sides('x'), sides('y')];
  for (const [size, expected, within] of [[left + right, 0, 0.04], [low + high, 0, 0.04], [Math.max(right - left, high - low) / 2, 0.72, 0.03]] as const) assert.ok(Math.abs(size - expected) <= within, `${size}, not ${expected}`);

  assert.deepEqual([new Uint8Array(16), new Uint8Array([255, 255, 255, 0, 120, 80, 40, 0]), new Uint8Array([0, 0, 0, 0, 10, 20, 30, 1])].map(thumbBufferIsBlank), [true, true, false]);
  const { warn } = console;
  console.warn = () => undefined;
  try {
    for (const [alpha, picture] of [[0, ''], [255, 'picture']] as const) {
      canvases(alpha);
      model({ a: [0, 0, 0] });
      let away = 0;
      show(view => { away ||= view.position.distanceTo(ST.controls.target); });
      assert.equal(captureConfiguredBuildThumb(), picture);
      assert.ok(away > 10 && away < 4000, String(away));
      assert.deepEqual(ST.camera.position.toArray(), [0, 0, 100], 'and the view on the screen comes back');
    }
  } finally { console.warn = warn; }
});
