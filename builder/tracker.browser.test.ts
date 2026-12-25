// The list of installed parts in a real browser: where each part comes from, and that it follows the machine one takes parts of.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guideOf } from '../core/guide.support.ts';
import { browserTests, moduleDocument } from '../tests/browser_page.support.ts';

const BOOT = `
  const [docs, conf, matrix, project, model, guides, names, scene, bom, tracker] = await Promise.all(['core/state-builder-docs.js', 'core/state-configuration.js', 'core/state-matrix.js', 'core/state-project.js', 'core/state-model.js', 'core/state-guide.js',
    'core/part-names.js', 'core/guide.js', 'core/bom.js', 'builder/app-tracker.js'].map(url => import(url)));
  window.play = guide => {
    const ids = ['s1', 's2', 's3'], screw = { name: 'Screw', componentId: 'screw', category: 'Fasteners', quantity: 3 };
    project.setProject('projKey', 'demo'); project.setProject('dsKey', 'demo'); project.setProject('DS', { project: 'demo', seq: 'demo', matrix: 'demo.json', base: 'variants/projects/demo/' });
    matrix.setMatrix('MAT', { version: 1, sections: [], axes: [], rows: [{ id: 'all', name: 'All', section: 'all', cells: {}, occurrences: ids.map(id => 'occ|' + id) }] });
    conf.setConfiguration('treeCfg', {}); conf.setConfiguration('configured', true);
    model.setModel('registry', new Map(ids.map(id => ['occ|' + id, { meshes: [], name: id, occId: id }]))); model.setModel('MANIFEST', { main: { parts: ids.map(id => ({ occId: id, name: id, componentId: 'screw' })) } });
    docs.setBuilderDocs('_deliv', { bom: { schemaVersion: 2, data: [screw], occurrences: Object.fromEntries(ids.map(id => [id, { item: 'screw', unit: id }])), rules: { categories: { order: ['Fasteners'] } } } });
    names.setPartNames({ version: 1, names: {}, categories: { reused: 'Reused' }, donors: [{ id: 'old', label: 'Old machine', parts: [{ name: 'Screw', quantity: 2 }] }] });
    guides.setGuide('GUIDE', guide); guides.setGuide('OPEN', new scene.BuildGuide(guide, { config: {}, has: () => true }));
  };
  window.row = donor => {
    bom.setBomDonor(donor);
    const el = Object.assign(document.createElement('li'), { className: 'pvtrack-row', innerHTML: '<span class="pvtrack-n">3x</span><span class="pvtrack-nm">M3 screw</span>' });
    tracker.trackerRowDecorate(el, ['occ|s1', 'occ|s2', 'occ|s3']);
    return el.querySelector('.pvtrack-cat')?.textContent ?? null;
  };
  document.body.dataset.ready = '1';`;
const at = browserTests(() => ({ '/builder.html': moduleDocument('', '<div id="pvTracker"><ul id="pvTrackList"></ul></div>', BOOT) }));

test('a part the reader has from an old machine is marked while the guide plays, and the mark follows the machine that is chosen', async () => {
  const page = await at.browser.newPage(), guide = guideOf([{ stage: 'Frame', id: 'one', shows: ['occ|s1', 'occ|s2', 'occ|s3'] }]);
  const rest = { app: 'export const $ = id => document.getElementById(id), readerSurfaces = { buildMembers: () => [0] };', 'bom-preview': 'export const openPartDialog = () => {};', 'app-island': 'export const revealTrackerRows = () => {}, stageEndReducedMotion = () => true;' };
  for (const [name, body] of Object.entries(rest)) await page.route(`**/builder/${name}.js`, route => route.fulfill({ contentType: 'text/javascript', body }));
  await page.goto(at.base + '/builder.html');
  await page.locator('body[data-ready="1"]').waitFor({ state: 'attached' });
  const seen = await page.evaluate(own => { const w = window as unknown as { play(guide: unknown): void; row(donor: string): string | null }; w.play(own); return ['', 'old', ''].map(donor => w.row(donor)); }, guide);
  assert.deepEqual(seen, ['Fasteners', '2 Reused + 1 Fasteners', 'Fasteners']);
  await page.close();
});
