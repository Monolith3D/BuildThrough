// The turning picture of a part: how it turns, what it gives back when it closes, and when the dialog around it is drawn again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CatalogueSnapshot } from '../core/catalogue.ts';

globalThis.location = ({ search: '', pathname: '/builder.html', hash: '' }) as unknown as Location;
globalThis.window = globalThis as unknown as Window & typeof globalThis;

const THREE = await import('three');
const { ST } = await import('../core/state.ts');
const { bomPreviewOrientation, catalogueToPaint, mountBomPreview, openPartDialog } = await import('./bom-preview.ts');
const { bomRowKey, linkFlag } = await import('./bom-details.ts');
const { configuredBom } = await import('../core/bom.ts');
const { loadCatalogue } = await import('../core/catalogue-client.ts');
const { flagSubject, installFlagReceiver } = await import('../core/flags.ts');
const { installProjectSelectorHooks } = await import('../core/project-selector.ts');
const { billOf, openBuild, tree } = await import('../core/build-scene.support.ts');
import type { FlagReceiver } from '../core/flags.ts';
import type { Side } from '../core/build-scene.support.ts';

const turned = (ms: number) => bomPreviewOrientation(ms, new THREE.Quaternion());

test('the part starts as it is built in, and the same moment always shows the same side', () => {
  assert.deepEqual(turned(0).toArray(), [0, 0, 0, 1]);
  const held = new THREE.Quaternion(), before = bomPreviewOrientation(5123, held).toArray();
  assert.equal(bomPreviewOrientation(9000, held), held, 'the turn is written where it is asked for');
  assert.notDeepEqual(held.toArray(), before);
  assert.deepEqual(bomPreviewOrientation(5123, held).toArray(), before);
});

test('it turns evenly about an axis that keeps changing, and never grows', () => {
  const step = 1000 / 30;
  for (let frame = 0; frame <= 1800; frame++) assert.ok(Math.abs(turned(frame * step).length() - 1) < 1e-12, String(frame));
  const speeds = Array.from({ length: 1800 }, (_, frame) => {
    const { x, y, z, w } = turned(frame * step).invert().premultiply(turned((frame + 1) * step));
    return new THREE.Vector3(x, y, z).multiplyScalar(Math.sign(w)).normalize().multiplyScalar(2 * Math.acos(Math.min(1, Math.abs(w))) / (step / 1000));
  });
  assert.ok(Math.max(...speeds.map(speed => speed.length())) < 1.4, 'less than 81 degrees a second');
  assert.ok(Math.max(...speeds.slice(1).map((speed, i) => speed.distanceTo(speeds[i] as typeof speed))) < 0.04, 'no jump in speed or axis');
  assert.ok(Math.min(...speeds.map(speed => Math.abs(speed.clone().normalize().dot((speeds[0] as typeof speed).clone().normalize())))) < 0.1, 'the axis moves away from where it began');
});

test('every side can be read within twenty seconds', () => {
  const sides = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map(side => new THREE.Vector3(...side)), eye = new THREE.Vector3(-0.6124, 0.5, 0.6124).normalize();
  const views = Array.from({ length: 201 }, (_, i) => eye.clone().applyQuaternion(turned(i * 100).invert()));
  assert.deepEqual(sides.filter(side => !views.some(view => side.dot(view) > Math.cos(42 * Math.PI / 180))), []);
});

test('a picture that cannot be drawn is hidden and gives back everything made for it', () => {
  const given: string[] = [], geometry = new THREE.BoxGeometry(), material = new THREE.MeshBasicMaterial(), teeth = new THREE.InstancedMesh(geometry, material, 1);
  for (const [name, thing] of Object.entries({ geometry, material, teeth })) (thing as { addEventListener(type: 'dispose', listener: () => void): void }).addEventListener('dispose', () => { given.push(name); });
  class Canvas { parentElement = { hidden: false }; getContext = () => ({ createImageData: () => { throw new Error('no memory'); } }); }
  const canvas = new Canvas(), { warn } = console;
  Object.assign(globalThis, { HTMLCanvasElement: Canvas, document: { addEventListener: () => undefined, removeEventListener: () => undefined } });
  Object.assign(ST, { renderer: {}, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera() });
  const registry = new Map([['belt|a', { meshes: [], smartObject: { instance: { previewObject: () => ({ object: new THREE.Group().add(teeth), materials: [material], geometries: [geometry] }) } } }]]) as never;
  console.warn = () => undefined;
  try { mountBomPreview({ querySelector: () => canvas } as unknown as ParentNode, { ids: ['belt|a'], registry }); } finally { console.warn = warn; }
  assert.deepEqual([canvas.parentElement.hidden, given.sort()], [true, ['geometry', 'material', 'teeth']]);
});

test('a dialog is drawn again for a catalogue it has not shown, whoever stored it first', () => {
  const [old, fresh, same] = ['r0', 'r1', 'r1'].map(revision => ({ revision }) as unknown as CatalogueSnapshot) as [CatalogueSnapshot, CatalogueSnapshot, CatalogueSnapshot];
  assert.deepEqual([catalogueToPaint(null, fresh), catalogueToPaint(old, fresh), catalogueToPaint(same, fresh), catalogueToPaint(same, null)], [fresh, fresh, null, null]);
});

test('the part window shows the line of the parts list: its total, its shops, its projects and the same flag', async () => {
  const none = () => undefined, drawn: string[] = [], had = { document: globalThis.document, fetch: globalThis.fetch };
  const element = (): object => ({
    dataset: {}, classList: { add: none, remove: none }, isConnected: true, parentNode: {}, childNodes: [], addEventListener: none, setAttribute: none, focus: none, replaceChildren: none,
    set innerHTML(html: string) { drawn.push(html); }, querySelector: (selector: string) => ['.dlg', '.partdlg-in'].includes(selector) ? element() : null, querySelectorAll: () => [],
  });
  const offers = [{ label: 'Catalogue shop', url: 'https://catalogue.example/nut' }], record = { id: 'nut', kind: 'part', name: 'Nut', offers, githubSources: [], resources: [] };
  Object.assign(globalThis, {
    document: { ...element(), body: { ...element(), appendChild: none, classList: { add: none, remove: none, contains: () => false } }, documentElement: element(), createElement: element, getElementById: none }, HTMLElement: Object, requestAnimationFrame: none, addEventListener: none, MutationObserver: class { observe = none; },
    fetch: () => Promise.resolve(Response.json({ schema: 1, revision: 'r', publishedAt: '2026-10-11T00:00:00Z', records: [record], bindings: [{ projectId: 'b', componentId: 'Nut', catalogueId: 'nut' }] })),
  });
  ST.renderer = null as never;
  installFlagReceiver({ words: {}, noteMax: 10, reasons: () => [], record: () => ({ status: 'none', reasons: [], noted: false }), press: none, add: none, undo: none, onChange: none } as unknown as FlagReceiver);
  await import('../core/flag-panel.ts');
  installProjectSelectorHooks({ projectsAddress: () => '', leaveForProjects() {}, crumbs: (_, label) => [{ label }], buildParts: project => ['a', 'b'].map(id => ({ label: id, project: id, guide: id === project })) });
  const side = (ids: string[], ordering?: object): Side => ({ matrix: tree({ opt: ['O'] }, ids), boxes: Object.fromEntries(ids.map((id, i) => [id, [[i * 10, 0, 0], [i * 10 + 5, 5, 5]]])), bom: billOf(Object.fromEntries(ids.map(id => [id, 'Nut']))), partNames: { version: 1, names: {}, ...(ordering && { ordering: { Nut: ordering } }) } });
  const sides = { a: side(['a1']), b: side(['b1', 'b2'], { seller: 'Shop', url: 'https://shop.example/nut', pack: 2 }) }, flagsOf = (html: string) => [...html.matchAll(/data-flag="([^"]*)"/g)].map(([, key = '']) => key.replaceAll('&quot;', '"').replaceAll('&amp;', '&'));
  try {
    for (const guide of ['a', 'b']) {
      openBuild(guide, { sides, pairs: [{ projects: ['a', 'b'], rows: [], align: [{ project: 'b', points: [{ at: [0, 0, 0] }] }] }] });
      drawn.length = 0;
      assert.equal(openPartDialog({ item: 'nut', category: 'bought', name: 'Nut', step: 'one' }), true);
      await loadCatalogue();
      const [frame = '', first = '', last = first] = drawn, row = configuredBom()[0]?.[1][0] ?? {};
      assert.match(frame, /3 in this build/);
      assert.match(first, /Used in.*1x<\/span><span>a<.*2x<\/span><span>b</);
      assert.match(first, /https:\/\/shop\.example\/nut.*Order 2 packs of 2/);
      assert.match(last, /https:\/\/catalogue\.example\/nut/);
      const [listed] = flagsOf(linkFlag(bomRowKey('bought', row, '', guide), row, 'Nut', 'bought')({ label: 'Shop', url: 'https://shop.example/nut', meta: '' }));
      assert.ok(listed && flagsOf(first).includes(listed), 'a shop link has one flag, here and in the parts list');
      assert.equal(flagSubject(flagsOf(frame)[0] ?? '')?.about?.project, guide, 'a flag on the part itself stays with the guide that shows it');
    }
  } finally { Object.assign(globalThis, had); }
});
