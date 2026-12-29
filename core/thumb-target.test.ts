// The pictures of the stages: how a tile is drawn and scaled down, what stands before the camera, and what happens when the project changes meanwhile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Camera, Color, Object3D, PerspectiveCamera, WebGLRenderTarget } from 'three';
import { at, must } from './checked.js';
import { model, open, type NamedPage } from './model.support.ts';

const THREE = await import('three');
const { captureConfiguredBuildThumb, ensureConsumerBuildThumbs, ensureConsumerStageThumb, ensureCoversBeside, frameProjectedSamples, stageJobs, thumbBufferIsBlank } = await import('./consumer-thumbs.js');
const { REFERENCE_FOV_DEGREES, referenceFovDegrees } = await import('./reference-frame.js');
const { DEFAULT_LIGHT_SETTINGS } = await import('./environment.js');
const { ST } = await import('./state.js');
const { CURSOR_STATE, setCursor } = await import('./state-cursor.js');
const { guideOf, openTestGuide } = await import('./guide.support.ts');
const { openBuild, tree } = await import('./build-scene.support.ts');
const { allPartners, currentBuild } = await import('./build-projects.js');
const { OVERLAY_LAYER, registerSceneGenerator } = await import('./project-plugins.js');
const { guideOfPartner, openGuideOfBuild } = await import('./open-guide.js');
const { GUIDE_STATE, setGuide } = await import('./state-guide.js');
const { CONFIGURATION_STATE, setConfiguration } = await import('./state-configuration.js');
const { MATRIX_STATE } = await import('./state-matrix.js');
const { datasetRow } = await import('./state-doubles.support.ts');
const { setProject } = await import('./state-project.js');
const { setSurfaces } = await import('./state-surfaces.js');
const { createThumbCaptureTarget, outputPassDefines, OUTPUT_PASS_FRAGMENT } = await import('./thumb-target.js');

const W = 800, H = 450, SCENE = {} as Object3D, VIEW = {} as Camera;
/** A renderer that notes what it is asked, and shows `seen` each scene it draws. */
function renderer({ alpha = 31, fails = false, seen }: { alpha?: number; fails?: boolean; seen?: (camera: Camera) => void } = {}) {
  const calls: string[] = [], before = {} as WebGLRenderTarget;
  let clear = [0xabcdef, 1];
  return {
    calls, getRenderTarget: () => before,
    setRenderTarget: (target: WebGLRenderTarget | null) => { calls.push(target === before ? 'back' : `to ${String(target?.width)}x${String(target?.height)}`); },
    render: (_scene: Object3D, camera: Camera) => { calls.push('draw'); if (fails) throw new Error('render failed'); if (camera instanceof THREE.PerspectiveCamera) seen?.(camera); },
    readRenderTargetPixels: (_target: WebGLRenderTarget, _x: number, _y: number, w: number, h: number, into: Uint8Array) => { calls.push(`read ${w}x${h}`); into.fill(alpha); },
    getClearColor: (into: Color) => into.set(at(clear, 0)), getClearAlpha: () => at(clear, 1), setClearColor: (color: Color | number, alpha: number) => { clear = [new THREE.Color(color).getHex(), alpha]; },
  };
}
/** A page with canvases that draw nothing. */
function canvases() {
  const canvas = () => {
    const own = { width: 0, height: 0, getContext: () => context, toDataURL: () => 'picture' };
    const known: Record<string, unknown> = { canvas: own, createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }) };
    const context: unknown = new Proxy(known, { get: (target, key: string) => target[key] ?? (() => ({ addColorStop: () => undefined })) });
    return own;
  };
  Object.assign(globalThis, { getComputedStyle: () => ({ getPropertyValue: () => '' }), requestAnimationFrame: (run: () => void) => setImmediate(run), document: { createElement: canvas, body: { classList: { contains: () => false } }, documentElement: { dataset: {} }, querySelectorAll: () => [], querySelector: () => null, getElementById: () => null } });
}

/** Puts the open guide before a renderer. */
function show(seen: (camera: Camera) => void, options: { alpha?: number; fails?: boolean } = {}): string[] {
  const page = renderer({ ...options, seen });
  const [keyLight, fillLight, rimLight] = [0, 1, 2].map(() => new THREE.DirectionalLight());
  Object.assign(ST, { _thumbCache: null, scene: new THREE.Scene().add(ST.spreadRoot), L: { ...DEFAULT_LIGHT_SETTINGS }, keyLight, fillLight, rimLight, _envQ: new THREE.Quaternion(), lightCenter: new THREE.Vector3(), lightRadius: 1, pmrem: { fromEquirectangular: () => ({ texture: null, dispose: () => undefined }) }, renderer: page });
  return page.calls;
}

test('a tile is drawn at twice its size, and only the finished tile is read', () => {
  const page = renderer(), target = createThumbCaptureTarget(page, W, H), pixels = target.capture(SCENE, VIEW);
  assert.deepEqual(page.calls, ['to 1600x900', 'draw', 'to 800x450', 'draw', 'back', 'read 800x450'], 'the scene, then its tones, and only then it is read');
  assert.deepEqual([target.width, target.height, pixels.length, pixels[0]], [W, H, W * H * 4, 31]);
  assert.equal(target.capture(SCENE, VIEW), pixels, 'its memory is used again');
  target.dispose();
});

test('a picture that cannot be drawn is an error, and the screen gets its place back', () => {
  const page = renderer({ fails: true });
  assert.throws(() => createThumbCaptureTarget(page, W, H).capture(SCENE, VIEW), /render failed/);
  assert.deepEqual(page.calls, ['to 1600x900', 'draw', 'back']);
});

test('a tile has the tones of the model on the screen', () => {
  assert.deepEqual([{ toneMapping: THREE.AgXToneMapping, outputColorSpace: THREE.SRGBColorSpace }, { toneMapping: THREE.ACESFilmicToneMapping, outputColorSpace: THREE.LinearSRGBColorSpace }, { toneMapping: THREE.NoToneMapping, outputColorSpace: THREE.SRGBColorSpace }, {}].map(look => outputPassDefines(look)),
    [{ SUPERSAMPLE: '2', AGX_TONE_MAPPING: '', SRGB_TRANSFER: '' }, { SUPERSAMPLE: '2', ACES_FILMIC_TONE_MAPPING: '' }, { SUPERSAMPLE: '2', SRGB_TRANSFER: '' }, { SUPERSAMPLE: '2', SRGB_TRANSFER: '' }]);
  const steps = ['texture2D(tDiffuse', 'if(color.a>0.0) color.rgb/=color.a;', '#ifdef LINEAR_TONE_MAPPING', '#ifdef SRGB_TRANSFER', 'void main', 'sum+=vec4(color.rgb*color.a,color.a);'].map(step => OUTPUT_PASS_FRAGMENT.indexOf(step));
  assert.ok(at(steps, 0) >= 0 && steps.every((step, i) => !i || step > at(steps, i - 1)), 'a see-through edge gets its own colour back before the tones are set, or it turns dark: ' + steps.join());
  assert.doesNotMatch(OUTPUT_PASS_FRAGMENT.slice(at(steps, 4)), /ToneMapping|texture2D/, 'the four samples of a pixel are averaged as they are seen, so one bright sample does not whiten it');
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

test('the tile of a stage is its first picked page, and one picked for the builds without a later one gives way to a later one', () => {
  const picked = (...tiles: (true | 'else' | undefined)[]): string[] => {
    const guide = open(tiles.map((_, at): NamedPage => ({ id: String(at), shows: ['a'] })));
    guide.pages.forEach((page, i) => { const tile = tiles[i]; if (tile) page.tile = tile; });
    openTestGuide(guide);
    return stageJobs().map(({ page }) => page.id);
  };
  assert.deepEqual([picked(undefined, undefined), picked(true, true), picked('else', undefined), picked('else', 'else', true, undefined), picked(true, 'else', true)], [['1'], ['0'], ['0'], ['2'], ['0']]);
});

test('each picture of a stage is shown at once and gives the view back, and they stop when the project changes', { timeout: 20_000 }, async () => {
  canvases();
  Object.assign(document.documentElement, { dataset: { builderBundle: 'c'.repeat(64) } });
  const { warn } = console;
  console.warn = () => undefined;
  try {
    for (const [change, on, made, none] of [['never', 0, ['Stage', 'More'], []], ['at once', 0, [], []], ['after one', 1, ['Stage'], []], ['a picture fails', 1, [], ['Stage', 'More']]] as const) {
      const kept = new Map<string, string>();
      Object.assign(globalThis, { sessionStorage: { get length() { return kept.size; }, key: (i: number) => [...kept.keys()][i] ?? null, getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } } });
      const { b } = model({ a: [0, 0, 0], b: [200, 0, 0] });
      const guide = open([{ id: 'one', shows: ['a'] }, { id: 'two', shows: ['a', 'b'] }]);
      guide.stages.push({ id: 'more', label: 'More' });
      at(guide.pages, 1).stage = 1;
      openTestGuide(guide);
      setSurfaces('builderOn', true);
      setProject('DS', datasetRow({ id: 'one' }));
      setCursor('cur', on);
      setCursor('t', 0.5);
      const other = () => { setProject('DS', datasetRow({ id: 'two' })); }, shown: string[] = [], quiet: string[] = [];
      const calls = show(() => { if (change === 'after one') other(); }, { fails: change === 'a picture fails' });
      Object.assign(ST, { fitAspect: null });
      Object.assign(ST.cameraP, { aspect: 2.2, fov: 41 });
      const view = () => [ST.fitAspect, ST.cameraP.aspect, ST.cameraP.fov, ST.renderer.getClearColor(new THREE.Color()).getHex(), ST.renderer.getClearAlpha(), CURSOR_STATE.cur, CURSOR_STATE.t], screen = view();
      ensureConsumerBuildThumbs((stage, cover) => {
        if (!cover) { quiet.push(stage); return; }
        shown.push(stage); assert.deepEqual([cover, view()], ['picture', screen], 'a stage opened between two pictures is framed for the screen');
      });
      if (change === 'at once') other();
      while (ST._thumbCache?.running !== false) await new Promise(resolve => setImmediate(resolve));
      const cache = must(ST._thumbCache as unknown as { complete: boolean; error: string; thumbs: object } | null, 'the pictures');
      assert.deepEqual([shown, Object.keys(cache.thumbs), cache.complete, cache.error, kept.size], [made, made, change === 'never', change === 'a picture fails' ? 'render failed' : '', change === 'never' ? 1 : 0], change + ': only a finished set is kept for the next visit');
      assert.deepEqual(quiet, none, change + ': a stage stops waiting for a picture that does not come, and a project that is gone is told nothing');
      if (change === 'never') {
        Reflect.deleteProperty(cache.thumbs, 'More');
        ensureConsumerBuildThumbs(stage => { quiet.push(stage); });
        await Promise.resolve();
        assert.deepEqual(quiet, ['More'], 'a page opened again does not wait for a picture that never came');
      }
      assert.deepEqual([view(), change === 'at once' || b.visible], [screen, change === 'at once' || on === 1], change + ': the page the reader was on comes back');
      assert.equal(calls.at(-1), { never: 'draw', 'at once': undefined, 'after one': 'read 800x450', 'a picture fails': 'back' }[change], change + ': the screen is drawn again once all are made');
    }
  } finally { console.warn = warn; }
});

test('the pictures of a project beside come from its own guide, once its model is there, and what did not load is tried again', { timeout: 20_000 }, async () => {
  canvases();
  model({ a: [0, 0, 0] });
  const box: [[number, number, number], [number, number, number]] = [[0, 0, 0], [10, 10, 10]], side = (part: string, ...stages: string[]) => ({ matrix: tree({ [part]: ['X', 'Y'] }, [part]), boxes: { [part]: box }, guide: guideOf(stages.map(stage => ({ id: stage, stage, shows: ['occ|' + part] }))) }), sides = { rail: side('beam', 'Cut', 'Drill'), slider: side('left', 'Slide') };
  const at = openBuild('slider', { sides, pairs: [{ projects: ['rail', 'slider'], rows: [] }] }), { warn } = console, drawn: unknown[] = [], shown: string[] = [], quiet: string[] = [];
  setGuide('GUIDE', sides.slider.guide);
  openGuideOfBuild();
  setSurfaces('builderOn', true);
  registerSceneGenerator({ id: 'made', phase: 'after-contributors', applies: () => false, load: () => Promise.resolve(), sync: () => ({ registryChanged: false }), dispose: () => undefined, syncCameraLayers: camera => { camera?.layers[allPartners().some(({ id }) => id === 'slider') ? 'enable' : 'disable'](OVERLAY_LAYER); } });
  show(({ layers }) => { drawn.push(String(GUIDE_STATE.OPEN?.pages.map(({ id }) => id).join()) + (layers.isEnabled(OVERLAY_LAYER) ? ' and what is made for it' : '')); });
  const kept: string[] = [], choose = (code: string) => { setConfiguration('treeCfg', { ...CONFIGURATION_STATE.treeCfg, [must(MATRIX_STATE.MAT?.combination, 'both').field('slider.left')]: code }); };
  Object.assign(document.documentElement, { dataset: { builderBundle: 'c'.repeat(64) } });
  Object.assign(globalThis, { sessionStorage: Object.defineProperties({}, { getItem: { value: () => null }, setItem: { value: (key: string) => { kept.push(key); } }, removeItem: { value: () => undefined } }) });
  const own = GUIDE_STATE.OPEN, beside = must(guideOfPartner(currentBuild(), at('rail')), 'the guide beside'), look = (shapes: () => Promise<void>) => ensureCoversBeside('rail', beside, (stage, cover) => { (cover ? shown : quiet).push(stage); assert.ok(GUIDE_STATE.OPEN === own, 'between two pictures the open guide is back'); }, shapes), until = async (done: () => boolean) => { while (!done()) await new Promise(resolve => setImmediate(resolve)); };
  let told = 0;
  console.warn = () => { told++; };
  try {
    look(() => Promise.reject(new Error('offline')));
    await until(() => told > 0);
    assert.deepEqual([shown, quiet, drawn], [[], ['Cut', 'Drill'], []], 'its stages stop waiting');
    let arrive: () => void = () => undefined;
    const covers = look(() => new Promise(resolve => { arrive = resolve; }));
    ensureConsumerBuildThumbs(stage => { shown.push(stage); });
    await until(() => shown.length > 0);
    arrive();
    await until(() => shown.length > 2);
    assert.deepEqual([shown, covers, [...new Set(drawn)]], [['Slide', 'Cut', 'Drill'], { Cut: 'picture', Drill: 'picture' }, ['Slide', 'Cut,Drill and what is made for it']], 'the own pictures do not wait for the model of another project');
    assert.equal(ST.camera.layers.isEnabled(OVERLAY_LAYER), false, 'the view of the reader is as before');
    let asked = false;
    assert.equal(look(() => { asked = true; return Promise.resolve(); }), covers);
    assert.equal(asked, false, 'and they are drawn once');
    await until(() => kept.length > 1);
    choose('Y');
    ensureConsumerBuildThumbs(stage => { shown.push(stage); });
    assert.deepEqual(look(() => Promise.resolve()), {}, 'another choice around them asks for other pictures');
    await until(() => shown.length > 5);
    choose('X');
    assert.deepEqual(shown.slice(3), ['Slide', 'Cut', 'Drill'], 'the own pictures come first, however soon the other model is there');
    for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(quiet.length, 2, 'nothing else went without');
    assert.equal(kept.length, 3, 'and pictures that are ready when the choice is gone are not kept for the new one');
  } finally { console.warn = warn; }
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
      canvases();
      model({ a: [0, 0, 0] });
      let away = 0;
      show(view => { away ||= view.position.distanceTo(ST.controls.target); }, { alpha });
      assert.equal(captureConfiguredBuildThumb(), picture);
      assert.ok(away > 10 && away < 4000, String(away));
      assert.deepEqual(ST.camera.position.toArray(), [0, 0, 100], 'and the view on the screen comes back');
    }
  } finally { console.warn = warn; }
});
