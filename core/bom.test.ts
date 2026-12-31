// The parts list: what a build needs and how many, where each part comes from, the sheet it is ordered with, and what is cut to size.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aggregateBom, allFileParts, bomCategoryFor, bomCategoryOrder, bomCsv, captureBomCsv, bomTickDescription, bomDonorId, bomDonorOptions, bomItemForOccurrence, bomItemInSource, boughtUnit, bomItemLinks, bomNativeIssue, bomRowsForOccurrences, bomSections, bomShopGroups, bomUnitSources, bomWithKits, currentBomRows, generatedPackageFiles, hasShopLinks, isDownloadableFileUrl, linkedBomIdentities, memberBomRows, NO_CUT_SIZE, packagedFileName, packageFolder, prettyBomName, setBomDonor, sizeExpression, sizeLawMm, sizedBomRows, SUPPLY_QUANTITY_UNAVAILABLE, supplyRows, validateBomDocument, validateManifestDocument, type BomItem, type BomSizedRules, type BomDocument, type ManifestDocument } from './bom.js';
import { at, must } from './checked.js';
import { reconcileMatrixWithManifest, type SeedMatrixDocument } from './matrix-seed.js';
import { setPartNames, type PartNamesDocument } from './part-names.js';
import { registerSupplyQuantity, type SupplyAnswer } from './project-plugins.js';
import type { PartDetails } from './part-details.js';
import { setBuilderDocs } from './state-builder-docs.js';
import { setConfiguration } from './state-configuration.js';
import { BuildGuide } from './guide.js';
import { guideOf } from './guide.support.ts';
import { setGuide } from './state-guide.js';
import { MATRIX_STATE, setMatrix } from './state-matrix.js';
import { MODEL_STATE, setModel } from './state-model.js';

const rows: BomItem[] = [{ name: 'Bracket', category: 'Parts', quantity: 3, componentId: 'cmp_a', geomId: 'geo_a' }, { name: 'Spacer', category: 'Parts', quantity: 1, componentId: 'cmp_b', geomId: 'geo_b' }];
const manifestOf = (parts: Record<string, string>): ManifestDocument => ({ assembly: { parts: Object.entries(parts).map(([occId, componentId]) => ({ occId, name: componentId, componentId })) } });
const manifest = manifestOf({ occ_a1: 'cmp_a', occ_a2: 'cmp_a', occ_b1: 'cmp_b' });
const STL = 'https://github.com/example/project/blob/main/bracket.stl';
const meta = { geo_a: { description: 'Printed bracket', links: [{ label: 'STL', url: STL }, { label: 'Source', url: 'https://example.com/bracket' }] } };
/** Two brackets, and two motors of two bodies each. */
const motors: BomDocument = { schemaVersion: 2, data: [{ name: 'Bracket', category: 'Parts', quantity: 3, componentId: 'cmp_a', geomId: 'geo_a', kind: 'part' }, { name: 'NEMA17 S45R', category: 'Parts', quantity: 2, componentId: 'asm:motor', geomId: '', kind: 'assembly' }],
  occurrences: { occ_a1: { item: 'cmp_a' }, occ_a2: { item: 'cmp_a' }, occ_m1a: { item: 'asm:motor', unit: 'M:1' }, occ_m1b: { item: 'asm:motor', unit: 'M:1' }, occ_m2a: { item: 'asm:motor', unit: 'M:2' }, occ_m2b: { item: 'asm:motor', unit: 'M:2' } } };
const SMALL = { size: { small: ['occ_a1', 'occ_a2', 'occ_m1a', 'occ_m1b', 'occ_rail'], large: ['occ_m2a', 'occ_m2b'] } };

interface Build { bom?: BomDocument; parts?: Record<string, Record<string, string[]>> | null; config?: Record<string, string>; manifest?: ManifestDocument | null; names?: PartNamesDocument | null; donor?: string; about?: PartDetails['geometryMeta'] }
/** Opens a build: `parts` says which occurrences each choice of an axis brings. */
function build({ bom = motors, parts = SMALL, config = {}, manifest: listed = null, names = null, donor = '', about = {} }: Build = {}): void {
  setMatrix('MAT', parts && { version: 1, sections: [], axes: Object.entries(parts).map(([id, codes]) => ({ id, values: Object.keys(codes).map(code => ({ code })) })),
    rows: Object.entries(parts).flatMap(([axis, codes]) => Object.entries(codes).map(([code, occurrences]) => ({ id: code + '-parts', kind: 'subassembly', occurrences, cells: { [axis]: { [code]: 'need' } } }))) });
  setConfiguration('treeCfg', config);
  setConfiguration('cfgSize', null);
  setModel('BUILD', null);
  setModel('MANIFEST', listed);
  setGuide('GUIDE', null);
  setModel('PART_DETAILS', about ? { geometryMeta: about } : {});
  setBuilderDocs('_deliv', { bom });
  setPartNames(names);
  setBomDonor(donor);
}
const counts = (list: readonly BomItem[] = currentBomRows()) => list.map(({ name, quantity }) => [name, quantity]);
const unitOf = (item: string, unit: string) => JSON.stringify([item, unit]);
const names = (more: Partial<PartNamesDocument>): PartNamesDocument => ({ version: 1, names: {}, ...more });

test('a build counts the parts its choices bring, each bought assembly once', () => {
  const of = (source: BomDocument, listed: ManifestDocument | null, ...ids: string[]) => bomRowsForOccurrences(source, listed, new Set(ids), meta);
  const list: BomDocument = { data: rows }, plain = of(list, manifest, 'occ_a1', 'occ_a2');
  assert.deepEqual([plain.applied, plain.matchedOccurrences, counts(plain.rows)], [true, 2, [['Bracket', 2]]]);
  assert.deepEqual([at(plain.rows, 0).description, bomItemLinks(at(plain.rows, 0)).length], ['Printed bracket', 2]);
  assert.deepEqual(counts(of({ data: [at(rows, 0), { ...at(rows, 0), name: 'Bracket:1', quantity: 1 }, { ...at(rows, 0), name: 'Bracket:2', quantity: 1 }] }, manifest, 'occ_a1', 'occ_a2').rows), [['Bracket', 2]], 'rows of one component are one row');
  const mapped = of(motors, null, 'occ_a1', 'occ_a2', 'occ_m1a', 'occ_m1b', 'occ_rail', 'occ|occ_m2a');
  assert.deepEqual([mapped.applied, mapped.matchedOccurrences, counts(mapped.rows).sort()], [true, 5, [['Bracket', 2], ['NEMA17 S45R', 2]]], 'two bodies of one motor are one motor, and a rail without an entry is not counted');
  assert.equal(must(mapped.rows.find(({ name }) => name === 'Bracket'), 'the bracket').description, 'Printed bracket');
  assert.deepEqual([of(motors, null, 'occ_rail'), of({ data: [] }, manifest, 'occ_a1'), of(list, manifestOf({ occ_x: 'cmp_x' }), 'occ_x')].map(({ applied, reason }) => [applied, reason]),
    [[false, 'manifest-occurrence-mismatch'], [false, 'bom-source-empty'], [false, 'bom-identity-mismatch']]);
});

test('the open build is what the parts list, its files and the sheet are made of', () => {
  const file = (name: string) => [{ label: 'STEP', url: `https://github.com/example/project/blob/main/${name}.step` }], open = (config: Record<string, string>) => { build({ bom: { data: rows }, manifest, about: meta, config, parts: { size: { small: ['occ_a1', 'occ_a2'], large: ['occ_b1'] } } }); };
  open({ size: 'small' });
  assert.deepEqual(counts(), [['Bracket', 2]]);
  assert.deepEqual([bomNativeIssue(), allFileParts().map(({ url }) => url)], [null, [STL]]);
  assert.match(bomCsv(), /bracket\.stl/);

  const listed = structuredClone(manifest), [a, b, c] = must(must(listed.assembly, 'the assembly').parts, 'its parts') as [{ rel?: string[] }, { rel?: string[] }, { rel?: string[] }];
  a.rel = ['Frame:1', 'Small:1', 'Bracket:1']; b.rel = ['Frame:1', 'Small:1', 'Bracket:2']; c.rel = ['Frame:1', 'Large:1', 'Spacer:1'];
  const matrix = must(MATRIX_STATE.MAT, 'the matrix'), [small, large] = matrix.rows as [SeedMatrixDocument['rows'][number], SeedMatrixDocument['rows'][number]];
  Object.assign(small, { sourcePath: 'Frame+Small', sourceType: 'cad-subassembly', files: file('small') });
  Object.assign(large, { sourcePath: 'Frame+Large', sourceType: 'cad-subassembly', files: file('large') });
  matrix.rows.push({ ...small, id: 'gone', sourcePath: 'Frame+Removed' }, { ...small, id: 'unbound', occurrences: [] }, { ...small, id: 'option', kind: 'option' }, { ...small, id: 'unsafe', files: [{ url: 'javascript:bad.step' }] });
  assert.deepEqual([allFileParts().map(({ url }) => url), counts()], [[STL], [['Bracket', 2]]], 'the file of an assembly is neither a download nor something to buy');
  assert.doesNotMatch(bomCsv(), /small\.step/);
  assert.deepEqual(must(reconcileMatrixWithManifest(matrix, listed).document.rows.find(({ sourcePath }) => sourcePath === 'Frame+Large'), 'the large row').files, file('large'), 'and it is still there after another import');

  build({ config: { size: 'small' } });
  assert.deepEqual([counts().sort(), bomNativeIssue()], [[['Bracket', 2], ['NEMA17 S45R', 1]], null]);
  assert.deepEqual(['occ_m1b', 'occ|occ_a1', 'occ_rail'].map(id => bomItemForOccurrence(id)), [{ item: 'asm:motor', unit: unitOf('asm:motor', 'M:1'), joined: true, row: motors.data?.[1] }, { item: 'cmp_a', unit: unitOf('cmp_a', 'occ_a1'), joined: false, row: motors.data?.[0] }, null], 'a body answers with its assembly, a part for itself');
  build({ bom: { data: rows } });
  assert.equal(bomItemForOccurrence('occ_a1'), null, 'a list without that map answers nothing');
  const ofBody = (occId: string, source: BomDocument | null) => boughtUnit('occ|' + occId, occId, source);
  assert.deepEqual([ofBody('occ_a1', null), ofBody('occ_a1', { data: rows }), ofBody('occ_rail', motors), boughtUnit('belt|xy', '', motors)], ['occ|occ_a1', 'occ|occ_a1', null, 'belt|xy'], 'without the map a body stands for itself, with it a body that is left out is no part');
  const alike: BomDocument = { data: motors.data ?? [], occurrences: { a: { item: 'cmp_a', unit: '1' }, m: { item: 'asm:motor', unit: '1' }, first: { item: 'asm:motor' }, second: { item: 'asm:motor', unit: 'first' } } };
  assert.notEqual(ofBody('a', alike), ofBody('m', alike), 'two items may both call their unit 1');
  assert.equal(ofBody('first', alike), ofBody('second', alike));
  assert.equal(must(bomItemInSource('first', alike), 'the first body').joined, true, 'a unit may carry the name of its first body');
});

test('a build that cannot be counted lists nothing and says why', () => {
  const open = (parts: Record<string, Record<string, string[]>> | null, bom: BomDocument) => { build({ parts, bom, config: { size: 'small' } }); return [counts(), bomNativeIssue()?.code]; };
  assert.deepEqual(open(null, { ...motors, rules: { supplies: [{ name: 'Belt', category: 'self-sourced', quantity: 4 }] } }), [[], 'decision-tree-occurrences-missing'], 'not even the supplies');
  assert.match(must(bomNativeIssue(), 'the reason').message, /imported part occurrences/);
  const member = memberBomRows({ project: 'sub', source: { ...motors, rules: { supplies: [{ name: 'Belt', category: 'self-sourced', unit: 'm', quantity: 4 }] } }, manifest: null, occurrences: ['occ_a1'], geometryMeta: {}, material: '' });
  assert.deepEqual(member.map(({ project, name, quantity }) => [project, name, quantity]), [['sub', 'Bracket', 1], ['sub', 'Belt', 4]]);
  assert.equal(bomNativeIssue()?.code, 'decision-tree-occurrences-missing', 'a project beside it does not clear that');
  assert.deepEqual(open({ size: { small: ['occ_a1'] } }, { data: [{ name: 'Old', category: 'Parts', quantity: 1 }] }), [[], 'bom-native-identity-missing']);
});

test('every file of the package has its folder, and each project of a build its own section', () => {
  const folders: [string, Parameters<typeof packageFolder>[0]][] = [['DXFs', { category: 'Sheet metal part (.DXF)', url: 'https://x/y.dxf' }], ['STLs', { category: 'printed', url: 'https://x/y.stl' }], ['CAD', { category: 'CAD', url: 'https://x/y.step' }],
    ['CAD/CNC milled', { category: 'CNC milled', url: 'files/plate.step' }], ['CAD/Sheet metal', { category: 'sheet metal', url: 'files/panel.step' }], ['CAD', { category: 'CAD assembly (.STEP)', url: 'https://x/y.step' }], ['STLs', { category: 'FDM printed', url: 'files/Foot.stl' }],
    ['Docs', { category: 'kit', url: 'https://x/y.pdf' }], ['Docs', null], ['Upper Assembly/STLs', { category: 'printed', url: 'files/Foot.stl', section: 'Upper Assembly' }]];
  for (const [folder, item] of folders) assert.equal(packageFolder(item), folder, JSON.stringify(item));
  const sections = bomSections(['Motion', 'Frame'].map((section, i) => ({ name: 'M5x8 BHCS', quantity: i + 2, category: 'self-sourced', section })));
  assert.deepEqual(sections.map(({ label, categories }) => [label, categories.flatMap(([, items]) => counts(items))]), [['Motion', [['M5x8 BHCS', 2]]], ['Frame', [['M5x8 BHCS', 3]]]]);
});

test('where a part comes from depends on the choice that decides it', () => {
  const of = (name: string, categories?: Record<string, string>): BomItem => ({ name, category: 'Parts', quantity: 1, componentId: name, ...(categories && { categories }) }), order = ['kit', 'printed', 'reused', 'self-sourced'];
  const bom: BomDocument = { schemaVersion: 2, data: [of('Screw', { '*': 'reused', M: 'kit' }), of('Spacer', { '*': 'printed' }), of('Old')], occurrences: { s: { item: 'Screw' }, p: { item: 'Spacer' }, o: { item: 'Old' } }, rules: { categories: { default: 'self-sourced', order, rules: [] } } };
  const from = (choice: string) => bomRowsForOccurrences(bom, null, new Set(['s', 'p', 'o']), {}, choice).rows.map(({ category }) => category);
  assert.deepEqual(['M', 'P', ''].map(from), [['kit', 'printed', 'Parts'], ['reused', 'printed', 'Parts'], ['reused', 'printed', 'Parts']]);
  assert.deepEqual([bomCategoryFor(at(bom.data ?? [], 0), 'M'), bomCategoryFor(at(bom.data ?? [], 0), 'S'), bomCategoryFor(at(bom.data ?? [], 2), 'M')], ['kit', 'reused', 'Parts']);
  build({ bom });
  assert.deepEqual([bomCategoryOrder(), bomCategoryOrder(motors)], [order, ['Parts', 'Hardware', 'Motion', 'Files']]);
});

const sheet = (...lines: string[]): string => lines.join('\r\n');
test('one missing file leaves the other sources of that part in the packaged CSV', () => {
  const local = '/files/print.stl', missing = 'files/spare.step';
  build({ config: { size: 'small' }, about: { geo_a: { links: [local, missing, STL].map(url => ({ label: 'File', url })) } } });
  const selected = captureBomCsv(), separate = bomCsv(), sources = [local, missing, STL].join(' | ');
  assert.ok(separate.includes(sources), 'a separate CSV keeps all original URLs');
  build({ config: { size: 'large' } });
  const packed = bomCsv(selected, url => url === local ? '../STLs/2x_print.stl' : url === missing ? '' : url);
  assert.doesNotMatch(bomCsv(), /Bracket/);
  assert.equal(packed, separate.replace(sources, '../STLs/2x_print.stl | ' + STL));
});

test('the sheet has a column only for what a line of it says', () => {
  const belt = { name: 'GT2 belt, 9/10 mm', category: 'self-sourced', unit: 'm', quantityFrom: 'beltLength', note: '3 m for a 250 mm bed.', when: { size: ['large'] } }, { note: _note, ...silent } = belt;
  const open = (...supplies: object[]) => { build({ config: { size: 'large' }, bom: { ...motors, rules: { supplies } } }); return bomCsv(); }, COLUMNS = 'Part Name,Quantity,Category,Kit,Per Kit,Source';
  let answer: SupplyAnswer = { unavailable: 'Not known yet.' };
  registerSupplyQuantity('beltLength', () => answer);
  assert.equal(open(), sheet(COLUMNS, 'NEMA17 S45R,1,Parts,,,'));
  assert.equal(open(belt), sheet(COLUMNS + ',Note', 'NEMA17 S45R,1,Parts,,,,', '"GT2 belt, 9/10 mm",,self-sourced,,,,Not known yet. 3 m for a 250 mm bed.'));
  answer = { quantity: 3.5 };
  assert.equal(open(belt), sheet(COLUMNS + ',Unit', 'NEMA17 S45R,1,Parts,,,,', '"GT2 belt, 9/10 mm",3.5,self-sourced,,,,m'));
  assert.equal(open(silent, { name: 'Glue', category: 'self-sourced', note: 'Labelled "spare".' }), sheet(COLUMNS + ',Unit,Note', 'NEMA17 S45R,1,Parts,,,,,', 'Glue,,self-sourced,,,,,"Labelled ""spare""."', '"GT2 belt, 9/10 mm",3.5,self-sourced,,,,m,'));
  build({ config: { size: 'large' }, bom: { ...motors, data: (motors.data ?? []).map(row => ({ ...row, description: 'Cut to 730 mm' })) } });
  assert.equal(bomCsv(), sheet(COLUMNS + ',Description', 'NEMA17 S45R,1,Parts,,,,Cut to 730 mm'), 'what the page says under a part');
  answer = {};
});

test('the list of a build is worked out once, and again when shapes of it arrive or it has a part more', () => {
  setModel('registry', new Map());
  let quantity = 3;
  registerSupplyQuantity('beltLength', () => ({ quantity }));
  build({ config: { size: 'large' }, bom: { ...motors, rules: { supplies: [{ name: 'Belt', category: 'self-sourced', quantityFrom: 'beltLength' }] } } });
  const first = currentBomRows();
  quantity = 4;
  assert.equal(currentBomRows(), first);
  for (const comes of [() => { setModel('arrivals', (MODEL_STATE.arrivals ?? 0) + 1); }, () => { MODEL_STATE.registry.set('belt|drawn', { meshes: [], name: 'belt' }); }]) {
    comes();
    assert.deepEqual(counts(), [['NEMA17 S45R', 1], ['Belt', quantity++]]);
  }
  MODEL_STATE.registry.clear();
  registerSupplyQuantity('beltLength', () => ({}));
});

test('the sheet says where to order, in the order of the shops, and no cell can run as a formula', () => {
  const COLUMNS = 'Part Name,Quantity,Category,Kit,Per Kit,Source,Where to buy', shops = [{ id: 'printer', name: 'Printer shop' }, { id: 'fasteners', name: 'Fastener shop' }];
  const open = (ordering?: PartNamesDocument['ordering']) => { build({ config: { size: 'small' }, names: names({ names: { Bracket: 'Bracket, black' }, ...(ordering && { shops, ordering }) }) }); return bomCsv(); };
  const motor = { spec: 'NEMA17, 45 mm shaft', shop: 'printer' }, offer = { seller: 'Bracket Store', url: 'https://shop.example/42', option: 'Black, 10 pieces' };
  assert.equal(open({ Bracket: { spec: 'Angle, "black"', shop: 'fasteners', pack: 10 }, 'NEMA17 S45R': motor }),
    sheet(COLUMNS + ',Order,Specification', 'NEMA17 S45R,1,Parts,,,,Printer shop,,"NEMA17, 45 mm shaft"', '"Bracket, black",2,Parts,,,,Fastener shop,Order 1 pack of 10,"Angle, ""black"""'));
  assert.equal(open({ Bracket: { spec: 'Angle', shop: 'fasteners', pack: 10, ...offer }, 'NEMA17 S45R': motor }),
    sheet(COLUMNS + ',Seller,Offer link,Option,Order,Specification', 'NEMA17 S45R,1,Parts,,,,Printer shop,,,,,"NEMA17, 45 mm shaft"', '"Bracket, black",2,Parts,,,,Fastener shop,Bracket Store,https://shop.example/42,"Black, 10 pieces",Order 1 pack of 10,Angle'));
  assert.match(open({ Bracket: { spec: '+3 mm', shop: 'fasteners', ...offer, seller: '=1+1', option: '=HYPERLINK("x","y")' } }), /,Fastener shop,'=1\+1,https:\/\/shop\.example\/42,"'=HYPERLINK\(""x"",""y""\)",,'\+3 mm$/);
  assert.match(open(), /^Part Name,Quantity,Category,Kit,Per Kit,Source\r\n/);
});

test('a supply says how much a build needs of it, or why that is not known', () => {
  const supply = { category: 'self-sourced', unit: 'm', quantityFrom: 'beltLength', note: '3 m for a 250 mm bed.' }, name = 'GT2 belt, 9/10 mm', { category, note } = supply;
  const supplies = [{ ...supply, name: 'GT2 belt, 6 mm' }, { ...supply, name }], thin = 'supply|GT2 belt, 6 mm';
  const of = (answer: SupplyAnswer = {}, sets = 1, rules: object[] = supplies) => supplyRows({ data: rows, rules: { supplies: rules } }, new Set([thin]), undefined, sets, from => from === 'beltLength' ? answer : {});
  assert.deepEqual(supplyRows({ data: rows, rules: { supplies } }, new Set([thin, 'supply|' + name])), [], 'a supply the build leaves out brings no row');
  assert.deepEqual(of(), [{ category, name, note }], 'without an answer the row keeps its rule in words');
  assert.deepEqual([of({ quantity: 4 }), of({ quantity: 1.5 }, 2)], [4, 3].map(quantity => [{ category, name, quantity, unit: 'm' }]));
  assert.deepEqual(of({ unavailable: 'Not known at this size.' }), [{ category, name, note: 'Not known at this size. ' + note }]);
  assert.deepEqual(of({ quantity: 0, preview: ['belt|a'] }, 1, [{ category, name, quantityFrom: 'beltLength' }]), [{ category, name, preview: ['belt|a'], note: SUPPLY_QUANTITY_UNAVAILABLE }], 'and never a quantity of 0');
  assert.deepEqual(of({}, 1, [{ category, name: 'Tape', quantity: 0 }]).map(({ quantity, note: why }) => [quantity, why]), [[undefined, SUPPLY_QUANTITY_UNAVAILABLE]]);
});

test('equal lines are one line, in order, and each keeps its links once', () => {
  assert.deepEqual(['__my_part_name', '   '].map(prettyBomName), ['My part name', '']);
  const of = (name: string, category: string, quantity: number, more: Partial<BomItem> = {}): BomItem => ({ name, category, quantity, componentId: 'cmp_' + name, ...more });
  const grouped = aggregateBom([of('Zeta', 'Hardware', 2), of('Alpha', 'Hardware', 1, { items: [of('Alpha', 'Hardware', 3)] }), of('Body', 'Parts', 1, { section: 'Motion' }), of('Body', 'Parts', 2, { section: 'Frame' }), of('Body', 'Parts', 4, { project: 'sub' }), of('', 'Parts', 1), of('NoCat', '', 1)], ['Hardware', 'Parts']);
  assert.deepEqual(grouped.map(([category, items]) => [category, counts(items)]), [['Hardware', [['Alpha', 4], ['Zeta', 2]]], ['Parts', [['Body', 1], ['Body', 2], ['Body', 4]]]]);
  const files: Record<string, boolean> = { '': false, 'https://raw.githubusercontent.com/org/repo/main/part': true, 'https://github.com/org/repo/raw/main/part': true, 'https://github.com/org/repo/releases/download/v1/pack': true, 'https://github.com/org/repo/issues/1': false, [STL]: true,
    'https://example.com/bracket': false, 'https://example.com/model.step': true, 'https://example.com/model.iges': true, 'https://example.com/model.igs': true, 'https://example.com/model.stl.html': false };
  assert.deepEqual(Object.keys(files).filter(isDownloadableFileUrl), Object.keys(files).filter(url => files[url]));
  const own = { ...at(rows, 0), description: 'Keep own', external_links: ['First', 'Again'].map(title => ({ url: 'https://example.com/dup.stl', title })) };
  const row = at(bomRowsForOccurrences({ data: [own] }, manifest, new Set(['occ_a1']), { geo_a: { description: 'Other', note: 'A note', links: [{ url: 'https://example.com/dup.stl', label: 'Third' }, { url: 'https://example.com/extra.step' }] } }).rows, 0);
  assert.deepEqual([row.description, row.note, bomItemLinks(row)], ['Keep own', 'A note', [{ title: 'First', url: 'https://example.com/dup.stl' }, { title: 'Source', url: 'https://example.com/extra.step' }]]);
  build({ manifest, config: { size: 'small' }, bom: { data: [{ ...at(rows, 0), url: 'https://example.com/page', external_links: [{ url: 'https://example.com/page' }, { url: 'https://example.com/part.dxf', title: 'DXF' }] }] } });
  assert.deepEqual([[...linkedBomIdentities()], allFileParts().map(({ url }) => url)], [['cmp_a'], ['https://example.com/page', 'https://example.com/part.dxf']]);
});

const split = (out: ReturnType<typeof bomWithKits>) => Object.fromEntries(out.map(([category, items]) => [category, items.map(({ name, quantity, kit, donor, note }) => [name, quantity ?? note, ...(kit ? [counts(kit.items)] : []), ...(donor ? [donor] : [])])]));
test('kits take what they hold, a machine taken apart gives what fits, and the rest is bought', () => {
  const kits = [{ id: 'general', name: { FL: 'General FL Kit', '*': 'General Kit' }, material: 'M', countBy: '^Plate$', contents: { FL: { Plate: 2, Screw: 5, Insert: 4 } } }, { id: 'z', name: { '*': 'Z Kit' }, material: 'M', when: { zmat: ['M'] }, countBy: '^Block$', contents: { '*': { Block: 4, Screw: 10 } } },
    { id: 'other', name: { '*': 'Printed Kit' }, material: 'P', contents: { '*': { Screw: 99 } } }], donors = [{ id: 'fl', label: 'Donor A', when: { type: ['FL'] }, parts: [{ name: 'Screw', quantity: 4 }, { name: 'Washer', quantity: 10 }, { name: 'Rail', quantity: 5, when: { rail: ['small'] } }] }, { id: 'fi', label: 'Donor B', when: { type: ['FI'] }, parts: [{ name: 'Screw', quantity: 10 }] }];
  const config = { material: 'M', type: 'FL', zmat: 'M', rail: 'small' }, kit = (name: string, quantity: number, categories = { '*': 'kit' }): BomItem => ({ name, category: 'kit', quantity, categories }), own = (name: string, more: Partial<BomItem>): BomItem => ({ name, category: 'self-sourced', ...more });
  build({ parts: null, config, bom: { schemaVersion: 2, data: [], rules: { categories: { default: 'custom', order: ['kit', 'self-sourced', 'custom', 'reused'] } } } as unknown as BomDocument, names: names({ supplyAxis: 'material', platformAxis: 'type', kits, donors }) });
  assert.deepEqual([bomDonorOptions(config).map(({ id }) => id), bomDonorId()], [['fl'], '']);
  const input: [string, BomItem[]][] = [['kit', [kit('Block', 8), kit('Plate', 3), kit('Screw', 33, { '*': 'self-sourced', M: 'kit' } as never), kit('Insert', 10), own('SubScrew', { quantity: 2, project: 'member' })]],
    ['self-sourced', [own('Screw', { quantity: 5 }), own('Rail', { quantity: 2 }), own('Belt', { quantity: 4, unit: 'm' }), own('Grease', { note: 'Buy tube' })]]];
  setBomDonor('fl');
  assert.equal(bomDonorId(), 'fl');
  const all = split(bomWithKits(input, config));
  assert.deepEqual(all, {
    kit: [['General FL Kit', 2, [['Insert', 8], ['Plate', 3], ['Screw', 10]]], ['Z Kit', 2, [['Block', 8], ['Screw', 20]]]],
    'self-sourced': [['Belt', 4], ['Grease', 'Buy tube'], ['Screw', 4], ['SubScrew', 2]], custom: [['Insert', 2]], reused: [['Rail', 2, 'Donor A'], ['Screw', 4, 'Donor A']],
  }, 'as many kits as the part that counts them asks for, the more particular kit first, and of 38 screws 30 from kits and 4 from the donor');
  const without = split(bomWithKits(input, config, undefined, ''));
  assert.deepEqual(without['self-sourced'], [['Belt', 4], ['Grease', 'Buy tube'], ['Rail', 2], ['Screw', 8], ['SubScrew', 2]]);
  assert.equal(bomDonorId(), 'fl');
  assert.deepEqual(split(bomWithKits(input, config)), all, 'comparing with no reuse leaves the chosen stock allocation alone');
  assert.deepEqual(Object.keys(all), ['kit', 'self-sourced', 'custom', 'reused'], 'in the order of the project');
  assert.deepEqual(split(bomWithKits(input, { ...config, rail: 'large' })).reused, [['Screw', 4, 'Donor A']], 'what the donor has for another choice stays there');

  build({ parts: { material: { M: ['s1', 's2', 's3'] } }, config: { material: 'M' }, donor: 'd', bom: { schemaVersion: 2, data: [own('Screw', { quantity: 3, componentId: 'cmp_s', note: 'A note beside a number' })], occurrences: { s1: { item: 'cmp_s' }, s2: { item: 'cmp_s' }, s3: { item: 'cmp_s' } } },
    names: names({ supplyAxis: 'material', shops: [{ id: 'f', name: 'Fasteners' }], ordering: { Screw: { shop: 'f', pack: 10 } }, kits: [{ id: 'k', name: { '*': 'Kit' }, material: 'M', contents: { '*': { Screw: 1 } } }], donors: [{ id: 'd', label: 'Donor A', parts: [{ name: 'Screw', quantity: 1 }] }] }) });
  const csv = bomCsv();
  assert.match(csv, /^Part Name,Quantity,Category,Kit,Per Kit,Source,Where to buy,Order,Specification,Donor\r\n/, 'a note beside a number opens no column');
  for (const line of ['Kit,1,kit,,,,,,,', 'Screw,1,kit,Kit,1,,Fasteners,Order 1 pack of 10,,', 'Screw,1,reused,,,,,,,Donor A', 'Screw,1,self-sourced,,,,Fasteners,Order 1 pack of 10,,']) assert.ok(csv.split('\r\n').includes(line), line);
  assert.deepEqual(bomShopGroups([{ name: 'Screw', quantity: 1 }, { name: 'Screw', quantity: 1, donor: 'Donor A' }]).map(([shop, list]) => [shop, list.map(({ donor }) => donor)]), [['', ['Donor A']], ['f', [undefined]]], 'nobody has to order what the donor gives');
  setPartNames({ version: 1, names: {}, ordering: { Screw: { url: 'https://shop.example/screw', seller: 'Shop' }, Nut: { hint: 'Any' } } });
  const sold = (...rows: BomItem[]) => hasShopLinks([['self-sourced', rows]]), bought = { name: 'Screw' };
  assert.deepEqual([sold({ name: 'Nut' }, bought), sold({ name: 'Kit', kit: { id: 'k', items: [bought] } }), sold({ name: 'Nut' }), sold({ ...bought, donor: 'Donor A' }), sold()], [true, true, false, false, false], 'a list has shop links where a row to buy has one, in a kit too');
});

test('the units of one part are shared out in the order they are built in, a kit assembly first', () => {
  const units = ['u1', 'u2', 'u3', 'u4', 'u5', 'u6'], rel = (id: string) => ['Mount:1', id === 'u3' ? 'KitSub 9mm:1' : 'Generic:1', 'Screw:' + id];
  build({ parts: { material: { M: units } }, config: { material: 'M' }, donor: 'd', manifest: { m: { parts: units.map(occId => ({ occId, rel: rel(occId) })) } }, bom: { schemaVersion: 2, data: [{ name: 'Screw', category: 'self-sourced', quantity: 6, componentId: 'cmp_s' }], occurrences: Object.fromEntries(units.map(id => [id, { item: 'cmp_s' }])) },
    names: names({ supplyAxis: 'material', kitSubassembly: 'KitSub', kits: [{ id: 'k', name: { '*': 'K' }, material: 'M', contents: { '*': { Screw: 4 } } }], donors: [{ id: 'd', label: 'Donor', parts: [{ name: 'Screw', quantity: 1 }] }] }) });
  const shared = (...order: string[]) => { const found = bomUnitSources({ material: 'M' }, order.map(id => 'occ|' + id)).categories; return units.map(id => found.get(unitOf('cmp_s', id))?.keys().next().value); };
  assert.deepEqual(shared(...units), ['kit', 'kit', 'kit', 'kit', 'reused', 'self-sourced']);
  assert.deepEqual(shared('u1', 'u2', 'u3', 'u4', 'u6', 'u5'), ['kit', 'kit', 'kit', 'kit', 'self-sourced', 'reused']);
});

test('one occurrence can exhaust a kit and a donor after a missing occurrence', () => {
  const ids = ['a', 'b', 'c'], config = { material: 'M' };
  build({ config, parts: { material: { M: ids } }, donor: 'd', bom: { schemaVersion: 2, data: [{ name: 'Screw', category: 'Parts', quantity: 3, componentId: 's' }], occurrences: Object.fromEntries(ids.map(id => [id, { item: 's' }])) },
    names: names({ supplyAxis: 'material', kits: [{ id: 'k', name: { '*': 'K' }, material: 'M', contents: { '*': { Screw: 1 } } }], donors: [{ id: 'd', label: 'Donor', parts: [{ name: 'Screw', quantity: 1 }] }] }) });
  const guide = guideOf([{ stage: 'Frame', id: 'one', shows: ids.map(id => 'occ|' + id) }]);
  const before = bomUnitSources(config, ids);
  setGuide('OPEN', new BuildGuide(guide, { config, has: () => true, quantities: new Map([['occ|a', 0], ['occ|b', 3]]) }));
  try {
    const { categories } = bomUnitSources(config, ids);
    assert.notEqual(categories, before.categories);
    assert.equal(categories.has(unitOf('s', 'a')), false);
    assert.deepEqual(categories.get(unitOf('s', 'b')), new Map([['kit', 1], ['reused', 1], ['Parts', 1]]));
    assert.deepEqual(categories.get(unitOf('s', 'c')), new Map([['Parts', 1]]));
  } finally { setGuide('OPEN', null); }
});

test('a parts list or a list of the model with a mistake is refused, and every mistake is named', () => {
  const problems = (doc: unknown) => validateBomDocument(doc), says = (doc: unknown, ...texts: string[]) => { const found = problems(doc).join('\n'); for (const text of texts) assert.ok(found.includes(text), `${text} in ${found}`); };
  assert.deepEqual([problems({ data: [{ name: 'Part', componentId: 'cmp_p', quantity: 1, items: [{ name: 'Sub', quantity: 2 }] }] }), problems({ ...motors, rules: { version: 2, ignoreComponents: [], aliases: {}, purchasedComponents: ['Driver board'] } })], [[], []]);
  for (const bad of ['Board', [''], [' _Board'], [3]]) says({ ...motors, rules: { purchasedComponents: bad } }, 'purchasedComponents');
  for (const bad of ['bad', []]) says(bad, 'must be an object');
  says({ schemaVersion: '2', data: [] }, 'schemaVersion');
  says({ data: [{ quantity: 1 }] }, 'componentId');
  assert.ok(problems({ data: [{ name: 'A', kind: 'invalid', quantity: Infinity, categories: { a: 1 }, mergedFrom: [''], selectors: [1], external_links: [{ url: '' }], items: 'bad' }] }).length >= 6);
  says({ data: [{ name: 'A', componentId: 'cmp_a' }], occurrences: Object.fromEntries(Array.from({ length: 7 }, (_, i) => ['o' + i, { item: 'missing_' + i }])) }, '2 further occurrences');
  assert.ok(problems({ data: [], occurrences: { o1: { item: '', unit: '' } } }).length >= 2);
  says({ data: [], rules: { version: '1', ignoreComponents: [''], ignoreContainers: [''], aliases: { a: '' }, separateParts: [{ container: 'c', component: '', name: 'n' }], categories: { default: '', order: [''], rules: 'bad' }, supplies: [{ name: 'Belt', quantity: 1.5, quantityFrom: 'beltLength' }, { name: '', quantity: 0 }] } },
    'positive integer without quantityFrom', 'separateParts', 'categories');
  const part = { occId: 'o1', rel: ['A'], ungrouped: false, cfg: { s: '1' }, m: Array(16).fill(0), c: [0, 0, 0], meshFrame: { matrixMm: Array(16).fill(0), geometryId: 'g', geometryHash: 'h', referenceHash: 'r' } };
  assert.deepEqual(validateManifestDocument({ v: { variant: 'v', doc: 'd', objects: { a: 'b' }, parts: [part] } }), []);
  assert.match(validateManifestDocument([]).join(), /must be an object/);
  assert.match(validateManifestDocument({}).join(), /no variants/);
  assert.ok(validateManifestDocument({ v: { variant: 1, doc: 2, objects: { a: 3 }, parts: [{ occId: 1, rel: [2], ungrouped: 'no', cfg: { a: 1 }, m: [1, 2], c: [1, 2], meshFrame: { matrixMm: [1], geometryId: '', geometryHash: '', referenceHash: '' } }] } }).length >= 10);
});

test('sized BOM rules compute sheet cut dimensions, released per-size print STLs, and rounded supply lengths',()=>{
  const sized={
    at:{build_x:250,build_y:250,build_z:250},
    lengths:{'Side tape':{mm:400,per:{build_y:1},supply:'Foam tape'}},
    sheets:{'Side panel':{thicknessMm:3,cut:[{mm:350,per:{build_y:1}},{mm:400,per:{build_z:1}}] as [{mm:number;per:Record<string,number>},{mm:number;per:Record<string,number>}]}},
    supplies:{'Foam tape':{roundUpM:1}},
    prints:{
      root:'https://example.invalid/repo/blob/main/',
      files:{Corner:'STLs/corner.stl'},
      types:{side:{label:'Horizontal side',folder:'STLs/Horizontals',released:[{mm:278,file:'STLs/Horizontals/250_side.stl'},{mm:328,file:'STLs/Horizontals/300_side.stl'},{mm:378,file:'STLs/Horizontals/350_side.stl'}]}},
      occurrences:{occ_x:{mm:278,per:{build_x:1},type:'side'},occ_y:{mm:278,per:{build_y:1},type:'side'}},
    },
  };
  assert.equal(sizeLawMm({mm:400,per:{build_y:1}},sized.at,{build_y:350}),500);
  const occMap:Record<string,string>={occ_x:'cmp_rail',occ_y:'cmp_rail'};
  const res=sizedBomRows([
    {name:'Side tape',quantity:4,category:'self-sourced'},
    {name:'Side panel',quantity:2,category:'self-sourced'},
    {name:'Rail',quantity:2,category:'printed',componentId:'cmp_rail'},
    {name:'Corner',quantity:12,category:'printed'},
    {name:'M3 nut',quantity:32,category:'self-sourced'},
  ],sized,{build_x:300,build_y:350,build_z:300},{ids:['occ|occ_x','occ|occ_y'],itemOf:id=>occMap[id]});
  assert.equal(res.rows.length,5,'consumed length strips drop and sized rails split per released length');
  assert.equal(res.rows[0]?.description,'3 mm sheet, cut to 450 × 450 mm (width × height)');
  assert.deepEqual(res.rows.filter(r=>r.fileFolder==='STLs/Horizontals').map(r=>r.preview),[['occ|occ_x'],['occ|occ_y']]);
  assert.deepEqual(res.rows.filter(r=>r.fileFolder==='STLs/Horizontals').map(r=>[r.name,r.quantity,r.url]),[
    ['Horizontal side 328 mm',1,'https://example.invalid/repo/blob/main/STLs/Horizontals/300_side.stl'],
    ['Horizontal side 378 mm',1,'https://example.invalid/repo/blob/main/STLs/Horizontals/350_side.stl'],
  ]);
  assert.equal(packageFolder(res.rows.find(r=>r.fileFolder==='STLs/Horizontals')),'STLs/Horizontals');
  assert.equal(res.rows.find(r=>r.name==='Corner')?.url,'https://example.invalid/repo/blob/main/STLs/corner.stl');
  assert.equal(res.lengths.get('Foam tape'),2000);
  const supplies=supplyRows({schemaVersion:2,data:[],rules:{sized,supplies:[{name:'Foam tape',category:'self-sourced',unit:'m',quantityFrom:'sizedLength'}]}},undefined,res.lengths);
  assert.equal(supplies[0]?.quantity,2);
  assert.deepEqual(validateBomDocument({schemaVersion:2,data:[],rules:{sized}}),[]);
  const badSized=validateBomDocument({schemaVersion:2,data:[],rules:{sized:{at:{build_x:'bad'},supplies:{'Foam tape':{roundUpM:-1}},sheets:{s:{thicknessMm:'no',cut:[]}},prints:{root:1,types:{a:{label:'',folder:'',released:'no'}},occurrences:{o:{mm:'x',type:''}}}}}});
  assert.ok(badSized.length>=6);
  assert.ok(badSized.some(p=>p.includes('must be above zero')));
});

test('a bought part keeps its count and only its reference length keeps the CAD identity', () => {
  const row = { name: 'Rail', quantity: 2, componentId: 'rail', geomId: 'geo', cadNames: ['Rail 300'], mergedFrom: ['copy'] };
  const sized = { at: { length: 300 }, bought: { Rail: { mm: 'length', name: 'Rail {mm} mm' } } };
  const links = { prints: new Map<string, string>(), supplies: new Map<string, string>(), bought: new Map<string, string>() };
  const rail = (length: number) => at(sizedBomRows([row], sized, { length }, undefined, links).rows, 0);
  assert.deepEqual(rail(300), { name: 'Rail 300 mm', quantity: 2, componentId: 'rail', geomId: 'geo', mergedFrom: ['copy'] });
  assert.equal(links.supplies.get('rail'), 'rail');
  assert.equal(rail(300.005).componentId, 'rail');
  assert.deepEqual(rail(350.1234), { name: 'Rail 350.123 mm', quantity: 2, componentId: 'rail@350.123', geomId: 'rail@350.123' });
  assert.equal(links.supplies.get('rail'), 'rail@350.123');
  assert.deepEqual(rail(0), { ...row, note: NO_CUT_SIZE });
  assert.deepEqual(sizedBomRows([{ name: 'Rail' }], sized, { length: 400 }).rows, [{ name: 'Rail 400 mm' }]);
});

test('both bodies of a bought motor lead to the selected part in the guide', () => {
  const sized = { at: { z: 250 }, bought: { 'NEMA17 S45R': { mm: 300, per: { z: 1 }, name: 'Motor {mm} mm' } } };
  for (const z of [250, 300, 350]) {
    build({ config: { size: 'small' }, bom: { ...motors, rules: { sized } },
      names: names({ kits: [{ id: 'motors', name: { '*': 'Motor kit' }, contents: { '*': { 'Motor 300 mm': 1 } } }] }) });
    setConfiguration('cfgSize', { z });
    const { details, categories } = bomUnitSources();
    for (const id of ['occ_m1a', 'occ_m1b']) {
      const hit = must(bomItemForOccurrence(id), id), target = must(details.get(hit.unit), 'the sized motor');
      assert.equal(target.name, 'Motor ' + (z + 50) + ' mm');
      assert.deepEqual(categories.get(hit.unit), new Map([[z === 250 ? 'kit' : 'Parts', 1]]));
    }
  }
});

test('a bought part needs a size law and a place for its length in the name', () => {
  const problems = (name: unknown, mm = 'length') => validateBomDocument({ schemaVersion: 2, data: [],
    rules: { sized: { at: { length: 300 }, bought: { Rail: { mm, name } } } } });
  assert.deepEqual(problems('Rail {mm}'), []);
  for (const name of [undefined, '', 300, 'Rail']) assert.match(at(problems(name), 0), /bought.*Rail.*name.*\{mm\}/);
  assert.match(at(problems('Rail {mm}', 'width'), 0), /bought.*Rail.*mm.*width/);
});

test('sheet sizes keep width, height and fractional cuts in the CSV beside any ordering specification', () => {
  const open = (spec?: string) => {
    build({ config: { size: 'small' }, names: spec ? names({ ordering: { Bracket: { spec } } }) : null,
      bom: { ...motors, rules: { sized: { at: {}, sheets: { Bracket: { thicknessMm: 3, cut: [{ mm: 191.25 }, { mm: 520 }] } } } } } });
    return bomCsv().split('\r\n');
  };
  const [header, ...plain] = open();
  const sheet = must(currentBomRows().find(row => row.name === 'Bracket'), 'the selected sheet');
  assert.equal(sheet.description, '3 mm sheet, cut to 191.25 × 520 mm (width × height)');
  assert.equal(bomTickDescription(sheet), '3 mm sheet, cut to 520 × 191 mm');
  assert.equal(header, 'Part Name,Quantity,Category,Kit,Per Kit,Source,Description');
  assert.ok(plain.includes('Bracket,2,Parts,,,,"3 mm sheet, cut to 191.25 × 520 mm (width × height)"'));
  assert.ok(open('+Cut, "A"').includes('Bracket,2,Parts,,,,,,"\'+Cut, ""A""","3 mm sheet, cut to 191.25 × 520 mm (width × height)"'));
});

test('split print sets use their selected counts in the archive and keep distinct files', () => {
  const rails = (other: string, b = 200, name = 'Rail_x3') => sizedBomRows([{ name, componentId: 'rail', quantity: 3 }], {
    at: {}, prints: { root: 'files/', files: {}, types: { rail: { label: 'Rail', folder: 'STLs', released: [{ mm: 100, file: 'short_x3.stl' }, { mm: 200, file: other }] } },
      occurrences: { a: { type: 'rail', mm: 100 }, b: { type: 'rail', mm: b }, c: { type: 'rail', mm: b } } }
  }, {}, { ids: ['a', 'b', 'c'], itemOf: () => 'rail' }).rows;
  const taken = new Set<string>(), [short, long] = rails('long_x3.stl');
  assert.ok(short && long);
  assert.equal(short.description, undefined);
  assert.equal(bomTickDescription(short), 'Printed to 100 mm: short_x3.stl.');
  const together = at(rails('long_x3.stl', 100), 0);
  assert.equal(bomTickDescription(together), together.description);
  assert.deepEqual([short.url, long.url], ['files/short_x3.stl', 'files/long_x3.stl']);
  assert.equal(packagedFileName({ ...short }, taken), '1x_short.stl');
  assert.equal(packagedFileName(long, taken), '2x_long.stl');
  assert.equal(packagedFileName({ url: 'LONG.stl', quantity: 2, fileFolder: 'STLs' }, taken), '2x_LONG (2).stl');
  assert.equal(packagedFileName({ url: 'LONG.stl', quantity: 2, fileFolder: 'Other' }, taken), '2x_LONG.stl');
  assert.equal(packagedFileName({ ...short, url: 'files/controller_x3.stl' }, taken), '1x_controller_x3.stl');
  assert.equal(packagedFileName(at(rails('other_x86.stl'), 1), taken), '2x_other_x86.stl');
  assert.equal(packagedFileName(at(rails('long_x3.stl', 200, 'Rail'), 0), taken), '1x_short_x3.stl');
  assert.equal(packagedFileName(together, taken), '3x_short.stl');
  for (const url of ['long_x3.stl?raw=1', 'long%5Fx3.stl', 'long_x3.stl#file']) {
    assert.equal(packagedFileName(at(rails(url), 1), new Set()), '2x_long.stl');
  }
  assert.equal(packagedFileName(at(rails('invalid%xy_x3.stl'), 1), new Set()), '2x_file');
  const fixed = sizedBomRows([{ name: 'clip_x4', quantity: 4 }], {
    at: {}, prints: { root: 'files/', files: { clip_x4: 'clip_x4.stl' }, types: {}, occurrences: {} }
  }, {}).rows;
  assert.equal(packagedFileName(at(fixed, 0), taken), '4x_clip.stl');
  assert.equal(packagedFileName({ name: 'clip_x4', quantity: 4, url: 'clip_x4.stl' }, taken), '4x_clip_x4.stl');
});

test('a project sizes its own sheet and cut pieces from size expressions, and the package cuts the sheet at the chosen size',()=>{
  type Sheets=NonNullable<BomSizedRules['sheets']>;
  const bomWith=(sheets:Sheets,names:string[])=>({schemaVersion:2,data:[
    ...names.map((name,i)=>({name,category:'Parts',quantity:1,componentId:'cmp_plate'+String(i),geomId:'',kind:'part' as const})),
    {name:'Rod',category:'Parts',quantity:2,componentId:'cmp_rod',geomId:'',kind:'part' as const},
    {name:'Peg',category:'Parts',quantity:1,componentId:'cmp_peg',geomId:'',kind:'part' as const}
  ],occurrences:{...Object.fromEntries(names.map((_,i)=>['occ_plate'+(i?String(i):''),{item:'cmp_plate'+String(i)}])),occ_rod1:{item:'cmp_rod'},occ_rod2:{item:'cmp_rod'},occ_peg:{item:'cmp_peg'}},
  rules:{sized:{at:{size_a:200,size_b:200},sheets,cuts:{Rod:{mm:'size_a + 55'}}}}});
  const plate:Sheets[string]={thicknessMm:2,cut:[{mm:'size_a * 2 - 40'},{mm:'(size_b + 75) - 15'}],outline:{cornerRadiusMm:2}};
  const open=(bom:BomDocument)=>{
    build({bom,config:{style:'A'},parts:{style:{A:['occ_plate',...Array.from({length:12},(_,i)=>'occ_plate'+String(i+1)),'occ_rod1','occ_rod2','occ_peg']}}});
    Object.assign(must(MATRIX_STATE.MAT,'the matrix'),{dimensions:['size_a','size_b'].map(id=>({id,label:id,unit:'mm',min:100,max:500,step:10,default:200}))});
    setConfiguration('cfgSize', {size_a:200,size_b:200});
  };
  open(bomWith({Plate:plate},['Plate']));
  for(const [a,b,width,height] of [[120,140,200,200],[200,160,360,220],[460,300,880,360],[250,410,460,470]] as const){
    setConfiguration('cfgSize', {size_a:a,size_b:b});
    const rows=currentBomRows();
    assert.equal(rows.find(row=>row.name==='Plate')?.description,`2 mm sheet, cut to ${width} × ${height} mm (width × height)`);
    assert.equal(rows.find(row=>row.name==='Rod')?.description,`Cut to ${a+55} mm`,'the rod row shows its length at this size');
    assert.equal(rows.find(row=>row.name==='Peg')?.description,undefined,'a row with no size rule is left alone');
    const files=generatedPackageFiles();
    assert.deepEqual(files.map(file=>[file.folder,file.name]),[['DXFs','Plate.dxf']],'only the outlined sheet is cut, into the DXF folder');
    const groups=at(files,0).text.split('\n'), entities=(kind:string)=>groups.flatMap((code,index)=>code==='0'&&groups[index+1]===kind?[index+1]:[]);
    const coord=(entity:number,code:string)=>{ for(let k=entity+1;k<groups.length&&groups[k]!=='0';k+=2) if(groups[k]===code) return Number(groups[k+1]); return NaN; };
    const xs=entities('LINE').flatMap(e=>[coord(e,'10'),coord(e,'11')]), ys=entities('LINE').flatMap(e=>[coord(e,'20'),coord(e,'21')]);
    assert.deepEqual([Math.min(...xs),Math.max(...xs),Math.min(...ys),Math.max(...ys)],[0,width,0,height],'the sheet is the size it is cut to');
    assert.deepEqual(entities('LINE').filter(e=>coord(e,'20')===0&&coord(e,'21')===0).map(e=>[coord(e,'10'),coord(e,'11')]),[[2,width-2]],'straight edges stop where the corners start');
    assert.deepEqual(entities('ARC').map(e=>coord(e,'40')),[2,2,2,2],'four rounded corners');
    assert.deepEqual(entities('ARC').map(e=>[coord(e,'10'),coord(e,'20')]).sort((p,q)=>at(p,0)-at(q,0)||at(p,1)-at(q,1)),
      [[2,2],[2,height-2],[width-2,2],[width-2,height-2]]);
  }
  const names=['../Plate','Cap/Top','Cap:Top',' .. ','CON','con.txt','LPT9','COM10','_CON','CON .txt','COM¹','CONIN$','conout$.log'];
  open(bomWith(Object.fromEntries(names.map(name=>[name,plate])),names));
  assert.deepEqual(generatedPackageFiles().map(file=>file.folder+'/'+file.name),['DXFs/-Plate.dxf','DXFs/Cap-Top.dxf','DXFs/Cap-Top (2).dxf','DXFs/sheet.dxf','DXFs/_CON.dxf','DXFs/_con.txt.dxf','DXFs/_LPT9.dxf','DXFs/COM10.dxf','DXFs/_CON (2).dxf','DXFs/_CON .txt.dxf','DXFs/_COM¹.dxf','DXFs/_CONIN$.dxf','DXFs/_conout$.log.dxf'],
    'a row name never climbs out of the folder, splits it, names a device or overwrites another file');
  const invalid={Infinity:'size_a / (size_a - 200)',NaN:'(size_a - 200) / (size_a - 200)',zero:'size_a - 200',negative:'size_a - 250',huge:'size_a'+' * 10'.repeat(304),tiny:'size_a'+' / 10'.repeat(102),under:'size_a / 201'};
  const res=sizedBomRows([...Object.keys(invalid).map(name=>({name,quantity:1})),{name:'Rod',quantity:1},{name:'Pin',quantity:1}],
    {at:{size_a:200},sheets:Object.fromEntries(Object.entries(invalid).map(([name,mm])=>[name,{thicknessMm:2,cut:[{mm},{mm:'90'}] as [{mm:string},{mm:string}],outline:{cornerRadiusMm:2}}])),cuts:{Rod:{mm:invalid.Infinity},Pin:{mm:'size_a / 200000000000'}}},{size_a:200});
  for(const row of res.rows) assert.deepEqual([row.name,row.description,row.cutOutline,row.note],[row.name,undefined,undefined,NO_CUT_SIZE],`${String(row.name)}: no cut size, no DXF, and the row says why`);
  assert.equal(sizedBomRows([{name:'Pin'}],{at:{size_a:200},cuts:{Pin:{mm:'size_a / 200'}}},{size_a:200}).rows[0]?.description,'Cut to 1 mm','1 mm is the shortest cut');
  const sized=(rule:Record<string,unknown>)=>validateBomDocument({schemaVersion:2,data:[],rules:{sized:{at:{size_a:200},...rule}}});
  const long='size_a'+' + 1'.repeat(15000);
  assert.deepEqual(sized({cuts:{a:{mm:long}}}),[]);
  assert.equal(sizeLawMm({mm:long},{size_a:200},{size_a:100}),15100,'a long flat expression evaluates without deep recursion');
  for(const deep of ['('.repeat(101)+'size_a'+')'.repeat(101),'-'.repeat(101)+'size_a']) assert.match(at(sized({cuts:{a:{mm:deep}}}),0),/more than 100 deep/);
  assert.deepEqual(sized({cuts:{a:{mm:'('.repeat(99)+'size_a'+')'.repeat(99)}}}),[]);
  assert.deepEqual(sized({cuts:{a:{mm:'size_a+1'}},sheets:{s:{thicknessMm:3,cut:[{mm:'size_a'},{mm:200}],outline:{cornerRadiusMm:0}}}}),[]);
  assert.equal(sized({cuts:{a:{mm:'size_b + 1'}}}).length,1,'an expression names only the size axes the rules declare');
  assert.equal(sized({cuts:{a:{mm:'size_a',per:{size_a:1}}}}).length,1,'an expression is the whole law');
  assert.equal(sized({sheets:{s:{thicknessMm:3,cut:[{mm:1},{mm:1}],outline:{cornerRadiusMm:-1}}}}).length,1);
});

const evaluate=(text:string,values:Record<string,number>)=>{
  const term=sizeExpression(text,Object.keys(values));
  return typeof term==='string'?term:term(axis=>values[axis] as number);
};

test('a size expression is arithmetic on the size axes it is given',()=>{
  const at={size_a:300,size_b:250};
  assert.equal(evaluate('size_a + 37',at),337);
  assert.equal(evaluate('size_a+size_b*2-10',at),790,'multiplication before addition');
  assert.equal(evaluate('(size_a + size_b) / 2',at),275);
  assert.equal(evaluate('-size_b + 2.5 * 2',at),-245);
  assert.equal(evaluate('10 - 4 - 3',at),3,'left to right');
  assert.equal(evaluate(' .5 ',at),0.5);
});

test('a size expression names nothing but its size axes and arithmetic',()=>{
  const at={size_a:300};
  for(const text of ['','  ','size_c + 1','Math.max(size_a, 1)','process.exit()','size_a; 1','size_a +','(size_a','size_a)','size_a ** 2','constructor','1e3','size_a size_a'])
    assert.equal(typeof evaluate(text,at),'string',`"${text}" is refused with a reason`);
  assert.match(String(evaluate('size_c + 1',at)),/size_c, which is not a size axis \(size_a\)/);
});

test('a repeated project counts parts per copy and rounds its supply length after adding up every seat',()=>{
  const source:BomDocument={schemaVersion:2,data:[
    {name:'Clip',category:'Parts',quantity:1,componentId:'cmp_clip',geomId:'',kind:'part'},
    {name:'Strip',category:'Parts',quantity:1,componentId:'cmp_strip',geomId:'',kind:'part'}
  ],occurrences:{occ_clip:{item:'cmp_clip'},occ_strip:{item:'cmp_strip'}},rules:{version:1,ignoreComponents:[],aliases:{},
    sized:{at:{},lengths:{Strip:{mm:150,supply:'Tape'}},supplies:{Tape:{roundUpM:0.1}}},
    supplies:[{name:'Tape',category:'self-sourced',unit:'m',quantityFrom:'sizedLength'}]}};
  const rows=(sets:number)=>memberBomRows({project:'addon',source,manifest:null,occurrences:['occ_clip','occ_strip'],geometryMeta:{},material:'',sets}).map(row=>[row.name,row.quantity]);
  assert.deepEqual(rows(1),[['Clip',1],['Tape',0.2]]);
  assert.deepEqual(rows(3),[['Clip',3],['Tape',0.5]],'three seats of 150 mm need 0.5 m, not three rounded 0.2 m');
});

test('a fastener count that follows a size updates the existing part row into one line, and a bought part can carry a size note', () => {
  const source: BomDocument = {
    schemaVersion: 2,
    data: [
      { name: 'M3x8 BHCS', category: 'Parts', quantity: 12, componentId: 'cmp_screw', geomId: 'geo_screw', kind: 'part' },
      { name: 'Linear rail', category: 'Parts', quantity: 2, componentId: 'cmp_rail', geomId: 'geo_rail', kind: 'part' },
    ],
    occurrences: { occ_s1: { item: 'cmp_screw' }, occ_s2: { item: 'cmp_screw' }, occ_r1: { item: 'cmp_rail' }, occ_r2: { item: 'cmp_rail' } },
    rules: {
      sized: {
        at: { length: 250 },
        counts: { 'M3x8 BHCS': 'railScrews' },
        bought: { 'Linear rail': { mm: 300, per: { length: 1 }, name: 'Linear rail {mm} mm', descriptionFrom: 'railNote' } },
      },
    },
  };
  assert.deepEqual(validateBomDocument(source), []);
  assert.ok(validateBomDocument({ schemaVersion: 2, data: [], rules: { sized: { at: { length: 250 }, counts: { 'M3x8 BHCS': '' } } } }).some(p => p.includes('counts')));
  assert.ok(validateBomDocument({ schemaVersion: 2, data: [], rules: { sized: { at: { length: 250 }, bought: { Rail: { mm: 'length', name: 'Rail {mm}', descriptionFrom: '' } } } } }).some(p => p.includes('descriptionFrom')));

  let screwAnswer: SupplyAnswer = { quantity: 18 };
  let railNote: SupplyAnswer = {};
  registerSupplyQuantity('railScrews', () => screwAnswer);
  registerSupplyQuantity('railNote', () => railNote);

  build({
    bom: source, config: { size: 'small' }, parts: { size: { small: ['occ_s1', 'occ_s2', 'occ_r1', 'occ_r2'] } },
    names: names({ shops: [{ id: 'f', name: 'Fasteners' }], ordering: { 'M3x8 BHCS': { shop: 'f', pack: 10 } } }),
  });

  const screws = () => aggregateBom().flatMap(([, items]) => items).filter(item => item.name === 'M3x8 BHCS');
  setConfiguration('cfgSize', { length: 300 });
  assert.deepEqual(screws().map(({ componentId, quantity }) => [componentId, quantity]), [['cmp_screw', 18]], 'more screws than CAD still yields one row keeping its component identity');
  assert.match(bomCsv(), /M3x8 BHCS,18,Parts,,,,Fasteners,Order 2 packs of 10/);

  screwAnswer = { quantity: 8 };
  railNote = { description: 'Cut to length' };
  setConfiguration('cfgSize', { length: 177 });
  assert.deepEqual(screws().map(({ componentId, quantity }) => [componentId, quantity]), [['cmp_screw', 8]], 'fewer screws than CAD shrinks cleanly into one row');
  const rail = must(currentBomRows().find(row => row.name === 'Linear rail 227 mm'), 'the sized rail');
  assert.equal(rail.description, 'Cut to length');
  assert.match(bomCsv(), /Linear rail 227 mm,2,Parts,,,,,,,Cut to length/);

  const repeated = memberBomRows({ project: 'addon', source, manifest: null, occurrences: ['occ_s1', 'occ_s2'], geometryMeta: {}, material: '', size: { length: 300 }, sets: 2, supply: name => name === 'railScrews' ? { quantity: 18 } : {} });
  assert.deepEqual(repeated.map(({ name, quantity }) => [name, quantity]), [['M3x8 BHCS', 36]]);

  for (const [i, bad] of ([{}, { quantity: 0 }, { quantity: -2 }, { quantity: Number.NaN }, { quantity: 10, unavailable: 'Not valid at this size.' }] as SupplyAnswer[]).entries()) {
    screwAnswer = bad;
    setConfiguration('cfgSize', { length: 160 + i });
    const [row] = screws();
    assert.deepEqual([row?.quantity, row?.note], [undefined, bad.unavailable ?? SUPPLY_QUANTITY_UNAVAILABLE], 'a missing, zero or invalid count keeps the row without falling back to the CAD count');
  }
  registerSupplyQuantity('railScrews', () => ({}));
  registerSupplyQuantity('railNote', () => ({}));
});
