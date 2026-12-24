// One picture on every screen: a page is framed once against a 4:3 rectangle, and only the field of view differs.
// Run: node --test core/camera-reference-frame.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';

interface Box { left: number; top: number; width: number; height: number; is?: string }
const element = ({ is, ...box }: Box) => ({ is, getBoundingClientRect: () => ({ ...box, right: box.left + box.width, bottom: box.top + box.height }) });
let controls: ReturnType<typeof element>[] = [];
globalThis.document = { body: { classList: { contains: () => false } }, querySelectorAll: (list: string) => controls.filter(({ is }) => !is || list.split(',').includes(is)), querySelector: () => null, documentElement: { style: { setProperty: () => undefined }, dataset: {} } } as unknown as Document;
globalThis.getComputedStyle = (() => ({ display: 'block', visibility: 'visible', opacity: '1' })) as unknown as typeof getComputedStyle;

const THREE = await import('three');
const { must } = await import('./checked.js');
const { REFERENCE_TAN_HALF_H, REFERENCE_TAN_HALF_V, referenceFovDegrees } = await import('./reference-frame.js');
const { ST } = await import('./state.js');
const { applyViewComposition, compositionFrame, refreshViewComposition } = await import('./viewport-safe.js');

const AWAY = 1000, near = (actual: number, expected: number, why: string): void => { assert.ok(Math.abs(actual - expected) < 1e-6, `${why}: ${actual}, not ${expected}`); };
type Camera = InstanceType<typeof THREE.PerspectiveCamera>;
const facing = (camera: Camera): Camera => { camera.position.set(0, 0, AWAY); camera.updateMatrixWorld(true); camera.updateProjectionMatrix(); return camera; };
/** Where the corner of the 4:3 frame lands, from the middle of the screen (0) to its edge (1). */
const cornerOn = (camera: Camera): InstanceType<typeof THREE.Vector3> => new THREE.Vector3(REFERENCE_TAN_HALF_H * AWAY, REFERENCE_TAN_HALF_V * AWAY, 0).project(facing(camera));

test('the whole frame fits every screen, from edge to edge on its tighter side', () => {
  for (const aspect of [2.4, 16 / 9, 4 / 3, 1, 390 / 844]) {
    const { x, y } = cornerOn(new THREE.PerspectiveCamera(referenceFovDegrees(aspect), aspect, 0.1, 1e5));
    near(Math.max(x, y), 1, `at ${aspect}`);
  }
});

/** The camera for a screen with controls over it, and the free band the page is seen in. */
function screen(width: number, height: number, over: Box[]) {
  controls = over.map(element);
  ST.canvas = { ...element({ left: 0, top: 0, width, height }), clientWidth: width, clientHeight: height } as unknown as HTMLCanvasElement;
  ST.camera = ST.cameraP = new THREE.PerspectiveCamera(35, width / height, 0.1, 1e5);
  refreshViewComposition();
  applyViewComposition(ST.cameraP);
  return { camera: facing(ST.cameraP), band: must(compositionFrame(), 'the free band') };
}
test('controls over the screen leave a band that shows the frame in its middle, wherever the band is', () => {
  const phone = screen(390, 844, [{ left: 0, top: 0, width: 390, height: 54 }, { left: 0, top: 441, width: 390, height: 403 }]), centred = screen(390, 844, [{ left: 0, top: 0, width: 390, height: 228.5 }, { left: 0, top: 615.5, width: 390, height: 228.5 }]);
  const landscape = screen(844, 390, [{ left: 0, top: 0, width: 844, height: 54 }, { left: 516, top: 54, width: 328, height: 336 }]);
  assert.deepEqual([phone, landscape].map(({ band: { sx, sy, sw, sh } }) => [sx, sy, sw, sh]), [[0, 54, 390, 387], [0, 54, 516, 336]]);
  near(phone.camera.fov, centred.camera.fov, 'a band that sits higher looks no wider');
  for (const { camera, band } of [phone, centred, landscape]) {
    const middle = new THREE.Vector3().project(camera), corner = cornerOn(camera), pixels = ({ x, y }: { x: number; y: number }) => [(x + 1) / 2 * band.W, (1 - y) / 2 * band.H] as const, [mx, my] = pixels(middle), [cx, cy] = pixels(corner);
    near(mx, band.cx, 'its middle across');
    near(my, band.cy, 'its middle down');
    near(Math.max((cx - mx) / (band.sw / 2), (my - cy) / (band.sh / 2)), 1, 'the frame fills the band');
  }
  controls = [];
  assert.deepEqual([refreshViewComposition(), compositionFrame(), refreshViewComposition()], [true, null, false], 'without controls the whole screen is free again, and that is said once');
});
test('the breadcrumb over Configure moves the model down with a mouse, and leaves it where it was on a touch screen', () => {
  const over = [{ left: 0, top: 0, width: 1440, height: 54, is: '.builder-page-top' }, { left: 16, top: 60, width: 1000, height: 41, is: '#cfgHd' }], top = () => screen(1440, 900, over).band.sy, mouse = top();
  Object.assign(document.documentElement, { classList: { contains: (name: string) => name === 'dev-touch' } });
  try { assert.deepEqual([mouse, top()], [101, 54]); } finally { Object.assign(document.documentElement, { classList: undefined }); }
});
