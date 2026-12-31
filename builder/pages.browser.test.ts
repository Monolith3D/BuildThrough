// The pages of a project in a real browser: which one opens, which tiles it shows, what waits for what, the parts list, and About.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import type { Page } from 'playwright';
import zipReader from '../assets/vendor/jszip-3.10.1.mjs';
import { guideOf } from '../core/guide.support.ts';
import { browserTests, moduleDocument } from '../tests/browser_page.support.ts';
import { builderShellHTML } from './shell.js';

/** What a project has. Without a guide its assembly is not written yet. `gone` are parts the build leaves out, `bodies` say which other part a part is bought with. */
interface Given {
  quantities?: Record<string, number>; partnerQuantities?: Record<string, number>; axes?: object[]; rows?: object[]; guide?: ReturnType<typeof guideOf> | null; gone?: string[]; configured?: boolean; config?: Record<string, string>; bom?: string[] | 'loading' | 'failed' | 'pending'; generated?: boolean;
  copy?: object; primer?: boolean; form?: object; download?: boolean; flags?: object; waits?: boolean; names?: object; categories?: Record<string, string>; folders?: Record<string, string>; units?: Record<string, string>; bodies?: Record<string, string>; bare?: boolean; later?: string; beside?: ReturnType<typeof guideOf>; tabs?: string[];
}
const BOOT = `
  const [surfaces, state, docs, conf, matrix, project, model, guides, sets, names, scene, resolve, store, player, builds, selector] = await Promise.all(['builder/reader-surfaces.js', 'core/state-surfaces.js', 'core/state-builder-docs.js', 'core/state-configuration.js', 'core/state-matrix.js',
    'core/state-project.js', 'core/state-model.js', 'core/state-guide.js', 'core/state-settings.js', 'core/part-names.js', 'core/guide.js', 'core/build-resolve.js', 'core/store.js', 'core/state-player.js', 'core/build-projects.js', 'core/project-selector.js'].map(url => import(url)));
  const CLASS = { builder: 'builder', guide: 'guide', config: 'config', deliverables: 'deliv', primer: 'primer', 'builder-preview': 'preview' }, settings = sets.SETTINGS_STATE.BUILDER_SETTINGS;
  Object.assign(window, { log: [], leave: state.supersedeRoute });
  window.openProject = given => {
    const { axes = [], rows = [], guide = null, gone = [], configured = true, config = {}, bom, copy, primer, form = null, download = true, flags, waits, generated, names: table = null, categories = {}, folders = {}, units = {}, bodies = {}, bare, later, beside, tabs = [] } = given;
    const parts = rows.flatMap(row => row.occurrences ?? []).map(id => id.replace('occ|', '')), listed = Array.isArray(bom) ? bom : [];
    for (const key of ['builderOn', 'guideOn', 'configOn', 'delivOn', 'primerOn', 'builderPreview']) state.setSurfaces(key, false);
    document.body.className = 'm-ui-root';
    localStorage.clear(); localStorage.setItem('monolith.allpaths', '0');
    window.log.length = 0; state.setSurfaces('_navTok', 0);
    window.MONOLITH_DEPLOY_FLAGS = flags;
    project.setProject('projKey', 'demo');
    project.setProject('DS', { id: 'demo', matrix: 'demo.json', ...(generated && { generated: 'frame' }), derived: { bom: bom === 'loading' || bom === 'pending' || bom === 'failed', provenance: false }, derivedPaths: bom === 'failed' || bom === 'pending' ? { bom: 'variants/projects/demo/bom.json' } : {}, base: 'variants/projects/demo/', ...(!bare && { stepAdapter: 'station-files' }) });
    const tree = { version: 1, sections: [], axes, rows, tabs: tabs.map(id => ({ id, label: id })) };
    matrix.setMatrix('MAT', waits ? null : tree);
    model.setModel('registry', new Map([...new Set([...(guide?.parts ?? []), ...parts.map(id => 'occ|' + id)])].map(key => [key, key.startsWith('tmpdup|') ? { meshes: [], narrationOnly: true } : { meshes: [], occId: key.slice(4) }])));
    model.setModel('MANIFEST', { main: { parts: parts.map(id => ({ occId: id, name: id, componentId: id })) } });
    guides.setGuide('GUIDE', guide); conf.setConfiguration('configured', configured);
    window.chooseBuild = (selection, out = []) => {
      conf.setConfiguration('treeCfg', selection);
      model.setModel('BUILD', configured && !waits ? { ...resolve.buildSpecFromMatrix(selection) ?? { rows: [], config: {} }, out: new Set(out) } : null);
      guides.setGuide('OPEN', guide && new scene.BuildGuide(guide, { config: selection, quantities: new Map(Object.entries(given.quantities ?? {})), has: key => !out.includes(key) }));
    };
    window.chooseBuild(config, gone);
    const said = { kind: 'bom', url: 'bom.json', status: 500, message: 'The server said no' };
    docs.setBuilderDocs('_delivFailures', bom === 'failed' ? { bom: said } : {});
    docs.setBuilderDocs('_deliv', !bom || bom === 'loading' || bom === 'pending' ? null : bom === 'failed' ? { sourceFailed: true, failures: { bom: said } } : { bom: { schemaVersion: 2, data: listed.map(name => ({ name, componentId: name, geomId: '', quantity: 1, category: categories[name] ?? 'Parts', ...(units[name] && { unit: units[name] }), ...(!bare && { url: 'files/' + name + '.stl' }), ...(folders[name] && { fileFolder: folders[name] }) })), occurrences: Object.fromEntries([...(guide?.parts ?? []).map(key => key.slice(4)), ...parts].flatMap(id => listed.includes(id.replace(/\\d$/, '')) ? [[id, { item: id.replace(/\\d$/, ''), ...(bodies[id] && { unit: bodies[id] }) }]] : [])) } });
    builds.setPartners(beside ? [{ id: 'other', ds: { id: 'other', label: 'Other', base: '' }, registry: new Map(beside.parts.map(key => [key, { meshes: [], occId: key.slice(4) }])), manifest: null, materialBindings: {}, smartObjects: null, matrix: { version: 1, sections: [], axes: [], rows: [] }, guide: beside, bom: null, partNames: null, sizes: given.partnerQuantities ? { doc: {}, sizer: { onPages: true, at: () => ({ key: 'partner', quantities: new Map(Object.entries(given.partnerQuantities)) }) } } : null, partDetails: {} }] : []);
    selector.installProjectSelectorHooks(beside ? { projectsAddress: () => '', leaveForProjects() {}, crumbs: (id, label) => [{ label }], buildParts: () => [{ project: 'demo', label: 'Demo', guide: true }, { project: 'other', label: 'Other', guide: false }] } : null);
    docs.setBuilderDocs('BUILDER_COPY', { version: 1, _rev: 1, records: copy ?? {} }); docs.setBuilderDocs('FORM', form);
    docs.setBuilderDocs('PRIMER', primer ? { title: 'Before you build', lead: 'Read this', sections: [] } : null);
    names.setPartNames(table);
    sets.setSettings('BUILDER_SETTINGS', { ...settings, stageReleases: { demo: Object.fromEntries((guides.GUIDE_STATE.OPEN?.pages ?? []).map(({ stage }) => [stage.id, stage.label !== later])), ...(beside && { other: Object.fromEntries(beside.stages.map(({ id }) => [id, true])) }) } });
    window.api = surfaces.createReaderSurfaces({
      $: id => document.getElementById(id), historyEnabled: false, ...(flags ? {} : { deliverablesEnabled: () => download }), guidedSetupEnabled: () => !!form, setBuild() {}, syncBuildUrl() {}, setDocTitle() {}, buildName: () => String(conf.CONFIGURATION_STATE.treeCfg?.size ?? ''), projectLabel: () => 'Demo', showError: error => { console.error(error); }, getThumbs: () => ({}), coversBeside: () => ({}), leaveForProjects: () => { window.log.push('projects'); },
      playGroup: (group, start, end, from, steps) => { Object.entries({ builderPlayGroup: group, builderPlayStart: start, builderPlayEnd: end, builderPlaySteps: steps }).forEach(([key, value]) => player.setPlayer(key, value)); steps.forEach(store.recordReach); },
      loadMatrix: () => waits ? new Promise(done => { window.matrixArrives = () => { matrix.setMatrix('MAT', tree); done(tree); }; }) : Promise.resolve(matrix.MATRIX_STATE.MAT),
      enterSurface: id => { window.log.push(id); document.body.classList.add(CLASS[id]); }, exitSurface: id => { const on = { builder: 'builderOn', deliverables: 'delivOn', primer: 'primerOn' }[id]; if (on) state.setSurfaces(on, false); document.body.classList.remove(CLASS[id]); },
      enterConfig: () => { state.setSurfaces('builderOn', false); state.setSurfaces('configOn', true); document.body.classList.remove('builder'); document.body.classList.add('config'); window.api.setJourney('Configure'); }, exitConfig: () => { state.setSurfaces('configOn', false); document.body.classList.remove('config'); },
    });
  };
  window.nextCard = () => {
    state.setSurfaces('builderPreview', true);
    player.setPlayer('builderPlayGroup', 'Bench');
    document.getElementById('pvNext').replaceChildren(window.api.nextStageTile().tile);
  };
  document.getElementById('loadOverlay')?.remove();
  document.body.dataset.ready = '1';`;
const at = browserTests(() => ({ '/builder.html': moduleDocument('', builderShellHTML(), BOOT) }));
const thrown: string[] = [];
let shared: Page | undefined;
afterEach(async () => {
  await shared?.unrouteAll();
  assert.deepEqual(thrown.splice(0), [], 'no error of the page goes unseen');
});
async function page(): Promise<Page> {
  if (!shared) {
    shared = await at.browser.newPage();
    shared.on('pageerror', error => { thrown.push(String(error)); });
    await shared.addInitScript({ content: `window.seen = ${seen.toString()};` });
    await shared.goto(at.base + '/builder.html');
    await shared.locator('body[data-ready="1"]').waitFor({ state: 'attached' });
  }
  return shared;
}
type InPage = { openProject(given: Given): void; chooseBuild(config: Record<string, string>): void; nextCard(): void; api: Record<string, (...args: unknown[]) => unknown>; log: string[]; seen: typeof seen; leave(): void; matrixArrives(): void };
const seen = (w: InPage) => {
  const KINDS = ['cfgtile', 'delivtile', 'stagetile', 'soontile', 'primertile'], text = (el: ParentNode | null | undefined, inside: string) => el?.querySelector(inside)?.textContent ?? '';
  const tiles = [...document.querySelectorAll<HTMLElement>('#buildTiles .btile')];
  return {
    tiles: tiles.map(({ classList }) => [KINDS.find(kind => classList.contains(kind)), ...['locked', 'seqlocked', 'ready'].filter(name => classList.contains(name))].join(' ')),
    says: tiles.map(tile => text(tile, '.meta')), facts: tiles.map(tile => text(tile, '.facts')), lead: text(document, '#buildHd .lead'), over: text(document, '#buildHd .k'), view: String(w.api.curView?.()), log: [...w.log],
    steps: [...document.querySelectorAll('.surface:not([hidden]) .journey .jlbl, #buildTop .journey .jlbl')].map(el => el.textContent),
    order: [...document.querySelectorAll('#buildTiles :is(.build-part-name, .build-phase, .stagetile)')].map(el => el.classList.contains('stagetile') ? [text(el, '.ix'), text(el, '.gname'), text(el, '.pv')].join(' ') + (el.classList.contains('ready') ? ' now' : '') : el.textContent),
    bar: [...document.querySelectorAll('#buildTop .journey .jstep')].map(el => [text(el, '.jlbl'), ...['done', 'active'].filter(name => el.classList.contains(name))].join(' ')),
  };
};
/** Calls the page in the order given, all in one go, and says what is on it then. */
const does = async (given: Given | null, ...calls: [string, ...unknown[]][]) => (await page()).evaluate(([what, list]) => {
  const w = window as unknown as InPage;
  if (what) w.openProject(what);
  for (const [name, ...args] of list) w.api[name]?.(...args);
  return w.seen(w);
}, [given, calls] as const);
const open = (given: Given) => does(given, ['enterBuilder']);
const play = async (stage: number) => { await (await page()).locator('.stagetile').nth(stage).dispatchEvent('click'); return does(null, ['buildBuildTiles']); };
const ONE = guideOf([{ stage: 'Frame', id: 's1', title: 'Mount bracket', shows: ['occ|a'] }]), ROWS = [{ id: 'r1', name: 'Bracket', section: 'Frame', cells: {}, occurrences: ['occ|a'] }], SIZE = [{ id: 'size', label: 'Size', values: [{ code: 'S', label: 'Small', default: true }, { code: 'L', label: 'Large' }] }];

const UNWRITTEN = guideOf([]), CHOSEN = { axes: SIZE, config: { size: 'S' } }, KEPT = { ...CHOSEN, rows: [...ROWS, { id: 'opt_s', name: 'Small', kind: 'option', section: 'Frame', cells: {}, optAxis: 'size', optCode: 'S', guide: false }] };

test('a page has a tile for what the project has, and the first stage is open whatever there is to fetch', async () => {
  const cases: [string, Given, string[]][] = [
    ['nothing to choose and no files', {}, ['stagetile ready']],
    ['a stage that is not ready to be shown', { guide: guideOf([{ stage: 'Frame', id: 's1', shows: ['occ|a'] }, { stage: 'Panel', id: 's2', shows: ['occ|a'] }]), later: 'Panel' }, ['stagetile ready', 'soontile locked']],
    ['nothing to choose, with files', { bom: ['a'] }, ['delivtile', 'stagetile ready']],
    ['a parts list on its way', { bom: 'loading' }, ['delivtile', 'stagetile ready']],
    ['no guide yet, its parts are made by a generator', { guide: UNWRITTEN, generated: true }, ['soontile locked']],
    ['no guide yet, with files', { guide: UNWRITTEN, bom: ['a'] }, ['delivtile', 'soontile locked']],
    ['nothing chosen yet', { axes: SIZE, configured: false }, ['cfgtile']],
    ['this site gives no downloads', { ...CHOSEN, flags: { deliverables: false } }, ['cfgtile', 'delivtile locked', 'stagetile ready']],
    ['no downloads, and none to miss', { flags: { deliverables: false } }, ['stagetile ready']],
    ['a guide kept back, its download failed', { ...KEPT, bom: 'failed' }, ['cfgtile', 'delivtile', 'soontile locked']],
    ['a guide kept back, no downloads', { ...KEPT, bom: 'failed', download: false }, ['cfgtile', 'soontile locked']],
    ['no guide yet, no downloads', { ...CHOSEN, guide: UNWRITTEN, bom: ['a'], download: false }, ['cfgtile', 'soontile locked']],
    ['no guide yet, generated parts and files', { ...CHOSEN, guide: UNWRITTEN, bom: ['a'], rows: [{ id: 'r1', name: 'Frame', section: 'Frame', cells: {} }] }, ['cfgtile', 'delivtile', 'soontile locked']],
  ];
  for (const [name, given, tiles] of cases) {
    const page = await open({ rows: ROWS, guide: ONE, ...given });
    assert.deepEqual(page.tiles, tiles, name);
    if (tiles.includes('soontile locked') && !given.generated && !given.later) assert.equal(page.lead.includes('Parts & files'), tiles.includes('delivtile'), name + ': the words point at the parts only when they are there');
  }
});
test('the tile to choose with says what the project says, or something true of any project', async () => {
  const given = { axes: SIZE, configured: false };
  assert.deepEqual((await open({ ...given, copy: { 'builder.tile.configure': { note: 'Choose the size of your box' } } })).says, ['Choose the size of your box']);
  const [plain] = (await open(given)).says;
  assert.ok(plain && !/printer/i.test(plain), plain);
});
const ORDER = 'Follow the stages in order.', START = ORDER + ' Start with ', NEXT = ORDER + ' Your next stage is ';
test('the page names the stage to play next, and the bar keeps the check of what is done, on a page before it too', async () => {
  const guide = guideOf([{ stage: 'Parts', id: 's1', title: 'Press in the inserts', shows: ['occ|a'] }, { stage: 'Parts', id: 's2', opens: ['occ|a'], shows: ['occ|a', 'occ|b'] }, { stage: 'Frame', id: 's3', title: 'Mount the bracket', opens: ['occ|a', 'occ|b'], shows: ['occ|a', 'occ|b', 'occ|c'] }], { stages: [{ id: 'parts', label: 'Parts', phase: 'Prepare' }, { id: 'frame', label: 'Frame' }] });
  const given = { ...CHOSEN, guide, rows: parts('a', 'b', 'c'), bom: ['a', 'b', 'c'], primer: true }, stands = async (...calls: [string, ...unknown[]][]) => { const { lead, bar } = await does(null, ...calls); return [lead, ...bar]; }, plays = async (stage: number) => { const { lead, bar } = await play(stage); return [lead, ...bar]; };
  const start = await open(given);
  assert.deepEqual(start.says.slice(-2), ['', ''], 'the title of a step is no description of its stage');
  const first = [START + '1 Parts.', 'Plan done', 'Configure done', 'Source', 'Prepare active', 'Assemble'];
  assert.deepEqual([start.lead, ...start.bar], first);
  assert.deepEqual((await stands(['applyView', 'primer'])).slice(1), ['Plan active', 'Configure done', 'Source', 'Prepare', 'Assemble']);
  assert.deepEqual(await stands(['applyView', 'builder'], ['applyView', 'deliv'], ['applyView', 'builder']), first, 'a look at the parts is no step of the assembly');
  assert.deepEqual(await plays(0), [NEXT + '2 Frame.', 'Plan done', 'Configure done', 'Source', 'Prepare done', 'Assemble active'], 'what is prepared is behind the reader');
  assert.deepEqual(await plays(1), ['', 'Plan done', 'Configure done', 'Source', 'Prepare done', 'Assemble done'], 'every stage was played, and that checks nothing of the build itself');
  assert.deepEqual((await stands(['applyView', 'primer'])).slice(1), ['Plan active', 'Configure done', 'Source', 'Prepare done', 'Assemble done']);
});
test('the page says nothing about a build it does not know yet, and checks nothing off that was not done', async () => {
  const bar = async (given: Given, ...calls: [string, ...unknown[]][]): Promise<string[]> => { const start = await open(given), { lead, bar: steps } = calls.length ? await does(null, ...calls) : start; return [lead, ...steps]; };
  assert.deepEqual(await bar({ rows: ROWS, guide: ONE, ...CHOSEN, waits: true }), [ORDER, 'Configure done', 'Assemble active'], 'a build that is still worked out is at no stage of its own');
  assert.deepEqual(await bar({ rows: ROWS, ...CHOSEN, bom: ['a'] }), [ORDER, 'Configure done', 'Source'], 'nor is one whose guide is not there yet');
  const unwritten = guideOf([]);
  for (const [given, over, stands] of [[{ bom: 'failed' }, 'Parts & files', 'Source active'], [{ flags: { deliverables: false } }, 'Assemble', 'Source']] as const) { const { over: head, bar: steps } = await open({ rows: ROWS, guide: unwritten, ...CHOSEN, ...given }); assert.deepEqual([head, ...steps], [over, 'Configure done', stands], 'a download nobody could open is not done, and one that is not offered is no place to stand'); }
  for (const given of [{ bom: 'failed' as const }, { flags: { deliverables: false } }]) {
    await open({ rows: ROWS, guide: ONE, ...CHOSEN, primer: true, ...given });
    for (const [call, own] of [[['redrawProject'], ['Plan done', 'Configure done', 'Source', 'Assemble active']], [['applyView', 'primer'], ['Plan active', 'Configure done', 'Source', 'Assemble']]] as [[string, ...unknown[]], string[]][]) assert.deepEqual((await does(null, call)).bar, own, 'nor with a guide, on any page');
  }
  assert.deepEqual((await bar({ rows: ROWS, guide: ONE, ...CHOSEN, bom: ['a'], primer: true }, ['applyView', 'deliv'], ['applyView', 'builder'], ['applyView', 'deliv'])).slice(1), ['Plan done', 'Configure done', 'Source active', 'Assemble'], 'a guide without a part to prepare has no such step');
  assert.deepEqual((await bar({ rows: ROWS, guide: ONE, ...CHOSEN, bom: ['a'], primer: true }, ['applyView', 'deliv'], ['applyView', 'builder'])).slice(1), ['Plan done', 'Configure done', 'Source', 'Assemble active'], 'and says the same on the page of the build');
});
const BENCH = guideOf([{ stage: 'Mounts', id: 's1', shows: ['occ|a'] }, { stage: 'Joints', id: 's2', opens: ['occ|a'], shows: ['occ|a', 'occ|b'] }, { stage: 'Frame', id: 's3', opens: ['occ|a', 'occ|b'], shows: ['occ|a', 'occ|b', 'occ|c'] }, { stage: 'Check', id: 's4', opens: ['occ|a', 'occ|b', 'occ|c'], shows: ['occ|a', 'occ|b', 'occ|c', 'occ|gauge'] }],
  { stages: [{ id: 'mounts', label: 'Mounts', phase: 'Prepare' }, { id: 'joints', label: 'Joints', phase: 'Prepare' }, { id: 'frame', label: 'Frame' }, { id: 'check', label: 'Check', phase: 'Verify' }] });
test('what is prepared stands apart from what is assembled and checked, in the order of the guide and under the marks of the bar', async () => {
  const given: Given = { ...CHOSEN, guide: BENCH, rows: parts('a', 'b', 'c', 'gauge') }, start = await open(given);
  assert.deepEqual([start.bar, start.order], [['Configure done', 'Prepare active', 'Assemble', 'Verify'], ['2Prepare', '1 Mounts Play now', '2 Joints Locked', '3Assemble', '3 Frame Locked', '4Verify', '4 Check Locked']]);
  await play(0);
  assert.deepEqual((await play(1)).order, ['✓Prepare', '1 Mounts Replay', '2 Joints Replay', '3Assemble', '3 Frame Play now', '4Verify', '4 Check Locked']);
  assert.deepEqual((await open({ ...given, guide: ONE, rows: ROWS })).order, ['1 Frame Play now'], 'a build with one of them has nothing to tell apart');
});
test('two projects in one build have one order: the page names the stage to play next, and only that one is lit', async () => {
  const beside = guideOf([{ stage: 'Shaft', id: 't1', shows: ['occ|x'] }, { stage: 'Motor', id: 't2', opens: ['occ|x'], shows: ['occ|x', 'occ|y'] }]), two = guideOf([{ stage: 'Frame', id: 's1', shows: ['occ|a'] }, { stage: 'Panel', id: 's2', opens: ['occ|a'], shows: ['occ|a', 'occ|b'] }]);
  const start = await open({ ...CHOSEN, guide: two, rows: parts('a', 'b'), beside });
  assert.deepEqual([start.lead, start.order], [START + 'Demo: 1 Frame.', ['Demo', '1 Frame Play now', '2 Panel Locked', 'Other', '1 Shaft Play', '2 Motor Locked']], 'the first stage of the other project stays open to who wants it');
  await play(0);
  const { lead, order } = await play(1);
  assert.deepEqual([lead, order], [NEXT + 'Other: 1 Shaft.', ['Demo', '1 Frame Replay', '2 Panel Replay', 'Other', '1 Shaft Play now', '2 Motor Locked']]);
  const turned = await open({ ...CHOSEN, guide: two, rows: parts('a', 'b'), beside, tabs: ['other', 'demo'] });
  assert.deepEqual([turned.lead, turned.order], [START + 'Other: 1 Shaft.', ['Other', '1 Shaft Play now', '2 Motor Locked', 'Demo', '1 Frame Play', '2 Panel Locked']], 'they stand as in Configure, and the first of them starts');
  const played = await play(2);
  assert.deepEqual([played.lead, played.order], [NEXT + 'Other: 1 Shaft.', ['Other', '1 Shaft Play now', '2 Motor Locked', 'Demo', '1 Frame Replay', '2 Panel Play']], 'what was played counts wherever its project stands');
  const bare = await open({ ...CHOSEN, guide: null, rows: parts('a', 'b'), beside, tabs: ['demo', 'other'] });
  assert.deepEqual([bare.lead, bare.order], [START + '1 Shaft.', ['Demo', 'Other', '1 Shaft Play now', '2 Motor Locked']], 'a project without a guide keeps its place too, and is never the start');
});
test('a locked download opens nothing and says so', async () => {
  await open({ rows: ROWS, guide: ONE, ...CHOSEN, flags: { deliverables: false } });
  const tile = (await page()).locator('.delivtile');
  assert.deepEqual([await tile.getAttribute('aria-disabled'), await tile.locator('.pv').textContent()], ['true', 'Not available yet']);
  await tile.dispatchEvent('click');
  assert.deepEqual((await does(null)).log, ['builder']);
});
test('the parts tile says what is behind it and is one button to it', async () => {
  const own = await page(), given: Given = { rows: ROWS, guide: ONE, ...CHOSEN, bom: ['a'], names: { version: 1, names: {}, ordering: { a: { url: 'https://shop.example/a', seller: 'Shop' } } } }, tile = own.locator('.delivtile');
  const lands = () => own.evaluate(() => ({ view: String((window as unknown as InPage).api.curView?.()), lead: document.querySelector('#delivHd .lead')?.textContent, note: document.querySelector('#bomNote')?.textContent }));
  for (const press of ['Enter', ' ']) {
    assert.equal((await open(given)).says[1], '1 file · 1 distinct item · shop links');
    assert.deepEqual([await tile.getAttribute('role'), await tile.locator('button').count(), await tile.locator('.pv').textContent(), await tile.locator('.entrymark svg').count()], ['button', 0, 'Open', 1]);
    await tile.press(press);
    await own.locator('#bomTable details.bomcat').first().waitFor({ state: 'attached' });
    assert.deepEqual(await lands(), { view: 'deliv', lead: 'Everything your configuration needs, generated from the resolved build.', note: 'This list updates automatically from the parts in your selected configuration. Open a group, then open a part to see shop links.' });
  }
  assert.equal((await open({ ...given, names: { version: 1, names: {} }, bare: true })).says[1], '1 distinct item', 'no shop links and no files where there are none');
});
test('a parts list that did not load is asked for again when the page opens again, and only then', async () => {
  const own = await page(), asks: number[] = [], says = (what: RegExp) => own.locator('.delivtile .meta', { hasText: what }).waitFor(), list = '**/projects/demo/bom.json';
  let status = 503;
  await own.route(list, route => { asks.push(status); return status === 200 ? route.fulfill({ json: { data: [{ componentId: 'cmp_bracket', name: 'Bracket', category: 'Parts', quantity: 1 }] } }) : route.fulfill({ status }); });
  await open({ rows: ROWS, guide: ONE, bom: 'failed' });
  await says(/did not load/);
  await does(null, ['buildBuildTiles']);
  assert.deepEqual(asks, [503], 'drawing the page again asks for nothing');
  await does(null, ['exitBuilder'], ['enterBuilder']);
  await says(/did not load/);
  status = 200;
  await does(null, ['exitBuilder'], ['enterBuilder']);
  await own.waitForFunction(() => !/did not load|Loading/.test(document.querySelector('.delivtile')?.textContent ?? 'Loading'));
  assert.deepEqual(asks, [503, 503, 200]);
});
test('the parts page is no step of the assembly: opened, failed or asked for again, it leaves the stages as they are', async () => {
  const own = await page(), stands = async (...calls: [string, ...unknown[]][]) => { const { tiles, lead, bar } = await does(null, ...calls); return { stages: tiles.filter(tile => tile.startsWith('stagetile')), lead, bar }; };
  const list = { schemaVersion: 2, data: [{ name: 'Bracket', componentId: 'bracket', geomId: '', quantity: 1, category: 'Parts' }], occurrences: { a: { item: 'bracket' } } }, two = guideOf([{ stage: 'Frame', id: 's1', shows: ['occ|a'] }, { stage: 'Panel', id: 's2', opens: ['occ|a'], shows: ['occ|a', 'occ|b'] }]);
  let answers = false;
  await own.route('**/projects/demo/bom.json', route => answers ? route.fulfill({ json: list }) : route.fulfill({ status: 503 }));
  const first = { stages: ['stagetile ready', 'stagetile seqlocked'], lead: START + '1 Frame.', bar: ['Plan done', 'Configure done', 'Source', 'Assemble active'] };
  for (const [name, given] of [['its list and its files', { bom: ['a'] }], ['its list alone', { bom: ['a'], bare: true }], ['a list with a problem', { bom: ['other'] }], ['a list that did not load', { bom: 'failed' }]] as [string, Given][]) {
    await open({ rows: ROWS, guide: two, ...CHOSEN, primer: true, ...given });
    assert.deepEqual([await stands(), await stands(['applyView', 'deliv'], ['applyView', 'builder'])], [first, first], name);
  }
  await does(null, ['applyView', 'deliv']);
  await own.waitForFunction(() => !!document.querySelector('#bomTable .deliv-failure'));
  answers = true;
  await own.locator('#bomTable [data-deliv-retry]').dispatchEvent('click');
  await own.locator('#bomTable details.bomcat').first().waitFor({ state: 'attached' });
  assert.deepEqual(await stands(['applyView', 'builder']), first, 'the retry on its own page brought it');
});
test('a stage that is not ready to be shown keeps its part of the build open', async () => {
  const list = [{ id: 'parts', label: 'Parts', phase: 'Prepare' as const }, { id: 'frame', label: 'Frame' }, { id: 'panel', label: 'Panel' }], played = async (first: string, later: string): Promise<string[]> => {
    await open({ ...CHOSEN, guide: guideOf([{ stage: first, id: 's1', shows: ['occ|a'] }, { stage: later, id: 's2', opens: ['occ|a'], shows: ['occ|a', 'occ|b'] }], { stages: list.filter(({ label }) => [first, later].includes(label)) }), rows: parts('a', 'b'), bom: ['a', 'b'], primer: true, later });
    await does(null, ['applyView', 'deliv'], ['applyView', 'builder']);
    const { over, lead, bar } = await play(0), before = (await does(null, ['applyView', 'primer'])).bar;
    return [over, lead, ...bar.slice(3), ...before.slice(3)];
  };
  assert.deepEqual(await played('Frame', 'Panel'), ['Assemble', ORDER, 'Assemble active', 'Assemble']);
  assert.deepEqual(await played('Parts', 'Frame'), ['Assemble', ORDER, 'Prepare done', 'Assemble active', 'Prepare done', 'Assemble']);
});
test('a stage counts the parts it adds: not those from before, also one set aside meanwhile, not one the build leaves out, not a copy that only shows a way', async () => {
  const guide = guideOf([
    { stage: 'Frame', id: 's1', shows: ['occ|a'] },
    { stage: 'Panel', id: 's2', opens: ['occ|a'], shows: ['occ|a', 'occ|b'] },
    { stage: 'Panel', id: 's3', opens: ['occ|a', 'occ|b'], shows: ['occ|a', 'occ|n1', 'occ|other'] },
    { stage: 'Screws', id: 's4', opens: ['occ|a', 'occ|b'], shows: ['occ|a', 'occ|b', 'occ|desk', 'occ|n1', 'occ|n2', 'occ|n3', 'tmpdup|copy'] },
  ]);
  assert.deepEqual((await open({ guide, gone: ['occ|other'], bom: ['a', 'b', 'n'], bodies: { n3: 'n2' }, download: false })).facts, ['1 part', '2 parts', '1 part'], 'a part set aside counts where it came first, and a bought part counts once, however many bodies it has');
});
test('each stage tile counts its own sized parts, even with matching keys in another guide', async () => {
  const guide = guideOf([{ stage: 'Frame', id: 'one', shows: ['occ|a', 'occ|b'] }]);
  const view = await open({ guide, beside: guide, download: false, quantities: { 'occ|a': 3, 'occ|b': 0 }, partnerQuantities: { 'occ|a': 4 } });
  assert.deepEqual(view.facts, ['3 parts', '5 parts']);
});

test('opening the last step directly counts the next stage by bought units when its list arrives late', async () => {
  const own = await page(), keys = ['a', 'b', 'c', 'd', 'e', 'f'];
  const guide = guideOf([{ stage: 'Bench', id: 's1', shows: ['occ|base'] }, { stage: 'Frame', id: 's2', shows: keys.map(id => 'occ|' + id) }]);
  const list = { schemaVersion: 2, data: [{ name: 'Bracket', componentId: 'bracket', category: 'Parts', quantity: 4 }],
    occurrences: Object.fromEntries(keys.map((id, i) => [id, { item: 'bracket', unit: keys[i % 4] }])) };
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await own.route('**/projects/demo/bom.json', async route => { await pending; await route.fulfill({ json: list }); });
  const tile = own.locator('#pvNext .stagetile'), facts = tile.locator('.facts');
  const next = async (bom: 'pending' | 'failed') => {
    await does({ guide, bom, ...CHOSEN });
    await own.evaluate(() => (window as unknown as InPage).nextCard());
    assert.equal(await tile.count(), 1);
  };
  try {
    await next('pending');
    assert.equal(await facts.count(), 0, 'six bodies cannot yet say how many parts to get');
  } finally { release(); }
  assert.equal(await facts.textContent({ timeout: 5000 }), '4 parts');
  await own.unroute('**/projects/demo/bom.json');
  await next('failed');
  assert.equal(await facts.count(), 0);
  await own.evaluate(() => document.getElementById('pvNext')?.replaceChildren());
});
test('changing builds while the list loads counts every page of the new stage on both cards', async () => {
  const own = await page(), guide = guideOf([
    { stage: 'Bench', id: 's1', shows: ['occ|a'] },
    { stage: 'Frame', id: 's2', shows: ['occ|b'] },
    { stage: 'Frame', id: 's3', shows: ['occ|c'] },
  ]);
  const list = { schemaVersion: 2, data: [{ name: 'Bracket', componentId: 'bracket', category: 'Parts', quantity: 3 }],
    occurrences: Object.fromEntries(['a', 'b', 'c'].map(unit => [unit, { item: 'bracket', unit }])) };
  await own.route('**/projects/demo/bom.json', route => route.fulfill({ json: list }));
  await own.evaluate(async given => {
    const w = window as unknown as InPage;
    w.openProject(given);
    w.api.enterBuilder?.();
    w.api.applyView?.('config');
    w.chooseBuild({ size: 'L' });
    await w.api.loadDeliverables?.();
    w.api.applyView?.('builder');
    w.nextCard();
  }, { ...CHOSEN, guide, rows: parts('a', 'b', 'c'), gone: ['occ|c'], bom: 'pending' } satisfies Given);
  const stages = await own.locator('#buildTiles .stagetile .facts').allTextContents(), next = await own.locator('#pvNext .facts').allTextContents();
  await own.evaluate(() => document.getElementById('pvNext')?.replaceChildren());
  assert.deepEqual({ stages, next }, { stages: ['1 part', '2 parts'], next: ['2 parts'] });
});
test('a repeat counts the parts of the second unit in preparation, only when it represents that unit', async () => {
  const guide = guideOf([
    { stage: 'Prepare', id: 'first', shows: ['occ|arm1', 'occ|motor1', 'occ|motor2'] },
    { stage: 'Prepare', id: 'repeat', shows: ['tmpdup|second', 'tmpdup|example'] },
    { stage: 'Fit', id: 'second', shows: ['occ|arm2', 'occ|motor3', 'occ|motor4', 'occ|extra'] },
    { stage: 'Fit', id: 'secure', shows: ['occ|screw'] },
  ]);
  const [first, , second] = guide.pages;
  assert.ok(first && second);
  guide.copies.push({ id: 'second', of: first.shows, standsFor: second.shows, page: 1, copies: 1, offset: [20, 0, 0] },
    { id: 'example', of: first.shows, page: 1, copies: 1, offset: [40, 0, 0] });
  const build = { guide, bom: ['arm', 'motor', 'extra', 'screw'], bodies: { motor2: 'motor1', motor4: 'motor3' }, download: false };
  assert.deepEqual((await open({ ...build, gone: ['occ|extra'] })).facts, ['4 parts', '1 part']);
  assert.deepEqual((await open({ ...build, gone: ['occ|extra', 'tmpdup|second'] })).facts, ['2 parts', '3 parts']);
  assert.deepEqual((await open({ ...build, bodies: { arm1: '1', motor1: '1', motor2: '1', motor4: 'motor3' }, gone: ['occ|extra'] })).facts, ['4 parts', '1 part'], 'two items may both call their unit 1');
});
test('a project page with one single way on is not shown, one with a second way or something to read is', async () => {
  const choice = { rows: ROWS, axes: SIZE, guide: UNWRITTEN, bom: 'loading' as const }, none = { ...choice, axes: [{ id: 'build', label: 'Build', values: [{ code: 'A', label: 'All', default: true }] }] };
  const cases: [string, Given, string, string[]][] = [
    ['options and nothing else', { ...choice, configured: false }, 'config', ['Configure', 'Source']],
    ['options still on their way', { ...choice, configured: false, waits: true }, 'builder', ['Configure', 'Source']],
    ['something to read first', { ...choice, configured: false, primer: true }, 'builder', ['Plan', 'Configure', 'Source']],
    ['a guide and a download', { ...choice, guide: ONE }, 'builder', ['Configure', 'Source', 'Assemble']],
    ['chosen, without a guide', choice, 'deliv', ['Configure', 'Source']],
    ['chosen, its guide is still coming', { ...KEPT, guide: ONE, bom: 'loading' }, 'builder', ['Configure', 'Source']],
    ['the other choice, whose guide is there', { ...KEPT, config: { size: 'L' }, guide: ONE, bom: 'loading' }, 'builder', ['Configure', 'Source', 'Assemble']],
    ['nothing to choose and no guide', none, 'deliv', ['Source']],
    ['a page that leads nowhere', { rows: ROWS, axes: none.axes, guide: UNWRITTEN }, 'builder', []],
  ];
  for (const [name, given, view, steps] of cases) {
    const page = await does(given, ['openProject']);
    assert.deepEqual([page.view, page.steps, page.log.includes('builder')], [view, steps, view === 'builder'], name);
  }
  const back = async (given: Given, ...calls: string[][]) => { const { view, log } = await does(given, ['openProject'], ...calls as [string][], ['histBack']); return [view, log.includes('projects')]; };
  assert.deepEqual(await back({ ...choice, configured: false }), ['config', true], 'one page up from the first page are the projects');
  assert.deepEqual(await back(choice), ['config', false], 'one page up from its download are the options');
  assert.deepEqual(await back(none, ['applyView', 'config']), ['deliv', true], 'an old link to options there are none of lands on the download');
});
test('questions wait for the options, and open nothing once the reader has gone elsewhere', async () => {
  const form = JSON.parse(readFileSync(new URL('../tests/fixtures/synthetic-setup-form.json', import.meta.url), 'utf8')) as object;
  const given = { axes: [{ id: 'family', label: 'Frame', values: [{ code: 'FL', label: 'Flying', default: true }, { code: 'FI', label: 'Fixed' }] }], configured: false, form, waits: true };
  for (const leaves of [true, false]) {
    await does(given, ['enterBuilder'], ['enterGuide']);
    const { view, questions } = await (await page()).evaluate(async gone => {
      const w = window as unknown as InPage;
      if (gone) w.leave();
      w.matrixArrives();
      await new Promise(requestAnimationFrame); // all that waited for the options has run by the next frame
      return { view: w.api.curView?.(), questions: document.querySelectorAll('#guideQuestions button').length > 0 };
    }, leaves);
    assert.deepEqual([view, questions], leaves ? ['builder', false] : ['guide', true]);
    assert.equal((await does(null, ['applyView', 'builder'])).view, 'builder');
  }
});

const parts = (...names: string[]) => [{ id: 'all', name: 'All', section: 'Frame', cells: {}, occurrences: names.map(name => 'occ|' + name) }];
const SHOP = ['Rail', 'Carriage', 'Bolt', 'Spacer', 'Bracket'], SHOPS: Given = {
  rows: parts(...SHOP), bom: SHOP, categories: { Rail: 'Motion', Carriage: 'Motion', Bolt: 'Motion', Spacer: 'Motion', Bracket: 'Printed' },
  names: { version: 1, names: {}, shops: [{ id: 'rails', name: 'Linear motion' }, { id: 'bolts', name: 'Fasteners' }], ordering: { Rail: { shop: 'rails' }, Carriage: { shop: 'rails' }, Bolt: { shop: 'bolts' } } },
};
/** The parts list as the reader has it: every group with its count and its rows, which groups are shut, the open drawers, and where the focus is. */
const list = async () => (await page()).evaluate(() => {
  const own = (el: Element, rows: string) => [...el.querySelectorAll(rows)].filter(row => row.parentElement?.closest('details') === el).map(row => row.querySelector('.bomname')?.textContent), text = (el: ParentNode | null | undefined, inside: string) => el?.querySelector(inside)?.textContent;
  return {
    groups: [...document.querySelectorAll<HTMLDetailsElement>('#bomTable details.bomcat')].map(cat => ({ name: text(cat, '.bcname'), rows: own(cat, 'tr:not(.bomdrawer)'), shops: [...cat.querySelectorAll<HTMLDetailsElement>('details.bomshop')].map(shop => [text(shop, '.bomshop-name'), text(shop, '.bccount'), ...own(shop, 'tr:not(.bomdrawer)')]) })),
    shut: [...document.querySelectorAll('#bomTable details.bomshop:not([open])')].map(el => text(el, '.bomshop-name')), drawers: document.querySelectorAll('#bomTable tr.bomdrawer').length,
    told: document.querySelectorAll('#bomTable [aria-expanded="true"]').length, focus: text(document.activeElement?.closest('summary'), '.bomshop-name'),
  };
});
test('a parts list has one group per shop after the rows of no shop, and keeps what the reader shut when it is drawn again', async () => {
  await does(SHOPS, ['enterDeliverables']);
  const own = await page(), shop = (name: string) => own.locator('details.bomshop', { hasText: name }), head = (name: string) => shop(name).locator('> summary');
  const groups = [{ name: 'Motion', rows: ['Spacer'], shops: [['Linear motion', '2 distinct items · 2 parts', 'Carriage', 'Rail'], ['Fasteners', '1 distinct item · 1 part', 'Bolt']] }, { name: 'Printed', rows: ['Bracket'], shops: [] }];
  const rest = { groups, shut: [] as string[], drawers: 0, told: 0, focus: undefined as string | undefined };
  assert.deepEqual(await list(), rest);
  assert.deepEqual(await own.locator('details.bomshop').evaluateAll(all => all.map(el => el.dataset.bomShop)), ['Motion|rails', 'Motion|bolts']);
  for (const cat of ['Motion', 'Printed']) await own.locator(`details.bomcat[data-bom-cat="${cat}"] > summary`).click();
  await shop('Linear motion').locator('.bomtoggle').first().click();
  assert.deepEqual({ ...await list(), focus: undefined }, { ...rest, drawers: 1, told: 1 }, 'a part opens its drawer inside the shop');
  await head('Fasteners').click();
  assert.equal((await list()).drawers, 1, 'shutting another shop leaves it open');
  await head('Linear motion').click();
  await own.locator('#bomTable tr.bomdrawer').waitFor({ state: 'detached' });
  assert.deepEqual(await list(), { ...rest, shut: ['Linear motion', 'Fasteners'], focus: 'Linear motion' }, 'shutting its own shop closes it');
  await head('Fasteners').click();
  await does(null, ['buildBomTable']);
  assert.deepEqual(await list(), { ...rest, shut: ['Linear motion'], focus: 'Fasteners' });
});
test('a row says what the part is, its shop says how to order it, and the sheet prints both', async () => {
  await shared?.close();
  shared = undefined;
  const own = await page(), given: Given = { rows: parts('a'), guide: ONE, ...CHOSEN, bom: ['a'], bare: true, names: { version: 1, names: { a: 'Fan' }, ordering: { a: { seller: 'Shop', url: 'https://shop.example/a', option: 'FFB0361-R00', pack: 2, spec: 'Maker FFB0361, 12 V' } } } }, order = 'Option: FFB0361-R00 · Maker FFB0361 · Order 1 pack of 2';
  await does(given, ['enterDeliverables']);
  await own.locator('#bomTable summary').first().click();
  await own.locator('.bomtoggle').click();
  assert.deepEqual([await own.locator('tr.bomrow td > div.delivnote').textContent(), await own.locator('.bomdrawer-src').textContent()], ['12 V', 'Buy this partShop' + order]);
  const [saved] = await Promise.all([own.waitForEvent('download'), own.evaluate(() => { void (window as unknown as InPage).api.downloadPackage?.(); })]), { files: packed } = await JSZip.loadAsync(readFileSync(await saved.path())), sheet = await at.browser.newPage();
  await sheet.setContent(String(await packed['Build_sheet.html']?.async('string')));
  assert.deepEqual(await sheet.locator('#bomTable tr:has(> td.filescell)').evaluateAll(rows => rows.map(row => [row.querySelector('td > div.delivnote')?.textContent, row.querySelector('.filescell')?.textContent])), [['12 V', 'Shop' + order]]);
  assert.match(String(await packed['BOM/BOM.csv']?.async('string')), /FFB0361-R00,Order 1 pack of 2,"Maker FFB0361, 12 V"/, 'the table for the shop keeps every field');
  await sheet.close();
});
test('the offline checklist reads the selected cut and keeps a tick saved under the former dimensions', async () => {
  const sheet = await at.browser.newPage(), key = 'monolith.package.checks.demo', saved = 'Sheets | Panel3 mm sheet, cut to 400 × 200 mm | 1x';
  try {
    await sheet.goto(at.base + '/builder.html');
    await sheet.setContent('<body data-package-build="demo"><div id="bomSec"><details open class="bomcat"><summary class="bcname">Sheets</summary><table class="bom"><tbody>'
      + '<tr><td class="qty">1x</td><td data-tick="Panel3 mm sheet, cut to 400 × 200 mm"><span class="bomname">Panel</span><div class="delivnote">3 mm sheet, cut to 200.25 × 400 mm (width × height)</div></td></tr>'
      + '<tr><td class="qty">2x</td><td data-tick="Rail 200 mmPrinted to 200 mm: rail_x6.stl.">Rail 200 mm</td></tr></tbody></table></details></div></body>');
    await sheet.evaluate(([key, saved]) => localStorage.setItem(key, JSON.stringify({ [saved]: 1 })), [key, saved] as const);
    await sheet.addScriptTag({ url: at.base + '/assets/package/checklist.js' });
    const boxes = sheet.getByRole('checkbox');
    assert.deepEqual(await boxes.evaluateAll(els => els.map(el => el.getAttribute('aria-label'))), [
      'Picked: Sheets | Panel 3 mm sheet, cut to 200.25 × 400 mm (width × height) | 1x', 'Picked: Sheets | Rail 200 mm | 2x',
    ]);
    assert.ok(await boxes.first().isChecked());
    await boxes.first().uncheck();
    assert.equal(await sheet.evaluate(k => localStorage.getItem(k), key), '{}');
  } finally { await sheet.close(); }
});
test('two lines with the same category, name and count keep independent checks in the downloaded sheet', async () => {
  await shared?.close();
  shared = undefined;
  const own = await page(), items = ['a', 'b', 'c'];
  await does({ rows: parts(...items), guide: ONE, ...CHOSEN, bom: items, bare: true, names: { version: 1, names: { a: 'Bolt', b: 'Bolt', c: 'Nut' } } }, ['enterDeliverables']);
  const [saved] = await Promise.all([own.waitForEvent('download'), own.evaluate(() => { void (window as unknown as InPage).api.downloadPackage?.(); })]);
  const { files } = await JSZip.loadAsync(readFileSync(await saved.path())), sheet = await at.browser.newPage();
  try {
    const original = String(await files['Build_sheet.html']?.async('string')), ticks = String(await files['checklist.js']?.async('string'));
    let html = original;
    await sheet.route('**/Build_sheet.html', route => route.fulfill({ contentType: 'text/html', body: html }));
    await sheet.route('**/checklist.js', route => route.fulfill({ contentType: 'text/javascript', body: ticks }));
    await sheet.goto(at.base + '/Build_sheet.html');
    const boxes = sheet.locator('#bomSec input[type=checkbox]'), marks = () => boxes.evaluateAll(els => els.map(el => (el as HTMLInputElement).checked));
    assert.deepEqual(await sheet.locator('#bomSec td[data-tick]').evaluateAll(els => els.map(el => el.getAttribute('data-tick'))), ['Bolt', 'Bolt', 'Nut']);
    await sheet.evaluate(() => localStorage.setItem('monolith.package.checks.' + (document.body.dataset.packageBuild || 'build'), JSON.stringify({ 'Parts | Bolt | 1x': 1, 'Parts | Nut | 1x': 1 })));
    await sheet.reload();
    assert.deepEqual(await marks(), [false, false, true], 'a former tick with two possible owners cannot pick either line');
    assert.deepEqual(await boxes.evaluateAll(els => els.map(el => el.getAttribute('aria-label'))), [
      'Picked: Parts | Bolt | 1x', 'Picked: Parts | Bolt | 1x', 'Picked: Parts | Nut | 1x',
    ]);
    const toggle = async (index: number) => {
      await boxes.nth(index).evaluate(el => (el as HTMLInputElement).click());
      await sheet.reload();
      return marks();
    };
    assert.deepEqual(await toggle(1), [false, true, true]);
    html = original.replace('<td class="qty">1x</td><td data-tick="Bolt">', '<td class="qty">2x</td><td data-tick="Bolt">');
    await sheet.reload();
    assert.deepEqual(await sheet.locator('#bomSec td.qty').allTextContents(), ['2x', '1x', '1x']);
    assert.deepEqual(await marks(), [false, true, true], 'a new quantity for the first line leaves the second alone');
    assert.deepEqual(await toggle(1), [false, false, true]);
    html = original;
    await sheet.reload();
    assert.deepEqual(await marks(), [false, false, true], 'bringing the first line back does not revive an old tick');
    assert.deepEqual(await toggle(1), [false, true, true]);
    assert.deepEqual(await toggle(0), [true, true, true]);
    assert.deepEqual(await toggle(1), [true, false, true]);
    assert.deepEqual(await toggle(0), [false, false, true]);
  } finally { await sheet.close(); }
});
test('reusing stock does not let the only remaining match inherit a shared check', async () => {
  await shared?.close();
  shared = undefined;
  const own = await page();
  await does({ rows: parts('a1', 'a2', 'b1', 'b2', 'c'), guide: ONE, ...CHOSEN, bom: ['a', 'b', 'c'], bare: true,
    names: { version: 1, names: { a: 'Bolt', b: 'Bolt', c: 'Nut' }, donors: [{ id: 'old', label: 'Old machine', parts: [{ name: 'a', quantity: 1 }] }] } }, ['enterDeliverables']);
  const donor = own.locator('#bomDonorChoice');
  await donor.evaluate(el => (el as HTMLInputElement).click());
  const [saved] = await Promise.all([own.waitForEvent('download'), own.evaluate(() => { void (window as unknown as InPage).api.downloadPackage?.(); })]);
  assert.ok(await donor.isChecked());
  assert.equal(await own.locator('[data-shared-tick]').count(), 0, 'only a saved sheet needs migration');
  const { files } = await JSZip.loadAsync(readFileSync(await saved.path())), sheet = await at.browser.newPage();
  try {
    await sheet.goto(at.base + '/builder.html');
    const html = String(await files['Build_sheet.html']?.async('string'));
    await sheet.setContent(html.replace('<script src="checklist.js"></script>', ''));
    assert.deepEqual(await sheet.locator('tr[data-shared-tick] .qty').allTextContents(), ['2x']);
    const former = { 'Parts | Bolt | 2x': 1, 'Parts | Bolt | 1x': 1, 'Parts | Nut | 1x': 1 };
    const key = await sheet.evaluate(() => 'monolith.package.checks.' + (document.body.dataset.packageBuild || 'build'));
    await sheet.evaluate(([key, former]) => localStorage.setItem(key, JSON.stringify(former)), [key, former] as const);
    await sheet.addScriptTag({ content: String(await files['checklist.js']?.async('string')) });
    const checked = await sheet.locator('#bomSec input:checked').evaluateAll(els => els.map(el => el.getAttribute('aria-label')));
    assert.deepEqual(checked.sort(), ['Picked: Parts | Bolt | 1x', 'Picked: Parts | Nut | 1x']);
    assert.ok(!(await sheet.evaluate(k => Object.keys(JSON.parse(localStorage.getItem(k) || '{}') as Record<string, number>), key)).includes('Parts | Bolt | 2x'));
  } finally { await sheet.close(); }
});
test('a saved kit list can only restore a kit it identifies uniquely', async () => {
  const sheet = await at.browser.newPage(), key = 'monolith.package.checks.demo';
  try {
    await sheet.goto(at.base + '/builder.html');
    const kit = (id: string, name: string) => '<tr class="bomkit" data-bom-key="' + id + '"><td class="qty">1x</td><td data-tick="' + name + '">' + name + '</td></tr>';
    await sheet.setContent('<body data-package-build="demo"><div id="bomSec"><details open class="bomcat"><summary class="bcname">Kits</summary><table class="bom"><tbody>'
      + kit('a', 'Small') + kit('b', 'Small') + kit('c', 'Large') + '</tbody></table></details></div></body>');
    const older = { 'Kits | Small1 distinct itemScrew | 1x': 1, 'Kits | Large2 distinct itemsBoltNut | 1x': 1 };
    await sheet.evaluate(([key, older]) => localStorage.setItem(key, JSON.stringify(older)), [key, older] as const);
    await sheet.addScriptTag({ url: at.base + '/assets/package/checklist.js' });
    const boxes = sheet.getByRole('checkbox');
    assert.deepEqual(await boxes.evaluateAll(els => els.map(el => (el as HTMLInputElement).checked)), [false, false, true]);
    await boxes.last().uncheck();
    assert.equal(await sheet.evaluate(k => localStorage.getItem(k), key), '{}');
  } finally { await sheet.close(); }
});
test('what is measured in metres is no count of parts, and a zero is left out on the tile and on the page', async () => {
  const foam: Given = { rows: parts('a', 'foam', 'tape'), guide: ONE, ...CHOSEN, bom: ['a', 'foam', 'tape'], units: { foam: 'm', tape: 'm' }, categories: { foam: 'Soft', tape: 'Soft' } }, own = await page(), counts = () => own.locator('#bomCount, .bccount').allTextContents();
  const tile = async (given: Given) => (await open(given)).says[1];
  const solid: Given = { rows: [{ id: 'r', name: 'Bracket', section: 'Frame', cells: {}, occurrences: ['occ|alpha.step'], files: [{ url: 'files/alpha.step' }] }], guide: ONE, ...CHOSEN, bom: ['alpha.step'] };
  assert.deepEqual([await tile({ ...foam, bare: true }), await tile(foam), await tile(solid)], ['3 distinct items', '3 files · 3 distinct items', '2 files · 1 distinct item'], 'the whole build in one STEP file is a file too');
  await does(foam, ['enterDeliverables']);
  assert.deepEqual((await counts()).sort(), ['1 distinct item · 1 part', '2 distinct items', '3 distinct items · 1 part']);
});
test('only combined sourcing shows one selected project and keeps all choices in the sheet', async () => {
  const own = await page(), host = own.locator('#delivChoiceStrip'), original = own.viewportSize();
  await does({ ...CHOSEN, rows: ROWS, bom: ['a'], guide: ONE, beside: ONE, bare: true });
  await own.evaluate(async () => {
    const { MATRIX_STATE, setMatrix } = await import('../core/state-matrix.js'), { combineMatrices } = await import('../core/pairs.js');
    const matrix = MATRIX_STATE.MAT, extra = { id: 'brace', label: 'Brace', values: [{ code: 'N', label: 'None' }] };
    if (!matrix) throw new Error('Expected the open project to have a matrix');
    setMatrix('MAT', combineMatrices([{ id: 'demo', label: 'Demo', matrix }, { id: 'other', label: 'Other', matrix: { ...matrix, axes: [...matrix.axes, extra], rows: [] } }],
      [{ projects: ['demo', 'other'], align: [{ project: 'other', points: [{ at: [0, 0, 0] }] }], rows: [{ cells: { 'other.size': { S: 'need' } } }] }], 'demo'));
    (window as unknown as InPage).chooseBuild({ size: 'S', 'other.size': 'S', brace: 'N' });
  });
  await does(null, ['enterDeliverables'], ['renderBuildChoiceStrip', 'primerChoiceStrip'], ['renderBuildChoiceStrip']);
  const picker = own.locator('.source-picker'), select = picker.getByRole('combobox', { name: 'Configuration' });
  assert.deepEqual(await select.locator('option').allTextContents(), ['Configuration', 'Shared', 'Other']);
  assert.equal(await picker.locator('dd').count(), 0);
  for (const id of ['primerChoiceStrip', 'buildChoiceStrip']) assert.deepEqual(await own.locator('#' + id + ' .build-choice-cell').evaluateAll(cells => cells.map(c => c.getAttribute('title'))), ['Size: Small', 'Brace: None']);
  const checkLayout = async (width: number, height: number, stacked = width <= 980) => {
    await own.setViewportSize({ width, height });
    const [bar, bom, file, download] = await Promise.all(['.source-picker', '#bomSec', '#pkgList', '#dlPkg'].map(css => own.locator(css).evaluate(el => el.getBoundingClientRect().top)));
    assert.ok(bar && bom && file && download && bar < bom && bom < height);
    if (stacked) {
      assert.ok(bar >= await own.locator('#delivHd').evaluate(el => el.getBoundingClientRect().bottom), 'the selector clears the heading');
      assert.ok(bar < download && download < bom && bom < file);
    } else assert.ok(await picker.evaluate(el => el.getBoundingClientRect().left) > await own.locator('#bomSec').evaluate(el => el.getBoundingClientRect().right));
  };
  await checkLayout(1440, 900);
  assert.equal(await picker.locator('small').textContent(), '', 'an option named Size is not a measured build size');
  const header = own.locator('#delivHd');
  await header.evaluate(el => el.insertAdjacentHTML('beforeend', '<div class="flagpanel"><input type="text"></div>'));
  assert.ok(await picker.evaluate(el => el.getBoundingClientRect().top) >= await header.evaluate(el => el.getBoundingClientRect().bottom), 'report input remains clear');
  await header.locator('.flagpanel').evaluate(el => el.remove());
  await own.locator('#pkgCol').evaluate(el => el.setAttribute('hidden', ''));
  assert.equal(await header.locator('.lead').evaluate(el => getComputedStyle(el).marginRight), '0px');
  await own.locator('#pkgCol').evaluate(el => el.removeAttribute('hidden'));
  await select.selectOption({ label: 'Shared' });
  assert.deepEqual(await picker.locator('dd').allTextContents(), ['Small']);
  await picker.getByRole('button', { name: 'Close' }).click();
  assert.equal(await select.inputValue(), '');
  await select.selectOption({ label: 'Other' });
  assert.deepEqual(await picker.locator('dd').allTextContents(), ['None']);
  const root = own.locator('html'), mode = await root.getAttribute('class');
  try {
    await root.evaluate(el => { el.classList.remove('dev-pointer'); el.classList.add('dev-touch'); });
    await checkLayout(1194, 834, true);
    await root.evaluate(el => { el.classList.remove('dev-touch'); el.classList.add('dev-pointer'); });
    await checkLayout(1194, 834);
  } finally { await root.evaluate((el, original) => original === null ? el.removeAttribute('class') : el.setAttribute('class', original), mode); }
  await checkLayout(390, 844);
  const option = select.locator('option').last();
  await option.evaluate(el => { el.textContent = 'Other'.repeat(20); });
  assert.equal(await picker.locator('button').evaluate(el => el.getBoundingClientRect().width), 44);
  assert.ok(await picker.evaluate(el => el.scrollWidth <= el.clientWidth));
  await option.evaluate(el => { el.textContent = 'Other'; });
  await picker.getByRole('button', { name: 'Close' }).click();
  assert.equal(await picker.locator('dd').count(), 0);
  await select.selectOption({ label: 'Other' });
  await select.press('Escape');
  assert.equal(await select.inputValue(), '');
  await select.selectOption({ label: 'Shared' });
  const [saved] = await Promise.all([own.waitForEvent('download'), own.evaluate(() => { void (window as unknown as InPage).api.downloadPackage?.(); })]);
  const zip = await JSZip.loadAsync(readFileSync(await saved.path())), sheet = String(await zip.files['Build_sheet.html']?.async('string'));
  assert.match(sheet, /title="Brace: None"/);
  assert.match(sheet, /class="build-choice-strip" style="--strip-cols: 1;/, 'the sheet keeps the measured project strip layout');
  assert.doesNotMatch(sheet, /class="source-picker"/);
  await own.waitForFunction(() => document.getElementById('dlProg')?.textContent?.startsWith('Downloaded'));
  const progress = own.locator('#dlPack');
  assert.equal(await progress.evaluate(el => getComputedStyle(el).borderTopWidth), '0px');
  assert.ok(await progress.evaluate(el => el.getBoundingClientRect().bottom) < await own.locator('#bomSec').evaluate(el => el.getBoundingClientRect().top));
  await own.locator('#pkgList').evaluate(el => el.replaceChildren());
  assert.equal(await own.locator('#pkgList').isVisible(), false);
  await does({ ...CHOSEN, rows: ROWS, bom: ['a'], guide: ONE }, ['enterDeliverables']);
  assert.deepEqual(await host.locator('.build-choice-cell').allTextContents(), ['SizeSmall']);
  assert.equal(await picker.count(), 0);
  if (original) await own.setViewportSize(original);
});

test('a build without a file of its own still downloads its build sheet and its parts list', async () => {
  const own = await page(), button = own.locator('#dlPkg');
  await does({ rows: ROWS, guide: ONE, ...CHOSEN, bom: ['a'], bare: true }, ['enterDeliverables']);
  assert.deepEqual([await button.isEnabled(), await own.locator('#dlProg').textContent()], [true, '']);
  const [saved] = await Promise.all([own.waitForEvent('download'), own.evaluate(() => { void (window as unknown as InPage).api.downloadPackage?.(); })]), { files: packed } = await JSZip.loadAsync(readFileSync(await saved.path()));
  await own.waitForFunction(() => document.getElementById('dlProg')?.textContent?.startsWith('Downloaded'));
  assert.deepEqual([Object.keys(packed).filter(name => !name.endsWith('/')), await own.locator('#dlProg').textContent()], [['BOM/BOM.csv', 'NOTICE.txt', 'checklist.js', 'Build_sheet.html'], 'Downloaded · the build sheet and the BOM.']);
  await does({ rows: ROWS, guide: ONE, ...CHOSEN, bom: [], bare: true }, ['enterDeliverables']);
  assert.deepEqual([await button.isEnabled(), await own.locator('#pkgList .pkgrow').count(), await own.locator('#pkgCount').textContent()], [false, 0, ''], 'with nothing on the list there is nothing to download, and nothing is listed');
});
const JSZip = zipReader as { loadAsync(data: Buffer): Promise<{ files: Record<string, { async(type: 'string'): Promise<string> }> }> };
/** Stands in for the worker that makes the STEP file of the whole build: it keeps which files it is asked for, and is done with `stats` when the test lets it finish. */
const stepMaker = async (): Promise<unknown> => (await page()).evaluate(() => {
  const w = window as unknown as { asked: string[]; stats: { sources?: object[] }; made(): void; finish(): void; Worker: unknown };
  w.asked = [];
  w.stats = {};
  w.Worker = class {
    onmessage?: (event: { data: object }) => void;
    postMessage({ id, input }: { id: number; input: { sources: { url: string; id?: string }[] } }) {
      w.asked.push(...input.sources.map(({ url }) => url.split('/').at(-1) ?? ''));
      w.finish = () => this.onmessage?.({ data: { type: 'done', id, step: new TextEncoder().encode('ISO-10303-21;'), stats: { placedFromFiles: 1, placedReused: 0, unplaced: [], generated: [], ...w.stats, sources: (w.stats.sources ?? []).map(source => ({ id: input.sources[0]?.id ?? input.sources[0]?.url, ...source })) }, kernel: { fetchMs: 0, initMs: 0, totalMs: 0, fromCache: true, wasmBytes: 0, cold: false, instanceMs: 0 } } });
      w.made();
    }
    terminate() { /* nothing runs */ }
  };
});
test('the offline sheet and its CSV find each local file under the name it has in the zip', async () => {
  const own = await page(), bom = ['Left', 'Right', 'Tool'], folder = 'STLs/Cut & drill';
  const left = '/files/left/Plate%20%231.stl', right = 'files/right/Plate%20%231.stl', remote = 'https://github.com/acme/demo/blob/main/tool.stl';
  const ordering = { Left: { file: left }, Right: { file: right }, Tool: { file: remote } };
  await own.route('**/files/**', route => route.fulfill({ body: route.request().url().includes('/left/') ? 'left' : 'right' }));
  await own.route('https://raw.githubusercontent.com/**', route => route.fulfill({ body: 'tool' }));
  await does({ rows: parts(...bom), bom, bare: true, folders: { Left: folder, Right: folder }, names: { version: 1, names: {}, ordering } }, ['enterDeliverables']);
  const hrefs = (on: Page) => on.locator('td.filescell a[href]').evaluateAll(anchors => anchors.map(a => a.getAttribute('href')));
  const [saved] = await Promise.all([own.waitForEvent('download'), own.evaluate(() => { void (window as unknown as InPage).api.downloadPackage?.(); })]);
  const { files } = await JSZip.loadAsync(readFileSync(await saved.path())), sheet = await at.browser.newPage();
  try {
    await sheet.setContent(String(await files['Build_sheet.html']?.async('string')));
    const csv = String(await files['BOM/BOM.csv']?.async('string'));
    const paths = ['STLs/Cut%20%26%20drill/1x_Plate%20%231.stl', 'STLs/Cut%20%26%20drill/1x_Plate%20%231%20(2).stl'];
    assert.deepEqual(await hrefs(own), [left, right, remote], 'the live page keeps its sources');
    assert.deepEqual(await hrefs(sheet), [...paths, remote]);
    for (const [i, path] of paths.entries()) assert.equal(await files[decodeURIComponent(path)]?.async('string'), i === 0 ? 'left' : 'right');
    assert.deepEqual(csv.split('\r\n').slice(1).map(row => row.split(',')[5]), [...paths.map(path => '../' + path), remote]);
  } finally { await sheet.close(); }
});
test('a download is the build it was asked for, whatever the reader changes meanwhile, and its sheet has nothing that only works here', async () => {
  const own = await page(), files = [['alpha.step', 'A'], ['beta.step', 'B'], ['gone.step', 'A']];
  await own.route('**/files/*', route => route.request().url().includes('gone') ? route.fulfill({ status: 404 }) : route.fulfill({ body: 'file' }));
  await stepMaker();
  const rows = files.map(([name = '', size = '']) => ({ id: name, name, section: 'Frame', cells: { size: { A: size === 'A' ? 'need' : 'out', B: size === 'B' ? 'need' : 'out' } }, occurrences: ['occ|' + name], files: [{ url: 'files/' + name }] }));
  const build = (size: string, bom: Given['bom'] = files.flatMap(([name = '', of]) => of === size ? [name] : [])): Given => ({ rows, bom, axes: [{ id: 'size', label: 'Size', values: [{ code: 'A', label: 'Build A', default: true }, { code: 'B', label: 'Build B' }] }], config: { size },
    names: { version: 1, names: {}, donors: [{ id: 'old', label: 'Old machine', parts: [{ name: 'Screw', quantity: 1 }] }] } });
  /** What only makes sense on the page: a panel to try again, the choice to reuse parts, an open part, and its button. */
  const LIVE = ['.action-details', '#bomDonorControl', '.bomdrawer', '.bomtoggle', '#pkgCol'], live = (on: Page) => on.evaluate(all => all.filter(one => document.querySelector('#delivPanel ' + one)), LIVE);
  const download = async (other: Given) => {
    const [saved] = await Promise.all([own.waitForEvent('download'), own.evaluate(async next => {
      const w = window as unknown as InPage & { asked: string[]; made(): void; finish?: () => void };
      w.asked = [];
      const made = new Promise<void>(done => { w.made = done; });
      void w.api.downloadPackage?.();
      w.openProject(next);
      await made;
      w.finish?.();
    }, other)]);
    const { files: packed } = await JSZip.loadAsync(readFileSync(await saved.path())), text = async (name: string) => String(await packed[name]?.async('string')), sheet = await at.browser.newPage();
    await sheet.setContent(await text('Build_sheet.html'));
    const says = await sheet.evaluate(() => ({ build: document.body.dataset.packageBuild, missing: [...document.querySelectorAll('tr.pkgmissing')].map(row => row.textContent), fails: document.querySelector('#filesFailures')?.textContent, note: document.querySelector('#bomNote')?.textContent }));
    const sources = await sheet.locator('td.filescell a[href]').evaluateAll(links => links.map(a => a.getAttribute('href')));
    const result = { name: saved.suggestedFilename(), packed: Object.keys(packed).filter(one => !one.endsWith('/')), asked: await own.evaluate(() => (window as unknown as { asked: string[] }).asked), told: await own.locator('#dlProg').textContent(), parts: (await text('BOM/BOM.csv')).trim().split('\r\n').slice(1).map(row => [row.split(',')[0], row.split(',')[5]]), sources, ...says, live: await live(sheet) };
    await sheet.close();
    return result;
  };
  await does(build('A'), ['enterDeliverables']);
  await own.locator('#bomTable summary').first().click();
  await own.locator('.bomtoggle').first().click();
  assert.deepEqual(await live(own), LIVE.slice(1));
  const always = { name: 'demo-A-files.zip', asked: ['alpha.step', 'gone.step'], build: 'A', live: [] };
  assert.deepEqual(await download(build('B')), { ...always, packed: ['CAD/demo-A.step', 'STLs/1x_alpha.step.stl', 'BOM/BOM.csv', 'NOTICE.txt', 'checklist.js', 'Build_sheet.html'], parts: [['Alpha.step', '../STLs/1x_alpha.step.stl'], ['Gone.step', '']], sources: ['STLs/1x_alpha.step.stl'], told: 'Downloaded · the build sheet, the BOM and 2 files.',
    missing: ['1xGone.stepFilenot downloaded'], fails: 'One file could not be downloaded and is not in the zip.', note: 'Every part this configuration resolved to, as it stood when this sheet was made.' });
  await does(build('A', 'failed'), ['enterDeliverables']);
  await own.locator('#bomTable .action-details').waitFor();
  assert.deepEqual((await download(build('B'))).live, []);
});
test('a download says what did not arrive: in the folder it belongs to, and in the STEP file of the whole build', async () => {
  const own = await page(), folders = { Plate: 'STLs/Sides', Cover: 'STLs/Sides' }, given: Given = { rows: [...parts('Rail', 'Plate', 'Cover'), { id: 'cad', name: 'CAD', section: 'Frame', cells: {}, files: [{ url: 'files/frame.step' }] }], bom: ['Rail', 'Plate', 'Cover'], folders };
  let lost = /Plate/;
  await own.route('**/files/*', route => lost.test(route.request().url()) ? route.fulfill({ status: 404 }) : route.fulfill({ body: 'file' }));
  await stepMaker();
  let packed: string[] = [];
  const download = async (sources: { url: string; error?: string }[], placedFromFiles: number) => {
    await does(given, ['enterDeliverables']);
    const [saved] = await Promise.all([own.waitForEvent('download'), own.evaluate(async stats => {
      const w = window as unknown as InPage & { stats: object; made(): void; finish(): void };
      Object.assign(w, { stats, made: () => { w.finish(); } });
      await w.api.downloadPackage?.();
    }, { sources, placedFromFiles })]);
    const { files } = await JSZip.loadAsync(readFileSync(await saved.path()));
    packed = Object.keys(files);
    const sheet = await files['Build_sheet.html']?.async('string') ?? '';
    return own.evaluate(([step, noted]) => ({ step, noted, warns: document.querySelector('#dlProg')?.classList.contains('warn'), says: [...document.querySelectorAll('#filesFailures .delivmiss')].map(line => line.textContent).slice(1), folders: [...document.querySelectorAll('#pkgList .pkgfolder')].map(row => row.textContent).filter(row => /CAD|STLs/.test(row ?? '')) }), [Object.keys(files).some(name => name.endsWith('.step')), sheet.includes('The whole-build STEP')] as const);
  };
  const sides = ['STLs1 file', 'STLs/Sides1 of 2 files'];
  const whole = 'CADthe whole build, one STEP file', partly = ['The whole-build STEP could not be made, so it is not in the zip. 1 of its 2 part files could not be read.'], none = ['The whole-build STEP could not be made, so it is not in the zip. Its part files could not be read.'];
  assert.deepEqual(await download([{ url: 'a' }, { url: 'b' }], 2), { step: true, noted: false, warns: true, says: [], folders: [whole, ...sides] });
  assert.deepEqual(await download([{ url: 'a' }, { url: 'b', error: 'it could not be downloaded (HTTP 500)' }], 1), { step: false, noted: true, warns: true, says: partly, folders: ['CADnot downloaded', ...sides] }, 'a STEP file that is not whole is not in the zip');
  assert.deepEqual(await download([{ url: 'a', error: 'it is not published (HTTP 404)' }], 0), { step: false, noted: true, warns: true, says: none, folders: ['CADnot downloaded', ...sides] });
  lost = /nothing/;
  const all = ['STLs1 file', 'STLs/Sides2 files'], alone = await download([{ url: 'a' }, { url: 'b', error: 'it could not be downloaded (HTTP 500)' }], 1);
  assert.deepEqual([alone.step, alone.warns, alone.noted, alone.folders], [false, true, true, ['CADnot downloaded', ...all]], 'the STEP file alone is reason enough to say so');
  let refusals = 2;
  await own.route('**/files/*Cover*', route => refusals-- > 0 ? route.abort() : route.fulfill({ body: 'file' }));
  let ticks = 1;
  await own.route('**/package/checklist.js', route => ticks-- > 0 ? route.abort() : route.continue());
  await own.evaluate(async () => { const url = '/core/patient-read.js', { patience } = await import(url) as { patience: { wait(): Promise<void> } }; patience.wait = () => Promise.resolve(); });
  assert.deepEqual([await download([{ url: 'a' }, { url: 'b' }], 2), refusals], [{ step: true, noted: false, warns: false, says: [], folders: [whole, ...all] }, -1], 'a connection that comes back loses nothing');
  assert.ok(packed.includes('checklist.js') && ticks < 0, 'nor the tick boxes of the sheet');
});
