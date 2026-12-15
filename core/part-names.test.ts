import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', pathname: '/builder.html', hostname: 'localhost' }) as unknown as Location;
const { setPartNames, tablePartName, validPartNamesDocument, orderHint, partOrdering, partShops, shopDisplayName } = await import('./part-names.js');
const { itemDisplayName, bomCsv, bomShopGroups } = await import('./bom.js');
const { manualNameForComp } = await import('./callout-name.js');
const { setBuilderDocs } = await import('./state-builder-docs.js');

test('before a table: neutral restyled CAD names', () => {
  setPartNames(null);
  assert.equal(itemDisplayName('kit', 'M5 2020 drop-in T-nut'), 'M5 2020 drop-in T-nut');
  assert.equal(manualNameForComp('F695 flanged bearing'), 'F695 flanged bearing');
});

test('the CSV prints the names a reader sees', () => {
  setBuilderDocs('_deliv', { bom: { schemaVersion: 2, data: [], occurrences: {} } });
  assert.match(bomCsv(), /^Part Name,Quantity,Category,Kit,Per Kit,Source/);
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
  const { bomItemLinks, bomRowsForOccurrences } = await import('./bom.js');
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
