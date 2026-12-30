import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', pathname: '/builder.html', hostname: 'localhost' }) as unknown as Location;
const { loadPartNames, partDescription, readPartNames, setPartNames, tablePartName, validPartNamesDocument, orderHint, orderingWords, partOrdering, partShops, shopDisplayName } = await import('./part-names.ts');
const { itemDisplayName, bomCsv, bomShopGroups } = await import('./bom.ts');
const { manualNameForComp } = await import('./callout-name.ts');
const { setBuilderDocs } = await import('./state-builder-docs.ts');

test('before a table: neutral restyled CAD names', () => {
  setPartNames(null);
  assert.equal(itemDisplayName('kit', 'M5 2020 drop-in T-nut'), 'M5 2020 drop-in T-nut');
  assert.equal(manualNameForComp('F695 flanged bearing'), 'F695 flanged bearing');
});

test('the CSV prints the names a reader sees', () => {
  setBuilderDocs('_deliv', { bom: { schemaVersion: 2, data: [], occurrences: {} } });
  assert.match(bomCsv(), /^Part Name,Quantity,Category,Kit,Per Kit,Source/);
});

test('a row says what a part is, how to order it stands apart, and neither says anything twice', () => {
  const at = { seller: 'Shop', url: 'https://shop.example/a' }, words = (name: string, more: object, quantity?: number) => { const { says, order } = orderingWords(name, { ...at, ...more }, quantity); return [says, order]; };
  assert.deepEqual(words('Stepper with 45mm long shaft', { option: 'AB-12CD34-56(X90R) (Q3-56-X90R)', spec: 'AB 12CD34-56(X90R), 48 mm body, Ø5 mm shaft, X90R long-shaft configuration.' }), ['48 mm body, Ø5 mm shaft.', 'Option: AB-12CD34-56(X90R) (Q3-56-X90R)'], 'an order code belongs to the order');
  assert.deepEqual(words('Axial fan', { option: 'FFB0361-R00 (19000 RPM)', spec: 'Axial fan, 36 x 36 mm, Maker FFB0361 or equal, 12 V. Never from 24 V.', pack: 2 }, 3), ['36 x 36 mm, 12 V. Never from 24 V.', 'Option: FFB0361-R00 (19000 RPM) · Maker FFB0361 or equal · Order 2 packs of 2'], 'what the code says besides goes with it');
  assert.deepEqual(words('Bearing, 695 W5', { spec: '695 W5, Ø5 mm bore, for the plate (3 mm, flat) only. W5, Ø13.' }), ['Ø5 mm bore, for the plate (3 mm, flat) only. Ø13.', ''], 'the name is not repeated, and a bracket stays whole');
  assert.deepEqual(words('Rail set 150mm', { spec: 'Rail, 150 mm, with one carriage.' }), ['With one carriage.', '']);
  assert.deepEqual(words('Hex nut M3', { spec: 'Hex nut, M3.' }), ['', '']);
  const belt = (option: string) => words('Open belt', { option, hint: 'Select Size 6mm and Length 2m.', spec: 'Reinforced (LL-2X RF), 2 mm pitch' })[1];
  assert.deepEqual([belt('Size: 6mm, Length: 2m'), belt('Size: 6mm, Length: 2m or 4m')], ['Option: Size: 6mm, Length: 2m', 'Option: Size: 6mm, Length: 2m or 4m · Select Size 6mm and Length 2m.'], 'a hint that picks one of several stays');
  assert.deepEqual([orderingWords('Pin', { hint: 'Cut to length', spec: 'Smooth steel' }), orderingWords('Pin', null)], [{ says: 'Smooth steel', order: 'Cut to length' }, { says: '', order: '' }]);
});

const orderingShops = [{ id: 'fasteners', name: 'Fastener shop' }, { id: 'mechanical', name: 'Mechanical parts shop' }];
const orderingTable = {
  version: 1,
  names: { 'M3 square nut': 'Nut, Square, M3' },
  shops: orderingShops,
  ordering: {
    'M3 square nut': { spec: 'DIN 562 thin square nut, M3.', shop: 'fasteners', pack: 200 },
    'Chain link': { shop: 'mechanical', hint: '13 links. A standard chain kit holds 12.' },
    'Spacer': { shop: 'fasteners', pack: 10 },
  },
};

test('a table with ordering and shops is well formed, and a broken one is refused whole', () => {
  assert.ok(validPartNamesDocument(orderingTable));
  const broken = (ordering: unknown, withShops: unknown = orderingShops) => validPartNamesDocument({ version: 1, names: {}, shops: withShops, ordering });
  assert.equal(broken({ a: { shop: 'hardware' } }), false, 'a shop the table does not name');
  assert.equal(broken({ a: { pack: 1 } }), false, 'a pack of one is no pack');
  assert.equal(broken({ a: { pack: 2.5 } }), false, 'a pack is whole pieces');
  assert.equal(broken({ a: { spec: ' ' } }), false, 'an empty specification');
  assert.equal(broken({ a: 'DIN 562' }), false, 'an entry is an object');
  assert.equal(broken({ a: { spec: 'x' } }, [{ id: 'a', name: 'A' }, { id: 'a', name: 'B' }]), false, 'two shops with one id');
  assert.equal(broken({ a: { spec: 'x' } }, [{ id: 'a' }]), false, 'a shop without a name');
  assert.ok(broken({ a: { seller: 'Shop', url: 'https://shop.example/item/1', option: 'Black' } }), 'an offer names its seller, page and option');
  assert.equal(broken({ a: { url: 'https://shop.example/item/1' } }), false, 'an offer page without its seller');
  assert.equal(broken({ a: { seller: 'Shop', url: 'http://shop.example/item/1' } }), false, 'an offer page that is not HTTPS');
  assert.equal(broken({ a: { seller: 'Shop', url: 'https://user:pw@shop.example/item' } }), false, 'an offer page carrying credentials');
  assert.equal(broken({ a: { seller: 'Shop', url: 'https://user@shop.example/item' } }), false, 'an offer page carrying a username');
  assert.equal(broken({ a: { seller: 'Shop', url: 'https://shop.example:bogus/item' } }), false, 'a malformed offer URL');
  assert.equal(broken({ a: { seller: 'Shop', url: ' https://shop.example/item/1 ' } }), false, 'an offer URL with surrounding whitespace');
  assert.equal(broken({ a: { seller: 'Shop' } }), false, 'a seller without a page');
  assert.equal(broken({ a: { option: 'Black' } }), false, 'an option without a page');
  assert.ok(validPartNamesDocument({ version: 1, names: {} }), 'a table without ordering keeps working');
});

test('a line reads its ordering by its CAD name, like its display name', () => {
  setPartNames(orderingTable);
  try {
    assert.equal(partOrdering('M3 square nut:12')?.pack, 200, 'an instance suffix is the same part');
    assert.equal(partOrdering('M3 square nut__geo_ab12')?.shop, 'fasteners', 'a duplicate geometry copy is the same part');
    assert.equal(partOrdering('constructor'), null, 'only the table\'s own entries answer');
    assert.equal(partOrdering('M3 washer'), null, 'a part the table says nothing about');
    assert.equal(tablePartName('M3 square nut'), 'Nut, Square, M3', 'the names are untouched');
    assert.deepEqual(partShops().map(shop => shop.id), ['fasteners', 'mechanical']);
    assert.equal(shopDisplayName('mechanical'), 'Mechanical parts shop');
    assert.equal(shopDisplayName('elsewhere'), 'elsewhere', 'an unknown id reads as itself');
  } finally { setPartNames(null); }
  assert.equal(partOrdering('M3 square nut'), null, 'no table, no ordering');
  assert.deepEqual(partShops(), []);
});

test('the order hint says how many packs, then the table\'s own words', () => {
  assert.equal(orderHint({ pack: 200 }, 176), 'Order 1 pack of 200');
  assert.equal(orderHint({ pack: 10 }, 10), 'Order 1 pack of 10', 'exactly one pack');
  assert.equal(orderHint({ pack: 10 }, 11), 'Order 2 packs of 10');
  assert.equal(orderHint({ pack: 4 }, 17), 'Order 5 packs of 4');
  assert.equal(orderHint({ hint: '13 links. A standard chain kit holds 12.' }, 13), '13 links. A standard chain kit holds 12.');
  assert.equal(orderHint({ pack: 10, hint: 'Check the bore.' }, 3), 'Order 1 pack of 10. Check the bore.');
  assert.equal(orderHint({ pack: 10 }, undefined), '', 'no quantity, no pack count');
  assert.equal(orderHint({ spec: 'DIN 562' }, 5), '', 'a specification is not an order hint');
  assert.equal(orderHint(null, 5), '');
});

test('a category\'s lines group under their shops, in the table\'s shop order', () => {
  type Row = { name: string; quantity: number; kit?: { id: string; items: [] } };
  const rows: Row[] = [{ name: 'Chain link', quantity: 13 }, { name: 'M3 square nut', quantity: 176 }, { name: 'M3 washer', quantity: 50 }, { name: 'Spacer', quantity: 8 }];
  setPartNames(orderingTable);
  try {
    assert.deepEqual(bomShopGroups(rows).map(([shop, list]) => [shop, list.map(row => row.name)]),
      [['', ['M3 washer']], ['fasteners', ['M3 square nut', 'Spacer']], ['mechanical', ['Chain link']]],
      'lines without a shop first under no heading, then each shop in order, the lines by the name a reader sees');
    assert.deepEqual(bomShopGroups([{ name: 'Spacer', quantity: 1 }, { name: 'M3 square nut', quantity: 1 }]).map(([, list]) => list.map(row => row.name)),
      [['M3 square nut', 'Spacer']], 'Nut, Square, M3 reads before Spacer');
    setPartNames({ version: 1, names: { 'M3x10 BHCS': 'Screw, M3x10', 'M3x4 BHCS': 'Screw, M3x4' }, shops: orderingShops, ordering: { 'M3x10 BHCS': { shop: 'fasteners' }, 'M3x4 BHCS': { shop: 'fasteners' } } });
    assert.deepEqual(bomShopGroups([{ name: 'M3x10 BHCS', quantity: 1 }, { name: 'M3x4 BHCS', quantity: 1 }]).map(([, list]) => list.map(row => row.name)),
      [['M3x4 BHCS', 'M3x10 BHCS']], 'numbers sort by value');
    assert.deepEqual(bomShopGroups([{ name: 'M3 washer', quantity: 2 }]), [['', [{ name: 'M3 washer', quantity: 2 }]]], 'no shop named: one group, unchanged');
    assert.deepEqual(bomShopGroups([{ name: 'M3 square nut', quantity: 1, kit: { id: 'k', items: [] } }]).map(([shop]) => shop), [''], 'a kit line names no shop');
    assert.deepEqual(bomShopGroups([]), [['', []]], 'an empty category stays one empty group');
  } finally { setPartNames(null); }
  assert.deepEqual(bomShopGroups(rows).map(([shop, list]) => [shop, list.length]), [['', 4]], 'without a table nothing is grouped');
});

test('a cut line links the file of the shape its build selects', async () => {
  const { bomItemLinks, bomRowsForOccurrences } = await import('./bom.ts');
  const source = {
    schemaVersion: 2,
    data: [
      { name: 'Side_liner', category: 'Parts', quantity: 1, componentId: 'cmp_liner_a', geomId: 'geo_liner_a', mergedFrom: ['cmp_liner_b'] },
      { name: 'Side_gasket', category: 'Parts', quantity: 1, componentId: 'cmp_gasket', geomId: 'geo_gasket' },
      { name: 'M3 washer', category: 'Parts', quantity: 1, componentId: 'cmp_washer', geomId: 'geo_washer' },
    ],
    occurrences: { occ_a: { item: 'cmp_liner_a' }, occ_b: { item: 'cmp_liner_a' }, occ_g: { item: 'cmp_gasket' }, occ_w: { item: 'cmp_washer' } },
  };
  const manifest = {
    m: {
      parts: [
        { occId: 'occ_a', comp: 'Side_liner__Build_A:1', componentId: 'cmp_liner_a' },
        { occId: 'occ_b', comp: 'Side_liner__Build_B:1', componentId: 'cmp_liner_b' },
        { occId: 'occ_g', comp: 'Side_gasket:1', componentId: 'cmp_gasket' },
        { occId: 'occ_w', comp: 'M3 washer__geo_ab12:3', componentId: 'cmp_washer' },
      ],
    },
  };
  setPartNames({
    version: 1,
    names: {},
    shops: orderingShops,
    ordering: {
      'Side_liner__Build_A': { file: 'files/parts/Side_liner__Build_A.step', fileLabel: 'Cut file' },
      'Side_liner__Build_B': { file: 'files/parts/Side_liner__Build_B.step', fileLabel: 'Cut file' },
      'Side_gasket': { file: 'files/parts/Side_gasket.step' },
    },
  });
  try {
    const rows = (ids: string[]) => bomRowsForOccurrences(source, manifest, ids).rows;
    const linksOf = (ids: string[], name: string) => bomItemLinks(rows(ids).find(row => row.name === name)).map(link => [link.title, link.url]);
    assert.deepEqual(linksOf(['occ_a', 'occ_g'], 'Side_liner'), [['Cut file', 'files/parts/Side_liner__Build_A.step']], 'build A gets the A cut');
    assert.deepEqual(linksOf(['occ_b', 'occ_g'], 'Side_liner'), [['Cut file', 'files/parts/Side_liner__Build_B.step']], 'build B gets the B cut');
    assert.deepEqual(linksOf(['occ_a', 'occ_g'], 'Side_gasket'), [['File', 'files/parts/Side_gasket.step']], 'one shape everywhere: the line\'s own file, the default label');
    assert.deepEqual(rows(['occ_a']).map(row => row.cadNames), [['Side_liner__Build_A']], 'the row names the shape its build selects');
    assert.equal(rows(['occ_w'])[0]?.cadNames, undefined, 'a duplicate geometry copy is the row\'s own name: the row is unchanged');
    assert.equal(rows(['occ_g'])[0]?.cadNames, undefined, 'a row selected under its own name is unchanged');
    assert.deepEqual(bomItemLinks({ name: 'Side_liner', kit: { id: 'k', items: [] } }), [], 'a kit line takes no part file');
    assert.equal(validPartNamesDocument({ version: 1, names: {}, ordering: { a: { fileLabel: 'Cut file' } } }), false, 'a label needs its file');
  } finally { setPartNames(null); }
});

test('texts kept beside the bundle stand in for the names and descriptions in it, and a page without them asks for none', async () => {
  const kept = globalThis.fetch, had = globalThis.document, asked: string[] = [];
  const names = { version: 1, names: { Motor: 'Bundled motor' }, ordering: { Motor: { spec: 'Bundled words' } } };
  let texts: () => Response = () => Response.json({ version: 1, projects: { sample: { Motor: { name: 'Edited motor', description: 'Edited words' }, Fan: { name: ' ' }, Pin: 'Pin' } } });
  globalThis.fetch = (async (path: string, init: RequestInit) => { asked.push(path + ' ' + init.cache + (init.signal ? ' for a while' : '')); return path.endsWith('part_names.json') ? Response.json(names) : texts(); }) as unknown as typeof fetch;
  const read = async () => { const doc = await readPartNames('variants/projects/sample/'); return [tablePartName('Motor:2', doc), partDescription('Motor', doc), tablePartName('Fan', doc), tablePartName('Pin', doc)]; }, bundled = ['Bundled motor', '', null, null];
  const page = (builderTexts?: string) => { globalThis.document = { documentElement: { dataset: { builderTexts } }, getElementById: () => null } as unknown as Document; };
  try {
    page();
    assert.deepEqual([await read(), asked.length], [bundled, 1]);
    page('texts/parts.json');
    assert.deepEqual([await read(), asked.at(-1)], [['Edited motor', 'Edited words', null, null], 'texts/parts.json no-store for a while'], 'a file that hangs does not keep the page from opening');
    assert.equal(partOrdering('Motor', await readPartNames('variants/projects/sample/'))?.spec, 'Bundled words', 'the order record is not edited here');
    assert.equal(partDescription('Motor', await readPartNames('variants/projects/other/')), '');
    await loadPartNames('variants/projects/sample/');
    assert.equal(tablePartName('Motor'), 'Edited motor');
    for (const broken of [() => new Response('gone', { status: 404 }), () => new Response('{'), () => Response.json({ version: 2, projects: {} }), () => Response.json([]), () => { throw new TypeError('offline'); }]) {
      texts = broken;
      assert.deepEqual(await read(), bundled);
    }
  } finally { globalThis.fetch = kept; globalThis.document = had; setPartNames(null); }
});
