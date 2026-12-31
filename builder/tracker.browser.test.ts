// The list of installed parts in a real browser: where each part comes from, and that it follows the machine one takes parts of.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guideOf } from '../core/guide.support.ts';
import { browserTests, moduleDocument } from '../tests/browser_page.support.ts';

const BOOT = `
  const [docs, conf, matrix, project, model, guides, names, scene, bom, tracker] = await Promise.all(['core/state-builder-docs.js', 'core/state-configuration.js', 'core/state-matrix.js', 'core/state-project.js', 'core/state-model.js', 'core/state-guide.js',
    'core/part-names.js', 'core/guide.js', 'core/bom.js', 'builder/app-tracker.js'].map(url => import(url)));
  window.play = (guide, ids = ['s1', 's2', 's3']) => {
    const screw = { name: 'Screw', componentId: 'screw', category: 'Fasteners', quantity: 3 };
    project.setProject('projKey', 'demo'); project.setProject('DS', { id: 'demo', matrix: 'demo.json', base: 'variants/projects/demo/' });
    matrix.setMatrix('MAT', { version: 1, sections: [], axes: [], rows: [{ id: 'all', name: 'All', section: 'all', cells: {}, occurrences: ids.map(id => 'occ|' + id) }] });
    conf.setConfiguration('treeCfg', {}); conf.setConfiguration('configured', true);
    model.setModel('registry', new Map(ids.map(id => ['occ|' + id, { meshes: [], name: id, occId: id }]))); model.setModel('MANIFEST', { main: { parts: ids.map(id => ({ occId: id, name: id, componentId: 'screw' })) } });
    docs.setBuilderDocs('_deliv', { bom: { schemaVersion: 2, data: [screw], occurrences: Object.fromEntries(ids.map(id => [id, { item: 'screw', unit: id }])), rules: { categories: { order: ['Fasteners'] } } } });
    names.setPartNames({ version: 1, names: {}, categories: { reused: 'Reused' }, donors: [{ id: 'old', label: 'Old machine', parts: [{ name: 'Screw', quantity: 2 }] }] });
    guides.setGuide('GUIDE', guide); guides.setGuide('OPEN', new scene.BuildGuide(guide, { config: {}, has: () => true }));
  };
  const [{setSurfaces}, {setPlayer}, {setCursor}] = await Promise.all(['core/state-surfaces.js', 'core/state-player.js', 'core/state-cursor.js'].map(url => import(url)));
  window.installed = guide => {
    window.play(guide, ['s1', 's2', 's3', 's4', 's5']);
    setSurfaces('builderPreview', true);
    setPlayer('builderPlayGroup', 'Frame');
    const landed = [];
    const counts = [1, 2, 3, 4, 5, 4, 3, 2, 1].map(index => {
      setCursor('cur', index);
      tracker.syncStageTracker();
      if (document.querySelector('#pvTrackList .pvtrack-landed')) landed.push(index);
      return document.querySelector('#pvTrackList .pvtrack-n')?.textContent;
    });
    return { counts, landed, introduced: tracker.trackerIntroducedRows(1).map(row => row.count) };
  };
  window.quantities = async guide => {
    window.play(guide);
    const { openGuideOfBuild } = await import('core/open-guide.js');
    const { builderCalloutName } = await import('core/callout-name.js');
    for (const entry of model.MODEL_STATE.registry.values()) entry.comp = 'Screw';
    const quantities = new Map([['occ|s1', 3], ['occ|s2', 0]]);
    matrix.setMatrix('SIZES', { doc: {}, sizer: { onPages: true, at: () => ({ key: 'large', quantities }) } });
    openGuideOfBuild();
    const [page, next] = guides.pages();
    return [builderCalloutName(page, page.moving), builderCalloutName(page, ['occ|s1']), builderCalloutName(page, ['occ|s2']), tracker.trackerListed(next).rows, window.row('old')];
  };
  window.row = donor => {
    bom.setBomDonor(donor);
    const el = Object.assign(document.createElement('li'), { className: 'pvtrack-row', innerHTML: '<span class="pvtrack-n">3x</span><span class="pvtrack-nm">M3 screw</span>' });
    tracker.trackerRowDecorate(el, ['occ|s1', 'occ|s2', 'occ|s3']);
    return el.querySelector('.pvtrack-cat')?.textContent ?? null;
  };
  window.sized = guide => {
    window.play(guide, ['s1', 's2', 's3', 's4', 's5']);
    conf.setConfiguration('cfgSize', { width: 300, depth: 200 });
    names.setPartNames({ version: 1, names: { Rail: 'Side member', 'Foam tape': 'Foam tape' }, texts: { 'Foam tape': { name: 'Gasket tape', description: '3 mm thick.' } }, ordering: { 'Rail 300 mm': { seller: 'Rails', url: 'https://example.org/rail' }, 'Foam tape': { spec: 'Foam on a roll.', seller: 'Supplies', url: 'https://example.org/roll', option: 'Black' } }, kits: [{ id: 'rail', name: { '*': 'Rail kit' }, contents: { '*': { 'Rail 300 mm': 1 } } }] });
    const prints = { root: 'https://example.org/', files: {}, types: { rail: { label: 'Rail', folder: 'STLs', released: [{ mm: 200, file: 'short.stl' }, { mm: 300, file: 'long.stl' }] } },
      occurrences: { s1: { mm: 'width', type: 'rail' }, s2: { mm: 'depth', type: 'rail' } } };
    docs.setBuilderDocs('_deliv', { bom: { schemaVersion: 2, data: [{ name: 'Rail', category: 'Parts', componentId: 'rail' }, { name: 'Strip', category: 'Parts', componentId: 'strip' },
      { name: 'End', category: 'Parts', componentId: 'end' }, { name: 'Motor', category: 'Parts', componentId: 'motor' }],
      occurrences: { s1: { item: 'rail' }, s2: { item: 'rail' }, s3: { item: 'strip' }, s4: { item: 'end' }, s5: { item: 'motor' } },
      rules: { sized: { at: { width: 200, depth: 200 }, prints, bought: { Motor: { mm: 'width', name: 'Motor {mm} mm' } },
        lengths: { Strip: { mm: 125, supply: 'Foam tape' }, End: { mm: 50, supply: 'Foam tape' } } },
        supplies: [{ name: 'Foam tape', category: 'Parts', unit: 'm', quantityFrom: 'sizedLength' }] } } });
    const row = (keys, contentsId = '') => {
      const el = Object.assign(document.createElement('li'), { innerHTML: '<span class="pvtrack-nm">Part</span>' });
      document.getElementById('pvTrackList').append(el);
      tracker.trackerRowDecorate(el, keys, contentsId);
      return el;
    };
    const details = el => {
      el.querySelector('[role=button]').click();
      const dialog = document.querySelector('.dlgback[data-visible] .partdlg');
      const result = ['.dtitle', '.dsubtitle', '.bomdrawer-origin'].map(selector => dialog.querySelector(selector)?.textContent);
      result.push(...[...dialog.querySelectorAll('a')].map(link => link.href));
      if (result[0] === 'Gasket tape') result.push(dialog.querySelector('.bomdrawer-order')?.closest('section')?.querySelector('h4')?.textContent, dialog.querySelector('.bomdrawer-desc')?.textContent, dialog.querySelector('.bomdrawer-order')?.textContent);
      dialog.querySelector('[data-dialog-close]').click();
      return result;
    };
    const rails = ['occ|s1', 'occ|s2'], assembly = row([...rails, 'occ|s3'], 'frame');
    const strips = ['occ|s3', 'occ|s4'], cuts = row(strips), joined = row(strips, 'gasket');
    const cutSource = cuts.querySelector('.pvtrack-cat')?.textContent;
    const joinedDetails = !!joined.querySelector('[aria-haspopup], .pvtrack-cat'), expandable = joined.querySelector('[aria-expanded]')?.getAttribute('aria-expanded');
    assembly.querySelector('[role=button]').click();
    const expanded = [...assembly.querySelectorAll('.pvtrack-subrow')].map(details);
    const contents = () => tracker.trackerKeysContents(rails).map(({ name, count }) => [name, count]);
    const motor = () => { const el = row(['occ|s5']); return [el.dataset.partName, details(el)[0]]; };
    const motorName = () => tracker.trackerKeysContents(['occ|s5']).map(row => row.name), sizedMotor = motorName();
    const roll = details(cuts), mixed = contents(), isAssembly = tracker.trackerIsAssembly(rails), longer = motor();
    conf.setConfiguration('cfgSize', { width: 200, depth: 200 });
    guides.setGuide('OPEN', new scene.BuildGuide(guide, { config: {}, has: () => true }));
    return { motors: [...sizedMotor, ...motorName()], expanded, mixed, isAssembly, cutSource, joinedDetails, expandable, roll, longer, reference: motor(), same: contents(), together: details(row(rails)) };
  };
  document.body.dataset.ready = '1';`;
const at = browserTests(() => ({ '/builder.html': moduleDocument('', '<div id="pvIsland"><div id="pvTracker"><ul id="pvTrackList"></ul></div></div>', BOOT) }));
const guide = guideOf([{ stage: 'Frame', id: 'one', shows: ['occ|s1', 'occ|s2', 'occ|s3'] }]);

async function openTracker() {
  const page = await at.browser.newPage();
  const rest = { app: "import { pages } from 'core/state-guide.js'; export const $ = id => document.getElementById(id), readerSurfaces = { buildMembers: () => pages().map(p => p.index), stageMembersBefore: () => [] };", 'app-island': 'export const revealTrackerRows = () => {}, stageEndReducedMotion = () => true;' };
  for (const [name, body] of Object.entries(rest)) await page.route(`**/builder/${name}.js`, route => route.fulfill({ contentType: 'text/javascript', body }));
  await page.goto(at.base + '/builder.html');
  await page.locator('body[data-ready="1"]').waitFor({ state: 'attached' });
  return page;
}

test('a part the reader has from an old machine is marked while the guide plays, and the mark follows the machine that is chosen', async () => {
  const page = await openTracker();
  const seen = await page.evaluate(own => { const w = window as unknown as { play(guide: unknown): void; row(donor: string): string | null }; w.play(own); return ['', 'old', ''].map(donor => w.row(donor)); }, guide);
  assert.deepEqual(seen, ['Fasteners', '2 Reused + 1 Fasteners', 'Fasteners']);
  await page.close();
});

test('the callout and installed row count the copies drawn for this size', async () => {
  const page = await openTracker(), shows = ['occ|s1', 'occ|s2', 'occ|s3'];
  const steps = guideOf([{ stage: 'Frame', id: 'one', shows }, { stage: 'Frame', id: 'two', shows, moving: ['occ|s3'] }]);
  const seen = await page.evaluate(own => (window as unknown as { quantities(guide: unknown): unknown }).quantities(own), steps);
  await page.close();
  assert.deepEqual(seen, ['4x Screw', '3x Screw', '', [{ name: 'Screw', count: 4, keys: ['bom|["screw","s1"]', 'bom|["screw","s3"]'] }], '2 Reused + 2 Fasteners']);
});

test('selected prints open their own files and grouped cuts from one roll open that supply', async () => {
  const page = await openTracker();
  const seen = await page.evaluate(own => (window as unknown as { sized(guide: unknown): unknown }).sized(own), guide);
  assert.deepEqual(seen, {
    motors: ['Motor 300 mm', 'Motor 200 mm'],
    expanded: [
      ['Rail 300 mm', '1 in this build', 'Part of the Rail kit', 'https://example.org/rail', 'https://example.org/long.stl'],
      ['Rail 200 mm', '1 in this build', 'Parts', 'https://example.org/short.stl'],
      ['Gasket tape', '0.2 m in this build', 'Parts', 'https://example.org/roll', 'Where to buy', '3 mm thick.', 'Option: Black'],
    ],
    cutSource: 'Parts', joinedDetails: false, expandable: 'false',
    roll: ['Gasket tape', '0.2 m in this build', 'Parts', 'https://example.org/roll', 'Where to buy', '3 mm thick.', 'Option: Black'],
    mixed: [['Rail 300 mm', 1], ['Rail 200 mm', 1]], isAssembly: false,
    longer: ['', 'Motor 300 mm'], reference: ['', 'Motor 200 mm'],
    same: [['Side member', 2]], together: ['Rail 200 mm', '2 in this build', 'Parts', 'https://example.org/short.stl'],
  });
  await page.close();
});

for (const width of [1440, 390]) test('installed parts follow each page of a step in both directions at width ' + width, async () => {
  const page = await openTracker();
  await page.setViewportSize({ width, height: 844 });
  const shows = ['occ|s1', 'occ|s2', 'occ|s3', 'occ|s4', 'occ|s5'];
  const chain = guideOf([
    { stage: 'Frame', id: 'base', shows: ['occ|s1'] },
    { stage: 'Frame', id: 'head', shows, moving: ['occ|s2'] },
    { stage: 'Frame', id: 'second', follows: true, shows, moving: ['occ|s3'] },
    { stage: 'Frame', id: 'finish-second', follows: true, shows, moving: ['occ|s3'] },
    { stage: 'Frame', id: 'third', follows: true, shows, moving: ['occ|s4', 'occ|s1'] },
    { stage: 'Frame', id: 'next', shows, moving: ['occ|s5'] }
  ]);
  const seen = await page.evaluate(own => (window as unknown as { installed(guide: unknown): unknown }).installed(own), chain);
  await page.close();
  assert.deepEqual(seen, { counts: ['1x', '3x', '3x', '4x', '5x', '4x', '3x', '3x', '1x'], landed: [2, 4, 5], introduced: [3] });
});
