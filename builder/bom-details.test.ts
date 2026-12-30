// What stands behind a row of the parts list: the bodies its picture turns, its record in the catalogue, and what the open row prints.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sizedBomRows, type BomDocument, type BomItem } from '../core/bom.ts';
import type { MatrixDocument } from '../core/build-resolve.ts';
import { parseCatalogue, type CatalogueRecord } from '../core/catalogue.ts';
import { must } from '../core/checked.ts';
import { partNamesDocument, setPartNames } from '../core/part-names.ts';
import { registerGeneratorPlugin } from '../core/project-plugins.ts';
import { setBuilderDocs } from '../core/state-builder-docs.ts';
import { setConfiguration } from '../core/state-configuration.ts';
import { partial, registryEntries } from '../core/state-doubles.support.ts';
import { setGuide } from '../core/state-guide.ts';
import { setMatrix } from '../core/state-matrix.ts';
import { setModel } from '../core/state-model.ts';
import { bomDetail, bomDetailHtml, bomDrawerHtml, bomKitProductHtml, bomPreviewIndex, bomRowDetails, bomRowForItem, bomRowKey, bomRowRecord, catalogueRecordFor, flaggedRowKey, rowSubject, safeHttpUrl } from './bom-details.ts';

// Two motors bought whole, each a body and a shaft. Three screws. A bracket made of two that are the same.
const motor = { name: 'Motor', componentId: 'asm:motor' }, screw = { name: 'Screw', componentId: 'cmp_screw' }, bracket = { name: 'Bracket', componentId: 'cmp_bracket', mergedFrom: ['cmp_copy'] };
const of = (item: string, unit = '') => (id: string) => [id, { item, ...(unit && { unit }) }] as const;
const LIST = { schemaVersion: 2, data: [motor, screw, bracket], occurrences: Object.fromEntries([...['m1_body', 'm1_shaft'].map(of('asm:motor', '1')), ...['m2_body', 'm2_shaft'].map(of('asm:motor', '2')), ...['s1', 's2', 's3'].map(of('cmp_screw')), of('cmp_bracket')('b1')]) } as BomDocument;
const ALL = Object.keys(LIST.occurrences ?? {}), mesh = { meshes: [{}] };
const build = (occurrences: string[], bom: unknown = LIST) => { setBuilderDocs('_deliv', { bom } as never); setMatrix('MAT', partial<MatrixDocument>({ axes: [], rows: [{ id: 'all', occurrences }] })); setConfiguration('treeCfg', {}); };
/** The bodies each row turns when `loaded` is there to be drawn. */
const turns = (loaded: string[], ...rows: BomItem[]) => { const index = bomPreviewIndex(new Map(registryEntries(loaded.map(id => ['occ|' + id, mesh])))); return rows.map(row => (index.unitFor(row)?.ids ?? []).join(' ')); };

test('a picture turns one whole piece of the chosen build, and only what is loaded', () => {
  build(ALL);
  assert.deepEqual(turns(ALL, motor, screw, bracket, { ...screw, kit: { id: 'kit', items: [] } }, { ...bracket, project: 'other' }), ['m1_body m1_shaft', 's1', 'b1', '', ''], 'not a kit, and not a row of another project');
  assert.deepEqual(turns(['m1_shaft', 'm2_body', 'm2_shaft', 's2'], motor, screw), ['m2_body m2_shaft', 's2'], 'a whole piece before half of one');
  assert.deepEqual([turns(['m1_shaft'], motor), turns([], motor)], [[''], ['']]);
  build(['m2_body', 'm2_shaft', 's3']);
  assert.deepEqual(turns(ALL, motor, screw, bracket), ['m2_body m2_shaft', 's3', ''], 'the pieces this build has');
});
test('a sized part separated by container only previews bodies from that container', () => {
  const separated = { ...screw, componentId: 'cmp_screw@cover' }, longer = { ...screw, componentId: 'cmp_screw@cover@350' };
  build(['s1', 'c1'], { ...LIST, data: [screw, separated], occurrences: { s1: { item: screw.componentId }, c1: { item: separated.componentId } } });
  assert.deepEqual(turns(['s1', 'c1'], longer, { ...screw, componentId: 'cmp_screw@cover@350.5' }), ['c1', 'c1']);
  assert.deepEqual(turns(['s1'], separated, longer), ['', '']);
});
test('a list that names no pieces is matched by the parts of the model', () => {
  setModel('MANIFEST', { assembly: { parts: [{ occId: 'p1', componentId: 'cmp_copy' }, { occId: 'p2', componentId: 'cmp_bracket' }] } });
  build(['p1'], [bracket]);
  assert.deepEqual(turns(['p1', 'p2'], bracket), ['p1']);
  build(['p2', 'p1'], [bracket]);
  assert.deepEqual(turns(['p1', 'p2'], bracket), ['p2'], 'its own part before the one that is the same');
});
test('what a generator draws, and a supply that names its picture, turn the first one there is', () => {
  registerGeneratorPlugin({ id: 'frame', previewKeys: (item, all) => String(item.componentId).startsWith('frame|') ? [...all].filter(([key, entry]) => key.startsWith('frame|') && 'frame|' + entry.name === item.componentId).slice(0, 1).map(([key]) => key) : null });
  const index = bomPreviewIndex(setModel('registry', new Map(registryEntries([['frame|member|left', { name: 'EX-500', ...mesh }], ...['belt|a', 'belt|b', 'belt|c'].map((key): [string, object] => [key, { ...mesh, smartObject: {} }]), ['belt|empty', { meshes: [], smartObject: {} }], ['belt|shown', { ...mesh, smartObject: {}, narrationOnly: true }]]))));
  setGuide('OPEN', { holds: (key: string) => key !== 'belt|a' } as never);
  assert.deepEqual(['EX-500', 'Tape'].map(name => index.unitFor({ name, componentId: 'frame|' + name })?.ids ?? []), [['frame|member|left'], []]);
  assert.deepEqual([['belt|a', 'belt|b', 'belt|c'], ['belt|nowhere', 'belt|empty', 'belt|shown', 'belt|c'], ['belt|nowhere'], []].map(preview => index.unitFor({ name: 'Belt', preview })?.ids ?? []), [['belt|b'], ['belt|c'], [], []]);
});

const record = (id: string, more: object = {}): CatalogueRecord => ({ id, kind: 'part', name: id, offers: [], githubSources: [], resources: [], ...more });
const SCREW = record('m3x8', { name: 'M3 x 8 mm button head screw', specification: 'ISO 7380', description: 'Fixes the <b>belt</b> clamps.', notes: ['Black fits too.'], githubSources: [{ label: 'Project', url: 'https://github.com/org/project' }],
  resources: [{ label: 'Datasheet', url: 'https://example.org/iso.pdf', kind: 'reference-file' }], offers: Array.from({ length: 9 }, (_, i) => String(i)).map(n => ({ label: 'Seller ' + n, url: `https://seller${n}.example/`, region: 'EU', packSize: '100 pcs' })) });
const KIT = record('kit', { kind: 'product', name: 'Hardware Kit', offers: [...Array(23).keys()].map(n => ({ label: 'Supplier ' + String(n), url: `https://example.org/${String(n)}` })) });

test('a different motor length uses the whole CAD preview and leaves the original offers behind', () => {
  build(ALL);
  const catalogue = parseCatalogue({ schema: 1, revision: 'test', publishedAt: '2026-10-11T00:00:00Z', records: [record('motor-300')],
    bindings: [{ projectId: 'demo', componentId: motor.componentId, catalogueId: 'motor-300' }] });
  const sized = { at: { length: 300 }, bought: { Motor: { mm: 'length', name: 'Motor {mm} mm' } } };
  const row = (length: number) => must(sizedBomRows([motor], sized, { length }).rows[0], 'the motor');
  const longer = row(350);
  assert.equal(longer.componentId, 'asm:motor@350');
  assert.deepEqual(turns(ALL, longer), ['m1_body m1_shaft']);
  assert.equal(catalogueRecordFor(catalogue, 'demo', row(300))?.id, 'motor-300');
  assert.equal(catalogueRecordFor(catalogue, 'demo', longer), null);
  const merged = { ...motor, componentId: 'another', mergedFrom: [motor.componentId] };
  const fromMerge = (length: number) => catalogueRecordFor(catalogue, 'demo', must(sizedBomRows([merged], sized, { length }).rows[0], 'merged motor'));
  assert.equal(fromMerge(300)?.id, 'motor-300');
  assert.equal(fromMerge(350), null);
});

test('a row finds its record by exactly what it is', () => {
  const bind = (projectId: string, by: object, catalogueId: string) => ({ projectId, ...by, catalogueId });
  const catalogue = parseCatalogue({ schema: 1, revision: 'test', publishedAt: '2026-10-11T00:00:00Z', records: [SCREW, KIT, record('bracket', { description: 'Printed.' }), record('other', { description: 'Another.' })],
    bindings: [bind('demo', { componentId: 'cmp_screw' }, 'm3x8'), bind('demo', { kitId: 'kit' }, 'kit'), bind('demo', { componentId: 'cmp_copy' }, 'bracket'), bind('demo', { componentId: 'cmp_two' }, 'other'), bind('member', { componentId: 'cmp_screw' }, 'other')] });
  const finds = (row: BomItem, project = 'demo', from: typeof catalogue | null = catalogue) => { const record = catalogueRecordFor(from, project, row); return record && record.id; };
  assert.deepEqual([finds(screw), finds({ kit: { id: 'kit', items: [] } }), finds(bracket), finds({ ...screw, project: 'member' })], ['m3x8', 'kit', 'bracket', 'other']);
  assert.deepEqual([finds({ componentId: 'new', mergedFrom: ['cmp_copy', 'cmp_two'] }), finds(screw, 'beta'), finds({ name: 'Screw' }), finds({ componentId: 'CMP_SCREW' }), finds(screw, 'demo', null)], [null, null, null, null, null],
    'two answers are none, and neither another project, a name, other letters nor no catalogue gives one');
});
test('a record keeps every seller, says only what the row does not, and gives no address that is not a plain page', () => {
  const detail = must(bomDetail(SCREW, 'Screw'), 'the detail');
  assert.deepEqual([detail.title, detail.offers.length, detail.offers[1]?.meta], [SCREW.name, 9, 'EU · 100 pcs']);
  assert.deepEqual([bomDetail(record('Same', { description: 'x' }), 'same')?.title, bomDetail(record('Same'), 'same'), bomDetail(null, 'x')], ['', null, null]);
  const offers = (...list: object[]) => bomDetail(record('X', { offers: list }), 'X')?.offers.map(({ label, meta }) => label + meta), url = 'https://example.com/a';
  assert.deepEqual(offers({ label: 'Script', url: 'javascript:alert(1)' }, { label: 'Data', url: 'data:text/html,hi' }, { label: 'Login', url: 'https://user:pw@example.com/' }, { label: 'Good', url }, { label: 'Again', url }, { label: '  ', url }), ['Good', 'Again']);
  assert.deepEqual(offers({ label: 'Shop ', url, variant: 'A' }, { label: 'Shop', url, variant: 'B' }, { label: 'Shop', url, variant: 'A' }), ['ShopA', 'ShopB']);
  assert.deepEqual([' https://example.com/x ', 'ftp://example.com/x', 'no address', 7].map(safeHttpUrl), ['https://example.com/x', '', '', '']);
});

const link = (label: string, url: string, meta = '') => `<li><a href="${url}" target="_blank" rel="noopener">${label}</a>${meta && `<span class="bomdrawer-meta">${meta}</span>`}</li>`;
const section = (title: string, inside: string) => `<section class="bomdrawer-sec"><h4 class="t-section--sm">${title}</h4>${inside}</section>`, links = (title: string, ...items: string[]) => section(title, `<ul class="bomdrawer-links">${items.join('')}</ul>`);
const canvas = (name: string) => `<div class="bomdrawer-preview"><canvas class="bomdrawer-canvas" role="img" aria-label="3D view of ${name}"></canvas></div>`, id = (...inside: string[]) => `<div class="bomdrawer-id">${inside.join('')}</div>`, from = (...inside: string[]) => `<div class="bomdrawer-src">${inside.join('')}</div>`;
const is = (html: string, wanted: string, why?: string) => { assert.equal(html.replace(/<svg.*?<\/svg>/g, ''), wanted, why); };
test('an open row prints its picture, its words as words, every seller, and its own files', () => {
  const detail = bomDetail(SCREW, 'Screw'), files = [{ label: 'STL on GitHub', url: 'https://github.com/x/part.stl', meta: '' }], own = links('Files', link('STL on GitHub', 'https://github.com/x/part.stl'));
  const words = '<div class="bomdrawer-text"><div class="bomdrawer-name">M3 x 8 mm button head screw</div><div class="bomdrawer-spec">ISO 7380</div><p class="bomdrawer-desc delivnote">Fixes the &lt;b&gt;belt&lt;/b&gt; clamps.</p><ul class="bomdrawer-notes"><li class="delivnote">Black fits too.</li></ul></div>';
  const sold = (title: string) => links(title, ...SCREW.offers.map(({ label, url }) => link(label, url, 'EU · 100 pcs'))) + links('GitHub source', link('Project', 'https://github.com/org/project'));
  const base = { name: 'Screw <b>', detail, preview: true, inKit: false }, bare = { ...base, name: 'Bearing', detail: null };
  is(bomDrawerHtml({ ...base, id: 'd1', labelId: 't1', links: files }), `<tr class="bomdrawer" id="d1"><td colspan="3"><div class="bomdrawer-in" role="region" aria-labelledby="t1">${id(canvas('Screw &lt;b&gt;'), words) + from(sold('Buy this part'), own)}</div></td></tr>`);
  is(bomDetailHtml({ ...base, preview: false, inKit: true }), id(words) + from(sold('Sold separately')), 'inside a kit');
  is(bomDetailHtml(bare), id(canvas('Bearing')), 'nothing known, nothing said');
  is(bomDetailHtml({ ...bare, kitName: 'Hardware Kit', origin: 'Motion', links: files, rowNote: 'Use the <short> ones' }), id(canvas('Bearing'), '<div class="bomdrawer-text"><p class="bomdrawer-desc delivnote">Use the &lt;short&gt; ones</p></div>') + from(section('Source', '<p class="bomdrawer-origin delivnote">Part of the Hardware Kit</p>'), own));
  const shop = { label: 'Shop', url: 'https://shop.example/bearing', meta: '' }, buys = (title: string) => id(canvas('Bearing')) + from(links(title, link(shop.label, shop.url)), own);
  const included = { ...bare, origin: 'Included with the chain', offers: [shop], links: files };
  is(bomDetailHtml(included), id(canvas('Bearing')) + from(section('Source', '<p class="bomdrawer-origin delivnote">Included with the chain</p>'), links('Where to buy', link(shop.label, shop.url)), own));
  is(bomDetailHtml(included, 'drawer'), buys('Buy this part'), 'the parts table already identifies the source');
  is(bomDetailHtml({ ...bare, inKit: true, offers: [shop], links: files }), buys('Sold separately'));
  const kitSource = section('Source', '<p class="bomdrawer-origin delivnote">Part of the Hardware Kit</p>');
  is(bomDetailHtml({ ...base, inKit: true, kitName: 'Hardware Kit', preview: false }), id(words) + from(kitSource, sold('Sold separately')), 'a seller cannot replace the kit that supplies the part');
  is(bomDetailHtml({ ...bare, offers: [shop], order: 'Option: <A>' }), id(canvas('Bearing')) + from(links('Where to buy', link(shop.label, shop.url)).replace('</ul>', '</ul><p class="bomdrawer-order delivnote">Option: &lt;A&gt;</p>')), 'how to order it stands under its shop');
  is(bomDetailHtml({ ...base, offers: [{ ...shop, url: must(SCREW.offers[0], 'a seller').url }] }), id(canvas('Screw &lt;b&gt;'), words) + from(sold('Where to buy')), 'a seller the catalogue names is named once');
  is(bomDetailHtml({ ...bare, preview: false, origin: 'Motion' }), from(section('Source', '<p class="bomdrawer-origin delivnote">Motion</p>')));
  is(bomKitProductHtml(must(bomDetail(KIT, 'Hardware Kit'), 'the kit')), `<div class="bomkit-product"><div class="bomdrawer-in">${from(links('Buy this kit', ...KIT.offers.map(({ label, url }) => link(label, url))))}</div></div>`);
});
test('the sheet details keep the selected width and height beside the ordering specification', t => {
  const prior = partNamesDocument();
  t.after(() => setPartNames(prior));
  const sized = sizedBomRows([{ name: 'Rear sheet' }], { at: {}, sheets: { 'Rear sheet': { thicknessMm: 3, cut: [{ mm: 191.25 }, { mm: 520 }] } } }, {});
  const sheet = must(sized.rows[0], 'the selected sheet');
  setPartNames(null);
  assert.equal(bomRowDetails(sheet).notes, '3 mm sheet, cut to 191.25 × 520 mm (width × height)');
  setPartNames({ version: 1, names: {}, ordering: { 'Rear sheet': { spec: 'Notch on the top edge.' } } });
  assert.equal(bomRowDetails(sheet).notes, 'Notch on the top edge. · 3 mm sheet, cut to 191.25 × 520 mm (width × height)');
});
test('a row is known by what it is and by the kit it is in', () => {
  const key = (...of: Parameters<typeof bomRowKey>) => bomRowKey(...of), kit = (name: string) => ({ name: 'Kit', kit: { id: name, items: [] } });
  assert.equal(key('Hardware', { componentId: 'CMP_A' }), key('Hardware', { componentId: 'cmp_a' }));
  assert.notEqual(key('Supplies', { name: 'Foam' }), key('Supplies', { name: 'foam' }), 'name-only supplies follow the exact names the bill keeps apart');
  assert.equal(key('Hardware', screw, '', 'frame'), key('Hardware', { ...screw, project: 'frame' }, '', 'door'), 'switching guides keeps the same project on a line');
  assert.notEqual(key('Hardware', screw, '', 'frame'), key('Hardware', screw, '', 'door'));
  const shared = { ...screw, name: 'Named by the door', componentId: 'cmp_door', sources: [{ ...screw, project: 'frame' }, { componentId: 'cmp_door' }] };
  assert.equal(key('Hardware', shared, '', 'door'), key('Hardware', screw, '', 'frame'), 'a line several projects share is known by the part of the first of them');
  assert.equal(rowSubject('k', shared, 'Screw', 'Hardware').about?.project, 'frame', 'and so is a flag on it');
  assert.equal(new Set([key('kit', screw, 'kit'), key('kit', screw), key('other', screw), key('kit', { ...screw, project: 'x' }), key('kit', kit('a')), key('kit', kit('b')), key('kit', { name: 'A' }), key('kit', { name: 'B' })]).size, 8);
});
test('a flag finds the line that now holds its row, in the kit or the reuse it was on', () => {
  const door = { ...screw, project: 'door' }, line = { ...screw, project: 'frame', sources: [{ ...screw, project: 'frame' }, door] };
  const lines = [['kit', line, 'kit'], ['Hardware', line], ['reused', line]].map(([category, row, kit]) => [bomRowKey(category as string, row as BomItem, kit as string | undefined), row as BomItem] as const), [kit = '', bought = '', reused = ''] = lines.map(([key]) => key);
  const at = (category: string, kitId = '') => flaggedRowKey(bomRowKey(category, door, kitId), lines, '');
  assert.deepEqual([at('kit', 'kit'), at('Hardware'), at('reused')], [kit, bought, reused]);
  assert.deepEqual([at('Parts'), at('kit', 'gone')], [bought, kit].map((_, i) => i ? kit : bought), 'a renamed category or kit still leads to the part');
  assert.equal(flaggedRowKey(bomRowKey('Hardware', { ...door, componentId: 'cmp_other' }), lines, ''), '');
});
test('a joined line shows the shops every project knows for it', () => {
  const offer = (n: number) => ({ label: 'Seller ' + n, url: `https://seller${n}.example/` });
  const snapshot = parseCatalogue({ schema: 1, revision: 'r', publishedAt: '2026-10-11T00:00:00Z', records: [record('one', { offers: [offer(1), offer(2)] }), record('two', { offers: [offer(2), offer(3)] })], bindings: [{ projectId: 'frame', componentId: 'cmp_screw', catalogueId: 'one' }, { projectId: 'door', componentId: 'cmp_door', catalogueId: 'two' }] });
  const found = bomRowRecord(snapshot, 'door', { ...screw, sources: [{ ...screw, project: 'frame' }, { componentId: 'cmp_door' }] });
  assert.deepEqual(bomDetail(found, 'Screw')?.offers.map(({ label }) => label), ['Seller 1', 'Seller 2', 'Seller 3']);
});
test('a part met while building finds its row, first in the supply asked for, with the total of the whole build', () => {
  const inKit = { ...screw, quantity: 24 }, loose = { ...screw, quantity: 4 }, pin = { name: 'Pin', componentId: 'cmp_pin', quantity: 2 };
  const list: [string, BomItem[]][] = [['kit', [{ name: 'Hardware kit', kit: { id: 'kit', items: [inKit] } }]], ['self-sourced', [loose, pin]]];
  assert.deepEqual([bomRowForItem(list, 'cmp_screw', 'kit'), bomRowForItem(list, 'cmp_screw', 'self-sourced'), bomRowForItem(list, 'cmp_pin'), bomRowForItem(list, 'cmp_missing')],
    [{ row: inKit, category: 'kit', kitName: 'Hardware kit', kitId: 'kit', section: 'kit', total: 28 }, { row: loose, category: 'self-sourced', kitName: '', total: 28 }, { row: pin, category: 'self-sourced', kitName: '', total: 2 }, null]);
});
test('a paired project with the same component and stock names cannot supply the guide’s part button', () => {
  const project = 'other', stock = { name: 'Foam tape', quantity: 0.3, unit: 'm' };
  const list: [string, BomItem[]][] = [
    ['kit', [{ project, name: 'Other kit', kit: { id: 'foreign', items: [{ ...screw, project, quantity: 12 }] } }]],
    ['Parts', [{ ...stock, project, quantity: 2 }, stock]],
  ];
  assert.equal(bomRowForItem(list, 'cmp_screw'), null);
  assert.deepEqual(bomRowForItem(list, 'foam tape'), { row: stock, category: 'Parts', kitName: '', total: 0.3 });
});
test('a part met while building finds the line its project shares, with the total of every project', () => {
  const uses = [{ project: 'frame', label: 'Frame', quantity: 3, from: '' }, { project: 'door', label: 'Door', quantity: 2, from: 'Hardware kit', inKit: true }, { project: 'door', label: 'Door', quantity: 1, from: '' }];
  const held = { ...screw, quantity: 2, uses }, line = { ...screw, project: 'frame', quantity: 4, uses, sources: [{ name: 'Bolt', componentId: 'cmp_bolt', project: 'frame' }, { ...screw, quantity: 1 }] };
  const list: [string, BomItem[]][] = [['kit', [{ name: 'Hardware kit', kit: { id: 'kit', items: [held] } }]], ['self-sourced', [line]]];
  assert.deepEqual([bomRowForItem(list, 'cmp_screw', 'kit'), bomRowForItem(list, 'cmp_screw', 'self-sourced')].map(found => [found?.row, found?.total]), [[held, 6], [line, 6]]);
  assert.equal(bomRowForItem(list, 'cmp_screw', 'Parts')?.row, line, 'a project without a category of its own still finds the part it buys, not the one in the kit');
  assert.equal(bomRowForItem([['kit', [{ name: 'Hardware kit', kit: { id: 'kit', items: [held] } }]], ['self-sourced', [{ ...line, sources: [{ ...screw, project: 'frame' }] }]]], 'cmp_screw')?.total, 6, 'also when this guide has the part only in a kit');
  assert.equal(bomRowForItem(list, 'cmp_bolt'), null, 'the part of another project is not one of this guide');
});
test('Used in greys and names every count the row does not hold', () => {
  const uses = [{ project: 'a', label: 'A', quantity: 1, from: '' }, { project: 'a', label: 'A', quantity: 2, from: 'Bolt kit', inKit: true }, { project: 'b', label: 'B', quantity: 3, from: 'Old machine' }];
  const seen = ({ kitName = '', donor = '' }) => [...bomDrawerHtml({ name: 'Screw', detail: null, preview: false, inKit: !!kitName, kitName, row: { uses, donor }, id: 'd', labelId: 't' }).matchAll(/<li( class="is-covered")?><span class="qty">(.*?)<\/span><span>(.*?)<\/span>(?:<\/span>)?<\/li>/g)].map(([, covered, count, words = '']) => [covered ? 'grey' : 'own', count, words.replace('<span class="delivnote">', ': ')].join(' '));
  assert.deepEqual(seen({}), ['own 1x A', 'grey 2x A: Part of the Bolt kit', 'grey 3x B: Old machine']);
  assert.deepEqual(seen({ kitName: 'Bolt kit' }), ['grey 1x A: Bought separately', 'own 2x A', 'grey 3x B: Old machine']);
  assert.deepEqual(seen({ donor: 'Old machine' }), ['grey 1x A: Bought separately', 'grey 2x A: Part of the Bolt kit', 'own 3x B']);
});
